from drive import H, RUN
import time, json
from circuit import theme, waittext

outcome = {}
# Operator's keyboard-only reproduction in the originally failing layout.
H.size(390, 844)
H.media("none", "no-preference")
theme("Nord")
H.open("/settings/plugins")
H.activate("button", "Browse Community Plugins")
H.wait("dialog", "Community Plugins")
entry = "Pomodoro Timer Junban Reference Plugins A deterministic Pomodoro timer with host-owned settings and durable state."
H.activate("button", entry)
H.wait("dialog", "Pomodoro Timer")
H.wait("button", "Install")
focus_seq = [H.info()["focus"]]
focus_seq.extend(
    x["focus"]
    for x in H.call(
        *[{"action": "key", "key": k} for k in ["Tab", "Tab", "Shift+Tab", "Shift+Tab", "Tab"]]
    )
)
outcome["package_detail_focus"] = focus_seq
H.shot("plugin-install-keyboard")
assert focus_seq[-1]["name"] == "Install", focus_seq
H.key("Enter")
H.wait("button", "Review permissions")
outcome["after_install"] = H.tree().splitlines()[-32:]
outcome["review_focus"] = H.call(
    {"action": "waitFocus", "role": "button", "name": "Review permissions"}
)[0]
H.key("Enter")
H.wait("dialog", "Plugin Permissions")
outcome["permission_dialog"] = H.tree().splitlines()[-24:]
# Leave the comparison workspace inactive; the isolated native witness approves and runs it.
H.key("Escape")
H.open("/today")
H.wait("heading", "Today")
H.media("active", "reduce")
theme("Light")
H.open("/today")
H.wait("heading", "Today")
waittext("overdue tasks")
H.shot("forced-colors-today")
outcome["forced_colors"] = H.info()
H.size(320, 240)
H.open("/settings/data")
H.tab("button", "Restore a backup…")
H.shot("short-data-restore")
outcome["short_viewport_focus"] = H.info()
H.size(1440, 900)
H.media("none", "no-preference")
H.open("/inbox")
H.wait("button", "Buy milk")
H.tab("textbox", "Task")
H.type("Compare two editions")
H.wait("button", "Add task")
time.sleep(0.25)
H.key("Enter")
H.wait("button", "Compare two editions")
H.call({"action": "reload"})
H.wait("button", "Compare two editions")
H.activate("button", "Compare two editions")
H.wait("button", "Close task details")
H.key("Escape")
outcome["inbox_saved_reopened"] = H.info()["focus"]
(RUN / "manual-defects.json").write_text(json.dumps(outcome, indent=2, ensure_ascii=False) + "\n")
print(
    "MANUAL DEFECT CHECK",
    json.dumps(
        {k: v if k != "after_install" else (" ".join(v)[-400:]) for k, v in outcome.items()}
    ),
    flush=True,
)
