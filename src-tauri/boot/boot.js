const start = document.querySelector("#start");
function showStartupError(message, restart) {
  document.querySelector("#status").textContent = message;
  start.textContent = restart ? "Restart Junban" : "Retry";
  start.hidden = false;
  start.disabled = false;
  start.focus();
}
start.addEventListener("click", async () => {
  start.disabled = true;
  try {
    await window.__TAURI__.core.invoke("retry_start");
  } catch (error) {
    document.querySelector("#status").textContent = `Junban could not open the workspace: ${error}`;
    start.disabled = false;
  }
});
document
  .querySelector("#quit")
  .addEventListener("click", () => window.__TAURI__.core.invoke("quit_startup"));
