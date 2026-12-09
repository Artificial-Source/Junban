//! Handwritten quick-entry parser for a single task line.
//!
//! # Token vocabulary
//!
//! Explicit metadata tokens can appear anywhere. Unmarked dates and `someday` must
//! form a suffix of the remaining text. A backslash before a token keeps it literal.
//! Date words accept trailing sentence punctuation; title words keep it.
//!
//! | Token | Meaning |
//! | --- | --- |
//! | `today`, `tom`, `next Fri`, `in 2 days`, `March 15`, `YYYY-MM-DD` | Civil due day |
//! | `at 3pm`, `09:30`, `tomorrow at noon` | Civil due time; time alone uses the supplied day |
//! | `now`, `in 30 minutes` | Relative time; requires a zoned clock sample |
//! | `!1`‥`!4` / `p1`‥`p4` | Priority (case-insensitive; standalone tokens only) |
//! | `#tag` | Tag name (unique, first-seen order) |
//! | `@project` / `+project` | Project name |
//! | `~N`, `~30m`, `~1.5h`, `~1h30m` | Positive estimated minutes |
//! | `dread:N`, `~dN`, `!frogN` | Dread level 1–5 |
//! | `someday`, `~someday`, `/someday` | Someday flag |
//! | `deadline:<RFC3339>`, `deadline Friday`, `!!next Monday` | Independent hard deadline |
//! | `every:weekly`, `weekdays`, `every month`, `every 2 weeks` | Canonical recurrence rule |
//!
//! # Precedence
//!
//! - Single-value fields keep the **last** successful token.
//!   The `+project` shorthand takes one name; extra `+names` remain visible.
//! - Tags accumulate uniquely (case-insensitive name match).
//! - Unsupported date phrases, including `every 2nd Friday` and `every two weeks on Friday`,
//!   report a field-specific [`ValidationError`] instead of partially scheduling the task.
//! - Token-like text that is not a recognized form remains in the title.
//! - After removal, the remaining title must be non-empty and within title limits.

mod calendar;
mod phrases;

use std::str::FromStr;

use serde::{Deserialize, Serialize};

use jiff::{
    Timestamp, ToSpan, ZonedDateTime,
    civil::{Date, DateTime, Time, Weekday},
};

use crate::{
    DreadLevel, EntityName, EstimatedMinutes, Priority, RecurrenceRule, TagName, TaskTitle,
    ValidationError, values::MAX_TAGS_PER_TASK,
};

/// Maximum characters accepted for one quick-entry line.
pub const MAX_QUICK_ENTRY_CHARS: usize = 10_000;

/// Parsed quick-entry fields before catalog ID resolution or persistence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickEntry {
    pub title: TaskTitle,
    pub due_date: Option<Date>,
    /// A wall-clock reading, not an instant or the system's local time.
    pub due_time: Option<Time>,
    pub priority: Option<Priority>,
    pub project_name: Option<EntityName>,
    pub tag_names: Vec<TagName>,
    pub estimated_minutes: Option<EstimatedMinutes>,
    pub dread: Option<DreadLevel>,
    pub someday: bool,
    pub deadline: Option<Timestamp>,
    /// Resolve this civil deadline in the profile timezone. Exclusive with `deadline`.
    pub deadline_local: Option<DateTime>,
    pub recurrence_rule: Option<RecurrenceRule>,
}

impl QuickEntry {
    /// Interpret both wall-clock fields in the same owner zone for preview and submission.
    pub fn resolved_times(
        &self,
        zone: &jiff::tz::TimeZone,
    ) -> Result<(Option<crate::LocalDueTime>, Option<Timestamp>), ValidationError> {
        let local_time = |time| {
            let name = zone.iana_name().ok_or(ValidationError::Invalid {
                field: "time_zone",
                reason: "timed capture requires an owner IANA timezone",
            })?;
            let name = crate::TimeZoneName::new(name).or_else(|error| {
                zone.primary_iana_name()
                    .ok_or(error)
                    .and_then(crate::TimeZoneName::new)
            })?;
            Ok(crate::LocalDueTime::new(time, name))
        };
        let due = self.due_time.map(local_time).transpose()?;
        let deadline = match self.deadline_local {
            Some(civil) => Some(crate::resolve_due_instant(
                civil.date(),
                &local_time(civil.time())?,
            )?),
            None => self.deadline,
        };
        Ok((due, deadline))
    }
}

/// Parsed fields that can be corrected by selecting or keeping their source words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuickEntryField {
    DueDate,
    Priority,
    ProjectName,
    TagNames,
    EstimatedMinutes,
    Dread,
    Someday,
    Deadline,
    RecurrenceRule,
}

/// One half-open UTF-16 source span in the original, untrimmed input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickEntryToken {
    pub field: QuickEntryField,
    pub start: u16,
    pub end: u16,
}

/// A civil day suffices unless the input is relative to a clock (e.g. "in 2 hours").
#[derive(Clone, Copy)]
pub struct QuickEntryReference<'a> {
    today: Date,
    now: Option<&'a ZonedDateTime>,
}

impl From<Date> for QuickEntryReference<'_> {
    fn from(today: Date) -> Self {
        Self { today, now: None }
    }
}

impl<'a> From<&'a ZonedDateTime> for QuickEntryReference<'a> {
    fn from(now: &'a ZonedDateTime) -> Self {
        Self {
            today: now.date(),
            now: Some(now),
        }
    }
}

/// Parse and annotate source spans in input order. The input limit also bounds the span count.
pub fn parse_quick_entry_with_tokens<'a>(
    input: &str,
    reference: impl Into<QuickEntryReference<'a>>,
) -> Result<(QuickEntry, Vec<QuickEntryToken>), ValidationError> {
    let mut tokens = Vec::new();
    let entry = scan_quick_entry::<true, _>(input, reference.into(), |field, first, last| {
        let start = first.as_ptr().addr() - input.as_ptr().addr();
        let end = last.as_ptr().addr() - input.as_ptr().addr() + last.len();
        // Input is at most 10,000 scalars (at most 40,000 UTF-8 bytes).
        tokens.push(QuickEntryToken {
            field,
            start: u16::try_from(start).expect("bounded parser input"),
            end: u16::try_from(end).expect("bounded parser input"),
        });
    })?;
    tokens.sort_unstable_by_key(|token| token.start);
    let mut byte = 0;
    let mut utf16 = 0;
    for token in &mut tokens {
        let start = usize::from(token.start);
        let end = usize::from(token.end);
        utf16 += input[byte..start].encode_utf16().count();
        token.start = u16::try_from(utf16).expect("bounded parser input");
        utf16 += input[start..end].encode_utf16().count();
        token.end = u16::try_from(utf16).expect("bounded parser input");
        byte = end;
    }
    Ok((entry, tokens))
}

/// Parse against a supplied profile day or zoned clock sample. Never reads the system clock.
pub fn parse_quick_entry<'a>(
    input: &str,
    reference: impl Into<QuickEntryReference<'a>>,
) -> Result<QuickEntry, ValidationError> {
    scan_quick_entry::<false, _>(input, reference.into(), |_, _, _| {})
}

fn scan_quick_entry<const ANNOTATE: bool, F>(
    input: &str,
    reference: QuickEntryReference<'_>,
    mut emit: F,
) -> Result<QuickEntry, ValidationError>
where
    F: FnMut(QuickEntryField, &str, &str),
{
    use QuickEntryField as Field;

    if input.chars().count() > MAX_QUICK_ENTRY_CHARS {
        return Err(ValidationError::TooLong {
            field: "input",
            max: MAX_QUICK_ENTRY_CHARS,
        });
    }

    let mut title_parts: Vec<&str> = Vec::new();
    let mut priority = None;
    let mut project_name = None;
    let mut plus_project_seen = false;
    let mut tag_names: Vec<TagName> = Vec::new();
    let mut estimated_minutes = None;
    let mut dread = None;
    let mut deadline = None;
    let mut deadline_local = None;
    let mut someday = false;
    let mut recurrence_rule = None;
    let mut recurrence_end = None;

    let mut words = input.split_whitespace();
    while let Some(token) = words.next() {
        if token.starts_with('\\') || (plus_project_seen && token.starts_with('+')) {
            title_parts.push(token);
            continue;
        }
        let (effect, last) = match phrases::explicit(token, &mut words, reference)? {
            Some(phrase) => phrase,
            None => (classify_token(token)?, token),
        };
        let field = match effect {
            TokenEffect::Title => {
                if let Some(start) = recurrence_end
                    && ["on", "except", "until"]
                        .iter()
                        .any(|word| token.eq_ignore_ascii_case(word))
                {
                    recurrence_end = None;
                    if calendar::only_schedule_words(&title_parts[start..], reference) {
                        return Err(ValidationError::Invalid {
                            field: "recurrence_rule",
                            reason: "qualified recurrence rules are not supported",
                        });
                    }
                }
                title_parts.push(token);
                continue;
            }
            TokenEffect::Priority(value) => {
                priority = Some(value);
                Field::Priority
            }
            TokenEffect::Project(name) => {
                plus_project_seen |= token.starts_with('+');
                project_name = Some(name);
                Field::ProjectName
            }
            TokenEffect::Tag(name) => {
                push_unique_tag(&mut tag_names, name)?;
                Field::TagNames
            }
            TokenEffect::Estimated(minutes) => {
                estimated_minutes = Some(minutes);
                Field::EstimatedMinutes
            }
            TokenEffect::Dread(level) => {
                dread = Some(level);
                Field::Dread
            }
            TokenEffect::Deadline(ts) => {
                deadline = Some(ts);
                deadline_local = None;
                Field::Deadline
            }
            TokenEffect::CivilDeadline(value) => {
                deadline_local = Some(value);
                deadline = None;
                Field::Deadline
            }
            TokenEffect::Someday => {
                someday = true;
                Field::Someday
            }
            TokenEffect::Recurrence(rule) => {
                recurrence_rule = Some(rule);
                recurrence_end = Some(title_parts.len());
                Field::RecurrenceRule
            }
        };
        if ANNOTATE {
            emit(field, token, last);
        }
    }

    let (due_date, due_time) = calendar::consume_suffix::<ANNOTATE, _>(
        input,
        &mut title_parts,
        reference,
        &mut someday,
        emit,
    )?;
    for token in &mut title_parts {
        if let Some(literal) = token
            .strip_prefix('\\')
            .filter(|literal| !literal.is_empty())
        {
            *token = literal;
        }
    }

    let title = title_parts.join(" ");
    let title = TaskTitle::new(title)?;

    Ok(QuickEntry {
        title,
        due_date,
        due_time,
        priority,
        project_name,
        tag_names,
        estimated_minutes,
        dread,
        someday,
        deadline,
        deadline_local,
        recurrence_rule,
    })
}

enum TokenEffect {
    Title,
    Priority(Priority),
    Project(EntityName),
    Tag(TagName),
    Estimated(EstimatedMinutes),
    Dread(DreadLevel),
    Deadline(Timestamp),
    CivilDeadline(DateTime),
    Someday,
    Recurrence(RecurrenceRule),
}

fn classify_token(token: &str) -> Result<TokenEffect, ValidationError> {
    if let Some(level) = strip_prefix_ignore_ascii_case(token, "~d")
        .or_else(|| strip_prefix_ignore_ascii_case(token, "!frog"))
    {
        return Ok(match level.as_bytes() {
            [digit @ b'1'..=b'5'] => TokenEffect::Dread(DreadLevel::new(digit - b'0')?),
            _ => TokenEffect::Title,
        });
    }
    if token.eq_ignore_ascii_case("~someday") || token.eq_ignore_ascii_case("/someday") {
        return Ok(TokenEffect::Someday);
    }
    if let Some(rest) = token.strip_prefix('!') {
        if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
            // `!` alone or `!foo` is not the priority form; keep in title.
            return Ok(TokenEffect::Title);
        }
        let value = rest
            .parse::<u8>()
            .map_err(|_| ValidationError::OutOfRange {
                field: "priority",
                min: i64::from(Priority::MIN),
                max: i64::from(Priority::MAX),
            })?;
        return Ok(TokenEffect::Priority(Priority::new(value)?));
    }
    // Standalone `p1`‥`p4` / `P1`‥`P4` (legacy quick-entry). Embedded forms like
    // `prep2` or `p10` stay in the title; only exact two-char tokens qualify.
    if let Some(value) = parse_standalone_p_priority(token) {
        return Ok(TokenEffect::Priority(Priority::new(value)?));
    }
    if let Some(rest) = token.strip_prefix('#') {
        if rest.is_empty() {
            return Err(ValidationError::Empty { field: "tag_name" });
        }
        // Bare `#` with junk that cannot be a tag still errors as a recognized key.
        return Ok(TokenEffect::Tag(TagName::new(rest)?));
    }
    let plus_name = token.strip_prefix('+').filter(|s| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
    });
    if let Some(rest) = token.strip_prefix('@').or(plus_name) {
        if rest.is_empty() {
            return Err(ValidationError::Empty {
                field: "project_name",
            });
        }
        let name = EntityName::new(rest).map_err(|err| match err {
            ValidationError::Empty { .. } => ValidationError::Empty {
                field: "project_name",
            },
            ValidationError::TooLong { max, .. } => ValidationError::TooLong {
                field: "project_name",
                max,
            },
            other => other,
        })?;
        return Ok(TokenEffect::Project(name));
    }
    if let Some(rest) = token.strip_prefix('~') {
        if rest.is_empty() {
            return Err(ValidationError::TooSmall {
                field: "estimated_minutes",
                min: 1,
            });
        }
        return Ok(TokenEffect::Estimated(phrases::duration(rest)?));
    }
    if let Some(rest) = strip_prefix_ignore_ascii_case(token, "dread:") {
        if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
            return Err(ValidationError::OutOfRange {
                field: "dread",
                min: i64::from(DreadLevel::MIN),
                max: i64::from(DreadLevel::MAX),
            });
        }
        let value = rest
            .parse::<u8>()
            .map_err(|_| ValidationError::OutOfRange {
                field: "dread",
                min: i64::from(DreadLevel::MIN),
                max: i64::from(DreadLevel::MAX),
            })?;
        return Ok(TokenEffect::Dread(DreadLevel::new(value)?));
    }
    if let Some(rest) = strip_prefix_ignore_ascii_case(token, "deadline:") {
        let rest = trim_temporal_punctuation(rest);
        if rest.is_empty() {
            return Err(ValidationError::InvalidFormat {
                field: "deadline",
                expected: "RFC3339 timestamp",
            });
        }
        let ts = Timestamp::from_str(rest).map_err(|_| ValidationError::InvalidFormat {
            field: "deadline",
            expected: "RFC3339 timestamp",
        })?;
        return Ok(TokenEffect::Deadline(ts));
    }
    if let Some(rest) = strip_prefix_ignore_ascii_case(token, "every:") {
        let rest = trim_temporal_punctuation(rest);
        let canonical = match rest.to_ascii_lowercase().as_str() {
            "daily" | "weekly" | "monthly" => rest,
            _ => {
                return Err(ValidationError::InvalidFormat {
                    field: "recurrence_rule",
                    expected: "every:daily|weekly|monthly",
                });
            }
        };
        let rule = RecurrenceRule::new(canonical)?;
        return Ok(TokenEffect::Recurrence(rule));
    }

    Ok(TokenEffect::Title)
}

/// Accept only exact standalone `p1`‥`p4` (ASCII, case-insensitive).
fn parse_standalone_p_priority(token: &str) -> Option<u8> {
    let bytes = token.as_bytes();
    if bytes.len() != 2 {
        return None;
    }
    if !matches!(bytes[0], b'p' | b'P') {
        return None;
    }
    match bytes[1] {
        b'1'..=b'4' => Some(bytes[1] - b'0'),
        _ => None,
    }
}

fn push_unique_tag(tags: &mut Vec<TagName>, name: TagName) -> Result<(), ValidationError> {
    if tags
        .iter()
        .any(|existing| existing.as_str().to_lowercase() == name.as_str().to_lowercase())
    {
        return Ok(());
    }
    if tags.len() >= MAX_TAGS_PER_TASK {
        return Err(ValidationError::TooMany {
            field: "tag_names",
            count: tags.len() + 1,
            max: MAX_TAGS_PER_TASK,
        });
    }
    tags.push(name);
    Ok(())
}

fn strip_prefix_ignore_ascii_case<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    // Prefixes are ASCII keywords; walk chars so non-ASCII input is never sliced mid-scalar.
    let mut end = 0usize;
    let mut chars = value.char_indices();
    for expected in prefix.chars() {
        let (index, ch) = chars.next()?;
        if !ch.eq_ignore_ascii_case(&expected) {
            return None;
        }
        end = index + ch.len_utf8();
    }
    Some(&value[end..])
}

fn trim_temporal_punctuation(token: &str) -> &str {
    token.trim_end_matches(['.', ',', ';', ':', '!', '?'])
}

fn is_interval_unit(word: &str) -> bool {
    [
        "second", "seconds", "minute", "minutes", "hour", "hours", "day", "days", "week", "weeks",
        "month", "months", "year", "years",
    ]
    .iter()
    .any(|unit| word.eq_ignore_ascii_case(unit))
}

fn validate_temporal_phrase(prefix: &[&str]) -> Result<(), ValidationError> {
    let Some(previous) = prefix.last() else {
        return Ok(());
    };
    // In "every two weeks on Friday", the recurrence marker qualifies the interval
    // rather than the weekday. Do not scan arbitrary earlier words in the title.
    let recurrence_context = match prefix {
        [interval @ .., unit, on] if on.eq_ignore_ascii_case("on") && is_interval_unit(unit) => {
            interval
        }
        _ => prefix,
    };
    let modifier = [
        "last", "first", "second", "third", "fourth", "fifth", "other",
    ]
    .iter()
    .any(|word| previous.eq_ignore_ascii_case(word));

    if recurrence_context
        .iter()
        .rev()
        .take(2)
        .any(|word| word.eq_ignore_ascii_case("every") || word.eq_ignore_ascii_case("each"))
    {
        return Err(ValidationError::Invalid {
            field: "recurrence_rule",
            reason: "unsupported recurrence phrase; use every:daily, every:weekly or every:monthly, or escape the date word with a backslash",
        });
    }
    if modifier
        || ["next", "this", "not"]
            .iter()
            .any(|word| previous.eq_ignore_ascii_case(word))
    {
        return Err(ValidationError::Invalid {
            field: "due_date",
            reason: "unsupported date phrase; use a standalone date or next weekday, or escape the date word with a backslash",
        });
    }
    Ok(())
}

fn looks_like_iso_date(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[8..10].iter().all(u8::is_ascii_digit)
}

fn parse_weekday(token: &str) -> Option<(Weekday, bool)> {
    [
        ("monday", &["mon"][..], Weekday::Monday),
        ("tuesday", &["tue", "tues"][..], Weekday::Tuesday),
        ("wednesday", &["wed"][..], Weekday::Wednesday),
        ("thursday", &["thu", "thur", "thurs"][..], Weekday::Thursday),
        ("friday", &["fri"][..], Weekday::Friday),
        ("saturday", &["sat"][..], Weekday::Saturday),
        ("sunday", &["sun"][..], Weekday::Sunday),
    ]
    .into_iter()
    .find_map(|(full, abbreviations, day)| {
        if token.eq_ignore_ascii_case(full) {
            Some((day, false))
        } else if abbreviations
            .iter()
            .any(|short| token.eq_ignore_ascii_case(short))
        {
            Some((day, true))
        } else {
            None
        }
    })
}

fn next_weekday_on_or_after(today: Date, target: Weekday) -> Result<Date, ValidationError> {
    let delta = days_until_weekday(today.weekday(), target, true);
    add_days(today, delta)
}

fn next_weekday_after(today: Date, target: Weekday) -> Result<Date, ValidationError> {
    let delta = days_until_weekday(today.weekday(), target, false);
    add_days(today, delta)
}

fn days_until_weekday(from: Weekday, target: Weekday, allow_today: bool) -> i64 {
    let from = i64::from(from.to_monday_zero_offset());
    let target = i64::from(target.to_monday_zero_offset());
    let mut delta = (target - from).rem_euclid(7);
    if delta == 0 && !allow_today {
        delta = 7;
    }
    delta
}

fn add_days(date: Date, days: i64) -> Result<Date, ValidationError> {
    date.checked_add(days.days())
        .map_err(|_| ValidationError::Invalid {
            field: "due_date",
            reason: "date out of range",
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    fn today() -> Date {
        date(2026, 3, 11) // Wednesday
    }

    #[test]
    fn parses_core_vocabulary_and_strips_metadata() {
        let parsed = parse_quick_entry(
            "Ship docs !1 #rust @Junban ~45 dread:2 someday deadline:2026-03-12T15:30:00Z every:weekly tomorrow",
            today(),
        )
        .unwrap();
        assert_eq!(parsed.title.as_str(), "Ship docs");
        assert_eq!(parsed.due_date, Some(date(2026, 3, 12)));
        assert_eq!(parsed.priority.unwrap().get(), 1);
        assert_eq!(parsed.project_name.unwrap().as_str(), "Junban");
        assert_eq!(parsed.tag_names.len(), 1);
        assert_eq!(parsed.tag_names[0].as_str(), "rust");
        assert_eq!(parsed.estimated_minutes.unwrap().get(), 45);
        assert_eq!(parsed.dread.unwrap().get(), 2);
        assert!(parsed.someday);
        assert_eq!(parsed.deadline.unwrap().to_string(), "2026-03-12T15:30:00Z");
        assert_eq!(parsed.recurrence_rule.unwrap().as_str(), "weekly");
    }

    #[test]
    fn last_single_value_token_wins_and_tags_dedupe() {
        let parsed = parse_quick_entry("A !1 !3 #a #b #A today tomorrow", today()).unwrap();
        assert_eq!(parsed.priority.unwrap().get(), 3);
        assert_eq!(parsed.due_date, Some(date(2026, 3, 12)));
        assert_eq!(
            parsed
                .tag_names
                .iter()
                .map(TagName::as_str)
                .collect::<Vec<_>>(),
            vec!["a", "b"]
        );
    }

    #[test]
    fn weekday_and_next_weekday_are_deterministic() {
        // today is Wednesday 2026-03-11
        let mon = parse_quick_entry("Task monday", today()).unwrap();
        assert_eq!(mon.due_date, Some(date(2026, 3, 16)));
        let wed = parse_quick_entry("Task wednesday", today()).unwrap();
        assert_eq!(wed.due_date, Some(date(2026, 3, 11)));
        let next_wed = parse_quick_entry("Task next wednesday", today()).unwrap();
        assert_eq!(next_wed.due_date, Some(date(2026, 3, 18)));
        let next_mon = parse_quick_entry("Task next monday", today()).unwrap();
        assert_eq!(next_mon.due_date, Some(date(2026, 3, 16)));
    }

    #[test]
    fn invalid_recognized_values_error_and_unknown_tokens_stay() {
        assert_eq!(
            parse_quick_entry("x !5", today()).unwrap_err().field(),
            "priority"
        );
        assert_eq!(
            parse_quick_entry("x dread:9", today()).unwrap_err().field(),
            "dread"
        );
        assert_eq!(
            parse_quick_entry("x ~0", today()).unwrap_err().field(),
            "estimated_minutes"
        );
        assert_eq!(
            parse_quick_entry("x every:yearly", today())
                .unwrap_err()
                .field(),
            "recurrence_rule"
        );
        assert_eq!(
            parse_quick_entry("x deadline:not-a-time", today())
                .unwrap_err()
                .field(),
            "deadline"
        );
        assert_eq!(
            parse_quick_entry("x 2026-13-01", today())
                .unwrap_err()
                .field(),
            "due_date"
        );

        let kept = parse_quick_entry("review !later foo#bar", today()).unwrap();
        assert_eq!(kept.title.as_str(), "review !later foo#bar");
    }

    #[test]
    fn rejects_metadata_only_and_oversized_input() {
        assert_eq!(
            parse_quick_entry("!1 today", today()),
            Err(ValidationError::EmptyTitle)
        );
        let huge = format!("title {}", "x".repeat(MAX_QUICK_ENTRY_CHARS));
        assert_eq!(
            parse_quick_entry(&huge, today()).unwrap_err().field(),
            "input"
        );
    }

    #[test]
    fn order_independence_for_scattered_metadata() {
        let a = parse_quick_entry("Write !2 #x @P ~10", today()).unwrap();
        let b = parse_quick_entry("@P ~10 Write #x !2", today()).unwrap();
        assert_eq!(a.title.as_str(), b.title.as_str());
        assert_eq!(a.priority, b.priority);
        assert_eq!(a.project_name, b.project_name);
        assert_eq!(a.estimated_minutes, b.estimated_minutes);
        assert_eq!(a.tag_names, b.tag_names);
    }

    #[test]
    fn unicode_title_is_preserved() {
        let parsed = parse_quick_entry("整理 タスク !2", today()).unwrap();
        assert_eq!(parsed.title.as_str(), "整理 タスク");
        assert_eq!(parsed.priority.unwrap().get(), 2);
    }

    #[test]
    fn accepts_standalone_p_priority_tokens() {
        for level in 1..=4u8 {
            let lower =
                parse_quick_entry(&format!("Dogfood priority today p{level}"), today()).unwrap();
            assert_eq!(lower.title.as_str(), "Dogfood priority");
            assert_eq!(lower.due_date, Some(today()));
            assert_eq!(lower.priority.unwrap().get(), level);

            let upper = parse_quick_entry(&format!("Ship P{level}"), today()).unwrap();
            assert_eq!(upper.title.as_str(), "Ship");
            assert_eq!(upper.priority.unwrap().get(), level);
        }

        // Last priority token wins across both spellings.
        let mixed = parse_quick_entry("A p1 !3 p2", today()).unwrap();
        assert_eq!(mixed.title.as_str(), "A");
        assert_eq!(mixed.priority.unwrap().get(), 2);
    }

    #[test]
    fn rejects_embedded_and_malformed_p_priority_lookalikes() {
        // Embedded / longer tokens stay in the title (not priority forms).
        let embedded = parse_quick_entry("review prep2 p10 p0 p5", today()).unwrap();
        assert_eq!(embedded.title.as_str(), "review prep2 p10 p0 p5");
        assert!(embedded.priority.is_none());

        // Bang form still validates range; p-form only matches 1–4.
        assert_eq!(
            parse_quick_entry("x !5", today()).unwrap_err().field(),
            "priority"
        );
        let bang = parse_quick_entry("keep !1", today()).unwrap();
        assert_eq!(bang.priority.unwrap().get(), 1);
        assert_eq!(bang.title.as_str(), "keep");
    }
}
