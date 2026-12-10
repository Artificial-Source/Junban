use super::*;

/// Run a write against an idle owner, then hold its storage queue full from the first commit
/// until the response arrives. Use a current-thread Tokio test to control when the handler runs.
pub(super) async fn request_with_full_storage_after_commit(
    context: &TestContext,
    request: axum::http::Request<Body>,
) -> Response {
    request_with_full_queue_after_commit(&context._owner, context.app.clone(), request).await
}

pub(crate) async fn request_with_full_queue_after_commit(
    owner: &ProfileOwner,
    app: Router,
    request: axum::http::Request<Body>,
) -> Response {
    run_with_full_queue(owner, app, request, |_| true).await
}

pub(super) async fn request_with_full_storage_after_matching_commit(
    context: &TestContext,
    request: axum::http::Request<Body>,
    matches: impl Fn(&junban_app::CommittedEvent) -> bool + Send + Sync + 'static,
) -> Response {
    run_with_full_queue(&context._owner, context.app.clone(), request, matches).await
}

async fn run_with_full_queue(
    owner: &ProfileOwner,
    app: Router,
    request: axum::http::Request<Body>,
    matches: impl Fn(&junban_app::CommittedEvent) -> bool + Send + Sync + 'static,
) -> Response {
    const LIMIT: Duration = Duration::from_secs(15);
    struct OnCommit<F> {
        matches: F,
        committed: mpsc::UnboundedSender<std::sync::mpsc::Sender<()>>,
    }
    impl<F: Fn(&junban_app::CommittedEvent) -> bool + Send + Sync + 'static> junban_app::EventSink
        for OnCommit<F>
    {
        fn publish(&self, event: junban_app::CommittedEvent) {
            if !(self.matches)(&event) {
                return;
            }
            let (release, resume) = std::sync::mpsc::channel();
            self.committed.send(release).unwrap();
            resume.recv_timeout(LIMIT).unwrap();
        }
    }
    let repo = owner.repository();
    let (committed, mut commits) = mpsc::unbounded_channel();
    let sink: Arc<dyn junban_app::EventSink> = Arc::new(OnCommit { committed, matches });
    repo.subscribe_to_commits(Arc::downgrade(&sink));
    let mut saving = tokio::spawn(app.oneshot(request));
    let release_commit = tokio::select! {
        response = &mut saving => panic!("request returned {} before a commit", response.unwrap().unwrap().status()),
        first = tokio::time::timeout(LIMIT, commits.recv()) => first.unwrap().unwrap(),
    };
    drop(sink);

    with_full_storage_queue(&repo, || release_commit.send(()).unwrap(), saving)
        .await
        .unwrap()
        .unwrap()
}

pub(crate) async fn with_full_storage_queue<T>(
    repo: &junban_storage::SqliteRepository,
    release_previous: impl FnOnce(),
    work: impl Future<Output = T>,
) -> T {
    const LIMIT: Duration = Duration::from_secs(15);
    // Put the blocker behind any in-flight command. Don't yield to the caller until all slots are taken.
    let mut cx = Context::from_waker(std::task::Waker::noop());
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let mut blocker = repo.block_worker(entered, resume);
    assert!(blocker.as_mut().poll(&mut cx).is_pending());
    release_previous();
    blocked.recv_timeout(LIMIT).unwrap();
    let mut reads: Vec<_> = (0..8).map(|_| repo.get_sync_state()).collect();
    for read in &mut reads {
        assert!(read.as_mut().poll(&mut cx).is_pending());
    }
    let response = tokio::time::timeout(LIMIT, work).await;
    release.send(()).unwrap();
    blocker.await.unwrap();
    response.expect("request did not finish under contention")
}
