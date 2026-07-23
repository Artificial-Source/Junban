import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readJson<T>(relativePath: string): T {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), relativePath), "utf-8")) as T;
}

describe("Tauri hardening configuration", () => {
  it("does not keep the private updater signing key in the worktree", () => {
    expect(fs.existsSync(path.join(process.cwd(), "src-tauri/keys/update.key"))).toBe(false);
  });

  it("limits filesystem scope to app-owned storage", () => {
    const capability = readJson<{
      permissions: Array<string | { identifier?: string; allow?: Array<{ path: string }> }>;
    }>("src-tauri/capabilities/default.json");

    const fsScope = capability.permissions.find(
      (permission): permission is { identifier: string; allow: Array<{ path: string }> } =>
        typeof permission === "object" && permission.identifier === "fs:scope",
    );

    expect(fsScope).toBeDefined();
    const allowedPaths = fsScope?.allow.map((entry) => entry.path) ?? [];
    expect(allowedPaths).toEqual(["$APPDATA/ASF Junban", "$APPDATA/ASF Junban/**"]);
    expect(allowedPaths.join("\n")).not.toMatch(/\$DOCUMENT|\$DOWNLOAD/);
  });

  it("isolates quick capture to event, self-hide, and read-only runtime admission", () => {
    const mainCapability = readJson<{ windows: string[]; permissions: Array<string | object> }>(
      "src-tauri/capabilities/default.json",
    );
    const captureCapability = readJson<{
      windows: string[];
      permissions: Array<string | object>;
    }>("src-tauri/capabilities/quick-capture.json");
    const rustEntry = fs.readFileSync(path.join(process.cwd(), "src-tauri/src/lib.rs"), "utf-8");
    const rendererEntry = fs.readFileSync(path.join(process.cwd(), "src/ui/main.tsx"), "utf-8");
    const applicationEntry = fs.readFileSync(
      path.join(process.cwd(), "src/ui/start-application.tsx"),
      "utf-8",
    );

    expect(mainCapability.windows).toEqual(["main"]);
    expect(captureCapability.windows).toEqual(["quick-capture"]);
    expect(captureCapability.permissions).toEqual([
      "core:window:allow-hide",
      "core:event:default",
      "allow-desktop-runtime-config",
    ]);
    expect(rustEntry).toContain('const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture"');
    expect(rustEntry).toContain("hides_instead_of_closing(&label)");
    expect(rustEntry).toContain("api.prevent_close()");
    expect(rendererEntry).toContain('await import("./start-application.js")');
    expect(applicationEntry).toContain("installNativeLifecycleEarly()");
  });

  it("grants Quick Capture read-only runtime config while keeping runtime mutations main-only", () => {
    const nativeCapability = readJson<{
      windows: string[];
      permissions: Array<string | object>;
    }>("src-tauri/capabilities/native-main.json");
    const quickCapability = readJson<{ permissions: Array<string | object> }>(
      "src-tauri/capabilities/quick-capture.json",
    );
    const sidecarSource = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/src/desktop_sidecar.rs"),
      "utf-8",
    );
    const readOnlyRuntimePermission = "allow-desktop-runtime-config";
    const mutatingRuntimePermissions = [
      "allow-desktop-runtime-retry",
      "allow-desktop-runtime-set-port",
      "allow-desktop-restore-pre-cutover-backup",
      "allow-desktop-runtime-request-restart",
    ];

    expect(nativeCapability.windows).toEqual(["main"]);
    expect(nativeCapability.permissions).toEqual(
      expect.arrayContaining([readOnlyRuntimePermission, ...mutatingRuntimePermissions]),
    );
    expect(quickCapability.permissions).toContain(readOnlyRuntimePermission);
    for (const permission of mutatingRuntimePermissions) {
      expect(quickCapability.permissions).not.toContain(permission);
    }
    expect(sidecarSource).toContain("JUNBAN_DESKTOP_OWNER_LOCK");
    expect(sidecarSource).toContain('.join("owner.lock")');
    expect(sidecarSource).not.toContain('.join("desktop-owner.lock")');
  });

  it("grants fixed native database durability commands only to the main window", () => {
    const nativeCapability = readJson<{
      windows: string[];
      permissions: Array<string | object>;
    }>("src-tauri/capabilities/native-main.json");
    const buildScript = fs.readFileSync(path.join(process.cwd(), "src-tauri/build.rs"), "utf-8");
    const rustDurability = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/src/durable_persistence.rs"),
      "utf-8",
    );

    expect(nativeCapability.windows).toEqual(["main"]);
    expect(nativeCapability.permissions).toEqual(
      expect.arrayContaining([
        "allow-durable-ensure-database-directory",
        "allow-durable-write-database-temp",
        "allow-durable-write-save-marker-temp",
        "allow-durable-write-migration-backup-temp",
        "allow-durable-rename-database-artifact",
        "allow-durable-remove-database-artifact",
      ]),
    );
    expect(buildScript).toContain("AppManifest::new().commands(APP_COMMANDS)");
    expect(rustDurability).toContain("File::sync_all");
    expect(rustDurability).toContain("database artifact path traversal is not allowed");
    expect(rustDurability).not.toContain("path: String");
  });

  it("grants bounded reminder commands only to main and keeps notification delivery in Rust", () => {
    const cargoToml = fs.readFileSync(path.join(process.cwd(), "src-tauri/Cargo.toml"), "utf-8");
    const rustEntry = fs.readFileSync(path.join(process.cwd(), "src-tauri/src/lib.rs"), "utf-8");
    const buildScript = fs.readFileSync(path.join(process.cwd(), "src-tauri/build.rs"), "utf-8");
    const nativeCapability = readJson<{
      windows: string[];
      permissions: Array<string | object>;
    }>("src-tauri/capabilities/native-main.json");
    const defaultCapability = readJson<{ permissions: Array<string | object> }>(
      "src-tauri/capabilities/default.json",
    );

    expect(cargoToml).toContain('tauri-plugin-notification = "=2.3.3"');
    expect(rustEntry).toContain(".plugin(tauri_plugin_notification::init())");
    expect(rustEntry).toContain("NotificationExt");
    expect(rustEntry).toContain('.title("Junban Reminder")');
    expect(rustEntry).toContain("validate_native_reminder_payload(&payload)?;");
    expect(rustEntry).toContain("let body = native_notification_body(&payload.title);");
    expect(rustEntry).toContain(".body(body)");
    expect(rustEntry).not.toContain("payload.icon");
    expect(rustEntry).not.toContain("payload.sound");
    expect(rustEntry).not.toContain("payload.schedule");
    expect(rustEntry).toContain("REMINDER_HEARTBEAT_INTERVAL");
    expect(rustEntry).toContain("Duration::from_secs(30)");
    expect(rustEntry).toContain("junban://reminder-heartbeat");
    expect(buildScript).toContain('"native_notification_status"');
    expect(buildScript).toContain('"native_request_notification_permission"');
    expect(buildScript).toContain('"deliver_native_reminder"');
    for (const permissionFile of [
      "native_notification_status.toml",
      "native_request_notification_permission.toml",
      "deliver_native_reminder.toml",
    ]) {
      expect(
        fs.readFileSync(
          path.join(process.cwd(), "src-tauri/permissions/autogenerated", permissionFile),
          "utf-8",
        ),
      ).toContain("# Automatically generated - DO NOT EDIT!");
    }
    expect(nativeCapability.windows).toEqual(["main"]);
    expect(nativeCapability.permissions).toEqual(
      expect.arrayContaining([
        "allow-native-notification-status",
        "allow-native-request-notification-permission",
        "allow-deliver-native-reminder",
      ]),
    );
    expect(defaultCapability.permissions).not.toContain("notification:default");
    expect(defaultCapability.permissions).not.toContain("notification:allow-notify");
  });

  it("routes quit and updater restart through a narrow acknowledged native handshake", () => {
    const packageJson = readJson<{ dependencies: Record<string, string> }>("package.json");
    const cargoToml = fs.readFileSync(path.join(process.cwd(), "src-tauri/Cargo.toml"), "utf-8");
    const rustEntry = fs.readFileSync(path.join(process.cwd(), "src-tauri/src/lib.rs"), "utf-8");
    const capability = readJson<{ permissions: Array<string | object> }>(
      "src-tauri/capabilities/default.json",
    );

    expect(packageJson.dependencies["@tauri-apps/plugin-process"]).toBeUndefined();
    expect(cargoToml).not.toContain("tauri-plugin-process");
    expect(rustEntry).toContain("junban://shutdown-requested");
    expect(rustEntry).toContain("complete_shutdown,");
    expect(rustEntry).toContain("cancel_shutdown,");
    expect(rustEntry).toContain("renderer_ready_for_shutdown");
    expect(rustEntry).toContain("api.prevent_exit()");
    expect(rustEntry).not.toContain("app.exit(0);\n    }");
    expect(capability.permissions).not.toContain("process:default");
    expect(capability.permissions).not.toContain("process:allow-restart");
    expect(capability.permissions).not.toContain("process:allow-exit");
  });

  it("keeps the production packaged CSP local-only and narrowly allowlisted", () => {
    const config = readJson<{ app: { security: { csp: string } } }>("src-tauri/tauri.conf.json");

    expect(config.app.security.csp).not.toMatch(/connect-src[^;]*\shttps:(?:\s|;|$)/);
    expect(config.app.security.csp).not.toContain("http://localhost:4822");
    expect(config.app.security.csp).not.toContain("http://localhost:5173");
    expect(config.app.security.csp).not.toContain("ws://localhost:5173");
    expect(config.app.security.csp).toContain("https://api.openai.com");
  });

  it("runs pnpm tauri:dev with the dev profile, backend, and development-only CSP", () => {
    const packageJson = readJson<{ scripts: Record<string, string> }>("package.json");
    const config = readJson<{ build: { beforeDevCommand: string } }>("src-tauri/tauri.conf.json");
    const devConfig = readJson<{ app: { security: { csp: string } } }>(
      "src-tauri/tauri.dev.conf.json",
    );

    expect(packageJson.scripts["tauri:dev"]).toContain("run-with-profile.mjs dev tauri dev");
    expect(packageJson.scripts["tauri:dev"]).toContain("tauri.dev.conf.json");
    expect(config.build.beforeDevCommand).toBe("pnpm dev:tauri");
    expect(packageJson.scripts["dev:tauri"]).toContain("API_HOST=127.0.0.1");
    expect(packageJson.scripts["dev:tauri"]).toContain("VITE_TAURI_DEV=true");
    expect(packageJson.scripts["dev:full"]).toContain("--vite-env development");
    expect(packageJson.scripts["dev:full"]).toContain("VITE_USE_BACKEND=true");
    expect(packageJson.scripts["dev:full"]).not.toContain("API_TOKEN");
    expect(packageJson.scripts["dev:full"]).not.toContain("API_LOCAL_DEV_SESSION");
    expect(devConfig.app.security.csp).toContain("http://localhost:5173");
    expect(devConfig.app.security.csp).toContain("ws://localhost:5173");
  });
});
