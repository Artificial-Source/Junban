"""Speak the OpenAI wire format on loopback only; no credentials, mic or real inference."""

import time, threading
from http.server import ThreadingHTTPServer
from loopback import LocalProvider
from drive import H
from optional_views import exercise


with ThreadingHTTPServer(("127.0.0.1", 0), LocalProvider) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    H.open("/settings/ai")
    H.wait("combobox", "Provider")
    H.tab("combobox", "Provider")
    H.key("l")
    H.key("Enter")
    H.wait("textbox", "Base URL")
    H.tab("textbox", "Base URL")
    H.key("Control+a")
    H.type("http://127.0.0.1:" + str(server.server_port) + "/v1")
    H.tab("textbox", "Model")
    H.type("proof-model")
    H.activate("button", "Save", nth=0)
    for _ in range(30):
        if H.call({"action": "state", "role": "button", "name": "Save", "nth": 0})[0]["disabled"]:
            break
        time.sleep(0.1)
    H.open("/ai-chat")
    H.wait("textbox", "Message")
    start = H.info()
    H.tab("textbox", "Message")
    H.type("Is the printed proof ready?")
    H.key("Enter")
    for _ in range(80):
        if "The blue proof is ready." in H.tree():
            break
        time.sleep(0.08)
    assert "The blue proof is ready." in H.tree() and LocalProvider.calls == ["proof-model"], (
        H.tree()
    )
    H.activate("button", "Show chat history")
    H.wait("button", "Rename session")
    H.activate("button", "Rename session")
    H.tab("textbox", "Rename session")
    H.key("Control+a")
    H.type("Press room")
    H.key("Enter")
    time.sleep(0.2)
    H.call({"action": "reload"})
    H.wait("button", "Show chat history")
    H.activate("button", "Show chat history")
    assert "Press room" in H.tree()
    H.save(
        "1440-extra",
        "enabled-chat",
        start,
        H.info(),
        "Received two loopback SSE chunks; renamed session survived reload. No vendor service.",
    )
    print("Loopback chat and renamed history passed")
    exercise(LocalProvider.calls)
    server.shutdown()
