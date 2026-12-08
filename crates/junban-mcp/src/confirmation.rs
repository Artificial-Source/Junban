//! Ask the person, not the model, before a tool deletes.
//!
//! A tool's `confirm` word is written by the same model that chose the tool, so it
//! only catches a mistaken call. A client that supports MCP elicitation can put the
//! question to the person instead. Other clients keep the word alone.

use std::collections::BTreeMap;

use rmcp::{
    ErrorData as McpError, RoleServer,
    model::{
        ClientResult, ElicitRequest, ElicitRequestParams, ElicitResult, ElicitationAction,
        ElicitationSchema, InputRequest, InputRequiredResult, InputResponses, ProtocolVersion,
        ServerRequest,
    },
    service::RequestContext,
};
use serde::Deserialize as _;
use serde_json::Value;

/// Names the question in `inputRequests` and its answer in `inputResponses`.
const QUESTION: &str = "confirm";
/// The one checkbox the person ticks to agree.
const ALLOW: &str = "allow";
/// Enough to recognize the call without flooding the client's dialog.
const MAX_SHOWN_ARGUMENT_BYTES: usize = 400;

pub(crate) enum Answer {
    Allowed,
    Declined,
    /// The client must ask the person, then repeat the call with their answer.
    Ask(InputRequiredResult),
}

/// Whether this client can show the person a form.
pub(crate) fn client_can_ask(context: &RequestContext<RoleServer>) -> bool {
    context
        .client_capabilities()
        .and_then(|capabilities| capabilities.elicitation)
        // A capability that names no mode predates modes and means forms.
        .is_some_and(|elicitation| elicitation.form.is_some() || elicitation.url.is_none())
}

/// Describe one call so the person can recognize what they are allowing.
pub(crate) fn question(tool: &str, input: &Value) -> ElicitRequestParams {
    let mut arguments = input.to_string();
    if arguments.len() > MAX_SHOWN_ARGUMENT_BYTES {
        arguments.truncate(arguments.floor_char_boundary(MAX_SHOWN_ARGUMENT_BYTES));
        arguments.push('…');
    }
    ElicitRequestParams::FormElicitationParams {
        meta: None,
        message: format!(
            "The assistant wants to run {tool} in Junban, which deletes data. Requested: {arguments}"
        ),
        requested_schema: ElicitationSchema::builder()
            .required_bool_with(ALLOW, |allow| allow.title("Allow this change"))
            .build()
            .expect("confirmation schema is static"),
    }
}

/// Put the question to the person. Anything but an explicit yes declines.
pub(crate) async fn ask(
    context: &RequestContext<RoleServer>,
    question: ElicitRequestParams,
    responses: Option<&InputResponses>,
) -> Result<Answer, McpError> {
    let request = ElicitRequest::new(question);
    let result = if context
        .protocol_version()
        .is_some_and(|version| version >= ProtocolVersion::V_2026_07_28)
    {
        // This protocol has no server-to-client requests: the client asks and
        // repeats the call. Only the client fills `inputResponses`; the model
        // supplies just the tool name and arguments.
        let Some(response) = responses.and_then(|responses| responses.get(QUESTION)) else {
            let requests =
                BTreeMap::from([(QUESTION.to_owned(), InputRequest::Elicitation(request))]);
            return Ok(Answer::Ask(InputRequiredResult::from_input_requests(
                requests,
            )));
        };
        ElicitResult::deserialize(response)
            .map_err(|_| McpError::invalid_params("invalid confirmation response", None))?
    } else {
        match context
            .peer
            .send_request(ServerRequest::ElicitRequest(request))
            .await
        {
            Ok(ClientResult::ElicitResult(result)) => result,
            // Having promised the person a say, never run the tool without it.
            _ => return Err(McpError::internal_error("confirmation failed", None)),
        }
    };
    let allowed = result.action == ElicitationAction::Accept
        && result
            .content
            .as_ref()
            .and_then(|content| content.get(ALLOW))
            == Some(&Value::Bool(true));
    Ok(if allowed {
        Answer::Allowed
    } else {
        Answer::Declined
    })
}
