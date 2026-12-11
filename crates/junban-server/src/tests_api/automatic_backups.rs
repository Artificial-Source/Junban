//! Daily automatic backups: scheduling, failure reporting, staging exclusion and the
//! operator-only Settings → Data routes.

use jiff::{
    Timestamp, ToSpan,
    civil::{Date, date},
};
use junban_storage::{AUTOMATIC_BACKUPS_DIR, list_automatic_backups};

use super::*;
use crate::automatic_backups::{Schedule, Step, Timing};

const STATUS: &str = "/api/v1/backup/automatic";
const RESTORE: &str = "/api/v1/backup/automatic/restore";

fn kept_days(context: &TestContext) -> Vec<Date> {
    list_automatic_backups(&context.state.profile_dir)
        .unwrap()
        .into_iter()
        .map(|backup| backup.date)
        .collect()
}

fn staging_is_empty(context: &TestContext) -> bool {
    fs::read_dir(context.state.profile_dir.join("backups"))
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(true)
}

fn set_enabled(enabled: bool, key: &str) -> axum::http::Request<Body> {
    operation_header_key(authenticated(Method::PUT, STATUS), key)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "enabled": enabled }).to_string()))
        .unwrap()
}

fn restore_day(day: &str) -> axum::http::Request<Body> {
    authenticated(Method::POST, RESTORE)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "date": day }).to_string()))
        .unwrap()
}

async fn status(context: &TestContext) -> Value {
    let response = context
        .request(
            authenticated(Method::GET, STATUS)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await
}

#[tokio::test]
async fn a_new_day_makes_exactly_one_backup() {
    let context = TestContext::new();
    let mut schedule = Schedule::default();
    let (first, second) = (date(2026, 8, 1), date(2026, 8, 2));

    let mut steps = Vec::new();
    for day in [first, first, first, second, second] {
        steps.push(schedule.step(&context.state, day, Timestamp::now()).await);
    }
    assert_eq!(
        steps,
        [
            Step::Created,
            Step::AlreadyKept,
            Step::AlreadyKept,
            Step::Created,
            Step::AlreadyKept,
        ]
    );
    assert_eq!(kept_days(&context), [second, first]);
    assert!(staging_is_empty(&context));

    // A later start finds today's backup on disk and does not make another.
    let mut restarted = Schedule::default();
    assert_eq!(
        restarted
            .step(&context.state, second, Timestamp::now())
            .await,
        Step::Current
    );
    assert_eq!(kept_days(&context), [second, first]);
}

#[tokio::test]
async fn turning_automatic_backups_off_stops_them_and_is_replay_safe() {
    let context = TestContext::new();
    let initial = status(&context).await;
    assert_eq!(
        initial,
        json!({ "enabled": true, "backups": [], "last_failure_at": null })
    );

    let key = Uuid::new_v4().to_string();
    let off = context.request(set_enabled(false, &key)).await;
    assert_eq!(off.status(), StatusCode::OK);
    assert_eq!(json(off).await["enabled"], false);
    let replay = context.request(set_enabled(false, &key)).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(json(replay).await["enabled"], false);
    assert!(
        !context
            .state
            .service
            .get_settings()
            .await
            .unwrap()
            .automatic_backups
    );

    let mut schedule = Schedule::default();
    assert_eq!(
        schedule
            .step(&context.state, date(2026, 8, 1), Timestamp::now())
            .await,
        Step::Disabled
    );
    assert!(kept_days(&context).is_empty());

    let on = context
        .request(set_enabled(true, &Uuid::new_v4().to_string()))
        .await;
    assert_eq!(json(on).await["enabled"], true);
    // An old receipt must neither reapply the old toggle nor report the old switch.
    let old_replay = context.request(set_enabled(false, &key)).await;
    assert_eq!(json(old_replay).await["enabled"], true);
    assert_eq!(
        schedule
            .step(&context.state, date(2026, 8, 1), Timestamp::now())
            .await,
        Step::Created
    );
    let listed = status(&context).await;
    assert_eq!(listed["backups"][0]["date"], "2026-08-01");
    assert!(listed["backups"][0]["size_bytes"].as_u64().unwrap() > 0);
    assert_eq!(listed["backups"][0]["restorable"], true);
}

// Do not let a status read slip through after the write under test has completed.
async fn with_full_storage<T>(context: &TestContext, finish: impl Future<Output = T>) -> T {
    let repo = context._owner.repository();
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let mut cx = Context::from_waker(std::task::Waker::noop());
    let mut blocker = repo.block_worker(entered, resume);
    assert!(blocker.as_mut().poll(&mut cx).is_pending());
    blocked.recv_timeout(BACKUP_WAIT_LIMIT).unwrap();
    let mut queued: Vec<_> = (0..8).map(|_| repo.get_sync_state()).collect();
    for read in &mut queued {
        assert!(read.as_mut().poll(&mut cx).is_pending());
    }
    let result = tokio::time::timeout(BACKUP_WAIT_LIMIT, finish).await;
    release.send(()).unwrap();
    blocker.await.unwrap();
    result.expect("the backup response must not need storage admission after the write")
}

#[tokio::test]
async fn a_committed_toggle_returns_its_state_while_storage_is_full() {
    let context = TestContext::new();
    let lock =
        rusqlite::Connection::open(context.state.profile_dir.join("junban.sqlite3")).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let mut toggle = Box::pin(context.request(set_enabled(false, &Uuid::new_v4().to_string())));
    assert!(
        toggle
            .as_mut()
            .poll(&mut Context::from_waker(std::task::Waker::noop()))
            .is_pending()
    );
    lock.execute_batch("COMMIT").unwrap();
    // The blocker is queued behind the toggle; the handler isn't polled again until the FIFO is full.
    let response = with_full_storage(&context, toggle).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json(response).await["enabled"], false);
}

#[tokio::test]
async fn the_general_settings_update_cannot_change_automatic_backups() {
    let context = TestContext::new();
    let off = context
        .request(set_enabled(false, &Uuid::new_v4().to_string()))
        .await;
    assert_eq!(off.status(), StatusCode::OK);

    let patch = |body: Value| {
        operation_header(authenticated(Method::PATCH, "/api/v1/settings"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    // Neither direction gets through, so a write-scope assistant can't flip it.
    for enabled in [true, false] {
        let response = context
            .request(patch(json!({ "automatic_backups": enabled })))
            .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{enabled}");
    }
    // An ordinary change to other settings leaves the operator's choice alone.
    let changed = context
        .request(patch(json!({ "frog_morning_only": true })))
        .await;
    assert_eq!(changed.status(), StatusCode::OK);
    assert!(!status(&context).await["enabled"].as_bool().unwrap());
}

#[tokio::test]
async fn automation_credentials_cannot_see_change_or_restore_automatic_backups() {
    let context = TestContext::new();
    for scopes in [&["read"][..], &["write"], &["data"]] {
        let (_, token, _) = create_automation_via_api(&context, scopes).await;
        let requests = [
            bearer(Method::GET, STATUS, &token)
                .body(Body::empty())
                .unwrap(),
            bearer(Method::PUT, STATUS, &token)
                .header("idempotency-key", Uuid::new_v4().to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "enabled": false }).to_string()))
                .unwrap(),
            bearer(Method::POST, RESTORE, &token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "date": "2026-08-01" }).to_string()))
                .unwrap(),
        ];
        for request in requests {
            let path = request.uri().path().to_owned();
            let response = context.request(request).await;
            assert_eq!(
                response.status(),
                StatusCode::FORBIDDEN,
                "{scopes:?} {path}"
            );
        }
    }
    assert!(
        context
            .state
            .service
            .get_settings()
            .await
            .unwrap()
            .automatic_backups
    );
}

#[tokio::test]
async fn a_failure_is_reported_and_the_next_start_tries_again() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    // A folder where today's file belongs makes keeping the backup fail.
    let blocker = context
        .state
        .profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join(format!("automatic-{today}.junban-backup"));
    junban_storage::ensure_private_dir(blocker.parent().unwrap()).unwrap();
    fs::create_dir(&blocker).unwrap();

    let mut schedule = Schedule::default();
    assert_eq!(
        schedule.step(&context.state, today, Timestamp::now()).await,
        Step::Failed
    );
    let reported = status(&context).await;
    assert!(reported["last_failure_at"].is_string());
    assert!(
        context
            .state
            .diagnostics
            .snapshot()
            .iter()
            .any(|entry| entry.code == "automatic_backup_failed")
    );
    // The finished staging file was cleaned up, not left behind.
    assert!(staging_is_empty(&context));

    fs::remove_dir(&blocker).unwrap();
    let mut restarted = Schedule::default();
    assert_eq!(
        restarted
            .step(&context.state, today, Timestamp::now())
            .await,
        Step::Created
    );
    assert_eq!(kept_days(&context), [today]);
    assert_eq!(status(&context).await["last_failure_at"], Value::Null);
}

#[tokio::test]
async fn no_backup_while_a_transfer_or_restore_owns_the_staging_area() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    let mut schedule = Schedule::default();

    // An upload, download or restore holds the staging permit until it finishes.
    let staging = context.state.try_acquire_staged_artifact().unwrap();
    assert_eq!(
        schedule.step(&context.state, today, Timestamp::now()).await,
        Step::Busy
    );
    assert!(kept_days(&context).is_empty());
    drop(staging);

    // Once a restore closes the runtime, the scheduler ends for good.
    let _restore = context.state.try_begin_restore().unwrap();
    assert!(context.state.maintenance().enter_maintenance());
    assert_eq!(
        schedule.step(&context.state, today, Timestamp::now()).await,
        Step::Stopped
    );
    assert!(kept_days(&context).is_empty());
}

#[tokio::test]
async fn a_user_backup_waits_for_a_running_automatic_backup_instead_of_failing() {
    let context = TestContext::new();
    let running = context.state.automatic_backups.hold().await;
    let app = context.app.clone();
    let download = tokio::spawn(async move {
        app.oneshot(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
    });
    tokio::time::timeout(
        BACKUP_WAIT_LIMIT,
        context.state.automatic_backups.contended.notified(),
    )
    .await
    .unwrap();
    assert!(!download.is_finished());

    drop(running);
    let response = download.await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!response_bytes(response).await.is_empty());
}

#[tokio::test]
async fn restoring_an_automatic_backup_uses_the_restore_flow_and_keeps_the_file() {
    let context = TestContext::new();
    let kept = create_task_payload(&context, json!({ "title": "In the automatic backup" })).await;
    let day = date(2026, 8, 1);
    assert_eq!(
        Schedule::default()
            .step(&context.state, day, Timestamp::now())
            .await,
        Step::Created
    );
    let later = create_task_payload(&context, json!({ "title": "Added afterwards" })).await;
    let before = context.state.service.get_sync_state().await.unwrap();

    let missing = context.request(restore_day("2026-07-01")).await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    // Only a parsed calendar day selects a file; nothing else reaches the disk.
    for invalid in ["../junban", "2026-8-1", ""] {
        let response = context.request(restore_day(invalid)).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{invalid:?}");
    }
    assert!(context.state.maintenance().is_normal());

    super::recovery::assert_busy_restore_preserves_profile(
        &context,
        restore_day("2026-08-01"),
        &later,
    )
    .await;
    assert_eq!(kept_days(&context), [day]);

    let restored = context.request(restore_day("2026-08-01")).await;
    assert_eq!(restored.status(), StatusCode::OK);
    assert_eq!(json(restored).await, json!({ "restart_required": true }));
    assert!(staging_is_empty(&context));
    assert_eq!(kept_days(&context), [day]);

    let reopened = context.reopen();
    assert_ne!(
        reopened
            .state
            .service
            .get_sync_state()
            .await
            .unwrap()
            .event_epoch,
        before.event_epoch
    );
    let get = |created: &Value| {
        authenticated(
            Method::GET,
            &format!("/api/v1/tasks/{}", task_id_from(created)),
        )
        .body(Body::empty())
        .unwrap()
    };
    assert_eq!(reopened.request(get(&kept)).await.status(), StatusCode::OK);
    assert_eq!(
        reopened.request(get(&later)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(kept_days(&reopened), [day]);
}

#[cfg(unix)]
#[tokio::test]
async fn an_unreadable_copy_is_unavailable_in_settings_and_is_not_replaced() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let context = TestContext::new();
    let yesterday = date(2026, 8, 1);
    let today = date(2026, 8, 2);
    let mut schedule = Schedule::default();
    for day in [yesterday, today] {
        assert_eq!(
            schedule.step(&context.state, day, Timestamp::now()).await,
            Step::Created
        );
    }
    let kept = context
        .state
        .profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join(format!("automatic-{today}.junban-backup"));
    fs::set_permissions(&kept, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::File::open(&kept).is_ok() {
        // A root/DAC-override test account can still read a mode-000 file.
        return;
    }
    let before = fs::metadata(&kept).unwrap();
    let listed = status(&context).await;
    assert_eq!(listed["backups"][0]["date"], today.to_string());
    assert_eq!(listed["backups"][0]["size_bytes"], before.len());
    assert_eq!(listed["backups"][0]["restorable"], false);
    assert_eq!(listed["backups"][1]["date"], yesterday.to_string());
    assert_eq!(listed["backups"][1]["restorable"], true);
    assert_eq!(
        Schedule::default()
            .step(&context.state, today, Timestamp::now())
            .await,
        Step::Failed
    );
    assert_eq!(fs::metadata(&kept).unwrap().ino(), before.ino());
    assert!(context.state.automatic_backups.last_failure().is_some());
}

#[tokio::test]
async fn a_backup_this_version_cannot_restore_does_not_count_as_todays() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    // What a database upgrade leaves behind: today's file is there but unusable.
    let directory = context.state.profile_dir.join(AUTOMATIC_BACKUPS_DIR);
    junban_storage::ensure_private_dir(&directory).unwrap();
    let stale = directory.join(format!("automatic-{today}.junban-backup"));
    fs::write(&stale, b"made by an older version").unwrap();
    assert_eq!(status(&context).await["backups"][0]["restorable"], false);
    assert_eq!(
        context.request(restore_day("2026-08-01")).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );

    let mut schedule = Schedule::default();
    assert_eq!(
        schedule.step(&context.state, today, Timestamp::now()).await,
        Step::Created
    );
    assert_eq!(status(&context).await["backups"][0]["restorable"], true);
    assert_eq!(kept_days(&context), [today]);
}

#[tokio::test]
async fn a_backup_kept_from_blocking_for_a_day_is_reported() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    let start = Timestamp::now();
    let mut schedule = Schedule::default();
    let staging = context.state.try_acquire_staged_artifact().unwrap();

    assert_eq!(
        schedule.step(&context.state, today, start).await,
        Step::Busy
    );
    let almost = start + 23.hours();
    assert_eq!(
        schedule.step(&context.state, today, almost).await,
        Step::Busy
    );
    assert_eq!(status(&context).await["last_failure_at"], Value::Null);

    let a_day = start + 24.hours();
    assert_eq!(
        schedule.step(&context.state, today, a_day).await,
        Step::Failed
    );
    assert!(status(&context).await["last_failure_at"].is_string());

    // Once the area is free again the backup is made and the warning goes away.
    drop(staging);
    let later = a_day + 1.hour();
    assert_eq!(
        schedule.step(&context.state, today, later).await,
        Step::Created
    );
    assert_eq!(status(&context).await["last_failure_at"], Value::Null);
}

#[tokio::test]
async fn turning_backups_off_keeps_the_copies_until_the_owner_deletes_them() {
    let context = TestContext::new();
    let day = date(2026, 8, 1);
    Schedule::default()
        .step(&context.state, day, Timestamp::now())
        .await;
    let stranger = context
        .state
        .profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join("my-notes.txt");
    fs::write(&stranger, "mine").unwrap();

    let off = context
        .request(set_enabled(false, &Uuid::new_v4().to_string()))
        .await;
    assert_eq!(json(off).await["backups"][0]["date"], "2026-08-01");
    assert_eq!(kept_days(&context), [day]);

    let delete = || {
        authenticated(Method::DELETE, STATUS)
            .body(Body::empty())
            .unwrap()
    };
    // A running transfer owns the staging area; deleting waits for nothing and is refused.
    let staging = context.state.try_acquire_staged_artifact().unwrap();
    assert_eq!(
        context.request(delete()).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(kept_days(&context), [day]);
    drop(staging);

    let (entered, enumerated) = tokio::sync::oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    *context.state.test_hooks.backups_enumerated.lock().unwrap() = Some(Box::new(move || {
        entered.send(()).unwrap();
        resume.recv().unwrap();
    }));
    let deleting = tokio::spawn(context.app.clone().oneshot(delete()));
    tokio::time::timeout(BACKUP_WAIT_LIMIT, enumerated)
        .await
        .unwrap()
        .unwrap();
    // Toggle from a second client while the deletion is paused with files still on disk.
    let on = context
        .request(set_enabled(true, &Uuid::new_v4().to_string()))
        .await;
    assert_eq!(on.status(), StatusCode::OK);
    let on = json(on).await;
    assert_eq!(on["enabled"], true);
    assert_eq!(on["backups"][0]["date"], "2026-08-01");
    let deleted = with_full_storage(&context, async {
        release.send(()).unwrap();
        deleting.await.unwrap().unwrap()
    })
    .await;
    assert_eq!(deleted.status(), StatusCode::OK);
    let deleted = json(deleted).await;
    assert_eq!(deleted["enabled"], true);
    assert_eq!(deleted["backups"], json!([]));
    assert!(kept_days(&context).is_empty());
    assert!(stranger.exists());
    assert!(staging_is_empty(&context));

    let (_, token, _) = create_automation_via_api(&context, &["read", "write", "data"]).await;
    let refused = context
        .request(
            bearer(Method::DELETE, STATUS, &token)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn cancelling_deletion_holds_the_lease_and_profile_until_cleanup_finishes() {
    let context = TestContext::new();
    let day = date(2026, 8, 1);
    assert_eq!(
        Schedule::default()
            .step(&context.state, day, Timestamp::now())
            .await,
        Step::Created
    );
    let (entered, enumerated) = tokio::sync::oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    *context.state.test_hooks.backups_enumerated.lock().unwrap() = Some(Box::new(move || {
        entered.send(()).unwrap();
        resume.recv().unwrap();
    }));
    let app = context.app.clone();
    let waiter = tokio::spawn(
        app.oneshot(
            authenticated(Method::DELETE, STATUS)
                .body(Body::empty())
                .unwrap(),
        ),
    );
    tokio::time::timeout(BACKUP_WAIT_LIMIT, enumerated)
        .await
        .unwrap()
        .unwrap();
    waiter.abort();
    assert!(waiter.await.unwrap_err().is_cancelled());
    assert!(context.state.try_acquire_staged_artifact().is_none());
    let transfers = Arc::clone(&context.state.transfers);
    let root = context.into_directory();
    let cleanup = TestDirectoryCleanup(Some(root.clone()));
    let profile = root.join("profile");
    assert!(matches!(
        ProfileOwner::open(&profile),
        Err(junban_storage::OpenError::AlreadyOwned)
    ));
    release.send(()).unwrap();
    wait_until("the deletion lease to be released", || {
        !transfers.staged_artifact_active.load(Ordering::Acquire)
    })
    .await;
    wait_until("the deleting job to release the profile", || {
        ProfileOwner::open(&profile).is_ok()
    })
    .await;
    assert!(list_automatic_backups(&profile).unwrap().is_empty());
    drop(cleanup);
}

// Only a hang should fail: each backup syncs files, which takes seconds on a busy disk.
const BACKUP_WAIT_LIMIT: Duration = Duration::from_secs(30);

async fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + BACKUP_WAIT_LIMIT;
    while !done() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn pin_backup_day(context: &TestContext, day: Date) {
    *context.state.automatic_backups.clock.lock().unwrap() = Some(
        day.at(12, 0, 0, 0)
            .to_zoned_datetime(jiff::tz::TimeZone::UTC)
            .unwrap(),
    );
}

async fn await_step(steps: &mut tokio::sync::watch::Receiver<Option<Step>>, step: Step) {
    tokio::time::timeout(
        BACKUP_WAIT_LIMIT,
        steps.wait_for(|seen| *seen == Some(step)),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn a_theme_commit_does_not_bypass_startup_or_retry_a_failed_backup() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    pin_backup_day(&context, today);
    let blocker = context
        .state
        .profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join(format!("automatic-{today}.junban-backup"));
    junban_storage::ensure_private_dir(blocker.parent().unwrap()).unwrap();
    fs::create_dir(&blocker).unwrap();
    assert_eq!(
        context
            .request(set_enabled(false, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    let mut changes = context
        .state
        .automatic_backups
        .repository
        .automatic_backup_changes();
    let mut steps = context.state.automatic_backups.steps.subscribe();
    let scheduler = crate::automatic_backups::start(
        context.state.clone(),
        CancellationToken::new(),
        Timing::PRODUCTION,
    );
    let theme = |name: &str| {
        operation_header(authenticated(Method::PATCH, "/api/v1/settings"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "fields": {"theme": name} }).to_string()))
            .unwrap()
    };
    assert_eq!(
        context.request(theme("dark")).await.status(),
        StatusCode::OK
    );
    // The repository publishes before returning a successful mutation, so a second
    // receiver of the scheduler's real signal can assert *absence* without sleeping.
    assert!(!changes.has_changed().unwrap());
    assert!(steps.borrow().is_none());
    assert_eq!(
        context
            .request(set_enabled(true, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    await_step(&mut steps, Step::Failed).await;
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();
    fs::remove_dir(blocker).unwrap();
    assert_eq!(
        context.request(theme("light")).await.status(),
        StatusCode::OK
    );
    // An idempotent PUT of the current value must not bypass the retry delay either.
    assert_eq!(
        context
            .request(set_enabled(true, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    assert!(!changes.has_changed().unwrap());
    scheduler.stop().await;
    assert_eq!(*steps.borrow(), Some(Step::Failed));
    assert!(kept_days(&context).is_empty());
}

#[tokio::test]
async fn a_disconnected_enable_wakes_the_disabled_scheduler_after_commit() {
    let context = TestContext::new();
    let day = date(2026, 8, 1);
    pin_backup_day(&context, day);
    assert_eq!(
        context
            .request(set_enabled(false, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    let mut steps = context.state.automatic_backups.steps.subscribe();
    let scheduler = crate::automatic_backups::start(
        context.state.clone(),
        CancellationToken::new(),
        Timing::QUICK,
    );
    await_step(&mut steps, Step::Disabled).await;
    assert!(kept_days(&context).is_empty());

    // The handler's first await dispatches the settings mutation. Hold the SQLite
    // write lock so it cannot commit until after the requesting future is dropped.
    let blocker =
        rusqlite::Connection::open(context.state.profile_dir.join("junban.sqlite3")).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let request = set_enabled(true, &Uuid::new_v4().to_string());
    let mut handler = Box::pin(crate::routes::automatic_backups::set_automatic_backups(
        axum::extract::State(context.state.clone()),
        axum::extract::Extension(RequestId("abandoned-enable".into())),
        request.into_parts().0.headers,
        Ok(axum::Json(crate::dto::SetAutomaticBackupsRequest {
            enabled: true,
        })),
    ));
    assert!(
        handler
            .as_mut()
            .poll(&mut Context::from_waker(std::task::Waker::noop()))
            .is_pending()
    );
    drop(handler);
    blocker.execute_batch("COMMIT").unwrap();
    await_step(&mut steps, Step::Created).await;
    assert_eq!(kept_days(&context), [day]);
    assert!(staging_is_empty(&context));
    scheduler.stop().await;
}

#[tokio::test]
async fn the_same_scheduler_rechecks_on_enable_but_honours_a_deletion_until_tomorrow() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    let tomorrow = date(2026, 8, 2);
    pin_backup_day(&context, today);
    let mut steps = context.state.automatic_backups.steps.subscribe();
    let scheduler = crate::automatic_backups::start(
        context.state.clone(),
        CancellationToken::new(),
        Timing::QUICK,
    );
    await_step(&mut steps, Step::Created).await;
    let delete = || {
        authenticated(Method::DELETE, STATUS)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        context
            .request(set_enabled(false, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    await_step(&mut steps, Step::Disabled).await;
    assert_eq!(context.request(delete()).await.status(), StatusCode::OK);
    assert!(kept_days(&context).is_empty());
    assert_eq!(
        context
            .request(set_enabled(true, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    await_step(&mut steps, Step::Created).await;
    assert_eq!(kept_days(&context), [today]);
    assert_eq!(context.request(delete()).await.status(), StatusCode::OK);
    await_step(&mut steps, Step::Skipped).await;
    assert!(kept_days(&context).is_empty());
    // A manual backup must remain possible with the local suppression recorded.
    let backup = context.state.service.create_backup().await.unwrap();
    drop(context.state.service.prepare_restore(backup).await.unwrap());
    // An enabled delete recorded a real skip. Toggling off and on must clear it,
    // even on the same day in the same running owner.
    assert_eq!(
        context
            .request(set_enabled(false, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    await_step(&mut steps, Step::Disabled).await;
    assert_eq!(
        context
            .request(set_enabled(true, &Uuid::new_v4().to_string()))
            .await
            .status(),
        StatusCode::OK
    );
    await_step(&mut steps, Step::Created).await;
    assert_eq!(kept_days(&context), [today]);
    assert_eq!(context.request(delete()).await.status(), StatusCode::OK);
    await_step(&mut steps, Step::Skipped).await;
    pin_backup_day(&context, tomorrow);
    await_step(&mut steps, Step::Created).await;
    assert_eq!(kept_days(&context), [tomorrow]);
    scheduler.stop().await;
    let database =
        rusqlite::Connection::open(context.state.profile_dir.join("junban.sqlite3")).unwrap();
    let rows: i64 = database
        .query_row(
            "SELECT COUNT(*) FROM app_settings WHERE key <> 'settings_json'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        rows, 0,
        "no scheduler-only row should remain after its day passes"
    );
}

#[tokio::test]
async fn a_deleted_backup_is_not_recreated_after_a_same_day_restart() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    pin_backup_day(&context, today);
    assert_eq!(
        Schedule::default()
            .step(&context.state, today, Timestamp::now())
            .await,
        Step::Created
    );
    let delete = authenticated(Method::DELETE, STATUS)
        .body(Body::empty())
        .unwrap();
    assert_eq!(context.request(delete).await.status(), StatusCode::OK);
    let reopened = context.reopen();
    assert_eq!(
        Schedule::default()
            .step(&reopened.state, today, Timestamp::now())
            .await,
        Step::Skipped
    );
    assert!(kept_days(&reopened).is_empty());
}

#[tokio::test]
async fn the_running_scheduler_retries_a_failed_backup_without_a_restart() {
    let context = TestContext::new();
    let today = date(2026, 8, 1);
    pin_backup_day(&context, today);
    let blocker = context
        .state
        .profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join(format!("automatic-{today}.junban-backup"));
    junban_storage::ensure_private_dir(blocker.parent().unwrap()).unwrap();
    fs::create_dir(&blocker).unwrap();

    let scheduler = crate::automatic_backups::start(
        context.state.clone(),
        CancellationToken::new(),
        Timing::QUICK,
    );
    wait_until("the failure to be reported", || {
        context.state.automatic_backups.last_failure().is_some()
    })
    .await;
    assert!(kept_days(&context).is_empty());

    fs::remove_dir(&blocker).unwrap();
    // Today's file appears before the attempt ends: its folder is synced and old copies
    // are rotated first. Clearing the failure is the attempt's last step, so wait for it.
    wait_until("the retry to succeed", || {
        context.state.automatic_backups.last_failure().is_none()
    })
    .await;
    assert_eq!(kept_days(&context), [today]);
    scheduler.stop().await;
}
