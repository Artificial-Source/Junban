// Test renderer staged only in a disposable installation by linux-webview.py.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const token = await invoke("desktop_bootstrap");
  const headers = { Authorization: "Bearer " + token };
  const mark = async (title) => {
    const response = await fetch("/api/v1/tasks", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) throw Error("task create: " + response.status);
  };
  if (location.pathname === "/capture.html") {
    const input = document.createElement("input");
    input.id = "capture-draft";
    input.setAttribute("aria-label", "Synthetic pending capture");
    input.value = (await invoke("desktop_recovered_capture_draft")) ?? "";
    document.body.replaceChildren(input);
    input.focus();
    input.onkeydown = async ({ key }) => {
      if (key !== "Enter" || !input.value) return;
      await mark(input.value);
      await invoke("desktop_clear_recovered_capture_draft");
      input.value = "";
    };
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        void invoke("desktop_hide_capture", {
          presentation: window.__JUNBAN_CAPTURE_PRESENTATION__,
          confirmed: false,
        });
      }
    });
    try {
      await invoke("desktop_window_action", { action: "state" });
      throw Error("capture inherited window controls");
    } catch (e) {
      if (e instanceof Error && e.message === "capture inherited window controls") throw e;
    }
    // The only surface eligible for retirement must never own a voice session
    // or an export, or revoke an ongoing microphone grant from the workspace.
    for (const [command, args] of [
      ["desktop_voice_session", { active: false }],
      ["desktop_prepare_download", { filename: "junban.junban-backup" }],
    ]) {
      const admitted = await invoke(command, args).then(
        () => true,
        () => false,
      );
      if (admitted) throw Error("capture inherited workspace command: " + command);
    }
    try {
      await invoke("desktop_status");
    } catch {
      await mark("capture refused main status");
      return;
    }
    throw Error("capture inherited main controls");
  }
  const status = await invoke("desktop_status");
  if (status.port !== Number(location.port)) throw Error("incorrect listener");
  if (!status.plugin_warning) throw Error("untrusted temporary install did not warn");
  const micDenied = () =>
    invoke("desktop_admit_microphone").then(
      () => false,
      () => true,
    );
  if (!(await micDenied())) throw Error("microphone admitted without active input");
  document.querySelector("#voice").onclick = async () => {
    await invoke("desktop_voice_session", { active: true });
    await invoke("desktop_admit_microphone");
    await invoke("desktop_voice_session", { active: false });
    if (await micDenied()) await mark("voice gate closed after active input");
  };
  if (status.autostart === null && status.autostart_error) {
    await mark("only login control unavailable");
  } else if (!(await invoke("desktop_set_autostart", { enabled: true }))) {
    throw Error("login registration failed");
  }
  if (!status.shortcut_registered && status.shortcut_available && status.shortcut_reason) {
    await mark("shortcut registration conflict visible");
  } else {
    await invoke("desktop_set_shortcut", { enabled: true, accelerator: "Ctrl+Alt+J" });
  }
  const action = (action) => invoke("desktop_window_action", { action });
  for (const name of ["close", "quit", "toggleMaximize", "minimize"]) {
    document.getElementById(name).onclick = () => action(name);
  }
  const titlebar = document.getElementById("drag");
  let press = null;
  titlebar.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    titlebar.setPointerCapture(e.pointerId);
    press = [e.clientX, e.clientY];
  };
  titlebar.onlostpointercapture = () => {
    press = null;
  };
  titlebar.onpointermove = (e) => {
    if (press && e.buttons === 1 && Math.hypot(e.clientX - press[0], e.clientY - press[1]) >= 4) {
      press = null;
      titlebar.releasePointerCapture(e.pointerId);
      void action("drag");
    }
  };
  titlebar.ondblclick = () => action("toggleMaximize");
  document.getElementById("resize").onmousedown = () => action("resizeSouthEast");
  const filename = "junban.junban-backup";
  document.querySelector("#backup").onclick = async () => {
    try {
      await invoke("desktop_prepare_download", { filename });
      const response = await fetch("/api/v1/backup", { headers });
      if (!response.ok) throw Error("backup: " + response.status);
      const url = URL.createObjectURL(await response.blob());
      try {
        if (!(await invoke("desktop_bind_download", { filename, url }))) {
          const a = document.createElement("a");
          a.download = filename;
          a.href = url;
          document.body.append(a);
          a.click();
          a.remove();
        }
        const name = await invoke("desktop_finish_download", { url });
        await mark("published: " + name);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      await mark("export error: " + String(e));
    }
  };
  document.querySelector("#restart").onclick = () => invoke("desktop_restart");
  await mark("main ready");
})();
