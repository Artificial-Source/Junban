//! Bounded HTTP/1 transport and no-progress deadlines for router bodies.

use std::{
    future::Future,
    io,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    task::{Context, Poll},
    time::Duration,
};

use axum::{
    Router,
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderValue, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use http_body::{Body as HttpBody, Frame, SizeHint};
use hyper::server::conn::http1;
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::{Instant, Sleep, sleep, sleep_until, timeout},
};
use tokio_util::sync::CancellationToken;

const MAX_CONNECTIONS: usize = 128;
const HEADER_DEADLINE: Duration = Duration::from_secs(10);
const TRANSPORT_UPGRADE_DEADLINE: Duration = Duration::from_secs(5);
const ACCEPT_ERROR_DELAY: Duration = Duration::from_millis(100);
pub(crate) const BODY_IDLE_DEADLINE: Duration = Duration::from_secs(10);
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// Serve a TCP listener with bounded connection admission, optional transport
/// setup (such as a TLS handshake), and graceful shutdown of admitted requests.
/// Cancel the application's SSE streams as well when stopping the listener.
pub async fn serve_http<I, U, F>(
    listener: TcpListener,
    app: Router,
    stop: CancellationToken,
    upgrade: U,
) -> io::Result<()>
where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    U: Fn(TcpStream) -> F + Send + Sync,
    F: Future<Output = io::Result<I>> + Send + 'static,
{
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            () = stop.cancelled() => break,
            Some(result) = connections.join_next() => log_task_error(result),
            accepted = listener.accept(), if connections.len() < MAX_CONNECTIONS => {
                match accepted {
                    Ok((stream, _)) => {
                        let _ = stream.set_nodelay(true);
                        let setup = upgrade(stream);
                        let app = app.clone();
                        let stop = stop.clone();
                        connections.spawn(async move {
                            tokio::select! {
                                () = stop.cancelled() => {}
                                result = timeout(TRANSPORT_UPGRADE_DEADLINE, setup) => {
                                    if let Ok(Ok(io)) = result {
                                        serve_connection(io, app, stop).await;
                                    }
                                }
                            }
                        });
                    }
                    Err(error) => {
                        tracing::debug!(%error, "HTTP accept failed");
                        tokio::select! {
                            () = stop.cancelled() => break,
                            () = sleep(ACCEPT_ERROR_DELAY) => {}
                        }
                    }
                }
            }
        }
    }
    drop(listener);
    // A peer can keep an upload or download alive by making intermittent
    // progress. Bound the entire drain, not each request or body frame.
    if timeout(SHUTDOWN_GRACE, async {
        while let Some(result) = connections.join_next().await {
            log_task_error(result);
        }
    })
    .await
    .is_err()
    {
        connections.shutdown().await;
    }
    Ok(())
}

fn log_task_error(result: Result<(), tokio::task::JoinError>) {
    if let Err(error) = result {
        tracing::debug!(%error, "HTTP connection task failed");
    }
}

async fn serve_connection<I>(io: I, app: Router, stop: CancellationToken)
where
    I: AsyncRead + AsyncWrite + Unpin,
{
    let conn = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADER_DEADLINE)
        .max_buf_size(32 * 1024)
        .serve_connection(
            TokioIo::new(WriteIdle {
                io,
                idle: IdleDeadline::default(),
            }),
            TowerToHyperService::new(app),
        );
    tokio::pin!(conn);
    let result = tokio::select! {
        result = &mut conn => result,
        () = stop.cancelled() => {
            conn.as_mut().graceful_shutdown();
            conn.await
        }
    };
    if let Err(error) = result {
        tracing::debug!(%error, "HTTP connection closed");
    }
}

#[derive(Default)]
struct IdleDeadline {
    timer: Option<Pin<Box<Sleep>>>,
    armed: bool,
}

impl IdleDeadline {
    fn progress(&mut self) {
        self.armed = false;
    }

    fn expired(&mut self, cx: &mut Context<'_>) -> bool {
        if !self.armed {
            let deadline = Instant::now() + BODY_IDLE_DEADLINE;
            match &mut self.timer {
                Some(timer) => timer.as_mut().reset(deadline),
                None => self.timer = Some(Box::pin(sleep_until(deadline))),
            }
            self.armed = true;
        }
        self.timer
            .as_mut()
            .expect("armed idle deadline has a timer")
            .as_mut()
            .poll(cx)
            .is_ready()
    }
}

fn idle_error() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "HTTP body made no progress")
}

// Body polling stops under socket backpressure. Bound that separate wait at
// the write operation, not at the connection: an SSE stream waiting for its
// next event has no pending write and must not be closed for being quiet.
struct WriteIdle<I> {
    io: I,
    idle: IdleDeadline,
}

impl<I: AsyncRead + Unpin> AsyncRead for WriteIdle<I> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        out: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().io).poll_read(cx, out)
    }
}

impl<I: AsyncWrite + Unpin> AsyncWrite for WriteIdle<I> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        let result = Pin::new(&mut this.io).poll_write(cx, bytes);
        poll_write_progress(&mut this.idle, cx, result)
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_write_vectored(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        let result = Pin::new(&mut this.io).poll_write_vectored(cx, bufs);
        poll_write_progress(&mut this.idle, cx, result)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        match Pin::new(&mut this.io).poll_flush(cx) {
            Poll::Ready(Ok(())) => {
                this.idle.progress();
                Poll::Ready(Ok(()))
            }
            Poll::Pending if this.idle.expired(cx) => Poll::Ready(Err(idle_error())),
            result => result,
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        match Pin::new(&mut this.io).poll_shutdown(cx) {
            Poll::Pending if this.idle.expired(cx) => Poll::Ready(Err(idle_error())),
            result => result,
        }
    }
}

fn poll_write_progress(
    idle: &mut IdleDeadline,
    cx: &mut Context<'_>,
    result: Poll<io::Result<usize>>,
) -> Poll<io::Result<usize>> {
    match result {
        Poll::Ready(Ok(written)) if written > 0 => {
            idle.progress();
            result
        }
        Poll::Pending if idle.expired(cx) => Poll::Ready(Err(idle_error())),
        _ => result,
    }
}

struct IdleBody {
    inner: Option<Body>,
    idle: IdleDeadline,
    request_timed_out: Option<Arc<AtomicBool>>,
}

impl IdleBody {
    fn wrap(inner: Body, request_timed_out: Option<Arc<AtomicBool>>) -> Body {
        Body::new(Self {
            inner: Some(inner),
            idle: IdleDeadline::default(),
            request_timed_out,
        })
    }
}

impl HttpBody for IdleBody {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        let this = self.get_mut();
        let Some(inner) = &mut this.inner else {
            return Poll::Ready(None);
        };
        let result = Pin::new(inner).poll_frame(cx);
        match &result {
            Poll::Ready(Some(Ok(frame)))
                if frame.data_ref().is_some_and(|data| !data.is_empty()) =>
            {
                this.idle.progress();
            }
            Poll::Ready(None | Some(Err(_))) => {
                this.inner = None;
                this.idle.progress();
            }
            _ if this.idle.expired(cx) => {
                this.inner = None; // promptly release streams, staged files and permits
                if let Some(timed_out) = &this.request_timed_out {
                    timed_out.store(true, Ordering::Relaxed);
                }
                return Poll::Ready(Some(Err(axum::Error::new(idle_error()))));
            }
            _ => {}
        }
        result
    }

    fn is_end_stream(&self) -> bool {
        self.inner.as_ref().is_none_or(HttpBody::is_end_stream)
    }

    fn size_hint(&self) -> SizeHint {
        self.inner
            .as_ref()
            .map_or_else(|| SizeHint::with_exact(0), HttpBody::size_hint)
    }
}

pub(crate) async fn finite_body_deadlines(mut request: Request, next: Next) -> Response {
    // An empty body needs neither a timer nor a signal. Wrap uploads lazily so
    // the route-specific ceilings and authorization order remain unchanged.
    let timed_out = if request.body().is_end_stream() {
        None
    } else {
        let timed_out = Arc::new(AtomicBool::new(false));
        let body = std::mem::replace(request.body_mut(), Body::empty());
        *request.body_mut() = IdleBody::wrap(body, Some(Arc::clone(&timed_out)));
        Some(timed_out)
    };
    let mut response = next.run(request).await;
    if timed_out.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        let mut response = StatusCode::REQUEST_TIMEOUT.into_response();
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
        return response;
    }

    let is_sse = response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value.as_bytes() == b"text/event-stream");
    // The router's buffered replies have an exact size; its file streams have
    // unknown size hints even when the handler supplies Content-Length.
    if !is_sse && response.body().size_hint().exact().is_none() {
        let body = std::mem::replace(response.body_mut(), Body::empty());
        *response.body_mut() = IdleBody::wrap(body, None);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use http_body_util::BodyExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt, duplex};
    use tower::ServiceExt;

    struct Download {
        dropped: Arc<AtomicBool>,
        pending: Option<Bytes>,
    }

    impl Drop for Download {
        fn drop(&mut self) {
            self.dropped.store(true, Ordering::Relaxed);
        }
    }

    impl futures_core::Stream for Download {
        type Item = Result<Bytes, io::Error>;

        fn poll_next(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            match self.pending.take() {
                Some(bytes) => Poll::Ready(Some(Ok(bytes))),
                None => Poll::Pending,
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn http_bounds_stalled_finite_producer_releases_response_stream() {
        let dropped = Arc::new(AtomicBool::new(false));
        let app = Router::new()
            .route(
                "/",
                get({
                    let dropped = Arc::clone(&dropped);
                    move || async {
                        Body::from_stream(Download {
                            dropped,
                            pending: Some(Bytes::from_static(b"part one")),
                        })
                    }
                }),
            )
            .layer(axum::middleware::from_fn(finite_body_deadlines));
        let response = app.oneshot(Request::new(Body::empty())).await.unwrap();
        let mut body = response.into_body();
        assert_eq!(
            body.frame().await.unwrap().unwrap().into_data().unwrap(),
            Bytes::from_static(b"part one"),
        );
        let ended = timeout(BODY_IDLE_DEADLINE + Duration::from_secs(1), body.frame())
            .await
            .expect("finite response deadline")
            .unwrap();
        assert!(ended.is_err());
        assert!(dropped.load(Ordering::Relaxed));
    }

    #[tokio::test(start_paused = true)]
    async fn http_bounds_header_deadline_closes_unstarted_connection() {
        let (mut client, server) = duplex(1024);
        let app = Router::new().route("/", get(|| async { "ready" }));
        let task = tokio::spawn(serve_connection(server, app, CancellationToken::new()));
        let mut reply = Vec::new();
        timeout(
            HEADER_DEADLINE + Duration::from_secs(1),
            client.read_to_end(&mut reply),
        )
        .await
        .expect("header deadline must close the connection")
        .unwrap();
        task.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn http_bounds_stalled_socket_write_releases_response_stream() {
        let dropped = Arc::new(AtomicBool::new(false));
        let app = Router::new().route(
            "/",
            get({
                let dropped = Arc::clone(&dropped);
                move || async {
                    Body::from_stream(Download {
                        dropped,
                        pending: Some(Bytes::from(vec![0; 4096])),
                    })
                }
            }),
        );
        let (mut client, server) = duplex(1024);
        let task = tokio::spawn(serve_connection(server, app, CancellationToken::new()));
        client
            .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        timeout(BODY_IDLE_DEADLINE + Duration::from_secs(1), task)
            .await
            .expect("a blocked write must close the connection")
            .unwrap();
        assert!(dropped.load(Ordering::Relaxed));
    }
}
