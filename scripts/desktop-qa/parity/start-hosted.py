from drive import H, RUN
import json, time

H.open("/")
H.wait("heading", "Junban")
H.key("Tab")
H.key("Enter")
t = H.tree()
assert "Find your data folder" in t
H.call({"action": "connect"})
H.wait("heading", "Today")
H.wait("heading", "Start with one task")
H.shot("case-fresh-today")
H.activate("button", "Not now")
seed = H.call({"action": "seed"})[0]
H.open("/filters")
H.activate("button", "Edit filter High Priority")
H.tab("textbox", "Filter query", nth=-1)
H.key("Control+a")
H.type("p:1")
H.activate("button", "Save changes")
H.wait("button", "High Priority p:1")
H.activate("button", "High Priority p:1")
H.wait("heading", "High Priority")
seed["savedPath"] = H.info()["path"]
assert seed["savedPath"].startswith("/filters/saved/")
(RUN / "hosted-seed.json").write_text(json.dumps(seed) + "\n")
H.open("/settings/features")
for name in ["Focus Mode", "Task Jar", "Eat the Frog"]:
    H.wait("checkbox", name)
    if not H.call({"action": "state", "role": "checkbox", "name": name})[0]["checked"]:
        H.tab("checkbox", name)
        H.key("Space")
        time.sleep(0.15)
H.open("/today")
H.wait("heading", "Today")
print("READY hosted keyboard journeys", flush=True)
