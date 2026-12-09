//! The live change feed against real owners, across an owner restart.

use std::time::Duration;

use junban_cli::{ExactWrite, LiveEvents, LiveUpdate, ResyncReason, Session, TargetOptions};
use junban_server::{CaptureTaskRequest, MutationResponse};

#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;

async fn capture(session: &mut Session, text: &str) -> MutationResponse {
    let write = ExactWrite {
        method: "POST",
        path: "/api/v1/tasks/capture".to_owned(),
        body: Some(
            serde_json::to_vec(&CaptureTaskRequest {
                input: text.to_owned(),
                today_default: true,
            })
            .unwrap(),
        ),
        operation_id: uuid::Uuid::now_v7(),
        event_epoch: None,
    };
    session.write_exact(&write).await.unwrap()
}

async fn next(live: &mut LiveEvents, session: &mut Session) -> LiveUpdate {
    tokio::time::timeout(Duration::from_secs(30), live.next(session))
        .await
        .expect("live update")
}

async fn next_change(live: &mut LiveEvents, session: &mut Session) -> (u64, String) {
    loop {
        match next(live, session).await {
            LiveUpdate::Event(event) => return (event.revision, event.operation_id),
            LiveUpdate::Connected | LiveUpdate::Disconnected { .. } => {}
            other => panic!("unexpected {other:?}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_feed_catches_up_after_its_owner_restarts() {
    let root = temp_dir::unique_temp("live-restart");
    let target = TargetOptions::with_defaults(Some(root.join("profile")), None, None);
    let mut owner = Session::connect(target.clone()).await.unwrap();
    let mut watcher = Session::connect(target.clone()).await.unwrap();
    let mut live = LiveEvents::new();

    let LiveUpdate::Resync {
        revision: start,
        reason: ResyncReason::StreamStarted,
        history_replaced: false,
        ..
    } = next(&mut live, &mut watcher).await
    else {
        panic!("a new feed starts by asking for a reload");
    };
    assert!(matches!(
        next(&mut live, &mut watcher).await,
        LiveUpdate::Connected
    ));
    let epoch = live.event_epoch().expect("sampled");

    let first = capture(&mut owner, "Water the plants").await;
    assert_eq!(
        next_change(&mut live, &mut watcher).await,
        (start + 1, first.event.operation_id)
    );

    // The owner goes away; changes made by the next owner arrive in order on reconnect.
    owner.shutdown().await;
    assert!(matches!(
        next(&mut live, &mut watcher).await,
        LiveUpdate::Disconnected { .. }
    ));
    let mut next_owner = Session::connect(target).await.unwrap();
    let second = capture(&mut next_owner, "Pay rent").await;
    let third = capture(&mut next_owner, "Buy stamps").await;
    assert_eq!(
        next_change(&mut live, &mut watcher).await,
        (start + 2, second.event.operation_id)
    );
    assert_eq!(
        next_change(&mut live, &mut watcher).await,
        (start + 3, third.event.operation_id)
    );
    assert_eq!(
        live.event_epoch(),
        Some(epoch),
        "history survives a restart"
    );

    watcher.shutdown().await;
    next_owner.shutdown().await;
    std::fs::remove_dir_all(root).unwrap();
}
