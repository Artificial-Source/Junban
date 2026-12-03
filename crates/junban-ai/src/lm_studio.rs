//! Explicit native LM Studio operations. Never start a server or download a model.

use std::time::Duration;

use reqwest::RequestBuilder;
use serde::Deserialize;
use serde_json::json;

use crate::discovery::read_success_body_bounded;
use crate::transport::await_response_headers;
use crate::{
    DiscoveredModel, MAX_DISCOVERED_MODELS, ModelId, OriginClass, ProviderEndpoint, ProviderError,
    ProviderPreset, ProviderRuntime, RunCancel, validate_base_url,
};

#[derive(Deserialize)]
struct InstalledModels {
    models: Vec<InstalledModel>,
}
#[derive(Deserialize)]
struct InstalledModel {
    key: String,
    #[serde(rename = "type")]
    kind: String,
    display_name: Option<String>,
    loaded_instances: Vec<Instance>,
}
#[derive(Deserialize)]
struct Instance {
    id: String,
}

fn models_url(endpoint: &ProviderEndpoint) -> Result<String, ProviderError> {
    if endpoint.descriptor.preset != ProviderPreset::LmStudio || endpoint.credential.is_some() {
        return Err(ProviderError::invalid(
            "provider",
            "requires local LM Studio",
        ));
    }
    let base = validate_base_url(&endpoint.base_url, OriginClass::Loopback)?;
    let prefix = base.strip_suffix("/v1").unwrap_or(&base);
    Ok(format!("{prefix}/api/v1/models"))
}

async fn native_json<T: serde::de::DeserializeOwned>(
    request: RequestBuilder,
    run: &RunCancel,
) -> Result<T, ProviderError> {
    run.check_live()?;
    let response = await_response_headers(request.send(), run, None).await?;
    if !response.status().is_success() {
        return Err(ProviderError::stream("LM Studio refused the request"));
    }
    let body = read_success_body_bounded(response, run).await?;
    run.check_live()?;
    serde_json::from_str(&body).map_err(|_| ProviderError::stream("invalid LM Studio response"))
}

pub(crate) async fn discover(
    factory: &crate::ProviderHttpFactory,
    endpoint: &ProviderEndpoint,
    run: &RunCancel,
) -> Result<Vec<DiscoveredModel>, ProviderError> {
    let url = models_url(endpoint)?;
    let list: InstalledModels = native_json(factory.client()?.get(url), run).await?;
    Ok(list
        .models
        .into_iter()
        .filter(|m| m.kind == "llm")
        .filter_map(|m| {
            Some(DiscoveredModel {
                id: ModelId::new(m.key).ok()?,
                display_name: m.display_name,
                capabilities: endpoint.descriptor.capabilities.clone(),
            })
        })
        .take(MAX_DISCOVERED_MODELS)
        .collect())
}

impl ProviderRuntime {
    /// Change one installed model. Unload uses the actual instance ID, never a guessed key.
    pub async fn set_lm_studio_loaded(
        &self,
        endpoint: &ProviderEndpoint,
        model: &ModelId,
        load: bool,
        run: &RunCancel,
    ) -> Result<(), ProviderError> {
        let url = models_url(endpoint)?;
        let client = self.factory().client()?;
        let list: InstalledModels = native_json(client.get(&url), run).await?;
        let installed = list
            .models
            .iter()
            .find(|m| m.kind == "llm" && m.key == model.as_str())
            .ok_or_else(|| ProviderError::invalid("model", "model is not installed"))?;
        let (path, body) = match (load, installed.loaded_instances.as_slice()) {
            (true, []) => ("load", json!({"model": model.as_str()})),
            (false, [instance]) => (
                "unload",
                json!({"instance_id": ModelId::new(instance.id.as_str())?.as_str()}),
            ),
            (false, []) | (true, [_, ..]) => return Ok(()),
            (false, _) => {
                return Err(ProviderError::invalid(
                    "model",
                    "select the instance in LM Studio",
                ));
            }
        };
        // Exactly one effectful request, even if LM Studio accepts it and then disconnects.
        let mut request = client.post(format!("{url}/{path}")).json(&body);
        if load {
            request = request.timeout(Duration::from_secs(120));
        }
        let reply: serde_json::Value = native_json(request, run).await?;
        let id = reply["instance_id"].as_str().filter(|id| !id.is_empty());
        if id.is_none()
            || (load && reply["status"] != "loaded")
            || (!load && reply["instance_id"] != body["instance_id"])
        {
            return Err(ProviderError::stream(
                "LM Studio did not confirm the action",
            ));
        }
        Ok(())
    }
}
