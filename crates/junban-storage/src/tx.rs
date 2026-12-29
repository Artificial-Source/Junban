//! Atomic mutation transactions: receipt, effect, activity, event, revision.

use std::{
    ffi::CStr,
    sync::{Arc, Mutex, Weak},
};

use jiff::{Timestamp, ToSpan};
use junban_app::{
    AffectedIds, CommittedEvent, CommittedMutation, EVENT_RETAIN_MAX_BYTES, EVENT_RETAIN_MAX_COUNT,
    EventSink, EventType, RepositoryError, ResourceRef, ResourceSnapshot, ResyncScope,
};
use junban_domain::{OperationId, TaskActivity, UncompleteOutcome};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::rows::{activity_action_str, revision_to_i64, storage_error};

pub(crate) const EVENT_JSON_MAX_BYTES: usize = 512 * 1024;
pub(crate) const RECEIPT_MATERIAL_MAX_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const RECEIPT_TTL_DAYS: i64 = 30;

type Subscription = Weak<dyn EventSink>;

/// Attach to the live connection only: backups and restore candidates on the same
/// worker must never emit events. SQLite owns the attached Arc until it closes.
#[derive(Default)]
pub(super) struct CommitSubscribers(Mutex<Arc<Vec<Subscription>>>);

impl CommitSubscribers {
    const KEY: &'static CStr = c"junban.live_commit_subscribers";

    pub(super) fn attach(
        connection: &mut Connection,
        subscribers: Arc<Self>,
    ) -> rusqlite::Result<()> {
        // SAFETY: this private key is distinct from rusqlite's callback keys. Its only
        // writer stores Arc<Self> and holds exclusive access to the live connection.
        #[allow(unsafe_code)]
        unsafe { connection.set_clientdata(Self::KEY, Some(subscribers)) }.map(|_| ())
    }

    pub(super) fn subscribe(&self, sink: Subscription) {
        let mut snapshot = self.0.lock().expect("commit subscriptions poisoned");
        if snapshot.iter().any(|existing| existing.ptr_eq(&sink)) {
            return;
        }
        let subscriptions = Arc::make_mut(&mut snapshot);
        subscriptions.retain(|existing| existing.strong_count() != 0);
        subscriptions.push(sink);
    }

    fn publish(connection: &Connection, event: &CommittedEvent) {
        // SAFETY: attach is the only writer for KEY, stores exactly Arc<Self>, and
        // cannot replace it while this shared connection borrow is in use.
        #[allow(unsafe_code)]
        let subscribers = unsafe { connection.get_clientdata::<Arc<Self>, _>(Self::KEY) }
            .expect("static C string key");
        if let Some(subscribers) = subscribers {
            // Do not hold the registration mutex while invoking a sink.
            let snapshot =
                Arc::clone(&subscribers.0.lock().expect("commit subscriptions poisoned"));
            for sink in snapshot.iter().filter_map(Weak::upgrade) {
                sink.publish(event.clone());
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct UndoRecord {
    pub inverse_json: String,
    pub post_image_json: String,
}

#[derive(Debug)]
pub(crate) struct MutationEffect {
    pub event_type: EventType,
    pub primary: Option<ResourceRef>,
    pub snapshot: Option<ResourceSnapshot>,
    pub affected: AffectedIds,
    pub resync: ResyncScope,
    pub task_activity: Vec<TaskActivity>,
    pub summary_subject: Option<(String, String)>,
    pub undo: Option<UndoRecord>,
    /// Mark this source operation as undone after the new receipt row exists.
    pub mark_undone: Option<OperationId>,
    pub uncomplete_outcome: Option<UncompleteOutcome>,
}

pub(crate) fn mutate(
    connection: &mut Connection,
    operation_id: OperationId,
    request_json: String,
    now: Timestamp,
    apply: impl FnOnce(&Connection, u64) -> Result<MutationEffect, RepositoryError>,
) -> Result<CommittedMutation, RepositoryError> {
    if !connection.is_autocommit() {
        return mutate_in_transaction(connection, operation_id, request_json, now, apply);
    }

    // Expiry is an authority boundary, not best-effort housekeeping. Commit cleanup
    // before receipt/undo lookup so stale operations cannot replay after 30 days,
    // even when the requested mutation later fails.
    cleanup_expired_receipts(connection, now)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let response = mutate_in_transaction(&transaction, operation_id, request_json, now, apply)?;
    transaction.commit().map_err(storage_error)?;
    after_mutation_commit(connection, &response);
    Ok(response)
}

/// Called only by the owner of a successful outer COMMIT, before it replies.
/// A replay or a nested effect alone is not a new durable workspace revision.
pub(crate) fn after_mutation_commit(connection: &Connection, mutation: &CommittedMutation) {
    debug_assert!(connection.is_autocommit());
    if mutation.newly_committed {
        CommitSubscribers::publish(connection, &mutation.event);
        // Pruning is housekeeping; failure cannot undo this durable operation.
        let _ = prune_retained_events(connection);
    }
}

/// Apply the ordinary receipt/revision/event protocol inside a caller-owned
/// SQLite transaction. Plugin effect terminalization uses this exact primitive
/// so its cursor and invocation cleanup share the child operation commit.
pub(crate) fn mutate_in_transaction(
    connection: &Connection,
    operation_id: OperationId,
    request_json: String,
    now: Timestamp,
    apply: impl FnOnce(&Connection, u64) -> Result<MutationEffect, RepositoryError>,
) -> Result<CommittedMutation, RepositoryError> {
    if connection.is_autocommit() {
        return Err(RepositoryError::Storage(
            "caller-owned mutation transaction is not active".to_owned(),
        ));
    }
    if let Some(replay) = read_receipt(connection, operation_id, &request_json)? {
        return Ok(replay);
    }

    let current_revision: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let revision = u64::try_from(current_revision)
        .ok()
        .and_then(|value| value.checked_add(1))
        .ok_or_else(|| RepositoryError::Storage("global revision overflow".to_owned()))?;

    let effect = apply(connection, revision)?;
    let response = CommittedMutation {
        event: CommittedEvent {
            revision,
            operation_id,
            event_type: effect.event_type,
            occurred_at: now,
            primary: effect.primary,
            snapshot: effect.snapshot,
            affected: effect.affected,
            resync: effect.resync,
        },
        uncomplete_outcome: effect.uncomplete_outcome,
        newly_committed: true,
    };
    let event_json = serde_json::to_string(&response.event).map_err(storage_error)?;
    if event_json.len() > EVENT_JSON_MAX_BYTES {
        return Err(RepositoryError::OperationTooLarge);
    }
    let response_json = serde_json::to_string(&response).map_err(storage_error)?;
    let inverse_json = effect
        .undo
        .as_ref()
        .map(|undo| undo.inverse_json.as_str())
        .unwrap_or("");
    let post_image_json = effect
        .undo
        .as_ref()
        .map(|undo| undo.post_image_json.as_str())
        .unwrap_or("");
    let material_len = request_json
        .len()
        .saturating_add(response_json.len())
        .saturating_add(inverse_json.len())
        .saturating_add(post_image_json.len());
    if material_len > RECEIPT_MATERIAL_MAX_BYTES {
        return Err(RepositoryError::OperationTooLarge);
    }

    connection
        .execute(
            "UPDATE app_state SET global_revision = ?1 WHERE singleton = 1",
            [revision_to_i64(revision)?],
        )
        .map_err(storage_error)?;

    for activity in &effect.task_activity {
        connection
            .execute(
                "INSERT INTO task_activity(
                    revision, sequence, operation_id, task_id, action, field,
                    old_value, new_value, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    revision_to_i64(activity.revision)?,
                    i64::from(activity.sequence),
                    activity.operation_id.to_string(),
                    activity.task_id.to_string(),
                    activity_action_str(activity.action),
                    activity.field,
                    activity.old_value,
                    activity.new_value,
                    activity.created_at.to_string(),
                ],
            )
            .map_err(storage_error)?;
    }

    let (subject_type, subject_id) = match &effect.summary_subject {
        Some((kind, id)) => (Some(kind.as_str()), Some(id.as_str())),
        None => (None, None),
    };
    connection
        .execute(
            "INSERT INTO activity(
                revision, operation_id, kind, subject_type, subject_id, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                revision_to_i64(revision)?,
                operation_id.to_string(),
                response.event.event_type.as_str(),
                subject_type,
                subject_id,
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;

    connection
        .execute(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                revision_to_i64(revision)?,
                response.event.event_type.as_str(),
                operation_id.to_string(),
                event_json,
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;

    insert_receipt(connection, operation_id, &request_json, &response_json, now)?;

    if let Some(undo) = effect.undo {
        connection
            .execute(
                "INSERT INTO operation_undo(
                    source_operation_id, source_revision, inverse_json, post_image_json
                 ) VALUES (?1, ?2, ?3, ?4)",
                params![
                    operation_id.to_string(),
                    revision_to_i64(revision)?,
                    undo.inverse_json,
                    undo.post_image_json,
                ],
            )
            .map_err(storage_error)?;
    }

    if let Some(source_operation_id) = effect.mark_undone {
        connection
            .execute(
                "UPDATE operation_undo
                 SET undone_by_operation_id = ?1, undone_at = ?2
                 WHERE source_operation_id = ?3
                   AND undone_by_operation_id IS NULL",
                params![
                    operation_id.to_string(),
                    now.to_string(),
                    source_operation_id.to_string()
                ],
            )
            .map_err(storage_error)?;
    }

    Ok(response)
}

/// Recovery-only receipt lookup by a server-owned operation identity.
///
/// Ordinary idempotency must continue through `read_receipt`, which exact-matches request bytes.
pub(crate) fn recover_operation_receipt(
    connection: &Connection,
    operation_id: OperationId,
) -> Result<CommittedMutation, RepositoryError> {
    let response = connection
        .query_row(
            "SELECT response_json FROM operation_receipts WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::NotFound)?;
    serde_json::from_str(&response).map_err(storage_error)
}

fn read_receipt(
    transaction: &Connection,
    operation_id: OperationId,
    request_json: &str,
) -> Result<Option<CommittedMutation>, RepositoryError> {
    read_receipt_response(transaction, operation_id, request_json)?
        .map(|response| serde_json::from_str(&response).map_err(storage_error))
        .transpose()
}

/// Read exact request-matched response material from the ordinary receipt
/// authority. Callers deserialize only their own closed response type.
pub(crate) fn read_receipt_response(
    connection: &Connection,
    operation_id: OperationId,
    request_json: &str,
) -> Result<Option<String>, RepositoryError> {
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((stored_request, stored_response)) = receipt else {
        return Ok(None);
    };
    if stored_request != request_json {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    Ok(Some(stored_response))
}

/// Store a bounded non-event terminal response in the existing ordinary
/// receipt table inside a caller-owned transaction.
pub(crate) fn write_receipt_response_in_transaction(
    connection: &Connection,
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    if connection.is_autocommit() {
        return Err(RepositoryError::Storage(
            "caller-owned receipt transaction is not active".to_owned(),
        ));
    }
    if request_json.len().saturating_add(response_json.len()) > RECEIPT_MATERIAL_MAX_BYTES {
        return Err(RepositoryError::OperationTooLarge);
    }
    insert_receipt(connection, operation_id, request_json, response_json, now)
}

/// The one writer of `operation_receipts` rows. Replay matches the request bytes exactly
/// and backup validation reads them as a contract object, so anything else is refused here.
fn insert_receipt(
    connection: &Connection,
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    if !request_json.starts_with('{')
        || serde_json::from_str::<serde::de::IgnoredAny>(request_json).is_err()
    {
        return Err(RepositoryError::Storage(
            "receipt request is not a contract object".to_owned(),
        ));
    }
    // Timestamp arithmetic rejects calendar units; approximate 30 days as hours.
    let expires_at = now
        .checked_add((RECEIPT_TTL_DAYS * 24).hours())
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    connection
        .execute(
            "INSERT INTO operation_receipts(
                operation_id, request_json, response_json, created_at, expires_at
             ) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                operation_id.to_string(),
                request_json,
                response_json,
                now.to_string(),
                expires_at.to_string(),
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

pub(crate) fn cleanup_expired_receipts(
    connection: &mut Connection,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    let now = now.to_string();
    let has_expired: bool = connection
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM operation_receipts receipt
                WHERE receipt.expires_at IS NOT NULL AND receipt.expires_at <= ?1
                  AND NOT EXISTS (
                    SELECT 1
                    FROM ai_tool_approvals approval
                    JOIN ai_run_state run
                      ON run.run_id = approval.run_id
                     AND run.approval_id = approval.id
                    WHERE approval.status = 'consumed'
                      AND run.state = 'dispatching'
                      AND receipt.created_at >= approval.updated_at
                  )
                UNION ALL
                SELECT 1 FROM ai_response_invalidations WHERE expires_at <= ?1
            )",
            [&now],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if !has_expired {
        return Ok(());
    }

    let transaction = connection.transaction().map_err(storage_error)?;
    transaction
        .execute(
            "DELETE FROM ai_response_invalidations WHERE expires_at <= ?1",
            [&now],
        )
        .map_err(storage_error)?;
    // Remove expired undo rows first (by source or undone_by link) so FK RESTRICT cannot
    // pin open, undone, or undo-of-undo receipts past the retention window.
    transaction
        .execute(
            "WITH expired(operation_id) AS (
                SELECT receipt.operation_id
                FROM operation_receipts receipt
                WHERE receipt.expires_at IS NOT NULL AND receipt.expires_at <= ?1
                  AND NOT EXISTS (
                    SELECT 1
                    FROM ai_tool_approvals approval
                    JOIN ai_run_state run
                      ON run.run_id = approval.run_id
                     AND run.approval_id = approval.id
                    WHERE approval.status = 'consumed'
                      AND run.state = 'dispatching'
                      AND receipt.created_at >= approval.updated_at
                  )
             )
             DELETE FROM operation_undo
             WHERE source_operation_id IN (SELECT operation_id FROM expired)
                OR undone_by_operation_id IN (SELECT operation_id FROM expired)",
            [&now],
        )
        .map_err(storage_error)?;
    transaction
        .execute(
            "DELETE FROM operation_receipts AS receipt
             WHERE receipt.expires_at IS NOT NULL AND receipt.expires_at <= ?1
               AND NOT EXISTS (
                 SELECT 1
                 FROM ai_tool_approvals approval
                 JOIN ai_run_state run
                   ON run.run_id = approval.run_id
                  AND run.approval_id = approval.id
                 WHERE approval.status = 'consumed'
                   AND run.state = 'dispatching'
                   AND receipt.created_at >= approval.updated_at
               )",
            [&now],
        )
        .map_err(storage_error)?;
    transaction.commit().map_err(storage_error)?;
    Ok(())
}

// SQLite can read the byte count from each record header without loading
// overflow pages for large event payloads on every committed mutation.
pub(crate) fn retained_event_bytes(connection: &Connection) -> Result<i64, RepositoryError> {
    connection
        .query_row(
            "SELECT COALESCE(SUM(octet_length(event_json)), 0) FROM events",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

pub(crate) fn prune_retained_events(connection: &Connection) -> Result<(), RepositoryError> {
    loop {
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .map_err(storage_error)?;
        let bytes = retained_event_bytes(connection)?;
        if count <= EVENT_RETAIN_MAX_COUNT as i64 && bytes <= EVENT_RETAIN_MAX_BYTES as i64 {
            break;
        }
        let deleted = connection
            .execute(
                "DELETE FROM events WHERE revision = (SELECT MIN(revision) FROM events)",
                [],
            )
            .map_err(storage_error)?;
        if deleted == 0 {
            break;
        }
    }
    Ok(())
}

pub(crate) fn canonical_json(value: &impl Serialize) -> Result<String, RepositoryError> {
    serde_json::to_string(value).map_err(storage_error)
}

pub(crate) fn global_revision(connection: &Connection) -> Result<u64, RepositoryError> {
    let revision: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    u64::try_from(revision).map_err(|error| RepositoryError::Storage(error.to_string()))
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    use super::retained_event_bytes;

    #[tokio::test]
    async fn outer_commit_publishes_in_order_despite_dropped_and_reversed_replies() {
        use std::{
            future::Future,
            pin::Pin,
            sync::{Arc, Mutex, mpsc},
            task::{Context, Waker},
            time::Duration,
        };

        use junban_app::{CommittedEvent, EventCatchUp, EventSink, JunbanService, Repository};
        use junban_domain::{OperationId, TaskDraft, TaskId, TaskTitle};

        struct Recorder {
            events: Mutex<Vec<CommittedEvent>>,
            before_reply: Mutex<Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>>,
        }
        impl EventSink for Recorder {
            fn publish(&self, event: CommittedEvent) {
                if event.revision == 2
                    && let Some((entered, release)) = self.before_reply.lock().unwrap().take()
                {
                    entered.send(()).unwrap();
                    let _ = release.recv();
                }
                self.events.lock().unwrap().push(event);
            }
        }

        fn assert_pending<F: Future + ?Sized>(future: Pin<&mut F>) {
            assert!(
                future
                    .poll(&mut Context::from_waker(Waker::noop()))
                    .is_pending()
            );
        }

        let directory = std::env::temp_dir().join(format!("junban-commit-{}", OperationId::new()));
        {
            let owner = crate::ProfileOwner::open(&directory).unwrap();
            let repo = Arc::new(owner.repository());
            let (publishing, entered_publish) = mpsc::channel();
            let (finish_publish, release_publish) = mpsc::channel();
            let sink = Arc::new(Recorder {
                events: Mutex::new(Vec::new()),
                before_reply: Mutex::new(Some((publishing, release_publish))),
            });
            let service = JunbanService::new(Arc::clone(&repo), Arc::clone(&sink));
            // A second facade sharing this sink must not double-register it.
            let _second_service = JunbanService::new(Arc::clone(&repo), Arc::clone(&sink));
            let create = |id, title: &str| {
                service.create_task(id, TaskDraft::new(TaskTitle::new(title).unwrap()))
            };

            let (entered_tx, entered_rx) = mpsc::channel();
            let (release_tx, release_rx) = mpsc::channel();
            let mut blocked = repo.block_worker(entered_tx, release_rx);
            assert_pending(blocked.as_mut());
            entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();

            let operations = [OperationId::new(), OperationId::new(), OperationId::new()];
            let mut abandoned = Box::pin(create(operations[0], "abandoned caller"));
            assert_pending(abandoned.as_mut());
            drop(abandoned);
            let mut second = Box::pin(create(operations[1], "second"));
            let mut third = Box::pin(create(operations[2], "third"));
            assert_pending(second.as_mut());
            assert_pending(third.as_mut());
            release_tx.send(()).unwrap();
            // Even the second one's reply must still be pending inside its
            // post-commit notification, not merely delivered sometime later.
            entered_publish
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            assert_pending(second.as_mut());
            finish_publish.send(()).unwrap();
            let third = third.await.unwrap();
            let second = second.await.unwrap();
            blocked.await.unwrap();
            assert_eq!((second.event.revision, third.event.revision), (2, 3));

            let replay = create(operations[1], "second").await.unwrap();
            assert!(!replay.newly_committed);
            assert_eq!(
                serde_json::to_vec(&second).unwrap(),
                serde_json::to_vec(&replay).unwrap()
            );

            // Stage a real nested child mutation, then discard its entire outer
            // transaction, just as an invocation owner can do after effect validation.
            let rejected = TaskId::new();
            repo.plugin_request(move |connection, _| {
                connection
                    .execute_batch("BEGIN IMMEDIATE")
                    .map_err(crate::rows::storage_error)?;
                let child = crate::task_ops::create_task(
                    connection,
                    OperationId::new(),
                    rejected,
                    TaskDraft::new(TaskTitle::new("rolled back").unwrap()),
                    jiff::Timestamp::now(),
                );
                connection
                    .execute_batch("ROLLBACK")
                    .map_err(crate::rows::storage_error)?;
                child
            })
            .await
            .unwrap();
            assert_eq!(
                repo.get_task(rejected).await.unwrap_err(),
                junban_app::RepositoryError::NotFound,
            );
            let EventCatchUp::Page {
                events,
                latest_revision,
                has_more,
            } = repo.list_events(0).await.unwrap()
            else {
                panic!("expected retained events");
            };
            assert!(!has_more);
            assert_eq!(latest_revision, 3);
            assert_eq!(
                events
                    .iter()
                    .map(|event| (event.revision, event.operation_id))
                    .collect::<Vec<_>>(),
                [(1, operations[0]), (2, operations[1]), (3, operations[2])]
            );
            assert_eq!(*sink.events.lock().unwrap(), events);
        }
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn retained_event_budget_counts_utf8_bytes_not_characters() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE events(event_json TEXT NOT NULL);")
            .unwrap();
        let json = r#"{"title":"予定📅"}"#;
        connection
            .execute("INSERT INTO events(event_json) VALUES (?1)", [json])
            .unwrap();

        assert_eq!(
            retained_event_bytes(&connection).unwrap(),
            i64::try_from(json.len()).unwrap()
        );
        assert!(json.len() > json.chars().count());
    }
}
