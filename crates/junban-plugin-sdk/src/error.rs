//! Inspection errors cross into operator-visible responses. Keep them bounded and
//! do not forward arbitrary component bytes or parser diagnostics.

use thiserror::Error;
use wasmparser::names::{ComponentName, ComponentNameKind, KebabStr};

/// Safe to show to the operator: retain only bounded WIT identifiers, never
/// parser diagnostics, signatures or arbitrary strings from the component.
#[derive(Clone, Debug, Error, Eq, PartialEq)]
#[error("{0}")]
pub struct HostImportError(String);

impl HostImportError {
    const NAME_BYTES_MAX: usize = 128;

    pub(crate) fn missing_interface(name: &str) -> Self {
        // ComponentName validates the WIT path but defers the version check.
        let named = name.len() <= Self::NAME_BYTES_MAX
            && (KebabStr::new(name).is_some()
                || (name
                    .split_once('@')
                    .is_none_or(|(_, v)| semver::Version::parse(v).is_ok())
                    && ComponentName::new(name, 0)
                        .is_ok_and(|n| matches!(n.kind(), ComponentNameKind::Interface(_)))));
        if named {
            Self(format!(
                "This plugin needs `{name}`, which this version of Junban does not provide."
            ))
        } else {
            Self(
                "This plugin needs a host interface that this version of Junban does not provide."
                    .into(),
            )
        }
    }

    pub(crate) fn missing_member(interface: &'static str, name: &str) -> Self {
        if name.len() <= Self::NAME_BYTES_MAX
            && ComponentName::new(name, 0)
                .is_ok_and(|n| matches!(n.kind(), ComponentNameKind::Plain(_)))
        {
            Self(format!(
                "This plugin needs `{interface}` (`{name}`), which this version of Junban does not provide."
            ))
        } else {
            Self(format!(
                "This plugin needs a member of `{interface}` that this version of Junban does not provide."
            ))
        }
    }

    pub(crate) fn incompatible(
        interface: &'static str,
        member: &'static str,
        reason: &'static str,
    ) -> Self {
        Self(format!("component import `{interface}/{member}`: {reason}"))
    }
}

/// Stable, bounded package-inspection failures.
#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum SdkError {
    #[error("{format} envelope is truncated")]
    Truncated { format: &'static str },
    #[error("{format} envelope has invalid magic")]
    Magic { format: &'static str },
    #[error("{field} length is outside the admitted bounds")]
    Length { field: &'static str },
    #[error("{format} envelope contains trailing bytes")]
    Trailing { format: &'static str },
    #[error("canonical JSON is invalid")]
    CanonicalJson,
    #[error("manifest field `{field}` is invalid")]
    Manifest { field: &'static str },
    #[error("duplicate or unsorted manifest field `{field}`")]
    Order { field: &'static str },
    #[error("package identity `{field}` does not agree with the envelope")]
    Identity { field: &'static str },
    #[error("strict signature verification failed")]
    Signature,
    #[error("signer trust policy is invalid")]
    TrustPolicy,
    #[error("package signer is not trusted")]
    UnknownSigner,
    #[error("package signer is revoked")]
    RevokedSigner,
    #[error("permission authority is invalid")]
    Permission,
    #[error("dependency graph is invalid: {kind}")]
    Graph { kind: &'static str },
    #[error("registry authority is invalid: {field}")]
    Registry { field: &'static str },
    #[error("component is malformed or invalid")]
    ComponentMalformed,
    #[error("component outer encoding is not the Component Model")]
    ComponentEncoding,
    #[error("component authority is invalid: {field}")]
    ComponentAuthority { field: &'static str },
    #[error(transparent)]
    HostImport(#[from] HostImportError),
    #[error("protocol frame is invalid: {field}")]
    Protocol { field: &'static str },
}

pub(crate) type Result<T> = std::result::Result<T, SdkError>;
