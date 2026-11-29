const retry = document.querySelector("#retry");
async function start() {
  retry.disabled = true;
  try {
    await window.__TAURI__.core.invoke("retry_start");
  } catch (error) {
    document.querySelector("#status").textContent = `Junban could not open the workspace: ${error}`;
    retry.disabled = false;
  }
}
retry.addEventListener("click", start);
document
  .querySelector("#quit")
  .addEventListener("click", () => window.__TAURI__.core.invoke("quit_startup"));
void start();
