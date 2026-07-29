//! Saved-filter and search query parser.
//!
//! Parsing yields an unresolved typed form with real byte positions. Resolution maps
//! catalog names to IDs against caller-supplied slices and builds both [`TaskQuery`] and a
//! deterministic canonical [`FilterQuery`].

use jiff::{ToSpan, civil::Date};

use crate::{
    FilterQuery, Priority, ProjectId, SectionId, TagId, TaskFilter, TaskQuery, TaskStatus,
    parse::{ParseError, eq_ignore_ascii_case},
};

/// One catalog entry available for name resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CatalogName<'a, Id> {
    pub id: Id,
    pub name: &'a str,
}

/// Explicit resolution inputs. No global catalog or clock is consulted.
#[derive(Debug, Clone, Copy)]
pub struct FilterResolveContext<'a> {
    pub today: Date,
    pub projects: &'a [CatalogName<'a, ProjectId>],
    pub sections: &'a [CatalogName<'a, SectionId>],
    pub tags: &'a [CatalogName<'a, TagId>],
}

/// Unresolved filter produced by [`parse_filter`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnresolvedFilter {
    pub clauses: Vec<UnresolvedFilterClause>,
    /// Residual free-text search, when present.
    pub search: Option<String>,
    /// Byte start of residual search within the original input.
    pub search_position: Option<usize>,
}

/// One typed clause with the byte span of its value (or whole clause for flags).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnresolvedFilterClause {
    Status {
        value: TaskStatus,
        position: usize,
    },
    /// `None` means unprojected / inbox (`project:none`).
    Project {
        name: Option<String>,
        position: usize,
    },
    /// `None` means no section (`section:none`).
    Section {
        name: Option<String>,
        position: usize,
    },
    Tag {
        name: String,
        position: usize,
    },
    Priority {
        value: Priority,
        position: usize,
    },
    Due {
        value: UnresolvedDue,
        position: usize,
    },
    Someday {
        value: bool,
        position: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnresolvedDue {
    On(Date),
    Before(Date),
    After(Date),
    Today,
    Tomorrow,
    Overdue,
    Week,
}

/// Parse a filter string into unresolved clauses plus residual search text.
pub fn parse_filter(input: &str) -> Result<UnresolvedFilter, ParseError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(ParseError::Message("query must not be empty"));
    }

    let mut clauses = Vec::new();
    let mut search_parts: Vec<String> = Vec::new();
    let mut search_position: Option<usize> = None;
    let mut cursor = 0usize;
    let bytes = input.as_bytes();

    while cursor < bytes.len() {
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }

        if let Some((clause, next)) = try_parse_clause(input, cursor)? {
            // Residual search must not interleave with later clauses.
            if !search_parts.is_empty() {
                return Err(ParseError::at(
                    cursor,
                    "filter clause after residual search",
                ));
            }
            clauses.push(clause);
            cursor = next;
            continue;
        }

        // Residual token (possibly quoted free text is not supported outside values).
        let (token, next) = read_residual_token(input, cursor)?;
        if search_position.is_none() {
            search_position = Some(cursor);
        }
        search_parts.push(token);
        cursor = next;
    }

    if clauses.is_empty() && search_parts.is_empty() {
        return Err(ParseError::Message("query must not be empty"));
    }

    // Reject bare unknown key:value shapes that did not parse as known clauses.
    // (Handled inside try_parse_clause.)

    detect_conflicts(&clauses)?;

    Ok(UnresolvedFilter {
        clauses,
        search: if search_parts.is_empty() {
            None
        } else {
            Some(search_parts.join(" "))
        },
        search_position,
    })
}

/// Resolve catalog names and relative due values into a query plus canonical text.
pub fn resolve_filter(
    unresolved: &UnresolvedFilter,
    context: FilterResolveContext<'_>,
) -> Result<(TaskQuery, FilterQuery), ParseError> {
    let mut statuses: Vec<(TaskStatus, usize)> = Vec::new();
    let mut project: Option<(Option<ProjectId>, usize, Option<String>)> = None;
    let mut section: Option<(Option<SectionId>, usize, Option<String>)> = None;
    let mut tags: Vec<(TagId, usize, String)> = Vec::new();
    let mut priority: Option<(Priority, usize)> = None;
    let mut due_on: Option<(Date, usize)> = None;
    let mut due_before: Option<(Date, usize)> = None;
    let mut due_after: Option<(Date, usize)> = None;
    let mut someday: Option<(bool, usize)> = None;

    for clause in &unresolved.clauses {
        match clause {
            UnresolvedFilterClause::Status { value, position } => {
                if statuses.iter().any(|(existing, _)| existing == value) {
                    return Err(ParseError::at(*position, "duplicate status"));
                }
                statuses.push((*value, *position));
            }
            UnresolvedFilterClause::Project { name, position } => {
                if project.is_some() {
                    return Err(ParseError::at(*position, "conflicting project"));
                }
                let resolved = match name {
                    None => None,
                    Some(raw) => Some(resolve_unique(raw, context.projects, *position, "project")?),
                };
                project = Some((resolved, *position, name.clone()));
            }
            UnresolvedFilterClause::Section { name, position } => {
                if section.is_some() {
                    return Err(ParseError::at(*position, "conflicting section"));
                }
                let resolved = match name {
                    None => None,
                    Some(raw) => Some(resolve_unique(raw, context.sections, *position, "section")?),
                };
                section = Some((resolved, *position, name.clone()));
            }
            UnresolvedFilterClause::Tag { name, position } => {
                let id = resolve_unique(name, context.tags, *position, "tag")?;
                if tags.iter().any(|(existing, _, _)| *existing == id) {
                    return Err(ParseError::at(*position, "duplicate tag"));
                }
                tags.push((id, *position, name.clone()));
            }
            UnresolvedFilterClause::Priority { value, position } => {
                if priority.is_some() {
                    return Err(ParseError::at(*position, "conflicting priority"));
                }
                priority = Some((*value, *position));
            }
            UnresolvedFilterClause::Due { value, position } => {
                apply_due(
                    value,
                    *position,
                    context.today,
                    &mut due_on,
                    &mut due_before,
                    &mut due_after,
                )?;
            }
            UnresolvedFilterClause::Someday { value, position } => {
                if someday.is_some() {
                    return Err(ParseError::at(*position, "conflicting someday"));
                }
                someday = Some((*value, *position));
            }
        }
    }

    // Deterministic TaskQuery field ordering.
    statuses.sort_by_key(|(status, _)| status_rank(*status));
    tags.sort_by_key(|(id, _, _)| id.as_uuid());

    let filter = TaskFilter {
        statuses: statuses.iter().map(|(status, _)| *status).collect(),
        project_id: project.as_ref().map(|(id, _, _)| *id),
        section_id: section.as_ref().map(|(id, _, _)| *id),
        parent_id: None,
        tag_ids: tags.iter().map(|(id, _, _)| *id).collect(),
        priority: priority.map(|(value, _)| value),
        due_before: due_before.map(|(date, _)| date),
        due_after: due_after.map(|(date, _)| date),
        due_on: due_on.map(|(date, _)| date),
        someday: someday.map(|(value, _)| value),
        search: unresolved.search.clone(),
    };

    let query = TaskQuery {
        filter,
        sort: crate::TaskSort::default(),
        cursor: None,
        limit: None,
    };

    let canonical = render_canonical(CanonicalParts {
        statuses: &statuses,
        project: &project,
        section: &section,
        tags: &tags,
        priority,
        due_on,
        due_before,
        due_after,
        someday,
        search: unresolved.search.as_deref(),
        today: context.today,
    })?;
    let filter_query =
        FilterQuery::new(canonical).map_err(|_| ParseError::Message("canonical query too long"))?;

    Ok((query, filter_query))
}

fn status_rank(status: TaskStatus) -> u8 {
    match status {
        TaskStatus::Pending => 0,
        TaskStatus::Completed => 1,
        TaskStatus::Cancelled => 2,
    }
}

fn resolve_unique<Id: Copy + PartialEq>(
    name: &str,
    catalog: &[CatalogName<'_, Id>],
    position: usize,
    kind: &'static str,
) -> Result<Id, ParseError> {
    let mut matches = catalog
        .iter()
        .filter(|entry| eq_ignore_ascii_case(entry.name, name));
    match (matches.next(), matches.next()) {
        (None, _) => Err(ParseError::at(
            position,
            match kind {
                "project" => "unknown project",
                "section" => "unknown section",
                "tag" => "unknown tag",
                _ => "unknown name",
            },
        )),
        (Some(_), Some(_)) => Err(ParseError::at(
            position,
            match kind {
                "project" => "ambiguous project",
                "section" => "ambiguous section",
                "tag" => "ambiguous tag",
                _ => "ambiguous name",
            },
        )),
        (Some(first), None) => Ok(first.id),
    }
}

fn apply_due(
    value: &UnresolvedDue,
    position: usize,
    today: Date,
    due_on: &mut Option<(Date, usize)>,
    due_before: &mut Option<(Date, usize)>,
    due_after: &mut Option<(Date, usize)>,
) -> Result<(), ParseError> {
    let conflict = |slot: &Option<(Date, usize)>| -> Result<(), ParseError> {
        if slot.is_some() {
            Err(ParseError::at(position, "conflicting due"))
        } else {
            Ok(())
        }
    };

    match value {
        UnresolvedDue::On(date) => {
            conflict(due_on)?;
            if due_before.is_some() || due_after.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            *due_on = Some((*date, position));
        }
        UnresolvedDue::Before(date) => {
            conflict(due_before)?;
            if due_on.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            *due_before = Some((*date, position));
        }
        UnresolvedDue::After(date) => {
            conflict(due_after)?;
            if due_on.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            *due_after = Some((*date, position));
        }
        UnresolvedDue::Today => {
            conflict(due_on)?;
            if due_before.is_some() || due_after.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            *due_on = Some((today, position));
        }
        UnresolvedDue::Tomorrow => {
            conflict(due_on)?;
            if due_before.is_some() || due_after.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            let date = today
                .tomorrow()
                .map_err(|_| ParseError::at(position, "date out of range"))?;
            *due_on = Some((date, position));
        }
        UnresolvedDue::Overdue => {
            conflict(due_before)?;
            if due_on.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            *due_before = Some((today, position));
        }
        UnresolvedDue::Week => {
            // Inclusive window (today, today+7]: after today and before/on today+7 via
            // due_after=today and due_before=today+8 (exclusive upper bound at storage).
            conflict(due_after)?;
            conflict(due_before)?;
            if due_on.is_some() {
                return Err(ParseError::at(position, "conflicting due"));
            }
            let end = today
                .checked_add(8.days())
                .map_err(|_| ParseError::at(position, "date out of range"))?;
            *due_after = Some((today, position));
            *due_before = Some((end, position));
        }
    }
    Ok(())
}

struct CanonicalParts<'a> {
    statuses: &'a [(TaskStatus, usize)],
    project: &'a Option<(Option<ProjectId>, usize, Option<String>)>,
    section: &'a Option<(Option<SectionId>, usize, Option<String>)>,
    tags: &'a [(TagId, usize, String)],
    priority: Option<(Priority, usize)>,
    due_on: Option<(Date, usize)>,
    due_before: Option<(Date, usize)>,
    due_after: Option<(Date, usize)>,
    someday: Option<(bool, usize)>,
    search: Option<&'a str>,
    today: Date,
}

fn render_canonical(parts_in: CanonicalParts<'_>) -> Result<String, ParseError> {
    let CanonicalParts {
        statuses,
        project,
        section,
        tags,
        priority,
        due_on,
        due_before,
        due_after,
        someday,
        search,
        today,
    } = parts_in;
    let mut parts: Vec<String> = Vec::new();

    for (status, _) in statuses {
        parts.push(format!("status:{}", status_token(*status)));
    }

    if let Some((id, _, name)) = project {
        match (id, name) {
            (None, _) => parts.push("project:none".to_owned()),
            (Some(_), Some(name)) => parts.push(format!("project:{}", quote_value(name))),
            (Some(_), None) => return Err(ParseError::Message("missing project name")),
        }
    }

    if let Some((id, _, name)) = section {
        match (id, name) {
            (None, _) => parts.push("section:none".to_owned()),
            (Some(_), Some(name)) => parts.push(format!("section:{}", quote_value(name))),
            (Some(_), None) => return Err(ParseError::Message("missing section name")),
        }
    }

    // Tags follow resolved ID order so equivalent inputs canonicalize identically.
    for (_, _, name) in tags {
        parts.push(format!("tag:{}", quote_value(name)));
    }

    if let Some((value, _)) = priority {
        parts.push(format!("priority:{}", value.get()));
    }

    // Prefer symbolic due forms when they match today-relative values.
    match (due_on, due_before, due_after) {
        (Some((date, _)), None, None) if date == today => parts.push("due:today".to_owned()),
        (Some((date, _)), None, None) if today.tomorrow().ok() == Some(date) => {
            parts.push("due:tomorrow".to_owned())
        }
        (Some((date, _)), None, None) => {
            parts.push(format!("due:{}", format_iso(date)));
        }
        (None, Some((before, _)), None) if before == today => {
            parts.push("due:overdue".to_owned());
        }
        (None, Some((before, _)), Some((after, _)))
            if after == today && today.checked_add(8.days()).ok() == Some(before) =>
        {
            parts.push("due:week".to_owned());
        }
        (None, before, after) => {
            if let Some((date, _)) = after {
                parts.push(format!("due_after:{}", format_iso(date)));
            }
            if let Some((date, _)) = before {
                parts.push(format!("due_before:{}", format_iso(date)));
            }
        }
        _ => return Err(ParseError::Message("conflicting due")),
    }

    if let Some((value, _)) = someday {
        parts.push(format!("someday:{}", if value { "true" } else { "false" }));
    }

    if let Some(search) = search {
        parts.push(search.to_owned());
    }

    Ok(parts.join(" "))
}

fn status_token(status: TaskStatus) -> &'static str {
    match status {
        TaskStatus::Pending => "pending",
        TaskStatus::Completed => "completed",
        TaskStatus::Cancelled => "cancelled",
    }
}

fn format_iso(date: Date) -> String {
    format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day())
}

fn quote_value(value: &str) -> String {
    if needs_quotes(value) {
        let mut out = String::with_capacity(value.len() + 2);
        out.push('"');
        for ch in value.chars() {
            if ch == '"' {
                out.push('\\');
            }
            out.push(ch);
        }
        out.push('"');
        out
    } else {
        value.to_owned()
    }
}

fn needs_quotes(value: &str) -> bool {
    value.is_empty()
        || value
            .bytes()
            .any(|byte| byte.is_ascii_whitespace() || byte == b':' || byte == b'"' || byte == b'\\')
}

fn detect_conflicts(clauses: &[UnresolvedFilterClause]) -> Result<(), ParseError> {
    let mut project = false;
    let mut section = false;
    let mut priority = false;
    let mut someday = false;
    let mut due_on = false;
    let mut due_before = false;
    let mut due_after = false;
    let mut statuses: Vec<TaskStatus> = Vec::new();

    for clause in clauses {
        match clause {
            UnresolvedFilterClause::Status { value, position } => {
                if statuses.contains(value) {
                    return Err(ParseError::at(*position, "duplicate status"));
                }
                statuses.push(*value);
            }
            UnresolvedFilterClause::Project { position, .. } => {
                if project {
                    return Err(ParseError::at(*position, "conflicting project"));
                }
                project = true;
            }
            UnresolvedFilterClause::Section { position, .. } => {
                if section {
                    return Err(ParseError::at(*position, "conflicting section"));
                }
                section = true;
            }
            UnresolvedFilterClause::Tag { .. } => {
                // Duplicate tags are rejected after ID resolution so case aliases of the
                // same catalog row fail at the real value position with one rule.
            }
            UnresolvedFilterClause::Priority { position, .. } => {
                if priority {
                    return Err(ParseError::at(*position, "conflicting priority"));
                }
                priority = true;
            }
            UnresolvedFilterClause::Someday { position, .. } => {
                if someday {
                    return Err(ParseError::at(*position, "conflicting someday"));
                }
                someday = true;
            }
            UnresolvedFilterClause::Due { value, position } => match value {
                UnresolvedDue::On(_) | UnresolvedDue::Today | UnresolvedDue::Tomorrow => {
                    if due_on || due_before || due_after {
                        return Err(ParseError::at(*position, "conflicting due"));
                    }
                    due_on = true;
                }
                UnresolvedDue::Before(_) | UnresolvedDue::Overdue => {
                    if due_on || due_before {
                        return Err(ParseError::at(*position, "conflicting due"));
                    }
                    due_before = true;
                }
                UnresolvedDue::After(_) => {
                    if due_on || due_after {
                        return Err(ParseError::at(*position, "conflicting due"));
                    }
                    due_after = true;
                }
                UnresolvedDue::Week => {
                    if due_on || due_before || due_after {
                        return Err(ParseError::at(*position, "conflicting due"));
                    }
                    due_before = true;
                    due_after = true;
                }
            },
        }
    }
    Ok(())
}

fn try_parse_clause(
    input: &str,
    start: usize,
) -> Result<Option<(UnresolvedFilterClause, usize)>, ParseError> {
    let rest = &input[start..];
    let Some(colon) = rest.find(':') else {
        return Ok(None);
    };
    // Key must be a single token immediately at start with no spaces.
    let key = &rest[..colon];
    if key.is_empty() || key.bytes().any(|byte| byte.is_ascii_whitespace()) {
        return Ok(None);
    }
    // Only treat as a clause when the key is a known filter key; otherwise residual.
    let key_lower = key.to_ascii_lowercase();
    let known = matches!(
        key_lower.as_str(),
        "status"
            | "project"
            | "section"
            | "tag"
            | "priority"
            | "due"
            | "due_before"
            | "due_after"
            | "due_on"
            | "someday"
    );
    if !known {
        // Unknown key:value is an error (not residual text).
        if looks_like_key_value(key) {
            return Err(ParseError::at(start, "unknown filter key"));
        }
        return Ok(None);
    }

    let value_start = start + colon + 1;
    if value_start > input.len() {
        return Err(ParseError::at(start, "missing filter value"));
    }
    let (raw_value, value_end) = read_clause_value(input, value_start)?;
    if raw_value.is_empty() {
        return Err(ParseError::at(value_start, "missing filter value"));
    }

    let clause = match key_lower.as_str() {
        "status" => {
            let status = parse_status(&raw_value)
                .ok_or_else(|| ParseError::at(value_start, "invalid status"))?;
            UnresolvedFilterClause::Status {
                value: status,
                position: value_start,
            }
        }
        "project" => {
            let name = if eq_ignore_ascii_case(&raw_value, "none") {
                None
            } else {
                Some(raw_value)
            };
            UnresolvedFilterClause::Project {
                name,
                position: value_start,
            }
        }
        "section" => {
            let name = if eq_ignore_ascii_case(&raw_value, "none") {
                None
            } else {
                Some(raw_value)
            };
            UnresolvedFilterClause::Section {
                name,
                position: value_start,
            }
        }
        "tag" => UnresolvedFilterClause::Tag {
            name: raw_value,
            position: value_start,
        },
        "priority" => {
            let value = parse_priority_value(&raw_value)
                .ok_or_else(|| ParseError::at(value_start, "invalid priority"))?;
            UnresolvedFilterClause::Priority {
                value,
                position: value_start,
            }
        }
        "due" => {
            let value = parse_due_value(&raw_value, value_start)?;
            UnresolvedFilterClause::Due {
                value,
                position: value_start,
            }
        }
        "due_before" => {
            let date = parse_iso_date_value(&raw_value, value_start)?;
            UnresolvedFilterClause::Due {
                value: UnresolvedDue::Before(date),
                position: value_start,
            }
        }
        "due_after" => {
            let date = parse_iso_date_value(&raw_value, value_start)?;
            UnresolvedFilterClause::Due {
                value: UnresolvedDue::After(date),
                position: value_start,
            }
        }
        "due_on" => {
            let date = parse_iso_date_value(&raw_value, value_start)?;
            UnresolvedFilterClause::Due {
                value: UnresolvedDue::On(date),
                position: value_start,
            }
        }
        "someday" => {
            let value = parse_bool(&raw_value)
                .ok_or_else(|| ParseError::at(value_start, "invalid someday"))?;
            UnresolvedFilterClause::Someday {
                value,
                position: value_start,
            }
        }
        _ => return Err(ParseError::at(start, "unknown filter key")),
    };

    Ok(Some((clause, value_end)))
}

fn looks_like_key_value(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn read_clause_value(input: &str, start: usize) -> Result<(String, usize), ParseError> {
    let bytes = input.as_bytes();
    if start >= bytes.len() {
        return Err(ParseError::at(start, "missing filter value"));
    }
    if bytes[start] == b'"' {
        return read_quoted(input, start);
    }
    let mut end = start;
    while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
        end += 1;
    }
    Ok((input[start..end].to_owned(), end))
}

fn read_quoted(input: &str, start: usize) -> Result<(String, usize), ParseError> {
    let bytes = input.as_bytes();
    debug_assert_eq!(bytes.get(start), Some(&b'"'));
    let mut end = start + 1;
    let mut out = String::new();
    while end < bytes.len() {
        match bytes[end] {
            b'\\' => {
                end += 1;
                let Some(next) = bytes.get(end) else {
                    return Err(ParseError::at(start, "malformed quote"));
                };
                out.push(*next as char);
                end += 1;
            }
            b'"' => {
                end += 1;
                return Ok((out, end));
            }
            byte => {
                // Values are UTF-8; copy the next full character.
                let ch = input[end..].chars().next().unwrap();
                out.push(ch);
                end += ch.len_utf8();
                let _ = byte;
            }
        }
    }
    Err(ParseError::at(start, "malformed quote"))
}

fn read_residual_token(input: &str, start: usize) -> Result<(String, usize), ParseError> {
    let bytes = input.as_bytes();
    if start < bytes.len() && bytes[start] == b'"' {
        return Err(ParseError::at(start, "malformed quote"));
    }
    let mut end = start;
    while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
        end += 1;
    }
    // Unknown key:value in residual position is an error.
    let token = &input[start..end];
    if let Some((key, _)) = token.split_once(':')
        && looks_like_key_value(key)
    {
        return Err(ParseError::at(start, "unknown filter key"));
    }
    Ok((token.to_owned(), end))
}

fn parse_status(value: &str) -> Option<TaskStatus> {
    if eq_ignore_ascii_case(value, "pending") {
        Some(TaskStatus::Pending)
    } else if eq_ignore_ascii_case(value, "completed") {
        Some(TaskStatus::Completed)
    } else if eq_ignore_ascii_case(value, "cancelled") || eq_ignore_ascii_case(value, "canceled") {
        Some(TaskStatus::Cancelled)
    } else {
        None
    }
}

fn parse_priority_value(value: &str) -> Option<Priority> {
    let raw = value.strip_prefix(['p', 'P']).unwrap_or(value);
    let digit = raw.parse::<u8>().ok()?;
    Priority::new(digit).ok()
}

fn parse_bool(value: &str) -> Option<bool> {
    if eq_ignore_ascii_case(value, "true") || eq_ignore_ascii_case(value, "yes") {
        Some(true)
    } else if eq_ignore_ascii_case(value, "false") || eq_ignore_ascii_case(value, "no") {
        Some(false)
    } else {
        None
    }
}

fn parse_due_value(value: &str, position: usize) -> Result<UnresolvedDue, ParseError> {
    if eq_ignore_ascii_case(value, "today") {
        return Ok(UnresolvedDue::Today);
    }
    if eq_ignore_ascii_case(value, "tomorrow") {
        return Ok(UnresolvedDue::Tomorrow);
    }
    if eq_ignore_ascii_case(value, "overdue") {
        return Ok(UnresolvedDue::Overdue);
    }
    if eq_ignore_ascii_case(value, "week") {
        return Ok(UnresolvedDue::Week);
    }
    let date = parse_iso_date_value(value, position)?;
    Ok(UnresolvedDue::On(date))
}

fn parse_iso_date_value(value: &str, position: usize) -> Result<Date, ParseError> {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(ParseError::at(position, "invalid date"));
    }
    if !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..].iter().all(u8::is_ascii_digit)
    {
        return Err(ParseError::at(position, "invalid date"));
    }
    let year: i16 = value[..4]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid date"))?;
    let month: i8 = value[5..7]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid date"))?;
    let day: i8 = value[8..10]
        .parse()
        .map_err(|_| ParseError::at(position, "invalid date"))?;
    Date::new(year, month, day).map_err(|_| ParseError::at(position, "invalid date"))
}
