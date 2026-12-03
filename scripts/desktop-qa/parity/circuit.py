"""Repeat operator-selected, user-visible keyboard actions in six hosted configurations."""

from drive import H, RUN
import re, time, json

seed = json.loads((RUN / "hosted-seed.json").read_text())
DOC = "/projects/" + seed["projects"]["docs"]
BOARD = "/projects/" + seed["projects"]["website"] + "/board"
TASK = "/tasks/" + seed["richTaskId"]
SAVED = seed["savedPath"]


def waittext(q):
    for _ in range(27):
        t = H.tree()
        if q in t:
            return t
        time.sleep(0.06)
    raise ValueError("Did not see " + q)


def match(t, regex):
    return re.search(regex, t).group(1)


def btn(name):
    H.activate("button", name, nth=-1)


def press(r, n, k):
    H.tab(r, n)
    H.key(k)


def read(q):
    waittext(q)
    return q


def bsee(n, q):
    btn(n)
    return read(q)


def theme(to):
    H.open("/settings/appearance")
    current = match(waittext('radio "Nord"'), r'radio "(System|Light|Dark|Nord)" \[checked\]')
    choices = ["System", "Light", "Dark", "Nord"]
    index = choices.index(current)
    target = choices.index(to)
    while index != target:
        step = 1 if index < target else -1
        press("radio", choices[index], "ArrowRight" if step == 1 else "ArrowLeft")
        index += step
        # Arrow navigation saves asynchronously. The old checked radio stops being a Tab stop.
        H.wait("radio", choices[index], checked=True, disabled=False)


def configurations():
    for width, height, paint, forced, motion in [
        (1440, 900, "Light", "none", "no-preference"),
        (390, 844, "Dark", "none", "reduce"),
        (1440, 900, "Nord", "none", "reduce"),
        (390, 844, "Light", "active", "reduce"),
        (1440, 900, "Dark", "active", "reduce"),
        (390, 844, "Nord", "none", "no-preference"),
    ]:
        H.size(width, height)
        H.media(forced, motion)
        theme(paint)
        yield f"{width}-{paint.lower()}-{forced}-{motion}"


def task_from_row(pattern):
    t = waittext("main:").split("- main:")[-1]
    for i in range(15):
        m = re.search(pattern, t)
        if m:
            break
        time.sleep(0.05)
        t = H.tree().split("- main:")[-1]
    if not m:
        raise ValueError("No seeded row matching " + pattern)
    btn(m[1])
    return read("Close task details")


def search():
    H.tab("combobox", "Search tasks")
    H.type("calendar")
    return read("calendar timezone")


def toggle_box(n):
    a = H.call(dict(action="state", role="checkbox", name=n))[0]["checked"]
    press("checkbox", n, "Space")
    time.sleep(0.14)
    b = H.call(dict(action="state", role="checkbox", name=n))[0]["checked"]
    if a == b:
        raise ValueError("Checkbox unchanged: " + n)
    press("checkbox", n, "Space")
    return f"{n}: {a} → {b} → toggled back"


def select(n):
    H.tab("combobox", n, nth=0)
    H.key("ArrowDown")
    H.key("Enter")
    return next(
        (l.strip() for l in H.tree().splitlines() if "[selected]" in l), "combobox focus " + n
    )


def plugin():
    btn("Browse Community Plugins")
    return read("Pomodoro")


def details():
    btn("Set reminder")
    return read("reminder")


def stats():
    read("3 completed tasks")
    H.key("End")
    return read("Estimation Accuracy")


def data():
    btn("Create backup")
    return read("Backup")


def rotate():
    btn("Rotate token")
    return read("alertdialog")


def review(n):
    if H.info()["width"] < 768:
        btn("Open navigation menu")
        H.wait("link", "Documentation")
        time.sleep(0.1)
        if 'button "More views" [expanded]' not in H.tree():
            btn("More views")
    H.wait("button", n)
    btn(n)
    dialog = {
        "Plan My Day": "Review Overdue",
        "End of Day": "Today's Wins",
        "Weekly Review": "Weekly Review",
    }[n]
    H.wait("dialog", dialog)
    return dialog


def overdue():
    control = dict(action="state", role="button", name="Overdue")
    before = H.call(control)[0]["expanded"]
    btn("Overdue")
    after = H.call(control)[0]["expanded"]
    assert (before, after) in (("true", "false"), ("false", "true")), (before, after)
    return "Overdue expanded: " + before + " → " + after


scenes = [
    ("today", "/today", overdue),
    ("inbox", "/inbox", lambda: task_from_row(r'button "(Buy milk)"')),
    ("upcoming", "/upcoming", overdue),
    (
        "someday",
        "/someday",
        lambda: task_from_row(r'button "(Research vacation destinations[^"\n]*)"'),
    ),
    ("completed", "/completed", lambda: select("Filter by project")),
    ("cancelled", "/cancelled", lambda: task_from_row(r'button "(Duplicate issue report[^"\n]*)"')),
    ("project-list", DOC, lambda: bsee("Drafting", "Rename section Drafting")),
    (
        "project-board",
        BOARD,
        lambda: bsee(
            "Move task Review accessibility audit findings",
            "Move Review accessibility audit findings to section",
        ),
    ),
    ("project-calendar", DOC + "/calendar", lambda: bsee("Next week", "Calendar week")),
    ("calendar", "/calendar", lambda: bsee("Next week", "Calendar week")),
    ("matrix", "/matrix", lambda: bsee("Move task Review accessibility audit findings", "Move")),
    ("task-page", TASK, details),
    ("labels", "/filters", lambda: bsee("Open label docs", "Filters & Labels")),
    (
        "saved-filter",
        SAVED,
        lambda: task_from_row(r'button "(Review accessibility audit findings[^"\n]*)"'),
    ),
    ("search", "/search", search),
    ("stats", "/stats", stats),
    (
        "quick-wins",
        "/dopamine-menu",
        lambda: task_from_row(r'button "(Reply to plugin API discussion[^"\n]*)"'),
    ),
    ("timeblocking", "/timeblocking", lambda: bsee("3D", '"3D" [pressed]')),
    ("review-plan", "/today", lambda: review("Plan My Day")),
    ("review-eod", "/today", lambda: review("End of Day")),
    ("review-weekly", "/today", lambda: review("Weekly Review")),
    ("disabled-chat", "/ai-chat", lambda: bsee("Open Settings", "AI Assistant")),
    ("essentials", "/settings/essentials", lambda: toggle_box("Confirm before deleting")),
    ("appearance", "/settings/appearance", lambda: toggle_box("Reduce animations")),
    ("features", "/settings/features", lambda: toggle_box("Time estimates")),
    ("keyboard", "/settings/keyboard", lambda: bsee("Edit", "Cancel")),
    (
        "templates",
        "/settings/templates",
        lambda: bsee("Edit template Ship feature", 'button "Update"'),
    ),
    ("extensions", "/settings/plugins", plugin),
    ("data", "/settings/data", data),
    ("hosted", "/settings/hosted", rotate),
    ("diagnostics", "/settings/diagnostics", lambda: bsee("Refresh", "System information")),
    ("ai", "/settings/ai", lambda: select("Provider")),
    ("voice", "/settings/voice", lambda: toggle_box("Read AI responses aloud")),
]
if __name__ == "__main__":
    for group in configurations():
        print("START", group, flush=True)
        for name, path, act in scenes:
            try:
                H.open(path)
                start = H.info()
                ob = act()
                end = H.info()
                H.save(group, name, start, end, ob)
                if name in ("timeblocking", "diagnostics", "project-board", "today", "appearance"):
                    H.shot(group + "-" + name)
            except Exception as e:
                H.save(group, name, {}, H.info(), "INCOMPLETE: " + str(e).split("\n")[0])
                print(group, name, str(e).split("\n")[0], flush=True)
        print("DONE", group, flush=True)
