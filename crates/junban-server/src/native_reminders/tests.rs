//! Exercise desktop and browser delivery against the same reminder authority
//! to distinguish a wake signal from a successful presentation.

use super::*;
use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode, header},
    response::Response,
};
use http_body_util::BodyExt;
use junban_domain::{
    OperationId, ReminderChannelSet, ReminderOccurrence, ReminderOccurrenceState, SettingsPatch,
    TaskDraft, TaskId, TaskTitle,
};
use junban_storage::ProfileOwner;
use serde_json::{Value, json};
use std::{future::Future, path::PathBuf, sync::mpsc};
use tokio::sync::mpsc as async_mpsc;
use tower::ServiceExt;

const HOST: &str = "127.0.0.1:4219";
const TOKEN: &str = "reminder-handoff-test-credential";
const LEASE: &str = "/api/v1/reminders/lease";
const RENEW: &str = "/api/v1/reminders/lease/renew";
const CLAIM: &str = "/api/v1/reminders/claim";
const SETTLE: &str = "/api/v1/reminders/settle/delivered";
const TEST_DEADLINE: Duration = Duration::from_secs(4);

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

struct Fixture {
    app: Router,
    state: ServerState,
    _owner: ProfileOwner,
    _dir: TestDir,
}

impl Fixture {
    fn new() -> Self {
        let dir = TestDir(
            std::env::temp_dir().join(format!("junban-reminder-handoff-{}", uuid::Uuid::new_v4())),
        );
        let owner = ProfileOwner::open(&dir.0).unwrap();
        let mut state = ServerState::new(
            owner.repository(),
            TOKEN.to_owned(),
            [HOST.to_owned()],
            &dir.0,
        )
        .unwrap();
        state.desktop_session = Some(crate::DesktopSession::new(
            HOST.parse().unwrap(),
            state.shutdown_token(),
        ));
        assert!(state.start_reminder_coordinator());
        Self {
            app: crate::api_only_router(state.clone()),
            state,
            _owner: owner,
            _dir: dir,
        }
    }

    async fn select(&self, channels: Vec<ReminderChannel>) {
        let mut notifications = self.state.service.reminder_preferences().await.unwrap();
        notifications.channels = ReminderChannelSet::new(channels).unwrap();
        self.state
            .service
            .patch_settings(
                OperationId::new(),
                SettingsPatch {
                    notifications: Some(notifications),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    }

    async fn schedule(&self, title: &str, remind_at: Timestamp) -> TaskId {
        let mut draft = TaskDraft::new(TaskTitle::new(title).unwrap());
        draft.remind_at = Some(remind_at);
        let created = self
            .state
            .service
            .create_task(OperationId::new(), draft)
            .await
            .unwrap();
        created.task().unwrap().id
    }

    async fn occurrence(&self, task: TaskId) -> ReminderOccurrence {
        self.state
            .service
            .list_task_reminders(task)
            .await
            .unwrap()
            .pop()
            .unwrap()
    }

    async fn post(&self, route: &str, data: Value) -> Response {
        self.app
            .clone()
            .oneshot(request(
                Method::POST,
                route,
                "application/json",
                data.to_string(),
            ))
            .await
            .unwrap()
    }

    async fn desktop_post(&self, route: &str, data: Value) -> Response {
        let mut request = request(Method::POST, route, "application/json", data.to_string());
        let session = self.state.desktop_session.as_ref().unwrap();
        request.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer {}", session.bearer).parse().unwrap(),
        );
        self.app.clone().oneshot(request).await.unwrap()
    }

    async fn expect(&self, status: StatusCode, route: &str, data: Value) {
        assert_eq!(self.post(route, data).await.status(), status, "{route}");
    }

    async fn claim_one(&self, term: &Value) -> Value {
        let response = self
            .post(CLAIM, json!({"fence_term": term, "limit": 1}))
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        decode(response).await["reminders"][0].take()
    }

    async fn browser_wakes(&self) -> Body {
        let response = self
            .app
            .clone()
            .oneshot(request(
                Method::GET,
                "/api/v1/reminders/events",
                "application/json",
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body();
        next_wake(&mut body).await;
        body
    }

    async fn browser_lease_after_wake(&self, body: &mut Body) -> Value {
        within(async {
            loop {
                next_wake(body).await;
                let response = self.post(LEASE, json!({})).await;
                if response.status() == StatusCode::OK {
                    return decode(response).await;
                }
                assert_eq!(response.status(), StatusCode::CONFLICT);
            }
        })
        .await
    }

    fn presenter(
        &self,
    ) -> (
        Participant,
        async_mpsc::UnboundedReceiver<String>,
        mpsc::Sender<io::Result<()>>,
    ) {
        let (entered, entries) = async_mpsc::unbounded_channel();
        let (resume, outcomes) = mpsc::channel();
        let participant = start(
            self.state.clone(),
            Box::new(ControlledPresenter { entered, outcomes }),
            CancellationToken::new(),
        );
        (participant, entries, resume)
    }

    async fn stop(&self, participant: Participant) {
        participant.stop().await;
        self.state.stop_reminder_coordinator().await;
    }
}

struct ControlledPresenter {
    entered: async_mpsc::UnboundedSender<String>,
    outcomes: mpsc::Receiver<io::Result<()>>,
}

impl NativeReminderPresenter for ControlledPresenter {
    fn present(&mut self, title: &str) -> io::Result<()> {
        self.entered.send(title.to_owned()).unwrap();
        self.outcomes.recv_timeout(TEST_DEADLINE).unwrap()
    }
}

fn request(method: Method, uri: &str, content_type: &str, body: impl Into<Body>) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, HOST)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, content_type)
        .body(body.into())
        .unwrap()
}

async fn within<T>(work: impl Future<Output = T>) -> T {
    tokio::time::timeout(TEST_DEADLINE, work)
        .await
        .expect("reminder synchronization timed out")
}

async fn next_wake(body: &mut Body) {
    let frame = within(body.frame()).await.unwrap().unwrap();
    let data = frame.into_data().unwrap();
    assert!(String::from_utf8_lossy(&data).contains("event: reminders_due"));
}

async fn decode(response: Response) -> Value {
    serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

fn settle(term: &Value, claim: &Value) -> Value {
    json!({
        "fence_term": term,
        "task_id": claim["task_id"],
        "remind_at": claim["remind_at"],
        "claim_attempt": claim["claim_attempt"],
        "channel": "in_app",
    })
}

#[tokio::test]
async fn desktop_blur_releases_unpresented_claims_without_revoking_accepted_ones() {
    let f = Fixture::new();
    const RELEASE: &str = "/api/v1/reminders/lease/release";
    let due = Timestamp::now();
    let shown_id = f.schedule("already presented", due).await;
    let lease = f.desktop_post(LEASE, json!({})).await;
    assert_eq!(lease.status(), StatusCode::OK);
    let old = decode(lease).await["fence_term"].take();
    let claim = f.claim_one(&old).await;
    assert_eq!(claim["task_id"], shown_id.to_string());
    f.expect(StatusCode::NO_CONTENT, SETTLE, settle(&old, &claim))
        .await;

    let pending_id = f.schedule("claimed before losing focus", due).await;
    let abandoned = f.claim_one(&old).await;
    assert_eq!(abandoned["task_id"], pending_id.to_string());
    let racing_id = f.schedule("claim racing with blur", due).await;
    let mut wakes = f.browser_wakes().await;
    let (racing, release) = tokio::join!(
        f.desktop_post(CLAIM, json!({"fence_term": old})),
        f.desktop_post(RELEASE, json!({"fence_term": old})),
    );
    assert_eq!(release.status(), StatusCode::NO_CONTENT);
    assert!(matches!(
        racing.status(),
        StatusCode::OK | StatusCode::CONFLICT
    ));
    f.expect(StatusCode::NO_CONTENT, SETTLE, settle(&old, &claim))
        .await;
    f.expect(StatusCode::CONFLICT, SETTLE, settle(&old, &abandoned))
        .await;
    let next = f.browser_lease_after_wake(&mut wakes).await["fence_term"].take();
    let current_claims = f.post(CLAIM, json!({"fence_term": next})).await;
    assert_eq!(current_claims.status(), StatusCode::OK);
    let current_claims = decode(current_claims).await;
    let claims = current_claims["reminders"].as_array().unwrap();
    assert_eq!(claims.len(), 2);
    for id in [pending_id, racing_id] {
        assert!(
            claims
                .iter()
                .any(|claim| claim["task_id"] == id.to_string())
        );
    }
    assert_eq!(
        f.desktop_post(RELEASE, json!({"fence_term": old}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    for claim in claims {
        f.expect(StatusCode::NO_CONTENT, SETTLE, settle(&next, claim))
            .await;
    }
    drop(wakes);
    f.state.stop_reminder_coordinator().await;
}

#[tokio::test]
async fn browser_and_native_handoff_drains_claims_and_rejects_old_fences() {
    let f = Fixture::new();
    let (native, mut entered, finish) = f.presenter();
    let (a, b) = tokio::join!(f.post(LEASE, json!({})), f.post(LEASE, json!({})));
    let (winner, loser) = if a.status() == StatusCode::OK {
        (a, b)
    } else {
        (b, a)
    };
    assert_eq!(winner.status(), StatusCode::OK);
    assert_eq!(loser.status(), StatusCode::CONFLICT);
    let browser = decode(winner).await["fence_term"].clone();
    let due = Timestamp::now();
    let first = f.schedule("browser delivery", due).await;
    let browser_claim = f.claim_one(&browser).await;
    assert_eq!(browser_claim["task_id"], first.to_string());
    let second = f.schedule("native delivery", due).await;

    f.select(vec![ReminderChannel::Native, ReminderChannel::InApp])
        .await;
    for (route, data) in [
        (LEASE, json!({})),
        (RENEW, json!({"fence_term": browser})),
        (CLAIM, json!({"fence_term": browser})),
    ] {
        f.expect(StatusCode::CONFLICT, route, data).await;
    }
    assert!(entered.try_recv().is_err());
    f.expect(
        StatusCode::NO_CONTENT,
        SETTLE,
        settle(&browser, &browser_claim),
    )
    .await;
    assert_eq!(within(entered.recv()).await.unwrap(), "native delivery");
    let in_flight = f.occurrence(second).await;
    assert_eq!(in_flight.state, ReminderOccurrenceState::Claimed);
    let native_term = in_flight.claim_term.unwrap().as_str().to_owned();
    f.expect(
        StatusCode::CONFLICT,
        "/api/v1/reminders/lease/release",
        json!({"fence_term": native_term}),
    )
    .await;
    f.expect(
        StatusCode::CONFLICT,
        SETTLE,
        json!({
            "fence_term": native_term,
            "task_id": second,
            "remind_at": due,
            "claim_attempt": in_flight.attempts,
            "channel": "in_app",
        }),
    )
    .await;

    f.select(vec![ReminderChannel::InApp]).await;
    f.expect(StatusCode::CONFLICT, LEASE, json!({})).await;
    let mut wakes = f.browser_wakes().await;
    finish.send(Ok(())).unwrap();
    let browser_again = f.browser_lease_after_wake(&mut wakes).await["fence_term"].clone();
    f.expect(StatusCode::OK, RENEW, json!({"fence_term": browser_again}))
        .await;
    let displaced = f.post(CLAIM, json!({"fence_term": browser})).await;
    assert_eq!(displaced.status(), StatusCode::CONFLICT);
    assert_eq!(
        decode(displaced).await["error"]["message"],
        "reminder lease is no longer current"
    );
    let third = f.schedule("browser after native", due).await;
    let claim = f.claim_one(&browser_again).await;
    assert_eq!(claim["task_id"], third.to_string());
    f.expect(StatusCode::CONFLICT, SETTLE, settle(&browser, &claim))
        .await;
    f.expect(
        StatusCode::NO_CONTENT,
        SETTLE,
        settle(&browser_again, &claim),
    )
    .await;
    assert_eq!(
        f.occurrence(second).await.terminal_channel,
        Some(ReminderChannel::Native)
    );
    assert_eq!(
        f.occurrence(third).await.terminal_channel,
        Some(ReminderChannel::InApp)
    );
    assert!(entered.try_recv().is_err());
    drop(wakes);
    f.stop(native).await;
}

#[tokio::test]
async fn backend_failure_requeues_and_wakes_an_eligible_browser() {
    let f = Fixture::new();
    let (native, mut entered, finish) = f.presenter();
    f.select(vec![ReminderChannel::Native, ReminderChannel::InApp])
        .await;
    let task = f.schedule("fallback delivery", Timestamp::now()).await;
    assert_eq!(within(entered.recv()).await.unwrap(), "fallback delivery");
    f.expect(StatusCode::CONFLICT, LEASE, json!({})).await;
    let mut wakes = f.browser_wakes().await;
    finish
        .send(Err(io::ErrorKind::PermissionDenied.into()))
        .unwrap();

    let browser = f.browser_lease_after_wake(&mut wakes).await["fence_term"].clone();
    assert_eq!(
        f.occurrence(task).await.state,
        ReminderOccurrenceState::Pending
    );
    let claim = f.claim_one(&browser).await;
    assert_eq!(claim["task_id"], task.to_string());
    assert_eq!(claim["claim_attempt"], 2);
    f.expect(StatusCode::NO_CONTENT, SETTLE, settle(&browser, &claim))
        .await;
    assert_eq!(
        f.occurrence(task).await.terminal_channel,
        Some(ReminderChannel::InApp)
    );
    drop(wakes);
    f.stop(native).await;
}

#[tokio::test]
async fn native_only_without_presenter_keeps_work_pending() {
    let f = Fixture::new();
    f.select(vec![ReminderChannel::Native]).await;
    let task = f.schedule("no browser channel", Timestamp::now()).await;
    f.expect(StatusCode::CONFLICT, LEASE, json!({})).await;
    let row = f.occurrence(task).await;
    assert_eq!(row.state, ReminderOccurrenceState::Pending);
    assert_eq!(row.attempts, 0);
    f.state.stop_reminder_coordinator().await;
}

#[tokio::test]
async fn saturation_defers_the_claim_without_losing_native_priority() {
    let f = Fixture::new();
    let (native, mut entered, finish) = f.presenter();
    f.select(vec![ReminderChannel::Native, ReminderChannel::InApp])
        .await;
    let due = Timestamp::now();
    let task = f.schedule("at capacity", due).await;
    assert_eq!(within(entered.recv()).await.unwrap(), "at capacity");
    let another = f.schedule("also due", due).await;
    finish.send(Err(io::ErrorKind::WouldBlock.into())).unwrap();
    let deferred = within(async {
        loop {
            let row = f.occurrence(task).await;
            if row.state == ReminderOccurrenceState::Pending {
                return row;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert_eq!(deferred.attempts, 1);
    assert!(deferred.next_attempt_at.unwrap() > due);
    assert_eq!(deferred.terminal_channel, None);
    f.expect(StatusCode::CONFLICT, LEASE, json!({})).await;
    assert_eq!(f.occurrence(another).await.attempts, 0);
    assert!(entered.try_recv().is_err());
    f.stop(native).await;
}

#[tokio::test]
async fn restore_waits_for_native_presentation_before_replacing_sqlite() {
    let f = Fixture::new();
    let backup = f.state.service.create_backup().await.unwrap();
    let bytes = std::fs::read(backup.path()).unwrap();
    drop(backup);
    let (mut native, mut entered, finish) = f.presenter();
    f.select(vec![ReminderChannel::Native]).await;
    let task = f.schedule("in flight at restore", Timestamp::now()).await;
    assert_eq!(
        within(entered.recv()).await.unwrap(),
        "in flight at restore"
    );

    let restore = tokio::spawn(f.app.clone().oneshot(request(
        Method::POST,
        "/api/v1/backup/restore",
        "application/octet-stream",
        bytes,
    )));
    within(async {
        while !f.state.maintenance().maintenance_active() {
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(!restore.is_finished());
    assert_eq!(
        f.occurrence(task).await.state,
        ReminderOccurrenceState::Claimed
    );
    finish.send(Ok(())).unwrap();
    assert_eq!(
        within(restore).await.unwrap().unwrap().status(),
        StatusCode::OK
    );
    assert!(f.state.maintenance().restart_required());
    assert!(matches!(
        f.state.service.get_task(task).await,
        Err(AppError::NotFound)
    ));
    within(&mut native.joined).await.unwrap();
    assert!(entered.recv().await.is_none());
}
