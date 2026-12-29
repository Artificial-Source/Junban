//! Storage integration coverage for repository behavior.

use std::{fs, path::PathBuf};

use jiff::{Timestamp, ToSpan, tz::TimeZone};
use junban_app::{
    BulkAction, CaptureDefaults, EventCatchUp, MoveTarget, OrderAnchor, ProjectDraft, ReorderScope,
    Repository, RepositoryError, SectionDraft, TagDraft, TaskListAsOf, TaskPatch, TemplateApply,
    TemplateDraft, TemporalContext,
};
use junban_domain::{
    CommentBody, CommentId, DEFAULT_REMINDER_LEASE_SECS, EntityName, EstimatedMinutes, HexColor,
    MAX_ANALYSIS_TASK_READ, MAX_BULK_IDS, MAX_REMINDER_CLAIM_LIMIT, MarkdownText, OperationId,
    Priority, ProjectId, RelationKind, ReminderChannel, ReminderFailureCode,
    ReminderOccurrenceState, SortOrder, TagId, TagName, TaskCursor, TaskDraft, TaskId, TaskQuery,
    TaskSort, TaskStatus, TaskTitle, TaskViewPreset, TemplateId, ValidationError, WeekStart,
    weekly_review_summary,
};
use uuid::Uuid;

use super::*;
use std::sync::{Arc, Mutex};

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        Self(crate::temp_profile())
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn operation() -> OperationId {
    OperationId::parse(&Uuid::new_v4().to_string()).unwrap()
}

fn on_today() -> CaptureDefaults {
    CaptureDefaults {
        today_default: true,
        ..CaptureDefaults::default()
    }
}

fn now() -> Timestamp {
    "2026-07-28T12:00:00Z".parse().unwrap()
}

fn temporal() -> TemporalContext {
    TemporalContext::new("2026-07-28".parse().unwrap(), TimeZone::UTC)
}

fn list_as_of(date: jiff::civil::Date) -> TaskListAsOf {
    TaskListAsOf::for_local_date(date, &TimeZone::UTC).unwrap()
}

fn list_as_of_str(date: &str) -> TaskListAsOf {
    list_as_of(date.parse().unwrap())
}

fn draft(title: &str) -> TaskDraft {
    TaskDraft::new(TaskTitle::new(title).unwrap())
}

async fn create_simple(repo: &SqliteRepository, title: &str) -> CommittedMutation {
    repo.create_task(operation(), TaskId::new(), draft(title), now())
        .await
        .unwrap()
}

async fn create_draft(repo: &SqliteRepository, draft: TaskDraft) -> TaskId {
    repo.create_task(operation(), TaskId::new(), draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id
}

async fn view_titles(
    repo: &SqliteRepository,
    view: TaskViewPreset,
    as_of_date: jiff::civil::Date,
) -> Vec<String> {
    let mut query = TaskQuery::new().with_limit(100).unwrap();
    query.view = Some(view);
    let mut titles = repo
        .list_tasks(query, list_as_of(as_of_date))
        .await
        .unwrap()
        .tasks
        .into_iter()
        .map(|task| task.title.to_string())
        .collect::<Vec<_>>();
    titles.sort();
    titles
}

#[tokio::test]
async fn capture_replays_original_task_and_tag_after_midnight_and_can_undo() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let op = operation();
    let before = now().to_zoned_datetime(TimeZone::UTC);
    let after = "2026-07-29T10:00:00Z"
        .parse::<Timestamp>()
        .unwrap()
        .to_zoned_datetime(TimeZone::UTC);
    let input = "Review proposal #followup today";
    let first = repo
        .capture_task(op, input.into(), CaptureDefaults::default(), before)
        .await
        .unwrap();
    let tag = first.task().unwrap().tag_ids[0];
    repo.patch_tag(
        operation(),
        tag,
        junban_app::TagPatch {
            name: Some(TagName::new("renamed").unwrap()),
            ..Default::default()
        },
        after.timestamp(),
    )
    .await
    .unwrap();
    let replay = repo
        .capture_task(op, input.into(), CaptureDefaults::default(), after.clone())
        .await
        .unwrap();
    assert_eq!(first, replay);
    let task = replay.task().unwrap();
    assert_eq!(task.due_date.unwrap().to_string(), "2026-07-28");
    assert_eq!(repo.list_catalog().await.unwrap().tags.len(), 1);
    assert_eq!(
        repo.capture_task(
            op,
            "Different".into(),
            CaptureDefaults::default(),
            after.clone()
        )
        .await
        .unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
    repo.undo(op, operation(), after.timestamp()).await.unwrap();
    assert!(matches!(
        repo.get_task(task.id).await,
        Err(RepositoryError::NotFound)
    ));
    assert!(
        view_titles(&repo, TaskViewPreset::Today, after.date())
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn rejected_capture_does_not_leave_a_tag_or_poison_the_receipt() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let clock = now().to_zoned_datetime(TimeZone::UTC);
    let db = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    db.execute_batch("CREATE TRIGGER reject_task BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'injected task failure'); END").unwrap();
    let op = operation();
    let input = "Add indexes #storage";
    assert!(
        repo.capture_task(op, input.into(), on_today(), clock.clone())
            .await
            .is_err()
    );
    assert!(repo.list_catalog().await.unwrap().tags.is_empty());
    db.execute_batch("DROP TRIGGER reject_task").unwrap();
    let saved = repo
        .capture_task(op, input.into(), on_today(), clock.clone())
        .await
        .unwrap();
    assert_eq!(saved.task().unwrap().due_date, Some(clock.date()));
    assert_eq!(saved.task().unwrap().tag_ids.len(), 1);
}

#[tokio::test]
async fn capture_matches_one_project_ignoring_case_and_rejects_a_shared_or_missing_name() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let clock = now().to_zoned_datetime(TimeZone::UTC);
    let mut ids = Vec::new();
    for name in [" École ", "Work", "work"] {
        let id = ProjectId::new();
        repo.create_project(operation(), id, project_draft(name), now())
            .await
            .unwrap();
        ids.push(id);
    }
    let capture = |input: &str| {
        repo.capture_task(
            operation(),
            input.into(),
            CaptureDefaults::default(),
            clock.clone(),
        )
    };

    let saved = capture("Lire +éCOLE").await.unwrap();
    assert_eq!(saved.task().unwrap().project_id, Some(ids[0]));
    let name_error = |error: ValidationError| Err(RepositoryError::Validation(error));
    assert_eq!(
        capture("Plan +WORK").await,
        name_error(ValidationError::AmbiguousName {
            field: "project",
            name: "WORK".into()
        })
    );
    assert_eq!(
        capture("Plan +Wrk #orphan").await,
        name_error(ValidationError::UnknownName {
            field: "project",
            name: "Wrk".into()
        })
    );
    assert!(repo.list_catalog().await.unwrap().tags.is_empty());
}

#[tokio::test]
async fn capture_fills_only_what_the_text_leaves_out() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let clock = now().to_zoned_datetime(TimeZone::UTC);
    let mut ids = Vec::new();
    for name in ["Home", "Work"] {
        let id = ProjectId::new();
        repo.create_project(operation(), id, project_draft(name), now())
            .await
            .unwrap();
        ids.push(id);
    }
    let viewing_home = CaptureDefaults {
        project_id: Some(ids[0]),
        ..on_today()
    };
    let capture =
        |input: &str| repo.capture_task(operation(), input.into(), viewing_home, clock.clone());

    // Someday is a flag, not a date: Today's box still puts the task on today.
    let plain = capture("Water plants someday").await.unwrap();
    let plain = plain.task().unwrap();
    assert_eq!(plain.due_date, Some(clock.date()));
    assert!(plain.someday);
    assert_eq!(plain.project_id, Some(ids[0]));

    let named = capture("Plan launch +work tomorrow").await.unwrap();
    let named = named.task().unwrap();
    assert_eq!(named.due_date, Some(clock.date().tomorrow().unwrap()));
    assert_eq!(named.project_id, Some(ids[1]));
}

#[tokio::test]
async fn capture_refuses_a_day_nobody_reviewed_but_still_replays_a_saved_one() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let reviewed = now().to_zoned_datetime(TimeZone::UTC);
    let next_day = "2026-07-29T00:00:01Z"
        .parse::<Timestamp>()
        .unwrap()
        .to_zoned_datetime(TimeZone::UTC);
    let defaults = CaptureDefaults {
        expected_as_of_date: Some(reviewed.date()),
        ..on_today()
    };
    let input = "Call the dentist";
    let op = operation();
    let saved = repo
        .capture_task(op, input.into(), defaults, reviewed)
        .await
        .unwrap();
    assert_eq!(
        repo.capture_task(op, input.into(), defaults, next_day.clone())
            .await
            .unwrap(),
        saved
    );
    assert_eq!(
        repo.capture_task(operation(), input.into(), defaults, next_day.clone())
            .await,
        Err(RepositoryError::Validation(ValidationError::Invalid {
            field: "expected_as_of_date",
            reason: "the owner's day has changed since it was reviewed",
        }))
    );
    assert_eq!(
        view_titles(&repo, TaskViewPreset::Today, next_day.date()).await,
        [input]
    );
}

#[tokio::test]
async fn final_sigma_project_name_resolves_for_capture_filter_and_import() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let clock = now().to_zoned_datetime(TimeZone::UTC);
    let capture = || {
        repo.capture_task(
            operation(),
            "Plan +ΟΣ".into(),
            CaptureDefaults::default(),
            clock.clone(),
        )
    };

    let later = ProjectId::new();
    let mut project = project_draft(" ΟΣ ");
    project.sort_order = SortOrder::new(2);
    repo.create_project(operation(), later, project, now())
        .await
        .unwrap();
    assert_eq!(
        capture().await.unwrap().task().unwrap().project_id,
        Some(later)
    );

    // This independently created project appears first in the sidebar, not first by insertion.
    let first = ProjectId::new();
    repo.create_project(operation(), first, project_draft("ΟΣ"), now())
        .await
        .unwrap();
    assert_eq!(
        capture().await.unwrap_err(),
        RepositoryError::Validation(ValidationError::AmbiguousName {
            field: "project",
            name: "ΟΣ".into(),
        })
    );

    let content = r#"{"tasks":[{"title":"Imported","project":"ος"}]}"#;
    let imported = repo
        .apply_import(
            operation(),
            TransferApply {
                format: TransferFormat::Json,
                fingerprint: junban_domain::content_fingerprint(content),
                content: content.into(),
                project_name_mapping: vec![],
                tag_name_mapping: vec![],
            },
            now(),
        )
        .await
        .unwrap();
    let imported = repo
        .get_task(imported.event.affected.task_ids[0])
        .await
        .unwrap();
    assert_eq!(imported.project_id, Some(first));
    assert_eq!(repo.list_catalog().await.unwrap().projects.len(), 2);

    let mut query = TaskQuery::new();
    query.filter.project_name = Some(EntityName::new(" ΟΣ ").unwrap());
    let page = repo
        .list_tasks(query, list_as_of(clock.date()))
        .await
        .unwrap();
    assert_eq!(page.tasks, [imported]);
}

#[tokio::test]
async fn analysis_snapshot_hydrates_tasks_tags_and_current_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let first_tag = TagId::new();
    let second_tag = TagId::new();
    for (id, name) in [(first_tag, "first"), (second_tag, "second")] {
        repository
            .create_tag(
                operation(),
                id,
                TagDraft {
                    name: TagName::new(name).unwrap(),
                    color: HexColor::new("#123456").unwrap(),
                },
                now(),
            )
            .await
            .unwrap();
    }

    let mut rich = draft("rich");
    rich.description = MarkdownText::new("description").unwrap();
    rich.due_date = Some("2026-07-30".parse().unwrap());
    rich.deadline = Some("2026-07-31T12:00:00Z".parse().unwrap());
    rich.someday = true;
    rich.tag_ids = vec![second_tag, first_tag];
    let rich_id = create_draft(&repository, rich).await;
    let plain_id = create_simple(&repository, "plain").await.task().unwrap().id;
    let expected_revision = repository.diagnostics().await.unwrap().revision;
    let expected = vec![
        repository.get_task(rich_id).await.unwrap(),
        repository.get_task(plain_id).await.unwrap(),
    ];

    let snapshot = repository
        .list_analysis_tasks(list_as_of_str("2026-07-28"), AnalysisTaskScope::History)
        .await
        .unwrap();

    assert_eq!(snapshot.revision, expected_revision as u64);
    assert_eq!(snapshot.tasks, expected);
    assert_eq!(snapshot.tasks[0].tag_ids, vec![second_tag, first_tag]);
}

#[tokio::test]
async fn weekly_cancellation_transition_survives_edits_reopen_recancel_and_replay() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let task_id = repository
        .create_task(
            operation(),
            TaskId::new(),
            draft("Cancelled task"),
            "2026-02-28T12:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let done_id = repository
        .create_task(
            operation(),
            TaskId::new(),
            draft("Completed task"),
            "2026-02-28T12:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .complete_task(
            operation(),
            done_id,
            "2026-03-04T12:00:00Z".parse().unwrap(),
            temporal(),
        )
        .await
        .unwrap();

    let cancellation_op = operation();
    let cancelled = repository
        .cancel_task(
            cancellation_op,
            task_id,
            "2026-03-07T23:59:59Z".parse().unwrap(),
        )
        .await
        .unwrap();
    let replay = repository
        .cancel_task(
            cancellation_op,
            task_id,
            "2026-03-08T00:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        replay, cancelled,
        "exact retry must replay the original transition"
    );

    repository
        .patch_task(
            operation(),
            task_id,
            TaskPatch {
                title: Some(TaskTitle::new("Edited after cancellation").unwrap()),
                ..TaskPatch::default()
            },
            "2026-03-08T00:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap();

    let weekly = |today: &'static str| {
        let repository = repository.clone();
        async move {
            let tasks = repository
                .list_analysis_tasks(list_as_of_str(today), AnalysisTaskScope::History)
                .await
                .unwrap()
                .tasks;
            weekly_review_summary(
                &tasks,
                &[],
                today.parse().unwrap(),
                WeekStart::Sunday,
                &TimeZone::UTC,
            )
            .unwrap()
        }
    };
    let first_week = weekly("2026-03-11").await;
    assert_eq!(first_week.cancelled_count, 1);
    assert_eq!(first_week.completion_rate_percent, 50);
    let second_week = weekly("2026-03-18").await;
    assert_eq!(
        second_week.cancelled_count, 0,
        "the edit does not move weeks"
    );

    repository
        .reopen_task(
            operation(),
            task_id,
            "2026-03-10T12:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(weekly("2026-03-11").await.cancelled_count, 0);

    let recancellation_op = operation();
    let recancelled = repository
        .cancel_task(
            recancellation_op,
            task_id,
            "2026-03-12T12:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap();
    let replay = repository
        .cancel_task(
            recancellation_op,
            task_id,
            "2026-03-13T12:00:00Z".parse().unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay, recancelled);
    let second_week = weekly("2026-03-18").await;
    assert_eq!(second_week.cancelled_count, 1);
    assert_eq!(second_week.completion_rate_percent, 0);
}

#[tokio::test]
async fn analysis_snapshot_rejects_more_than_the_task_read_limit() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    repository
        .execute_batch(
            "WITH digits(value) AS (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9))
             INSERT INTO tasks(id, title, status, created_at, updated_at, revision)
             SELECT printf('00000000-0000-4000-8000-%012d',
                           a.value * 10000 + b.value * 1000 + c.value * 100 + d.value * 10 + e.value),
                    'task', 'pending', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1
             FROM digits a CROSS JOIN digits b CROSS JOIN digits c CROSS JOIN digits d CROSS JOIN digits e
             LIMIT 20001;"
                .into(),
        )
        .await
        .unwrap();

    assert_eq!(
        repository
            .list_analysis_tasks(list_as_of_str("2026-07-28"), AnalysisTaskScope::History)
            .await,
        Err(RepositoryError::OperationTooLarge)
    );
    assert_eq!(MAX_ANALYSIS_TASK_READ, 20_000);
}

struct PlanningReadSink;

impl junban_app::EventSink for PlanningReadSink {
    fn publish(&self, _: junban_app::CommittedEvent) {
        panic!("a planning read must not publish an event");
    }
}

#[tokio::test]
async fn daily_planning_limits_candidates_not_workspace_history() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    repository
        .execute_batch(
            "WITH RECURSIVE history(value) AS (
                 VALUES(1) UNION ALL SELECT value + 1 FROM history WHERE value < 20001
             )
             INSERT INTO tasks(id, title, status, due_date, completed_at, created_at, updated_at, revision)
             SELECT printf('00000000-0000-4000-8000-%012d', value),
                    'history', 'completed', '2026-07-28',
                    '2026-07-27T12:00:00Z', '2026-07-01T12:00:00Z', '2026-07-27T12:00:00Z', 1
             FROM history;"
                .into(),
        )
        .await
        .unwrap();
    let today = jiff::civil::date(2026, 7, 28);
    let mut actionable = draft("Actionable");
    actionable.description = MarkdownText::new("Keep this body").unwrap();
    actionable.due_date = Some(today);
    let focus_id = create_draft(&repository, actionable).await;
    let focus = repository.get_task(focus_id).await.unwrap();
    let service = junban_app::JunbanService::new(
        std::sync::Arc::new(repository.clone()),
        std::sync::Arc::new(PlanningReadSink),
    );

    let page = service
        .daily_plan(today, None, &TimeZone::UTC)
        .await
        .unwrap();
    assert_eq!(page.focus_task_ids, [focus_id]);
    assert_eq!(page.focus_tasks.as_slice(), std::slice::from_ref(&focus));
    assert!(page.overdue_tasks.is_empty());

    repository
        .execute_batch(
            "UPDATE tasks SET status = 'pending', completed_at = NULL,
                    due_date = '2026-07-29' WHERE title = 'history';"
                .into(),
        )
        .await
        .unwrap();
    let page = service
        .daily_plan(today, None, &TimeZone::UTC)
        .await
        .unwrap();
    assert_eq!(page.focus_task_ids, [focus_id]);
    assert_eq!(page.focus_tasks.as_slice(), std::slice::from_ref(&focus));

    repository
        .execute_batch("UPDATE tasks SET due_date = '2026-07-27' WHERE title = 'history';".into())
        .await
        .unwrap();
    assert_eq!(
        service.daily_plan(today, None, &TimeZone::UTC).await,
        Err(junban_app::AppError::ResultLimitExceeded)
    );
}

#[tokio::test]
async fn end_of_day_snapshot_keeps_exact_local_completion_boundaries() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    repository
        .execute_batch(
            "WITH completions(n, title, instant) AS (VALUES
                 (1, 'Previous day', '2026-03-08T04:59:59.999999999Z'),
                 (2, 'First win', '2026-03-08T05:00:00Z'),
                 (3, 'Last win', '2026-03-09T03:59:59.999999999Z'),
                 (4, 'Next day', '2026-03-09T04:00:00Z')
             )
             INSERT INTO tasks(id, title, status, completed_at, created_at, updated_at, revision)
             SELECT printf('00000000-0000-4000-8000-%012d', n), title, 'completed', instant,
                    '2026-03-07T10:00:00Z', instant, 1
             FROM completions;"
                .into(),
        )
        .await
        .unwrap();
    let today = jiff::civil::date(2026, 3, 8);
    let tomorrow = jiff::civil::date(2026, 3, 9);
    let mut carry = draft("Carry");
    carry.due_date = Some(today);
    let carry_id = create_draft(&repository, carry).await;
    let mut next = draft("Tomorrow");
    next.due_date = Some(tomorrow);
    let next_id = create_draft(&repository, next).await;
    let service = junban_app::JunbanService::new(
        std::sync::Arc::new(repository),
        std::sync::Arc::new(PlanningReadSink),
    );
    let zone = TimeZone::get("America/New_York").unwrap();
    let page = service.end_of_day(today, None, &zone).await.unwrap();
    let wins: Vec<_> = page
        .win_tasks
        .iter()
        .map(|task| task.title.as_str())
        .collect();
    assert_eq!(wins, ["Last win", "First win"]);
    assert_eq!(page.carry_over_task_ids, [carry_id]);
    assert_eq!(page.tomorrow_task_ids, [next_id]);
}

#[tokio::test]
async fn migration_and_connection_pragmas_are_applied() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let diagnostics = owner.repository().diagnostics().await.unwrap();
    assert_eq!(diagnostics.migration, migration::CURRENT_SCHEMA_VERSION);
    assert_eq!(diagnostics.journal_mode, "wal");
    assert_eq!(diagnostics.foreign_keys, 1);
    assert_eq!(diagnostics.busy_timeout, 2_500);
    assert_eq!(diagnostics.synchronous, 1);
    assert_eq!(
        diagnostics.wal_autocheckpoint,
        crate::WAL_AUTOCHECKPOINT_PAGES
    );
    assert_eq!(
        diagnostics.journal_size_limit,
        crate::WAL_AUTOCHECKPOINT_PAGES * 4096
    );
}

/// SQLite defaults `wal_autocheckpoint` to 1000 pages (~4 MiB). Without an
/// explicit bound, PASSIVE auto-checkpoints of a multi-MiB WAL stall individual
/// commits for hundreds of milliseconds (measured 400–600 ms at ~4 MiB) and
/// dominate bulk/reorder p95 while leaving p50 near a few milliseconds.
///
/// Junban sets 250 pages (~1 MiB) so commit-path checkpoints stay small. The
/// tradeoff is more frequent checkpoints (slightly higher median write cost)
/// in exchange for avoiding multi-hundred-millisecond outliers. Durability
/// (`synchronous=NORMAL`) and single-owner writes are unchanged.
#[tokio::test]
async fn wal_autocheckpoint_is_bounded_below_sqlite_default() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let diagnostics = owner.repository().diagnostics().await.unwrap();
    assert_eq!(
        diagnostics.wal_autocheckpoint,
        crate::WAL_AUTOCHECKPOINT_PAGES
    );
    assert!(
        diagnostics.wal_autocheckpoint < 1000,
        "expected bound below SQLite's 1000-page default, got {}",
        diagnostics.wal_autocheckpoint
    );
    assert_eq!(
        diagnostics.journal_size_limit,
        crate::WAL_AUTOCHECKPOINT_PAGES * 4096
    );

    // Control: a fresh rusqlite WAL connection still uses the upstream default.
    let control_path = directory.0.join("control.sqlite3");
    let control = rusqlite::Connection::open(&control_path).unwrap();
    control.pragma_update(None, "journal_mode", "WAL").unwrap();
    let default_pages: i64 = control
        .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
        .unwrap();
    assert_eq!(default_pages, 1000);
}

#[test]
fn a_second_profile_owner_is_rejected_until_all_clones_drop() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    // A fork duplicates this description, not the application's worker handle.
    #[cfg(unix)]
    let _inherited_fd = repository.worker._lock.0.try_clone().unwrap();
    assert!(matches!(
        ProfileOwner::open(&directory.0),
        Err(OpenError::AlreadyOwned)
    ));
    drop(owner);
    assert!(matches!(
        ProfileOwner::open(&directory.0),
        Err(OpenError::AlreadyOwned)
    ));
    drop(repository);
    assert!(ProfileOwner::open(&directory.0).is_ok());
}

#[tokio::test]
async fn exact_replay_returns_original_result_and_mismatch_conflicts() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let op = operation();
    let first = repository
        .create_task(op, TaskId::new(), draft("First"), now())
        .await
        .unwrap();
    let replay = repository
        .create_task(op, TaskId::new(), draft("First"), now())
        .await
        .unwrap();
    assert_eq!(replay, first);
    assert_eq!(
        repository
            .list_tasks(
                TaskQuery::new().with_limit(100).unwrap(),
                list_as_of_str("2026-07-28")
            )
            .await
            .unwrap()
            .tasks
            .len(),
        1
    );
    assert_eq!(
        repository
            .create_task(op, TaskId::new(), draft("Different"), now())
            .await,
        Err(RepositoryError::IdempotencyMismatch)
    );
    let diagnostics = repository.diagnostics().await.unwrap();
    assert_eq!((diagnostics.tasks, diagnostics.receipts), (1, 1));
    assert_eq!(
        (
            diagnostics.activity,
            diagnostics.events,
            diagnostics.revision
        ),
        (1, 1, 1)
    );
}

#[tokio::test]
async fn mutations_write_effect_receipt_activity_revision_and_event_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let created = create_simple(&repository, "Task").await;
    let id = created.task().unwrap().id;
    repository
        .complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    let diagnostics = repository.diagnostics().await.unwrap();
    assert_eq!((diagnostics.tasks, diagnostics.receipts), (1, 2));
    assert_eq!(
        (
            diagnostics.activity,
            diagnostics.events,
            diagnostics.revision
        ),
        (2, 2, 2)
    );
    let events = repository.list_events(1).await.unwrap();
    match events {
        EventCatchUp::Page {
            events,
            has_more,
            latest_revision,
        } => {
            assert_eq!(events.len(), 1);
            assert!(!has_more);
            assert_eq!(latest_revision, 2);
            assert_eq!(events[0].event_type.as_str(), "task.completed");
        }
        EventCatchUp::ResyncRequired { .. } => panic!("expected page"),
    }
}

#[tokio::test]
async fn restoring_an_empty_snapshot_retires_later_tasks_and_their_receipts() {
    let directory = TestDir::new();
    let op = operation();
    let removed = TaskId::new();
    let before_restore = {
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        repo.create_task(op, removed, draft("Only after backup"), now())
            .await
            .unwrap();
        let before_restore = repo.get_sync_state().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        before_restore
    };

    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let restored = repo.get_sync_state().await.unwrap();
    assert_ne!(restored.event_epoch, before_restore.event_epoch);
    assert_eq!(restored.revision, 0);
    assert_eq!(repo.get_task(removed).await, Err(RepositoryError::NotFound));

    // A receipt from the discarded timeline must not acknowledge a nonexistent task.
    let replacement = TaskId::new();
    let result = repo
        .create_task(op, replacement, draft("Only after backup"), now())
        .await
        .unwrap();
    assert_eq!(result.task().unwrap().id, replacement);
    assert_eq!(repo.get_task(replacement).await.unwrap().revision, 1);
}

#[tokio::test]
async fn restart_preserves_tasks_receipts_events_and_deleted_replays() {
    let directory = TestDir::new();
    let create_op = operation();
    let delete_op = operation();
    let (id, deleted) = {
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repository = owner.repository();
        let created = repository
            .create_task(create_op, TaskId::new(), draft("Persistent"), now())
            .await
            .unwrap();
        let id = created.task().unwrap().id;
        let deleted = repository.delete_task(delete_op, id, now()).await.unwrap();
        (id, deleted)
    };
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    assert!(
        repository
            .list_tasks(
                TaskQuery::new().with_limit(100).unwrap(),
                list_as_of_str("2026-07-28")
            )
            .await
            .unwrap()
            .tasks
            .is_empty()
    );
    match repository.list_events(0).await.unwrap() {
        EventCatchUp::Page { events, .. } => assert_eq!(events.len(), 2),
        EventCatchUp::ResyncRequired { .. } => panic!("expected page"),
    }
    assert_eq!(
        repository
            .delete_task(delete_op, id, now().checked_add(1.seconds()).unwrap())
            .await
            .unwrap(),
        deleted
    );
}

#[tokio::test]
async fn a_burst_larger_than_the_worker_queue_waits_instead_of_failing() {
    use std::task::{Context, Poll, Waker};

    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let mut context = Context::from_waker(Waker::noop());
    // Hold the single SQLite worker so the whole burst lines up behind it.
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    let mut blocker = repository.block_worker(entered, released);
    assert!(blocker.as_mut().poll(&mut context).is_pending());
    blocked.recv_timeout(Duration::from_secs(5)).unwrap();

    let mut burst = (0..WORKER_QUEUE_CAPACITY * 2)
        .map(|i| {
            repository.create_task(
                operation(),
                TaskId::new(),
                draft(&format!("Burst {i}")),
                now(),
            )
        })
        .collect::<Vec<_>>();
    for call in &mut burst {
        assert!(matches!(call.as_mut().poll(&mut context), Poll::Pending));
    }
    release.send(()).unwrap();
    blocker.await.unwrap();
    for call in burst {
        call.await.unwrap();
    }
    let page = repository
        .list_tasks(
            TaskQuery::new().with_limit(100).unwrap(),
            list_as_of_str("2026-07-28"),
        )
        .await
        .unwrap();
    assert_eq!(page.tasks.len(), WORKER_QUEUE_CAPACITY * 2);
}

#[tokio::test]
async fn a_full_queue_bounds_the_wait_and_plugin_callbacks_never_wait() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    let mut blocker = repository.block_worker(entered, released);
    assert!(blocker.as_mut().poll(&mut context).is_pending());
    blocked.recv_timeout(Duration::from_secs(5)).unwrap();
    // Fill every queue slot behind the blocked worker.
    let mut queued = (0..WORKER_QUEUE_CAPACITY)
        .map(|i| {
            repository.create_task(
                operation(),
                TaskId::new(),
                draft(&format!("Held {i}")),
                now(),
            )
        })
        .collect::<Vec<_>>();
    for call in &mut queued {
        assert!(call.as_mut().poll(&mut context).is_pending());
    }

    let started = std::time::Instant::now();
    let refused = repository
        .create_task(operation(), TaskId::new(), draft("Refused"), now())
        .await;
    assert!(started.elapsed() >= QUEUE_WAIT);
    assert!(matches!(refused, Err(RepositoryError::Busy)));

    // Plugin callbacks have their own deadlines, so they must not wait at all.
    let started = std::time::Instant::now();
    let refused = crate::without_queue_wait(repository.create_task(
        operation(),
        TaskId::new(),
        draft("Refused fast"),
        now(),
    ))
    .await;
    assert!(started.elapsed() < QUEUE_WAIT / 4);
    assert!(matches!(refused, Err(RepositoryError::Busy)));

    release.send(()).unwrap();
    blocker.await.unwrap();
    for call in queued {
        call.await.unwrap();
    }
}

#[tokio::test]
async fn p2_api_002_create_constraints_are_stable_conflicts() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();

    let task_id = TaskId::new();
    repository
        .create_task(operation(), task_id, draft("First"), now())
        .await
        .unwrap();
    assert_eq!(
        repository
            .create_task(operation(), task_id, draft("Second"), now())
            .await,
        Err(RepositoryError::Conflict)
    );

    let comment_id = CommentId::new();
    repository
        .create_comment(
            operation(),
            comment_id,
            task_id,
            CommentBody::new("First").unwrap(),
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository
            .create_comment(
                operation(),
                comment_id,
                task_id,
                CommentBody::new("Second").unwrap(),
                now(),
            )
            .await,
        Err(RepositoryError::Conflict)
    );

    let project_id = ProjectId::new();
    repository
        .create_project(operation(), project_id, project_draft("First"), now())
        .await
        .unwrap();
    assert_eq!(
        repository
            .create_project(operation(), project_id, project_draft("Second"), now())
            .await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn failed_activity_insert_rolls_back_every_mutation_row() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    repository
        .execute_batch(
            "CREATE TRIGGER fail_activity BEFORE INSERT ON task_activity
             BEGIN SELECT RAISE(ABORT, 'injected rollback'); END;"
                .to_owned(),
        )
        .await
        .unwrap();
    assert!(matches!(
        repository
            .create_task(operation(), TaskId::new(), draft("Rollback"), now())
            .await,
        Err(RepositoryError::Storage(_))
    ));
    let diagnostics = repository.diagnostics().await.unwrap();
    assert_eq!((diagnostics.tasks, diagnostics.receipts), (0, 0));
    assert_eq!(
        (
            diagnostics.activity,
            diagnostics.events,
            diagnostics.revision
        ),
        (0, 0, 0)
    );
}

#[tokio::test]
async fn status_transitions_and_invalid_transition_conflict() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let id = create_simple(&repository, "T").await.task().unwrap().id;
    repository
        .complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    assert_eq!(
        repository
            .complete_task(operation(), id, now(), temporal())
            .await,
        Err(RepositoryError::Conflict)
    );
    repository
        .reopen_task(operation(), id, now())
        .await
        .unwrap();
    repository
        .cancel_task(operation(), id, now())
        .await
        .unwrap();
    assert_eq!(
        repository
            .uncomplete_task(operation(), id, now(), temporal())
            .await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn parent_completion_cascades_pending_descendants_only() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let parent = create_simple(&repository, "P").await.task().unwrap().id;
    let mut child_draft = draft("C");
    child_draft.parent_id = Some(parent);
    let child = repository
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let mut cancelled_draft = draft("X");
    cancelled_draft.parent_id = Some(parent);
    let cancelled = repository
        .create_task(operation(), TaskId::new(), cancelled_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .cancel_task(operation(), cancelled, now())
        .await
        .unwrap();
    let mutation = repository
        .complete_task(operation(), parent, now(), temporal())
        .await
        .unwrap();
    assert_eq!(mutation.event.affected.task_ids.len(), 2);
    assert_eq!(
        repository.get_task(child).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(
        repository.get_task(cancelled).await.unwrap().status,
        TaskStatus::Cancelled
    );
    assert!(mutation.event.resync.tasks);
}

#[tokio::test]
async fn delete_removes_subtree_and_undo_restores_closure() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let parent = create_simple(&repository, "P").await.task().unwrap().id;
    let mut child_draft = draft("C");
    child_draft.parent_id = Some(parent);
    let child = repository
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .create_comment(
            operation(),
            junban_domain::CommentId::new(),
            parent,
            junban_domain::CommentBody::new("hi").unwrap(),
            now(),
        )
        .await
        .unwrap();
    let delete_op = operation();
    repository
        .delete_task(delete_op, parent, now())
        .await
        .unwrap();
    assert!(matches!(
        repository.get_task(parent).await,
        Err(RepositoryError::NotFound)
    ));
    assert!(matches!(
        repository.get_task(child).await,
        Err(RepositoryError::NotFound)
    ));
    let undo_op = operation();
    repository.undo(delete_op, undo_op, now()).await.unwrap();
    assert_eq!(
        repository.get_task(parent).await.unwrap().title.as_str(),
        "P"
    );
    assert_eq!(
        repository.get_task(child).await.unwrap().parent_id,
        Some(parent)
    );
    assert_eq!(repository.list_comments(parent).await.unwrap().len(), 1);
}

#[tokio::test]
async fn project_section_tag_template_and_filter_crud() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(
            operation(),
            project_id,
            ProjectDraft {
                name: EntityName::new("Work").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let section_id = junban_domain::SectionId::new();
    repository
        .create_section(
            operation(),
            section_id,
            SectionDraft {
                project_id,
                name: EntityName::new("Todo").unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let tag_id = TagId::new();
    repository
        .create_tag(
            operation(),
            tag_id,
            TagDraft {
                name: TagName::new("rust").unwrap(),
                color: HexColor::new("#abcdef").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();
    // normalized uniqueness
    assert_eq!(
        repository
            .create_tag(
                operation(),
                TagId::new(),
                TagDraft {
                    name: TagName::new("RUST").unwrap(),
                    color: HexColor::new("#000000").unwrap(),
                },
                now(),
            )
            .await,
        Err(RepositoryError::Conflict)
    );
    let template_id = TemplateId::new();
    repository
        .create_template(
            operation(),
            template_id,
            TemplateDraft {
                name: EntityName::new("Bug").unwrap(),
                title: TaskTitle::new("Fix {{area}}").unwrap(),
                description: junban_domain::MarkdownText::empty(),
                priority: None,
                tag_names: vec![TagName::new("rust").unwrap()],
                project_id: Some(project_id),
                recurrence_rule: None,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let applied = repository
        .apply_template(
            operation(),
            TaskId::new(),
            TemplateApply {
                template_id,
                variables: vec![("area".into(), "parser".into())],
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(applied.task().unwrap().title.as_str(), "Fix parser");
    assert_eq!(applied.task().unwrap().tag_ids, vec![tag_id]);
    repository
        .create_saved_filter(
            operation(),
            junban_domain::SavedFilterId::new(),
            junban_app::SavedFilterDraft {
                name: EntityName::new("Mine").unwrap(),
                query: junban_domain::FilterQuery::new("priority:1").unwrap(),
                color: None,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let catalog = repository.list_catalog().await.unwrap();
    assert_eq!(catalog.projects.len(), 1);
    assert_eq!(catalog.sections.len(), 1);
    assert_eq!(catalog.tags.len(), 1);
    assert_eq!(catalog.templates.len(), 1);
    assert_eq!(catalog.saved_filters.len(), 1);

    // section delete clears task section, keeps project
    let mut task = draft("Sectioned");
    task.project_id = Some(project_id);
    task.section_id = Some(section_id);
    let task_id = repository
        .create_task(operation(), TaskId::new(), task, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .delete_section(operation(), section_id, now())
        .await
        .unwrap();
    let loaded = repository.get_task(task_id).await.unwrap();
    assert_eq!(loaded.project_id, Some(project_id));
    assert_eq!(loaded.section_id, None);
}

#[tokio::test]
async fn p2_api_003_task_view_presets_match_the_complete_truth_table() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let as_of_date = "2026-07-28".parse().unwrap();

    let mut overdue = draft("Overdue");
    overdue.due_date = Some("2026-07-27".parse().unwrap());
    create_draft(&repository, overdue).await;

    let mut today = draft("Today");
    today.due_date = Some(as_of_date);
    create_draft(&repository, today).await;

    let mut future = draft("Future");
    future.due_date = Some("2026-07-29".parse().unwrap());
    create_draft(&repository, future).await;
    create_draft(&repository, draft("Undated")).await;

    let mut someday = draft("Someday");
    someday.someday = true;
    create_draft(&repository, someday).await;

    let project_id = ProjectId::new();
    repository
        .create_project(operation(), project_id, project_draft("Project"), now())
        .await
        .unwrap();
    let mut projected = draft("Projected");
    projected.project_id = Some(project_id);
    create_draft(&repository, projected).await;

    let recent = create_draft(&repository, draft("Recent completed")).await;
    repository
        .complete_task(operation(), recent, now(), temporal())
        .await
        .unwrap();
    let boundary = create_draft(&repository, draft("Boundary completed")).await;
    repository
        .complete_task(operation(), boundary, now(), temporal())
        .await
        .unwrap();
    let old = create_draft(&repository, draft("Old completed")).await;
    repository
        .complete_task(operation(), old, now(), temporal())
        .await
        .unwrap();
    let future_completed = create_draft(&repository, draft("Future completed")).await;
    repository
        .complete_task(operation(), future_completed, now(), temporal())
        .await
        .unwrap();
    repository
        .execute_batch(format!(
            "UPDATE tasks SET completed_at='2026-07-15T12:00:00Z' WHERE id='{boundary}';
             UPDATE tasks SET completed_at='2026-07-14T12:00:00Z' WHERE id='{old}';
             UPDATE tasks SET completed_at='2026-07-29T12:00:00Z' WHERE id='{future_completed}';"
        ))
        .await
        .unwrap();

    let cancelled = create_draft(&repository, draft("Cancelled")).await;
    repository
        .cancel_task(operation(), cancelled, now())
        .await
        .unwrap();

    assert_eq!(
        view_titles(&repository, TaskViewPreset::Inbox, as_of_date).await,
        [
            "Boundary completed",
            "Future",
            "Overdue",
            "Recent completed",
            "Today",
            "Undated",
        ]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Today, as_of_date).await,
        ["Overdue", "Today"]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Upcoming, as_of_date).await,
        ["Future", "Overdue"]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Someday, as_of_date).await,
        ["Someday"]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Completed, as_of_date).await,
        [
            "Boundary completed",
            "Cancelled",
            "Future completed",
            "Old completed",
            "Recent completed",
        ]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Cancelled, as_of_date).await,
        ["Cancelled"]
    );
    assert_eq!(
        view_titles(&repository, TaskViewPreset::Project, as_of_date).await,
        [
            "Boundary completed",
            "Cancelled",
            "Future",
            "Future completed",
            "Old completed",
            "Overdue",
            "Projected",
            "Recent completed",
            "Someday",
            "Today",
            "Undated",
        ]
    );

    let mut combined = TaskQuery::new().with_limit(100).unwrap();
    combined.view = Some(TaskViewPreset::Inbox);
    combined.filter.statuses = vec![TaskStatus::Completed];
    let titles = repository
        .list_tasks(combined, list_as_of(as_of_date))
        .await
        .unwrap()
        .tasks
        .into_iter()
        .map(|task| task.title.to_string())
        .collect::<Vec<_>>();
    assert_eq!(titles.len(), 2);
    assert!(titles.contains(&"Boundary completed".to_owned()));
    assert!(titles.contains(&"Recent completed".to_owned()));
}

/// A completed task whose stored completion instant is `completed_at`.
async fn completed(repo: &SqliteRepository, title: &str, completed_at: &str) -> TaskId {
    let id = create_draft(repo, draft(title)).await;
    repo.complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    repo.execute_batch(format!(
        "UPDATE tasks SET completed_at='{completed_at}' WHERE id='{id}'"
    ))
    .await
    .unwrap();
    id
}

#[tokio::test]
async fn today_counts_tasks_completed_on_the_owners_local_day() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let as_of_date = "2026-07-29".parse().unwrap();

    // UTC-06 local 2026-07-29 is [2026-07-29T06:00:00Z, 2026-07-30T06:00:00Z).
    completed(&repository, "UTC morning", "2026-07-29T00:30:00Z").await;
    completed(
        &repository,
        "Last second of yesterday",
        "2026-07-29T05:59:59.9Z",
    )
    .await;
    completed(&repository, "Local midnight", "2026-07-29T06:00:00Z").await;
    completed(&repository, "Local evening", "2026-07-30T05:59:59.9Z").await;
    completed(&repository, "Next local midnight", "2026-07-30T06:00:00Z").await;
    let mut still_due = draft("Still due");
    still_due.due_date = Some(as_of_date);
    create_draft(&repository, still_due).await;

    let mut today = TaskQuery::new().with_limit(100).unwrap();
    today.view = Some(TaskViewPreset::Today);
    let west =
        TaskListAsOf::for_local_date(as_of_date, &TimeZone::fixed(jiff::tz::offset(-6))).unwrap();
    let page = repository.list_tasks(today.clone(), west).await.unwrap();
    // Completed tasks stay out of the pending list; only the count reports them.
    assert_eq!(page.tasks.len(), 1);
    assert_eq!(page.completed_today, Some(2));

    // The same instants belong to a different day for an owner on UTC.
    let page = repository
        .list_tasks(today, list_as_of(as_of_date))
        .await
        .unwrap();
    assert_eq!(page.completed_today, Some(3));

    let mut inbox = TaskQuery::new().with_limit(100).unwrap();
    inbox.view = Some(TaskViewPreset::Inbox);
    let page = repository
        .list_tasks(inbox, list_as_of(as_of_date))
        .await
        .unwrap();
    assert_eq!(page.completed_today, None);
}

#[tokio::test]
async fn inbox_recent_completed_uses_exact_local_day_utc_bounds() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let as_of_date = "2026-07-29".parse().unwrap();

    async fn inbox_completed_titles(repo: &SqliteRepository, as_of: TaskListAsOf) -> Vec<String> {
        let mut query = TaskQuery::new().with_limit(100).unwrap();
        query.view = Some(TaskViewPreset::Inbox);
        query.filter.statuses = vec![TaskStatus::Completed];
        let mut titles = repo
            .list_tasks(query, as_of)
            .await
            .unwrap()
            .tasks
            .into_iter()
            .map(|task| task.title.to_string())
            .collect::<Vec<_>>();
        titles.sort();
        titles
    }

    // UTC-06 window for local 2026-07-29: [2026-07-16T06:00:00Z, 2026-07-30T06:00:00Z)
    completed(
        &repository,
        "west-inside-evening",
        "2026-07-30T00:00:00Z", // local 2026-07-29 18:00
    )
    .await;
    completed(&repository, "west-before", "2026-07-16T05:59:59Z").await;
    completed(&repository, "west-at-end", "2026-07-30T06:00:00Z").await;
    let west =
        TaskListAsOf::for_local_date(as_of_date, &TimeZone::fixed(jiff::tz::offset(-6))).unwrap();
    assert_eq!(
        inbox_completed_titles(&repository, west).await,
        vec!["west-inside-evening".to_owned()]
    );

    // Fresh profile for the positive-offset case so titles stay unambiguous.
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();

    // UTC+12 window for local 2026-07-29: [2026-07-15T12:00:00Z, 2026-07-29T12:00:00Z)
    completed(
        &repository,
        "east-inside-morning",
        "2026-07-28T13:00:00Z", // local 2026-07-29 01:00
    )
    .await;
    completed(&repository, "east-before", "2026-07-15T11:59:59Z").await;
    completed(&repository, "east-at-end", "2026-07-29T12:00:00Z").await;
    let east =
        TaskListAsOf::for_local_date(as_of_date, &TimeZone::fixed(jiff::tz::offset(12))).unwrap();
    assert_eq!(
        inbox_completed_titles(&repository, east).await,
        vec!["east-inside-morning".to_owned()]
    );
}

#[tokio::test]
async fn query_preserves_project_filter_escapes_like_and_paginates() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(
            operation(),
            project_id,
            ProjectDraft {
                name: EntityName::new("Workbench").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    for title in ["alpha%one", "beta_two", "gamma"] {
        let mut d = draft(title);
        d.project_id = Some(project_id);
        repository
            .create_task(operation(), TaskId::new(), d, now())
            .await
            .unwrap();
    }
    // project name resolves
    let mut q =
        junban_domain::parse_filter("project:Workbench", "2026-07-28".parse().unwrap()).unwrap();
    q.limit = Some(2);
    let page = repository
        .list_tasks(q, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    assert_eq!(page.tasks.len(), 2);
    assert!(page.next_cursor.is_some());
    let mut q2 = TaskQuery::new().with_limit(2).unwrap();
    q2.filter.project_id = Some(Some(project_id));
    q2.cursor = page.next_cursor;
    let page2 = repository
        .list_tasks(q2, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    assert_eq!(page2.tasks.len(), 1);
    assert!(page2.next_cursor.is_none());

    // LIKE metacharacters are escaped
    let mut search = TaskQuery::new()
        .with_search("alpha%one")
        .with_limit(10)
        .unwrap();
    search.filter.project_id = Some(Some(project_id));
    let hits = repository
        .list_tasks(search, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    assert_eq!(hits.tasks.len(), 1);
    assert_eq!(hits.tasks[0].title.as_str(), "alpha%one");

    // unknown project name yields empty rather than unfiltered
    let empty = repository
        .list_tasks(
            junban_domain::parse_filter("project:Missing", "2026-07-28".parse().unwrap()).unwrap(),
            list_as_of_str("2026-07-28"),
        )
        .await
        .unwrap();
    assert!(empty.tasks.is_empty());
}

#[tokio::test]
async fn query_and_combines_two_tags_with_status_list_and_project() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let as_of: jiff::civil::Date = "2026-07-28".parse().unwrap();

    let project_id = ProjectId::new();
    repository
        .create_project(
            operation(),
            project_id,
            ProjectDraft {
                name: EntityName::new("Workbench").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();

    let tag_a = TagId::new();
    let tag_b = TagId::new();
    for (id, name) in [(tag_a, "alpha"), (tag_b, "beta")] {
        repository
            .create_tag(
                operation(),
                id,
                TagDraft {
                    name: TagName::new(name).unwrap(),
                    color: HexColor::new("#abcdef").unwrap(),
                },
                now(),
            )
            .await
            .unwrap();
    }

    let mut both = draft("both-tags-pending");
    both.project_id = Some(project_id);
    both.tag_ids = vec![tag_a, tag_b];
    create_draft(&repository, both).await;

    let mut only_a = draft("only-alpha");
    only_a.project_id = Some(project_id);
    only_a.tag_ids = vec![tag_a];
    create_draft(&repository, only_a).await;

    let mut completed_both = draft("both-completed");
    completed_both.project_id = Some(project_id);
    completed_both.tag_ids = vec![tag_a, tag_b];
    let completed_id = create_draft(&repository, completed_both).await;
    repository
        .complete_task(operation(), completed_id, now(), temporal())
        .await
        .unwrap();

    let mut other_project = draft("other-project");
    other_project.tag_ids = vec![tag_a, tag_b];
    create_draft(&repository, other_project).await;

    let mut query = TaskQuery::new().with_limit(100).unwrap();
    query.filter.tag_ids = vec![tag_a, tag_b];
    query.filter.statuses = vec![TaskStatus::Pending, TaskStatus::Completed];
    query.filter.project_id = Some(Some(project_id));

    let mut titles = repository
        .list_tasks(query, list_as_of(as_of))
        .await
        .unwrap()
        .tasks
        .into_iter()
        .map(|task| task.title.to_string())
        .collect::<Vec<_>>();
    titles.sort();
    assert_eq!(
        titles,
        vec!["both-completed".to_owned(), "both-tags-pending".to_owned()]
    );
}

#[tokio::test]
async fn query_pages_keep_tag_order_and_break_rank_ties_by_id() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let mut tags = [TagId::new(), TagId::new()];
    tags.sort_unstable_by(|a, b| b.cmp(a));
    for (id, name) in tags.into_iter().zip(["alpha", "beta"]) {
        repo.create_tag(
            operation(),
            id,
            TagDraft {
                name: TagName::new(name).unwrap(),
                color: HexColor::new("#112233").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();
    }
    let ids = [1, 2, 3, 4].map(|n| TaskId::parse(&Uuid::from_u128(n).to_string()).unwrap());
    for (index, due) in [
        (3, None),
        (2, Some("2026-07-30")),
        (1, Some("2026-07-30")),
        (0, Some("2026-07-28")),
    ] {
        let mut task = draft("tied task");
        task.due_date = due.map(|raw| raw.parse().unwrap());
        task.tag_ids = tags.to_vec();
        repo.create_task(operation(), ids[index], task, now())
            .await
            .unwrap();
    }
    for (sort, order) in [
        (TaskSort::SortOrderAsc, [3, 2, 1, 0]),
        (TaskSort::CreatedAsc, [0, 1, 2, 3]),
        (TaskSort::CreatedDesc, [0, 1, 2, 3]),
        (TaskSort::UpdatedDesc, [0, 1, 2, 3]),
        (TaskSort::PriorityAsc, [0, 1, 2, 3]),
        (TaskSort::TitleAsc, [0, 1, 2, 3]),
        (TaskSort::DueAsc, [0, 1, 2, 3]),
        (TaskSort::DueDesc, [1, 2, 0, 3]),
    ] {
        let mut query = TaskQuery::new().with_limit(1).unwrap();
        query.sort = sort;
        query.filter.tag_ids = tags.to_vec();
        for (i, index) in order.into_iter().enumerate() {
            let page = repo
                .list_tasks(query.clone(), list_as_of_str("2026-07-28"))
                .await
                .unwrap();
            assert_eq!(page.tasks.len(), 1);
            assert_eq!(page.tasks[0].id, ids[index]);
            assert_eq!(page.tasks[0].tag_ids, tags);
            assert_eq!(page.next_cursor.is_some(), i + 1 < order.len());
            query.cursor = page.next_cursor;
        }
    }
}

#[tokio::test]
async fn relations_reject_self_and_cycles_and_duplicates() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let a = create_simple(&repository, "A").await.task().unwrap().id;
    let b = create_simple(&repository, "B").await.task().unwrap().id;
    repository
        .add_relation(
            operation(),
            a,
            b,
            junban_domain::RelationKind::Blocks,
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository
            .add_relation(
                operation(),
                a,
                b,
                junban_domain::RelationKind::Blocks,
                now()
            )
            .await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(
        repository
            .add_relation(
                operation(),
                b,
                a,
                junban_domain::RelationKind::Blocks,
                now()
            )
            .await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(
        repository
            .add_relation(
                operation(),
                a,
                a,
                junban_domain::RelationKind::Blocks,
                now()
            )
            .await,
        Err(RepositoryError::Validation(
            junban_domain::ValidationError::Invalid {
                field: "task_relation",
                reason: "a task cannot block itself",
            }
        ))
    );
}

#[tokio::test]
async fn reorder_requires_permutation_and_bulk_cap() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let mut ids = Vec::new();
    for title in ["a", "b", "c"] {
        ids.push(create_simple(&repository, title).await.task().unwrap().id);
    }
    repository
        .reorder_tasks(
            operation(),
            ReorderScope {
                project_id: Some(None),
                section_id: Some(None),
                parent_id: Some(None),
            },
            vec![ids[2], ids[0], ids[1]],
            None,
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository
            .reorder_tasks(
                operation(),
                ReorderScope {
                    project_id: Some(None),
                    section_id: Some(None),
                    parent_id: Some(None),
                },
                vec![ids[0], ids[0]],
                None,
                now(),
            )
            .await,
        Err(RepositoryError::Conflict)
    );
    let too_many = (0..=MAX_BULK_IDS)
        .map(|_| TaskId::new())
        .collect::<Vec<_>>();
    assert!(matches!(
        repository
            .bulk_tasks(
                operation(),
                too_many,
                BulkAction::Complete,
                now(),
                temporal()
            )
            .await,
        Err(RepositoryError::Validation(_))
    ));
}

#[tokio::test]
async fn subset_reorder_uses_current_slots_and_rejects_stale_visible_tasks() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let mut ids = Vec::new();
    for title in ["a", "b", "hidden a", "hidden b"] {
        ids.push(create_simple(&repository, title).await.task().unwrap().id);
    }
    let [a, b, hidden_a, hidden_b]: [TaskId; 4] = ids.try_into().unwrap();
    let scope = ReorderScope {
        project_id: Some(None),
        section_id: Some(None),
        parent_id: Some(None),
    };
    for hidden in [[hidden_a, hidden_b], [hidden_b, hidden_a]] {
        repository
            .reorder_tasks(
                operation(),
                scope.clone(),
                vec![a, hidden[0], b, hidden[1]],
                None,
                now(),
            )
            .await
            .unwrap();
    }

    repository
        .reorder_tasks(
            operation(),
            scope.clone(),
            vec![b, a],
            Some(vec![a, b]),
            now(),
        )
        .await
        .unwrap();
    let mut query = TaskQuery::new();
    query.sort = TaskSort::SortOrderAsc;
    let page = repository
        .list_tasks(query, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    assert_eq!(
        page.tasks
            .into_iter()
            .map(|task| task.id)
            .collect::<Vec<_>>(),
        vec![b, hidden_b, a, hidden_a],
    );
    assert_eq!(
        repository
            .reorder_tasks(
                operation(),
                scope.clone(),
                vec![b, a],
                Some(vec![a, b]),
                now(),
            )
            .await,
        Err(RepositoryError::Conflict),
    );
    repository
        .complete_task(operation(), a, now(), temporal())
        .await
        .unwrap();
    assert_eq!(
        repository
            .reorder_tasks(operation(), scope, vec![a, b], Some(vec![b, a]), now())
            .await,
        Err(RepositoryError::Conflict),
    );
}

#[tokio::test]
async fn full_reorder_keeps_undo_for_an_unchanged_sibling() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let a = create_draft(&repository, draft("a")).await;
    let b = create_draft(&repository, draft("b")).await;
    let hidden = create_draft(&repository, draft("hidden")).await;
    let scope = ReorderScope {
        project_id: Some(None),
        section_id: Some(None),
        parent_id: Some(None),
    };
    repository
        .reorder_tasks(operation(), scope.clone(), vec![a, b, hidden], None, now())
        .await
        .unwrap();
    let complete = operation();
    repository
        .complete_task(complete, hidden, now(), temporal())
        .await
        .unwrap();
    let hidden_before = repository.get_task(hidden).await.unwrap();

    let reorder = operation();
    let result = repository
        .reorder_tasks(reorder, scope, vec![b, a, hidden], None, now())
        .await
        .unwrap();
    assert_eq!(result.event.affected.task_ids, [b, a]);
    assert_eq!(repository.get_task(hidden).await.unwrap(), hidden_before);
    repository.undo(complete, operation(), now()).await.unwrap();
    assert_eq!(
        repository.get_task(hidden).await.unwrap().status,
        TaskStatus::Pending
    );
    repository.undo(reorder, operation(), now()).await.unwrap();
    assert_eq!(repository.get_task(a).await.unwrap().sort_order.get(), 0);
    assert_eq!(repository.get_task(b).await.unwrap().sort_order.get(), 1);
}

fn set_legacy_task_ranks(directory: &TestDir, ranks: &[(TaskId, i64)]) {
    let mut connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    let tx = connection.transaction().unwrap();
    for (id, rank) in ranks {
        tx.execute(
            "UPDATE tasks SET sort_order = ?1 WHERE id = ?2",
            rusqlite::params![rank, id.to_string()],
        )
        .unwrap();
    }
    tx.commit().unwrap();
}

#[tokio::test]
async fn tied_subset_reorder_preserves_completed_sibling_and_its_undo() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let [a, b, hidden] = [1, 2, 3]
        .map(|suffix| TaskId::parse(&format!("00000000-0000-4000-8000-{suffix:012}")).unwrap());
    for (id, title) in [(a, "a"), (b, "b"), (hidden, "hidden")] {
        repository
            .create_task(operation(), id, draft(title), now())
            .await
            .unwrap();
    }
    set_legacy_task_ranks(&directory, &[(a, 0), (b, 0), (hidden, 0)]);
    let complete = operation();
    repository
        .complete_task(complete, hidden, now(), temporal())
        .await
        .unwrap();
    let hidden_before = repository.get_task(hidden).await.unwrap();
    let result = repository
        .reorder_tasks(
            operation(),
            ReorderScope {
                project_id: Some(None),
                section_id: Some(None),
                parent_id: Some(None),
            },
            vec![b, a],
            Some(vec![a, b]),
            now(),
        )
        .await
        .unwrap();
    assert!(!result.event.affected.task_ids.contains(&hidden));
    assert_eq!(repository.get_task(hidden).await.unwrap(), hidden_before);

    let mut query = TaskQuery::new();
    query.sort = TaskSort::SortOrderAsc;
    let page = repository
        .list_tasks(query, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    assert_eq!(
        page.tasks
            .into_iter()
            .map(|task| task.id)
            .collect::<Vec<_>>(),
        [b, a, hidden],
    );
    repository.undo(complete, operation(), now()).await.unwrap();
    assert_eq!(
        repository.get_task(hidden).await.unwrap().status,
        TaskStatus::Pending
    );
}

#[tokio::test]
async fn tied_subset_reorder_relabels_only_the_hidden_anchor_that_blocks_the_order() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let ids = [1, 2, 3, 4, 5, 6]
        .map(|suffix| TaskId::parse(&format!("00000000-0000-4000-8000-{suffix:012}")).unwrap());
    let [first, a, hidden_a, b, hidden_b, last] = ids;
    for id in ids {
        repository
            .create_task(operation(), id, draft("sibling"), now())
            .await
            .unwrap();
    }
    set_legacy_task_ranks(
        &directory,
        &[
            (first, -20),
            (a, 0),
            (hidden_a, 0),
            (b, 0),
            (hidden_b, 0),
            (last, 20),
        ],
    );
    let mut query = TaskQuery::new();
    query.sort = TaskSort::SortOrderAsc;
    let list = || repository.list_tasks(query.clone(), list_as_of_str("2026-07-28"));
    let before = list().await.unwrap().tasks;
    let result = repository
        .reorder_tasks(
            operation(),
            ReorderScope {
                project_id: Some(None),
                section_id: Some(None),
                parent_id: Some(None),
            },
            vec![b, a],
            Some(vec![a, b]),
            now(),
        )
        .await
        .unwrap();
    let after = list().await.unwrap().tasks;
    assert_eq!(
        after.iter().map(|task| task.id).collect::<Vec<_>>(),
        [first, b, hidden_a, a, hidden_b, last],
    );
    assert_eq!(before[0], after[0]);
    assert_eq!(before[5], after[5]);
    assert_ne!(before[2] == after[2], before[4] == after[4]);
    for task in after {
        if result.event.affected.task_ids.contains(&task.id) {
            assert_eq!(task.revision, result.event.revision);
        } else {
            assert_eq!(&task, before.iter().find(|old| old.id == task.id).unwrap());
        }
    }
}

#[tokio::test]
async fn dense_legacy_tie_reorders_atomically_across_one_untied_boundary() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let ids = [1, 2, 3, 4, 5, 6]
        .map(|suffix| TaskId::parse(&format!("00000000-0000-4000-8000-{suffix:012}")).unwrap());
    let [left, a, b, c, d, right] = ids;
    for id in ids {
        repository
            .create_task(operation(), id, draft("sibling"), now())
            .await
            .unwrap();
    }
    // Four descending UUIDs need three rank steps; the hidden bounds span only two.
    set_legacy_task_ranks(
        &directory,
        &[(left, 0), (a, 1), (b, 1), (c, 1), (d, 1), (right, 2)],
    );
    let mut query = TaskQuery::new();
    query.sort = TaskSort::SortOrderAsc;
    let list = || repository.list_tasks(query.clone(), list_as_of_str("2026-07-28"));
    let before = list().await.unwrap().tasks;
    let revision = repository.diagnostics().await.unwrap().revision;
    let op = operation();
    let reorder = || {
        repository.reorder_tasks(
            op,
            ReorderScope {
                project_id: Some(None),
                section_id: Some(None),
                parent_id: Some(None),
            },
            vec![d, c, b, a],
            Some(vec![a, b, c, d]),
            now(),
        )
    };
    repository
        .execute_batch(
            "CREATE TRIGGER fail_activity BEFORE INSERT ON task_activity
             BEGIN SELECT RAISE(ABORT, 'injected rollback'); END;"
                .to_owned(),
        )
        .await
        .unwrap();
    assert!(matches!(reorder().await, Err(RepositoryError::Storage(_))));
    assert_eq!(list().await.unwrap().tasks, before);
    assert_eq!(repository.diagnostics().await.unwrap().revision, revision);
    repository
        .execute_batch("DROP TRIGGER fail_activity".to_owned())
        .await
        .unwrap();
    let result = reorder().await.unwrap();
    let after = list().await.unwrap().tasks;
    assert_eq!(
        after.iter().map(|task| task.id).collect::<Vec<_>>(),
        [left, d, c, b, a, right],
    );
    assert_ne!(before[0] == after[0], before[5] == after[5]);
    assert_eq!(
        repository.diagnostics().await.unwrap().revision,
        revision + 1
    );
    for task in after {
        let original = before.iter().find(|old| old.id == task.id).unwrap();
        let changed = task.sort_order != original.sort_order;
        assert_eq!(result.event.affected.task_ids.contains(&task.id), changed);
        if changed {
            assert_eq!(task.revision, result.event.revision);
        } else {
            assert_eq!(&task, original);
        }
    }
}

#[tokio::test]
async fn task_creation_move_and_restore_do_not_share_sibling_ranks() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project = ProjectId::new();
    repository
        .create_project(
            operation(),
            project,
            ProjectDraft {
                name: EntityName::new("Destination").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let mut destination = draft("destination sibling");
    destination.project_id = Some(project);
    let first = create_draft(&repository, destination.clone()).await;
    let second = create_draft(&repository, destination.clone()).await;
    let moved = create_draft(&repository, draft("moved")).await;
    repository
        .move_task(
            operation(),
            moved,
            MoveTarget {
                project_id: Some(Some(project)),
                parent_id: None,
                section_id: None,
                order: OrderAnchor::Keep,
            },
            now(),
        )
        .await
        .unwrap();
    let deleted = operation();
    repository.delete_task(deleted, moved, now()).await.unwrap();
    let replacement = create_draft(&repository, destination).await;
    repository.undo(deleted, operation(), now()).await.unwrap();
    for (id, rank) in [(first, 0), (second, 1), (replacement, 2), (moved, 3)] {
        let task = repository.get_task(id).await.unwrap();
        assert_eq!(task.project_id, Some(project));
        assert_eq!(task.sort_order.get(), rank);
    }
}

#[tokio::test]
async fn move_rejects_descendant_parenting_and_undo_patch_conflicts() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let parent = create_simple(&repository, "P").await.task().unwrap().id;
    let mut child_draft = draft("C");
    child_draft.parent_id = Some(parent);
    let child = repository
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    assert_eq!(
        repository
            .move_task(
                operation(),
                parent,
                MoveTarget {
                    parent_id: Some(Some(child)),
                    project_id: None,
                    section_id: None,
                    order: OrderAnchor::Keep,
                },
                now(),
            )
            .await,
        Err(RepositoryError::Conflict)
    );

    let patch_op = operation();
    repository
        .patch_task(
            patch_op,
            parent,
            TaskPatch {
                title: Some(TaskTitle::new("Renamed").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    // concurrent change then undo should conflict
    repository
        .patch_task(
            operation(),
            parent,
            TaskPatch {
                title: Some(TaskTitle::new("Newer").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository.undo(patch_op, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn one_mutation_one_event_and_receipt_expiry_metadata() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let before = repository.diagnostics().await.unwrap().revision;
    create_simple(&repository, "One").await;
    let after = repository.diagnostics().await.unwrap();
    assert_eq!(after.revision, before + 1);
    assert_eq!(after.events, before + 1);
    assert_eq!(after.activity, before + 1);
    // receipt timestamps present
    let count: i64 = {
        // use diagnostics path via SQL
        repository
            .execute_batch(
                "SELECT 1;".into(), // no-op ensure worker alive
            )
            .await
            .unwrap();
        after.receipts
    };
    assert!(count >= 1);
}

#[cfg(unix)]
#[test]
fn profile_files_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    write_private_file(&directory.0.join("token"), b"secret").unwrap();
    drop(owner);
    assert_eq!(
        fs::metadata(&directory.0).unwrap().permissions().mode() & 0o777,
        0o700
    );
    for file in [LOCK_FILE, DATABASE_FILE, "token"] {
        assert_eq!(
            fs::metadata(directory.0.join(file))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
}

#[test]
fn advise_dont_need_pages_succeeds_on_private_synced_file() {
    let directory = TestDir::new();
    let path = directory.0.join("rollback-cache-drop");
    write_private_file(&path, &vec![0x5a; 64 * 1024]).unwrap();
    let file = sync_existing_file(&path).unwrap();
    advise_dont_need_pages(&file).expect("posix_fadvise DONTNEED on a private synced file");
    // File remains readable after the advice; only cache residency should change.
    let bytes = fs::read(&path).unwrap();
    assert_eq!(bytes.len(), 64 * 1024);
    assert!(bytes.iter().all(|byte| *byte == 0x5a));
}

#[test]
fn relative_private_artifact_publication_and_removal_are_durable() {
    // Unique relative names avoid changing the process-wide working directory.
    for parent in ["", "."] {
        let path = Path::new(parent).join(format!(".junban-file-test-{}", uuid::Uuid::new_v4()));
        atomic_publish_private_bytes(&path, b"first", false).unwrap();
        let error = atomic_publish_private_bytes(&path, b"collision", false).unwrap_err();
        assert!(!durability_uncertain(&error));
        assert_eq!(fs::read(&path).unwrap(), b"first");
        atomic_publish_private_bytes(&path, b"updated", true).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"updated");
        remove_private_file_durable(&path).unwrap();
        assert!(!path.exists());
    }
}

#[test]
fn private_artifact_reports_post_publish_sync_failure() {
    let directory = TestDir::new();
    let destination = directory.0.join("artifact");
    let (mut file, temp) = create_private_artifact_temp(&destination).unwrap();
    io::Write::write_all(&mut file, b"committed").unwrap();
    file.sync_all().unwrap();
    drop(file);
    let error = publish_private_artifact_with(&temp, &destination, false, publish_file, |_| {
        Err(io::Error::other("directory sync failed"))
    })
    .unwrap_err();
    assert!(durability_uncertain(&error));
    assert_eq!(fs::read(&destination).unwrap(), b"committed");
    assert!(!temp.exists());
}

#[cfg(unix)]
#[test]
fn private_file_parent_creates_only_missing_directories() {
    use std::os::unix::fs::PermissionsExt;

    let directory = TestDir::new();
    fs::set_permissions(&directory.0, fs::Permissions::from_mode(0o750)).unwrap();
    let destination = directory.0.join("new/nested/output");
    ensure_private_file_parent(&destination).unwrap();
    atomic_replace_private_file(&directory.0.join("existing-parent"), b"value").unwrap();
    for (path, mode) in [
        (directory.0.clone(), 0o750),
        (directory.0.join("new"), 0o700),
        (directory.0.join("new/nested"), 0o700),
    ] {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            mode
        );
    }
}

#[test]
fn validated_recovery_marker_blocks_normal_open_without_creating_database() {
    let directory = TestDir::new();
    persist_recovery_required(&directory.0).unwrap();
    assert!(matches!(
        ProfileOwner::open(&directory.0),
        Err(OpenError::RecoveryRequired)
    ));
    assert!(!directory.0.join(DATABASE_FILE).exists());
}

#[cfg(windows)]
#[test]
fn anonymous_principal_can_read_control_but_not_private_artifact_or_profile_child() {
    use std::{
        io::Read,
        os::windows::io::{AsRawHandle, FromRawHandle},
    };
    use windows_sys::Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, GENERIC_READ, INVALID_HANDLE_VALUE,
        },
        Security::ImpersonateAnonymousToken,
        Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, ReOpenFile},
    };

    fn reopen_for_read(file: &File) -> io::Result<File> {
        // Reopen the object, not a copy of the owner's access rights. This also
        // keeps permissions on the CI runner's temp-directory ancestors out of the test.
        // SAFETY: file owns a live CreateFile handle for the duration of the call.
        #[allow(unsafe_code)]
        let handle = unsafe {
            ReOpenFile(
                file.as_raw_handle(),
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                0,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: ReOpenFile returned a new owned handle; File closes it exactly once.
        #[allow(unsafe_code)]
        Ok(unsafe { File::from_raw_handle(handle) })
    }

    fn anonymous_read_error(control: &File, target: &File) -> io::Error {
        let control = control.try_clone().unwrap();
        let target = target.try_clone().unwrap();
        let (start, ready) = mpsc::channel();
        let worker = thread::spawn(move || {
            ready.recv_timeout(Duration::from_secs(10)).unwrap();
            let mut marker = [0; 5];
            reopen_for_read(&control)
                .unwrap()
                .read_exact(&mut marker)
                .unwrap();
            assert_eq!(&marker, b"inert");
            reopen_for_read(&target).unwrap_err()
        });
        // SAFETY: worker owns the live thread handle and waits at the channel.
        // Only this disposable thread receives the built-in anonymous logon token.
        #[allow(unsafe_code)]
        let impersonated = unsafe { ImpersonateAnonymousToken(worker.as_raw_handle()) };
        assert_ne!(
            impersonated,
            0,
            "could not impersonate anonymous logon: {}",
            io::Error::last_os_error()
        );
        start.send(()).unwrap();
        worker.join().unwrap()
    }

    let directory = TestDir::new();
    // Grant the *distinct* anonymous SID read access to this disposable fixture
    // only. Neither a machine-wide policy change nor another account is needed.
    assert!(
        std::process::Command::new("icacls.exe")
            .arg(&directory.0)
            .args(["/grant", "*S-1-5-7:(OI)(CI)RX"])
            .status()
            .unwrap()
            .success()
    );
    let public = directory.0.join("control");
    fs::write(&public, b"inert").unwrap();
    let control = File::open(public).unwrap();
    let path = directory.0.join("artifact");
    let file = create_owner_private_file_with(&path, |file| {
        assert_eq!(
            anonymous_read_error(&control, file).raw_os_error(),
            Some(ERROR_SHARING_VIOLATION.cast_signed())
        );
        protect_file_owner_only(file)
    })
    .unwrap();
    drop(file);
    assert_eq!(
        anonymous_read_error(&control, &File::open(path).unwrap()).raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );

    let staging = directory.0.join("staging");
    create_private_directory(&staging).unwrap();
    let staged = staging.join("private");
    fs::write(&staged, b"inert").unwrap();
    assert_eq!(
        anonymous_read_error(&control, &File::open(&staged).unwrap()).raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );
    let publish = directory.0.join("to-publish");
    fs::write(&publish, b"inert").unwrap();
    restrict_private_file(&publish).unwrap();
    assert_eq!(
        anonymous_read_error(&control, &File::open(publish).unwrap()).raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );

    let profile = directory.0.join("custom-profile");
    let _owner = ProfileOwner::open(&profile).unwrap();
    let inherited = profile.join("inherited");
    fs::write(&inherited, b"inert").unwrap();
    assert_eq!(
        anonymous_read_error(&control, &File::open(&inherited).unwrap()).raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );

    // An operator may have granted another principal access to an existing backup
    // folder. Prove the grant works, then ensure keeping a backup repairs the
    // directory's inheritable ACL, not just the published file's own ACL.
    let backups = profile.join(AUTOMATIC_BACKUPS_DIR);
    create_private_directory(&backups).unwrap();
    assert!(
        std::process::Command::new("icacls.exe")
            .arg(&backups)
            .args(["/grant", "*S-1-5-7:(OI)(CI)M"])
            .status()
            .unwrap()
            .success()
    );
    let broad = backups.join("broad-control");
    fs::write(&broad, b"inert").unwrap();
    assert_eq!(
        anonymous_read_error(
            &File::open(broad).unwrap(),
            &File::open(&inherited).unwrap()
        )
        .raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );
    let staged_dir = profile.join(backup_ops::BACKUPS_DIR);
    ensure_private_dir(&staged_dir).unwrap();
    let path = staged_dir.join("staged");
    drop(create_owner_private_file(&path).unwrap());
    keep_automatic_backup(
        &profile,
        junban_app::StagedFile::new(path, 0),
        jiff::civil::date(2026, 8, 1),
    )
    .unwrap();
    let child = backups.join("inherited-after-keep");
    fs::write(&child, b"private").unwrap();
    assert_eq!(
        anonymous_read_error(&control, &File::open(child).unwrap()).raw_os_error(),
        Some(ERROR_ACCESS_DENIED.cast_signed())
    );
}

#[cfg(windows)]
#[test]
fn destination_temporary_file_remains_exclusive_and_is_cleaned_by_handle() {
    use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;

    let staging = TestDir::new();
    let completed = staging.0.join("payload");
    fs::write(&completed, b"inert data").unwrap();
    let downloads = TestDir::new();
    let occupied = downloads.0.join("backup");
    fs::write(&occupied, b"previous").unwrap();
    let names = std::iter::once_with(|| {
        let pending = fs::read_dir(&downloads.0)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| *path != occupied)
            .unwrap();
        assert_eq!(
            File::open(pending).unwrap_err().raw_os_error(),
            Some(ERROR_SHARING_VIOLATION.cast_signed())
        );
        "backup".into()
    });
    assert_eq!(
        publish_private_copy(&downloads.0, &completed, names)
            .unwrap_err()
            .to_string(),
        "too many files with that name"
    );
    assert_eq!(fs::read(&occupied).unwrap(), b"previous");
    assert_eq!(fs::read_dir(&downloads.0).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn private_staging_is_exclusive_and_restriction_refuses_a_final_symlink() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let directory = TestDir::new();
    let staging = directory.0.join("stage");
    create_private_directory(&staging).unwrap();
    assert_eq!(
        create_private_directory(&staging).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert_eq!(
        staging.metadata().unwrap().permissions().mode() & 0o777,
        0o700
    );
    let output = staging.join("output");
    fs::write(&output, b"staged").unwrap();
    fs::set_permissions(&output, fs::Permissions::from_mode(0o644)).unwrap();
    let link = staging.join("link");
    symlink(&output, &link).unwrap();
    assert!(restrict_private_file(&link).is_err());
    assert_eq!(
        output.metadata().unwrap().permissions().mode() & 0o777,
        0o644
    );
    restrict_private_file(&output).unwrap();
    assert_eq!(
        output.metadata().unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[cfg(windows)]
#[test]
fn custom_profile_protects_existing_directory_and_child_files() {
    let parent = TestDir::new();
    let profile = parent.0.join("managed");
    fs::create_dir(&profile).unwrap(); // inherited permissions before admission
    let owner = ProfileOwner::open(&profile).unwrap();
    fs::write(profile.join("inherited"), b"inert").unwrap();
    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .env_remove("PSModulePath")
        .arg(
            r#"
            $ErrorActionPreference = 'Stop'
            $sid = [System.Security.Principal.SecurityIdentifier]
            $root = Get-Acl -LiteralPath $env:JUNBAN_ACL_TEST_DIR
            if (-not $root.AreAccessRulesProtected) { exit 1 }
            foreach ($name in @('.', 'profile.lock', 'junban.sqlite3', 'inherited')) {
                $acl = Get-Acl -LiteralPath (Join-Path $env:JUNBAN_ACL_TEST_DIR $name)
                $rules = @($acl.GetAccessRules($true, $true, $sid))
                if ($rules.Count -ne 1 -or
                    $rules[0].IdentityReference.Value -ne $root.GetOwner($sid).Value -or
                    $rules[0].AccessControlType -ne 'Allow') { exit 2 }
            }
        "#,
        )
        .env("JUNBAN_ACL_TEST_DIR", &profile)
        .status()
        .unwrap();
    drop(owner);
    assert!(status.success());
}

#[test]
fn private_artifact_privacy_failure_happens_before_write() {
    let directory = TestDir::new();
    let path = directory.0.join("artifact");
    let error = create_owner_private_file_with(&path, |file| {
        assert_eq!(file.metadata().unwrap().len(), 0);
        Err(io::Error::other("injected privacy failure"))
    })
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::Other);
    assert!(!path.exists());
}

#[cfg(unix)]
#[test]
fn private_artifact_is_0600_and_no_replace_wins_race() {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;

    let directory = TestDir::new();
    let destination = directory.0.join("artifact");
    let (mut file, temp) = create_private_artifact_temp(&destination).unwrap();
    file.write_all(b"new").unwrap();
    file.sync_all().unwrap();
    drop(file);
    fs::write(&destination, b"racer").unwrap();

    let error = publish_private_artifact(&temp, &destination, false).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&destination).unwrap(), b"racer");
    assert_eq!(
        fs::metadata(&temp).unwrap().permissions().mode() & 0o777,
        0o600
    );
    fs::remove_file(temp).unwrap();
}

#[test]
fn private_artifact_finalize_failure_preserves_old_destination_and_temp() {
    use std::io::Write;

    let directory = TestDir::new();
    let destination = directory.0.join("artifact");
    fs::write(&destination, b"old").unwrap();
    let (mut file, temp) = create_private_artifact_temp(&destination).unwrap();
    file.write_all(b"new").unwrap();
    file.sync_all().unwrap();
    drop(file);

    let error = publish_private_artifact_with(
        &temp,
        &destination,
        true,
        |_source, _destination, replace| {
            assert!(replace);
            Err(io::Error::other("injected finalize failure"))
        },
        sync_directory,
    )
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::Other);
    assert_eq!(fs::read(&destination).unwrap(), b"old");
    assert_eq!(fs::read(&temp).unwrap(), b"new");
    fs::remove_file(temp).unwrap();
}

// --- Phase 2 core review regressions (DB-P2-001 .. DB-P2-011) ---

fn project_draft(name: &str) -> ProjectDraft {
    ProjectDraft {
        name: EntityName::new(name).unwrap(),
        color: HexColor::new("#112233").unwrap(),
        icon: None,
        parent_id: None,
        favorite: false,
        archived: false,
        view: Default::default(),
        sort_order: SortOrder::default(),
    }
}

#[tokio::test]
async fn db_p2_001_catalog_and_comment_create_ids_replay_stably() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();

    let project_op = operation();
    let first = repository
        .create_project(project_op, ProjectId::new(), project_draft("Work"), now())
        .await
        .unwrap();
    let original_id = match &first.event.snapshot {
        Some(junban_app::ResourceSnapshot::Project { project }) => project.id,
        _ => panic!("expected project snapshot"),
    };
    let replay = repository
        .create_project(project_op, ProjectId::new(), project_draft("Work"), now())
        .await
        .unwrap();
    assert_eq!(replay, first);
    assert!(!replay.newly_committed);
    assert!(first.newly_committed);
    match &replay.event.snapshot {
        Some(junban_app::ResourceSnapshot::Project { project }) => {
            assert_eq!(project.id, original_id);
        }
        _ => panic!("expected project snapshot"),
    }
    assert_eq!(
        repository
            .create_project(project_op, ProjectId::new(), project_draft("Other"), now())
            .await,
        Err(RepositoryError::IdempotencyMismatch)
    );

    let section_op = operation();
    let section_first = repository
        .create_section(
            section_op,
            junban_domain::SectionId::new(),
            SectionDraft {
                project_id: original_id,
                name: EntityName::new("Todo").unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let section_replay = repository
        .create_section(
            section_op,
            junban_domain::SectionId::new(),
            SectionDraft {
                project_id: original_id,
                name: EntityName::new("Todo").unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(section_replay, section_first);

    let tag_op = operation();
    let tag_first = repository
        .create_tag(
            tag_op,
            TagId::new(),
            TagDraft {
                name: TagName::new("rust").unwrap(),
                color: HexColor::new("#abcdef").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository
            .create_tag(
                tag_op,
                TagId::new(),
                TagDraft {
                    name: TagName::new("rust").unwrap(),
                    color: HexColor::new("#abcdef").unwrap(),
                },
                now(),
            )
            .await
            .unwrap(),
        tag_first
    );

    let template_op = operation();
    let template_id = TemplateId::new();
    repository
        .create_template(
            template_op,
            template_id,
            TemplateDraft {
                name: EntityName::new("Bug").unwrap(),
                title: TaskTitle::new("Fix {{area}}").unwrap(),
                description: junban_domain::MarkdownText::empty(),
                priority: None,
                tag_names: vec![],
                project_id: None,
                recurrence_rule: None,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    // Restart-style: reopen and replay template apply with a generated task id.
    drop(repository);
    drop(owner);
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let apply_op = operation();
    let applied = repository
        .apply_template(
            apply_op,
            TaskId::new(),
            TemplateApply {
                template_id,
                variables: vec![("area".into(), "parser".into())],
            },
            now(),
        )
        .await
        .unwrap();
    let task_id = applied.task().unwrap().id;
    let applied_replay = repository
        .apply_template(
            apply_op,
            TaskId::new(),
            TemplateApply {
                template_id,
                variables: vec![("area".into(), "parser".into())],
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(applied_replay.task().unwrap().id, task_id);
    assert!(!applied_replay.newly_committed);

    let comment_op = operation();
    let comment_first = repository
        .create_comment(
            comment_op,
            CommentId::new(),
            task_id,
            CommentBody::new("note").unwrap(),
            now(),
        )
        .await
        .unwrap();
    let comment_replay = repository
        .create_comment(
            comment_op,
            CommentId::new(),
            task_id,
            CommentBody::new("note").unwrap(),
            now(),
        )
        .await
        .unwrap();
    assert_eq!(comment_replay, comment_first);
    assert_eq!(repository.list_comments(task_id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn db_p2_002_bulk_complete_cascades_pending_descendants_and_caps() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let parent = create_simple(&repository, "P").await.task().unwrap().id;
    let mut child_draft = draft("C");
    child_draft.parent_id = Some(parent);
    let child = repository
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let mut cancelled_draft = draft("X");
    cancelled_draft.parent_id = Some(parent);
    let cancelled = repository
        .create_task(operation(), TaskId::new(), cancelled_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .cancel_task(operation(), cancelled, now())
        .await
        .unwrap();
    let other = create_simple(&repository, "O").await.task().unwrap().id;

    let complete_op = operation();
    let mutation = repository
        .bulk_tasks(
            complete_op,
            vec![parent, other],
            BulkAction::Complete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
    assert_eq!(mutation.event.affected.task_ids.len(), 3);
    assert!(mutation.event.affected.task_ids.contains(&parent));
    assert!(mutation.event.affected.task_ids.contains(&child));
    assert!(mutation.event.affected.task_ids.contains(&other));
    assert!(!mutation.event.affected.task_ids.contains(&cancelled));
    assert_eq!(
        repository.get_task(child).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(
        repository.get_task(cancelled).await.unwrap().status,
        TaskStatus::Cancelled
    );

    repository
        .undo(complete_op, operation(), now())
        .await
        .unwrap();
    assert_eq!(
        repository.get_task(child).await.unwrap().status,
        TaskStatus::Pending
    );

    // Selected completed task is still a conflict.
    repository
        .complete_task(operation(), other, now(), temporal())
        .await
        .unwrap();
    assert_eq!(
        repository
            .bulk_tasks(
                operation(),
                vec![other],
                BulkAction::Complete,
                now(),
                temporal()
            )
            .await,
        Err(RepositoryError::Conflict)
    );

    // Over-cap expanded set is rejected before write.
    let root = create_simple(&repository, "root-cap")
        .await
        .task()
        .unwrap()
        .id;
    for index in 0..MAX_BULK_IDS {
        let mut child = draft(&format!("d{index}"));
        child.parent_id = Some(root);
        repository
            .create_task(operation(), TaskId::new(), child, now())
            .await
            .unwrap();
    }
    let before = repository.diagnostics().await.unwrap().revision;
    assert_eq!(
        repository
            .bulk_tasks(
                operation(),
                vec![root],
                BulkAction::Complete,
                now(),
                temporal()
            )
            .await,
        Err(RepositoryError::OperationTooLarge)
    );
    assert_eq!(repository.diagnostics().await.unwrap().revision, before);
    assert_eq!(
        repository.get_task(root).await.unwrap().status,
        TaskStatus::Pending
    );
}

#[tokio::test]
async fn db_p2_003_move_order_anchors_restore_sibling_order_on_undo() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let mut ids = Vec::new();
    for title in ["a", "b", "c", "d"] {
        ids.push(create_simple(&repository, title).await.task().unwrap().id);
    }
    // Establish deterministic starting order a,b,c,d.
    repository
        .reorder_tasks(
            operation(),
            ReorderScope {
                project_id: Some(None),
                section_id: Some(None),
                parent_id: Some(None),
            },
            ids.clone(),
            None,
            now(),
        )
        .await
        .unwrap();

    async fn orders(repo: &SqliteRepository, ids: &[TaskId]) -> Vec<(TaskId, i64)> {
        let mut out = Vec::new();
        for id in ids {
            let task = repo.get_task(*id).await.unwrap();
            out.push((*id, task.sort_order.get()));
        }
        out.sort_by_key(|(_, order)| *order);
        out
    }

    let before = orders(&repository, &ids).await;
    let move_op = operation();
    repository
        .move_task(
            move_op,
            ids[3],
            MoveTarget {
                parent_id: None,
                project_id: None,
                section_id: None,
                order: OrderAnchor::First,
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(orders(&repository, &ids).await[0].0, ids[3]);
    repository.undo(move_op, operation(), now()).await.unwrap();
    assert_eq!(orders(&repository, &ids).await, before);

    let move_last = operation();
    repository
        .move_task(
            move_last,
            ids[0],
            MoveTarget {
                parent_id: None,
                project_id: None,
                section_id: None,
                order: OrderAnchor::Last,
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(orders(&repository, &ids).await.last().unwrap().0, ids[0]);
    repository
        .undo(move_last, operation(), now())
        .await
        .unwrap();

    let move_before = operation();
    repository
        .move_task(
            move_before,
            ids[3],
            MoveTarget {
                parent_id: None,
                project_id: None,
                section_id: None,
                order: OrderAnchor::Before { task_id: ids[1] },
            },
            now(),
        )
        .await
        .unwrap();
    let ordered = orders(&repository, &ids).await;
    let pos_d = ordered.iter().position(|(id, _)| *id == ids[3]).unwrap();
    let pos_b = ordered.iter().position(|(id, _)| *id == ids[1]).unwrap();
    assert_eq!(pos_d + 1, pos_b);
    repository
        .undo(move_before, operation(), now())
        .await
        .unwrap();

    let move_after = operation();
    repository
        .move_task(
            move_after,
            ids[0],
            MoveTarget {
                parent_id: None,
                project_id: None,
                section_id: None,
                order: OrderAnchor::After { task_id: ids[2] },
            },
            now(),
        )
        .await
        .unwrap();
    let ordered = orders(&repository, &ids).await;
    let pos_a = ordered.iter().position(|(id, _)| *id == ids[0]).unwrap();
    let pos_c = ordered.iter().position(|(id, _)| *id == ids[2]).unwrap();
    assert_eq!(pos_c + 1, pos_a);
    repository
        .undo(move_after, operation(), now())
        .await
        .unwrap();
    assert_eq!(orders(&repository, &ids).await, before);
}

#[tokio::test]
async fn db_p2_004_anchored_move_enforces_exact_affected_task_ceiling() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(
            operation(),
            project_id,
            project_draft("Anchor source"),
            now(),
        )
        .await
        .unwrap();
    let mut source_draft = draft("anchored move");
    source_draft.project_id = Some(project_id);
    let moved_id = TaskId::new();
    repository
        .create_task(operation(), moved_id, source_draft, now())
        .await
        .unwrap();
    let mut target_ids = Vec::new();
    for index in 0..(MAX_BULK_IDS - 1) {
        target_ids.push(
            create_simple(&repository, &format!("anchor-target-{index}"))
                .await
                .task()
                .unwrap()
                .id,
        );
    }

    let before = repository.diagnostics().await.unwrap();
    let move_operation = operation();
    let mutation = repository
        .move_task(
            move_operation,
            moved_id,
            MoveTarget {
                parent_id: None,
                project_id: Some(None),
                section_id: Some(None),
                order: OrderAnchor::First,
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(mutation.event.affected.task_ids.len(), MAX_BULK_IDS);
    let after = repository.diagnostics().await.unwrap();
    assert_eq!(after.revision, before.revision + 1);
    let sibling_activity = repository
        .list_task_activity(target_ids[0], None, None, 100)
        .await
        .unwrap();
    assert!(sibling_activity.iter().any(|entry| {
        entry.operation_id == move_operation && entry.field.as_deref() == Some("sort_order")
    }));
    repository
        .undo(move_operation, operation(), now())
        .await
        .unwrap();
    assert_eq!(
        repository.get_task(moved_id).await.unwrap().project_id,
        Some(project_id)
    );

    // One more target sibling makes the anchored rewrite 501 tasks and must roll back.
    create_simple(&repository, "anchor-over-cap").await;
    let before_rejection = repository.diagnostics().await.unwrap();
    assert_eq!(
        repository
            .move_task(
                operation(),
                moved_id,
                MoveTarget {
                    parent_id: None,
                    project_id: Some(None),
                    section_id: Some(None),
                    order: OrderAnchor::Last,
                },
                now(),
            )
            .await,
        Err(RepositoryError::OperationTooLarge)
    );
    let after_rejection = repository.diagnostics().await.unwrap();
    assert_eq!(after_rejection.revision, before_rejection.revision);
    assert_eq!(after_rejection.activity, before_rejection.activity);
    assert_eq!(
        repository.get_task(moved_id).await.unwrap().project_id,
        Some(project_id)
    );
}

#[tokio::test]
async fn db_p2_003_keep_move_does_not_rewrite_or_cap_untouched_siblings() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(operation(), project_id, project_draft("Source"), now())
        .await
        .unwrap();
    let mut source_draft = draft("move me");
    source_draft.project_id = Some(project_id);
    let moved_id = TaskId::new();
    repository
        .create_task(operation(), moved_id, source_draft, now())
        .await
        .unwrap();
    for index in 0..=MAX_BULK_IDS {
        create_simple(&repository, &format!("untouched-{index}")).await;
    }

    let mutation = repository
        .move_task(
            operation(),
            moved_id,
            MoveTarget {
                parent_id: None,
                project_id: Some(None),
                section_id: Some(None),
                order: OrderAnchor::Keep,
            },
            now(),
        )
        .await
        .unwrap();

    assert_eq!(mutation.event.affected.task_ids, vec![moved_id]);
    assert_eq!(
        repository.get_task(moved_id).await.unwrap().project_id,
        None
    );
}

#[tokio::test]
async fn db_p2_004_catalog_delete_enforces_task_ceiling_and_activity() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(operation(), project_id, project_draft("Cap"), now())
        .await
        .unwrap();
    let section_id = junban_domain::SectionId::new();
    repository
        .create_section(
            operation(),
            section_id,
            SectionDraft {
                project_id,
                name: EntityName::new("S").unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    let tag_id = TagId::new();
    repository
        .create_tag(
            operation(),
            tag_id,
            TagDraft {
                name: TagName::new("keep").unwrap(),
                color: HexColor::new("#010203").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();

    // 500 tasks: delete succeeds with activity and affected ids.
    let mut task_ids = Vec::new();
    for index in 0..MAX_BULK_IDS {
        let mut d = draft(&format!("t{index}"));
        d.project_id = Some(project_id);
        d.section_id = Some(section_id);
        d.tag_ids = vec![tag_id];
        task_ids.push(
            repository
                .create_task(operation(), TaskId::new(), d, now())
                .await
                .unwrap()
                .task()
                .unwrap()
                .id,
        );
    }
    let deleted_section = repository
        .delete_section(operation(), section_id, now())
        .await
        .unwrap();
    assert_eq!(deleted_section.event.affected.task_ids.len(), MAX_BULK_IDS);
    let sample = repository.get_task(task_ids[0]).await.unwrap();
    assert_eq!(sample.project_id, Some(project_id));
    assert_eq!(sample.section_id, None);
    let activity = repository
        .list_task_activity(task_ids[0], None, None, 20)
        .await
        .unwrap();
    assert!(
        activity
            .iter()
            .any(|row| row.field.as_deref() == Some("section_id"))
    );

    // 501st task makes project delete too large and rolls back.
    let mut extra = draft("overflow");
    extra.project_id = Some(project_id);
    extra.tag_ids = vec![tag_id];
    repository
        .create_task(operation(), TaskId::new(), extra, now())
        .await
        .unwrap();
    let before = repository.diagnostics().await.unwrap().revision;
    assert_eq!(
        repository
            .delete_project(operation(), project_id, now())
            .await,
        Err(RepositoryError::OperationTooLarge)
    );
    assert_eq!(repository.diagnostics().await.unwrap().revision, before);
    assert!(
        repository
            .list_catalog()
            .await
            .unwrap()
            .projects
            .iter()
            .any(|project| project.id == project_id)
    );

    // Tag detach path also caps at 501 linked tasks.
    let before = repository.diagnostics().await.unwrap().revision;
    assert_eq!(
        repository.delete_tag(operation(), tag_id, now()).await,
        Err(RepositoryError::OperationTooLarge)
    );
    assert_eq!(repository.diagnostics().await.unwrap().revision, before);
}

#[tokio::test]
async fn db_p2_005_event_catch_up_is_bounded_and_can_require_resync() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    for index in 0..5 {
        create_simple(&repository, &format!("e{index}")).await;
    }
    match repository.list_events(0).await.unwrap() {
        EventCatchUp::Page {
            events,
            has_more,
            latest_revision,
        } => {
            assert_eq!(events.len(), 5);
            assert!(!has_more);
            assert_eq!(latest_revision, 5);
        }
        EventCatchUp::ResyncRequired { .. } => panic!("expected page"),
    }

    // Force retained history to start after revision 2.
    repository
        .execute_batch("DELETE FROM events WHERE revision <= 2".into())
        .await
        .unwrap();
    match repository.list_events(0).await.unwrap() {
        EventCatchUp::ResyncRequired { latest_revision } => assert_eq!(latest_revision, 5),
        EventCatchUp::Page { .. } => panic!("expected resync"),
    }
    match repository.list_events(2).await.unwrap() {
        EventCatchUp::Page { events, .. } => {
            assert_eq!(events.len(), 3);
            assert_eq!(events[0].revision, 3);
        }
        EventCatchUp::ResyncRequired { .. } => panic!("cursor at retained edge should page"),
    }

    // Pruning keeps at most 2048 events after commits.
    repository
        .execute_batch(
            "DELETE FROM events; DELETE FROM activity; DELETE FROM operation_receipts; DELETE FROM operation_undo; UPDATE app_state SET global_revision = 0;".into(),
        )
        .await
        .unwrap();
    // Insert just over the retain count using mutations would be slow; seed rows then commit one.
    let mut seed = String::from("BEGIN;");
    for revision in 1..=2050 {
        seed.push_str(&format!(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at) \
             VALUES ({revision}, 'task.created', '00000000-0000-4000-8000-000000000001', '{{\"revision\":{revision}}}', '2026-07-28T12:00:00Z');"
        ));
    }
    seed.push_str("UPDATE app_state SET global_revision = 2050; COMMIT;");
    repository.execute_batch(seed).await.unwrap();
    create_simple(&repository, "prune-trigger").await;
    let count: i64 = {
        // diagnostics.events after prune
        repository.diagnostics().await.unwrap().events
    };
    assert!(count <= junban_app::EVENT_RETAIN_MAX_COUNT as i64);
    assert!(count <= 2048);
}

#[tokio::test]
async fn db_p2_005_event_pages_enforce_serialized_byte_budget() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let payload = "💾".repeat(9_000);
    for index in 0..110 {
        let mut task = draft(&format!("large-event-{index}"));
        task.description = MarkdownText::new(payload.clone()).unwrap();
        repository
            .create_task(operation(), TaskId::new(), task, now())
            .await
            .unwrap();
    }

    let mut cursor = 0;
    let mut total = 0;
    let mut first_page_count = None;
    loop {
        let EventCatchUp::Page {
            events, has_more, ..
        } = repository.list_events(cursor).await.unwrap()
        else {
            panic!("retained cursor should return a page");
        };
        let bytes: usize = events
            .iter()
            .map(|event| serde_json::to_string(event).unwrap().len())
            .sum();
        assert!(events.len() <= junban_app::EVENT_CATCHUP_MAX_COUNT);
        assert!(bytes <= junban_app::EVENT_CATCHUP_MAX_BYTES);
        if first_page_count.is_none() {
            first_page_count = Some(events.len());
            assert!(has_more);
            assert!(events.len() < junban_app::EVENT_CATCHUP_MAX_COUNT);
        }
        total += events.len();
        cursor = events.last().map_or(cursor, |event| event.revision);
        if !has_more {
            break;
        }
    }
    assert_eq!(total, 110);
}

#[tokio::test]
async fn db_p2_006_expired_open_undone_and_redo_receipts_are_cleaned() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();

    let open_op = operation();
    let task = repository
        .create_task(open_op, TaskId::new(), draft("open"), now())
        .await
        .unwrap();
    let task_id = task.task().unwrap().id;

    let patch_op = operation();
    repository
        .patch_task(
            patch_op,
            task_id,
            TaskPatch {
                title: Some(TaskTitle::new("patched").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    let undo_op = operation();
    repository.undo(patch_op, undo_op, now()).await.unwrap();
    let redo_op = operation();
    repository.undo(undo_op, redo_op, now()).await.unwrap();

    let expired = now().checked_sub((31 * 24).hours()).unwrap().to_string();
    repository
        .execute_batch(format!(
            "UPDATE operation_receipts SET expires_at = '{expired}';"
        ))
        .await
        .unwrap();

    // The next request must enforce expiry before replay/undo lookup; no separate
    // successful mutation is needed to trigger cleanup.
    for op in [open_op, patch_op, undo_op, redo_op] {
        assert_eq!(
            repository.undo(op, operation(), now()).await.unwrap_err(),
            RepositoryError::NotFound,
            "expired receipt {op} should not remain undoable"
        );
    }
    let diagnostics = repository.diagnostics().await.unwrap();
    assert_eq!(diagnostics.receipts, 0);

    // Reusing an expired operation ID is a new commit, never a stale replay.
    let revision = diagnostics.revision;
    let retried = repository
        .create_task(open_op, TaskId::new(), draft("open"), now())
        .await
        .unwrap();
    assert!(retried.newly_committed);
    assert_eq!(retried.event.revision, u64::try_from(revision).unwrap() + 1);
}

#[tokio::test]
async fn db_p2_007_overlapping_bulk_delete_dedupes_closure_and_undoes() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let parent = create_simple(&repository, "P").await.task().unwrap().id;
    let mut child_draft = draft("C");
    child_draft.parent_id = Some(parent);
    let child = repository
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    repository
        .create_comment(
            operation(),
            CommentId::new(),
            parent,
            CommentBody::new("shared").unwrap(),
            now(),
        )
        .await
        .unwrap();
    repository
        .add_relation(operation(), parent, child, RelationKind::Blocks, now())
        .await
        .unwrap();

    let delete_op = operation();
    repository
        .bulk_tasks(
            delete_op,
            vec![parent, child],
            BulkAction::Delete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
    assert!(matches!(
        repository.get_task(parent).await,
        Err(RepositoryError::NotFound)
    ));
    repository
        .undo(delete_op, operation(), now())
        .await
        .unwrap();
    assert_eq!(repository.list_comments(parent).await.unwrap().len(), 1);
    assert_eq!(repository.list_relations(parent).await.unwrap().len(), 1);
    assert_eq!(
        repository.get_task(child).await.unwrap().parent_id,
        Some(parent)
    );
}

#[tokio::test]
async fn db_p2_008_undo_missing_post_image_and_refs_are_conflicts() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let project_id = ProjectId::new();
    repository
        .create_project(operation(), project_id, project_draft("Temp"), now())
        .await
        .unwrap();
    let mut d = draft("linked");
    d.project_id = Some(project_id);
    let task_id = repository
        .create_task(operation(), TaskId::new(), d, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let patch_op = operation();
    repository
        .patch_task(
            patch_op,
            task_id,
            TaskPatch {
                title: Some(TaskTitle::new("changed").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    // Break expected post-image by mutating the task outside undo validation.
    repository
        .patch_task(
            operation(),
            task_id,
            TaskPatch {
                title: Some(TaskTitle::new("newer").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        repository.undo(patch_op, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );

    // Delete then remove required project reference before undo => Conflict.
    let mut d2 = draft("to-delete");
    d2.project_id = Some(project_id);
    let doomed = repository
        .create_task(operation(), TaskId::new(), d2, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let delete_op = operation();
    repository
        .delete_task(delete_op, doomed, now())
        .await
        .unwrap();
    repository
        .delete_project(operation(), project_id, now())
        .await
        .unwrap();
    assert_eq!(
        repository.undo(delete_op, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn db_p2_009_bulk_move_rejects_non_keep_order_without_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let id = create_simple(&repository, "m").await.task().unwrap().id;
    let before = repository.diagnostics().await.unwrap().revision;
    let err = repository
        .bulk_tasks(
            operation(),
            vec![id],
            BulkAction::Move {
                target: MoveTarget {
                    parent_id: None,
                    project_id: None,
                    section_id: None,
                    order: OrderAnchor::First,
                },
            },
            now(),
            temporal(),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, RepositoryError::Validation(_)));
    assert_eq!(repository.diagnostics().await.unwrap().revision, before);
    assert_eq!(repository.get_task(id).await.unwrap().sort_order.get(), 0);
}

#[tokio::test]
async fn db_p2_010_replay_flag_and_serialized_response_are_stable() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let op = operation();
    let first = repository
        .create_task(op, TaskId::new(), draft("flag"), now())
        .await
        .unwrap();
    assert!(first.newly_committed);
    let json = serde_json::to_string(&first).unwrap();
    assert!(!json.contains("newly_committed"));
    let replay = repository
        .create_task(op, TaskId::new(), draft("flag"), now())
        .await
        .unwrap();
    assert!(!replay.newly_committed);
    assert_eq!(serde_json::to_string(&replay).unwrap(), json);
}

#[tokio::test]
async fn db_p2_011_cursor_validation_covers_each_sort() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();
    let task_id = create_simple(&repository, "cursor")
        .await
        .task()
        .unwrap()
        .id;
    let as_of = "2026-07-28".parse().unwrap();

    let cases = [
        (TaskSort::SortOrderAsc, "0", "nope"),
        (TaskSort::CreatedAsc, "2026-07-28T12:00:00Z", "yesterday"),
        (TaskSort::CreatedDesc, "2026-07-28T12:00:00Z", "not-a-time"),
        (TaskSort::UpdatedDesc, "2026-07-28T12:00:00Z", ""),
        (TaskSort::DueAsc, "9999-99-99", "tomorrow"),
        (TaskSort::DueDesc, "", "32"),
        (TaskSort::PriorityAsc, "99", "7"),
        (TaskSort::TitleAsc, "cursor", ""),
    ];
    for (sort, valid, invalid) in cases {
        let mut ok = TaskQuery::new().with_limit(10).unwrap();
        ok.sort = sort;
        ok.cursor = Some(TaskCursor {
            sort_value: valid.into(),
            task_id,
        });
        assert!(
            repository.list_tasks(ok, list_as_of(as_of)).await.is_ok(),
            "valid cursor rejected for {sort:?}"
        );

        let mut bad = TaskQuery::new().with_limit(10).unwrap();
        bad.sort = sort;
        bad.cursor = Some(TaskCursor {
            sort_value: invalid.into(),
            task_id,
        });
        let err = repository
            .list_tasks(bad, list_as_of(as_of))
            .await
            .unwrap_err();
        assert!(
            matches!(err, RepositoryError::Validation(_)),
            "invalid cursor not validated for {sort:?}: {err:?}"
        );
    }
}

// ── Phase 3 recurrence complete / uncomplete ───────────────────────────────

use jiff::civil::{Time, date};
use junban_domain::{
    DreadLevel, LocalDueTime, MonthlyAnchorDay, RecurrenceRule, UncompleteOutcome,
};

fn recurring_draft(title: &str, rule: &str, due: Option<&str>) -> TaskDraft {
    let mut d = draft(title);
    d.recurrence_rule = Some(RecurrenceRule::new(rule).unwrap());
    if let Some(due) = due {
        d.due_date = Some(due.parse().unwrap());
    }
    d
}

async fn find_generated(repo: &SqliteRepository, source: TaskId) -> Option<junban_domain::Task> {
    let query = TaskQuery::new().with_limit(100).unwrap();
    let page = repo
        .list_tasks(query, list_as_of_str("2026-07-28"))
        .await
        .unwrap();
    page.tasks
        .into_iter()
        .find(|task| task.recurrence_source_id == Some(source))
}

async fn completed_recurrence(
    repo: &SqliteRepository,
    title: &str,
) -> (OperationId, TaskId, TaskId) {
    let source = create_draft(repo, recurring_draft(title, "daily", Some("2026-07-28"))).await;
    let completion = operation();
    repo.complete_task(completion, source, now(), temporal())
        .await
        .unwrap();
    let generated = find_generated(repo, source).await.unwrap().id;
    (completion, source, generated)
}

async fn assert_uncomplete_conflicts_without_writes(
    repo: &SqliteRepository,
    source: TaskId,
    generated: TaskId,
) {
    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.uncomplete_task(operation(), source, now(), temporal())
            .await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(
        repo.get_task(source).await.unwrap().status,
        TaskStatus::Completed
    );
    assert!(repo.get_task(generated).await.is_ok());
}

async fn assert_completion_undo_conflicts_without_writes(
    repo: &SqliteRepository,
    completion: OperationId,
    source: TaskId,
    generated: TaskId,
) {
    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.undo(completion, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(
        repo.get_task(source).await.unwrap().status,
        TaskStatus::Completed
    );
    assert!(repo.get_task(generated).await.is_ok());
}

#[tokio::test]
async fn p3_rec_daily_weekly_monthly_yearly_weekdays_every_n() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let cases = [
        ("daily", "2026-07-28", "2026-07-29"),
        ("weekly", "2026-07-28", "2026-08-04"),
        ("monthly", "2026-01-31", "2026-02-28"),
        ("yearly", "2024-02-29", "2025-03-01"),
        ("weekdays", "2026-07-31", "2026-08-03"), // Friday -> Monday
        ("every 3 days", "2026-07-28", "2026-07-31"),
        ("every 2 weeks", "2026-07-28", "2026-08-11"),
    ];
    for (rule, due, expect_next) in cases {
        let id = create_draft(&repo, recurring_draft(rule, rule, Some(due))).await;
        let op = operation();
        let mutation = repo.complete_task(op, id, now(), temporal()).await.unwrap();
        assert_eq!(mutation.event.affected.task_ids.len(), 2, "rule={rule}");
        let child = find_generated(&repo, id).await.expect("generated child");
        assert_eq!(
            child.due_date.unwrap().to_string(),
            expect_next,
            "rule={rule}"
        );
        assert_eq!(child.status, TaskStatus::Pending);
        assert_eq!(child.recurrence_source_id, Some(id));
        assert_eq!(
            repo.get_task(id).await.unwrap().status,
            TaskStatus::Completed
        );
        assert_eq!(
            repo.get_task(id).await.unwrap().completion_operation_id,
            Some(op)
        );
        if rule == "monthly" {
            assert_eq!(
                child.recurrence_anchor_day.map(MonthlyAnchorDay::get),
                Some(31)
            );
        }
        if rule == "yearly" {
            assert_eq!(
                child.recurrence_anchor_day.map(MonthlyAnchorDay::get),
                Some(29)
            );
        }
    }
}

#[tokio::test]
async fn daily_reminder_keeps_new_york_wall_time_across_spring_forward() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let mut draft = recurring_draft("Morning task", "daily", Some("2027-03-13"));
    draft.due_time = Some(LocalDueTime::parse("09:00", "America/New_York").unwrap());
    draft.remind_at = Some("2027-03-13T13:45:00Z".parse().unwrap()); // 08:45 EST
    let source = create_draft(&repo, draft).await;

    repo.complete_task(
        operation(),
        source,
        "2027-03-13T14:00:00Z".parse().unwrap(),
        TemporalContext::new(date(2027, 3, 13), TimeZone::UTC),
    )
    .await
    .unwrap();
    let next = find_generated(&repo, source).await.unwrap();
    assert_eq!(next.due_date, Some(date(2027, 3, 14)));
    // 08:45 EDT is one hour earlier in UTC than the previous day's reminder.
    assert_eq!(
        next.remind_at,
        Some("2027-03-14T12:45:00Z".parse().unwrap())
    );
}

#[tokio::test]
async fn p3_rec_date_only_timed_dst_no_due_overdue_offsets() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    // Date-only with reminder/deadline offsets from server-local start-of-day.
    let mut date_only = recurring_draft("date-only", "daily", Some("2026-07-28"));
    date_only.remind_at = Some("2026-07-28T06:00:00Z".parse().unwrap()); // 6h after UTC midnight
    date_only.deadline = Some("2026-07-28T18:00:00Z".parse().unwrap());
    let date_id = create_draft(&repo, date_only).await;
    repo.complete_task(operation(), date_id, now(), temporal())
        .await
        .unwrap();
    let child = find_generated(&repo, date_id).await.unwrap();
    assert_eq!(child.due_date.unwrap().to_string(), "2026-07-29");
    assert_eq!(child.due_time, None);
    assert_eq!(child.remind_at.unwrap().to_string(), "2026-07-29T06:00:00Z");
    assert_eq!(child.deadline.unwrap().to_string(), "2026-07-29T18:00:00Z");

    // Timed through America/New_York spring-forward gap.
    let mut timed = recurring_draft("timed", "daily", Some("2024-03-09"));
    timed.due_time = Some(LocalDueTime::new(
        Time::constant(2, 30, 0, 0),
        junban_domain::TimeZoneName::new("America/New_York").unwrap(),
    ));
    timed.remind_at = Some("2024-03-09T06:30:00Z".parse().unwrap()); // 1h before 07:30Z due
    timed.deadline = Some("2024-03-09T08:30:00Z".parse().unwrap()); // 1h after
    let timed_id = create_draft(&repo, timed).await;
    let tctx = TemporalContext::new(date(2024, 3, 9), TimeZone::UTC);
    repo.complete_task(operation(), timed_id, now(), tctx)
        .await
        .unwrap();
    let timed_child = find_generated(&repo, timed_id).await.unwrap();
    assert_eq!(timed_child.due_date.unwrap().to_string(), "2024-03-10");
    // Gap resolves 02:30 -> 03:30 EDT = 07:30Z; offsets preserved from source 07:30Z basis.
    assert_eq!(
        timed_child.remind_at.unwrap().to_string(),
        "2024-03-10T06:30:00Z"
    );
    assert_eq!(
        timed_child.deadline.unwrap().to_string(),
        "2024-03-10T08:30:00Z"
    );

    // No-due clears absolute reminder/deadline and uses sampled date.
    let mut no_due = recurring_draft("no-due", "daily", None);
    no_due.remind_at = Some("2026-07-28T12:00:00Z".parse().unwrap());
    no_due.deadline = Some("2026-07-28T18:00:00Z".parse().unwrap());
    let no_due_id = create_draft(&repo, no_due).await;
    repo.complete_task(operation(), no_due_id, now(), temporal())
        .await
        .unwrap();
    let no_due_child = find_generated(&repo, no_due_id).await.unwrap();
    assert_eq!(no_due_child.due_date.unwrap().to_string(), "2026-07-29");
    assert_eq!(no_due_child.remind_at, None);
    assert_eq!(no_due_child.deadline, None);

    // Overdue advances once, not catch-up skip.
    let overdue_id = create_draft(
        &repo,
        recurring_draft("overdue", "weekly", Some("2026-01-01")),
    )
    .await;
    repo.complete_task(operation(), overdue_id, now(), temporal())
        .await
        .unwrap();
    let overdue_child = find_generated(&repo, overdue_id).await.unwrap();
    assert_eq!(overdue_child.due_date.unwrap().to_string(), "2026-01-08");
}

#[tokio::test]
async fn p3_rec_manual_due_or_rule_resets_anchor_and_clearing_clears() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let mut d = recurring_draft("anchor", "monthly", Some("2026-01-31"));
    d.recurrence_anchor_day = Some(MonthlyAnchorDay::new(31).unwrap());
    let id = create_draft(&repo, d).await;
    assert_eq!(
        repo.get_task(id)
            .await
            .unwrap()
            .recurrence_anchor_day
            .map(MonthlyAnchorDay::get),
        Some(31)
    );
    repo.patch_task(
        operation(),
        id,
        TaskPatch {
            due_date: Some(Some("2026-03-15".parse().unwrap())),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    assert_eq!(
        repo.get_task(id)
            .await
            .unwrap()
            .recurrence_anchor_day
            .map(MonthlyAnchorDay::get),
        Some(15)
    );
    repo.patch_task(
        operation(),
        id,
        TaskPatch {
            recurrence_rule: Some(None),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    assert_eq!(repo.get_task(id).await.unwrap().recurrence_anchor_day, None);
}

#[tokio::test]
async fn p3_rec_copies_user_fields_without_parent_comments_relations() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let project = repo
        .create_project(
            operation(),
            ProjectId::new(),
            ProjectDraft {
                name: EntityName::new("P").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap()
        .event
        .primary
        .unwrap()
        .id;
    let project_id = ProjectId::parse(&project).unwrap();
    let section = repo
        .create_section(
            operation(),
            junban_domain::SectionId::new(),
            SectionDraft {
                project_id,
                name: EntityName::new("S").unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap()
        .event
        .primary
        .unwrap()
        .id;
    let section_id = junban_domain::SectionId::parse(&section).unwrap();
    let tag = repo
        .create_tag(
            operation(),
            TagId::new(),
            TagDraft {
                name: TagName::new("t").unwrap(),
                color: HexColor::new("#abcdef").unwrap(),
            },
            now(),
        )
        .await
        .unwrap()
        .event
        .primary
        .unwrap()
        .id;
    let tag_id = TagId::parse(&tag).unwrap();
    let parent = create_simple(&repo, "parent").await.task().unwrap().id;
    let mut d = recurring_draft("rich", "daily", Some("2026-07-28"));
    d.description = MarkdownText::new("body").unwrap();
    d.priority = Some(Priority::new(2).unwrap());
    d.estimated_minutes = Some(EstimatedMinutes::new(25).unwrap());
    d.dread = Some(DreadLevel::new(3).unwrap());
    d.project_id = Some(project_id);
    d.section_id = Some(section_id);
    d.tag_ids = vec![tag_id];
    d.parent_id = Some(parent);
    d.someday = true;
    let id = create_draft(&repo, d).await;
    repo.create_comment(
        operation(),
        CommentId::new(),
        id,
        CommentBody::new("note").unwrap(),
        now(),
    )
    .await
    .unwrap();
    let other = create_simple(&repo, "blocked").await.task().unwrap().id;
    repo.add_relation(operation(), id, other, RelationKind::Blocks, now())
        .await
        .unwrap();
    repo.complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    let child = find_generated(&repo, id).await.unwrap();
    assert_eq!(child.title.as_str(), "rich");
    assert_eq!(child.description.as_str(), "body");
    assert_eq!(child.priority.map(Priority::get), Some(2));
    assert_eq!(child.estimated_minutes.map(|v| v.get()), Some(25));
    assert_eq!(child.dread.map(|v| v.get()), Some(3));
    assert_eq!(child.project_id, Some(project_id));
    assert_eq!(child.section_id, Some(section_id));
    assert_eq!(child.tag_ids, vec![tag_id]);
    assert!(child.someday);
    assert_eq!(child.parent_id, None);
    assert!(repo.list_comments(child.id).await.unwrap().is_empty());
    assert!(repo.list_relations(child.id).await.unwrap().is_empty());
}

#[tokio::test]
async fn p3_rec_exact_retry_restart_and_operation_undo() {
    let directory = TestDir::new();
    let op = operation();
    let (id, child_id, first) = {
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repo = owner.repository();
        let id = create_draft(&repo, recurring_draft("retry", "daily", Some("2026-07-28"))).await;
        let first = repo.complete_task(op, id, now(), temporal()).await.unwrap();
        assert!(first.newly_committed);
        let child = find_generated(&repo, id).await.unwrap();
        let second = repo.complete_task(op, id, now(), temporal()).await.unwrap();
        assert!(!second.newly_committed);
        assert_eq!(first.event, second.event);
        assert_eq!(
            first.event.affected.task_ids,
            second.event.affected.task_ids
        );
        (id, child.id, first)
    };
    // Restart preserves generated occurrence and receipt replay.
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    assert_eq!(
        repo.get_task(child_id).await.unwrap().status,
        TaskStatus::Pending
    );
    let third = repo.complete_task(op, id, now(), temporal()).await.unwrap();
    assert_eq!(third.event.revision, first.event.revision);
    // Operation undo restores source + removes generated child.
    repo.undo(op, operation(), now()).await.unwrap();
    assert_eq!(repo.get_task(id).await.unwrap().status, TaskStatus::Pending);
    assert!(matches!(
        repo.get_task(child_id).await,
        Err(RepositoryError::NotFound)
    ));
}

#[tokio::test]
async fn p3_rec_parent_cascade_and_overlapping_bulk_roots() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let parent = create_draft(&repo, recurring_draft("P", "daily", Some("2026-07-28"))).await;
    let mut child_d = recurring_draft("C", "weekly", Some("2026-07-28"));
    child_d.parent_id = Some(parent);
    let child = create_draft(&repo, child_d).await;
    let mutation = repo
        .complete_task(operation(), parent, now(), temporal())
        .await
        .unwrap();
    // parent + child completed, plus one generated each.
    assert_eq!(mutation.event.affected.task_ids.len(), 4);
    assert!(find_generated(&repo, parent).await.is_some());
    assert!(find_generated(&repo, child).await.is_some());

    // Overlapping bulk roots dedupe before generation.
    let p2 = create_draft(&repo, recurring_draft("P2", "daily", Some("2026-07-28"))).await;
    let mut c2 = recurring_draft("C2", "daily", Some("2026-07-28"));
    c2.parent_id = Some(p2);
    let c2_id = create_draft(&repo, c2).await;
    let bulk = repo
        .bulk_tasks(
            operation(),
            vec![p2, c2_id],
            BulkAction::Complete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
    // two sources + two children, not three sources.
    assert_eq!(bulk.event.affected.task_ids.len(), 4);
}

#[tokio::test]
async fn p3_rec_500_bound_counts_generated_children() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    // 250 recurring roots => 250 + 250 generated = 500 ok; 251 rejects.
    let mut ids = Vec::new();
    for i in 0..251 {
        ids.push(
            create_draft(
                &repo,
                recurring_draft(&format!("r{i}"), "daily", Some("2026-07-28")),
            )
            .await,
        );
    }
    let before = repo.diagnostics().await.unwrap().revision;
    let err = repo
        .bulk_tasks(
            operation(),
            ids.clone(),
            BulkAction::Complete,
            now(),
            temporal(),
        )
        .await
        .unwrap_err();
    assert_eq!(err, RepositoryError::OperationTooLarge);
    assert_eq!(repo.diagnostics().await.unwrap().revision, before);

    ids.pop();
    let ok = repo
        .bulk_tasks(operation(), ids, BulkAction::Complete, now(), temporal())
        .await
        .unwrap();
    assert_eq!(ok.event.affected.task_ids.len(), 500);
}

#[tokio::test]
async fn reversing_parentless_recurrence_rejects_inconsistent_section_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let project = ProjectId::new();
    let other = ProjectId::new();
    for (id, name) in [(project, "A"), (other, "B")] {
        repo.create_project(operation(), id, project_draft(name), now())
            .await
            .unwrap();
    }
    let section = junban_domain::SectionId::new();
    repo.create_section(
        operation(),
        section,
        SectionDraft {
            project_id: other,
            name: EntityName::new("Section of B").unwrap(),
            collapsed: false,
            sort_order: SortOrder::default(),
        },
        now(),
    )
    .await
    .unwrap();
    let (completion, source, generated) = completed_recurrence(&repo, "Root").await;
    // Both foreign keys exist, but the saved scope is invalid. A shortcut
    // before reference validation would accept it and delete the successor.
    repo.execute_batch(format!(
        "UPDATE operation_undo SET inverse_json = json_set(inverse_json,
         '$.sources[0].project_id', '{project}', '$.sources[0].section_id', '{section}')
         WHERE source_operation_id = '{completion}'"
    ))
    .await
    .unwrap();
    let revision = repo.diagnostics().await.unwrap().revision;
    let before = repo.get_task(source).await.unwrap();
    let child = repo.get_task(generated).await.unwrap();
    assert!(matches!(
        repo.uncomplete_task(operation(), source, now(), temporal())
            .await,
        Err(RepositoryError::Validation(
            junban_domain::ValidationError::Invalid {
                field: "section_id",
                ..
            }
        ))
    ));
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(repo.get_task(source).await.unwrap(), before);
    assert_eq!(repo.get_task(generated).await.unwrap(), child);
}

#[tokio::test]
async fn p3_rec_ordinary_exact_uncomplete_source_only_and_divergence() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_draft(&repo, recurring_draft("exact", "daily", Some("2026-07-28"))).await;
    let complete_op = operation();
    repo.complete_task(complete_op, id, now(), temporal())
        .await
        .unwrap();
    let child = find_generated(&repo, id).await.unwrap();
    let un_op = operation();
    let exact = repo
        .uncomplete_task(un_op, id, now(), temporal())
        .await
        .unwrap();
    assert_eq!(exact.uncomplete_outcome, Some(UncompleteOutcome::Exact));
    assert_eq!(repo.get_task(id).await.unwrap().status, TaskStatus::Pending);
    assert!(matches!(
        repo.get_task(child.id).await,
        Err(RepositoryError::NotFound)
    ));
    // Uncomplete itself is undoable and restores source+child.
    repo.undo(un_op, operation(), now()).await.unwrap();
    assert_eq!(
        repo.get_task(id).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(
        repo.get_task(child.id).await.unwrap().status,
        TaskStatus::Pending
    );

    // Divergence: mutate generated child after complete, ordinary uncomplete conflicts.
    let id2 = create_draft(&repo, recurring_draft("div", "daily", Some("2026-07-28"))).await;
    repo.complete_task(operation(), id2, now(), temporal())
        .await
        .unwrap();
    let child2 = find_generated(&repo, id2).await.unwrap();
    repo.patch_task(
        operation(),
        child2.id,
        TaskPatch {
            title: Some(TaskTitle::new("changed").unwrap()),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    let before = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.uncomplete_task(operation(), id2, now(), temporal())
            .await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, before);
    assert_eq!(
        repo.get_task(id2).await.unwrap().status,
        TaskStatus::Completed
    );
    assert!(repo.get_task(child2.id).await.is_ok());

    // Expired/missing receipt => source_only, child preserved.
    let id3 = create_draft(
        &repo,
        recurring_draft("expire", "daily", Some("2026-07-28")),
    )
    .await;
    let cop = operation();
    repo.complete_task(cop, id3, now(), temporal())
        .await
        .unwrap();
    let child3 = find_generated(&repo, id3).await.unwrap();
    // Force-expire the completion receipt/undo material.
    repo.execute_batch(
        "UPDATE operation_receipts SET expires_at = '2000-01-01T00:00:00Z';
         DELETE FROM operation_undo;"
            .into(),
    )
    .await
    .unwrap();
    // Touch cleanup via a no-op path: next mutation runs expiry cleanup.
    let source_only = repo
        .uncomplete_task(operation(), id3, now(), temporal())
        .await
        .unwrap();
    assert_eq!(
        source_only.uncomplete_outcome,
        Some(UncompleteOutcome::SourceOnly)
    );
    assert_eq!(
        repo.get_task(id3).await.unwrap().status,
        TaskStatus::Pending
    );
    assert_eq!(
        repo.get_task(child3.id).await.unwrap().status,
        TaskStatus::Pending
    );
}

#[tokio::test]
async fn p3_final_013_uncomplete_rejects_generated_child_task_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, source, generated) = completed_recurrence(&repo, "child-reference").await;
    let mut child = draft("dependent child");
    child.parent_id = Some(generated);
    let dependent = create_draft(&repo, child).await;

    assert_uncomplete_conflicts_without_writes(&repo, source, generated).await;
    assert_eq!(
        repo.get_task(dependent).await.unwrap().parent_id,
        Some(generated)
    );
}

#[tokio::test]
async fn p3_final_013_undo_rejects_generated_comment_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (completion, source, generated) = completed_recurrence(&repo, "comment-reference").await;
    let comment = CommentId::new();
    repo.create_comment(
        operation(),
        comment,
        generated,
        CommentBody::new("keep me").unwrap(),
        now(),
    )
    .await
    .unwrap();

    assert_completion_undo_conflicts_without_writes(&repo, completion, source, generated).await;
    assert_eq!(repo.list_comments(generated).await.unwrap()[0].id, comment);
}

#[tokio::test]
async fn p3_final_013_uncomplete_rejects_incoming_and_outgoing_relations_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, source, generated) = completed_recurrence(&repo, "relation-reference").await;
    let blocked = create_simple(&repo, "blocked").await.task().unwrap().id;
    let blocker = create_simple(&repo, "blocker").await.task().unwrap().id;
    repo.add_relation(operation(), generated, blocked, RelationKind::Blocks, now())
        .await
        .unwrap();
    repo.add_relation(operation(), blocker, generated, RelationKind::Blocks, now())
        .await
        .unwrap();

    assert_uncomplete_conflicts_without_writes(&repo, source, generated).await;
    let relations = repo.list_relations(generated).await.unwrap();
    assert!(
        relations.iter().any(|relation| {
            relation.from_task_id == generated && relation.to_task_id == blocked
        })
    );
    assert!(
        relations.iter().any(|relation| {
            relation.from_task_id == blocker && relation.to_task_id == generated
        })
    );
}

#[tokio::test]
async fn p3_final_013_undo_rejects_generated_timeblock_reference_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (completion, source, generated) = completed_recurrence(&repo, "block-reference").await;
    let block_id = junban_domain::TimeBlockId::new();
    let mut draft = block_draft("Generated task block", "2026-07-29");
    draft.task_id = Some(generated);
    repo.create_time_block(operation(), block_id, draft, now())
        .await
        .unwrap();

    assert_completion_undo_conflicts_without_writes(&repo, completion, source, generated).await;
    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-07-29".parse().unwrap(),
            to: "2026-07-29".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.blocks[0].task_id, Some(generated));
}

#[tokio::test]
async fn p3_final_013_uncomplete_rejects_generated_slot_membership_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, source, generated) = completed_recurrence(&repo, "slot-reference").await;
    let slot_id = junban_domain::TimeSlotId::new();
    repo.create_time_slot(
        operation(),
        slot_id,
        slot_draft("Generated task slot", "2026-07-29"),
        now(),
    )
    .await
    .unwrap();
    repo.append_slot_task(operation(), slot_id, generated, now())
        .await
        .unwrap();

    assert_uncomplete_conflicts_without_writes(&repo, source, generated).await;
    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-07-29".parse().unwrap(),
            to: "2026-07-29".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.slots[0].task_ids.as_slice(), &[generated]);
}

#[tokio::test]
async fn bulk_uncomplete_bounds_the_expanded_groups_before_changing_any_task() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let mut group = Vec::new();
    for index in 0..MAX_BULK_IDS {
        group.push(
            create_simple(&repo, &format!("member {index}"))
                .await
                .task()
                .unwrap()
                .id,
        );
    }
    let other = create_simple(&repo, "separate").await.task().unwrap().id;
    repo.bulk_tasks(
        operation(),
        group.clone(),
        BulkAction::Complete,
        now(),
        temporal(),
    )
    .await
    .unwrap();
    repo.complete_task(operation(), other, now(), temporal())
        .await
        .unwrap();

    let before = repo.diagnostics().await.unwrap().revision;
    let result = repo
        .bulk_tasks(
            operation(),
            vec![other, group[0]],
            BulkAction::Uncomplete,
            now(),
            temporal(),
        )
        .await;
    assert!(matches!(result, Err(RepositoryError::OperationTooLarge)));
    assert_eq!(repo.diagnostics().await.unwrap().revision, before);
    for id in [other, group[0]] {
        assert_eq!(
            repo.get_task(id).await.unwrap().status,
            TaskStatus::Completed
        );
    }

    // Two selected members still reverse their group only once, exactly at the cap.
    let reopened = repo
        .bulk_tasks(
            operation(),
            vec![group[0], group[1]],
            BulkAction::Uncomplete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
    assert_eq!(reopened.event.affected.task_ids.len(), MAX_BULK_IDS);
    assert_eq!(
        repo.get_task(other).await.unwrap().status,
        TaskStatus::Completed
    );
}

#[tokio::test]
async fn bulk_uncomplete_undo_protects_edits_and_deletions_across_the_completion_group() {
    let directory = TestDir::new();
    let uncomplete = operation();
    let (selected, other) = {
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repo = owner.repository();
        let selected = create_draft(&repo, draft("Selected")).await;
        let other = create_draft(&repo, draft("Also completed")).await;
        repo.bulk_tasks(
            operation(),
            vec![selected, other],
            BulkAction::Complete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
        // Selecting one member reverses the entire original completion.
        repo.bulk_tasks(
            uncomplete,
            vec![selected],
            BulkAction::Uncomplete,
            now(),
            temporal(),
        )
        .await
        .unwrap();
        (selected, other)
    };

    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let writer = owner.repository();
    let pending = repo.get_task(selected).await.unwrap();
    assert_eq!(pending.status, TaskStatus::Pending);
    assert_eq!(
        repo.get_task(other).await.unwrap().status,
        TaskStatus::Pending
    );
    writer
        .patch_task(
            operation(),
            other,
            TaskPatch {
                title: Some(TaskTitle::new("Newer edit").unwrap()),
                ..TaskPatch::default()
            },
            now(),
        )
        .await
        .unwrap();
    let edited = repo.get_task(other).await.unwrap();
    assert_eq!(
        repo.undo(uncomplete, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.get_task(other).await.unwrap(), edited);
    assert_eq!(repo.get_task(selected).await.unwrap(), pending);

    writer.delete_task(operation(), other, now()).await.unwrap();
    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.undo(uncomplete, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(repo.get_task(other).await, Err(RepositoryError::NotFound));
    assert_eq!(repo.get_task(selected).await.unwrap(), pending);
}

#[tokio::test]
async fn bulk_uncomplete_undo_fails_closed_on_legacy_missing_source_images() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_draft(&repo, draft("Older receipt")).await;
    repo.complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    let uncomplete = operation();
    repo.bulk_tasks(
        uncomplete,
        vec![id],
        BulkAction::Uncomplete,
        now(),
        temporal(),
    )
    .await
    .unwrap();
    let pending = repo.get_task(id).await.unwrap();
    // Older bulk receipts omitted all exact sources from both maps.
    repo.execute_batch(format!(
        "UPDATE operation_undo SET post_image_json = json_remove(post_image_json, '$.tasks', '$.orders')
         WHERE source_operation_id = '{uncomplete}'"
    ))
    .await
    .unwrap();
    assert_eq!(
        repo.undo(uncomplete, operation(), now()).await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.get_task(id).await.unwrap(), pending);
}

#[tokio::test]
async fn bulk_uncomplete_undo_redo_restores_sources_and_removes_the_same_successor() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, source, generated) = completed_recurrence(&repo, "Daily").await;
    let uncomplete = operation();
    repo.bulk_tasks(
        uncomplete,
        vec![source],
        BulkAction::Uncomplete,
        now(),
        temporal(),
    )
    .await
    .unwrap();
    assert_eq!(
        repo.get_task(generated).await,
        Err(RepositoryError::NotFound)
    );
    let undo = operation();
    repo.undo(uncomplete, undo, now()).await.unwrap();
    assert_eq!(
        repo.get_task(source).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(find_generated(&repo, source).await.unwrap().id, generated);

    repo.undo(undo, operation(), now()).await.unwrap();
    assert_eq!(
        repo.get_task(source).await.unwrap().status,
        TaskStatus::Pending
    );
    assert_eq!(
        repo.get_task(generated).await,
        Err(RepositoryError::NotFound)
    );
}

#[tokio::test]
async fn bulk_uncomplete_redo_rejects_legacy_partial_inverses() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, source, generated) = completed_recurrence(&repo, "Daily").await;
    let uncomplete = operation();
    repo.bulk_tasks(
        uncomplete,
        vec![source],
        BulkAction::Uncomplete,
        now(),
        temporal(),
    )
    .await
    .unwrap();
    let pending = repo.get_task(source).await.unwrap();
    let undo = operation();
    repo.undo(uncomplete, undo, now()).await.unwrap();
    let completed = repo.get_task(source).await.unwrap();
    let successor = repo.get_task(generated).await.unwrap();

    // An old redo could delete just the successor, or reopen just the source.
    for partial in [
        serde_json::json!({"kind":"delete_tasks","task_ids":[generated]}),
        serde_json::json!({"kind":"restore_tasks","tasks":[pending]}),
    ] {
        repo.execute_batch(format!(
            "UPDATE operation_undo SET inverse_json = '{partial}' WHERE source_operation_id = '{undo}'"
        ))
        .await
        .unwrap();
        assert_eq!(
            repo.undo(undo, operation(), now()).await,
            Err(RepositoryError::Conflict)
        );
        assert_eq!(repo.get_task(source).await.unwrap(), completed);
        assert_eq!(repo.get_task(generated).await.unwrap(), successor);
    }
}

#[tokio::test]
async fn uncomplete_does_not_undo_an_unrelated_create_with_a_reused_id() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (expired, source, generated) = completed_recurrence(&repo, "Old").await;
    let later = now().checked_add((31 * 24).hours()).unwrap();
    let other = TaskId::new();
    repo.create_task(expired, other, draft("Unrelated"), later)
        .await
        .unwrap();
    let created = repo.get_task(other).await.unwrap();
    let result = repo
        .uncomplete_task(operation(), source, later, temporal())
        .await
        .unwrap();
    assert_eq!(
        result.uncomplete_outcome,
        Some(UncompleteOutcome::SourceOnly)
    );
    assert_eq!(
        repo.get_task(source).await.unwrap().status,
        TaskStatus::Pending
    );
    assert_eq!(repo.get_task(other).await.unwrap(), created);
    assert_eq!(find_generated(&repo, source).await.unwrap().id, generated);
}

#[tokio::test]
async fn bulk_uncomplete_distinguishes_expired_and_current_groups_sharing_an_id() {
    for old_first in [false, true] {
        let directory = TestDir::new();
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repo = owner.repository();
        let (shared, old, old_child) = completed_recurrence(&repo, "Old").await;
        let current = create_draft(
            &repo,
            recurring_draft("Current", "daily", Some("2026-08-28")),
        )
        .await;
        let later = now().checked_add((31 * 24).hours()).unwrap();
        let clock = || TemporalContext::new("2026-08-28".parse().unwrap(), TimeZone::UTC);
        repo.complete_task(shared, current, later, clock())
            .await
            .unwrap();
        let current_child = find_generated(&repo, current).await.unwrap().id;
        let selected = if old_first {
            vec![old, current]
        } else {
            vec![current, old]
        };
        repo.bulk_tasks(
            operation(),
            selected,
            BulkAction::Uncomplete,
            later,
            clock(),
        )
        .await
        .unwrap();
        for id in [old, current] {
            assert_eq!(repo.get_task(id).await.unwrap().status, TaskStatus::Pending);
        }
        assert_eq!(find_generated(&repo, old).await.unwrap().id, old_child);
        assert_eq!(
            repo.get_task(current_child).await,
            Err(RepositoryError::NotFound)
        );
    }
}

#[tokio::test]
async fn uncomplete_does_not_treat_a_reused_id_on_undo_as_a_completion() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (expired, old, _) = completed_recurrence(&repo, "Old").await;
    let current = create_draft(
        &repo,
        recurring_draft("Current", "daily", Some("2026-08-28")),
    )
    .await;
    let later = now().checked_add((31 * 24).hours()).unwrap();
    let clock = || TemporalContext::new("2026-08-28".parse().unwrap(), TimeZone::UTC);
    repo.complete_task(operation(), current, later, clock())
        .await
        .unwrap();
    let current_child = find_generated(&repo, current).await.unwrap().id;
    let uncomplete = operation();
    repo.bulk_tasks(
        uncomplete,
        vec![old, current],
        BulkAction::Uncomplete,
        later,
        clock(),
    )
    .await
    .unwrap();
    // Undo has a ReverseCompletion inverse too, but never owns the old completion.
    repo.undo(uncomplete, expired, later).await.unwrap();
    let before = repo.get_task(current).await.unwrap();
    let result = repo
        .uncomplete_task(operation(), old, later, clock())
        .await
        .unwrap();
    assert_eq!(
        result.uncomplete_outcome,
        Some(UncompleteOutcome::SourceOnly)
    );
    assert_eq!(
        repo.get_task(old).await.unwrap().status,
        TaskStatus::Pending
    );
    assert_eq!(repo.get_task(current).await.unwrap(), before);
    assert_eq!(
        find_generated(&repo, current).await.unwrap().id,
        current_child
    );
}

#[tokio::test]
async fn p3_final_013_bulk_uncomplete_conflict_leaves_all_recurrences_unchanged() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let (_, first_source, first_generated) = completed_recurrence(&repo, "bulk-safe").await;
    let (_, second_source, second_generated) = completed_recurrence(&repo, "bulk-divergent").await;
    repo.create_comment(
        operation(),
        CommentId::new(),
        second_generated,
        CommentBody::new("blocks the whole reversal").unwrap(),
        now(),
    )
    .await
    .unwrap();

    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.bulk_tasks(
            operation(),
            vec![first_source, second_source],
            BulkAction::Uncomplete,
            now(),
            temporal(),
        )
        .await,
        Err(RepositoryError::Conflict)
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(
        repo.get_task(first_source).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(
        repo.get_task(second_source).await.unwrap().status,
        TaskStatus::Completed
    );
    assert!(repo.get_task(first_generated).await.is_ok());
    assert!(repo.get_task(second_generated).await.is_ok());
    assert_eq!(repo.list_comments(second_generated).await.unwrap().len(), 1);
}

#[tokio::test]
async fn p3_rec_cancel_does_not_generate_occurrence() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_draft(
        &repo,
        recurring_draft("cancel", "daily", Some("2026-07-28")),
    )
    .await;
    repo.cancel_task(operation(), id, now()).await.unwrap();
    assert!(find_generated(&repo, id).await.is_none());
    assert_eq!(
        repo.get_task(id).await.unwrap().status,
        TaskStatus::Cancelled
    );
}

// ---------------------------------------------------------------------------
// Phase 3 reminder persistence, fencing, claim, and settlement
// ---------------------------------------------------------------------------

async fn create_with_remind_at(repo: &SqliteRepository, title: &str, remind_at: &str) -> TaskId {
    let mut draft = draft(title);
    draft.remind_at = Some(remind_at.parse().unwrap());
    create_draft(repo, draft).await
}

// Exercise the normal list-and-compact command at the fixture's logical time.
fn list_task_reminders_at(
    repo: &SqliteRepository,
    task_id: TaskId,
    at: Timestamp,
) -> RepositoryFuture<'_, Vec<ReminderOccurrence>> {
    repo.request(move |reply| Command::ListTaskReminders {
        task_id,
        now: at,
        reply,
    })
}

#[tokio::test]
async fn reminder_create_patch_clear_complete_delete_sync() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let id = create_with_remind_at(&repo, "remind me", "2026-07-28T15:00:00Z").await;
    let rows = list_task_reminders_at(&repo, id, now()).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].state, ReminderOccurrenceState::Pending);
    assert_eq!(rows[0].remind_at.to_string(), "2026-07-28T15:00:00Z");

    // Patch to a new instant cancels the old pending row and creates a new one.
    repo.patch_task(
        operation(),
        id,
        TaskPatch {
            remind_at: Some(Some("2026-07-28T16:00:00Z".parse().unwrap())),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    let rows = list_task_reminders_at(&repo, id, now()).await.unwrap();
    assert_eq!(rows.len(), 2);
    let pending: Vec<_> = rows
        .iter()
        .filter(|row| row.state == ReminderOccurrenceState::Pending)
        .collect();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].remind_at.to_string(), "2026-07-28T16:00:00Z");
    assert!(rows.iter().any(|row| {
        row.state == ReminderOccurrenceState::Cancelled
            && row.remind_at.to_string() == "2026-07-28T15:00:00Z"
    }));

    // Clear schedule cancels pending.
    repo.patch_task(
        operation(),
        id,
        TaskPatch {
            remind_at: Some(None),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    assert!(
        list_task_reminders_at(&repo, id, now())
            .await
            .unwrap()
            .iter()
            .all(|row| row.state != ReminderOccurrenceState::Pending)
    );

    // Restore schedule, then complete cancels pending.
    repo.patch_task(
        operation(),
        id,
        TaskPatch {
            remind_at: Some(Some("2026-07-28T17:00:00Z".parse().unwrap())),
            ..TaskPatch::default()
        },
        now(),
    )
    .await
    .unwrap();
    repo.complete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    assert!(
        list_task_reminders_at(&repo, id, now())
            .await
            .unwrap()
            .iter()
            .all(|row| row.state != ReminderOccurrenceState::Pending)
    );

    // Delete cascades occurrence rows.
    let id2 = create_with_remind_at(&repo, "gone", "2026-07-28T18:00:00Z").await;
    assert_eq!(
        list_task_reminders_at(&repo, id2, now())
            .await
            .unwrap()
            .len(),
        1
    );
    repo.delete_task(operation(), id2, now()).await.unwrap();
    assert_eq!(
        list_task_reminders_at(&repo, id2, now()).await,
        Err(RepositoryError::NotFound)
    );
}

#[tokio::test]
async fn reminder_recurring_complete_creates_child_occurrence_and_undo_restores() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let mut draft = recurring_draft("daily remind", "daily", Some("2026-07-28"));
    draft.remind_at = Some("2026-07-28T06:00:00Z".parse().unwrap());
    let id = create_draft(&repo, draft).await;
    let complete_op = operation();
    repo.complete_task(complete_op, id, now(), temporal())
        .await
        .unwrap();
    let child = find_generated(&repo, id).await.expect("child");
    assert_eq!(child.remind_at.unwrap().to_string(), "2026-07-29T06:00:00Z");

    let source_rows = repo.list_task_reminders(id).await.unwrap();
    assert!(
        source_rows
            .iter()
            .all(|row| row.state != ReminderOccurrenceState::Pending)
    );
    let child_rows = repo.list_task_reminders(child.id).await.unwrap();
    assert_eq!(child_rows.len(), 1);
    assert_eq!(child_rows[0].state, ReminderOccurrenceState::Pending);
    assert_eq!(child_rows[0].remind_at.to_string(), "2026-07-29T06:00:00Z");

    // Exact undo restores source pending and removes the child occurrence with the child.
    repo.undo(complete_op, operation(), now()).await.unwrap();
    assert!(repo.get_task(child.id).await.is_err());
    let restored = repo.list_task_reminders(id).await.unwrap();
    assert!(restored.iter().any(|row| {
        row.state == ReminderOccurrenceState::Pending
            && row.remind_at.to_string() == "2026-07-28T06:00:00Z"
    }));
}

#[tokio::test]
async fn reminder_uncomplete_source_only_does_not_resurrect_cancelled() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let id = create_with_remind_at(&repo, "once", "2026-07-28T12:00:00Z").await;
    let cop = operation();
    repo.complete_task(cop, id, now(), temporal())
        .await
        .unwrap();
    // Expire receipt so ordinary uncomplete is source-only.
    repo.execute_batch(
        "UPDATE operation_receipts SET expires_at = '2000-01-01T00:00:00Z';
         DELETE FROM operation_undo;"
            .into(),
    )
    .await
    .unwrap();
    let outcome = repo
        .uncomplete_task(operation(), id, now(), temporal())
        .await
        .unwrap();
    assert_eq!(
        outcome.uncomplete_outcome,
        Some(junban_domain::UncompleteOutcome::SourceOnly)
    );
    assert_eq!(repo.get_task(id).await.unwrap().status, TaskStatus::Pending);
    assert_eq!(
        repo.get_task(id)
            .await
            .unwrap()
            .remind_at
            .unwrap()
            .to_string(),
        "2026-07-28T12:00:00Z"
    );
    // Cancelled occurrence stays cancelled — no automatic resurrection.
    assert!(
        repo.list_task_reminders(id)
            .await
            .unwrap()
            .iter()
            .all(|row| row.state != ReminderOccurrenceState::Pending)
    );
}

#[tokio::test]
async fn reminder_lease_acquire_renew_release_and_fencing() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();

    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert!(lease.expires_at > t0);
    // Second acquire while held fails.
    assert_eq!(
        repo.acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
            .await,
        Err(RepositoryError::Conflict)
    );

    let renewed = repo
        .renew_reminder_lease(lease.fence_term.clone(), t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_eq!(renewed.fence_term, lease.fence_term);

    // Stale term cannot renew.
    let stale = junban_domain::ReminderFenceTerm::parse("not-the-owner").unwrap();
    assert_eq!(
        repo.renew_reminder_lease(stale.clone(), t0, DEFAULT_REMINDER_LEASE_SECS)
            .await,
        Err(RepositoryError::Conflict)
    );

    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    // After release/expiry, a new owner can acquire.
    let later: Timestamp = "2026-07-28T12:00:01Z".parse().unwrap();
    let next = repo
        .acquire_reminder_lease(later, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_ne!(next.fence_term, lease.fence_term);

    // Expired lease also allows reacquire with a fresh term.
    let expired_at: Timestamp = next.expires_at;
    let after_expiry = repo
        .acquire_reminder_lease(expired_at, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_ne!(after_expiry.fence_term, next.fence_term);
}

#[tokio::test]
async fn reminder_claim_is_deterministic_bounded_and_exclusive() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();

    // Three due rows with deterministic (remind_at, task_id) order.
    let a = create_with_remind_at(&repo, "a", "2026-07-28T11:00:00Z").await;
    let b = create_with_remind_at(&repo, "b", "2026-07-28T11:00:00Z").await;
    let c = create_with_remind_at(&repo, "c", "2026-07-28T11:30:00Z").await;
    // Future row must not be claimed.
    let _future = create_with_remind_at(&repo, "future", "2026-07-28T13:00:00Z").await;

    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 10, 90)
        .await
        .unwrap();
    assert_eq!(claimed.len(), 3);
    assert!(claimed.windows(2).all(|pair| {
        pair[0].remind_at < pair[1].remind_at
            || (pair[0].remind_at == pair[1].remind_at
                && pair[0].task_id.as_uuid() <= pair[1].task_id.as_uuid())
    }));
    let claimed_ids: Vec<_> = claimed.iter().map(|row| row.task_id).collect();
    assert!(claimed_ids.contains(&a));
    assert!(claimed_ids.contains(&b));
    assert!(claimed_ids.contains(&c));

    // Concurrent/second claim under same owner recovers unexpired claims, no duplicates of pending.
    let again = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 10, 90)
        .await
        .unwrap();
    assert_eq!(again.len(), 3);
    assert_eq!(
        again
            .iter()
            .map(|row| (row.task_id, row.remind_at))
            .collect::<Vec<_>>(),
        claimed
            .iter()
            .map(|row| (row.task_id, row.remind_at))
            .collect::<Vec<_>>()
    );

    // Bound rejection.
    assert!(matches!(
        repo.claim_due_reminders(
            lease.fence_term.clone(),
            t0,
            MAX_REMINDER_CLAIM_LIMIT + 1,
            90
        )
        .await,
        Err(RepositoryError::Validation(_))
    ));

    // Stale owner cannot claim after term changes.
    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    let later: Timestamp = "2026-07-28T12:00:01Z".parse().unwrap();
    let new_lease = repo
        .acquire_reminder_lease(later, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_eq!(
        repo.claim_due_reminders(lease.fence_term.clone(), later, 10, 90)
            .await,
        Err(RepositoryError::Conflict)
    );
    // New owner does not auto-take still-unexpired claims from the previous term.
    let fresh = repo
        .claim_due_reminders(new_lease.fence_term.clone(), later, 10, 90)
        .await
        .unwrap();
    assert!(fresh.is_empty());
}

#[tokio::test]
async fn reminder_settle_delivered_failed_and_stale_rejection() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let id = create_with_remind_at(&repo, "deliver", "2026-07-28T11:00:00Z").await;
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    assert_eq!(claimed.len(), 1);
    let remind_at = claimed[0].remind_at;
    let attempt = claimed[0].claim_attempt;

    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        id,
        remind_at,
        attempt,
        ReminderChannel::InApp,
        t0,
    )
    .await
    .unwrap();
    // Idempotent ack for same task+instant+attempt+channel.
    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        id,
        remind_at,
        attempt,
        ReminderChannel::InApp,
        t0,
    )
    .await
    .unwrap();
    let row = &repo.list_task_reminders(id).await.unwrap()[0];
    assert_eq!(row.state, ReminderOccurrenceState::Delivered);
    assert_eq!(row.terminal_channel, Some(ReminderChannel::InApp));

    // Failed path on a second task.
    let id2 = create_with_remind_at(&repo, "fail", "2026-07-28T11:05:00Z").await;
    let claimed2 = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    assert_eq!(claimed2[0].task_id, id2);
    repo.settle_reminder_failed(
        lease.fence_term.clone(),
        id2,
        claimed2[0].remind_at,
        claimed2[0].claim_attempt,
        ReminderFailureCode::ChannelFailed,
        t0,
    )
    .await
    .unwrap();
    assert_eq!(
        repo.list_task_reminders(id2).await.unwrap()[0].state,
        ReminderOccurrenceState::Failed
    );

    // Stale owner cannot settle after fence changes.
    let id3 = create_with_remind_at(&repo, "stale", "2026-07-28T11:10:00Z").await;
    let claimed3 = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    let later: Timestamp = "2026-07-28T12:00:01Z".parse().unwrap();
    let _new = repo
        .acquire_reminder_lease(later, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_eq!(
        repo.settle_reminder_delivered(
            lease.fence_term.clone(),
            id3,
            claimed3[0].remind_at,
            claimed3[0].claim_attempt,
            ReminderChannel::Sound,
            later,
        )
        .await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn reminder_owner_lost_returns_pending_with_backoff_then_reclaimable() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let id = create_with_remind_at(&repo, "lost", "2026-07-28T11:00:00Z").await;

    let lease = repo.acquire_reminder_lease(t0, 1).await.unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 1)
        .await
        .unwrap();
    assert_eq!(claimed.len(), 1);

    // Advance past claim+lease expiry and acquire as a new owner.
    let later: Timestamp = "2026-07-28T12:00:05Z".parse().unwrap();
    let new_lease = repo
        .acquire_reminder_lease(later, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    // The explicit recovery endpoint remains independent of claiming.
    let marked = repo
        .mark_owner_lost_reminders(new_lease.fence_term.clone(), later, 10)
        .await
        .unwrap();
    assert_eq!(marked, 1);
    let row = &repo.list_task_reminders(id).await.unwrap()[0];
    assert_eq!(row.state, ReminderOccurrenceState::Pending);
    assert_eq!(
        row.terminal_error_code,
        Some(ReminderFailureCode::OwnerLost)
    );
    assert!(row.next_attempt_at.unwrap() > later);

    // Still not claimable before backoff elapses.
    assert!(
        repo.claim_due_reminders(new_lease.fence_term.clone(), later, 10, 90)
            .await
            .unwrap()
            .is_empty()
    );
    // After backoff, reclaim is allowed (at-least-once external presentation window).
    let after_backoff = row.next_attempt_at.unwrap();
    let reclaimed = repo
        .claim_due_reminders(new_lease.fence_term.clone(), after_backoff, 10, 90)
        .await
        .unwrap();
    assert_eq!(reclaimed.len(), 1);
    assert_eq!(reclaimed[0].task_id, id);
}

#[tokio::test]
async fn reminder_snooze_dismiss_idempotent_restart_and_undo() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_with_remind_at(&repo, "snooze", "2026-07-28T15:00:00Z").await;

    let snooze_op = operation();
    let first = repo
        .reschedule_reminder(
            snooze_op,
            id,
            "2026-07-28T16:00:00Z".parse().unwrap(),
            now(),
        )
        .await
        .unwrap();
    // Restart before retrying so this verifies persisted receipt replay.
    drop(repo);
    drop(owner);
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let replay = repo
        .reschedule_reminder(
            snooze_op,
            id,
            "2026-07-28T16:00:00Z".parse().unwrap(),
            now(),
        )
        .await
        .unwrap();
    assert_eq!(first, replay);
    assert!(!replay.newly_committed);
    assert_eq!(
        repo.get_task(id)
            .await
            .unwrap()
            .remind_at
            .unwrap()
            .to_string(),
        "2026-07-28T16:00:00Z"
    );
    let pending = list_task_reminders_at(&repo, id, now())
        .await
        .unwrap()
        .into_iter()
        .filter(|row| row.state == ReminderOccurrenceState::Pending)
        .collect::<Vec<_>>();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].remind_at.to_string(), "2026-07-28T16:00:00Z");

    // Undo restores prior schedule + occurrence snapshot.
    repo.undo(snooze_op, operation(), now()).await.unwrap();
    assert_eq!(
        repo.get_task(id)
            .await
            .unwrap()
            .remind_at
            .unwrap()
            .to_string(),
        "2026-07-28T15:00:00Z"
    );
    assert!(
        list_task_reminders_at(&repo, id, now())
            .await
            .unwrap()
            .iter()
            .any(|row| {
                row.state == ReminderOccurrenceState::Pending
                    && row.remind_at.to_string() == "2026-07-28T15:00:00Z"
            })
    );

    let dismiss_op = operation();
    repo.dismiss_reminder(dismiss_op, id, now()).await.unwrap();
    assert_eq!(repo.get_task(id).await.unwrap().remind_at, None);
    assert!(
        list_task_reminders_at(&repo, id, now())
            .await
            .unwrap()
            .iter()
            .all(|row| row.state != ReminderOccurrenceState::Pending)
    );
    // Exact dismiss retry.
    let dismiss_replay = repo.dismiss_reminder(dismiss_op, id, now()).await.unwrap();
    assert!(!dismiss_replay.newly_committed);

    // Claimed ownership is not overwritten by an ordinary reschedule of the same instant.
    let id2 = create_with_remind_at(&repo, "claimed", "2026-07-28T11:00:00Z").await;
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    repo.claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    repo.reschedule_reminder(
        operation(),
        id2,
        "2026-07-28T11:00:00Z".parse().unwrap(),
        now(),
    )
    .await
    .unwrap();
    let rows = list_task_reminders_at(&repo, id2, now()).await.unwrap();
    assert!(rows.iter().any(|row| {
        row.remind_at.to_string() == "2026-07-28T11:00:00Z"
            && row.state == ReminderOccurrenceState::Claimed
    }));
}

#[tokio::test]
async fn undo_dismissal_restores_reminder_intent_but_not_the_revoked_claim() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_with_remind_at(&repo, "due", "2026-07-28T11:00:00Z").await;
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claim = || repo.claim_due_reminders(lease.fence_term.clone(), t0, 1, 90);
    let first = claim().await.unwrap().pop().unwrap();
    let settle = |attempt| {
        repo.settle_reminder_delivered(
            lease.fence_term.clone(),
            id,
            first.remind_at,
            attempt,
            ReminderChannel::InApp,
            t0,
        )
    };

    let dismissal = operation();
    repo.dismiss_reminder(dismissal, id, t0).await.unwrap();
    assert_eq!(
        settle(first.claim_attempt).await,
        Err(RepositoryError::Conflict)
    );
    repo.undo(dismissal, operation(), t0).await.unwrap();

    assert_eq!(
        repo.get_task(id).await.unwrap().remind_at,
        Some(first.remind_at)
    );
    let rows = repo.list_task_reminders(id).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].state, ReminderOccurrenceState::Pending);
    assert_eq!(rows[0].claim_term, None);
    assert_eq!(rows[0].claim_expires_at, None);
    assert_eq!(rows[0].attempts, first.claim_attempt);
    assert_eq!(
        settle(first.claim_attempt).await,
        Err(RepositoryError::Conflict)
    );

    let fresh = claim().await.unwrap().pop().unwrap();
    assert_eq!(fresh.task_id, id);
    assert_eq!(fresh.claim_attempt, first.claim_attempt + 1);
    assert_eq!(
        settle(first.claim_attempt).await,
        Err(RepositoryError::Conflict)
    );
    settle(fresh.claim_attempt).await.unwrap();
}

#[tokio::test]
async fn reminder_control_plane_does_not_bump_task_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id = create_with_remind_at(&repo, "rev", "2026-07-28T11:00:00Z").await;
    let before_task = repo.get_task(id).await.unwrap();
    let before_rev = repo.diagnostics().await.unwrap().revision;
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        id,
        claimed[0].remind_at,
        claimed[0].claim_attempt,
        ReminderChannel::WebNotification,
        t0,
    )
    .await
    .unwrap();
    let after_task = repo.get_task(id).await.unwrap();
    assert_eq!(after_task.revision, before_task.revision);
    assert_eq!(repo.diagnostics().await.unwrap().revision, before_rev);
}

#[tokio::test]
async fn reminder_settle_binds_claim_attempt_and_unexpired_lease() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();

    // Release fails closed for still-claimed settlement.
    let id_release = create_with_remind_at(&repo, "release", "2026-07-28T11:00:00Z").await;
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    assert_eq!(claimed[0].task_id, id_release);
    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    assert_eq!(
        repo.settle_reminder_delivered(
            lease.fence_term.clone(),
            id_release,
            claimed[0].remind_at,
            claimed[0].claim_attempt,
            ReminderChannel::InApp,
            t0,
        )
        .await,
        Err(RepositoryError::Conflict)
    );

    // Claim expiry fails closed while the lease remains live.
    let id_exp = create_with_remind_at(&repo, "expiry", "2026-07-28T11:01:00Z").await;
    let t_exp: Timestamp = "2026-07-28T12:05:00Z".parse().unwrap();
    let lease2 = repo
        .acquire_reminder_lease(t_exp, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed_exp = repo
        .claim_due_reminders(lease2.fence_term.clone(), t_exp, 1, 1)
        .await
        .unwrap();
    assert_eq!(claimed_exp[0].task_id, id_exp);
    let after_claim_expiry: Timestamp = "2026-07-28T12:05:02Z".parse().unwrap();
    assert_eq!(
        repo.settle_reminder_delivered(
            lease2.fence_term.clone(),
            id_exp,
            claimed_exp[0].remind_at,
            claimed_exp[0].claim_attempt,
            ReminderChannel::InApp,
            after_claim_expiry,
        )
        .await,
        Err(RepositoryError::Conflict)
    );

    // Same-term reclaim: a delayed prior attempt must not settle the new claim.
    // Use a fresh profile so leftover claimed rows cannot occupy the batch.
    drop(repo);
    drop(owner);
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id_reclaim = create_with_remind_at(&repo, "reclaim", "2026-07-28T11:02:00Z").await;
    let t_claim: Timestamp = "2026-07-28T12:10:00Z".parse().unwrap();
    let lease3 = repo
        .acquire_reminder_lease(t_claim, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let first = repo
        .claim_due_reminders(lease3.fence_term.clone(), t_claim, 1, 1)
        .await
        .unwrap();
    assert_eq!(first[0].task_id, id_reclaim);
    assert_eq!(first[0].claim_attempt, 1);
    let t_lost = first[0].claim_expires_at.checked_add(1.seconds()).unwrap();
    let _ = repo
        .renew_reminder_lease(lease3.fence_term.clone(), t_lost, 90)
        .await
        .unwrap();
    assert_eq!(
        repo.mark_owner_lost_reminders(lease3.fence_term.clone(), t_lost, 10)
            .await
            .unwrap(),
        1
    );
    let row = &repo.list_task_reminders(id_reclaim).await.unwrap()[0];
    let after_backoff = row.next_attempt_at.unwrap();
    let second = repo
        .claim_due_reminders(lease3.fence_term.clone(), after_backoff, 1, 90)
        .await
        .unwrap();
    assert_eq!(second[0].claim_attempt, 2);
    assert_eq!(
        repo.settle_reminder_delivered(
            lease3.fence_term.clone(),
            id_reclaim,
            first[0].remind_at,
            first[0].claim_attempt,
            ReminderChannel::InApp,
            after_backoff,
        )
        .await,
        Err(RepositoryError::Conflict)
    );
    repo.settle_reminder_delivered(
        lease3.fence_term.clone(),
        id_reclaim,
        second[0].remind_at,
        second[0].claim_attempt,
        ReminderChannel::InApp,
        after_backoff,
    )
    .await
    .unwrap();
    // Exact duplicate remains idempotent after lease release.
    repo.release_reminder_lease(lease3.fence_term.clone(), after_backoff)
        .await
        .unwrap();
    repo.settle_reminder_delivered(
        lease3.fence_term.clone(),
        id_reclaim,
        second[0].remind_at,
        second[0].claim_attempt,
        ReminderChannel::InApp,
        after_backoff,
    )
    .await
    .unwrap();
    assert_eq!(
        repo.settle_reminder_delivered(
            lease3.fence_term.clone(),
            id_reclaim,
            second[0].remind_at,
            second[0].claim_attempt,
            ReminderChannel::Sound,
            after_backoff,
        )
        .await,
        Err(RepositoryError::Conflict)
    );

    // Fence replacement fails closed.
    drop(repo);
    drop(owner);
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let id_fence = create_with_remind_at(&repo, "fence", "2026-07-28T11:03:00Z").await;
    let t_fence: Timestamp = "2026-07-28T12:20:00Z".parse().unwrap();
    let lease_a = repo
        .acquire_reminder_lease(t_fence, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed_a = repo
        .claim_due_reminders(lease_a.fence_term.clone(), t_fence, 1, 90)
        .await
        .unwrap();
    assert_eq!(claimed_a[0].task_id, id_fence);
    repo.release_reminder_lease(lease_a.fence_term.clone(), t_fence)
        .await
        .unwrap();
    let t_b = t_fence.checked_add(1.seconds()).unwrap();
    let _lease_b = repo
        .acquire_reminder_lease(t_b, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    assert_eq!(
        repo.settle_reminder_delivered(
            lease_a.fence_term.clone(),
            id_fence,
            claimed_a[0].remind_at,
            claimed_a[0].claim_attempt,
            ReminderChannel::InApp,
            t_b,
        )
        .await,
        Err(RepositoryError::Conflict)
    );
}

#[tokio::test]
async fn reminder_terminal_compaction_bounds_and_preserves_live_intent() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0 = now();

    let live = create_with_remind_at(&repo, "live", "2026-07-28T11:00:00Z").await;
    let claimed_id = create_with_remind_at(&repo, "claimed", "2026-07-28T10:00:00Z").await;
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 1, 90)
        .await
        .unwrap();
    assert_eq!(claimed[0].task_id, claimed_id);

    // 50 age-expired terminal rows + 2050 recent terminal rows over the count ceiling.
    let mut seed = String::new();
    for i in 0..2100 {
        let task = format!("00000000-0000-4000-8000-{i:012x}");
        let remind = format!(
            "2025-06-01T00:{:02}:{:02}.000000000Z",
            (i / 60) % 60,
            i % 60
        );
        let updated = if i < 50 {
            "2025-01-01T00:00:00.000000000Z".to_owned()
        } else {
            format!("2026-07-01T00:00:00.{i:09}Z")
        };
        seed.push_str(&format!(
            "INSERT INTO tasks(id, title, status, created_at, updated_at, revision)
             VALUES ('{task}', 't{i}', 'pending',
                    '2026-07-28T12:00:00.000000000Z',
                    '2026-07-28T12:00:00.000000000Z', 1);
             INSERT INTO reminder_occurrences(
                task_id, remind_at, state, attempts, created_at, updated_at
             ) VALUES (
                '{task}', '{remind}', 'delivered', 1,
                '{updated}', '{updated}'
             );"
        ));
    }
    repo.execute_batch(seed).await.unwrap();

    let before_rev = repo.diagnostics().await.unwrap().revision;
    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        claimed_id,
        claimed[0].remind_at,
        claimed[0].claim_attempt,
        ReminderChannel::InApp,
        t0,
    )
    .await
    .unwrap();
    // Control-plane compaction must not churn the user revision.
    assert_eq!(repo.diagnostics().await.unwrap().revision, before_rev);

    let live_rows = list_task_reminders_at(&repo, live, t0).await.unwrap();
    assert!(live_rows.iter().any(|row| {
        row.state == ReminderOccurrenceState::Pending
            && row.remind_at.to_string() == "2026-07-28T11:00:00Z"
    }));
    assert_eq!(
        list_task_reminders_at(&repo, claimed_id, t0).await.unwrap()[0].state,
        ReminderOccurrenceState::Delivered
    );

    // User mutation snapshot path also compacts and stays bounded.
    repo.reschedule_reminder(
        operation(),
        live,
        "2026-07-28T11:00:00Z".parse().unwrap(),
        t0,
    )
    .await
    .unwrap();

    // Age prune removes the 50 oldest-updated seeds; count prune then drops the
    // next-oldest recent seeds so at most 2000 unprotected terminals remain.
    let aged_id = TaskId::parse("00000000-0000-4000-8000-000000000000").unwrap();
    let pruned_by_count = TaskId::parse("00000000-0000-4000-8000-000000000032").unwrap(); // i=50
    let kept_newest = TaskId::parse("00000000-0000-4000-8000-000000000833").unwrap(); // i=2099
    assert!(
        list_task_reminders_at(&repo, aged_id, t0)
            .await
            .unwrap()
            .is_empty(),
        "rows older than 90 days must be pruned"
    );
    assert!(
        list_task_reminders_at(&repo, pruned_by_count, t0)
            .await
            .unwrap()
            .is_empty(),
        "oldest terminal audit beyond the 2000-row ceiling must be pruned"
    );
    assert_eq!(
        list_task_reminders_at(&repo, kept_newest, t0)
            .await
            .unwrap()
            .len(),
        1,
        "newest terminal audit rows must be retained"
    );
    // Snapshot for the live task cannot retain unbounded historical terminals.
    assert!(list_task_reminders_at(&repo, live, t0).await.unwrap().len() <= 2);

    // Once under the count ceiling, only aging can evict the newest row.
    let after_retention = t0.checked_add((90 * 24).hours()).unwrap();
    assert!(
        list_task_reminders_at(&repo, kept_newest, after_retention)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn reminder_timestamps_use_canonical_sortable_text() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    // Fractional-second due ordering must follow instant order.
    let early = create_with_remind_at(&repo, "early", "2026-07-28T15:00:00.1Z").await;
    let whole = create_with_remind_at(&repo, "whole", "2026-07-28T15:00:00Z").await;
    let mid = create_with_remind_at(&repo, "mid", "2026-07-28T15:00:00.5Z").await;

    let t0: Timestamp = "2026-07-28T15:00:01Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(t0, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 10, 90)
        .await
        .unwrap();
    let order: Vec<_> = claimed.iter().map(|row| row.task_id).collect();
    assert_eq!(order, vec![whole, early, mid]);

    // Variable-width legacy text is normalized on open so comparisons stay correct.
    let legacy_id = TaskId::new();
    repo.execute_batch(format!(
        "INSERT INTO tasks(id, title, status, created_at, updated_at, revision, remind_at)
         VALUES ('{legacy_id}', 'legacy', 'pending',
                '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1,
                '2026-07-28T15:00:00.25Z');
         INSERT INTO reminder_occurrences(
            task_id, remind_at, state, attempts, created_at, updated_at
         ) VALUES (
            '{legacy_id}', '2026-07-28T15:00:00.25Z', 'pending', 0,
            '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z'
         );"
    ))
    .await
    .unwrap();
    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    drop(repo);
    drop(owner);

    // This variable-width representation is accepted only at the v6 migration
    // boundary. Reframe the fixture to exact schema v6 so the first v6→v7 open
    // performs normalization before its verified snapshot.
    let connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    connection
        .execute_batch(
            "DROP TABLE plugin_invocations;
             DROP TABLE plugin_dependency_locks;
             DROP TABLE plugin_event_cursors;
             DROP TABLE plugin_kv;
             DROP TABLE plugin_settings;
             DROP TABLE plugin_grants;
             DROP TABLE plugin_policy;
             DROP TABLE plugin_publisher_trust;
             DROP TABLE plugins;
             DROP TABLE plugin_profile_state;
             DELETE FROM schema_migrations WHERE version = 7;",
        )
        .unwrap();
    drop(connection);

    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    // Advance past any prior lease left released-at-t0 and any unexpired claims.
    let t_open: Timestamp = "2026-07-28T16:30:00Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(t_open, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let _ = repo
        .mark_owner_lost_reminders(lease.fence_term.clone(), t_open, 100)
        .await
        .unwrap();
    repo.release_reminder_lease(lease.fence_term.clone(), t_open)
        .await
        .unwrap();
    // Owner-lost applies backoff from attempts; wait out the window then reacquire.
    let after_backoff: Timestamp = "2026-07-28T17:30:00Z".parse().unwrap();
    let lease = repo
        .acquire_reminder_lease(after_backoff, DEFAULT_REMINDER_LEASE_SECS)
        .await
        .unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), after_backoff, 10, 90)
        .await
        .unwrap();
    assert!(
        claimed.iter().any(|row| row.task_id == legacy_id),
        "normalized legacy fractional remind_at should be claimable: {claimed:?}"
    );

    // Retry boundary uses canonical next_attempt_at comparison.
    let retry_id = create_with_remind_at(&repo, "retry", "2026-07-28T14:00:00.123456789Z").await;
    repo.execute_batch(format!(
        "UPDATE reminder_occurrences
         SET next_attempt_at = '2026-07-28T17:30:00.500000000Z'
         WHERE task_id = '{retry_id}';"
    ))
    .await
    .unwrap();
    let before_retry: Timestamp = "2026-07-28T17:30:00.499999999Z".parse().unwrap();
    let claimed_before = repo
        .claim_due_reminders(lease.fence_term.clone(), before_retry, 100, 90)
        .await
        .unwrap();
    assert!(claimed_before.iter().all(|row| row.task_id != retry_id));
    let at_retry: Timestamp = "2026-07-28T17:30:00.500000000Z".parse().unwrap();
    let claimed_retry = repo
        .claim_due_reminders(lease.fence_term.clone(), at_retry, 100, 90)
        .await
        .unwrap();
    assert!(claimed_retry.iter().any(|row| row.task_id == retry_id));
}

#[tokio::test]
async fn next_reminder_wake_at_empty_pending_lease_claimed_backoff_and_fractional() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    // Empty profile: no pending, claimed, or lease.
    assert_eq!(repo.next_reminder_wake_at().await.unwrap(), None);

    // Future pending eligibility is remind_at.
    let far_id = create_with_remind_at(&repo, "far", "2026-07-28T18:00:00.500000000Z").await;
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake.to_string(), "2026-07-28T18:00:00.5Z");

    // Earlier pending wins (fractional boundary below whole second).
    let near_id = create_with_remind_at(&repo, "near", "2026-07-28T17:00:00.100000000Z").await;
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake.to_string(), "2026-07-28T17:00:00.1Z");

    // Backoff pushes pending eligibility past remind_at.
    repo.execute_batch(format!(
        "UPDATE reminder_occurrences
         SET next_attempt_at = '2026-07-28T17:30:00.250000000Z'
         WHERE task_id = '{near_id}';"
    ))
    .await
    .unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(
        wake.to_string(),
        "2026-07-28T17:30:00.25Z",
        "eligibility is max(remind_at, next_attempt_at)"
    );

    // Idle lease without claims must not participate (avoids forever-due wake).
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
    let lease = repo.acquire_reminder_lease(t0, 90).await.unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(
        wake.to_string(),
        "2026-07-28T17:30:00.25Z",
        "lease without claims is ignored; pending eligibility remains"
    );

    // Claimed claim_expires_at participates once work is claimed.
    // Make a due pending row and claim it under the lease.
    let due_id = create_with_remind_at(&repo, "due", "2026-07-28T11:00:00.000000001Z").await;
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 10, 30)
        .await
        .unwrap();
    assert!(claimed.iter().any(|row| row.task_id == due_id));
    let claim_exp = claimed
        .iter()
        .find(|row| row.task_id == due_id)
        .unwrap()
        .claim_expires_at;
    // With lease at t0+90s and claim at t0+30s, claim expiry is the earliest wake.
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake, claim_exp);
    assert!(wake < lease.expires_at);

    // While claims exist, lease expiry is also a candidate (claim is still earlier).
    assert!(claim_exp < lease.expires_at);

    // Settling removes the claim; lease without remaining claims is ignored again.
    let due_claim = claimed.iter().find(|row| row.task_id == due_id).unwrap();
    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        due_id,
        due_claim.remind_at,
        due_claim.claim_attempt,
        ReminderChannel::InApp,
        t0,
    )
    .await
    .unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(
        wake.to_string(),
        "2026-07-28T17:30:00.25Z",
        "after settle, idle lease is ignored"
    );

    // Release expires lease immediately; still ignored without claims.
    repo.release_reminder_lease(lease.fence_term.clone(), t0)
        .await
        .unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake.to_string(), "2026-07-28T17:30:00.25Z");

    // Drop the lease row so only pending remains (simulate no owner).
    repo.execute_batch("DELETE FROM reminder_delivery_lease;".into())
        .await
        .unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake.to_string(), "2026-07-28T17:30:00.25Z");

    // Cancel/dismiss remaining pending → empty again once far is also cleared.
    repo.dismiss_reminder(operation(), near_id, t0)
        .await
        .unwrap();
    repo.dismiss_reminder(operation(), far_id, t0)
        .await
        .unwrap();
    assert_eq!(repo.next_reminder_wake_at().await.unwrap(), None);
}

#[tokio::test]
async fn next_reminder_wake_at_ignores_idle_and_expired_lease_without_claims() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let t0: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();

    // Lease alone never supplies a wake.
    let _lease = repo.acquire_reminder_lease(t0, 90).await.unwrap();
    assert_eq!(repo.next_reminder_wake_at().await.unwrap(), None);

    // Expired lease row still ignored without claims.
    repo.execute_batch(
        "UPDATE reminder_delivery_lease
         SET expires_at = '2026-07-28T11:00:00Z'
         WHERE singleton = 1;"
            .to_string(),
    )
    .await
    .unwrap();
    assert_eq!(repo.next_reminder_wake_at().await.unwrap(), None);

    // Lease becomes meaningful only while a claim exists.
    let due_id = create_with_remind_at(&repo, "claimed-only", "2026-07-28T11:00:00Z").await;
    // Refresh to a live lease so claim can succeed.
    let lease = repo.acquire_reminder_lease(t0, 90).await.unwrap();
    let claimed = repo
        .claim_due_reminders(lease.fence_term.clone(), t0, 10, 45)
        .await
        .unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].task_id, due_id);
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake, claimed[0].claim_expires_at);

    // Force lease expiry earlier than claim expiry; lease participates with claims.
    repo.execute_batch(
        "UPDATE reminder_delivery_lease
         SET expires_at = '2026-07-28T12:00:10Z'
         WHERE singleton = 1;"
            .to_string(),
    )
    .await
    .unwrap();
    let wake = repo.next_reminder_wake_at().await.unwrap().unwrap();
    assert_eq!(wake.to_string(), "2026-07-28T12:00:10Z");

    // Settle claim → lease ignored again even if still present/expired.
    repo.settle_reminder_delivered(
        lease.fence_term.clone(),
        due_id,
        claimed[0].remind_at,
        claimed[0].claim_attempt,
        ReminderChannel::InApp,
        t0,
    )
    .await
    .unwrap();
    assert_eq!(repo.next_reminder_wake_at().await.unwrap(), None);
}

#[tokio::test]
async fn next_reminder_wake_at_is_control_plane_without_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let _id = create_with_remind_at(&repo, "wake-rev", "2026-07-28T20:00:00Z").await;
    let before = repo.diagnostics().await.unwrap().revision;
    let wake = repo.next_reminder_wake_at().await.unwrap();
    assert!(wake.is_some());
    assert_eq!(repo.diagnostics().await.unwrap().revision, before);
}

// ── Phase 3 timeblocking core ──────────────────────────────────────────────

fn civil_range(date: &str, start_h: i8, end_h: i8) -> junban_domain::CivilTimeRange {
    use jiff::civil::Time;
    junban_domain::CivilTimeRange::new(
        date.parse().unwrap(),
        Time::constant(start_h, 0, 0, 0),
        Time::constant(end_h, 0, 0, 0),
        junban_domain::TimeZoneName::new("UTC").unwrap(),
    )
    .unwrap()
}

fn block_draft(title: &str, date: &str) -> junban_domain::TimeBlockDraft {
    junban_domain::TimeBlockDraft::new(EntityName::new(title).unwrap(), civil_range(date, 9, 10))
}

fn slot_draft(title: &str, date: &str) -> junban_domain::TimeSlotDraft {
    junban_domain::TimeSlotDraft::new(EntityName::new(title).unwrap(), civil_range(date, 9, 12))
}

#[tokio::test]
async fn timeblock_crud_event_receipt_and_exact_retry() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let before = repo.diagnostics().await.unwrap().revision;

    let op = operation();
    let block_id = junban_domain::TimeBlockId::new();
    let first = repo
        .create_time_block(op, block_id, block_draft("Focus", "2026-03-08"), now())
        .await
        .unwrap();
    assert!(first.newly_committed);
    assert_eq!(first.event.revision, (before + 1) as u64);
    assert_eq!(first.event.event_type.as_str(), "time_block.created");
    assert_eq!(first.time_block().unwrap().title.as_str(), "Focus");
    assert_eq!(repo.diagnostics().await.unwrap().revision, before + 1);

    let replay = repo
        .create_time_block(
            op,
            junban_domain::TimeBlockId::new(),
            block_draft("Focus", "2026-03-08"),
            now(),
        )
        .await
        .unwrap();
    assert_eq!(replay, first);
    assert!(!replay.newly_committed);
    assert_eq!(repo.diagnostics().await.unwrap().revision, before + 1);
    assert_eq!(
        serde_json::to_string(&replay).unwrap(),
        serde_json::to_string(&first).unwrap()
    );

    let patched = repo
        .patch_time_block(
            operation(),
            block_id,
            junban_app::TimeBlockPatch {
                title: Some(EntityName::new("Deep focus").unwrap()),
                locked: Some(true),
                ..Default::default()
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(patched.event.event_type.as_str(), "time_block.updated");
    assert_eq!(patched.time_block().unwrap().title.as_str(), "Deep focus");
    assert!(patched.time_block().unwrap().locked);

    let moved = repo
        .set_time_block_range(
            operation(),
            block_id,
            junban_app::TimeBlockRangePatch {
                date: Some("2026-03-09".parse().unwrap()),
                start: Some(Time::constant(10, 0, 0, 0)),
                end: Some(Time::constant(11, 0, 0, 0)),
                ..Default::default()
            },
            now(),
        )
        .await
        .unwrap();
    assert_eq!(
        moved.time_block().unwrap().range.date.to_string(),
        "2026-03-09"
    );

    let deleted = repo
        .delete_time_block(operation(), block_id, now())
        .await
        .unwrap();
    assert_eq!(deleted.event.event_type.as_str(), "time_block.deleted");
    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-09".parse().unwrap(),
        })
        .await
        .unwrap();
    assert!(page.blocks.is_empty());

    let mut reviewed = block_draft("Reviewed focus", "2026-03-08");
    reviewed.expected_schedule_revision = Some(page.revision);
    let reviewed_op = operation();
    let created = repo
        .create_time_block(
            reviewed_op,
            junban_domain::TimeBlockId::new(),
            reviewed.clone(),
            now(),
        )
        .await
        .unwrap();
    let stale = repo
        .create_time_block(
            operation(),
            junban_domain::TimeBlockId::new(),
            reviewed.clone(),
            now(),
        )
        .await;
    assert!(matches!(stale, Err(RepositoryError::Conflict)));
    let replay = repo
        .create_time_block(
            reviewed_op,
            junban_domain::TimeBlockId::new(),
            reviewed,
            now(),
        )
        .await
        .unwrap();
    assert_eq!(replay, created);
    assert!(!replay.newly_committed);
    assert_eq!(
        repo.get_sync_state().await.unwrap().revision,
        page.revision + 1
    );
}

#[tokio::test]
async fn timeslot_membership_order_cap_and_slot_delete_nulls_blocks() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let slot_id = junban_domain::TimeSlotId::new();
    let created = repo
        .create_time_slot(
            operation(),
            slot_id,
            slot_draft("Deep work", "2026-03-08"),
            now(),
        )
        .await
        .unwrap();
    assert_eq!(created.event.event_type.as_str(), "time_slot.created");

    let t1 = create_simple(&repo, "A").await.task().unwrap().id;
    let t2 = create_simple(&repo, "B").await.task().unwrap().id;
    let t3 = create_simple(&repo, "C").await.task().unwrap().id;

    let a1 = repo
        .append_slot_task(operation(), slot_id, t1, now())
        .await
        .unwrap();
    assert_eq!(a1.time_slot().unwrap().task_ids.as_slice(), &[t1]);
    // Duplicate append is a deterministic no-op membership response.
    let a1_dup = repo
        .append_slot_task(operation(), slot_id, t1, now())
        .await
        .unwrap();
    assert_eq!(a1_dup.time_slot().unwrap().task_ids.as_slice(), &[t1]);
    assert!(a1_dup.newly_committed);

    repo.append_slot_task(operation(), slot_id, t2, now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_id, t3, now())
        .await
        .unwrap();
    let reordered = repo
        .reorder_slot_tasks(operation(), slot_id, vec![t3, t1, t2], now())
        .await
        .unwrap();
    assert_eq!(
        reordered.time_slot().unwrap().task_ids.as_slice(),
        &[t3, t1, t2]
    );
    assert!(
        repo.reorder_slot_tasks(operation(), slot_id, vec![t1, t2], now())
            .await
            .is_err()
    );

    let removed = repo
        .remove_slot_task(operation(), slot_id, t1, now())
        .await
        .unwrap();
    assert_eq!(removed.time_slot().unwrap().task_ids.as_slice(), &[t3, t2]);

    // Cap at 100.
    let mut ids = vec![t2, t3];
    for index in 0..98 {
        let id = create_simple(&repo, &format!("cap-{index}"))
            .await
            .task()
            .unwrap()
            .id;
        ids.push(id);
        repo.append_slot_task(operation(), slot_id, id, now())
            .await
            .unwrap();
    }
    assert_eq!(ids.len(), 100);
    let overflow = create_simple(&repo, "overflow").await.task().unwrap().id;
    let err = repo
        .append_slot_task(operation(), slot_id, overflow, now())
        .await
        .unwrap_err();
    assert!(matches!(err, RepositoryError::Validation(_)));

    // Missing task reference is not found.
    assert_eq!(
        repo.append_slot_task(operation(), slot_id, TaskId::new(), now())
            .await
            .unwrap_err(),
        RepositoryError::NotFound
    );

    // Block linked to slot; deleting slot nulls slot_id.
    let block_id = junban_domain::TimeBlockId::new();
    let mut draft = block_draft("Linked", "2026-03-08");
    draft.slot_id = Some(slot_id);
    repo.create_time_block(operation(), block_id, draft, now())
        .await
        .unwrap();
    repo.delete_time_slot(operation(), slot_id, now())
        .await
        .unwrap();
    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-08".parse().unwrap(),
        })
        .await
        .unwrap();
    assert!(page.slots.is_empty());
    assert_eq!(page.blocks.len(), 1);
    assert!(page.blocks[0].slot_id.is_none());
}

#[tokio::test]
async fn timeblocking_range_bounds_and_item_ceiling() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    assert!(matches!(
        repo.list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-10".parse().unwrap(),
            to: "2026-03-01".parse().unwrap(),
        })
        .await
        .unwrap_err(),
        RepositoryError::Validation(_)
    ));
    assert!(matches!(
        repo.list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-01".parse().unwrap(),
            to: "2026-04-12".parse().unwrap(), // 43 inclusive days
        })
        .await
        .unwrap_err(),
        RepositoryError::Validation(_)
    ));

    // Create one block and one slot inside a valid window.
    repo.create_time_block(
        operation(),
        junban_domain::TimeBlockId::new(),
        block_draft("B", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();
    repo.create_time_slot(
        operation(),
        junban_domain::TimeSlotId::new(),
        slot_draft("S", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();
    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-01".parse().unwrap(),
            to: "2026-03-08".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.blocks.len(), 1);
    assert_eq!(page.slots.len(), 1);

    // Force an over-limit count path without inserting 2001 rows.
    // Inject enough synthetic rows via SQL to trip the combined ceiling.
    let mut sql = String::new();
    for index in 0..2000 {
        sql.push_str(&format!(
            "INSERT INTO time_blocks(
                id, title, civil_date, start_time, end_time, timezone, locked,
                created_at, updated_at, revision
             ) VALUES (
                '{id}', 'bulk', '2026-03-08', '09:00:00', '10:00:00', 'UTC', 0,
                '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1
             );\n",
            id = uuid::Uuid::from_u128(10_000 + index as u128)
        ));
    }
    repo.execute_batch(sql).await.unwrap();
    assert_eq!(
        repo.list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-08".parse().unwrap(),
        })
        .await
        .unwrap_err(),
        RepositoryError::OperationTooLarge
    );
}

#[tokio::test]
async fn timeblocking_range_includes_earlier_recurring_owners_in_deterministic_order() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let old_recurring_id = junban_domain::TimeBlockId::new();
    let mut old_recurring = block_draft("Old daily", "2026-01-01");
    old_recurring.recurrence_rule = Some(junban_domain::RecurrenceRule::new("daily").unwrap());
    repo.create_time_block(operation(), old_recurring_id, old_recurring, now())
        .await
        .unwrap();

    let old_plain_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        old_plain_id,
        block_draft("Old plain", "2026-01-02"),
        now(),
    )
    .await
    .unwrap();

    let in_range_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        in_range_id,
        block_draft("In range", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();

    let future_recurring_id = junban_domain::TimeBlockId::new();
    let mut future = block_draft("Future daily", "2026-04-01");
    future.recurrence_rule = Some(junban_domain::RecurrenceRule::new("daily").unwrap());
    repo.create_time_block(operation(), future_recurring_id, future, now())
        .await
        .unwrap();

    let old_slot_id = junban_domain::TimeSlotId::new();
    let mut old_slot = slot_draft("Old slot series", "2026-02-01");
    old_slot.recurrence_rule = Some(junban_domain::RecurrenceRule::new("weekly").unwrap());
    repo.create_time_slot(operation(), old_slot_id, old_slot, now())
        .await
        .unwrap();

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-10".parse().unwrap(),
        })
        .await
        .unwrap();

    let block_ids: Vec<_> = page.blocks.iter().map(|block| block.id).collect();
    assert_eq!(block_ids, vec![old_recurring_id, in_range_id]);
    assert!(!block_ids.contains(&old_plain_id));
    assert!(!block_ids.contains(&future_recurring_id));
    assert_eq!(
        page.slots.iter().map(|slot| slot.id).collect::<Vec<_>>(),
        vec![old_slot_id]
    );

    // Deterministic owner order by civil_date, start_time, id.
    let keys: Vec<_> = page
        .blocks
        .iter()
        .map(|block| (block.range.date, block.range.start, block.id.as_uuid()))
        .collect();
    let mut sorted = keys.clone();
    sorted.sort();
    assert_eq!(keys, sorted);
}

#[tokio::test]
async fn replan_skips_locked_blocks_and_is_atomic() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let today: jiff::civil::Date = "2026-03-15".parse().unwrap();
    let temporal = TemporalContext::new(today, TimeZone::UTC);

    let unlocked_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        unlocked_id,
        block_draft("Past open", "2026-03-10"),
        now(),
    )
    .await
    .unwrap();

    let locked_id = junban_domain::TimeBlockId::new();
    let mut locked = block_draft("Past locked", "2026-03-11");
    locked.locked = true;
    repo.create_time_block(operation(), locked_id, locked, now())
        .await
        .unwrap();

    // Outside lookback window.
    repo.create_time_block(
        operation(),
        junban_domain::TimeBlockId::new(),
        block_draft("Too old", "2026-03-01"),
        now(),
    )
    .await
    .unwrap();

    let preview = repo
        .preview_replan_past_blocks(temporal.clone())
        .await
        .unwrap();
    assert_eq!(preview.as_of_date, today);
    assert_eq!(preview.candidate_ids, vec![unlocked_id]);
    assert_eq!(
        preview
            .blocks
            .iter()
            .map(|block| block.id)
            .collect::<Vec<_>>(),
        vec![unlocked_id]
    );

    let before = repo.diagnostics().await.unwrap().revision;
    let replan = repo
        .replan_past_blocks(
            operation(),
            junban_app::ReplanPastBlocksAction::MoveToToday,
            preview.as_of_date,
            preview.candidate_ids,
            now(),
            temporal.clone(),
        )
        .await
        .unwrap();
    assert_eq!(replan.event.event_type.as_str(), "time_block.replanned");
    assert_eq!(replan.event.affected.time_block_ids, vec![unlocked_id]);
    assert_eq!(repo.diagnostics().await.unwrap().revision, before + 1);

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-01".parse().unwrap(),
            to: "2026-03-15".parse().unwrap(),
        })
        .await
        .unwrap();
    let unlocked = page
        .blocks
        .iter()
        .find(|block| block.id == unlocked_id)
        .unwrap();
    let locked = page
        .blocks
        .iter()
        .find(|block| block.id == locked_id)
        .unwrap();
    assert_eq!(unlocked.range.date, today);
    assert_eq!(locked.range.date.to_string(), "2026-03-11");

    // Missing slot on create rolls back without advancing revision.
    let before = repo.diagnostics().await.unwrap().revision;
    let mut bad = block_draft("Missing slot", "2026-03-15");
    bad.slot_id = Some(junban_domain::TimeSlotId::new());
    assert_eq!(
        repo.create_time_block(operation(), junban_domain::TimeBlockId::new(), bad, now())
            .await
            .unwrap_err(),
        RepositoryError::NotFound
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, before);

    // Delete replan removes unlocked past blocks only.
    let delete_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        delete_id,
        block_draft("Delete me", "2026-03-12"),
        now(),
    )
    .await
    .unwrap();
    let delete_preview = repo
        .preview_replan_past_blocks(temporal.clone())
        .await
        .unwrap();
    let deleted = repo
        .replan_past_blocks(
            operation(),
            junban_app::ReplanPastBlocksAction::Delete,
            delete_preview.as_of_date,
            delete_preview.candidate_ids,
            now(),
            temporal,
        )
        .await
        .unwrap();
    assert!(deleted.event.affected.time_block_ids.contains(&delete_id));
    assert!(!deleted.event.affected.time_block_ids.contains(&locked_id));
}

#[tokio::test]
async fn replan_rejects_stale_date_and_candidate_expectations_atomically() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let preview_date: jiff::civil::Date = "2026-03-15".parse().unwrap();
    let preview_temporal = TemporalContext::new(preview_date, TimeZone::UTC);

    let first_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        first_id,
        block_draft("First", "2026-03-14"),
        now(),
    )
    .await
    .unwrap();
    let preview = repo
        .preview_replan_past_blocks(preview_temporal.clone())
        .await
        .unwrap();

    let second_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        second_id,
        block_draft("Arrived later", "2026-03-13"),
        now(),
    )
    .await
    .unwrap();
    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.replan_past_blocks(
            operation(),
            junban_app::ReplanPastBlocksAction::Delete,
            preview.as_of_date,
            preview.candidate_ids.clone(),
            now(),
            preview_temporal.clone(),
        )
        .await
        .unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);

    let current = repo
        .preview_replan_past_blocks(preview_temporal)
        .await
        .unwrap();
    let next_day: jiff::civil::Date = "2026-03-16".parse().unwrap();
    assert_eq!(
        repo.replan_past_blocks(
            operation(),
            junban_app::ReplanPastBlocksAction::Delete,
            current.as_of_date,
            current.candidate_ids,
            now(),
            TemporalContext::new(next_day, TimeZone::UTC),
        )
        .await
        .unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-13".parse().unwrap(),
            to: "2026-03-14".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.blocks.len(), 2);
}

#[tokio::test]
async fn reviewed_replan_conflicts_if_growth_exceeds_preview_limit() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let temporal = TemporalContext::new("2026-03-15".parse().unwrap(), TimeZone::UTC);
    let original = repo
        .preview_replan_past_blocks(temporal.clone())
        .await
        .unwrap();
    assert!(original.candidate_ids.is_empty());
    repo.execute_batch(format!(
        "WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i <= {MAX_BULK_IDS})
         INSERT INTO time_blocks(id, title, civil_date, start_time, end_time, timezone,
                                 created_at, updated_at, revision)
         SELECT printf('00000000-0000-4000-8000-%012x',i), 'block', '2026-03-14',
                '08:00:00','09:00:00','UTC','2026-03-13T00:00:00Z','2026-03-13T00:00:00Z',1
         FROM n"
    ))
    .await
    .unwrap();
    let revision = repo.diagnostics().await.unwrap().revision;
    assert_eq!(
        repo.replan_past_blocks(
            operation(),
            junban_app::ReplanPastBlocksAction::Delete,
            original.as_of_date,
            original.candidate_ids,
            now(),
            temporal.clone(),
        )
        .await
        .unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
    assert_eq!(
        repo.preview_replan_past_blocks(temporal).await.unwrap_err(),
        RepositoryError::OperationTooLarge
    );
}

#[tokio::test]
async fn timeblock_missing_task_and_project_refs_are_not_found() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let mut draft = block_draft("No task", "2026-03-08");
    draft.task_id = Some(TaskId::new());
    assert_eq!(
        repo.create_time_block(operation(), junban_domain::TimeBlockId::new(), draft, now())
            .await
            .unwrap_err(),
        RepositoryError::NotFound
    );

    let mut slot = slot_draft("No project", "2026-03-08");
    slot.project_id = Some(ProjectId::new());
    assert_eq!(
        repo.create_time_slot(operation(), junban_domain::TimeSlotId::new(), slot, now())
            .await
            .unwrap_err(),
        RepositoryError::NotFound
    );
}

fn inverted_civil_range(date: &str) -> junban_domain::CivilTimeRange {
    use jiff::civil::Time;
    // Public field construction bypasses CivilTimeRange::new.
    junban_domain::CivilTimeRange {
        date: date.parse().unwrap(),
        start: Time::constant(11, 0, 0, 0),
        end: Time::constant(10, 0, 0, 0),
        time_zone: junban_domain::TimeZoneName::new("UTC").unwrap(),
    }
}

async fn planning_page(repo: &SqliteRepository, date: &str) -> junban_app::TimeblockingRangePage {
    repo.list_timeblocking_range(junban_app::TimeblockingRangeQuery {
        from: date.parse().unwrap(),
        to: date.parse().unwrap(),
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn p3_tb_001_delete_task_preserves_and_restores_planning_links() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let slot_id = junban_domain::TimeSlotId::new();
    repo.create_time_slot(
        operation(),
        slot_id,
        slot_draft("Focus", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();

    let keep = create_simple(&repo, "Keep").await.task().unwrap().id;
    let doomed = create_simple(&repo, "Doomed").await.task().unwrap().id;
    let tail = create_simple(&repo, "Tail").await.task().unwrap().id;
    repo.append_slot_task(operation(), slot_id, keep, now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_id, doomed, now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_id, tail, now())
        .await
        .unwrap();
    // Exact middle position before delete: [keep, doomed, tail].
    assert_eq!(
        planning_page(&repo, "2026-03-08").await.slots[0]
            .task_ids
            .as_slice(),
        &[keep, doomed, tail]
    );

    let block_id = junban_domain::TimeBlockId::new();
    let mut draft = block_draft("Linked", "2026-03-08");
    draft.task_id = Some(doomed);
    let block_before = repo
        .create_time_block(operation(), block_id, draft, now())
        .await
        .unwrap()
        .time_block()
        .unwrap()
        .clone();
    assert_eq!(block_before.task_id, Some(doomed));

    let delete_op = operation();
    let deleted = repo.delete_task(delete_op, doomed, now()).await.unwrap();
    assert_eq!(deleted.event.event_type.as_str(), "task.deleted");
    assert_eq!(deleted.event.affected.task_ids, vec![doomed]);
    assert_eq!(deleted.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(deleted.event.affected.time_block_ids, vec![block_id]);
    assert!(deleted.newly_committed);

    // Exact retry is byte-identical and does not emit a second event.
    let replay = repo.delete_task(delete_op, doomed, now()).await.unwrap();
    assert_eq!(replay, deleted);
    assert!(!replay.newly_committed);
    assert_eq!(
        serde_json::to_string(&replay).unwrap(),
        serde_json::to_string(&deleted).unwrap()
    );

    let page = planning_page(&repo, "2026-03-08").await;
    assert_eq!(page.slots[0].task_ids.as_slice(), &[keep, tail]);
    assert_eq!(page.slots[0].revision, deleted.event.revision);
    assert_eq!(page.slots[0].updated_at, now());
    assert_eq!(page.blocks[0].task_id, None);
    assert_eq!(page.blocks[0].revision, deleted.event.revision);
    assert_eq!(page.blocks[0].updated_at, now());

    let undo_op = operation();
    let undone = repo.undo(delete_op, undo_op, now()).await.unwrap();
    assert_eq!(undone.event.affected.task_ids, vec![doomed]);
    assert_eq!(undone.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(undone.event.affected.time_block_ids, vec![block_id]);

    let restored = planning_page(&repo, "2026-03-08").await;
    assert_eq!(
        restored.slots[0].task_ids.as_slice(),
        &[keep, doomed, tail],
        "undo must restore exact membership position"
    );
    assert_eq!(restored.slots[0].revision, undone.event.revision);
    assert_eq!(restored.blocks[0].task_id, Some(doomed));
    assert_eq!(restored.blocks[0].revision, undone.event.revision);
    assert_eq!(
        repo.get_task(doomed).await.unwrap().title.as_str(),
        "Doomed"
    );

    // Redo deletes again, explicitly clears links, and reports affected planning IDs.
    let redo_op = operation();
    let redone = repo.undo(undo_op, redo_op, now()).await.unwrap();
    assert_eq!(redone.event.affected.task_ids, vec![doomed]);
    assert_eq!(redone.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(redone.event.affected.time_block_ids, vec![block_id]);
    let after_redo = planning_page(&repo, "2026-03-08").await;
    assert_eq!(after_redo.slots[0].task_ids.as_slice(), &[keep, tail]);
    assert_eq!(after_redo.slots[0].revision, redone.event.revision);
    assert_eq!(after_redo.blocks[0].task_id, None);
    assert_eq!(after_redo.blocks[0].revision, redone.event.revision);
    assert!(matches!(
        repo.get_task(doomed).await,
        Err(RepositoryError::NotFound)
    ));

    // Undoing the redo must restore exact middle membership and block link again.
    let undo_redo_op = operation();
    let undone_redo = repo.undo(redo_op, undo_redo_op, now()).await.unwrap();
    assert_eq!(undone_redo.event.affected.task_ids, vec![doomed]);
    assert_eq!(undone_redo.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(undone_redo.event.affected.time_block_ids, vec![block_id]);
    assert_eq!(undone_redo.event.revision, redone.event.revision + 1);

    let after_undo_redo = planning_page(&repo, "2026-03-08").await;
    assert_eq!(
        after_undo_redo.slots[0].task_ids.as_slice(),
        &[keep, doomed, tail],
        "undo of redo must restore exact middle membership position"
    );
    assert_eq!(
        after_undo_redo.slots[0].revision,
        undone_redo.event.revision
    );
    assert_eq!(after_undo_redo.blocks[0].task_id, Some(doomed));
    assert_eq!(
        after_undo_redo.blocks[0].revision,
        undone_redo.event.revision
    );
    assert_eq!(
        repo.get_task(doomed).await.unwrap().title.as_str(),
        "Doomed"
    );

    // Exact retry of the undo-of-redo is byte-identical.
    let replay_undo_redo = repo.undo(redo_op, undo_redo_op, now()).await.unwrap();
    assert_eq!(replay_undo_redo, undone_redo);
    assert!(!replay_undo_redo.newly_committed);
    assert_eq!(
        serde_json::to_string(&replay_undo_redo).unwrap(),
        serde_json::to_string(&undone_redo).unwrap()
    );

    // Further toggle (re-delete via undo of undo-redo) still detaches planning links.
    let re_redo = repo.undo(undo_redo_op, operation(), now()).await.unwrap();
    assert_eq!(re_redo.event.affected.task_ids, vec![doomed]);
    assert_eq!(re_redo.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(re_redo.event.affected.time_block_ids, vec![block_id]);
    let after_re_redo = planning_page(&repo, "2026-03-08").await;
    assert_eq!(after_re_redo.slots[0].task_ids.as_slice(), &[keep, tail]);
    assert_eq!(after_re_redo.blocks[0].task_id, None);
}

#[tokio::test]
async fn p3_tb_001_undo_of_redo_conflicts_when_slot_changes() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let slot_id = junban_domain::TimeSlotId::new();
    repo.create_time_slot(
        operation(),
        slot_id,
        slot_draft("Focus", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();

    let keep = create_simple(&repo, "Keep").await.task().unwrap().id;
    let doomed = create_simple(&repo, "Doomed").await.task().unwrap().id;
    repo.append_slot_task(operation(), slot_id, keep, now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_id, doomed, now())
        .await
        .unwrap();

    let delete_op = operation();
    repo.delete_task(delete_op, doomed, now()).await.unwrap();
    let undo_op = operation();
    repo.undo(delete_op, undo_op, now()).await.unwrap();
    let redo_op = operation();
    repo.undo(undo_op, redo_op, now()).await.unwrap();
    let revision_after_redo = repo.diagnostics().await.unwrap().revision;

    // Mutate the post-delete slot before undoing the redo.
    repo.append_slot_task(
        operation(),
        slot_id,
        create_simple(&repo, "Intruder").await.task().unwrap().id,
        now(),
    )
    .await
    .unwrap();
    let revision_after_mutate = repo.diagnostics().await.unwrap().revision;
    assert!(revision_after_mutate > revision_after_redo);

    let before = planning_page(&repo, "2026-03-08").await;
    assert_eq!(
        repo.undo(redo_op, operation(), now()).await.unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(
        repo.diagnostics().await.unwrap().revision,
        revision_after_mutate
    );
    let after = planning_page(&repo, "2026-03-08").await;
    assert_eq!(
        before, after,
        "conflict must leave planning state unchanged"
    );
    assert!(matches!(
        repo.get_task(doomed).await,
        Err(RepositoryError::NotFound)
    ));
}

#[tokio::test]
async fn p3_tb_001_delete_closure_restores_descendant_planning_links() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let parent = create_simple(&repo, "Parent").await.task().unwrap().id;
    let mut child_draft = draft("Child");
    child_draft.parent_id = Some(parent);
    let child = repo
        .create_task(operation(), TaskId::new(), child_draft, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;

    let slot_a = junban_domain::TimeSlotId::new();
    let slot_b = junban_domain::TimeSlotId::new();
    repo.create_time_slot(operation(), slot_a, slot_draft("A", "2026-03-08"), now())
        .await
        .unwrap();
    repo.create_time_slot(operation(), slot_b, slot_draft("B", "2026-03-08"), now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_a, parent, now())
        .await
        .unwrap();
    repo.append_slot_task(operation(), slot_b, child, now())
        .await
        .unwrap();

    let parent_block = junban_domain::TimeBlockId::new();
    let child_block = junban_domain::TimeBlockId::new();
    let mut parent_draft = block_draft("Parent block", "2026-03-08");
    parent_draft.task_id = Some(parent);
    let mut child_draft_block = block_draft("Child block", "2026-03-08");
    child_draft_block.task_id = Some(child);
    repo.create_time_block(operation(), parent_block, parent_draft, now())
        .await
        .unwrap();
    repo.create_time_block(operation(), child_block, child_draft_block, now())
        .await
        .unwrap();

    let delete_op = operation();
    let deleted = repo.delete_task(delete_op, parent, now()).await.unwrap();
    assert_eq!(deleted.event.affected.task_ids.len(), 2);
    assert!(deleted.event.affected.task_ids.contains(&parent));
    assert!(deleted.event.affected.task_ids.contains(&child));
    assert_eq!(deleted.event.affected.time_slot_ids.len(), 2);
    assert!(deleted.event.affected.time_slot_ids.contains(&slot_a));
    assert!(deleted.event.affected.time_slot_ids.contains(&slot_b));
    assert_eq!(deleted.event.affected.time_block_ids.len(), 2);
    assert!(
        deleted
            .event
            .affected
            .time_block_ids
            .contains(&parent_block)
    );
    assert!(deleted.event.affected.time_block_ids.contains(&child_block));

    let after_delete = planning_page(&repo, "2026-03-08").await;
    assert!(
        after_delete
            .slots
            .iter()
            .all(|slot| slot.task_ids.is_empty())
    );
    assert!(
        after_delete
            .blocks
            .iter()
            .all(|block| block.task_id.is_none())
    );

    let undone = repo.undo(delete_op, operation(), now()).await.unwrap();
    assert_eq!(undone.event.affected.time_slot_ids.len(), 2);
    assert_eq!(undone.event.affected.time_block_ids.len(), 2);

    let restored = planning_page(&repo, "2026-03-08").await;
    let slot_a_restored = restored
        .slots
        .iter()
        .find(|slot| slot.id == slot_a)
        .unwrap();
    let slot_b_restored = restored
        .slots
        .iter()
        .find(|slot| slot.id == slot_b)
        .unwrap();
    assert_eq!(slot_a_restored.task_ids.as_slice(), &[parent]);
    assert_eq!(slot_b_restored.task_ids.as_slice(), &[child]);
    let parent_block_restored = restored
        .blocks
        .iter()
        .find(|block| block.id == parent_block)
        .unwrap();
    let child_block_restored = restored
        .blocks
        .iter()
        .find(|block| block.id == child_block)
        .unwrap();
    assert_eq!(parent_block_restored.task_id, Some(parent));
    assert_eq!(child_block_restored.task_id, Some(child));
}

#[tokio::test]
async fn p3_tb_001_undo_conflicts_when_affected_slot_or_block_changes() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    // Slot-change path.
    {
        let slot_id = junban_domain::TimeSlotId::new();
        repo.create_time_slot(
            operation(),
            slot_id,
            slot_draft("Slot", "2026-03-08"),
            now(),
        )
        .await
        .unwrap();
        let doomed = create_simple(&repo, "Slot-doomed").await.task().unwrap().id;
        let other = create_simple(&repo, "Other").await.task().unwrap().id;
        repo.append_slot_task(operation(), slot_id, doomed, now())
            .await
            .unwrap();
        repo.append_slot_task(operation(), slot_id, other, now())
            .await
            .unwrap();

        let delete_op = operation();
        let deleted = repo.delete_task(delete_op, doomed, now()).await.unwrap();
        let revision_after_delete = repo.diagnostics().await.unwrap().revision;

        // Mutate the affected slot after delete.
        repo.append_slot_task(
            operation(),
            slot_id,
            create_simple(&repo, "Intruder").await.task().unwrap().id,
            now(),
        )
        .await
        .unwrap();
        let revision_after_mutate = repo.diagnostics().await.unwrap().revision;
        assert!(revision_after_mutate > revision_after_delete);

        let before = planning_page(&repo, "2026-03-08").await;
        assert_eq!(
            repo.undo(delete_op, operation(), now()).await.unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            repo.diagnostics().await.unwrap().revision,
            revision_after_mutate
        );
        let after = planning_page(&repo, "2026-03-08").await;
        assert_eq!(
            before, after,
            "conflict must leave planning state unchanged"
        );
        assert!(matches!(
            repo.get_task(doomed).await,
            Err(RepositoryError::NotFound)
        ));
        assert_eq!(deleted.event.affected.time_slot_ids, vec![slot_id]);
    }

    // Block-change path.
    {
        let doomed = create_simple(&repo, "Block-doomed")
            .await
            .task()
            .unwrap()
            .id;
        let block_id = junban_domain::TimeBlockId::new();
        let mut draft = block_draft("Linked", "2026-03-09");
        draft.task_id = Some(doomed);
        repo.create_time_block(operation(), block_id, draft, now())
            .await
            .unwrap();

        let delete_op = operation();
        repo.delete_task(delete_op, doomed, now()).await.unwrap();
        let revision_after_delete = repo.diagnostics().await.unwrap().revision;

        // Mutate the affected block after delete (title bump).
        repo.patch_time_block(
            operation(),
            block_id,
            junban_app::TimeBlockPatch {
                title: Some(EntityName::new("Changed").unwrap()),
                ..Default::default()
            },
            now(),
        )
        .await
        .unwrap();
        let revision_after_mutate = repo.diagnostics().await.unwrap().revision;
        assert!(revision_after_mutate > revision_after_delete);

        let before = planning_page(&repo, "2026-03-09").await;
        assert_eq!(
            repo.undo(delete_op, operation(), now()).await.unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            repo.diagnostics().await.unwrap().revision,
            revision_after_mutate
        );
        let after = planning_page(&repo, "2026-03-09").await;
        assert_eq!(before, after, "conflict must leave block state unchanged");
        assert!(matches!(
            repo.get_task(doomed).await,
            Err(RepositoryError::NotFound)
        ));
        assert_eq!(before.blocks[0].title.as_str(), "Changed");
        assert!(before.blocks[0].task_id.is_none());
    }
}

#[tokio::test]
async fn p3_tb_002_delete_time_slot_bumps_linked_block_revision_and_affected_ids() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let slot_id = junban_domain::TimeSlotId::new();
    repo.create_time_slot(
        operation(),
        slot_id,
        slot_draft("Capacity", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();

    let block_id = junban_domain::TimeBlockId::new();
    let mut draft = block_draft("Linked", "2026-03-08");
    draft.slot_id = Some(slot_id);
    let created = repo
        .create_time_block(operation(), block_id, draft, now())
        .await
        .unwrap();
    let created_revision = created.time_block().unwrap().revision;

    let deleted = repo
        .delete_time_slot(operation(), slot_id, now())
        .await
        .unwrap();
    assert_eq!(deleted.event.event_type.as_str(), "time_slot.deleted");
    assert_eq!(deleted.event.affected.time_slot_ids, vec![slot_id]);
    assert_eq!(deleted.event.affected.time_block_ids, vec![block_id]);
    assert!(deleted.newly_committed);

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-08".parse().unwrap(),
        })
        .await
        .unwrap();
    assert!(page.slots.is_empty());
    assert_eq!(page.blocks.len(), 1);
    let block = &page.blocks[0];
    assert_eq!(block.id, block_id);
    assert!(block.slot_id.is_none());
    assert_eq!(block.revision, deleted.event.revision);
    assert_ne!(block.revision, created_revision);
    assert_eq!(block.updated_at, now());
}

#[tokio::test]
async fn p3_tb_003_delete_project_clears_time_slot_project_with_mutation_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let project_id = ProjectId::new();
    repo.create_project(operation(), project_id, project_draft("Planning"), now())
        .await
        .unwrap();

    let slot_id = junban_domain::TimeSlotId::new();
    let mut draft = slot_draft("Project slot", "2026-03-08");
    draft.project_id = Some(project_id);
    let created = repo
        .create_time_slot(operation(), slot_id, draft, now())
        .await
        .unwrap();
    let created_revision = created.time_slot().unwrap().revision;

    let deleted = repo
        .delete_project(operation(), project_id, now())
        .await
        .unwrap();
    assert_eq!(deleted.event.event_type.as_str(), "project.deleted");
    assert_eq!(deleted.event.affected.project_ids, vec![project_id]);
    assert_eq!(deleted.event.affected.time_slot_ids, vec![slot_id]);

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-08".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.slots.len(), 1);
    let slot = &page.slots[0];
    assert_eq!(slot.id, slot_id);
    assert!(slot.project_id.is_none());
    assert_eq!(slot.revision, deleted.event.revision);
    assert_ne!(slot.revision, created_revision);
    assert_eq!(slot.updated_at, now());
}

#[tokio::test]
async fn p3_tb_004_invalid_civil_ranges_are_rejected_without_durable_rows() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let before = repo.diagnostics().await.unwrap().revision;

    let mut bad_block = block_draft("Bad block", "2026-03-08");
    bad_block.range = inverted_civil_range("2026-03-08");
    assert!(
        matches!(
            repo.create_time_block(
                operation(),
                junban_domain::TimeBlockId::new(),
                bad_block,
                now()
            )
            .await
            .unwrap_err(),
            RepositoryError::Validation(_)
        ),
        "create_time_block must reject inverted ranges"
    );

    let mut bad_slot = slot_draft("Bad slot", "2026-03-08");
    bad_slot.range = inverted_civil_range("2026-03-08");
    assert!(
        matches!(
            repo.create_time_slot(
                operation(),
                junban_domain::TimeSlotId::new(),
                bad_slot,
                now()
            )
            .await
            .unwrap_err(),
            RepositoryError::Validation(_)
        ),
        "create_time_slot must reject inverted ranges"
    );

    // Seed valid rows, then prove patch/set-range reject inverted ranges without writes.
    let block_id = junban_domain::TimeBlockId::new();
    repo.create_time_block(
        operation(),
        block_id,
        block_draft("Keep", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();
    let slot_id = junban_domain::TimeSlotId::new();
    repo.create_time_slot(
        operation(),
        slot_id,
        slot_draft("Keep slot", "2026-03-08"),
        now(),
    )
    .await
    .unwrap();
    let after_seed = repo.diagnostics().await.unwrap().revision;

    assert!(
        matches!(
            repo.patch_time_block(
                operation(),
                block_id,
                junban_app::TimeBlockPatch::range_only(inverted_civil_range("2026-03-08")),
                now(),
            )
            .await
            .unwrap_err(),
            RepositoryError::Validation(_)
        ),
        "patch_time_block must reject inverted ranges"
    );
    assert!(
        matches!(
            repo.set_time_block_range(
                operation(),
                block_id,
                junban_app::TimeBlockPatch::range_only(inverted_civil_range("2026-03-09"))
                    .range
                    .unwrap(),
                now(),
            )
            .await
            .unwrap_err(),
            RepositoryError::Validation(_)
        ),
        "set_time_block_range must reject inverted ranges"
    );
    assert!(
        matches!(
            repo.patch_time_slot(
                operation(),
                slot_id,
                junban_app::TimeSlotPatch {
                    range: Some(inverted_civil_range("2026-03-08")),
                    ..Default::default()
                },
                now(),
            )
            .await
            .unwrap_err(),
            RepositoryError::Validation(_)
        ),
        "patch_time_slot must reject inverted ranges"
    );

    assert_eq!(repo.diagnostics().await.unwrap().revision, after_seed);
    assert!(after_seed > before);

    let page = repo
        .list_timeblocking_range(junban_app::TimeblockingRangeQuery {
            from: "2026-03-08".parse().unwrap(),
            to: "2026-03-09".parse().unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(page.blocks.len(), 1);
    assert_eq!(page.slots.len(), 1);
    assert_eq!(page.blocks[0].range.date.to_string(), "2026-03-08");
    assert_eq!(page.blocks[0].range.start.to_string(), "09:00:00");
    assert_eq!(page.blocks[0].range.end.to_string(), "10:00:00");
    assert_eq!(page.slots[0].range.start.to_string(), "09:00:00");
    assert_eq!(page.slots[0].range.end.to_string(), "12:00:00");
}

#[tokio::test]
async fn settings_defaults_round_trip_and_patch_emits_settings_resync() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let initial = repo.get_settings().await.unwrap();
    assert_eq!(initial.date_time.week_start, WeekStart::Sunday);
    assert_eq!(initial.planning.capacity_minutes, 480);
    assert!(initial.features.nudges_enabled);
    assert!(!initial.features.eat_the_frog_enabled);

    let mut features = initial.features.clone();
    features.eat_the_frog_enabled = true;
    features.task_jar_enabled = true;
    let mut planning = initial.planning.clone();
    planning.capacity_minutes = 300;
    planning.work_hours = Some(junban_domain::WorkHours::new(9 * 60, 17 * 60).unwrap());
    let mut shortcuts = initial.keyboard_shortcuts.clone();
    shortcuts
        .iter_mut()
        .find(|shortcut| shortcut.action == "quick-add")
        .unwrap()
        .chord = "cmd+j".into();

    let mutation = repo
        .patch_settings(
            operation(),
            junban_app::SettingsPatch {
                features: Some(features),
                planning: Some(planning),
                keyboard_shortcuts: Some(shortcuts),
                ..Default::default()
            },
            now(),
        )
        .await
        .unwrap();

    assert_eq!(mutation.event.event_type.as_str(), "settings.updated");
    assert!(mutation.event.resync.settings);
    assert!(!mutation.event.resync.tasks);
    assert!(!mutation.event.resync.catalog);
    assert_eq!(
        mutation.event.primary.as_ref().map(|p| p.resource_type),
        Some(junban_app::ResourceType::Settings)
    );

    let updated = repo.get_settings().await.unwrap();
    assert!(updated.features.eat_the_frog_enabled);
    assert!(updated.features.task_jar_enabled);
    assert_eq!(updated.planning.capacity_minutes, 300);
    assert_eq!(
        updated
            .planning
            .work_hours
            .map(|h| (h.start_minute, h.end_minute)),
        Some((540, 1020))
    );
    assert_eq!(updated.appearance.theme, junban_domain::Theme::Light);
    assert_eq!(updated.date_time.week_start, WeekStart::Sunday);
    assert_eq!(
        updated
            .keyboard_shortcuts
            .iter()
            .find(|shortcut| shortcut.action == "quick-add")
            .unwrap()
            .chord,
        "cmd+j"
    );

    drop(updated);
    drop(repo);
    drop(owner);
    let reopened = ProfileOwner::open(&directory.0).unwrap();
    let persisted = reopened.repository().get_settings().await.unwrap();
    assert!(persisted.features.eat_the_frog_enabled);
    assert_eq!(
        persisted
            .keyboard_shortcuts
            .iter()
            .find(|shortcut| shortcut.action == "quick-add")
            .unwrap()
            .chord,
        "cmd+j"
    );
}

#[tokio::test]
async fn settings_patch_rejects_reserved_browser_chords() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let error = repo
        .patch_settings(
            operation(),
            junban_app::SettingsPatch {
                keyboard_shortcuts: Some(vec![junban_domain::KeyboardShortcut {
                    action: "new-project".into(),
                    chord: "cmd+shift+n".into(),
                }]),
                ..Default::default()
            },
            now(),
        )
        .await
        .unwrap_err();
    assert!(matches!(error, RepositoryError::Validation(_)));
}

#[tokio::test]
async fn create_task_applies_task_defaults_and_exact_retry_ignores_later_settings() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    let initial = repo.get_settings().await.unwrap();
    let mut task_defaults = initial.task_defaults.clone();
    task_defaults.default_priority = Some(Priority::new(2).unwrap());
    task_defaults.default_estimated_minutes = Some(EstimatedMinutes::new(25).unwrap());
    repo.patch_settings(
        operation(),
        junban_app::SettingsPatch {
            task_defaults: Some(task_defaults),
            ..Default::default()
        },
        now(),
    )
    .await
    .unwrap();

    let defaulted = repo
        .create_task(operation(), TaskId::new(), draft("Defaulted"), now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .clone();
    assert_eq!(defaulted.priority.map(|p| p.get()), Some(2));
    assert_eq!(defaulted.estimated_minutes.map(|m| m.get()), Some(25));

    let mut explicit = draft("Explicit");
    explicit.priority = Some(Priority::new(4).unwrap());
    explicit.estimated_minutes = Some(EstimatedMinutes::new(10).unwrap());
    let explicit_task = repo
        .create_task(operation(), TaskId::new(), explicit, now())
        .await
        .unwrap()
        .task()
        .unwrap()
        .clone();
    assert_eq!(explicit_task.priority.map(|p| p.get()), Some(4));
    assert_eq!(explicit_task.estimated_minutes.map(|m| m.get()), Some(10));

    let op = operation();
    let first = repo
        .create_task(op, TaskId::new(), draft("Replay me"), now())
        .await
        .unwrap();
    let first_task = first.task().unwrap().clone();
    assert_eq!(first_task.priority.map(|p| p.get()), Some(2));
    assert_eq!(first_task.estimated_minutes.map(|m| m.get()), Some(25));

    // Change settings after the original create so a buggy fill-before-receipt path would drift.
    let mut changed = repo.get_settings().await.unwrap().task_defaults.clone();
    changed.default_priority = Some(Priority::new(1).unwrap());
    changed.default_estimated_minutes = Some(EstimatedMinutes::new(99).unwrap());
    repo.patch_settings(
        operation(),
        junban_app::SettingsPatch {
            task_defaults: Some(changed),
            ..Default::default()
        },
        now(),
    )
    .await
    .unwrap();

    let replay = repo
        .create_task(op, TaskId::new(), draft("Replay me"), now())
        .await
        .unwrap();
    assert!(!replay.newly_committed);
    assert_eq!(replay.event.revision, first.event.revision);
    let replay_task = replay.task().unwrap().clone();
    assert_eq!(replay_task.id, first_task.id);
    assert_eq!(replay_task.priority.map(|p| p.get()), Some(2));
    assert_eq!(replay_task.estimated_minutes.map(|m| m.get()), Some(25));
}

#[test]
fn allowed_hosts_atomic_failure_before_rename_preserves_prior_policy() {
    let directory = TestDir::new();
    let profile = &directory.0;
    let old = crate::HostPolicy {
        enabled: true,
        custom_hosts: vec!["old.tailnet.ts.net".into()],
    };
    old.save(profile).unwrap();
    let new = crate::HostPolicy {
        enabled: false,
        custom_hosts: vec!["new.tailnet.ts.net".into()],
    };
    let error = new
        .save_with(profile, |_| {
            Err(std::io::Error::other("injected before rename"))
        })
        .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Other);
    let reloaded = crate::HostPolicy::load(profile).unwrap();
    assert!(reloaded.enabled);
    assert_eq!(reloaded.custom_hosts, old.custom_hosts);
    let sibling_temps = std::fs::read_dir(profile)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(sibling_temps, 0);
}

#[test]
fn legacy_hosts_stay_enabled_and_disabling_retains_the_names() {
    let directory = TestDir::new();
    let profile = &directory.0;
    assert!(!crate::HostPolicy::load(profile).unwrap().enabled);
    let path = profile.join(crate::ALLOWED_HOSTS_FILE);
    std::fs::write(&path, br#"["device.tailnet.ts.net"]"#).unwrap();
    let mut migrated = crate::HostPolicy::load(profile).unwrap();
    assert!(migrated.enabled);
    migrated.enabled = false;
    migrated.save(profile).unwrap();
    let reloaded = crate::HostPolicy::load(profile).unwrap();
    assert!(!reloaded.enabled);
    assert_eq!(reloaded.custom_hosts, ["device.tailnet.ts.net"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[tokio::test]
async fn bounded_catalog_reads_do_not_require_full_snapshot() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();

    for index in 0..5 {
        repo.create_project(
            operation(),
            ProjectId::new(),
            ProjectDraft {
                name: EntityName::new(format!("Project {index}")).unwrap(),
                color: HexColor::new("#3b82f6").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::new(index as i64),
            },
            now(),
        )
        .await
        .unwrap();
        repo.create_tag(
            operation(),
            TagId::new(),
            TagDraft {
                name: TagName::new(format!("tag-{index}")).unwrap(),
                color: HexColor::new("#3b82f6").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();
    }

    let projects = repo.list_projects_bounded(2).await.unwrap();
    assert_eq!(projects.projects.len(), 2);
    assert!(projects.truncated);
    assert_eq!(projects.projects[0].name.as_str(), "Project 0");

    let tags = repo.list_tags_bounded(2).await.unwrap();
    assert_eq!(tags.tags.len(), 2);
    assert!(tags.truncated);

    let first = &projects.projects[0];
    let by_id = repo.get_project(first.id).await.unwrap();
    assert_eq!(by_id.id, first.id);

    let multi = repo
        .get_projects_by_ids(vec![
            projects.projects[0].id,
            projects.projects[1].id,
            projects.projects[0].id,
        ])
        .await
        .unwrap();
    assert_eq!(multi.projects.len(), 2);
    assert!(!multi.truncated);

    let resolved = repo
        .resolve_tags_by_names(vec![
            TagName::new("tag-1").unwrap(),
            TagName::new("tag-4").unwrap(),
        ])
        .await
        .unwrap();
    assert_eq!(resolved.len(), 2);
    assert!(resolved.iter().any(|tag| tag.name.as_str() == "tag-1"));

    // Full catalog still works and remains complete.
    let full = repo.list_catalog().await.unwrap();
    assert_eq!(full.projects.len(), 5);
    assert_eq!(full.tags.len(), 5);
}

#[tokio::test]
async fn get_projects_by_ids_is_bounded_and_exact() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    let mut created = Vec::new();
    for index in 0..8 {
        let id = ProjectId::new();
        repo.create_project(
            operation(),
            id,
            ProjectDraft {
                name: EntityName::new(format!("Bulk {index}")).unwrap(),
                color: HexColor::new("#3b82f6").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::new(index as i64),
            },
            now(),
        )
        .await
        .unwrap();
        created.push(id);
    }
    let missing = ProjectId::new();
    let page = repo
        .get_projects_by_ids(vec![created[7], missing, created[0], created[7]])
        .await
        .unwrap();
    assert_eq!(page.projects.len(), 2);
    assert_eq!(page.projects[0].id, created[0]);
    assert_eq!(page.projects[1].id, created[7]);
    assert!(!page.truncated);

    let too_many = (0..=MAX_BULK_IDS)
        .map(|_| ProjectId::new())
        .collect::<Vec<_>>();
    let err = repo.get_projects_by_ids(too_many).await.unwrap_err();
    assert!(matches!(
        err,
        RepositoryError::Validation(ValidationError::TooMany { .. })
    ));
}

/// Fills a profile with `count` of every catalog entity. Templates alternate between tagged
/// and untagged, and every sort rank ties so row order falls back to the id tiebreak.
async fn seed_catalog(repo: &SqliteRepository, count: usize) -> Vec<ProjectId> {
    let mut project_ids = Vec::new();
    for index in 0..count {
        let id = ProjectId::new();
        repo.create_project(
            operation(),
            id,
            ProjectDraft {
                name: EntityName::new(format!("Project {index}")).unwrap(),
                color: HexColor::new("#3b82f6").unwrap(),
                icon: None,
                parent_id: None,
                favorite: false,
                archived: false,
                view: Default::default(),
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
        project_ids.push(id);
        repo.create_section(
            operation(),
            junban_domain::SectionId::new(),
            SectionDraft {
                project_id: project_ids[0],
                name: EntityName::new(format!("Section {index}")).unwrap(),
                collapsed: false,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
        repo.create_tag(
            operation(),
            TagId::new(),
            TagDraft {
                name: TagName::new(format!("Tag-{}", count - index)).unwrap(),
                color: HexColor::new("#3b82f6").unwrap(),
            },
            now(),
        )
        .await
        .unwrap();
        repo.create_saved_filter(
            operation(),
            junban_domain::SavedFilterId::new(),
            junban_app::SavedFilterDraft {
                name: EntityName::new(format!("Filter {index}")).unwrap(),
                query: junban_domain::FilterQuery::new("priority:1").unwrap(),
                color: None,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    }
    // Templates come last because their tag names must already exist.
    for index in 0..count {
        let tag_names = if index % 2 == 0 {
            // Requested out of name order; reads come back in name order.
            vec![
                TagName::new(format!("Tag-{}", count - index)).unwrap(),
                TagName::new(format!("Tag-{}", index + 1)).unwrap(),
            ]
        } else {
            Vec::new()
        };
        repo.create_template(
            operation(),
            junban_domain::TemplateId::new(),
            TemplateDraft {
                name: EntityName::new(format!("Template {index}")).unwrap(),
                title: TaskTitle::new("Fix").unwrap(),
                description: MarkdownText::empty(),
                priority: None,
                tag_names,
                project_id: None,
                recurrence_rule: None,
                sort_order: SortOrder::default(),
            },
            now(),
        )
        .await
        .unwrap();
    }
    project_ids
}

/// A second connection to the seeded profile that records every statement SQLite starts.
fn counting_connection(
    profile: &std::path::Path,
) -> (rusqlite::Connection, Arc<Mutex<Vec<String>>>) {
    let mut connection = rusqlite::Connection::open(profile.join("junban.sqlite3")).unwrap();
    let statements = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&statements);
    connection
        .trace_v2(
            rusqlite::trace::TraceEventCodes::SQLITE_TRACE_STMT,
            Some(move |event: rusqlite::trace::TraceEvent<'_>| {
                if let rusqlite::trace::TraceEvent::Stmt(_, sql) = event {
                    sink.lock().unwrap().push(sql.to_owned());
                }
            }),
        )
        .unwrap();
    (connection, statements)
}

fn select_count(statements: &Mutex<Vec<String>>) -> usize {
    let mut statements = statements.lock().unwrap();
    let count = statements
        .iter()
        .filter(|sql| sql.trim_start().starts_with("SELECT"))
        .count();
    statements.clear();
    count
}

#[tokio::test]
async fn catalog_reads_issue_a_fixed_number_of_queries() {
    // Counts include the global revision read that every call except tag-name lookup makes.
    let mut observed = Vec::new();
    for count in [3, 14] {
        let directory = TestDir::new();
        let owner = ProfileOwner::open(&directory.0).unwrap();
        let repo = owner.repository();
        let project_ids = seed_catalog(&repo, count).await;
        drop(repo);
        drop(owner);

        let (connection, statements) = counting_connection(&directory.0);
        let catalog = crate::catalog_ops::list_catalog(&connection).unwrap();
        assert_eq!(catalog.templates.len(), count);
        let full = select_count(&statements);
        crate::catalog_ops::list_projects_bounded(&connection, 2).unwrap();
        let projects = select_count(&statements);
        crate::catalog_ops::list_tags_bounded(&connection, 2).unwrap();
        let tags = select_count(&statements);
        crate::catalog_ops::get_projects_by_ids(&connection, &project_ids).unwrap();
        let by_ids = select_count(&statements);
        let names = catalog
            .tags
            .iter()
            .map(|tag| tag.name.clone())
            .collect::<Vec<_>>();
        crate::catalog_ops::resolve_tags_by_names(&connection, &names).unwrap();
        let by_names = select_count(&statements);
        observed.push((full, projects, tags, by_ids, by_names));
    }
    // Full catalog: revision, five ordered lists, template tag names, project progress.
    // Bounded pages and project lookup: revision plus one read. Tag names: one read.
    assert_eq!(observed, vec![(8, 2, 2, 2, 1); 2]);
}

#[tokio::test]
async fn catalog_bulk_reads_match_single_loads() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    seed_catalog(&repo, 6).await;
    drop(repo);
    drop(owner);
    let connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();

    let catalog = crate::catalog_ops::list_catalog(&connection).unwrap();
    assert_eq!(catalog.projects.len(), 6);
    for project in &catalog.projects {
        assert_eq!(
            &crate::rows::load_project(&connection, project.id).unwrap(),
            project
        );
    }
    for section in &catalog.sections {
        assert_eq!(
            &crate::rows::load_section(&connection, section.id).unwrap(),
            section
        );
    }
    for tag in &catalog.tags {
        assert_eq!(&crate::rows::load_tag(&connection, tag.id).unwrap(), tag);
    }
    for template in &catalog.templates {
        assert_eq!(
            &crate::rows::load_template(&connection, template.id).unwrap(),
            template
        );
    }
    for filter in &catalog.saved_filters {
        assert_eq!(
            &crate::rows::load_saved_filter(&connection, filter.id).unwrap(),
            filter
        );
    }
    // Tied ranks fall back to the id; tags order by lowercase name.
    assert!(
        catalog
            .projects
            .windows(2)
            .all(|pair| pair[0].id.to_string() < pair[1].id.to_string())
    );
    let tag_names = catalog
        .tags
        .iter()
        .map(|tag| tag.name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        tag_names,
        ["Tag-1", "Tag-2", "Tag-3", "Tag-4", "Tag-5", "Tag-6"]
    );
    // Untagged templates stay in the snapshot, and tagged ones list names in tag order.
    let tagged = catalog
        .templates
        .iter()
        .filter(|t| !t.tag_names.is_empty())
        .count();
    assert_eq!((tagged, catalog.templates.len()), (3, 6));
    for template in &catalog.templates {
        let names = template
            .tag_names
            .iter()
            .map(|name| name.as_str().to_lowercase())
            .collect::<Vec<_>>();
        assert!(names.windows(2).all(|pair| pair[0] <= pair[1]), "{names:?}");
    }
}

#[tokio::test]
async fn bounded_catalog_reads_never_decode_the_row_past_the_limit() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    seed_catalog(&repo, 3).await;
    drop(repo);
    drop(owner);
    let connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    let last_project: String = connection
        .query_row(
            "SELECT id FROM projects ORDER BY sort_order, id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    connection
        .execute(
            "UPDATE projects SET created_at = 'not a time' WHERE id = ?1",
            [&last_project],
        )
        .unwrap();

    let page = crate::catalog_ops::list_projects_bounded(&connection, 2).unwrap();
    assert_eq!((page.projects.len(), page.truncated), (2, true));
    assert!(matches!(
        crate::catalog_ops::list_projects_bounded(&connection, 3),
        Err(RepositoryError::Storage(_))
    ));
}

#[tokio::test]
async fn resolving_tag_names_keeps_request_order_and_stops_at_the_first_unknown_name() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repo = owner.repository();
    seed_catalog(&repo, 3).await;
    drop(repo);
    drop(owner);
    let connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    let name = |raw: &str| TagName::new(raw).unwrap();

    let resolved = crate::catalog_ops::resolve_tags_by_names(
        &connection,
        &[name("tag-3"), name("TAG-1"), name("Tag-3"), name("tag-2")],
    )
    .unwrap();
    let names = resolved
        .iter()
        .map(|tag| tag.name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names, ["Tag-3", "Tag-1", "Tag-2"]);
    assert!(
        crate::catalog_ops::resolve_tags_by_names(&connection, &[])
            .unwrap()
            .is_empty()
    );

    // A stored tag that cannot decode only matters once a name asks for it.
    connection
        .execute(
            "UPDATE tags SET created_at = 'not a time' WHERE name_normalized = 'tag-2'",
            [],
        )
        .unwrap();
    assert!(matches!(
        crate::catalog_ops::resolve_tags_by_names(&connection, &[name("missing"), name("tag-2")]),
        Err(RepositoryError::NotFound)
    ));
    assert!(matches!(
        crate::catalog_ops::resolve_tags_by_names(&connection, &[name("tag-2"), name("missing")]),
        Err(RepositoryError::Storage(_))
    ));
}

#[test]
fn bounded_catalog_sql_is_indexed_and_limited() {
    let directory = TestDir::new();
    let mut connection = rusqlite::Connection::open(directory.0.join("junban.sqlite3")).unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    crate::migration::migrate(&mut connection, &directory.0).unwrap();

    let plan = |sql: &str| -> Vec<String> {
        let mut statement = connection
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    };

    // A bounded list must walk an index in its sort order so LIMIT stops early: no full
    // table scan and no sort of the whole table.
    for sql in [
        "SELECT id FROM projects ORDER BY sort_order, id LIMIT 10",
        "SELECT id FROM tags ORDER BY name_normalized LIMIT 10",
    ] {
        let rows = plan(sql);
        assert!(
            rows.iter().all(|row| {
                row.starts_with("SEARCH ")
                    || (row.starts_with("SCAN ")
                        && row.contains(" USING ")
                        && row.contains("INDEX "))
            }),
            "{sql} must read through an index: {rows:?}"
        );
        assert!(
            !rows.iter().any(|row| row.contains("TEMP B-TREE")),
            "{sql} must not sort the whole table: {rows:?}"
        );
    }

    // A lookup by key must search an index for its rows, never scan.
    for sql in [
        "SELECT id FROM projects WHERE id = '00112233-4455-6677-8899-aabbccddeeff'",
        "SELECT id FROM projects WHERE id IN ('00112233-4455-6677-8899-aabbccddeeff','aabbccdd-eeff-0011-2233-445566778899') ORDER BY sort_order, id",
        "SELECT id FROM tags WHERE name_normalized = 'focus'",
    ] {
        let rows = plan(sql);
        assert!(
            rows.iter()
                .all(|row| row.starts_with("SEARCH ") || row == "USE TEMP B-TREE FOR ORDER BY"),
            "{sql} must search an index: {rows:?}"
        );
    }
}

#[tokio::test]
async fn release_cached_memory_runs_on_worker_without_mutating_data_or_revision() {
    let directory = TestDir::new();
    let owner = ProfileOwner::open(&directory.0).unwrap();
    let repository = owner.repository();

    let created = create_simple(&repository, "pager-release").await;
    let task_id = created.task().unwrap().id;
    let before = repository.diagnostics().await.unwrap();
    let before_task = repository.get_task(task_id).await.unwrap();
    let before_sync = repository.get_sync_state().await.unwrap();

    let db_path = directory.0.join(DATABASE_FILE);
    let wal_path = directory.0.join(format!("{DATABASE_FILE}-wal"));
    let shm_path = directory.0.join(format!("{DATABASE_FILE}-shm"));
    assert!(db_path.is_file(), "live main database must exist");
    // A committed write under WAL journal_mode creates sidecars the release path covers.
    assert!(
        wal_path.is_file(),
        "expected WAL sidecar after a committed write so release covers created sidecars"
    );
    assert!(
        shm_path.is_file(),
        "expected SHM sidecar after a committed write (release leaves it untouched)"
    );

    repository.release_cached_memory().await.unwrap();

    let after = repository.diagnostics().await.unwrap();
    let after_task = repository.get_task(task_id).await.unwrap();
    let after_sync = repository.get_sync_state().await.unwrap();

    assert_eq!(after.revision, before.revision);
    assert_eq!(after.tasks, before.tasks);
    assert_eq!(after.events, before.events);
    assert_eq!(after.receipts, before.receipts);
    assert_eq!(after.activity, before.activity);
    assert_eq!(after_task, before_task);
    assert_eq!(after_sync, before_sync);

    // Missing optional sidecars are success; required main DB still advises cleanly.
    let missing_wal = directory.0.join("absent-sidecar.sqlite3-wal");
    assert!(!missing_wal.exists());
    advise_sqlite_file_pages(&missing_wal, false).unwrap();
    let scratch_db = directory.0.join("scratch-page-cache.sqlite3");
    fs::write(&scratch_db, vec![0x5a; 8192]).unwrap();
    advise_live_sqlite_page_cache(&scratch_db).unwrap();

    // Second release after the same durable snapshot remains invariant.
    repository.release_cached_memory().await.unwrap();
    let again = repository.diagnostics().await.unwrap();
    assert_eq!(again.revision, before.revision);
    assert_eq!(again.events, before.events);
    assert_eq!(again.receipts, before.receipts);
    assert_eq!(repository.get_task(task_id).await.unwrap(), before_task);
    assert_eq!(repository.get_sync_state().await.unwrap(), before_sync);
}

#[test]
fn advise_sqlite_file_pages_tolerates_missing_optional_sidecar() {
    let directory = TestDir::new();
    let missing = directory.0.join("no-such-wal");
    assert!(!missing.exists());
    advise_sqlite_file_pages(&missing, false)
        .expect("optional missing sidecar must not be an error");

    let required_missing = directory.0.join("no-such-main");
    let error = advise_sqlite_file_pages(&required_missing, true).unwrap_err();
    match error {
        RepositoryError::Storage(message) => {
            assert!(
                message.contains("page-cache open failed"),
                "unexpected storage error: {message}"
            );
            assert!(
                !message.contains(required_missing.to_string_lossy().as_ref()),
                "profile paths must stay out of page-cache error strings: {message}"
            );
        }
        other => panic!("expected storage error, got {other:?}"),
    }

    let present = directory.0.join("present-pages");
    fs::write(&present, vec![0u8; 4096]).unwrap();
    advise_sqlite_file_pages(&present, true).expect("existing file advice must succeed");
    // Bytes unchanged — advice is cache-only.
    assert_eq!(fs::read(&present).unwrap(), vec![0u8; 4096]);
}
