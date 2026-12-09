//! Live committed-event feed with catch-up, reconnect, and reset semantics.
//!
//! This mirrors the web client's event subscription: sample the owner's event history,
//! stream every committed change after that point in order, reopen from the last applied
//! revision after a drop, and ask the caller to reload whenever changes may have been missed.

use std::time::Duration;

use junban_server::{CommittedEventDto, ResyncScopeDto, SyncStateResponse};
use serde::Deserialize;
use tokio::time::{Instant, sleep_until, timeout};
use uuid::Uuid;

use crate::{CliError, Session};

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);
/// The owner sends a keepalive comment every 15 seconds; three missed ones mean a dead link.
const SILENCE_LIMIT: Duration = Duration::from_secs(45);
/// A single event is a few kilobytes; a larger unterminated frame is not a Junban stream.
const FRAME_LIMIT: usize = 4 * 1024 * 1024;
const RESYNC_REQUIRED: &str = "sync.resync_required";

/// Why the caller must reload instead of applying individual changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResyncReason {
    /// The feed (re)started from a fresh sample of the owner's history.
    StreamStarted,
    /// The owner no longer had the history after the last applied change.
    ResetRequired,
    /// The owner dropped changes for this listener.
    ResyncRequired,
    /// A change this client cannot read; reload what it names.
    UnreadableEvent,
}

#[derive(Debug)]
pub enum LiveUpdate {
    /// The stream is open; changes after the checkpoint now arrive in order.
    Connected,
    /// The next committed change, exactly one revision after the previous one.
    Event(Box<CommittedEventDto>),
    /// Changes up to `revision` may have been missed: reload what `scope` names.
    Resync {
        scope: ResyncScopeDto,
        revision: u64,
        reason: ResyncReason,
        /// The owner's history was replaced (for example by a restore); nothing
        /// written before it can be undone or replayed.
        history_replaced: bool,
    },
    /// The stream dropped; it reopens on its own after `retry_in`.
    Disconnected { retry_in: Duration },
    /// The stream will not recover without [`LiveEvents::restart`].
    Stopped(CliError),
}

/// Committed-event feed state. Every await in [`LiveEvents::next`] is cancel-safe: the
/// feed resumes from its stored phase, so callers may race it against other work.
pub struct LiveEvents {
    phase: Phase,
    /// History identity and the last applied revision.
    checkpoint: Option<(Uuid, u64)>,
    reset_attempted: bool,
    connected: bool,
    retry: Duration,
}

enum Phase {
    Sample(ResyncReason),
    Open,
    Reading(Box<Stream>),
    Wait { until: Instant, then: Box<Phase> },
    Stopped,
}

struct Stream {
    response: reqwest::Response,
    opened: Instant,
    frames: FrameReader,
}

/// Server-sent event frames from a byte stream that may split them anywhere.
#[derive(Default)]
struct FrameReader {
    /// Bytes after the last complete line.
    line: Vec<u8>,
    frame: Frame,
}

#[derive(Default)]
struct Frame {
    id: String,
    data: String,
}

impl Default for LiveEvents {
    fn default() -> Self {
        Self::new()
    }
}

impl LiveEvents {
    #[must_use]
    pub fn new() -> Self {
        Self {
            phase: Phase::Sample(ResyncReason::StreamStarted),
            checkpoint: None,
            reset_attempted: false,
            connected: false,
            retry: FIRST_RETRY,
        }
    }

    /// The owner history this feed follows, once sampled. Writes may carry it so an
    /// owner whose history was replaced refuses them instead of applying them twice.
    #[must_use]
    pub fn event_epoch(&self) -> Option<Uuid> {
        self.checkpoint.map(|(epoch, _)| epoch)
    }

    #[must_use]
    pub fn is_stopped(&self) -> bool {
        matches!(self.phase, Phase::Stopped)
    }

    /// Resume a stopped feed from a fresh sample.
    pub fn restart(&mut self) {
        if self.is_stopped() {
            self.reset_attempted = false;
            self.retry = FIRST_RETRY;
            self.phase = Phase::Sample(ResyncReason::StreamStarted);
        }
    }

    /// Wait for the next update. A stopped feed never completes.
    pub async fn next(&mut self, session: &mut Session) -> LiveUpdate {
        loop {
            match &mut self.phase {
                Phase::Stopped => std::future::pending::<()>().await,
                Phase::Wait { until, then } => {
                    sleep_until(*until).await;
                    let then = std::mem::replace(then.as_mut(), Phase::Open);
                    self.phase = then;
                }
                Phase::Sample(reason) => {
                    let reason = *reason;
                    match session
                        .get_json_authenticated::<SyncStateResponse>("/api/v1/sync-state")
                        .await
                    {
                        Ok(sync) => {
                            let Ok(epoch) = Uuid::parse_str(&sync.event_epoch) else {
                                return self.stop(protocol("Event history identity is invalid."));
                            };
                            let history_replaced =
                                self.checkpoint.is_some_and(|(known, _)| known != epoch);
                            self.checkpoint = Some((epoch, sync.revision));
                            self.phase = Phase::Open;
                            return LiveUpdate::Resync {
                                scope: everything(),
                                revision: sync.revision,
                                reason,
                                history_replaced,
                            };
                        }
                        Err(error @ CliError::Auth { .. }) => return self.stop(error),
                        Err(_) if self.reset_attempted => {
                            return self.stop(protocol("Event stream reset could not converge."));
                        }
                        Err(_) => return self.retry_later(Phase::Sample(reason)),
                    }
                }
                Phase::Open => {
                    let (epoch, since) = self.checkpoint.expect("sampled before opening");
                    let response = match session.open_events(&epoch, since).await {
                        Ok(response) => response,
                        Err(error @ CliError::Auth { .. }) => return self.stop(error),
                        Err(_) => return self.retry_later(Phase::Open),
                    };
                    let status = response.status().as_u16();
                    let is_stream = response
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|value| value.to_str().ok())
                        .is_some_and(|value| value.starts_with("text/event-stream"));
                    match status {
                        200 if is_stream => {
                            self.reset_attempted = false;
                            self.phase = Phase::Reading(Box::new(Stream {
                                response,
                                opened: Instant::now(),
                                frames: FrameReader::default(),
                            }));
                            if !self.connected {
                                self.connected = true;
                                return LiveUpdate::Connected;
                            }
                        }
                        401 | 403 => {
                            return self.stop(CliError::auth(
                                "auth_failed",
                                "Event stream authentication failed.",
                            ));
                        }
                        409 if self.reset_attempted => {
                            return self.stop(protocol("Event stream reset could not converge."));
                        }
                        409 => {
                            self.reset_attempted = true;
                            self.phase = Phase::Sample(ResyncReason::ResetRequired);
                        }
                        408 | 429 | 500.. => return self.retry_later(Phase::Open),
                        _ => {
                            return self
                                .stop(protocol("Event stream returned an invalid response."));
                        }
                    }
                }
                Phase::Reading(stream) => {
                    match stream.frames.next_frame() {
                        Ok(Some(frame)) => match self.apply(&frame) {
                            Some(update) => return update,
                            None => continue,
                        },
                        Ok(None) => {}
                        Err(error) => return self.stop(error),
                    }
                    match timeout(SILENCE_LIMIT, stream.response.chunk()).await {
                        Ok(Ok(Some(bytes))) => stream.frames.line.extend_from_slice(&bytes),
                        Ok(Ok(None) | Err(_)) | Err(_) => {
                            if stream.opened.elapsed() > LAST_RETRY {
                                self.retry = FIRST_RETRY;
                            }
                            return self.retry_later(Phase::Open);
                        }
                    }
                }
            }
        }
    }

    fn apply(&mut self, frame: &Frame) -> Option<LiveUpdate> {
        let event = match serde_json::from_str::<CommittedEventDto>(&frame.data) {
            Ok(event) => Ok(event),
            // A newer owner may extend the payload; its envelope still orders it.
            Err(_) => match serde_json::from_str::<Envelope>(&frame.data) {
                Ok(envelope) => Err(envelope),
                Err(_) => {
                    return Some(self.stop(protocol("Event stream contained an invalid event.")));
                }
            },
        };
        let revision = match &event {
            Ok(event) => event.revision,
            Err(envelope) => envelope.revision,
        };
        if !frame.id.is_empty() && frame.id != revision.to_string() {
            return Some(self.stop(protocol("Event stream contained an invalid event.")));
        }
        let (epoch, applied) = self.checkpoint.expect("sampled before reading");
        let marker = match &event {
            Ok(event) => event.event_type == RESYNC_REQUIRED,
            Err(envelope) => envelope.event_type == RESYNC_REQUIRED,
        };
        if revision < applied || (!marker && revision == applied) {
            return None;
        }
        let update = if marker {
            LiveUpdate::Resync {
                scope: everything(),
                revision,
                reason: ResyncReason::ResyncRequired,
                history_replaced: false,
            }
        } else if revision != applied + 1 {
            // Reopen from the checkpoint; the owner's retained log fills the gap.
            return Some(self.retry_later(Phase::Open));
        } else {
            match event {
                Ok(event) => LiveUpdate::Event(Box::new(event)),
                Err(envelope) => LiveUpdate::Resync {
                    scope: envelope
                        .resync
                        .filter(|scope| scope.tasks || scope.catalog || scope.settings)
                        .unwrap_or_else(everything),
                    revision,
                    reason: ResyncReason::UnreadableEvent,
                    history_replaced: false,
                },
            }
        };
        self.checkpoint = Some((epoch, revision));
        self.retry = FIRST_RETRY;
        Some(update)
    }

    fn stop(&mut self, error: CliError) -> LiveUpdate {
        self.phase = Phase::Stopped;
        self.connected = false;
        LiveUpdate::Stopped(error)
    }

    /// Wait out the current backoff, then continue with `then`. The checkpoint is kept,
    /// so reopening catches up on everything committed meanwhile.
    fn retry_later(&mut self, then: Phase) -> LiveUpdate {
        self.connected = false;
        let retry_in = self.retry;
        self.retry = (self.retry * 2).min(LAST_RETRY);
        self.phase = Phase::Wait {
            until: Instant::now() + retry_in,
            then: Box::new(then),
        };
        LiveUpdate::Disconnected { retry_in }
    }
}

/// The ordering fields every committed event keeps, whatever else it carries.
#[derive(Deserialize)]
struct Envelope {
    revision: u64,
    event_type: String,
    #[serde(default)]
    resync: Option<ResyncScopeDto>,
}

impl FrameReader {
    /// The next complete frame already buffered, without reading more bytes.
    fn next_frame(&mut self) -> Result<Option<Frame>, CliError> {
        while let Some(end) = self.line.iter().position(|byte| *byte == b'\n') {
            let mut line: Vec<u8> = self.line.drain(..=end).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8(line)
                .map_err(|_| protocol("Event stream contained invalid text."))?;
            if line.is_empty() {
                if !self.frame.data.is_empty() {
                    return Ok(Some(std::mem::take(&mut self.frame)));
                }
                self.frame = Frame::default();
            } else if let Some(id) = line.strip_prefix("id:") {
                id.trim().clone_into(&mut self.frame.id);
            } else if let Some(data) = line.strip_prefix("data:") {
                let data = data.strip_prefix(' ').unwrap_or(data);
                if !self.frame.data.is_empty() {
                    self.frame.data.push('\n');
                }
                self.frame.data.push_str(data);
            }
            // `event:` names repeat the payload's type, and `:` lines are keepalives.
        }
        if self.line.len() + self.frame.data.len() > FRAME_LIMIT {
            return Err(protocol("Event stream frame is too large."));
        }
        Ok(None)
    }
}

fn everything() -> ResyncScopeDto {
    ResyncScopeDto {
        tasks: true,
        catalog: true,
        settings: true,
        plugins: true,
    }
}

fn protocol(message: &'static str) -> CliError {
    CliError::runtime("event_stream_protocol", message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reader(chunks: &[&str]) -> Vec<Frame> {
        let mut reader = FrameReader::default();
        let mut frames = Vec::new();
        for chunk in chunks {
            reader.line.extend_from_slice(chunk.as_bytes());
            while let Some(frame) = reader.next_frame().unwrap() {
                frames.push(frame);
            }
        }
        frames
    }

    #[test]
    fn frames_survive_any_split_and_skip_keepalives() {
        let text = ": keepalive\n\nid: 4\r\nevent: task.created\r\ndata: {\"a\":\r\ndata: 1}\r\n\r\nid:5\ndata:{}\n\n";
        for split in 0..text.len() {
            let frames = reader(&[&text[..split], &text[split..]]);
            let frames: Vec<(&str, &str)> = frames
                .iter()
                .map(|frame| (frame.id.as_str(), frame.data.as_str()))
                .collect();
            assert_eq!(
                frames,
                [("4", "{\"a\":\n1}"), ("5", "{}")],
                "split at {split}"
            );
        }
    }

    fn following(applied: u64) -> LiveEvents {
        let mut live = LiveEvents::new();
        live.checkpoint = Some((Uuid::nil(), applied));
        live.connected = true;
        live.phase = Phase::Open;
        live
    }

    fn event(revision: u64, event_type: &str) -> Frame {
        let data = serde_json::json!({
            "revision": revision,
            "operation_id": Uuid::nil(),
            "event_type": event_type,
            "occurred_at": "2026-01-01T00:00:00Z",
            "affected": {"task_ids": [Uuid::nil()]},
            "resync": {"tasks": false, "catalog": false, "settings": false}
        });
        Frame {
            id: revision.to_string(),
            data: data.to_string(),
        }
    }

    #[test]
    fn events_apply_once_and_in_order() {
        let mut live = following(4);
        assert!(live.apply(&event(4, "task.updated")).is_none());
        assert!(matches!(
            live.apply(&event(5, "task.updated")),
            Some(LiveUpdate::Event(event)) if event.revision == 5
        ));
        assert_eq!(live.checkpoint, Some((Uuid::nil(), 5)));
        assert!(live.apply(&event(5, "task.updated")).is_none());
    }

    #[test]
    fn a_gap_reopens_from_the_last_applied_change() {
        let mut live = following(4);
        assert!(matches!(
            live.apply(&event(7, "task.updated")),
            Some(LiveUpdate::Disconnected { .. })
        ));
        assert_eq!(live.checkpoint, Some((Uuid::nil(), 4)));
        assert!(matches!(&live.phase, Phase::Wait { then, .. } if matches!(**then, Phase::Open)));
    }

    #[test]
    fn dropped_or_unreadable_changes_ask_for_a_reload() {
        let mut live = following(4);
        assert!(matches!(
            live.apply(&event(4, RESYNC_REQUIRED)),
            Some(LiveUpdate::Resync {
                reason: ResyncReason::ResyncRequired,
                revision: 4,
                ..
            })
        ));
        // A newer owner's payload this client cannot decode still has an ordered envelope.
        let newer = Frame {
            id: "5".into(),
            data: r#"{"revision":5,"event_type":"task.archived","snapshot":{"resource_type":"archive"},"resync":{"tasks":true,"catalog":false,"settings":false}}"#.into(),
        };
        assert!(matches!(
            live.apply(&newer),
            Some(LiveUpdate::Resync { reason: ResyncReason::UnreadableEvent, ref scope, .. })
                if scope.tasks && !scope.catalog
        ));
        assert_eq!(live.checkpoint, Some((Uuid::nil(), 5)));
    }

    #[test]
    fn malformed_frames_stop_the_feed() {
        for frame in [
            Frame {
                id: "5".into(),
                data: "not json".into(),
            },
            Frame {
                id: "6".into(),
                data: event(5, "task.updated").data,
            },
        ] {
            let mut live = following(4);
            assert!(matches!(live.apply(&frame), Some(LiveUpdate::Stopped(_))));
            assert!(live.is_stopped());
        }
    }
}
