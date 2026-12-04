//! The elected browser tab follows all three sources through one authorized response.
//! Other tabs read one retained page and process-local control cursors, never waiting
//! on a future publish or trusting the elected tab's credentials or checkpoint.

use crate::{
    ServerState,
    authz::Principal,
    reminder_wake,
    sse::{self, SseConnectionPermit, StreamAuthority},
};
use axum::{
    http::HeaderValue,
    response::{IntoResponse, Response},
};
use junban_app::{CommittedEvent, EventCatchUp};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Delivery {
    Live,
    Snapshot,
}

#[cfg(feature = "plugin-sdk")]
const PLUGIN_EVENT: &str = "plugin_contributions_changed";

pub(super) fn open(
    state: &ServerState,
    delivery: Delivery,
    principal: &Principal,
    events: broadcast::Receiver<CommittedEvent>,
    catch_up: EventCatchUp,
    since: u64,
    admission: (StreamAuthority, SseConnectionPermit),
) -> Response {
    let (authority, permit) = admission;
    #[cfg(feature = "plugin-sdk")]
    let plugins = state.plugins_allowed && principal.is_operator();
    let reminders = state.reminder_wakes.clone();
    let forwarders = state.active_forwarders.clone();
    let mut response = match delivery {
        Delivery::Live => {
            let service = state.service.clone();
            let wakes = reminders.subscribe();
            #[cfg(feature = "plugin-sdk")]
            let changes = plugins.then(|| state.plugin_runtime.subscribe_contribution_changes());
            sse::authorized_sse(32, authority, permit, forwarders, move |tx| async move {
                let contributions = async {
                    #[cfg(feature = "plugin-sdk")]
                    if let Some(changes) = changes {
                        return super::forward_contribution_changes(
                            changes,
                            tx.clone(),
                            Some(PLUGIN_EVENT),
                        )
                        .await;
                    }
                    std::future::pending::<()>().await;
                };
                tokio::select! {
                    () = sse::forward_events(service, events, catch_up, since, tx.clone()) => {},
                    () = reminder_wake::forward_reminder_wakes(reminders, wakes, tx.clone()) => {},
                    () = contributions => {},
                }
            })
            .into_response()
        }
        Delivery::Snapshot => {
            let EventCatchUp::Page {
                events, has_more, ..
            } = catch_up
            else {
                unreachable!("reset handled before opening response")
            };
            let wake = reminders.snapshot_wake();
            #[cfg(feature = "plugin-sdk")]
            let plugin_sequence = plugins.then(|| state.plugin_runtime.contribution_sequence());
            let mut response =
                sse::authorized_sse(32, authority, permit, forwarders, move |tx| async move {
                    if !reminder_wake::send_reminder_wake(&tx, &wake).await {
                        return;
                    }
                    #[cfg(feature = "plugin-sdk")]
                    if let Some(sequence) = plugin_sequence {
                        let reset = axum::response::sse::Event::default()
                            .event(PLUGIN_EVENT)
                            .id(sequence.to_string())
                            .data(r#"{"plugin_id":null}"#);
                        if tx.send(Ok(reset)).await.is_err() {
                            return;
                        }
                    }
                    let mut revision = since;
                    for event in events {
                        if !sse::send_event(&tx, event, &mut revision).await {
                            return;
                        }
                    }
                })
                .into_response();
            response.headers_mut().insert(
                "x-junban-page",
                HeaderValue::from_static(if has_more { "more" } else { "end" }),
            );
            response
        }
    };
    #[cfg(not(feature = "plugin-sdk"))]
    let _ = principal;
    // Control counters restart at zero even when the durable event epoch is unchanged.
    response.headers_mut().insert(
        "x-junban-instance",
        HeaderValue::from_str(state.instance_id()).expect("generated instance ID"),
    );
    response
}
