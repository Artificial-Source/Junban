"""Exercise the configured chat and a signed plugin view, not just their settings."""

import re
import time

from circuit import configurations, theme, waittext
from drive import H


def exercise(provider_calls):
    H.size(320, 240)
    H.media("active", "reduce")
    theme("Light")
    H.open("/settings/data")
    H.wait("button", "Dismiss")
    H.tab("button", "Restore a backup…")
    before = H.info()
    for _ in range(100):
        if 'button "Dismiss"' not in H.tree():
            break
        time.sleep(0.12)
    assert 'button "Dismiss"' not in H.tree()
    after = H.info()
    assert after["focus"]["name"] == "Restore a backup…"
    H.shot("short-data-after-nudge")
    H.save(
        "320-light-active-reduce",
        "short-data",
        before,
        after,
        "Nudge expired without changing Restore keyboard focus",
    )

    H.size(1200, 800)
    H.open("/settings/plugins")
    H.activate("button", "Browse Community Plugins")
    H.wait("dialog", "Community Plugins")
    # The accessible name includes an Installed badge after the original install.
    tree = waittext("Pomodoro Timer")
    entry = re.search(r'button "(Pomodoro Timer[^"\n]*)"', tree)[1]
    H.activate("button", entry)
    if 'button "Install"' in H.tree():
        H.activate("button", "Install")
    H.wait("button", "Review permissions")
    H.activate("button", "Review permissions")
    H.wait("dialog", "Plugin Permissions")
    H.activate("button", "Approve")
    waittext('button "Disable"')

    for group in configurations():
        H.open("/ai-chat")
        H.wait("textbox", "Message")
        start = H.info()
        before = len(provider_calls)
        H.tab("textbox", "Message")
        H.type("Review the latest proof.")
        H.key("Enter")
        for _ in range(60):
            if len(provider_calls) == before + 1 and "The blue proof is ready." in H.tree():
                break
            time.sleep(0.1)
        assert len(provider_calls) == before + 1 and "The blue proof is ready." in H.tree()
        H.activate("button", "Show chat history")
        H.wait("button", "New chat")
        assert "Press room" in H.tree()
        H.activate("button", "Hide chat history")
        H.save(
            group,
            "enabled-chat",
            start,
            H.info(),
            "Loopback request and reply; reopened renamed history with keyboard",
        )
        H.open("/ext/pomodoro/timer")
        H.wait("button", "Skip")
        start = H.info()
        # Skip switches Work to Break; the next configuration switches it back.
        before_tree = H.tree()
        assert ("25:00" in before_tree) != ("05:00" in before_tree), before_tree
        expected = "05:00" if "25:00" in before_tree else "25:00"
        H.activate("button", "Skip")
        waittext(expected)
        H.save(
            group,
            "enabled-timer",
            start,
            H.info(),
            "Skip changed displayed interval to " + expected,
        )
