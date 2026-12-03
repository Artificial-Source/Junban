import argparse, json, os, subprocess as sp, sys, time
from pathlib import Path
from types import SimpleNamespace

parser = argparse.ArgumentParser()
for arg in ("checkout", "deb", "binary", "cli", "output"):
    parser.add_argument("--" + arg, type=Path, required=True)
parser.add_argument("--revision", required=True)
args = parser.parse_args()
sys.path.insert(0, str(args.checkout.resolve() / "scripts/desktop-qa"))
import access as ui, linux

assert (
    os.environ["XDG_CURRENT_DESKTOP"] == "OPENBOX"
    and os.environ["GDK_BACKEND"] == "x11"
    and Path(os.environ["JUNBAN_QA_HOME"]) == Path.home()
)
artifact, binary, cli = args.deb.resolve(), args.binary.resolve(), args.cli.resolve()
report = linux.installed(SimpleNamespace(binary=binary, artifact=artifact, revision=args.revision))
data = Path(os.environ["XDG_DATA_HOME"])


def call(method, **fields):
    return json.loads(
        sp.check_output(
            [
                cli,
                "--data-dir",
                data / "junban",
                "--json",
                "tool",
                "call",
                method,
                "--input",
                json.dumps(fields),
            ],
            timeout=8,
        )
    )


def create(method, **fields):
    return call(method, **fields)["event"]["primary"]["id"]


def cmd(*args):
    return ui.out(*map(str, args))


def window(pid):
    w = ui.until("main window", lambda: ui.main_window(pid))
    cmd("xdotool", "windowactivate", "--sync", w)
    assert cmd("xdotool", "getactivewindow") == w
    return w


def control(label, root=None, role=None):
    return ui.observe(label, role=role, root=root, onscreen=False)


def center(node):
    r = node.get_extents(ui.Atspi.CoordType.WINDOW)
    assert r.width > 0 and r.height > 0
    return (r.x + r.width // 2, r.y + r.height // 2)


def section(task):
    return call("get_task", task_id=task).get("section_id")


def drag(w, start, end):
    assert cmd("xdotool", "getactivewindow") == w
    cmd("xdotool", "mousemove", "--window", w, *start)
    time.sleep(0.1)
    cmd("xdotool", "mousedown", 1)
    try:
        for i in range(1, 33):
            p = tuple(round(a + (b - a) * i / 32) for a, b in zip(start, end))
            cmd("xdotool", "mousemove", "--window", w, *p)
            time.sleep(0.018)
        time.sleep(0.18)
    finally:
        cmd("xdotool", "mouseup", 1)


title = "Bind the field notes"
other = "Press the bookcloth"
with linux.launch(binary, ["--hidden"]) as (guard, receipt):
    pid = receipt["pid"]
    ui.until("owner", lambda: linux.runtime(data, pid))
    board = create("create_project", name="Bookbinding", view="board", color="#2563eb")
    dest = create("create_section", project_id=board, name="Ready")
    task = create("create_task", project_id=board, title=title)
    stationary = create("create_task", project_id=board, title=other)
    article_title = "Trim the ribbon"
    article_task = create("create_task", project_id=board, title=article_title)
    sp.run([binary], cwd=Path.home(), check=True, timeout=6)
    w = window(pid)
    assert control("Bookbinding", role="link").do_action(0)
    source = control("No Section board column")
    target = control("Ready board column")
    assert control("Open task: " + title, source).grab_focus()
    grip = control("Move task " + title, source)
    assert grip.grab_focus()
    start = center(grip)
    end = center(control("No tasks in this column.", target))
    drag(w, start, end)
    control("Open task: " + title, target)
    control("Open task: " + other, source)
    state = call("get_task", task_id=task)
    assert state["id"] == task and state["section_id"] == dest, state
    article = control("Open task: " + article_title, source)
    while article and article.get_role_name() != "article":
        article = article.get_parent()
    assert article
    rect = article.get_extents(ui.Atspi.CoordType.WINDOW)
    article_start = [rect.x + 4, rect.y + 4]
    drag(w, article_start, center(target))
    control("Open task: " + article_title, target)
    assert section(article_task) == dest
    linux.quit_app(guard)
with linux.launch(binary) as (guard, receipt):
    w = window(receipt["pid"])
    ui.until("owner", lambda: linux.runtime(data, receipt["pid"]))
    assert control("Bookbinding", role="link").do_action(0)
    source = control("No Section board column")
    target = control("Ready board column")
    control("Open task: " + title, target)
    control("Open task: " + other, source)
    assert section(task) == dest and section(stationary) is None
    control("Open task: " + article_title, target)
    assert section(article_task) == dest
    assert control("Move task " + title, target).grab_focus()
    ui.key("Return")
    menu = control("Move " + title + " to section", target, "menu")
    item = control("No Section", menu)
    assert item.grab_focus()
    ui.key("Return")
    control("Open task: " + title, source)
    assert section(task) is None
    linux.quit_app(guard)
report.update(
    webkitgtk=cmd("dpkg-query", "-W", "-f=${Version}", "libwebkit2gtk-4.1-0"),
    cli_sha256=linux.digest(cli),
    method="XTest from the center of the focused Move button and from noninteractive card padding on a private Xvfb/Openbox display; AT-SPI destination and matched CLI readback before and after desktop quit/reopen.",
    start=start,
    end=end,
    article_start=article_start,
    article_task=article_task,
    task_id=task,
    untouched_id=stationary,
    section_id=dest,
    grip_persisted=True,
    article_persisted=True,
    keyboard_move=True,
)
args.output.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
