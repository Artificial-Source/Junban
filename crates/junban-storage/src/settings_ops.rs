//! Settings aggregate read/write operations.

use std::path::Path;

use jiff::Timestamp;
use junban_app::{
    AffectedIds, AiCredentialBindingTarget, AiSecretBytes, AppSettings, CommittedMutation,
    EventType, RepositoryError, ResourceRef, ResyncScope, SettingsPatch,
};
use junban_domain::{AiCredentialId, AiSecretKind, AiSecretMetadata, OperationId};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::ai_secrets::{AiSecretStore, AiSecretStoreError};
use crate::helpers::validation;
use crate::rows::storage_error;
use crate::tx::{MutationEffect, canonical_json, mutate};

const SETTINGS_KEY: &str = "settings_json";
pub(crate) const SKIPPED_BACKUP_DATE: &str = "automatic_backup_skipped_date";

pub(crate) fn automatic_backup_policy(
    connection: &Connection,
    today: jiff::civil::Date,
) -> Result<(bool, Option<jiff::civil::Date>), RepositoryError> {
    let enabled = get_settings(connection)?.automatic_backups;
    let json: Option<String> = connection
        .query_row(
            "SELECT value_json FROM app_settings WHERE key = ?1",
            [SKIPPED_BACKUP_DATE],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let day = json
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(storage_error)?;
    if day.is_some_and(|date| date < today) {
        connection
            .execute(
                "DELETE FROM app_settings WHERE key = ?1",
                [SKIPPED_BACKUP_DATE],
            )
            .map_err(storage_error)?;
        return Ok((enabled, None));
    }
    Ok((enabled, day))
}

pub(crate) struct BackupPolicyUpdate {
    pub enabled: bool,
    pub changed: bool,
}

pub(crate) fn skip_automatic_backup_on(
    connection: &Connection,
    date: jiff::civil::Date,
) -> Result<BackupPolicyUpdate, RepositoryError> {
    if !get_settings(connection)?.automatic_backups {
        return Ok(BackupPolicyUpdate {
            enabled: false,
            changed: false,
        });
    }
    // Persist the owner's intent before unlinking: a crash during a deletion must
    // not cause the next owner to recreate files the user just removed.
    let changed = connection.execute("INSERT INTO app_settings(key, value_json, updated_at) VALUES (?1, ?2, ?3)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
        WHERE value_json <> excluded.value_json",
        params![SKIPPED_BACKUP_DATE, serde_json::to_string(&date).map_err(storage_error)?, Timestamp::now().to_string()]).map_err(storage_error)?;
    Ok(BackupPolicyUpdate {
        enabled: true,
        changed: changed != 0,
    })
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Req<'a> {
    PatchSettings {
        patch: &'a SettingsPatch,
    },
    BindAiCredential {
        target: &'a str,
        kind: AiSecretKind,
        secret_verifier: Option<String>,
    },
}

pub(crate) fn get_settings(connection: &Connection) -> Result<AppSettings, RepositoryError> {
    let json: String = connection
        .query_row(
            "SELECT value_json FROM app_settings WHERE key = ?1",
            [SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or_else(|| RepositoryError::Storage("settings_json row is missing".to_owned()))?;
    let settings: AppSettings = serde_json::from_str(&json).map_err(storage_error)?;
    settings.validate().map_err(validation)?;
    Ok(settings)
}

pub(crate) struct SettingsUpdate {
    pub settings: AppSettings,
    pub backup_policy_changed: bool,
}

pub(crate) fn patch_settings(
    connection: &mut Connection,
    operation_id: OperationId,
    patch: SettingsPatch,
    now: Timestamp,
) -> Result<(CommittedMutation, Option<SettingsUpdate>), RepositoryError> {
    let request = canonical_json(&Req::PatchSettings { patch: &patch })?;
    let mut update = None;
    let mutation = mutate(connection, operation_id, request, now, |tx, _| {
        let current = get_settings(tx)?;
        let next = current.apply_patch(&patch).map_err(validation)?;
        let backup_policy_changed = current.automatic_backups != next.automatic_backups;
        if backup_policy_changed {
            tx.execute(
                "DELETE FROM app_settings WHERE key = ?1",
                [SKIPPED_BACKUP_DATE],
            )
            .map_err(storage_error)?;
        }
        let json = serde_json::to_string(&next).map_err(storage_error)?;
        let updated = tx
            .execute(
                "UPDATE app_settings SET value_json = ?1, updated_at = ?2 WHERE key = ?3",
                params![json, now.to_string(), SETTINGS_KEY],
            )
            .map_err(storage_error)?;
        if updated != 1 {
            // Fresh migrate always inserts the row; treat absence as storage corruption.
            return Err(RepositoryError::Storage(
                "settings_json row is missing".to_owned(),
            ));
        }
        update = Some(SettingsUpdate {
            settings: next,
            backup_policy_changed,
        });
        Ok(MutationEffect {
            event_type: EventType::new(EventType::SETTINGS_UPDATED),
            primary: Some(ResourceRef::settings()),
            snapshot: None,
            affected: AffectedIds::default(),
            resync: ResyncScope::SETTINGS,
            task_activity: Vec::new(),
            summary_subject: Some(("settings".into(), "settings".into())),
            undo: None,
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })?;
    Ok((mutation, update))
}

fn bound_credential(
    settings: &AppSettings,
    target: AiCredentialBindingTarget,
) -> Option<AiCredentialId> {
    match target {
        AiCredentialBindingTarget::AiProvider => settings.ai.credential_id,
        AiCredentialBindingTarget::VoiceStt => settings.voice.stt_credential_id,
        AiCredentialBindingTarget::VoiceTts => settings.voice.tts_credential_id,
    }
}

/// Receipt-first secret binding:
/// 1. publish new unreferenced secret durably (when `secret` is `Some`)
/// 2. commit one settings binding/event under `operation_id`
/// 3. remove the superseded unreferenced secret (cleanup failure is diagnostic-only)
///
/// Failed publication leaves settings unchanged. Failed binding leaves only an orphan
/// secret ID. In-memory authority follows the confirmed binding only.
pub(crate) fn bind_ai_credential(
    connection: &mut Connection,
    profile_dir: &Path,
    operation_id: OperationId,
    target: AiCredentialBindingTarget,
    kind: AiSecretKind,
    secret: Option<AiSecretBytes>,
    now: Timestamp,
) -> Result<(CommittedMutation, Option<AiSecretMetadata>), RepositoryError> {
    let target_name = match target {
        AiCredentialBindingTarget::AiProvider => "ai_provider",
        AiCredentialBindingTarget::VoiceStt => "voice_stt",
        AiCredentialBindingTarget::VoiceTts => "voice_tts",
    };
    // Establish the profile-private verifier key durably before a receipt can
    // reference it. The HMAC preserves exact-request mismatch protection without
    // leaving an offline secret verifier in SQLite or complete backups.
    let has_secret = secret.is_some();
    let mut preloaded_store = secret
        .as_ref()
        .map(|_| AiSecretStore::load_or_create(profile_dir))
        .transpose()
        .map_err(|error| RepositoryError::Storage(format!("ai-secrets load failed: {error}")))?;
    let secret_verifier = match (&preloaded_store, &secret) {
        (Some(store), Some(secret)) => {
            Some(store.receipt_verifier(secret).map_err(map_secret_error)?)
        }
        (None, None) => None,
        _ => {
            return Err(RepositoryError::Storage(
                "AI secret verifier authority is inconsistent".to_owned(),
            ));
        }
    };
    let request = canonical_json(&Req::BindAiCredential {
        target: target_name,
        kind,
        secret_verifier,
    })?;

    let mut published_id = None;
    let mut previous_id = None;
    let mutation = mutate(connection, operation_id, request, now, |tx, _| {
        // Receipt replay returns before this closure, so a lost response can never
        // publish another random credential entry.
        let store = match &mut preloaded_store {
            Some(store) => store,
            None => preloaded_store.insert(AiSecretStore::load(profile_dir).map_err(|error| {
                RepositoryError::Storage(format!("ai-secrets load failed: {error}"))
            })?),
        };
        let current = get_settings(tx)?;
        previous_id = bound_credential(&current, target);
        let new_id = secret
            .map(|secret| store.publish(kind, secret, now).map_err(map_secret_error))
            .transpose()?;
        published_id = new_id;

        let mut next = current;
        match target {
            AiCredentialBindingTarget::AiProvider => {
                next.ai.credential_id = new_id;
            }
            AiCredentialBindingTarget::VoiceStt => {
                next.voice.stt_credential_id = new_id;
                if new_id.is_some() {
                    next.voice.cloud_speech_enabled = true;
                } else if next.voice.tts_credential_id.is_none() {
                    next.voice.cloud_speech_enabled = false;
                }
            }
            AiCredentialBindingTarget::VoiceTts => {
                next.voice.tts_credential_id = new_id;
                if new_id.is_some() {
                    next.voice.cloud_speech_enabled = true;
                } else if next.voice.stt_credential_id.is_none() {
                    next.voice.cloud_speech_enabled = false;
                }
            }
        }
        next.validate().map_err(validation)?;
        let json = serde_json::to_string(&next).map_err(storage_error)?;
        let updated = tx
            .execute(
                "UPDATE app_settings SET value_json = ?1, updated_at = ?2 WHERE key = ?3",
                params![json, now.to_string(), SETTINGS_KEY],
            )
            .map_err(storage_error)?;
        if updated != 1 {
            return Err(RepositoryError::Storage(
                "settings_json row is missing".to_owned(),
            ));
        }
        Ok(MutationEffect {
            event_type: EventType::new(EventType::SETTINGS_UPDATED),
            primary: Some(ResourceRef::settings()),
            snapshot: None,
            affected: AffectedIds::default(),
            resync: ResyncScope::SETTINGS,
            task_activity: Vec::new(),
            summary_subject: Some(match new_id {
                Some(id) => ("ai_credential".into(), id.to_string()),
                None => ("settings".into(), "settings".into()),
            }),
            undo: None,
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })?;

    let new_id = if mutation.newly_committed {
        published_id
    } else if has_secret {
        let raw: String = connection
            .query_row(
                "SELECT subject_id FROM activity
                 WHERE revision = ?1 AND operation_id = ?2 AND subject_type = 'ai_credential'",
                params![
                    i64::try_from(mutation.event.revision).map_err(storage_error)?,
                    operation_id.to_string(),
                ],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        let recorded = AiCredentialId::parse(&raw).map_err(storage_error)?;
        // A later rotation or clear revoked this binding, even if orphan cleanup failed.
        bound_credential(&get_settings(connection)?, target).filter(|id| *id == recorded)
    } else {
        None
    };

    // Remove superseded unreferenced secret after successful binding. Cleanup
    // failure is diagnostic-only because only the new ID is reachable.
    if mutation.newly_committed
        && let Some(previous) = previous_id
        && Some(previous) != new_id
        && let Some(store) = &preloaded_store
    {
        let _ = store.delete(&previous);
    }

    let credential = new_id.and_then(|id| preloaded_store.as_ref()?.metadata(id));
    Ok((mutation, credential))
}

/// Clear a credential binding in settings first, then delete private bytes.
/// Any deletion failure leaves only an unreachable orphan.
pub(crate) fn clear_ai_credential_binding(
    connection: &mut Connection,
    profile_dir: &Path,
    operation_id: OperationId,
    target: AiCredentialBindingTarget,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let (mutation, _) = bind_ai_credential(
        connection,
        profile_dir,
        operation_id,
        target,
        AiSecretKind::ApiKey,
        None,
        now,
    )?;
    Ok(mutation)
}

fn map_secret_error(error: AiSecretStoreError) -> RepositoryError {
    match error {
        AiSecretStoreError::BoundExceeded => RepositoryError::OperationTooLarge,
        AiSecretStoreError::Invalid(message) => {
            RepositoryError::Validation(junban_domain::ValidationError::Invalid {
                field: "ai_secret",
                reason: message,
            })
        }
        AiSecretStoreError::Conflict => RepositoryError::Conflict,
        AiSecretStoreError::Io(error) => {
            RepositoryError::Storage(format!("ai-secrets durability failure: {error}"))
        }
    }
}
