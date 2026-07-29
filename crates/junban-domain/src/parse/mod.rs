//! Deterministic handwritten parsers for quick entry, saved filters, and Markdown tasks.
//!
//! These parsers are pure: callers supply civil "today" and catalog slices. No clock,
//! locale, regex, or NLP crates are used.

mod filter;
mod markdown;
mod quick_entry;

pub use filter::{
    CatalogName, FilterResolveContext, UnresolvedFilter, UnresolvedFilterClause, parse_filter,
    resolve_filter,
};
pub use markdown::{MarkdownTaskLine, parse_markdown_task_line};
pub use quick_entry::{QuickEntry, parse_quick_entry};

use thiserror::Error;

/// Structured parse failure with a byte offset into the original input.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ParseError {
    #[error("{message} at byte {position}")]
    At {
        position: usize,
        message: &'static str,
    },
    #[error("{0}")]
    Message(&'static str),
}

impl ParseError {
    #[must_use]
    pub const fn at(position: usize, message: &'static str) -> Self {
        Self::At { position, message }
    }

    #[must_use]
    pub const fn position(&self) -> Option<usize> {
        match self {
            Self::At { position, .. } => Some(*position),
            Self::Message(_) => None,
        }
    }

    #[must_use]
    pub const fn message(&self) -> &'static str {
        match self {
            Self::At { message, .. } | Self::Message(message) => message,
        }
    }
}

/// ASCII case-insensitive equality without allocating.
#[must_use]
pub(crate) fn eq_ignore_ascii_case(left: &str, right: &str) -> bool {
    left.eq_ignore_ascii_case(right)
}
