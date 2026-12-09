//! `junban status` command.

use serde::{Deserialize, Serialize};

use crate::error::CliError;
use crate::output::{self, OutputMode};
use crate::session::{Session, SessionMode};

#[derive(Deserialize)]
struct StatusPayload {
    status: String,
    instance_id: String,
    maintenance_active: bool,
    restart_required: bool,
}

/// Stable status document for human and JSON output.
#[derive(Debug, Clone, Serialize)]
pub struct StatusReport {
    pub status: String,
    pub maintenance_active: bool,
    pub restart_required: bool,
    pub mode: SessionMode,
    pub address: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub profile_dir: String,
}

/// Collect connectivity and lifecycle status without sending a bearer.
///
/// Uses a mutable session so discovered local handoff can replace ownership after a
/// definitive connect failure. Reported mode/address/instance always reflect the
/// session after any reconnect (the replacement owner), never the stale discovery target.
pub async fn collect_status(
    session: &mut Session,
    profile_dir: &std::path::Path,
) -> Result<StatusReport, CliError> {
    let health: StatusPayload = session.get_json_public("/api/v1/health").await?;
    let address = session
        .base_url()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .to_owned();
    let instance_id = session
        .instance_id()
        .map(str::to_owned)
        .or(Some(health.instance_id));
    Ok(StatusReport {
        status: health.status,
        maintenance_active: health.maintenance_active,
        restart_required: health.restart_required,
        mode: session.mode(),
        address,
        instance_id,
        profile_dir: profile_dir.display().to_string(),
    })
}

/// Render and emit status for the selected output mode.
pub fn emit_status(mode: OutputMode, report: &StatusReport) -> Result<(), CliError> {
    match mode {
        OutputMode::Json => output::write_json_success(report),
        OutputMode::Human => {
            output::write_human_line(&format!("status: {}", report.status))?;
            output::write_human_line(&format!(
                "maintenance_active: {}",
                report.maintenance_active
            ))?;
            output::write_human_line(&format!("restart_required: {}", report.restart_required))?;
            output::write_human_line(&format!("mode: {}", report.mode))?;
            output::write_human_line(&format!("address: {}", report.address))?;
            if let Some(instance_id) = &report.instance_id {
                output::write_human_line(&format!("instance_id: {instance_id}"))?;
            }
            output::write_human_line(&format!("profile: {}", report.profile_dir))?;
            Ok(())
        }
    }
}

/// Friendlier human mode labels.
impl std::fmt::Display for SessionMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Discovered => write!(f, "discovered"),
            Self::TemporaryOwner => write!(f, "temporary-owner"),
            Self::Explicit => write!(f, "explicit"),
        }
    }
}
