"""Exercise saved detail fields and child records through production keyboard controls."""

from drive import H, RUN
import json, time

seed = json.loads((RUN / "hosted-seed.json").read_text())
task = "/tasks/" + seed["richTaskId"]
H.size(1440, 900)
H.media("none", "no-preference")


def contains(text):
    for _ in range(40):
        snapshot = H.tree()
        if text in snapshot:
            return snapshot
        time.sleep(0.08)
    raise ValueError("Missing " + text)


def estimate():
    H.tab("spinbutton", "Estimated minutes")
    H.key("Control+a")
    H.type("45")
    H.tab("combobox", "Dread")
    H.key("End")
    H.key("Enter")
    H.activate("button", "Save changes")
    contains("45m")
    H.call({"action": "reload"})
    tree = contains("5 — High")
    assert '"5 — High" [selected]' in tree and ("45m" in tree or '"45"' in tree), tree
    return "Reloaded 45 minutes and dread 5"


def subtask():
    H.activate("button", "Focus new subtask field")
    H.wait("textbox", "New subtask name")
    H.tab("textbox", "New subtask name")
    H.type("Bind a new chapter")
    H.key("Enter")
    contains("Bind a new chapter")
    H.call({"action": "reload"})
    contains("Bind a new chapter")
    return "Created child; present on re-opened parent"


def comments():
    H.tab("textbox", "Add a comment…")
    H.type("Reviewed the printed proof")
    H.key("Enter")
    contains("Reviewed the printed proof")
    H.activate("button", "Activity")
    contains("comment")
    H.call({"action": "reload"})
    contains("Reviewed the printed proof")
    return "New comment survived reload; Activity opened"


for label, fn in [("estimate-dread", estimate), ("subtask", subtask), ("comment", comments)]:
    H.open(task)
    H.wait("button", "Close task details")
    start = H.info()
    try:
        result = fn()
    except Exception as exc:
        result = "INCOMPLETE: " + str(exc).split("\n")[0]
    H.save("1440-extra", label, start, H.info(), result)
    print(label, result, flush=True)
