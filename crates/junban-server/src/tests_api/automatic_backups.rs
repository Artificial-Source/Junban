//! Daily automatic backups: scheduling, failure reporting, staging exclusion and the
//! operator-only Settings → Data routes.

use jiff::civil::{Date, date};
use junban_storage::{AUTOMATIC_BACKUPS_DIR, list_automatic_backups};

use super::*;
use crate::automatic_backups::{Schedule, Step};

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
        steps.push(schedule.step(&context.state, day).await);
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
    assert_eq!(restarted.step(&context.state, second).await, Step::Current);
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
        schedule.step(&context.state, date(2026, 8, 1)).await,
        Step::Disabled
    );
    assert!(kept_days(&context).is_empty());

    let on = context
        .request(set_enabled(true, &Uuid::new_v4().to_string()))
        .await;
    assert_eq!(json(on).await["enabled"], true);
    assert_eq!(
        schedule.step(&context.state, date(2026, 8, 1)).await,
        Step::Created
    );
    let listed = status(&context).await;
    assert_eq!(listed["backups"][0]["date"], "2026-08-01");
    assert!(listed["backups"][0]["size_bytes"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn the_general_settings_update_cannot_turn_automatic_backups_off() {
    let context = TestContext::new();
    let response = context
        .request(
            operation_header(authenticated(Method::PATCH, "/api/v1/settings"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "automatic_backups": false }).to_string(),
                ))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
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
    fs::create_dir_all(&blocker).unwrap();

    let mut schedule = Schedule::default();
    assert_eq!(schedule.step(&context.state, today).await, Step::Failed);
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
    assert_eq!(restarted.step(&context.state, today).await, Step::Created);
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
    assert_eq!(schedule.step(&context.state, today).await, Step::Busy);
    assert!(kept_days(&context).is_empty());
    drop(staging);

    // Once a restore closes the runtime, the scheduler ends for good.
    let _restore = context.state.try_begin_restore().unwrap();
    assert!(context.state.maintenance().enter_maintenance());
    assert_eq!(schedule.step(&context.state, today).await, Step::Stopped);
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
    tokio::time::sleep(Duration::from_millis(100)).await;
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
        Schedule::default().step(&context.state, day).await,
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
