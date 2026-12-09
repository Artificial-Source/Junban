//! Safety rules over the route classification table, and proof that the live server
//! enforces every entry.

use std::collections::BTreeSet;

use axum::{
    body::Body,
    http::{Method, StatusCode},
};

use super::{TestContext, bearer, create_automation_via_api, json};
use crate::{AutomationScope, RouteAccess, classified_routes};

/// The only routes anyone may call without a credential.
const PUBLIC_ROUTES: &[(&str, &str)] = &[
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/recovery/status"),
];

/// Non-GET routes that compute an answer without changing anything, so the read scope is
/// enough. Every other non-GET route changes state and needs more than read access.
const READ_ONLY_COMPUTATIONS: &[(&str, &str)] = &[
    ("POST", "/api/v1/tasks/{task_id}/recurrence-preview"),
    ("POST", "/api/v1/tasks/extract-preview"),
    ("POST", "/api/v1/parse/quick-entry"),
    ("POST", "/api/v1/parse/filter"),
    ("POST", "/api/v1/parse/text-import"),
];

#[test]
fn only_the_allowlisted_routes_are_public() {
    let public: BTreeSet<(&str, &str)> = classified_routes()
        .iter()
        .filter(|route| matches!(route.access, RouteAccess::Public))
        .map(|route| (route.method, route.path))
        .collect();
    assert_eq!(public, PUBLIC_ROUTES.iter().copied().collect());
}

#[test]
fn routes_that_can_change_state_never_need_only_read_access() {
    for route in classified_routes() {
        if route.method == "GET" {
            continue;
        }
        let key = (route.method, route.path);
        match route.access {
            RouteAccess::Public | RouteAccess::Authenticated => {
                panic!("{key:?} must require a scope or the operator credential")
            }
            RouteAccess::Scope(AutomationScope::Read) => assert!(
                READ_ONLY_COMPUTATIONS.contains(&key),
                "{key:?} changes state but needs only the read scope"
            ),
            _ => {}
        }
    }
}

#[tokio::test]
async fn every_route_refuses_a_token_without_its_scope() {
    let context = TestContext::new();
    let all = ["read", "write", "data"];
    let (_, all_scopes, _) = create_automation_via_api(&context, &all).await;
    let mut lacking = Vec::new();
    for scope in all {
        let others: Vec<&str> = all.into_iter().filter(|other| *other != scope).collect();
        lacking.push((scope, create_automation_via_api(&context, &others).await.1));
    }

    for route in classified_routes() {
        let (token, expected_code, required_scope) = match route.access {
            RouteAccess::Public | RouteAccess::Authenticated => continue,
            RouteAccess::OperatorOnly | RouteAccess::DurableOperatorOnly => {
                (&all_scopes, "operator_required", None)
            }
            RouteAccess::Scope(scope) => {
                let (_, token) = lacking
                    .iter()
                    .find(|(name, _)| *name == scope.as_str())
                    .unwrap();
                (token, "insufficient_scope", Some(scope.as_str()))
            }
        };
        // Authorization runs before path and body extraction, so any segment value will do.
        let uri = route
            .path
            .split('/')
            .map(|segment| {
                if segment.starts_with('{') {
                    "0190d4a8-0000-7000-8000-000000000001"
                } else {
                    segment
                }
            })
            .collect::<Vec<_>>()
            .join("/");
        let method = Method::from_bytes(route.method.as_bytes()).unwrap();
        let response = context
            .request(bearer(method, &uri, token).body(Body::empty()).unwrap())
            .await;
        let key = (route.method, route.path);
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{key:?}");
        let error = &json(response).await["error"];
        assert_eq!(error["code"], expected_code, "{key:?}");
        if let Some(scope) = required_scope {
            assert_eq!(error["fields"]["required_scope"], scope, "{key:?}");
        }
    }
}
