//! Single-line Markdown task checkbox parser for import boundaries.

use crate::{TaskStatus, TaskTitle, ValidationError, parse::ParseError};

/// One Markdown checkbox task line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownTaskLine {
    /// Leading whitespace byte length before the list marker.
    pub indent: usize,
    pub status: TaskStatus,
    pub title: TaskTitle,
}

/// Parse exactly one Markdown checkbox line.
///
/// Accepted shapes:
/// - optional indentation
/// - list marker `-`, `*`, or `+`
/// - checkbox `[ ]` (pending), `[x]`/`[X]` (completed), `[-]` (cancelled)
/// - title text through end of line
///
/// Embedded newlines are rejected.
pub fn parse_markdown_task_line(input: &str) -> Result<MarkdownTaskLine, ParseError> {
    if input.as_bytes().contains(&b'\n') || input.as_bytes().contains(&b'\r') {
        return Err(ParseError::Message("embedded newline"));
    }

    let bytes = input.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() && (bytes[index] == b' ' || bytes[index] == b'\t') {
        index += 1;
    }
    let indent = index;

    let marker = bytes
        .get(index)
        .copied()
        .ok_or_else(|| ParseError::at(index, "missing list marker"))?;
    if !matches!(marker, b'-' | b'*' | b'+') {
        return Err(ParseError::at(index, "missing list marker"));
    }
    index += 1;

    if bytes.get(index) != Some(&b' ') {
        return Err(ParseError::at(index, "missing space after list marker"));
    }
    index += 1;

    if bytes.get(index) != Some(&b'[') {
        return Err(ParseError::at(index, "missing checkbox"));
    }
    let status_pos = index;
    index += 1;
    let status_mark = bytes
        .get(index)
        .copied()
        .ok_or_else(|| ParseError::at(status_pos, "invalid checkbox"))?;
    index += 1;
    if bytes.get(index) != Some(&b']') {
        return Err(ParseError::at(status_pos, "invalid checkbox"));
    }
    index += 1;

    let status = match status_mark {
        b' ' => TaskStatus::Pending,
        b'x' | b'X' => TaskStatus::Completed,
        b'-' => TaskStatus::Cancelled,
        _ => return Err(ParseError::at(status_pos, "invalid checkbox marker")),
    };

    if bytes.get(index) == Some(&b' ') {
        index += 1;
    }

    let title_raw = input.get(index..).unwrap_or("");
    let title = TaskTitle::new(title_raw).map_err(|err| match err {
        ValidationError::EmptyTitle => ParseError::at(index, "empty task title"),
        ValidationError::TitleTooLong { .. } => ParseError::Message("title is too long"),
        _ => ParseError::Message("invalid title"),
    })?;

    Ok(MarkdownTaskLine {
        indent,
        status,
        title,
    })
}
