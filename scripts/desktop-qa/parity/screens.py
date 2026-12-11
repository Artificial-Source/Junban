"""Use only real keys in a private WebKitGTK window. AT-SPI observes, never moves focus."""

from contextlib import suppress
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
import json, os, re, subprocess, sys, time

root = Path.cwd()
out = Path(os.environ["R1_RUN"])
binary = Path(os.environ["BINARY"])
cli = Path(os.environ["CLI"])
assert os.environ["HOME"] == os.environ["JUNBAN_QA_HOME"] and Path.home().is_relative_to(
    Path(os.environ["SCRATCH"])
)
assert (
    os.getenv("XDG_CURRENT_DESKTOP") == "OPENBOX"
    and os.getenv("GDK_BACKEND") == "x11"
    and not os.getenv("WAYLAND_DISPLAY")
)
assert (
    subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == os.environ["FROZEN"]
)
sys.path.insert(0, str(root / "scripts/desktop-qa"))
import access as ui, linux

A = ui.Atspi
G = ui.GLib
data = Path(os.environ["XDG_DATA_HOME"])
artifact = linux.installed(
    SimpleNamespace(binary=binary, artifact=Path(os.environ["DEB"]), revision=os.environ["FROZEN"])
)
artifact.pop("binary")
(out / "installed.json").write_text(json.dumps(artifact, indent=2) + "\n")


def tool(method, **body):
    return json.loads(
        subprocess.check_output(
            [
                cli,
                "--data-dir",
                data / "junban",
                "--json",
                "tool",
                "call",
                method,
                "--input",
                json.dumps(body),
            ],
            timeout=8,
        )
    )


def seed():
    def add(kind, **fields):
        return tool("create_" + kind, **fields)["event"]["primary"]["id"]

    board = add("project", name="Bookshop", view="board", color="#385182")
    section = add("section", project_id=board, name="Review")
    tag = add("tag", name="Receipts", color="#834a81")
    for name, view in [("Catalogue", "list"), ("Reading dates", "calendar")]:
        p = add("project", name=name, view=view, color="#385182")
        add("task", title="Index " + name, project_id=p, due_date=str(date.today()))
    add(
        "task",
        title="Take reading notes",
        priority=1,
        due_date=str(date.today()),
        project_id=board,
        tag_ids=[tag],
        estimated_minutes=15,
    )
    add(
        "task",
        title="Return the guide",
        due_date=str(date.today() - timedelta(days=1)),
        project_id=board,
    )
    add(
        "task",
        title="Prepare the edition",
        due_date=str(date.today() + timedelta(days=1)),
        section_id=section,
        project_id=board,
    )
    add("task", title="Visit the archive", someday=True)
    add("task", title="Wrap the atlas")
    add("task", title="Frame the index")
    tool("complete_task", task_id=add("task", title="File the order"))
    tool("cancel_task", task_id=add("task", title="Superseded order"))
    add("saved_filter", name="Urgent reading", query="p:1")


def drain():
    ctx = G.MainContext.default()
    while ctx.pending():
        ctx.iteration(False)


def nodes(name=None, role=None, prefix=False):
    found = []
    for n in ui.walk():
        with suppress(G.Error):
            if role and n.get_role_name() != role:
                continue
            label = n.get_name() or ""
            if name is not None and not (label.startswith(name) if prefix else label == name):
                continue
            found.append(n)
    return found


def seen(name, role=None, prefix=False):
    return ui.until("control " + str((role, name)), lambda: nodes(name, role, prefix), timeout=3)[0]


def active():
    result = []
    for n in ui.walk():
        with suppress(G.Error):
            if n.get_state_set().contains(A.StateType.FOCUSED):
                role = n.get_role_name()
                if role not in ("frame", "filler", "scroll pane", "panel", "document web"):
                    result = [role, (n.get_name() or "")[:80]]
    return result


def key(*keys):
    ui.key(*keys)


def tab(name, role=None, prefix=False):
    seen(name, role, prefix)
    candidates = nodes(name, role, prefix)
    for i in range(121):
        drain()
        for n in candidates:
            with suppress(G.Error):
                if n.get_state_set().contains(A.StateType.FOCUSED):
                    return n
        if i == 120:
            break
        key("Tab")
        if i % 15 == 14:
            candidates = nodes(name, role, prefix)
    raise ValueError("No Tab path to " + str((role, name)) + "; focus " + str(active()))


def hit(name, role=None, prefix=False):
    reached = tab(name, role, prefix)
    result = reached.get_name()
    key("Return")
    return result


def clear():
    key("Escape", "Escape", "Escape")
    for _ in range(10):
        focus = active()
        if not focus or focus[0] not in (
            "entry",
            "text",
            "combo box",
            "password text",
            "spin button",
        ):
            break
        key("Tab")


def pal(command):
    clear()
    key("ctrl+shift+p")
    seen("Command palette", "dialog")
    ui.type_text(command)
    key("Return")
    time.sleep(0.11)


def go(name):
    pal("Go to " + name)


def setting(name):
    if not nodes("Settings", "dialog"):
        go("Settings")
    hit(name, "button")


def theme(name):
    setting("Appearance")
    order = ["System", "Light", "Dark", "Nord"]
    for _ in range(5):
        current = tool("get_settings")["appearance"]["theme"].title()
        if current == name:
            return
        tab(current, "radio button")
        key("Right" if order.index(current) < order.index(name) else "Left")
        time.sleep(0.15)
    raise ValueError("Theme not confirmed: " + name)


def expect(name, role=None, prefix=False):
    return seen(name, role, prefix).get_name()


def click_see(name, target, role=None, target_role=None):
    hit(name, role)
    return expect(target, target_role)


def view(name, fn):
    go(name)
    return fn()


def project(name, fn):
    go("Inbox")
    hit(name, "link")
    return fn()


def firsttask(prefix):
    hit(prefix, "button", True)
    return expect("Close task details", "button")


def dialog(cmd):
    pal(cmd)
    return expect(None, "dialog")


def pref(name, control):
    setting(name)
    n = tab(control)
    return "Focused " + str(n.get_name()) + " (" + n.get_role_name() + ")"


def keyboard_form():
    go("Inbox")
    tab("Task", "entry")
    ui.type_text("Window proof draft")
    key("ctrl+a", "BackSpace")
    return "Typed then cleared inline draft"


def hist():
    go("Completed")
    tab("Filter by project", "combo box")
    key("Down", "Return")
    return expect("Completed", "heading")


def search():
    pal("Search Tasks")
    ui.type_text("atlas")
    return expect("Wrap the atlas", prefix=True)


def full():
    go("Inbox")
    firsttask("Wrap the atlas")
    hit("Open as full page", "button")
    return expect("Wrap the atlas", "heading")


def menu():
    go("Inbox")
    tab("Wrap the atlas", "button", True)
    key("shift+F10")
    return expect(None, "menu")


def chat():
    go("Inbox")
    if not nodes("AI Assistant", "link"):
        hit("More views", "button")
    hit("AI Assistant", "link")
    hit("Open Settings", "button")
    return expect("AI Assistant", "heading")


def jar():
    go("Quick Wins")
    hit("Pick a random task")
    hit("Shake Again")
    return expect("Start This Task")


def enable_optional():
    # A new profile starts on the Standard preset; these scenes visit the rest.
    setting("Features")
    for label in [
        "Cancelled",
        "Eisenhower Matrix",
        "Quick Wins",
        "Filters & Labels",
        "Focus Mode",
        "Task Jar",
    ]:
        n = tab(label)
        if not n.get_state_set().contains(A.StateType.CHECKED):
            key("space")
            time.sleep(0.1)


def focus():
    pal("Enter Focus Mode")
    return expect("Skip to next task")


def plugin():
    setting("Extensions")
    hit("Browse Community Plugins")
    hit("Pomodoro Timer", "button", True)
    return tab("Install").get_name()


def about():
    setting("About")
    hit("Open source credits")
    return expect("About Junban", "heading")


def backup():
    setting("Data")
    hit("Create backup")
    return expect("Check a backup…")


def stats():
    go("Stats")
    expect("Productivity", "heading")
    key("End")
    return expect("Estimation Accuracy")


def timeline():
    go("Timeblocking")

    def column_dates():
        labels = []
        for node in ui.walk():
            with suppress(G.Error):
                text = node.get_text_iface()
                if text:
                    label = A.Text.get_text(text, 0, 7) or ""
                    if re.fullmatch(r"(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) [1-9]\d?", label):
                        labels.append(label)
        return labels

    hit("5D")
    five = ui.until(
        "five timeline dates", lambda: dates if len(dates := column_dates()) == 5 else None
    )
    hit("3D")
    ui.until("three timeline dates", lambda: column_dates() == five[:3])
    return ", ".join(five[:3])


scenes = {
    "today": lambda: view("Today", lambda: click_see("Overdue", "Today", target_role="heading")),
    "inbox": keyboard_form,
    "upcoming": lambda: view(
        "Upcoming", lambda: click_see("Overdue", "Upcoming", target_role="heading")
    ),
    "someday": lambda: view("Someday", lambda: firsttask("Visit the archive")),
    "completed": hist,
    "cancelled": lambda: view("Cancelled", lambda: firsttask("Superseded order")),
    "project-board": lambda: project(
        "Bookshop", lambda: firsttask("Open task: Take reading notes")
    ),
    "project-list": lambda: project("Catalogue", lambda: firsttask("Index Catalogue")),
    "project-calendar": lambda: project(
        "Reading dates", lambda: click_see("Next week", "Calendar week")
    ),
    "calendar": lambda: view("Calendar", lambda: click_see("Next week", "Calendar week")),
    "matrix": lambda: view("Matrix", lambda: firsttask("Open task: Take reading notes")),
    "filters": lambda: view(
        "Filters & Labels", lambda: click_see("Open label Receipts", "Receipts")
    ),
    "saved-filter": lambda: view(
        "Inbox", lambda: (hit("Urgent reading", "link"), expect("Urgent reading", "heading"))[1]
    ),
    "task-page": full,
    "task-menu": menu,
    "stats": stats,
    "quick-wins": lambda: view("Quick Wins", lambda: firsttask("Take reading notes")),
    "jar": jar,
    "focus": focus,
    "search": search,
    "timeblocking": timeline,
    "schedule-preview": lambda: view(
        "Timeblocking", lambda: click_see("Auto-schedule", "Schedule preview", target_role="dialog")
    ),
    "new-project": lambda: dialog("New Project"),
    "quick-add": lambda: dialog("Quick Add Task"),
    "extraction": lambda: dialog("Extract tasks from text"),
    "plan": lambda: dialog("Plan My Day"),
    "eod": lambda: dialog("End of Day"),
    "weekly": lambda: dialog("Weekly Review"),
    "disabled-chat": chat,
    "essentials": lambda: pref("Essentials", "Confirm before deleting"),
    "appearance": lambda: pref("Appearance", "Reduce animations"),
    "features": lambda: pref("Features", "Enable sound effects"),
    "keyboard": lambda: pref("Keyboard", "Edit"),
    "templates": lambda: pref("Templates", "New Template"),
    "extensions": lambda: pref("Extensions", "Browse Community Plugins"),
    "plugin-detail": plugin,
    "data": backup,
    "hosted": lambda: pref("Hosted", "Hosted web access"),
    "diagnostics": lambda: pref("Diagnostics", "Copy report"),
    "about": about,
    "ai": lambda: pref("AI", "Provider"),
    "voice": lambda: pref("Voice", "STT Provider"),
}


def live_chat():
    go("Inbox")
    if not nodes("AI Assistant", "link"):
        hit("More views", "button")
    hit("AI Assistant", "link")
    ui.until(
        "chat or configuration",
        lambda: nodes("Open Settings", "button") or nodes("Message"),
        timeout=4,
    )
    if nodes("Open Settings", "button"):
        hit("Open Settings", "button")
        tab("Provider", "combo box")
        key("l")
        tab("Base URL")
        key("ctrl+a")
        ui.type_text("http://127.0.0.1:" + str(server.server_port) + "/v1")
        tab("Model", "entry")
        ui.type_text("proof-model")
        hit("Save", "button")
        time.sleep(0.3)
        clear()
        go("Inbox")
        hit("AI Assistant", "link")
    previous = len(LocalProvider.calls)
    tab("Message")
    ui.type_text("Is the printed proof ready?")
    key("Return")
    ui.until("new loopback request", lambda: len(LocalProvider.calls) > previous, timeout=6)
    ui.until(
        "loopback reply", lambda: ui.find("The blue proof is ready.", onscreen=False), timeout=6
    )
    hit("Show chat history", "toggle button")
    expect("New chat", "button")
    hit("Hide chat history", "toggle button")
    return "Loopback reply visible; opened and closed chat history"


def timer():
    go("Inbox")
    if not nodes("Pomodoro timer", "link"):
        setting("Extensions")
        hit("Browse Community Plugins")
        hit("Pomodoro Timer", "button", True)
        hit("Install", "button")
        seen("Review permissions", "button")
        trail = []

        def review_focused():
            focus = active()
            if not trail or trail[-1] != focus:
                trail.append(focus)
            return focus == ["button", "Review permissions"]

        try:
            ui.until("Review permissions not focused after Install", review_focused, timeout=3)
        except TimeoutError:
            ui.out("import", "-silent", "-window", win, str(out / "after-install-focus.png"))
            # This is a failure already. Record whether Tab could reach the missing focus.
            tabs = []
            for _ in range(28):
                key("Tab")
                tabs.append(active())
                if tabs[-1] == ["button", "Review permissions"]:
                    break
            (out / "after-install-tabs.json").write_text(json.dumps(tabs) + "\n")
            raise
        finally:
            with (out / "after-install-focus.jsonl").open("a") as fp:
                print(json.dumps(trail), file=fp)
        key("Return")
        seen("Plugin Permissions", "dialog")
        hit("Approve", "button")
        for _ in range(6):
            if not nodes(None, "dialog"):
                break
            key("Escape")
            time.sleep(0.12)
    hit("Pomodoro timer", "link")
    hit("Start", "button")
    hit("Pause", "button")
    return "Started and paused signed timer from installed view"


if os.getenv("R1_NATIVE_EXTRA"):
    import threading
    from http.server import ThreadingHTTPServer
    from loopback import LocalProvider

    server = ThreadingHTTPServer(("127.0.0.1", 0), LocalProvider)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    scenes.update({"enabled-chat": live_chat, "enabled-timer": timer})

failures = 0
with linux.launch(binary) as (guard, owner):
    pid = owner["pid"]
    win = ui.until("installed app", lambda: ui.main_window(pid))
    ui.until("private owner", lambda: linux.runtime(data, pid))
    ui.out("xdotool", "windowactivate", "--sync", win)
    seed()
    enable_optional()
    for requested, height, paint, high, reduced in [
        (1200, 800, "Light", False, False),
        (390, 844, "Dark", False, True),
        (1200, 800, "Nord", False, True),
        (390, 844, "Light", True, True),
        (1200, 800, "Dark", True, True),
        (390, 844, "Nord", False, False),
    ]:
        # Query the actual window size: the desktop binary enforces its shipping minimum.
        ui.out("xdotool", "windowsize", win, str(requested), str(height))
        time.sleep(0.2)
        geometry = dict(line.split("=", 1) for line in ui.geometry(win).splitlines())
        width = int(geometry["WIDTH"])
        actual_h = int(geometry["HEIGHT"])
        group = f"{width}-{paint.lower()}"
        for schema, option, val in [
            ("org.gnome.desktop.a11y.interface", "high-contrast", high),
            ("org.gnome.desktop.interface", "enable-animations", not reduced),
        ]:
            ui.out("gsettings", "set", schema, option, str(val).lower())
            assert ui.out("gsettings", "get", schema, option) == str(val).lower()
        clear()
        theme(paint)
        print("START", group, flush=True)
        for name, fn in scenes.items():
            if os.getenv("R1_SCREENS") and name not in os.environ["R1_SCREENS"].split(","):
                continue
            assert ui.out("xdotool", "getactivewindow") == win and ui.out(
                "xdotool", "getwindowpid", win
            ) == str(pid)
            try:
                outcome = fn()
                if not outcome:
                    raise ValueError("Action yielded no named control")
                if name in ("calendar", "about"):
                    ui.out(
                        "import",
                        "-silent",
                        "-window",
                        win,
                        str(out / (group + "-" + name + ".png")),
                    )
            except Exception as exc:
                failures += 1
                outcome = "INCOMPLETE: " + str(exc).split("\n")[0]
                print(group, name, outcome, flush=True)
                if not (out / (name + "-controls.json")).exists():
                    labels = []
                    for node in ui.walk():
                        with suppress(G.Error):
                            if node.get_role_name() in (
                                "heading",
                                "dialog",
                                "button",
                                "link",
                                "menu",
                                "entry",
                                "combo box",
                                "check box",
                                "radio button",
                                "toggle button",
                            ):
                                labels.append([node.get_role_name(), node.get_name()[:90]])
                    (out / (name + "-controls.json")).write_text(json.dumps(labels))
            row = dict(
                group=group,
                requested_width=requested,
                width=width,
                height=actual_h,
                theme=paint,
                os_high_contrast=high,
                os_reduced_motion=reduced,
                screen=name,
                observation=outcome,
                focus=active(),
            )
            with (out / "native-observations.jsonl").open("a") as f:
                print(json.dumps(row), file=f)
            if name in ("plugin-detail", "focus", "jar", "about"):
                clear()
        print("DONE", group, flush=True)
    linux.quit_app(guard)

if os.getenv("R1_NATIVE_EXTRA"):
    server.shutdown()
    server.server_close()
raise SystemExit(1 if failures else 0)
