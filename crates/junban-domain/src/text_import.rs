//! Pure text/Markdown line import boundary.
//!
//! Parses non-empty plain lines, bullets (`-`, `*`, `+`), and checkbox lines into
//! draft records without storage side effects. Checked boxes report completion
//! intent only—no timestamps are manufactured here.
//!
//! Indented continuation lines immediately under a task become that task's
//! Markdown description. Full import preview/apply workflow is owned by a later
//! phase.

use crate::{MarkdownText, TaskTitle, ValidationError};

/// Maximum characters accepted for one import payload.
pub const MAX_TEXT_IMPORT_CHARS: usize = 100_000;

/// One imported task draft before persistence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextImportDraft {
    pub title: TaskTitle,
    /// Explicit completion intent from a checked checkbox. No completed_at.
    pub completed: bool,
    pub description: MarkdownText,
}

/// Parse a multi-line plain/Markdown task list into draft records.
pub fn parse_text_import(input: &str) -> Result<Vec<TextImportDraft>, ValidationError> {
    if input.chars().count() > MAX_TEXT_IMPORT_CHARS {
        return Err(ValidationError::TooLong {
            field: "input",
            max: MAX_TEXT_IMPORT_CHARS,
        });
    }

    let mut drafts = Vec::new();
    let mut pending_description: Vec<String> = Vec::new();

    for raw_line in input.lines() {
        if raw_line.chars().all(|ch| ch.is_whitespace()) {
            // Blank lines separate tasks; flush any open description.
            flush_description(&mut drafts, &mut pending_description)?;
            continue;
        }

        let indented = raw_line.starts_with(' ') || raw_line.starts_with('\t');
        if indented {
            if drafts.is_empty() {
                // No anchor task yet; treat as an ordinary title line.
                push_draft(&mut drafts, false, raw_line.trim())?;
            } else {
                pending_description.push(raw_line.trim().to_owned());
            }
            continue;
        }

        flush_description(&mut drafts, &mut pending_description)?;

        if let Some((completed, title)) = parse_task_line(raw_line) {
            if title.is_empty() {
                continue;
            }
            push_draft(&mut drafts, completed, title)?;
        }
    }

    flush_description(&mut drafts, &mut pending_description)?;
    Ok(drafts)
}

fn push_draft(
    drafts: &mut Vec<TextImportDraft>,
    completed: bool,
    title: &str,
) -> Result<(), ValidationError> {
    drafts.push(TextImportDraft {
        title: TaskTitle::new(title)?,
        completed,
        description: MarkdownText::empty(),
    });
    Ok(())
}

fn flush_description(
    drafts: &mut [TextImportDraft],
    pending: &mut Vec<String>,
) -> Result<(), ValidationError> {
    if pending.is_empty() {
        return Ok(());
    }
    let Some(last) = drafts.last_mut() else {
        pending.clear();
        return Ok(());
    };
    let body = pending.join("\n");
    pending.clear();
    last.description = MarkdownText::new(body)?;
    Ok(())
}

/// Returns `(completed, title)` for a structural task line.
fn parse_task_line(line: &str) -> Option<(bool, &str)> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }

    let mut chars = line.chars();
    let first = chars.next()?;
    let body = if matches!(first, '-' | '*' | '+') {
        let rest = chars.as_str();
        if rest.is_empty() {
            return None;
        }
        // Require whitespace after the bullet marker; otherwise keep whole line.
        if rest.starts_with(|ch: char| ch.is_whitespace()) {
            rest.trim_start()
        } else {
            line
        }
    } else {
        line
    };

    if let Some(rest) = body.strip_prefix("[ ]") {
        return Some((false, rest.trim_start()));
    }
    if let Some(rest) = body
        .strip_prefix("[x]")
        .or_else(|| body.strip_prefix("[X]"))
    {
        return Some((true, rest.trim_start()));
    }

    Some((false, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_bullets_and_checkboxes() {
        let drafts = parse_text_import(
            r"
plain one
- bullet
* star
+ plus
- [ ] open
- [x] done
- [X] also done
",
        )
        .unwrap();
        assert_eq!(drafts.len(), 7);
        assert_eq!(drafts[0].title.as_str(), "plain one");
        assert!(!drafts[0].completed);
        assert_eq!(drafts[1].title.as_str(), "bullet");
        assert_eq!(drafts[4].title.as_str(), "open");
        assert!(!drafts[4].completed);
        assert_eq!(drafts[5].title.as_str(), "done");
        assert!(drafts[5].completed);
        assert!(drafts[5].description.is_empty());
        assert!(drafts[6].completed);
        // Checked rows must not invent timestamps—the draft has no time fields.
    }

    #[test]
    fn preserves_indented_description_under_task() {
        let drafts = parse_text_import(
            r"
- Buy milk
  2% preferred
  organic if possible
- Other
",
        )
        .unwrap();
        assert_eq!(drafts.len(), 2);
        assert_eq!(drafts[0].title.as_str(), "Buy milk");
        assert_eq!(
            drafts[0].description.as_str(),
            "2% preferred\norganic if possible"
        );
        assert!(drafts[1].description.is_empty());
    }

    #[test]
    fn skips_empty_bullets_and_rejects_oversized_input() {
        let drafts = parse_text_import("- [ ]\n\n- real\n").unwrap();
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].title.as_str(), "real");

        let huge = "a".repeat(MAX_TEXT_IMPORT_CHARS + 1);
        assert_eq!(parse_text_import(&huge).unwrap_err().field(), "input");
    }

    #[test]
    fn unicode_lines_round_trip() {
        let drafts = parse_text_import("- [x] 日本語タスク\n").unwrap();
        assert_eq!(drafts[0].title.as_str(), "日本語タスク");
        assert!(drafts[0].completed);
    }
}
