use std::str::SplitWhitespace;

use super::{
    EstimatedMinutes, QuickEntryReference, RecurrenceRule, TokenEffect, ValidationError, calendar,
    trim_temporal_punctuation,
};

/// Metadata that can appear before, inside, or after the task title.
pub(super) fn explicit<'a>(
    token: &'a str,
    rest: &mut SplitWhitespace<'a>,
    reference: QuickEntryReference<'_>,
) -> Result<Option<(TokenEffect, &'a str)>, ValidationError> {
    let word = trim_temporal_punctuation(token);
    if token.eq_ignore_ascii_case("deadline") || token.starts_with("!!") {
        let keyword = token.eq_ignore_ascii_case("deadline");
        let mut following = rest.clone();
        let first = if keyword {
            following.next().unwrap_or("")
        } else {
            &token[2..]
        };
        // One date phrase followed by an optional clock (e.g. March 20 2027 at 3:30 pm).
        let mut words = [""; 7];
        words[0] = first;
        let mut len = 1;
        for (slot, word) in words[1..].iter_mut().zip(following) {
            *slot = word;
            len += 1;
        }
        let invalid = || ValidationError::InvalidFormat {
            field: "deadline",
            expected: "a date or a date and time, for example deadline Friday at 3pm",
        };
        if let Some((local, count)) =
            calendar::deadline(&words[..len], reference).map_err(|_| invalid())?
        {
            let consumed = count - usize::from(!keyword);
            let last = consumed
                .checked_sub(1)
                .and_then(|n| rest.nth(n))
                .unwrap_or(token);
            return Ok(Some((TokenEffect::CivilDeadline(local), last)));
        }
        // Bare "deadline" is also a noun ("extend the deadline").
        return if keyword { Ok(None) } else { Err(invalid()) };
    }

    let mut following = rest.clone();
    let (rule, last) = if word.eq_ignore_ascii_case("every") {
        let Some(next) = following.next() else {
            return Ok(None);
        };
        if let Some(rule) = [("day", "daily"), ("week", "weekly"), ("month", "monthly")]
            .into_iter()
            .find_map(|(unit, rule)| {
                trim_temporal_punctuation(next)
                    .eq_ignore_ascii_case(unit)
                    .then_some(rule)
            })
        {
            (RecurrenceRule::new(rule)?, next)
        } else if next.bytes().all(|b| b.is_ascii_digit()) {
            let Some(unit) = following.next() else {
                return Ok(None);
            };
            let rule =
                RecurrenceRule::new(format!("every {next} {}", trim_temporal_punctuation(unit)))?;
            (rule, unit)
        } else {
            return Ok(None);
        }
    } else if ["daily", "weekly", "monthly", "weekdays"]
        .iter()
        .any(|s| word.eq_ignore_ascii_case(s))
    {
        (RecurrenceRule::new(word)?, token)
    } else {
        return Ok(None);
    };
    if following.clone().next().is_some_and(|next| {
        ["on", "except", "until"]
            .iter()
            .any(|s| next.eq_ignore_ascii_case(s))
    }) {
        return Err(ValidationError::Invalid {
            field: "recurrence_rule",
            reason: "qualified recurrence rules are not supported",
        });
    }
    *rest = following;
    Ok(Some((TokenEffect::Recurrence(rule), last)))
}

pub(super) fn duration(raw: &str) -> Result<EstimatedMinutes, ValidationError> {
    let invalid = || ValidationError::InvalidFormat {
        field: "estimated_minutes",
        expected: "positive minutes or a duration such as ~1.5h or ~1h30m",
    };
    let uint = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| s.parse::<u32>().ok())
            .flatten()
    };
    let value = if let Some((hours, minutes)) = raw
        .split_once(['h', 'H'])
        .filter(|(_, tail)| !tail.is_empty())
    {
        let minutes = minutes
            .strip_suffix(['m', 'M'])
            .and_then(uint)
            .ok_or_else(invalid)?;
        uint(hours)
            .and_then(|h| h.checked_mul(60))
            .and_then(|m| m.checked_add(minutes))
            .ok_or_else(invalid)?
    } else if let Some(number) = raw.strip_suffix(['m', 'M', 'h', 'H']) {
        // Decimal hours/minutes round to the nearest whole minute. Never accept signs,
        // exponents, infinities or trailing junk as estimates.
        let (whole, fraction) = number.split_once('.').unwrap_or((number, "0"));
        if whole.is_empty()
            || fraction.is_empty()
            || !whole
                .bytes()
                .chain(fraction.bytes())
                .all(|b| b.is_ascii_digit())
        {
            return Err(invalid());
        }
        let scale = if raw.ends_with(['h', 'H']) { 60.0 } else { 1.0 };
        let minutes = (number.parse::<f64>().map_err(|_| invalid())? * scale).round();
        if minutes > f64::from(u32::MAX) {
            return Err(invalid());
        }
        minutes as u32
    } else {
        if raw.len() > 1 && raw.starts_with('0') {
            return Err(invalid());
        }
        uint(raw).ok_or_else(invalid)?
    };
    EstimatedMinutes::new(value)
}
