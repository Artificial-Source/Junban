//! Recognize temporal phrases against the supplied civil reference; preserve
//! ordinary title words that resemble dates.

use jiff::{SignedDuration, civil::time};

use super::{
    Date, DateTime, QuickEntryField, QuickEntryReference, Time, ToSpan, ValidationError, Weekday,
    add_days, looks_like_iso_date, next_weekday_after, next_weekday_on_or_after, parse_weekday,
    trim_temporal_punctuation, validate_temporal_phrase,
};

enum When {
    Day(Date),
    Clock(Time),
    Both(DateTime),
}

fn is(word: &str, choices: &[&str]) -> bool {
    choices.iter().any(|s| word.eq_ignore_ascii_case(s))
}

fn invalid_date() -> ValidationError {
    ValidationError::InvalidFormat {
        field: "due_date",
        expected: "a valid calendar date",
    }
}

fn invalid_time() -> ValidationError {
    ValidationError::InvalidFormat {
        field: "due_time",
        expected: "a valid time such as 3pm or 15:30",
    }
}

fn month(word: &str) -> Option<i8> {
    [
        "january",
        "february",
        "march",
        "april",
        "may",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
    ]
    .iter()
    .position(|name| word.eq_ignore_ascii_case(name) || word.eq_ignore_ascii_case(&name[..3]))
    .map(|i| (i + 1) as i8)
}

const MAX_UNIT_WORDS: usize = 3;

fn clock(words: &[&str], explicit: bool) -> Result<Option<Time>, ValidationError> {
    let (words, explicit) = match words {
        [at, rest @ ..] if at.eq_ignore_ascii_case("at") => (rest, true),
        other => (other, explicit),
    };
    let (raw, separate) = match words {
        [word] => (*word, None),
        [word, marker] if is(trim_temporal_punctuation(marker), &["am", "pm"]) => {
            (*word, Some(trim_temporal_punctuation(marker)))
        }
        _ => return Ok(None),
    };
    let word = trim_temporal_punctuation(raw);
    if separate.is_none() && is(word, &["noon", "midnight"]) {
        let hour = if word.eq_ignore_ascii_case("noon") {
            12
        } else {
            0
        };
        return Ok(Some(time(hour, 0, 0, 0)));
    }
    let suffix = word
        .get(word.len().saturating_sub(2)..)
        .filter(|s| is(s, &["am", "pm"]));
    let number = suffix.map_or(word, |_| &word[..word.len() - 2]);
    let marker = suffix.or(separate);
    if !number.as_bytes().first().is_some_and(u8::is_ascii_digit)
        || (marker.is_none() && !number.contains(':'))
    {
        return Ok(None);
    }
    // Without a time cue, an invalid clock can be a score or elapsed time in the title.
    let invalid = || {
        if explicit || marker.is_some() {
            Err(invalid_time())
        } else {
            Ok(None)
        }
    };
    let (hours, minutes) = number.split_once(':').unwrap_or((number, "00"));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !(1..=2).contains(&hours.len())
        || minutes.len() != 2
        || !digits(hours)
        || !digits(minutes)
        || (suffix.is_some() && separate.is_some())
    {
        return invalid();
    }
    let mut hour: i8 = hours.parse().map_err(|_| invalid_time())?;
    if let Some(marker) = marker {
        if !(1..=12).contains(&hour) {
            return Err(invalid_time());
        }
        hour = hour % 12
            + if marker.eq_ignore_ascii_case("pm") {
                12
            } else {
                0
            };
    }
    match Time::new(hour, minutes.parse().map_err(|_| invalid_time())?, 0, 0) {
        Ok(time) => Ok(Some(time)),
        Err(_) => invalid(),
    }
}

fn relative_clock(
    reference: QuickEntryReference<'_>,
    seconds: i64,
) -> Result<When, ValidationError> {
    let now = reference.now.ok_or(ValidationError::Invalid {
        field: "due_time",
        reason: "a relative time needs a reference clock in the profile timezone",
    })?;
    let future = now
        .checked_add(SignedDuration::from_secs(seconds))
        .map_err(|_| invalid_time())?;
    let local = future.date().at(future.hour(), future.minute(), 0, 0);
    // The saved wall time cannot distinguish two occurrences of a fall-back hour.
    // Don't claim the earlier instant when the elapsed interval lands on the later one.
    if future
        .time_zone()
        .to_zoned_datetime(local)
        .map_err(|_| invalid_time())?
        .offset()
        != future.offset()
    {
        return Err(ValidationError::Invalid {
            field: "due_time",
            reason: "this relative time falls in the second occurrence of a repeated hour; choose an unambiguous time",
        });
    }
    Ok(When::Both(local))
}

enum DateCue {
    Due { connector: bool },
    Deadline,
}

/// Match an entire unit, never a prefix: an invalid date in the prose before
/// a real suffix isn't a reason to reject the task.
fn unit(
    words: &[&str],
    reference: QuickEntryReference<'_>,
    cue: DateCue,
) -> Result<Option<When>, ValidationError> {
    let Some(raw) = words.first() else {
        return Ok(None);
    };
    let first = trim_temporal_punctuation(raw);
    let next = words.get(1).map_or("", |s| trim_temporal_punctuation(s));
    let third = words.get(2).map_or("", |s| trim_temporal_punctuation(s));
    let today = reference.today;
    if let Some(time) = clock(words, matches!(cue, DateCue::Deadline))? {
        return Ok(Some(When::Clock(time)));
    }
    let n = words.len();
    if n == 1 && is(first, &["now", "nw"]) {
        return relative_clock(reference, 0).map(Some);
    }
    let day = if n == 1 && is(first, &["today", "tod"]) {
        today
    } else if n == 1 && is(first, &["tomorrow", "tom"]) {
        add_days(today, 1)?
    } else if n == 1 && is(first, &["yesterday", "yd"]) {
        add_days(today, -1)?
    } else if n == 1 && looks_like_iso_date(first) {
        first.parse().map_err(|_| invalid_date())?
    } else if n == 2 && is(first, &["next", "nxt"]) {
        if let Some((day, _)) = parse_weekday(next) {
            next_weekday_after(today, day)?
        } else if is(next, &["week", "wk"]) {
            add_days(today, 7)?
        } else if is(next, &["month"]) {
            today.checked_add(1.month()).map_err(|_| invalid_date())?
        } else {
            return Ok(None);
        }
    } else if n == 2 && first.eq_ignore_ascii_case("this") && next.eq_ignore_ascii_case("weekend") {
        next_weekday_on_or_after(today, Weekday::Saturday)?
    } else if (n == 1 && is(first, &["eom", "eow", "eod"]))
        || (n == 3 && first.eq_ignore_ascii_case("end") && next.eq_ignore_ascii_case("of"))
    {
        let period = if n == 1 { first } else { third };
        if is(period, &["day", "eod"]) {
            return Ok(Some(When::Both(today.at(23, 59, 0, 0))));
        }
        if is(period, &["month", "eom"]) {
            today.last_of_month()
        } else if is(period, &["week", "eow"]) {
            next_weekday_on_or_after(today, Weekday::Sunday)?
        } else {
            return Ok(None);
        }
    } else if n == 3
        && first.eq_ignore_ascii_case("in")
        && !next.is_empty()
        && next.bytes().all(|b| b.is_ascii_digit())
        && is(
            third,
            &[
                "day", "days", "week", "weeks", "hour", "hours", "minute", "minutes",
            ],
        )
    {
        let n = i64::from(next.parse::<u32>().map_err(|_| invalid_date())?);
        if is(third, &["minute", "minutes", "hour", "hours"]) {
            let seconds = n * if is(third, &["hour", "hours"]) {
                3600
            } else {
                60
            };
            return relative_clock(reference, seconds).map(Some);
        }
        let days = n * if is(third, &["week", "weeks"]) { 7 } else { 1 };
        let delta = jiff::Span::new()
            .try_days(days)
            .map_err(|_| invalid_date())?;
        today.checked_add(delta).map_err(|_| invalid_date())?
    } else if let Some(month) = month(first)
        && (n == 2 || (n == 3 && third.len() == 4 && third.bytes().all(|b| b.is_ascii_digit())))
        && (1..=2).contains(&next.len())
        && next.bytes().all(|b| b.is_ascii_digit())
    {
        let day = next.parse::<i8>().map_err(|_| invalid_date())?;
        let y = if n == 3 {
            third.parse().map_err(|_| invalid_date())?
        } else {
            today.year() + i16::from((month, day) < (today.month(), today.day()))
        };
        Date::new(y, month, day).map_err(|_| invalid_date())?
    } else if n == 1
        && let Some((weekday, abbreviated)) = parse_weekday(first)
    {
        // A capitalized short name without a date cue can be a noun ("Buy Sun").
        if abbreviated
            && matches!(cue, DateCue::Due { connector: false })
            && first.as_bytes()[0].is_ascii_uppercase()
        {
            return Ok(None);
        }
        next_weekday_on_or_after(today, weekday)?
    } else {
        return Ok(None);
    };
    Ok(Some(When::Day(day)))
}

fn longest_prefix<T>(
    words: &[&str],
    mut parse: impl FnMut(&[&str]) -> Result<Option<T>, ValidationError>,
) -> Result<Option<(T, usize)>, ValidationError> {
    for len in (1..=words.len().min(MAX_UNIT_WORDS)).rev() {
        if let Some(value) = parse(&words[..len])? {
            return Ok(Some((value, len)));
        }
    }
    Ok(None)
}

/// A recurrence qualifier can follow a schedule, but not unrelated title words.
pub(super) fn only_schedule_words(mut words: &[&str], reference: QuickEntryReference<'_>) -> bool {
    while let [first, rest @ ..] = words {
        if trim_temporal_punctuation(first).eq_ignore_ascii_case("someday") {
            words = rest;
            continue;
        }
        let connector = is(first, &["by", "on", "before"]);
        let phrase = if connector { rest } else { words };
        // Only classify the intervening words here. A malformed date in unrelated
        // title prose must not reject the entry just because a qualifier follows.
        let count = (1..=phrase.len().min(MAX_UNIT_WORDS)).rev().find(|&len| {
            !matches!(
                unit(&phrase[..len], reference, DateCue::Due { connector }),
                Ok(None)
            )
        });
        let Some(count) = count else {
            return false;
        };
        words = &phrase[count..];
    }
    true
}

pub(super) fn deadline(
    words: &[&str],
    reference: QuickEntryReference<'_>,
) -> Result<Option<(DateTime, usize)>, ValidationError> {
    let connector = usize::from(
        words
            .first()
            .is_some_and(|s| is(s, &["by", "on", "before"])),
    );
    let Some((when, len)) = longest_prefix(&words[connector..], |words| {
        unit(words, reference, DateCue::Deadline)
    })?
    else {
        return Ok(None);
    };
    let len = len + connector;
    Ok(Some(match when {
        When::Both(local) => (local, len),
        When::Clock(clock) => (reference.today.to_datetime(clock), len),
        When::Day(day) => match longest_prefix(&words[len..], |p| clock(p, true))? {
            Some((time, n)) => (day.to_datetime(time), len + n),
            None if words.get(len).is_some_and(|w| w.eq_ignore_ascii_case("at")) => {
                return Err(invalid_time());
            }
            // Date-only English deadlines use the parser's noon convention, in the profile zone.
            None => (day.at(12, 0, 0, 0), len),
        },
    }))
}

/// Work inward from the end: words such as "Friday Harbor" remain a title.
/// Each calendar unit is at most three words plus one optional connector.
pub(super) fn consume_suffix<const ANNOTATE: bool, F>(
    input: &str,
    parts: &mut Vec<&str>,
    reference: QuickEntryReference<'_>,
    someday: &mut bool,
    mut emit: F,
) -> Result<(Option<Date>, Option<Time>), ValidationError>
where
    F: FnMut(QuickEntryField, &str, &str),
{
    let (mut day, mut clock) = (None, None);
    let mut end = parts.len();
    while end > 0 {
        let mut indices = [0; MAX_UNIT_WORDS + 1];
        let mut words = [""; MAX_UNIT_WORDS + 1];
        let mut start = words.len();
        for (i, word) in parts[..end]
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, w)| !w.starts_with('\\'))
            .take(words.len())
        {
            start -= 1;
            indices[start] = i;
            words[start] = word;
        }
        if start == words.len() {
            break;
        }
        let last = words.len() - 1;
        let mut field = QuickEntryField::DueDate;
        let from = if trim_temporal_punctuation(words[last]).eq_ignore_ascii_case("someday") {
            *someday = true;
            field = QuickEntryField::Someday;
            last
        } else {
            let mut found = None;
            for i in start..=last {
                let connector = is(words[i], &["by", "on", "before"]);
                let phrase = &words[i + usize::from(connector)..];
                if let Some(when) = unit(phrase, reference, DateCue::Due { connector })? {
                    // Validate before removing a connector: 'every two weeks on Friday' must not become a one-off.
                    if connector {
                        validate_temporal_phrase(&parts[..indices[i + 1]])?;
                    }
                    match when {
                        When::Day(value) => {
                            day.get_or_insert(value);
                        }
                        When::Clock(value) => {
                            clock.get_or_insert(value);
                        }
                        When::Both(value) => {
                            day.get_or_insert(value.date());
                            clock.get_or_insert(value.time());
                        }
                    }
                    found = Some(i);
                    break;
                }
            }
            let Some(i) = found else {
                if parse_weekday(trim_temporal_punctuation(words[last])).is_some() {
                    validate_temporal_phrase(&parts[..indices[last]])?;
                }
                break;
            };
            i
        };
        validate_temporal_phrase(&parts[..indices[from]])?;
        if ANNOTATE {
            let mut first = words[from];
            let mut prev = first;
            let base = input.as_ptr().addr();
            for &word in &words[from + 1..] {
                let gap =
                    &input[prev.as_ptr().addr() - base + prev.len()..word.as_ptr().addr() - base];
                if !gap.chars().all(char::is_whitespace) {
                    emit(field, first, prev);
                    first = word;
                }
                prev = word;
            }
            emit(field, first, prev);
        }
        for &index in &indices[from..] {
            parts[index] = "";
        }
        end = indices[from];
    }
    parts.retain(|word| !word.is_empty());
    Ok((day.or_else(|| clock.map(|_| reference.today)), clock))
}
