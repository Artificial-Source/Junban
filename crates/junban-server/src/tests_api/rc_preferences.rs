use super::*;

async fn patch(context: &TestContext, payload: Value) -> Response {
    mutate_json(context, Method::PATCH, "/api/v1/settings", payload, None).await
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
        json!({"filters_enabled":false, "sections_enabled":true, "board_enabled":false, "duration_enabled":true,"deadlines_enabled":true,"comments_enabled":true,"chords_enabled":true})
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
    let mut old = TestContext::new();
    let directory = old.directory.clone();
    old.preserve_directory = true;
    drop(old);
    // Reproduce the previous settings row on a closed profile, before startup or backup.
    {
        let db = rusqlite::Connection::open(directory.join("profile/junban.sqlite3")).unwrap();
        db.execute("UPDATE app_settings SET value_json = json_set(json_remove(value_json, '$.workflow', '$.timeblocking', '$.visible_views', '$.favorite_views', '$.frog_morning_only'), '$.appearance.theme', 'nord', '$.keyboard_shortcuts', json('[{\"action\":\"search\",\"chord\":\"j\"}]')) WHERE key='settings_json'", []).unwrap();
    }
    let donor = reopen_test_context(directory);
    let (status, profile) = get_json(&donor, "/api/v1/settings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profile["appearance"]["theme"], "nord");
    assert_eq!(profile["workflow"]["filters_enabled"], true);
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
    let mut target = TestContext::new();
    let restored = target
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(response_bytes(backup).await))
                .unwrap(),
        )
        .await;
    assert_eq!(restored.status(), StatusCode::OK);
    let target_dir = target.directory.clone();
    target.preserve_directory = true;
    drop(target);
    let reopened = reopen_test_context(target_dir);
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
