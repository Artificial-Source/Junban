//! Table and property coverage for quick-entry, filter, and Markdown parsers.

use jiff::civil::{Date, Time};
use junban_domain::{
    CatalogName, FilterResolveContext, ParseError, Priority, ProjectId, SectionId, TagId, TagName,
    TaskStatus, TimeZoneName, parse_filter, parse_markdown_task_line, parse_quick_entry,
    resolve_filter,
};
use proptest::prelude::*;

fn today() -> Date {
    Date::constant(2026, 3, 8) // Sunday
}

fn tz() -> TimeZoneName {
    TimeZoneName::new("America/New_York").unwrap()
}

fn assert_err_at(result: Result<impl std::fmt::Debug, ParseError>, position: usize) {
    match result {
        Err(ParseError::At {
            position: got,
            message,
        }) => {
            assert_eq!(got, position, "message={message}");
        }
        other => panic!("expected positioned error at {position}, got {other:?}"),
    }
}

#[test]
fn quick_entry_parses_full_grammar() {
    let parsed = parse_quick_entry(
        "Ship it tomorrow at 3pm !p1 ~2h @Work #Bug #Release every 2 weeks",
        today(),
        tz(),
    )
    .unwrap();
    assert_eq!(parsed.title.as_str(), "Ship it");
    assert_eq!(parsed.due_date, Some(Date::constant(2026, 3, 9)));
    assert_eq!(
        parsed.due_time.as_ref().map(|value| value.time),
        Some(Time::constant(15, 0, 0, 0))
    );
    assert_eq!(parsed.priority, Some(Priority::new(1).unwrap()));
    assert_eq!(parsed.estimated_minutes.unwrap().get(), 120);
    assert_eq!(parsed.project_name.as_deref(), Some("Work"));
    assert_eq!(
        parsed
            .tag_names
            .iter()
            .map(TagName::as_str)
            .collect::<Vec<_>>(),
        vec!["Bug", "Release"]
    );
    assert_eq!(
        parsed.recurrence_rule.as_ref().map(|rule| rule.as_str()),
        Some("every 2 weeks")
    );
}

#[test]
fn quick_entry_date_forms_and_boundaries() {
    let cases = [
        ("Task today", Date::constant(2026, 3, 8)),
        ("Task tomorrow", Date::constant(2026, 3, 9)),
        ("Task monday", Date::constant(2026, 3, 9)), // strictly next Monday
        ("Task sunday", Date::constant(2026, 3, 15)), // next week, not today
        ("Task in 1 day", Date::constant(2026, 3, 9)),
        ("Task in 2 days", Date::constant(2026, 3, 10)),
        ("Task in 1 week", Date::constant(2026, 3, 15)),
        ("Task in 2 weeks", Date::constant(2026, 3, 22)),
        ("Task 2026-03-20", Date::constant(2026, 3, 20)),
        ("Task 2024-02-29", Date::constant(2024, 2, 29)), // leap day
        ("Task 2026-01-31", Date::constant(2026, 1, 31)),
        ("Task 2026-12-31", Date::constant(2026, 12, 31)),
    ];
    for (input, expected) in cases {
        let parsed = parse_quick_entry(input, today(), tz()).unwrap();
        assert_eq!(parsed.due_date, Some(expected), "input={input}");
        assert_eq!(parsed.title.as_str(), "Task", "input={input}");
    }
}

#[test]
fn quick_entry_month_end_relative_weeks() {
    // From Jan 31, one month-ish via weeks still stays civil-correct.
    let jan31 = Date::constant(2026, 1, 31);
    let parsed = parse_quick_entry("Pay in 1 week", jan31, tz()).unwrap();
    assert_eq!(parsed.due_date, Some(Date::constant(2026, 2, 7)));
}

#[test]
fn quick_entry_time_forms_and_today_default() {
    let cases = [
        ("Call at 9", Time::constant(9, 0, 0, 0)),
        ("Call at 9:05", Time::constant(9, 5, 0, 0)),
        ("Call at 9am", Time::constant(9, 0, 0, 0)),
        ("Call at 9pm", Time::constant(21, 0, 0, 0)),
        ("Call at 12am", Time::constant(0, 0, 0, 0)),
        ("Call at 12pm", Time::constant(12, 0, 0, 0)),
        ("Call at 12:30pm", Time::constant(12, 30, 0, 0)),
        ("Call at 23:59", Time::constant(23, 59, 0, 0)),
    ];
    for (input, expected) in cases {
        let parsed = parse_quick_entry(input, today(), tz()).unwrap();
        assert_eq!(parsed.due_date, Some(today()), "input={input}");
        assert_eq!(
            parsed.due_time.as_ref().map(|value| value.time),
            Some(expected),
            "input={input}"
        );
        assert_eq!(
            parsed
                .due_time
                .as_ref()
                .map(|value| value.time_zone.as_str()),
            Some("America/New_York"),
            "input={input}"
        );
    }
}

#[test]
fn quick_entry_priority_estimate_recurrence_table() {
    let parsed = parse_quick_entry("A !p4 ~45m daily", today(), tz()).unwrap();
    assert_eq!(parsed.priority.unwrap().get(), 4);
    assert_eq!(parsed.estimated_minutes.unwrap().get(), 45);
    assert_eq!(parsed.recurrence_rule.unwrap().as_str(), "daily");

    for (input, rule) in [
        ("A weekly", "weekly"),
        ("A monthly", "monthly"),
        ("A yearly", "yearly"),
        ("A weekdays", "weekdays"),
        ("A every 1 day", "every 1 day"),
        ("A every 3 days", "every 3 days"),
        ("A EVERY 1 WEEK", "every 1 week"),
    ] {
        let parsed = parse_quick_entry(input, today(), tz()).unwrap();
        assert_eq!(
            parsed.recurrence_rule.unwrap().as_str(),
            rule,
            "input={input}"
        );
    }
}

#[test]
fn quick_entry_escapes_and_unrecognized_tokens_stay_in_title() {
    let parsed = parse_quick_entry(
        r"Email \@boss about \#launch \!p1 \~note and keep !p2",
        today(),
        tz(),
    )
    .unwrap();
    assert_eq!(
        parsed.title.as_str(),
        "Email @boss about #launch !p1 ~note and keep"
    );
    assert_eq!(parsed.priority.unwrap().get(), 2);
    assert!(parsed.project_name.is_none());
    assert!(parsed.tag_names.is_empty());
}

#[test]
fn quick_entry_project_is_one_token() {
    let parsed = parse_quick_entry("Do thing @My-Project now", today(), tz()).unwrap();
    assert_eq!(parsed.project_name.as_deref(), Some("My-Project"));
    assert_eq!(parsed.title.as_str(), "Do thing now");
}

#[test]
fn quick_entry_conflicting_and_malformed_errors_use_real_positions() {
    // "Task" = 0..4, space, "today" starts at 5, second today at 11
    assert_err_at(parse_quick_entry("Task today today", today(), tz()), 11);
    assert_err_at(parse_quick_entry("Task !p1 !p2", today(), tz()), 9);
    assert_err_at(parse_quick_entry("Task @a @b", today(), tz()), 8);
    assert_err_at(parse_quick_entry("Task #a #A", today(), tz()), 8);
    assert_err_at(parse_quick_entry("Task !p5", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task !p", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task !", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task ~0m", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task ~3x", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task ~", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task @", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task #", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task at 25:00", today(), tz()), 8);
    assert_err_at(parse_quick_entry("Task at", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task in 2 months", today(), tz()), 10);
    assert_err_at(parse_quick_entry("Task in 0 days", today(), tz()), 8);
    assert_err_at(parse_quick_entry("Task every 0 days", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task every two days", today(), tz()), 11);
    assert_err_at(parse_quick_entry("Task 2026-02-30", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task 2025-02-29", today(), tz()), 5);
    assert_err_at(parse_quick_entry("Task daily weekly", today(), tz()), 11);

    // Multibyte prefix keeps byte positions accurate.
    let input = "任务 !p5";
    let bang = input.find('!').unwrap();
    assert_err_at(parse_quick_entry(input, today(), tz()), bang);
}

#[test]
fn quick_entry_rejects_empty_title_after_directives() {
    assert!(matches!(
        parse_quick_entry("today !p1", today(), tz()),
        Err(ParseError::Message("title must not be empty"))
    ));
}

#[test]
fn filter_parse_resolve_canonical_round_trip() {
    let project_a = ProjectId::new();
    let project_b = ProjectId::new();
    let section = SectionId::new();
    let tag_a = TagId::new();
    let tag_b = TagId::new();
    let projects = [
        CatalogName {
            id: project_a,
            name: "Work",
        },
        CatalogName {
            id: project_b,
            name: "Home Base",
        },
    ];
    let sections = [CatalogName {
        id: section,
        name: "Inbox Section",
    }];
    let tags = [
        CatalogName {
            id: tag_a,
            name: "bug",
        },
        CatalogName {
            id: tag_b,
            name: "release",
        },
    ];
    let context = FilterResolveContext {
        today: today(),
        projects: &projects,
        sections: &sections,
        tags: &tags,
    };

    let input = r#"status:completed status:pending project:"Home Base" section:"Inbox Section" tag:release tag:bug priority:2 due:today someday:false write docs"#;
    let unresolved = parse_filter(input).unwrap();
    let (query, canonical) = resolve_filter(&unresolved, context).unwrap();

    assert_eq!(
        query.filter.statuses,
        vec![TaskStatus::Pending, TaskStatus::Completed]
    );
    assert_eq!(query.filter.project_id, Some(Some(project_b)));
    assert_eq!(query.filter.section_id, Some(Some(section)));
    assert_eq!(query.filter.priority.unwrap().get(), 2);
    assert_eq!(query.filter.due_on, Some(today()));
    assert_eq!(query.filter.someday, Some(false));
    assert_eq!(query.filter.search.as_deref(), Some("write docs"));
    // Tags AND, sorted by ID for determinism.
    let mut expected_tags = vec![tag_a, tag_b];
    expected_tags.sort_by_key(|id| id.as_uuid());
    assert_eq!(query.filter.tag_ids, expected_tags);

    // Canonical order is fixed; round-trip parse-resolve matches exactly.
    let again = parse_filter(canonical.as_str()).unwrap();
    let (query2, canonical2) = resolve_filter(&again, context).unwrap();
    assert_eq!(query, query2);
    assert_eq!(canonical, canonical2);
}

#[test]
fn filter_due_forms_and_project_none() {
    let context = FilterResolveContext {
        today: today(),
        projects: &[],
        sections: &[],
        tags: &[],
    };

    let cases = [
        ("due:tomorrow", Some(Date::constant(2026, 3, 9)), None, None),
        ("due:overdue", None, Some(today()), None),
        (
            "due:week",
            None,
            Some(Date::constant(2026, 3, 16)),
            Some(today()),
        ),
        (
            "due:2026-04-01",
            Some(Date::constant(2026, 4, 1)),
            None,
            None,
        ),
        (
            "due_before:2026-04-01",
            None,
            Some(Date::constant(2026, 4, 1)),
            None,
        ),
        (
            "due_after:2026-04-01",
            None,
            None,
            Some(Date::constant(2026, 4, 1)),
        ),
        (
            "due_on:2026-04-01",
            Some(Date::constant(2026, 4, 1)),
            None,
            None,
        ),
    ];
    for (input, on, before, after) in cases {
        let unresolved = parse_filter(input).unwrap();
        let (query, canonical) = resolve_filter(&unresolved, context).unwrap();
        assert_eq!(query.filter.due_on, on, "input={input}");
        assert_eq!(query.filter.due_before, before, "input={input}");
        assert_eq!(query.filter.due_after, after, "input={input}");
        let (query2, canonical2) =
            resolve_filter(&parse_filter(canonical.as_str()).unwrap(), context).unwrap();
        assert_eq!(query, query2, "input={input}");
        assert_eq!(canonical, canonical2, "input={input}");
    }

    let unresolved = parse_filter("project:none").unwrap();
    let (query, _) = resolve_filter(&unresolved, context).unwrap();
    assert_eq!(query.filter.project_id, Some(None));
}

#[test]
fn filter_unknown_ambiguous_and_positioned_errors() {
    let project = ProjectId::new();
    let twin_a = ProjectId::new();
    let twin_b = ProjectId::new();
    let tag = TagId::new();
    let projects = [
        CatalogName {
            id: project,
            name: "Work",
        },
        CatalogName {
            id: twin_a,
            name: "Twin",
        },
        CatalogName {
            id: twin_b,
            name: "twin",
        },
    ];
    let tags = [CatalogName {
        id: tag,
        name: "bug",
    }];
    let context = FilterResolveContext {
        today: today(),
        projects: &projects,
        sections: &[],
        tags: &tags,
    };

    assert!(matches!(
        parse_filter(""),
        Err(ParseError::Message("query must not be empty"))
    ));
    assert!(matches!(
        parse_filter("   "),
        Err(ParseError::Message("query must not be empty"))
    ));
    assert_err_at(parse_filter("foo:bar"), 0);
    assert_err_at(parse_filter("status:pending priority:9"), 24);
    assert_err_at(parse_filter("status:pending status:pending"), 22);
    assert_err_at(parse_filter("priority:1 priority:2"), 20);
    assert_err_at(parse_filter("due:today due:tomorrow"), 14);
    assert_err_at(parse_filter("project:\"unterminated"), 8);
    assert_err_at(parse_filter("status:nope"), 7);
    assert_err_at(parse_filter("due:2026-02-30"), 4);

    let unknown = parse_filter("project:Missing").unwrap();
    assert_err_at(resolve_filter(&unknown, context), 8);

    let ambiguous = parse_filter("project:Twin").unwrap();
    assert_err_at(resolve_filter(&ambiguous, context), 8);

    let dup_tag = parse_filter("tag:bug tag:BUG").unwrap();
    assert_err_at(resolve_filter(&dup_tag, context), 12);

    // Residual search positions and clause-after-search rejection.
    let with_search = parse_filter("hello world").unwrap();
    assert_eq!(with_search.search.as_deref(), Some("hello world"));
    assert_eq!(with_search.search_position, Some(0));
    assert_err_at(parse_filter("hello status:pending"), 6);
}

#[test]
fn filter_quoted_catalog_values_and_priority_aliases() {
    let project = ProjectId::new();
    let projects = [CatalogName {
        id: project,
        name: "Q2 Plan",
    }];
    let context = FilterResolveContext {
        today: today(),
        projects: &projects,
        sections: &[],
        tags: &[],
    };
    let unresolved = parse_filter(r#"project:"Q2 Plan" priority:p3"#).unwrap();
    let (query, canonical) = resolve_filter(&unresolved, context).unwrap();
    assert_eq!(query.filter.project_id, Some(Some(project)));
    assert_eq!(query.filter.priority.unwrap().get(), 3);
    let (query2, _) = resolve_filter(&parse_filter(canonical.as_str()).unwrap(), context).unwrap();
    assert_eq!(query, query2);
}

#[test]
fn markdown_checkbox_statuses_and_indent() {
    let pending = parse_markdown_task_line("- [ ] Buy milk").unwrap();
    assert_eq!(pending.indent, 0);
    assert_eq!(pending.status, TaskStatus::Pending);
    assert_eq!(pending.title.as_str(), "Buy milk");

    let completed = parse_markdown_task_line("  * [x] Done").unwrap();
    assert_eq!(completed.indent, 2);
    assert_eq!(completed.status, TaskStatus::Completed);
    assert_eq!(completed.title.as_str(), "Done");

    let completed_upper = parse_markdown_task_line("\t+ [X] Done").unwrap();
    assert_eq!(completed_upper.indent, 1);
    assert_eq!(completed_upper.status, TaskStatus::Completed);

    let cancelled = parse_markdown_task_line("- [-] Dropped").unwrap();
    assert_eq!(cancelled.status, TaskStatus::Cancelled);
    assert_eq!(cancelled.title.as_str(), "Dropped");
}

#[test]
fn markdown_rejects_newlines_and_malformed_lines() {
    assert!(matches!(
        parse_markdown_task_line("- [ ] one\ntwo"),
        Err(ParseError::Message("embedded newline"))
    ));
    assert!(matches!(
        parse_markdown_task_line("- [ ] one\r"),
        Err(ParseError::Message("embedded newline"))
    ));
    assert_err_at(parse_markdown_task_line("no marker"), 0);
    assert_err_at(parse_markdown_task_line("- no box"), 2);
    assert_err_at(parse_markdown_task_line("- [z] bad"), 2);
    assert_err_at(parse_markdown_task_line("- [ ]"), 5);
    assert_err_at(parse_markdown_task_line("- [] empty mark"), 2);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn quick_entry_never_panics_on_arbitrary_utf8(
        input in "\\PC{0,80}",
        year in 1970i16..=2100,
        month in 1i8..=12,
        day in 1i8..=28,
    ) {
        let date = Date::new(year, month, day).unwrap();
        let zone = TimeZoneName::new("UTC").unwrap();
        let _ = parse_quick_entry(&input, date, zone);
    }

    #[test]
    fn filter_never_panics_on_arbitrary_utf8(input in "\\PC{0,80}") {
        let _ = parse_filter(&input);
    }

    #[test]
    fn markdown_never_panics_on_arbitrary_utf8(input in "\\PC{0,80}") {
        let _ = parse_markdown_task_line(&input);
    }

    #[test]
    fn filter_canonical_values_round_trip(
        status_pending in any::<bool>(),
        status_completed in any::<bool>(),
        priority in 1u8..=4,
        someday in any::<bool>(),
        use_project_none in any::<bool>(),
        due_kind in 0u8..5,
        search in proptest::option::of("[a-z]{1,8}"),
    ) {
        let project = ProjectId::new();
        let tag = TagId::new();
        let projects = [CatalogName {
            id: project,
            name: "Work",
        }];
        let tags = [CatalogName {
            id: tag,
            name: "bug",
        }];
        let context = FilterResolveContext {
            today: today(),
            projects: &projects,
            sections: &[],
            tags: &tags,
        };

        let mut parts = Vec::new();
        if status_pending {
            parts.push("status:pending".to_owned());
        }
        if status_completed {
            parts.push("status:completed".to_owned());
        }
        if use_project_none {
            parts.push("project:none".to_owned());
        } else {
            parts.push("project:Work".to_owned());
        }
        parts.push("tag:bug".to_owned());
        parts.push(format!("priority:{priority}"));
        parts.push(match due_kind {
            0 => "due:today".to_owned(),
            1 => "due:tomorrow".to_owned(),
            2 => "due:overdue".to_owned(),
            3 => "due:week".to_owned(),
            _ => "due:2026-08-01".to_owned(),
        });
        parts.push(format!("someday:{someday}"));
        if let Some(search) = search {
            parts.push(search);
        }
        let input = parts.join(" ");
        let unresolved = parse_filter(&input).unwrap();
        let (query, canonical) = resolve_filter(&unresolved, context).unwrap();
        let (query2, canonical2) =
            resolve_filter(&parse_filter(canonical.as_str()).unwrap(), context).unwrap();
        prop_assert_eq!(query, query2);
        prop_assert_eq!(canonical.as_str(), canonical2.as_str());
    }
}
