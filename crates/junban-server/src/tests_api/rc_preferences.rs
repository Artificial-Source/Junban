//! Exercise planning with saved preferences and reservations in distinct timezones.

use super::*;

async fn patch(context: &TestContext, payload: Value) -> Response {
    mutate_json(context, Method::PATCH, "/api/v1/settings", payload, None).await
}

#[tokio::test]
async fn review_reserves_locked_work_and_slots_in_their_own_zones() {
    let date = jiff::civil::date(2027, 1, 15);
    let utc = jiff::tz::TimeZone::UTC;
    for (path, reservation) in [
        (
            "/api/v1/time-blocks",
            json!({"title":"Locked", "date":"2027-01-15", "start":"04:00", "end":"05:00", "time_zone":"America/New_York", "locked":true}),
        ),
        (
            "/api/v1/time-slots",
            json!({"title":"Reserved", "date":"2027-01-14", "start":"22:00", "end":"23:00", "time_zone":"Pacific/Pago_Pago"}),
        ),
    ] {
        let context = TestContext::new();
        let task = create_task_payload(
            &context,
            json!({"title":"Unscheduled", "estimated_minutes":60}),
        )
        .await;
        assert_eq!(
            mutate_json(&context, Method::POST, path, reservation, None)
                .await
                .status(),
            StatusCode::CREATED
        );
        let service = &context.state.service;
        let mut review = crate::schedule_preview::DaySchedule::load(
            service,
            date,
            junban_domain::WorkHours::new(540, 600).unwrap(),
            &utc,
        )
        .await
        .unwrap()
        .review(30);
        let task = service
            .get_task(junban_domain::TaskId::parse(task_id_from(&task)).unwrap())
            .await
            .unwrap();
        review.consider(vec![task], date, 30);
        let preview = review.finish(service.get_sync_state().await.unwrap());
        assert!(preview.proposed_blocks.is_empty());
        assert_eq!(preview.unplaced_minutes, 60);
    }
}

#[tokio::test]
async fn schedule_day_counts_only_overlapping_recurring_occurrences() {
    let context = TestContext::new();
    // Five candidate dates produce 2,005 occurrences, but only 401 are on the requested day.
    let date = jiff::civil::date(2027, 1, 15);
    let utc = jiff::tz::TimeZone::UTC;
    let body = json!({"title":"Before work", "date":"2027-01-08", "start":"01:00", "end":"01:15", "time_zone":"UTC", "recurrence_rule":"daily"});
    for _ in 0..401 {
        assert_eq!(
            mutate_json(
                &context,
                Method::POST,
                "/api/v1/time-blocks",
                body.clone(),
                None
            )
            .await
            .status(),
            StatusCode::CREATED
        );
    }
    let service = &context.state.service;
    let day = crate::schedule_preview::DaySchedule::load(
        service,
        date,
        junban_domain::WorkHours::DEFAULT,
        &utc,
    )
    .await
    .unwrap();
    assert_eq!(day.block_count, 401);
    assert!(day.occupied.is_empty());
}

#[tokio::test]
async fn schedule_day_identifies_an_invalid_linked_reservation_until_corrected() {
    let context = TestContext::new();
    let task = create_task_payload(
        &context,
        json!({"title":"Reserved task","estimated_minutes":60}),
    )
    .await;
    let uri = "/api/v1/time-blocks";
    let mut block = json!({"title":"Reserved", "date":"2027-03-14", "start":"01:30", "end":"03:00", "time_zone":"America/New_York", "locked":true, "task_id":task_id_from(&task)});
    let created = mutate_json(&context, Method::POST, uri, block.clone(), None).await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let id = json(created).await["event"]["primary"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    // A previous version accepted this row. Loading the timeline must still allow correcting it.
    let directory = context.into_directory();
    rusqlite::Connection::open(directory.join("profile/junban.sqlite3"))
        .unwrap()
        .execute(
            "UPDATE time_blocks SET start_time='02:30:00' WHERE id=?1",
            [&id],
        )
        .unwrap();
    let context = TestContext::open(directory);
    assert_eq!(
        patch(
            &context,
            json!({"fields":{"work_start_minute":540,"work_end_minute":600}})
        )
        .await
        .status(),
        StatusCode::OK
    );
    let instant: jiff::Timestamp = "2027-03-14T07:30:00Z".parse().unwrap();
    let owner_day = jiff::tz::TimeZone::system().to_datetime(instant).date();
    let preview_url = format!("/api/v1/time-blocks/schedule-preview?date={owner_day}");
    let preview = preview_url.as_str();
    let (status, body) = get_json(&context, preview).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "invalid_schedule_reservation");
    assert_eq!(body["error"]["fields"]["time_block_id"], id);
    block["start"] = json!("02:30");
    assert_eq!(
        mutate_json(&context, Method::POST, uri, block, None)
            .await
            .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        mutate_json(
            &context,
            Method::PATCH,
            &format!("{uri}/{id}"),
            json!({"end":"04:00"}),
            None
        )
        .await
        .status(),
        StatusCode::OK
    );
    let (status, body) = get_json(&context, preview).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["proposed_blocks"], json!([]));
}

#[tokio::test]
async fn preview_errors_use_the_documented_json_envelope() {
    let context = TestContext::new();
    for suffix in ["", "?date=2027-02-30", "?date=not-a-date"] {
        let (status, body) = get_json(
            &context,
            &format!("/api/v1/time-blocks/schedule-preview{suffix}"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "validation_error");
    }
    let extract = "/api/v1/tasks/extract-preview";
    let oversized = json!({"text":"- Review notes\n".repeat(junban_domain::MAX_BULK_IDS + 1)});
    let response = mutate_json(&context, Method::POST, extract, oversized, None).await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(json(response).await["error"]["code"], "too_many_actions");
    let doc: Value = serde_json::from_str(&openapi_json()).unwrap();
    for (path, method, statuses) in [
        (extract, "post", &["400", "401", "403", "413", "422"][..]),
        (
            "/api/v1/time-blocks/schedule-preview",
            "get",
            &["400", "401", "403", "409", "413", "422", "503"][..],
        ),
    ] {
        for status in statuses {
            assert_eq!(
                doc["paths"][path][method]["responses"][status]["content"]["application/json"]["schema"]
                    ["$ref"],
                "#/components/schemas/ErrorEnvelope"
            );
        }
    }
}

#[tokio::test]
async fn workspace_fields_preserve_concurrent_planning_and_feature_edits() {
    let context = TestContext::new();
    let (_, mut initial) = get_json(&context, "/api/v1/settings").await;
    initial["planning"]["capacity_minutes"] = json!(120);
    initial["planning"]["work_hours"] = json!({"start_minute":550,"end_minute":960});
    initial["planning"]["nudge_rules"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["kind"] == "stale_task")
        .unwrap()["threshold"] = json!(21);
    initial["features"]["task_jar_enabled"] = json!(true);
    assert_eq!(
        patch(
            &context,
            json!({"planning":initial["planning"], "features":initial["features"]})
        )
        .await
        .status(),
        StatusCode::OK
    );
    // Standard chooses which nudges are on, not their thresholds, capacity or work hours.
    let standard = json!({"fields":{"nudges_enabled":true,"eat_the_frog_enabled":false,"enabled_nudges":["overdue","approaching_deadline"]},"workflow":{"filters_enabled":false,"chords_enabled":false},"visible_views":["calendar","completed","stats","someday"]});
    assert_eq!(patch(&context, standard).await.status(), StatusCode::OK);
    assert_eq!(
        patch(&context, json!({"fields":{"work_start_minute":575}}))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        patch(&context, json!({"fields":{"work_start_minute":970}}))
            .await
            .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let (_, saved) = get_json(&context, "/api/v1/settings").await;
    assert_eq!(saved["planning"]["capacity_minutes"], 120);
    assert_eq!(
        saved["planning"]["work_hours"],
        json!({"start_minute":575,"end_minute":960})
    );
    assert_eq!(saved["features"]["task_jar_enabled"], true);
    let stale = saved["planning"]["nudge_rules"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["kind"] == "stale_task")
        .unwrap();
    assert_eq!(
        stale,
        &json!({"kind":"stale_task","enabled":false,"threshold":21})
    );
}

#[tokio::test]
async fn a_new_profile_starts_on_the_standard_preset() {
    let context = TestContext::new();
    let (_, fresh) = get_json(&context, "/api/v1/settings").await;
    assert_eq!(
        fresh["visible_views"],
        json!(["calendar", "completed", "stats", "someday"])
    );
    // Choosing Standard in "Set up workspace" changes nothing on a new profile.
    let standard = json!({"fields":{"nudges_enabled":true,"eat_the_frog_enabled":false,"enabled_nudges":["overdue","approaching_deadline"]},"workflow":{"filters_enabled":false,"chords_enabled":false},"visible_views":["calendar","completed","stats","someday"]});
    assert_eq!(patch(&context, standard).await.status(), StatusCode::OK);
    let (_, chosen) = get_json(&context, "/api/v1/settings").await;
    for section in ["visible_views", "workflow", "features", "planning"] {
        assert_eq!(chosen[section], fresh[section], "{section}");
    }
}

#[tokio::test]
async fn theme_and_task_navigation_shortcuts_can_be_rebound() {
    let context = TestContext::new();
    let (_, settings) = get_json(&context, "/api/v1/settings").await;
    let shortcuts = settings["keyboard_shortcuts"].as_array().unwrap();
    for (action, chord) in [
        ("toggle-theme", "cmd+shift+d"),
        ("next-task", "j"),
        ("previous-task", "k"),
    ] {
        assert!(shortcuts.contains(&json!({"action":action,"chord":chord})));
    }
    let custom = json!([
        {"action":"toggle-theme","chord":"g d"},
        {"action":"next-task","chord":"arrowdown"},
        {"action":"previous-task","chord":"arrowup"}
    ]);
    assert_eq!(
        patch(&context, json!({"keyboard_shortcuts":custom}))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        get_json(&context, "/api/v1/settings").await.1["keyboard_shortcuts"],
        custom
    );
}

#[tokio::test]
async fn workflow_edits_preserve_other_switches_and_old_feature_clients() {
    let context = TestContext::new();
    let (_, initial) = get_json(&context, "/api/v1/settings").await;
    for body in [
        json!({"workflow":{"filters_enabled":false,"sections_enabled":false}, "visible_views":[], "frog_morning_only":true}),
        json!({"workflow":{"board_enabled":false,"sections_enabled":true}}),
        json!({"features": initial["features"]}),
    ] {
        assert_eq!(patch(&context, body).await.status(), StatusCode::OK);
    }
    let invalid = patch(
        &context,
        json!({"visible_views":["plugins"],"frog_morning_only":false}),
    )
    .await;
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let (_, current) = get_json(&context, "/api/v1/settings").await;
    assert_eq!(
        current["workflow"],
        json!({"filters_enabled":false, "sections_enabled":true, "board_enabled":false, "duration_enabled":true,"deadlines_enabled":true,"comments_enabled":true,"chords_enabled":initial["workflow"]["chords_enabled"]})
    );
    assert_eq!(current["visible_views"], json!([]));
    assert_eq!(current["frog_morning_only"], true);
}

#[tokio::test]
async fn pin_and_unpin_change_only_the_named_view() {
    let context = TestContext::new();
    for (view, favorite) in [
        ("today", true),
        ("calendar", true),
        ("calendar", true),
        ("today", false),
    ] {
        assert_eq!(
            patch(
                &context,
                json!({"favorite_view": {"view":view,"favorite":favorite}})
            )
            .await
            .status(),
            StatusCode::OK
        );
    }
    assert_eq!(
        patch(
            &context,
            json!({"favorite_view":{"view":"/external", "favorite":false}})
        )
        .await
        .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        get_json(&context, "/api/v1/settings").await.1["favorite_views"],
        json!(["calendar"])
    );
}

#[tokio::test]
async fn timeline_choices_survive_independent_edits_and_invalid_values() {
    let context = TestContext::new();
    for updates in [
        json!({"columns":5,"grid_interval_minutes":30}),
        json!({"default_duration_minutes":45}),
    ] {
        assert_eq!(
            patch(&context, json!({"timeblocking":updates}))
                .await
                .status(),
            StatusCode::OK
        );
    }
    for updates in [
        json!({"columns":0}),
        json!({"columns":8}),
        json!({"grid_interval_minutes":17}),
        json!({"default_duration_minutes":0}),
    ] {
        assert_eq!(
            patch(&context, json!({"timeblocking":updates}))
                .await
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let (_, current) = get_json(&context, "/api/v1/settings").await;
    assert_eq!(
        current["timeblocking"],
        json!({"columns":5,"grid_interval_minutes":30,"default_duration_minutes":45})
    );
}

#[tokio::test]
async fn existing_profile_and_backup_keep_custom_choices_with_missing_preferences() {
    let directory = TestContext::new().into_directory();
    // Reproduce the previous settings row on a closed profile, before startup or backup.
    {
        let db = rusqlite::Connection::open(directory.join("profile/junban.sqlite3")).unwrap();
        db.execute("UPDATE app_settings SET value_json = json_set(json_remove(value_json, '$.workflow', '$.timeblocking', '$.visible_views', '$.favorite_views', '$.frog_morning_only'), '$.appearance.theme', 'nord', '$.keyboard_shortcuts', json('[{\"action\":\"search\",\"chord\":\"j\"}]')) WHERE key='settings_json'", []).unwrap();
    }
    let donor = TestContext::open(directory);
    let (status, profile) = get_json(&donor, "/api/v1/settings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profile["appearance"]["theme"], "nord");
    assert_eq!(profile["workflow"]["filters_enabled"], true);
    assert_eq!(profile["workflow"]["chords_enabled"], true);
    assert_eq!(
        profile["timeblocking"],
        json!({"columns":1,"grid_interval_minutes":15,"default_duration_minutes":30})
    );
    assert_eq!(
        profile["keyboard_shortcuts"],
        json!([{"action":"search","chord":"j"}])
    );
    assert_eq!(profile["favorite_views"], json!([]));
    assert_eq!(
        profile["visible_views"],
        json!([
            "calendar",
            "completed",
            "stats",
            "someday",
            "cancelled",
            "matrix",
            "dopamine-menu"
        ])
    );
    assert_eq!(profile["frog_morning_only"], false);
    let backup = donor
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(backup.status(), StatusCode::OK);
    let target = TestContext::new();
    let restored = target
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(response_bytes(backup).await))
                .unwrap(),
        )
        .await;
    assert_eq!(restored.status(), StatusCode::OK);
    let reopened = target.reopen();
    assert_eq!(get_json(&reopened, "/api/v1/settings").await.1, profile);
}

#[tokio::test]
async fn catalog_progress_counts_project_tasks_and_excludes_cancelled_and_inbox() {
    let context = TestContext::new();
    let project = mutate_json(
        &context,
        Method::POST,
        "/api/v1/projects",
        json!({"name":"Errands", "color":"#445566"}),
        None,
    )
    .await;
    assert_eq!(project.status(), StatusCode::CREATED);
    let (_, catalog) = get_json(&context, "/api/v1/catalog").await;
    let id = catalog["projects"][0]["id"].as_str().unwrap();
    assert_eq!(catalog["project_progress"], json!([]));
    create_task(&context, "Inbox task").await;
    create_task_payload(&context, json!({"title":"Pending", "project_id":id})).await;
    for (title, action) in [("Done", "complete"), ("Not doing", "cancel")] {
        let task = create_task_payload(&context, json!({"title":title,"project_id":id})).await;
        let uri = format!("/api/v1/tasks/{}/{action}", task_id_from(&task));
        let change = context
            .request(
                operation_header(authenticated(Method::POST, &uri))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(change.status(), StatusCode::OK);
    }
    assert_eq!(
        get_json(&context, "/api/v1/catalog").await.1["project_progress"],
        json!([{"project_id":id,"completed":1,"total":2}])
    );
}

#[tokio::test]
async fn timed_preview_modes_return_the_same_owner_wall_time_and_deadline() {
    let context = TestContext::new();
    let (_, temporal) = get_json(&context, "/api/v1/settings/temporal").await;
    let zone_name = temporal["time_zone"].as_str().unwrap();
    let zone = jiff::tz::TimeZone::get(zone_name).unwrap();
    let expected_deadline = zone
        .to_zoned_datetime(jiff::civil::date(2090, 7, 22).at(16, 30, 0, 0))
        .unwrap()
        .timestamp();
    for include_tokens in [false, true] {
        let response = mutate_json(
            &context, Method::POST, "/api/v1/parse/quick-entry",
            json!({"input":"File 2090-07-21 at 3pm deadline 2090-07-22 at 4:30 pm","include_tokens":include_tokens}), None,
        ).await;
        assert_eq!(response.status(), StatusCode::OK);
        let preview = json(response).await;
        assert_eq!(preview["title"], "File");
        assert_eq!(preview["due_date"], "2090-07-21");
        assert_eq!(
            preview["due_time"],
            json!({"time":"15:00:00","time_zone":zone_name})
        );
        assert_eq!(preview["deadline"], expected_deadline.to_string());
        assert_eq!(preview.get("tokens").is_some(), include_tokens);
    }
}
