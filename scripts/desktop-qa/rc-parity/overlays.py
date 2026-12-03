from drive import H
from circuit import btn, read, theme, waittext


def pal(q):
    H.key("Control+Shift+p")
    H.wait("combobox", "Filter commands")
    H.type(q)
    H.key("Enter")


def taskmenu():
    H.tab("button", "Buy milk")
    H.key("Shift+F10")
    return read("menu")


def extract():
    pal("Extract tasks")
    H.wait("textbox", "Meeting notes or other text")
    H.tab("textbox", "Meeting notes or other text")
    H.type("Return a book\nCollect receipts")
    btn("Preview tasks")
    return read("Return a book")


def focus():
    pal("Enter Focus Mode")
    return read('dialog "Focus mode"')


def quick():
    H.key("Control+a")
    H.wait("dialog", "Quick Add")
    btn("Templates")
    return read("Ship feature")


def jar():
    btn("Pick a random task")
    H.wait("dialog", "Task Jar")
    btn("Shake Again")
    return read("Start This Task")


for width, height, paint, fc, motion in [
    (1440, 900, "Light", "none", "no-preference"),
    (390, 844, "Dark", "none", "reduce"),
    (1440, 900, "Nord", "none", "reduce"),
    (390, 844, "Light", "active", "reduce"),
    (1440, 900, "Dark", "active", "reduce"),
    (390, 844, "Nord", "none", "no-preference"),
]:
    H.size(width, height)
    H.media(fc, motion)
    theme(paint)
    g = f"{width}-{paint.lower()}-{fc}-{motion}"
    scenes = [
        ("quick-add", "/today", quick),
        ("extraction", "/today", extract),
        ("row-menu", "/inbox", taskmenu),
        ("focus", "/today", focus),
        ("jar", "/dopamine-menu", jar),
        ("search-overlay", "/today", lambda: (H.key("Control+k"), read("Search tasks"))[1]),
    ]
    for n, path, act in scenes:
        try:
            H.open(path)
            H.wait("radio", "Light") if path == "/settings/appearance" else waittext("button")
            start = H.info()
            obs = act()
            H.save(g, n, start, H.info(), obs)
        except Exception as e:
            H.save(g, n, {}, H.info(), "INCOMPLETE: " + str(e).split("\n")[0])
            print(g, n, str(e).split("\n")[0], flush=True)
    print("DONE", g, flush=True)
