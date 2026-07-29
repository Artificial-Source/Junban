//! Quick-entry natural-language token parser.
//!
//! Recognized directives are removed from the title when successfully matched. Backslash
//! escapes neutralize `@`, `#`, `!`, and `~`. Callers supply civil today and the due-time
//! timezone; this module never reads a clock.

use jiff::{
    ToSpan,
    civil::{Date, Time, Weekday},
};

use crate::{
    EstimatedMinutes, LocalDueTime, Priority, RecurrenceRule, TagName, TaskTitle, TimeZoneName,
    ValidationError,
    parse::{ParseError, eq_ignore_ascii_case},
};

/// Validated quick-entry fields. Project and tags remain unresolved names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickEntry {
    pub title: TaskTitle,
    pub due_date: Option<Date>,
    pub due_time: Option<LocalDueTime>,
    pub priority: Option<Priority>,
    pub estimated_minutes: Option<EstimatedMinutes>,
    pub recurrence_rule: Option<RecurrenceRule>,
    /// Single whitespace-delimited project token without the leading `@`.
    pub project_name: Option<String>,
    /// Case-insensitively unique tag names without the leading `#`.
    pub tag_names: Vec<TagName>,
}

#[derive(Debug, Clone)]
struct Token {
    /// Lexeme after processing a single leading escape, as it appears for matching.
    text: String,
    /// True when a leading `\` neutralized a directive prefix (`@`, `#`, `!`, `~`).
    escaped: bool,
    /// Byte offset of this token in the original input.
    position: usize,
}

/// Parse quick-entry text into a title plus optional structured fields.
pub fn parse_quick_entry(
    input: &str,
    today: Date,
    time_zone: TimeZoneName,
) -> Result<QuickEntry, ParseError> {
    let tokens = tokenize(input);
    let mut due_date: Option<(Date, usize)> = None;
    let mut due_time: Option<(Time, usize)> = None;
    let mut priority: Option<(Priority, usize)> = None;
    let mut estimated: Option<(EstimatedMinutes, usize)> = None;
    let mut recurrence: Option<(RecurrenceRule, usize)> = None;
    let mut project: Option<(String, usize)> = None;
    let mut tags: Vec<(TagName, usize)> = Vec::new();
    let mut title_parts: Vec<String> = Vec::new();

    let mut index = 0usize;
    while index < tokens.len() {
        let token = &tokens[index];
        if token.escaped {
            title_parts.push(token.text.clone());
            index += 1;
            continue;
        }

        if let Some((rule, consumed)) = try_recurrence(&tokens[index..])? {
            set_unique(
                &mut recurrence,
                rule,
                tokens[index].position,
                "conflicting recurrence",
            )?;
            index += consumed;
            continue;
        }

        if let Some((date, consumed)) = try_relative_date(&tokens[index..], today)? {
            set_unique(
                &mut due_date,
                date,
                tokens[index].position,
                "conflicting due date",
            )?;
            index += consumed;
            continue;
        }

        if let Some((time, consumed)) = try_at_time(&tokens[index..])? {
            set_unique(
                &mut due_time,
                time,
                tokens[index].position,
                "conflicting due time",
            )?;
            index += consumed;
            continue;
        }

        if let Some(value) = try_priority(token)? {
            set_unique(&mut priority, value, token.position, "conflicting priority")?;
            index += 1;
            continue;
        }

        if let Some(value) = try_estimate(token)? {
            set_unique(
                &mut estimated,
                value,
                token.position,
                "conflicting estimate",
            )?;
            index += 1;
            continue;
        }

        if let Some(name) = try_project(token)? {
            set_unique(&mut project, name, token.position, "conflicting project")?;
            index += 1;
            continue;
        }

        if let Some(name) = try_tag(token)? {
            let lower = name.as_str().to_ascii_lowercase();
            if tags
                .iter()
                .any(|(existing, _)| existing.as_str().to_ascii_lowercase() == lower)
            {
                return Err(ParseError::at(token.position, "duplicate tag"));
            }
            tags.push((name, token.position));
            index += 1;
            continue;
        }

        // Bare ISO date without a keyword.
        if let Some(date) = try_iso_date(&token.text, token.position)? {
            set_unique(&mut due_date, date, token.position, "conflicting due date")?;
            index += 1;
            continue;
        }

        // Bare weekday name means strictly next occurrence.
        if let Some(date) = try_weekday_name(&token.text, today)? {
            set_unique(&mut due_date, date, token.position, "conflicting due date")?;
            index += 1;
            continue;
        }

        // Bare relative words.
        if eq_ignore_ascii_case(&token.text, "today") {
            set_unique(&mut due_date, today, token.position, "conflicting due date")?;
            index += 1;
            continue;
        }
        if eq_ignore_ascii_case(&token.text, "tomorrow") {
            let date = today
                .tomorrow()
                .map_err(|_| ParseError::at(token.position, "date out of range"))?;
            set_unique(&mut due_date, date, token.position, "conflicting due date")?;
            index += 1;
            continue;
        }

        title_parts.push(token.text.clone());
        index += 1;
    }

    // Time alone implies today when no due date was set.
    let (final_due_date, final_due_time) = match (due_date, due_time) {
        (Some((date, _)), Some((time, _))) => {
            (Some(date), Some(LocalDueTime::new(time, time_zone)))
        }
        (Some((date, _)), None) => (Some(date), None),
        (None, Some((time, _))) => (Some(today), Some(LocalDueTime::new(time, time_zone))),
        (None, None) => (None, None),
    };

    let title_raw = title_parts.join(" ");
    let title = TaskTitle::new(title_raw).map_err(|err| match err {
        ValidationError::EmptyTitle => ParseError::Message("title must not be empty"),
        ValidationError::TitleTooLong { .. } => ParseError::Message("title is too long"),
        _ => ParseError::Message("invalid title"),
    })?;

    Ok(QuickEntry {
        title,
        due_date: final_due_date,
        due_time: final_due_time,
        priority: priority.map(|(value, _)| value),
        estimated_minutes: estimated.map(|(value, _)| value),
        recurrence_rule: recurrence.map(|(value, _)| value),
        project_name: project.map(|(value, _)| value),
        tag_names: tags.into_iter().map(|(name, _)| name).collect(),
    })
}

fn set_unique<T>(
    slot: &mut Option<(T, usize)>,
    value: T,
    position: usize,
    conflict_message: &'static str,
) -> Result<(), ParseError> {
    if slot.is_some() {
        return Err(ParseError::at(position, conflict_message));
    }
    *slot = Some((value, position));
    Ok(())
}

fn tokenize(input: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let bytes = input.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        let start = index;
        while index < bytes.len() && !bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        let raw = &input[start..index];
        let (text, escaped) = unescape_token(raw);
        tokens.push(Token {
            text,
            escaped,
            position: start,
        });
    }
    tokens
}

/// Strip a single leading backslash before `@`, `#`, `!`, or `~`.
fn unescape_token(raw: &str) -> (String, bool) {
    let mut chars = raw.chars();
    if chars.next() == Some('\\')
        && let Some(next) = chars.next()
        && matches!(next, '@' | '#' | '!' | '~')
    {
        let mut text = String::with_capacity(raw.len() - 1);
        text.push(next);
        text.push_str(chars.as_str());
        return (text, true);
    }
    (raw.to_owned(), false)
}

fn try_priority(token: &Token) -> Result<Option<Priority>, ParseError> {
    let text = &token.text;
    if !text.starts_with('!') {
        return Ok(None);
    }
    // Obvious priority shape: !pN or !PN
    let rest = &text[1..];
    if rest.len() == 2
        && rest.as_bytes()[0].eq_ignore_ascii_case(&b'p')
        && rest.as_bytes()[1].is_ascii_digit()
    {
        let digit = rest.as_bytes()[1] - b'0';
        return match Priority::new(digit) {
            Ok(priority) => Ok(Some(priority)),
            Err(_) => Err(ParseError::at(token.position, "invalid priority")),
        };
    }
    if rest.is_empty() || rest.as_bytes()[0].eq_ignore_ascii_case(&b'p') {
        return Err(ParseError::at(token.position, "invalid priority"));
    }
    // `!something` that is not a priority shape remains title text.
    Ok(None)
}

fn try_estimate(token: &Token) -> Result<Option<EstimatedMinutes>, ParseError> {
    let text = &token.text;
    if !text.starts_with('~') {
        return Ok(None);
    }
    let rest = &text[1..];
    if rest.is_empty() {
        return Err(ParseError::at(token.position, "invalid estimate"));
    }
    let (digits, unit) = split_trailing_unit(rest);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        // Not an obvious estimate shape (e.g. `~foo`) — keep as title.
        if rest
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_digit())
        {
            return Err(ParseError::at(token.position, "invalid estimate"));
        }
        return Ok(None);
    }
    if digits.len() > 1 && digits.starts_with('0') {
        return Err(ParseError::at(token.position, "invalid estimate"));
    }
    let amount = digits
        .parse::<u32>()
        .map_err(|_| ParseError::at(token.position, "invalid estimate"))?;
    if amount < 1 {
        return Err(ParseError::at(token.position, "invalid estimate"));
    }
    let minutes = match unit {
        "m" | "M" => amount,
        "h" | "H" => amount
            .checked_mul(60)
            .ok_or_else(|| ParseError::at(token.position, "invalid estimate"))?,
        _ => return Err(ParseError::at(token.position, "invalid estimate")),
    };
    EstimatedMinutes::new(minutes)
        .map(Some)
        .map_err(|_| ParseError::at(token.position, "invalid estimate"))
}

fn split_trailing_unit(text: &str) -> (&str, &str) {
    let bytes = text.as_bytes();
    let Some(last) = bytes.last().copied() else {
        return ("", "");
    };
    // Estimate units are a single ASCII letter; anything else is not this shape.
    if !last.is_ascii_alphabetic() {
        return (text, "");
    }
    let unit_start = bytes.len() - 1;
    (&text[..unit_start], &text[unit_start..])
}

fn try_project(token: &Token) -> Result<Option<String>, ParseError> {
    let text = &token.text;
    if !text.starts_with('@') {
        return Ok(None);
    }
    let name = &text[1..];
    if name.is_empty() {
        return Err(ParseError::at(token.position, "empty project name"));
    }
    Ok(Some(name.to_owned()))
}

fn try_tag(token: &Token) -> Result<Option<TagName>, ParseError> {
    let text = &token.text;
    if !text.starts_with('#') {
        return Ok(None);
    }
    let name = &text[1..];
    if name.is_empty() {
        return Err(ParseError::at(token.position, "empty tag name"));
    }
    TagName::new(name)
        .map(Some)
        .map_err(|_| ParseError::at(token.position, "invalid tag name"))
}

fn try_at_time(tokens: &[Token]) -> Result<Option<(Time, usize)>, ParseError> {
    let first = match tokens.first() {
        Some(token) => token,
        None => return Ok(None),
    };
    if !eq_ignore_ascii_case(&first.text, "at") {
        return Ok(None);
    }
    let second = tokens
        .get(1)
        .ok_or_else(|| ParseError::at(first.position, "missing time after at"))?;
    if second.escaped {
        return Err(ParseError::at(second.position, "invalid time"));
    }
    let time = parse_time_token(&second.text)
        .ok_or_else(|| ParseError::at(second.position, "invalid time"))?;
    Ok(Some((time, 2)))
}

fn parse_time_token(text: &str) -> Option<Time> {
    let lower = text.to_ascii_lowercase();
    let (body, meridiem) = if let Some(body) = lower.strip_suffix("am") {
        (body, Some(false))
    } else if let Some(body) = lower.strip_suffix("pm") {
        (body, Some(true))
    } else {
        (lower.as_str(), None)
    };
    if body.is_empty() {
        return None;
    }
    let (hour_raw, minute) = if let Some((hour_part, minute_part)) = body.split_once(':') {
        if hour_part.is_empty()
            || minute_part.len() != 2
            || !hour_part.bytes().all(|byte| byte.is_ascii_digit())
            || !minute_part.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        let hour: u32 = hour_part.parse().ok()?;
        let minute: u32 = minute_part.parse().ok()?;
        (hour, minute)
    } else {
        if !body.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let hour: u32 = body.parse().ok()?;
        (hour, 0u32)
    };

    let hour = match meridiem {
        None => {
            if hour_raw > 23 {
                return None;
            }
            hour_raw
        }
        Some(false) => {
            if !(1..=12).contains(&hour_raw) {
                return None;
            }
            if hour_raw == 12 { 0 } else { hour_raw }
        }
        Some(true) => {
            if !(1..=12).contains(&hour_raw) {
                return None;
            }
            if hour_raw == 12 { 12 } else { hour_raw + 12 }
        }
    };
    if minute > 59 {
        return None;
    }
    Time::new(i8::try_from(hour).ok()?, i8::try_from(minute).ok()?, 0, 0).ok()
}

fn try_relative_date(tokens: &[Token], today: Date) -> Result<Option<(Date, usize)>, ParseError> {
    let first = match tokens.first() {
        Some(token) => token,
        None => return Ok(None),
    };
    if !eq_ignore_ascii_case(&first.text, "in") {
        return Ok(None);
    }
    let amount_token = match tokens.get(1) {
        Some(token) if !token.escaped => token,
        // `in` without a following amount stays title text when nothing follows.
        None => return Ok(None),
        Some(token) => {
            return Err(ParseError::at(token.position, "invalid relative date"));
        }
    };
    // If the next token is not digits, `in` is ordinary title text.
    if !amount_token.text.bytes().all(|byte| byte.is_ascii_digit()) || amount_token.text.is_empty()
    {
        return Ok(None);
    }
    if amount_token.text.len() > 1 && amount_token.text.starts_with('0') {
        return Err(ParseError::at(
            amount_token.position,
            "invalid relative date",
        ));
    }
    let amount = amount_token
        .text
        .parse::<i64>()
        .map_err(|_| ParseError::at(amount_token.position, "invalid relative date"))?;
    if amount < 1 {
        return Err(ParseError::at(
            amount_token.position,
            "invalid relative date",
        ));
    }
    let unit_token = tokens
        .get(2)
        .ok_or_else(|| ParseError::at(first.position, "invalid relative date"))?;
    if unit_token.escaped {
        return Err(ParseError::at(unit_token.position, "invalid relative date"));
    }
    let span = if eq_ignore_ascii_case(&unit_token.text, "day")
        || eq_ignore_ascii_case(&unit_token.text, "days")
    {
        amount.days()
    } else if eq_ignore_ascii_case(&unit_token.text, "week")
        || eq_ignore_ascii_case(&unit_token.text, "weeks")
    {
        amount.weeks()
    } else {
        return Err(ParseError::at(unit_token.position, "invalid relative date"));
    };
    let date = today
        .checked_add(span)
        .map_err(|_| ParseError::at(first.position, "date out of range"))?;
    Ok(Some((date, 3)))
}

fn try_recurrence(tokens: &[Token]) -> Result<Option<(RecurrenceRule, usize)>, ParseError> {
    let first = match tokens.first() {
        Some(token) => token,
        None => return Ok(None),
    };
    if first.escaped {
        return Ok(None);
    }

    let single = first.text.to_ascii_lowercase();
    match single.as_str() {
        "daily" | "weekly" | "monthly" | "yearly" | "weekdays" => {
            let rule = RecurrenceRule::new(&single)
                .map_err(|_| ParseError::at(first.position, "invalid recurrence"))?;
            return Ok(Some((rule, 1)));
        }
        _ => {}
    }

    if !eq_ignore_ascii_case(&first.text, "every") {
        return Ok(None);
    }

    // `every` starts a recurrence directive; require N unit.
    let amount_token = tokens
        .get(1)
        .ok_or_else(|| ParseError::at(first.position, "invalid recurrence"))?;
    if amount_token.escaped
        || amount_token.text.is_empty()
        || !amount_token.text.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(ParseError::at(amount_token.position, "invalid recurrence"));
    }
    let unit_token = tokens
        .get(2)
        .ok_or_else(|| ParseError::at(first.position, "invalid recurrence"))?;
    if unit_token.escaped {
        return Err(ParseError::at(unit_token.position, "invalid recurrence"));
    }
    let candidate = format!("every {} {}", amount_token.text, unit_token.text);
    let rule = RecurrenceRule::new(&candidate)
        .map_err(|_| ParseError::at(first.position, "invalid recurrence"))?;
    Ok(Some((rule, 3)))
}

fn try_iso_date(text: &str, position: usize) -> Result<Option<Date>, ParseError> {
    // Strict YYYY-MM-DD with digits only.
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Ok(None);
    }
    if !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..].iter().all(u8::is_ascii_digit)
    {
        return Ok(None);
    }
    let year: i16 = text[..4]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid ISO date"))?;
    let month: i8 = text[5..7]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid ISO date"))?;
    let day: i8 = text[8..10]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid ISO date"))?;
    match Date::new(year, month, day) {
        Ok(date) => Ok(Some(date)),
        Err(_) => Err(ParseError::at(position, "invalid ISO date")),
    }
}

fn try_weekday_name(text: &str, today: Date) -> Result<Option<Date>, ParseError> {
    let weekday = match text.to_ascii_lowercase().as_str() {
        "monday" => Weekday::Monday,
        "tuesday" => Weekday::Tuesday,
        "wednesday" => Weekday::Wednesday,
        "thursday" => Weekday::Thursday,
        "friday" => Weekday::Friday,
        "saturday" => Weekday::Saturday,
        "sunday" => Weekday::Sunday,
        _ => return Ok(None),
    };
    let mut days = i64::from(weekday.since(today.weekday()));
    if days == 0 {
        days = 7;
    }
    let date = today
        .checked_add(days.days())
        .map_err(|_| ParseError::Message("date out of range"))?;
    Ok(Some(date))
}
