#!/usr/bin/env python3
import json
import os
import urllib.request

base = "http://127.0.0.1:4182/api"
headers = {"Authorization": f"Bearer {os.environ['API_TOKEN_B']}", "Content-Type": "application/json"}

def request(method, route, body=None):
    req = urllib.request.Request(base + route, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
    with urllib.request.urlopen(req) as response:
        return json.load(response)

def unwrap(value):
    data = value.get("data", value) if isinstance(value, dict) else value
    return data.get("task", data) if isinstance(data, dict) else data

results = []
for day in (30, 31):
    created = unwrap(request("POST", "/tasks", {
        "title": f"Month-end recurrence reproduction day {day}",
        "dueDate": f"2027-01-{day:02d}T14:00:00.000Z",
        "dueTime": True,
        "recurrence": "monthly",
    }))
    request("POST", f"/tasks/{created['id']}/complete", {})
    tasks = request("GET", "/tasks")
    if isinstance(tasks, dict): tasks = tasks.get("tasks", [])
    generated = [task for task in tasks if task.get("recurrenceSourceId") == created["id"]]
    if len(generated) != 1: raise AssertionError(f"expected one occurrence, got {len(generated)}")
    results.append({
        "sourceId": created["id"],
        "sourceDueDate": created["dueDate"],
        "generatedId": generated[0]["id"],
        "generatedDueDate": generated[0]["dueDate"],
        "result": "finding" if generated[0]["dueDate"].startswith("2027-03-") else "pass",
    })
print(json.dumps(results, indent=2))
