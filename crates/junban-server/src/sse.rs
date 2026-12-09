//! Authenticated SSE delivery with durable multi-page catch-up and shutdown cancellation.

use std::{
    convert::Infallible,
    future::{Future, pending},
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    task::{Context, Poll},
    time::Duration,
};

use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use futures_core::Stream;
use jiff::Timestamp;
use junban_app::{
    AffectedIds, CommittedEvent, EventCatchUp, EventType, JunbanService, ResyncScope,
};
use junban_domain::OperationId;
use junban_storage::SqliteRepository;
use tokio::sync::{broadcast, mpsc};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::BroadcastEventSink;
use crate::dto::CommittedEventDto;

pub(crate) type AppService = JunbanService<SqliteRepository, BroadcastEventSink>;

// Hard cap: bearer holders are untrusted for availability. Not configurable yet.
pub const MAX_SSE_CONNECTIONS: usize = 64;

pub struct SseConnectionPermit {
    connections: Arc<AtomicUsize>,
}

impl SseConnectionPermit {
    pub fn try_acquire(connections: &Arc<AtomicUsize>) -> Option<Self> {
        let mut current = connections.load(Ordering::SeqCst);
        loop {
            if current >= MAX_SSE_CONNECTIONS {
                return None;
            }
            match connections.compare_exchange_weak(
                current,
                current + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => {
                    return Some(Self {
                        connections: Arc::clone(connections),
                    });
                }
                Err(observed) => current = observed,
            }
        }
    }
}

impl Drop for SseConnectionPermit {
    fn drop(&mut self) {
        self.connections.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct ForwarderGuard {
    active: Arc<AtomicUsize>,
}

impl ForwarderGuard {
    pub fn enter(active: Arc<AtomicUsize>) -> Self {
        active.fetch_add(1, Ordering::SeqCst);
        Self { active }
    }
}

impl Drop for ForwarderGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Captured while authenticating, never looked up after asynchronous stream setup.
#[derive(Clone)]
pub(crate) struct StreamAuthority {
    session: CancellationToken,
    credential: CancellationToken,
    expires: Option<StreamExpiry>,
}

#[derive(Clone, Copy)]
struct StreamExpiry {
    at: Timestamp,
    start: tokio::time::Instant,
    lifetime: Duration,
}

impl StreamExpiry {
    fn remaining(self) -> Duration {
        let civil =
            Duration::try_from(Timestamp::now().duration_until(self.at)).unwrap_or_default();
        civil.min(self.lifetime.saturating_sub(self.start.elapsed()))
    }
}

impl StreamAuthority {
    pub(crate) fn new(
        session: CancellationToken,
        credential: CancellationToken,
        expires_at: Option<Timestamp>,
    ) -> Self {
        let expires = expires_at.map(|at| StreamExpiry {
            at,
            start: tokio::time::Instant::now(),
            lifetime: Duration::try_from(Timestamp::now().duration_until(at)).unwrap_or_default(),
        });
        Self {
            session,
            credential,
            expires,
        }
    }

    fn expired(&self) -> bool {
        self.expires
            .is_some_and(|expiry| expiry.remaining().is_zero())
    }

    fn invalid(&self) -> bool {
        self.session.is_cancelled() || self.credential.is_cancelled() || self.expired()
    }

    pub(crate) async fn until_cancelled<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        if self.invalid() {
            return None;
        }
        let expiry = async {
            let Some(expiry) = self.expires else {
                return pending::<()>().await;
            };
            loop {
                let remaining = expiry.remaining();
                if remaining.is_zero() {
                    return;
                }
                // Only expiring streams recheck civil-time jumps while idle.
                // Never add a potentially centuries-distant date to Instant.
                tokio::time::sleep(remaining.min(Duration::from_secs(60))).await;
            }
        };
        tokio::select! {
            biased;
            () = self.session.cancelled() => None,
            () = self.credential.cancelled() => None,
            () = expiry => None,
            output = work => Some(output),
        }
    }

    pub(crate) fn bind(
        self,
        receiver: mpsc::Receiver<Result<SseEvent, Infallible>>,
        permit: SseConnectionPermit,
    ) -> ChannelStream {
        ChannelStream {
            receiver,
            authority: self,
            _permit: permit,
        }
    }
}

pub(crate) struct ChannelStream {
    receiver: mpsc::Receiver<Result<SseEvent, Infallible>>,
    authority: StreamAuthority,
    _permit: SseConnectionPermit,
}

impl Stream for ChannelStream {
    type Item = Result<SseEvent, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        // The forwarder may already have queued sensitive events. Never drain
        // that queue on behalf of an invalid generation, even on a ready read.
        if self.authority.invalid() {
            return Poll::Ready(None);
        }
        self.receiver.poll_recv(context)
    }
}

pub fn resync_required_event(latest_revision: u64) -> CommittedEvent {
    CommittedEvent {
        revision: latest_revision,
        operation_id: OperationId::parse(&Uuid::nil().to_string())
            .expect("nil UUID is a valid operation id"),
        event_type: EventType::new(EventType::SYNC_RESYNC_REQUIRED),
        occurred_at: Timestamp::now(),
        primary: None,
        snapshot: None,
        affected: AffectedIds::default(),
        resync: ResyncScope::BOTH,
    }
}

pub fn open_sse_stream(
    service: AppService,
    live: broadcast::Receiver<CommittedEvent>,
    catch_up: EventCatchUp,
    since: u64,
    authority: StreamAuthority,
    permit: SseConnectionPermit,
    active_forwarders: Arc<AtomicUsize>,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    authorized_sse(32, authority, permit, active_forwarders, move |sender| {
        forward_events(service, live, catch_up, since, sender)
    })
}

/// One counted task per response, including cancellation while blocked on storage
/// or a full queue. Dropping the response closes the receiver and wakes that task.
pub(crate) fn authorized_sse<F: Future<Output = ()> + Send + 'static>(
    capacity: usize,
    authority: StreamAuthority,
    permit: SseConnectionPermit,
    active_forwarders: Arc<AtomicUsize>,
    forward: impl FnOnce(mpsc::Sender<Result<SseEvent, Infallible>>) -> F,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let (sender, stream_receiver) = mpsc::channel(capacity);
    let lifetime = authority.clone();
    let work = forward(sender.clone());
    let forwarder_guard = ForwarderGuard::enter(active_forwarders);
    tokio::spawn(async move {
        let _forwarder_guard = forwarder_guard;
        tokio::select! {
            biased;
            () = sender.closed() => {}
            _ = lifetime.until_cancelled(work) => {}
        }
    });

    Sse::new(authority.bind(stream_receiver, permit)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keepalive"),
    )
}

pub(crate) async fn forward_events(
    service: AppService,
    mut live: broadcast::Receiver<CommittedEvent>,
    catch_up: EventCatchUp,
    since: u64,
    sender: mpsc::Sender<Result<SseEvent, Infallible>>,
) {
    let mut last_sent = since;
    if !forward_catch_up(&service, catch_up, &sender, &mut last_sent).await {
        return;
    }
    loop {
        match live.recv().await {
            Ok(event) if event.revision <= last_sent.saturating_add(1) => {
                if !send_event(&sender, event, &mut last_sent).await {
                    return;
                }
            }
            // A live high-water mark is not proof that every earlier event
            // arrived. Recover both forward gaps and explicit transport lag.
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {
                let Ok(page) = service.list_events(last_sent).await else {
                    return;
                };
                if !forward_catch_up(&service, page, &sender, &mut last_sent).await {
                    return;
                }
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

async fn forward_catch_up(
    service: &AppService,
    mut catch_up: EventCatchUp,
    sender: &mpsc::Sender<Result<SseEvent, Infallible>>,
    last_sent: &mut u64,
) -> bool {
    loop {
        match catch_up {
            EventCatchUp::ResyncRequired { latest_revision } => {
                return send_event(sender, resync_required_event(latest_revision), last_sent).await;
            }
            EventCatchUp::Page {
                events, has_more, ..
            } => {
                let previous_revision = *last_sent;
                for event in events {
                    if !send_event(sender, event, last_sent).await {
                        return false;
                    }
                }
                if !has_more {
                    return true;
                }
                if *last_sent == previous_revision {
                    return false;
                }
                let Ok(next) = service.list_events(*last_sent).await else {
                    return false;
                };
                catch_up = next;
            }
        }
    }
}

/// Serialize and enqueue one event. Duplicate revisions are suppressed.
pub async fn send_event(
    sender: &mpsc::Sender<Result<SseEvent, Infallible>>,
    event: CommittedEvent,
    last_sent: &mut u64,
) -> bool {
    if event.revision <= *last_sent {
        return true;
    }
    // Full CommittedEvent envelope; never aggregate retained history.
    let event = CommittedEventDto::from(event);
    let Ok(data) = serde_json::to_string(&event) else {
        return false;
    };
    let message = Ok(SseEvent::default()
        .id(event.revision.to_string())
        .event(event.event_type.as_str())
        .data(data));
    if sender.send(message).await.is_err() {
        return false;
    }
    *last_sent = event.revision;
    true
}
