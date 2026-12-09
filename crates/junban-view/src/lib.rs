//! Today and Quick Capture state for native windows, with no toolkit dependency.
//!
//! A window sends [`Intent`]s and applies the [`Update`]s it receives. [`run`] owns the
//! conversation with the Junban owner: it loads Today, saves changes exactly once, follows
//! the owner's live change stream, and reports per-change progress, so a window never
//! needs a global busy state or a whole-list refresh.

mod rows;
mod store;
#[cfg(test)]
#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;
#[cfg(test)]
mod tests;

use junban_cli::{CliError, LiveEvents, LiveUpdate, Session};
use junban_server::TaskListResponse;
use tokio::sync::mpsc::UnboundedReceiver;

pub use rows::{Chip, Row, RowChange};
pub use store::{CaptureState, Intent, Update};

use store::{Effect, Reply, Store};

const PAGE_SIZE: usize = 100;

/// Serve one window until it sends [`Intent::Quit`] or drops its sender. Every batch of
/// updates is passed to `emit` at once, so a window can apply it in a single UI turn.
pub async fn run(
    session: &mut Session,
    intents: UnboundedReceiver<Intent>,
    emit: impl FnMut(Vec<Update>),
) {
    drive(session, intents, emit, |reply| reply).await;
}

enum Next {
    Intent(Option<Intent>),
    Live(LiveUpdate),
}

/// [`run`], with each owner reply passed through `deliver` first so tests can lose one.
async fn drive(
    session: &mut Session,
    mut intents: UnboundedReceiver<Intent>,
    mut emit: impl FnMut(Vec<Update>),
    mut deliver: impl FnMut(Reply) -> Reply,
) {
    let mut store = Store::new();
    let mut live = LiveEvents::new();
    let mut open = true;
    loop {
        flush(&mut store, &mut emit);
        if store.finished() {
            return;
        }
        if let Some(effect) = store.next_effect() {
            // One request at a time, but intents keep arriving so their progress shows at once.
            let mut work = std::pin::pin!(perform(session, effect));
            let reply = loop {
                tokio::select! {
                    reply = &mut work => break reply,
                    intent = intents.recv(), if open => {
                        accept(&mut store, &mut live, intent, &mut open);
                        flush(&mut store, &mut emit);
                    }
                }
            };
            store.reply(deliver(reply));
            continue;
        }
        // Idle: wait for the person or the owner. Both waits resume safely when dropped.
        let next = tokio::select! {
            intent = intents.recv(), if open => Next::Intent(intent),
            update = live.next(session) => Next::Live(update),
        };
        match next {
            Next::Intent(intent) => accept(&mut store, &mut live, intent, &mut open),
            Next::Live(update) => store.live(update, live.event_epoch()),
        }
    }
}

fn accept(store: &mut Store, live: &mut LiveEvents, intent: Option<Intent>, open: &mut bool) {
    let intent = intent.unwrap_or_else(|| {
        *open = false;
        Intent::Quit
    });
    if intent == Intent::Refresh {
        live.restart();
    }
    store.intent(intent);
}

fn flush(store: &mut Store, emit: &mut impl FnMut(Vec<Update>)) {
    let updates = store.take_updates();
    if !updates.is_empty() {
        emit(updates);
    }
}

async fn perform(session: &mut Session, effect: Effect) -> Reply {
    match effect {
        Effect::Write(write) => Reply::Wrote(session.write_exact(&write).await),
        Effect::Catalog => Reply::Catalog(session.get_resource("/api/v1/catalog").await),
        Effect::Load { pages } => Reply::Loaded(load(session, pages).await),
    }
}

/// Load the first `pages` pages of pending Today tasks. Pages are only comparable within
/// one day, so a date change while paging starts over with the first page.
async fn load(session: &mut Session, pages: usize) -> Result<Vec<TaskListResponse>, CliError> {
    let mut wanted = pages;
    let mut loaded: Vec<TaskListResponse> = Vec::with_capacity(pages);
    loop {
        let cursor = loaded.last().and_then(|page| page.next_cursor.as_deref());
        let page: TaskListResponse = session.get_resource(&today_path(cursor)).await?;
        if loaded
            .first()
            .is_some_and(|first| first.as_of_date != page.as_of_date)
        {
            loaded.clear();
            wanted = 1;
            continue;
        }
        let last = page.next_cursor.is_none();
        loaded.push(page);
        if last || loaded.len() >= wanted {
            return Ok(loaded);
        }
    }
}

fn today_path(cursor: Option<&str>) -> String {
    let mut path = format!("/api/v1/tasks?view=today&status=pending&limit={PAGE_SIZE}");
    if let Some(cursor) = cursor {
        path.push_str("&cursor=");
        path.extend(url::form_urlencoded::byte_serialize(cursor.as_bytes()));
    }
    path
}
