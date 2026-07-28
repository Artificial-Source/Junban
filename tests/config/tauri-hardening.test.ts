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

  it("pins the exact historical 4BCB Minisign updater public authority", () => {
    const config = readJson<{ plugins: { updater: { pubkey: string } } }>(
      "src-tauri/tauri.conf.json",
    );
    const expectedBase64 =
      "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRCQ0JGQzQ1QkU5OEU3RkUKUldUKzU1aStSZnpMU3poV2pvL2NHOVBXdjBqYUJkODdUTk9NT3lHeFl6Y3hObndmY0czMHBJcTcK";
    const expectedText =
      "untrusted comment: minisign public key: 4BCBFC45BE98E7FE\n" +
      "RWT+55i+RfzLSzhWjo/cG9PWv0jaBd87TNOMOyGxYzcxNnwfcG30pIq7\n";
    const expectedBytes = Buffer.from(
      "756e7472757374656420636f6d6d656e743a206d696e697369676e207075626c6963206b65793a20344243424643343542453938453746450a5257542b3535692b52667a4c537a68576a6f2f634739505776306a6142643837544e4f4d4f794778597a63784e6e776663473330704971370a",
      "hex",
    );
    const decoded = Buffer.from(config.plugins.updater.pubkey, "base64");

    expect(config.plugins.updater.pubkey).toBe(expectedBase64);
    expect(decoded.toString("base64")).toBe(config.plugins.updater.pubkey);
    expect(decoded.toString("utf8")).toBe(expectedText);
    expect(decoded).toEqual(expectedBytes);
    expect(decoded.toString("utf8")).not.toContain("A7747AF2BFB68D56");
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
      "allow-desktop-runtime-connection-config",
    ]);
    expect(rustEntry).toContain('const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture"');
    expect(rustEntry).toContain("hides_instead_of_closing(&label)");
    expect(rustEntry).toContain("api.prevent_close()");
    expect(rendererEntry).toContain('await import("./start-application.js")');
    expect(rendererEntry).toContain('await import("./native-lifecycle.js")');
    expect(rendererEntry.indexOf("await installMainNativeLifecycle()")).toBeLessThan(
      rendererEntry.indexOf("await loadPackagedDesktopRuntimeConfig()"),
    );
    expect(applicationEntry).not.toContain("installNativeLifecycleEarly()");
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
    const mainRuntimePermission = "allow-desktop-runtime-config";
    const captureRuntimePermission = "allow-desktop-runtime-connection-config";
    const mutatingRuntimePermissions = [
      "allow-desktop-runtime-retry",
      "allow-desktop-runtime-set-port",
      "allow-desktop-runtime-set-hosted-access",
      "allow-desktop-runtime-rotate-token",
      "allow-desktop-restore-pre-cutover-backup",
      "allow-desktop-runtime-request-restart",
    ];

    expect(nativeCapability.windows).toEqual(["main"]);
    expect(nativeCapability.permissions).toEqual(
      expect.arrayContaining([mainRuntimePermission, ...mutatingRuntimePermissions]),
    );
    expect(quickCapability.permissions).toContain(captureRuntimePermission);
    expect(quickCapability.permissions).not.toContain(mainRuntimePermission);
    for (const permission of mutatingRuntimePermissions) {
      expect(quickCapability.permissions).not.toContain(permission);
    }
    for (const permissionFile of [
      "desktop_runtime_connection_config.toml",
      "desktop_runtime_set_hosted_access.toml",
      "desktop_runtime_rotate_token.toml",
    ]) {
      expect(
        fs.readFileSync(
          path.join(process.cwd(), "src-tauri/permissions/autogenerated", permissionFile),
          "utf-8",
        ),
      ).toContain("# Automatically generated - DO NOT EDIT!");
    }
    expect(sidecarSource).toContain("JUNBAN_DESKTOP_OWNER_LOCK");
    expect(sidecarSource).toContain('.join("owner.lock")');
    expect(sidecarSource).not.toContain('.join("desktop-owner.lock")');
  });

  it("embeds Tauri's Common Controls v6 manifest into every Windows Rust artifact", () => {
    const buildScript = fs.readFileSync(path.join(process.cwd(), "src-tauri/build.rs"), "utf-8");
    const manifest = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/windows-app-manifest.xml"),
      "utf-8",
    );

    const windowsManifestSetup = buildScript.match(
      /#\[cfg\(target_os = "windows"\)\][\s\S]*?attributes\.windows_attributes\(tauri_build::WindowsAttributes::new_without_app_manifest\(\)\)/,
    )?.[0];

    expect(windowsManifestSetup).toBeDefined();
    expect(windowsManifestSetup).toContain('.join("windows-app-manifest.xml")');
    expect(windowsManifestSetup).toContain(".canonicalize()");
    expect(windowsManifestSetup).toContain("cargo:rerun-if-changed={}");
    expect(windowsManifestSetup).toContain("cargo:rustc-link-arg=/MANIFEST:EMBED");
    expect(windowsManifestSetup).toContain("cargo:rustc-link-arg=/MANIFESTUAC:NO");
    expect(windowsManifestSetup).toContain("cargo:rustc-link-arg=/MANIFESTINPUT:{}");
    expect(buildScript).not.toContain("cargo:rustc-link-arg-bin");
    expect(manifest.match(/<assemblyIdentity\b/g)).toHaveLength(1);
    expect(manifest).toMatch(
      /<assemblyIdentity\s+type="win32"\s+name="Microsoft\.Windows\.Common-Controls"\s+version="6\.0\.0\.0"\s+processorArchitecture="\*"\s+publicKeyToken="6595b64144ccf1df"\s+language="\*"\s*\/>/,
    );
    expect(manifest).not.toMatch(/<(?:trustInfo|compatibility|application|requestedPrivileges)\b/);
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

  it("grants exact autostart operations only to main and launches login starts hidden", () => {
    const packageJson = readJson<{ dependencies: Record<string, string> }>("package.json");
    const cargoToml = fs.readFileSync(path.join(process.cwd(), "src-tauri/Cargo.toml"), "utf-8");
    const rustEntry = fs.readFileSync(path.join(process.cwd(), "src-tauri/src/lib.rs"), "utf-8");
    const rendererEntry = fs.readFileSync(path.join(process.cwd(), "src/ui/main.tsx"), "utf-8");
    const config = readJson<{ app: { windows: Array<{ label: string; visible?: boolean }> } }>(
      "src-tauri/tauri.conf.json",
    );
    const defaultCapability = readJson<{ permissions: Array<string | object> }>(
      "src-tauri/capabilities/default.json",
    );
    const quickCapability = readJson<{ permissions: Array<string | object> }>(
      "src-tauri/capabilities/quick-capture.json",
    );
    const permissions = [
      "autostart:allow-enable",
      "autostart:allow-disable",
      "autostart:allow-is-enabled",
    ];

    expect(packageJson.dependencies["@tauri-apps/plugin-autostart"]).toBe("2.5.1");
    expect(cargoToml).toContain('tauri-plugin-autostart = "=2.5.1"');
    expect(rustEntry).toContain("tauri_plugin_autostart::MacosLauncher::LaunchAgent");
    expect(rustEntry).toContain('Some(vec!["--hidden"])');
    expect(rustEntry).toContain("if !launch_args_request_hidden(args)");
    expect(rustEntry).toContain("show_main_window(app);");
    expect(config.app.windows.find((window) => window.label === "main")?.visible).toBe(false);
    expect(rendererEntry).toContain("await loadPackagedDesktopRuntimeConfig()");
    expect(rendererEntry).not.toContain("--hidden");
    expect(defaultCapability.permissions).toEqual(expect.arrayContaining(permissions));
    for (const permission of permissions) {
      expect(quickCapability.permissions).not.toContain(permission);
    }
  });

  it("keeps native hosting authority and tokens outside complete backup projection", () => {
    const runtimeConfig = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/src/desktop_runtime_config.rs"),
      "utf-8",
    );
    const completeBackup = fs.readFileSync(
      path.join(process.cwd(), "src/storage/complete-backup.ts"),
      "utf-8",
    );
    expect(runtimeConfig).toContain('const CONFIG_DIRECTORY: &str = "desktop-runtime"');
    expect(runtimeConfig).toContain('const TOKEN_FILE: &str = "api-token.json"');
    expect(runtimeConfig).not.toContain("app_settings");
    expect(completeBackup).not.toContain("api-token.json");
    expect(completeBackup).not.toContain("runtime-config.json");
    expect(completeBackup).not.toContain("autostart");
    expect(completeBackup).toContain('"runtime-api-and-browser-credentials"');
  });

  it("keeps Tailscale setup display-only and the sidecar bound to loopback", () => {
    const runtime = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/src/desktop_runtime.rs"),
      "utf-8",
    );
    const sidecar = fs.readFileSync(
      path.join(process.cwd(), "src-tauri/src/desktop_sidecar.rs"),
      "utf-8",
    );
    expect(runtime).toContain('"tailscale serve --bg http://127.0.0.1:{}"');
    expect(runtime).not.toMatch(/Command::new\([^)]*tailscale/i);
    expect(sidecar).toContain('("API_HOST", "127.0.0.1".into())');
    expect(sidecar).toContain('http_probe(spec.config.port, "/api/health", None)');
    expect(sidecar).not.toContain('http_probe(spec.config.port, "/health", None)');
    expect(sidecar).not.toMatch(/Command::new\([^)]*tailscale/i);
    expect(sidecar).not.toContain('("API_HOST", "0.0.0.0".into())');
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

  it("serializes filesystem-heavy packaged runtime suites", () => {
    const packageJson = readJson<{ scripts: Record<string, string> }>("package.json");
    const packagedRuntime = packageJson.scripts["test:packaged-runtime"];
    const storageAuthoritySource = fs.readFileSync(
      path.join(process.cwd(), "tests/desktop-server/storage-authority.test.ts"),
      "utf-8",
    );

    expect(packagedRuntime).toContain("--maxWorkers=1");
    for (const suite of [
      "tests/desktop-server/storage-authority.test.ts",
      "tests/desktop-server/explicit-recovery.test.ts",
      "tests/desktop-server/owner-lock.test.ts",
      "tests/desktop-server/renderer-cutover.test.ts",
      "tests/desktop-server/shared-served-authority.test.ts",
      "tests/ui/desktop-runtime-config.test.ts",
      "tests/ui/api/helpers.desktop-runtime.test.ts",
      "tests/ui/api/complete-backup-operation.test.ts",
    ]) {
      expect(packagedRuntime).toContain(suite);
    }

    expect(storageAuthoritySource).toMatch(
      /const\s+DESKTOP_STORAGE_AUTHORITY_CUTOVER_TEST_TIMEOUT_MS\s*=\s*process\.platform\s*===\s*"win32"\s*\?\s*15_000\s*:\s*5_000\s*;/,
    );
    expect(storageAuthoritySource).toMatch(
      /function\s+describeDesktopStorageAuthorityCutover\s*\(\s*factory:\s*\(\)\s*=>\s*void\s*\)\s*:\s*void\s*\{[\s\S]*?describe\(\s*"desktop storage authority cutover"\s*,\s*\{\s*timeout:\s*DESKTOP_STORAGE_AUTHORITY_CUTOVER_TEST_TIMEOUT_MS\s*\}\s*,\s*factory\s*,?\s*\)/,
    );
    expect(storageAuthoritySource).toMatch(
      /describeDesktopStorageAuthorityCutover\(\s*\(\)\s*=>\s*\{/,
    );
    // Durable publication crash boundaries must stay independent cases under the
    // suite timeout — never one aggregate for-loop that shares a single budget.
    expect(storageAuthoritySource).toMatch(
      /const\s+durablePublicationBoundaries\s*=\s*\[[\s\S]*?\]\s*as\s+const\s+satisfies\s+readonly\s+DesktopStorageAuthorityBoundary\[\]\s*;/,
    );
    expect(storageAuthoritySource).toMatch(
      /it\.each\(\s*durablePublicationBoundaries\s*\)\(\s*["']reruns safely after durable publication boundary %s["']/,
    );
    expect(storageAuthoritySource).not.toMatch(
      /it\(\s*["']reruns safely after every durable publication boundary["']/,
    );
    expect(storageAuthoritySource).not.toMatch(/\bretry\s*:/);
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
