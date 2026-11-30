//! Gemini `generateContent` / `streamGenerateContent?alt=sse` wire adapter.

use serde_json::{Value, json};

use crate::error::ProviderError;
use crate::request::{ChatRole, ProviderChatRequest, ToolSpec};
use crate::url_policy::join_base_path;

pub fn gemini_stream_url(base: &str, model: &str) -> Result<String, ProviderError> {
    let model = normalize_model_path(model);
    // alt=sse is a fixed non-credential query required by the streaming contract.
    let path = format!("{model}:streamGenerateContent");
    let url = join_base_path(base, &path)?;
    Ok(format!("{url}?alt=sse"))
}

pub fn gemini_unary_url(base: &str, model: &str) -> Result<String, ProviderError> {
    let model = normalize_model_path(model);
    let path = format!("{model}:generateContent");
    join_base_path(base, &path)
}

fn normalize_model_path(model: &str) -> String {
    if model.starts_with("models/") {
        model.to_owned()
    } else {
        format!("models/{model}")
    }
}

pub fn build_gemini_body(request: &ProviderChatRequest) -> Result<Value, ProviderError> {
    let mut system_instruction = None;
    let mut contents = Vec::new();
    let mut messages = request.messages.iter();
    while let Some(message) = messages.next() {
        match message.role {
            ChatRole::System => {
                system_instruction = Some(json!({
                    "parts": [{ "text": message.content }],
                }));
            }
            ChatRole::User => {
                contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": message.content }],
                }));
            }
            ChatRole::Assistant => {
                let mut parts = Vec::new();
                if !message.content.is_empty() {
                    parts.push(json!({ "text": message.content }));
                }
                for call in &message.tool_calls {
                    let args = serde_json::from_str::<Value>(&call.arguments)
                        .unwrap_or_else(|_| json!({}));
                    let mut function_call = json!({ "name": call.name, "args": args });
                    if let Some(id) = &call.provider_call_id {
                        function_call["id"] = json!(id);
                    }
                    parts.push(json!({ "functionCall": function_call }));
                }
                contents.push(json!({
                    "role": "model",
                    "parts": parts,
                }));
                if !message.tool_calls.is_empty() {
                    let mut parts = Vec::with_capacity(message.tool_calls.len());
                    for call in &message.tool_calls {
                        let result = messages
                            .next()
                            .filter(|result| {
                                result.role == ChatRole::Tool
                                    && result.tool_call_id.as_deref() == Some(call.call_id.as_str())
                            })
                            .ok_or_else(unmatched_tool_response)?;
                        let response = serde_json::from_str::<Value>(&result.content)
                            .unwrap_or_else(|_| json!({ "result": result.content }));
                        let mut function_response =
                            json!({ "name": call.name, "response": response });
                        if let Some(id) = &call.provider_call_id {
                            function_response["id"] = json!(id);
                        }
                        parts.push(json!({ "functionResponse": function_response }));
                    }
                    contents.push(json!({ "role": "user", "parts": parts }));
                }
            }
            ChatRole::Tool => return Err(unmatched_tool_response()),
        }
    }

    if contents.is_empty() {
        return Err(ProviderError::invalid(
            "messages",
            "gemini request requires at least one non-system message",
        ));
    }

    let mut body = json!({
        "contents": contents,
    });
    if let Some(system_instruction) = system_instruction {
        body["systemInstruction"] = system_instruction;
    }
    if let Some(max_tokens) = request.max_output_tokens {
        body["generationConfig"] = json!({ "maxOutputTokens": max_tokens });
    }
    if !request.tools.is_empty() {
        body["tools"] = json!([{
            "functionDeclarations": request.tools.iter().map(tool_json).collect::<Vec<_>>(),
        }]);
    }
    Ok(body)
}

fn unmatched_tool_response() -> ProviderError {
    ProviderError::invalid(
        "messages",
        "Gemini tool responses must match the preceding calls",
    )
}

fn tool_json(tool: &ToolSpec) -> Value {
    json!({
        "name": tool.name,
        "description": tool.description,
        "parameters": tool.parameters,
    })
}
