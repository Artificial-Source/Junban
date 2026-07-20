#!/usr/bin/env python3
import json
import os
import urllib.request

base = "http://127.0.0.1:4182/api"
token = os.environ["API_TOKEN_B"]
headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

def request(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req) as response:
        return json.load(response)

def unwrap(value):
    if isinstance(value, dict) and "data" in value and set(value).intersection({"outcome", "committed", "status"}):
        return value["data"]
    return value

cases = [
    {
        "name": "spring-forward",
        "title": "DST spring daily recurrence",
        "dueDate": "2026-03-07T14:00:00.000Z",
        "remindAt": "2026-03-07T13:45:00.000Z",
        "expectedDueDate": "2026-03-08T13:00:00.000Z",
        "expectedRemindAt": "2026-03-08T12:45:00.000Z",
    },
    {
        "name": "fall-back",
        "title": "DST fall daily recurrence",
        "dueDate": "2026-10-31T13:00:00.000Z",
        "remindAt": "2026-10-31T12:45:00.000Z",
        "expectedDueDate": "2026-11-01T14:00:00.000Z",
        "expectedRemindAt": "2026-11-01T13:45:00.000Z",
    },
]

results = []
for case in cases:
    created_raw = request("POST", "/tasks", {
        "title": case["title"],
        "dueDate": case["dueDate"],
        "dueTime": True,
        "remindAt": case["remindAt"],
        "recurrence": "daily",
    })
    created = unwrap(created_raw)
    if isinstance(created, dict) and "task" in created:
        created = created["task"]
    request("POST", f"/tasks/{created['id']}/complete", {})
    tasks_raw = request("GET", "/tasks")
    tasks = tasks_raw.get("tasks", tasks_raw) if isinstance(tasks_raw, dict) else tasks_raw
    generated = [task for task in tasks if task.get("recurrenceSourceId") == created["id"]]
    if len(generated) != 1:
        raise AssertionError(f"expected one generated task for {case['name']}, got {len(generated)}")
    generated = generated[0]
    result = {
        "name": case["name"],
        "sourceId": created["id"],
        "sourceDueDate": case["dueDate"],
        "generatedDueDate": generated["dueDate"],
        "expectedDueDate": case["expectedDueDate"],
        "generatedRemindAt": generated["remindAt"],
        "expectedRemindAt": case["expectedRemindAt"],
        "wallClockPreserved": generated["dueDate"] == case["expectedDueDate"] and generated["remindAt"] == case["expectedRemindAt"],
    }
    if not result["wallClockPreserved"]:
        raise AssertionError(result)
    results.append(result)

print(json.dumps(results, indent=2))
