use super::*;

/// Run a write against an idle owner, then hold its storage queue full from the first commit
/// until the response arrives. Use a current-thread Tokio test to control when the handler runs.
pub(super) async fn request_with_full_storage_after_commit(
    context: &TestContext,
    request: axum::http::Request<Body>,
) -> Response {
    const LIMIT: Duration = Duration::from_secs(15);
    struct OnCommit(mpsc::UnboundedSender<std::sync::mpsc::Sender<()>>);
    impl junban_app::EventSink for OnCommit {
        fn publish(&self, _: junban_app::CommittedEvent) {
            let (release, resume) = std::sync::mpsc::channel();
            self.0.send(release).unwrap();
            resume.recv_timeout(LIMIT).unwrap();
        }
    }
    let repo = context._owner.repository();
    let (committed, mut commits) = mpsc::unbounded_channel();
    let sink: Arc<dyn junban_app::EventSink> = Arc::new(OnCommit(committed));
    repo.subscribe_to_commits(Arc::downgrade(&sink));
    let mut saving = tokio::spawn(context.app.clone().oneshot(request));
    let release_commit = tokio::select! {
        response = &mut saving => panic!("request returned {} before a commit", response.unwrap().unwrap().status()),
        first = tokio::time::timeout(LIMIT, commits.recv()) => first.unwrap().unwrap(),
    };
    drop(sink);

    // Queue the blocker behind the commit. Don't yield to the handler until every slot is taken.
    let mut cx = Context::from_waker(std::task::Waker::noop());
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let mut blocker = repo.block_worker(entered, resume);
    assert!(blocker.as_mut().poll(&mut cx).is_pending());
    release_commit.send(()).unwrap();
    blocked.recv_timeout(LIMIT).unwrap();
    let mut reads: Vec<_> = (0..8).map(|_| repo.get_sync_state()).collect();
    for read in &mut reads {
        assert!(read.as_mut().poll(&mut cx).is_pending());
    }
    let response = tokio::time::timeout(LIMIT, saving).await;
    release.send(()).unwrap();
    blocker.await.unwrap();
    response
        .expect("request did not finish under contention")
        .unwrap()
        .unwrap()
}
