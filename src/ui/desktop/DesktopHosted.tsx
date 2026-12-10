import { useCallback, useEffect, useId, useState } from "react";
import { ApiError, getHosts, putHosts, type HostListResponse } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  SettingRow,
  SettingsStatusBanner,
  SettingsToggle,
} from "../views/settings/settingsComponents";
import {
  isValidHostname,
  primaryButtonClass,
  secondaryButtonClass,
} from "../views/settings/settingsHelpers";
import { desktop } from "./bridge";
import { useDesktopStatus } from "./DesktopStatus";

const panel = "space-y-3 rounded-lg border border-border bg-surface-secondary p-4";

export function DesktopHosted() {
  const desktopStatus = useDesktopStatus();
  const status = desktopStatus?.status;
  const [policy, setPolicy] = useState<HostListResponse | null>(null);
  const [hostnames, setHostnames] = useState("");
  const [pending, setPending] = useState<string | null>("load");
  const [notice, setNotice] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [confirmRotation, setConfirmRotation] = useState(false);
  const hostInput = useId();

  const acceptPolicy = useCallback((confirmed: HostListResponse) => {
    setPolicy(confirmed);
    setHostnames(confirmed.custom_hosts.join(", "));
  }, []);

  const load = useCallback(async () => {
    try {
      acceptPolicy(await getHosts());
      setNotice(null);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Could not load hosting policy.",
      });
    } finally {
      setPending(null);
    }
  }, [acceptPolicy]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, operation: () => Promise<string>) {
    setPending(key);
    setNotice(null);
    try {
      setNotice({ kind: "success", text: await operation() });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not complete the action.",
      });
    } finally {
      setPending(null);
    }
  }

  function apply() {
    if (!policy) return;
    const hosts = [
      ...new Set(
        hostnames
          .split(",")
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (hosts.some((item) => !isValidHostname(item))) {
      setNotice({
        kind: "error",
        text: "Enter plain ASCII hostnames without ports, paths, or wildcards.",
      });
      return;
    }
    void act("apply", async () => {
      acceptPolicy(await putHosts({ hosts }));
      await desktopStatus?.refresh();
      return "Hosting policy updated.";
    });
  }

  const busy = pending !== null;
  const values = [
    ...(status
      ? [
          {
            label: "Tailscale command",
            value: `tailscale serve --bg http://127.0.0.1:${status.port}`,
          },
        ]
      : []),
    ...(policy?.enabled
      ? policy.custom_hosts
          .filter((host) => policy.hosts.includes(host))
          .map((host) => ({ label: "HTTPS URL", value: `https://${host}` }))
      : []),
  ];

  return (
    <div className="max-w-xl space-y-4 text-sm text-on-surface">
      <header>
        <h2 className="text-lg font-semibold">Hosted web access</h2>
        <p className="mt-1 text-on-surface-muted">
          Desktop and hosted browsers share one local database.
        </p>
      </header>

      <section className={panel} aria-label="Local server status">
        {status ? (
          <>
            <h3 className="font-medium">Local server running</h3>
            <dl className="space-y-1 text-xs text-on-surface-secondary">
              <div className="flex flex-wrap gap-x-2">
                <dt>Database:</dt>
                <dd className="break-all font-mono">{status.database_path}</dd>
              </div>
              <div className="flex gap-2">
                <dt>Loopback port:</dt>
                <dd className="font-mono">{status.port}</dd>
              </div>
            </dl>
          </>
        ) : (
          !desktopStatus?.error && (
            <p role="status" className="text-on-surface-muted">
              Reading local server status…
            </p>
          )
        )}
        {desktopStatus?.error && (
          <SettingsStatusBanner kind="error">
            {desktopStatus.error}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void desktopStatus.refresh()}
            >
              Retry status
            </button>
          </SettingsStatusBanner>
        )}
      </section>

      {notice && <SettingsStatusBanner kind={notice.kind}>{notice.text}</SettingsStatusBanner>}
      {!policy ? (
        busy ? (
          <p role="status" className="text-on-surface-muted">
            Loading hosting policy…
          </p>
        ) : (
          <button
            type="button"
            className={secondaryButtonClass()}
            onClick={() => {
              setPending("load");
              void load();
            }}
          >
            Retry hosting policy
          </button>
        )
      ) : (
        <section className={panel} aria-label="Hosting policy">
          <SettingRow
            label="Hosted web access"
            description="Allow configured hostnames on your Tailnet. Off by default."
          >
            <SettingsToggle
              label="Hosted web access"
              enabled={policy.enabled}
              disabled={busy}
              onToggle={() =>
                void act("hosting", async () => {
                  const confirmed = await putHosts({
                    enabled: !policy.enabled,
                    hosts: policy.custom_hosts,
                  });
                  setPolicy(confirmed);
                  await desktopStatus?.refresh();
                  return confirmed.enabled
                    ? "Hosted web access enabled."
                    : "Hosted web access disabled.";
                })
              }
            />
          </SettingRow>
          <dl className="space-y-2 text-xs text-on-surface-secondary">
            <div>
              <dt className="font-medium">
                Effective hosts · {policy.enabled ? "Hosting on" : "Hosting off"}
              </dt>
              <dd className="mt-0.5 break-words font-mono">{policy.hosts.join(", ") || "None"}</dd>
            </div>
            <div>
              <dt className="font-medium">Listener and CLI hosts (read-only)</dt>
              <dd className="mt-0.5 break-words font-mono">
                {policy.cli_hosts.join(", ") || "None"}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Retained custom hosts</dt>
              <dd className="mt-0.5 break-words font-mono">
                {policy.custom_hosts.join(", ") || "None"}
              </dd>
            </div>
          </dl>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) apply();
            }}
          >
            <label htmlFor={hostInput} className="block">
              Tailnet or MagicDNS hostnames
            </label>
            <input
              id={hostInput}
              aria-describedby={`${hostInput}-help`}
              value={hostnames}
              onChange={(event) => setHostnames(event.target.value)}
              disabled={busy}
              placeholder="example.ts.net"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono focus-visible:outline-2 focus-visible:outline-focus"
            />
            <p id={`${hostInput}-help`} className="text-xs text-on-surface-muted">
              Separate multiple hostnames with commas. Turning hosting off keeps this list.
            </p>
            <button type="submit" disabled={busy} className={primaryButtonClass(busy)}>
              {pending === "apply" ? "Applying…" : "Apply"}
            </button>
          </form>
        </section>
      )}

      {values.length > 0 && (
        <section className={panel} aria-label="Tailscale Serve">
          <h3 className="font-medium">Tailscale Serve</h3>
          <p className="text-xs text-on-surface-muted">
            After connecting Tailscale, run this command on this computer. Junban only displays the
            command; it does not run it.
          </p>
          {values.map(({ label, value }) => (
            <div key={value} className="flex flex-wrap items-end gap-2">
              <label className="min-w-40 flex-1 space-y-1">
                <span className="block text-xs text-on-surface-secondary">{label}</span>
                <input
                  readOnly
                  value={value}
                  className="w-full rounded border border-border bg-surface px-2 py-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-focus"
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <button
                type="button"
                disabled={busy}
                aria-label={`Copy ${label}: ${value}`}
                className={secondaryButtonClass(busy)}
                onClick={() =>
                  void act("copy", async () => {
                    await navigator.clipboard.writeText(value);
                    return `${label} copied.`;
                  })
                }
              >
                Copy
              </button>
            </div>
          ))}
        </section>
      )}

      <section className={panel} aria-label="Access token">
        <h3 className="font-medium">Access token</h3>
        <p className="text-xs text-on-surface-muted">
          Hosted browsers need this token. Rotation invalidates it immediately, without
          disconnecting this desktop session.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="img"
            className="font-mono text-on-surface-muted"
            aria-label="Access token hidden"
          >
            ••••••••
          </span>
          <button
            type="button"
            data-desktop-copy-token
            disabled={busy}
            className={secondaryButtonClass(busy)}
            onClick={() =>
              void act("token", async () => {
                await desktop.copyToken();
                return "Access token copied.";
              })
            }
          >
            Copy token
          </button>
          <button
            type="button"
            disabled={busy}
            className={secondaryButtonClass(busy)}
            onClick={() => setConfirmRotation(true)}
          >
            Rotate token
          </button>
        </div>
      </section>

      {status && (
        <section className={panel} aria-label="Startup">
          <SettingRow
            label="Launch at login"
            description="Start Junban in the tray without opening a window."
          >
            {status.autostart !== null && (
              <SettingsToggle
                label="Launch at login"
                enabled={status.autostart}
                disabled={busy || !!status.autostart_error}
                onToggle={() =>
                  void act("login", async () => {
                    const confirmed = await desktopStatus.setAutostart(!status.autostart);
                    if (confirmed === status.autostart)
                      throw new Error("The operating system did not change launch at login.");
                    return confirmed ? "Launch at login enabled." : "Launch at login disabled.";
                  })
                }
              />
            )}
          </SettingRow>
          {(status.autostart === null || status.autostart_error) && (
            <SettingsStatusBanner kind="error">
              {status.autostart_error ?? "Launch at login is unavailable."}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void desktopStatus.refresh()}
              >
                Retry startup status
              </button>
            </SettingsStatusBanner>
          )}
        </section>
      )}

      <ConfirmDialog
        open={confirmRotation}
        title="Rotate access token?"
        message="Existing hosted browsers and clients will need the new access token immediately. Use Copy token to share it after rotation."
        confirmLabel="Rotate token"
        confirmData={{ "data-desktop-rotate-token": true }}
        cancelLabel="Cancel"
        danger
        pending={pending === "rotate"}
        onConfirm={() =>
          void act("rotate", async () => {
            try {
              await desktop.rotateToken();
              return "Access token rotated. Use Copy token to replace it in hosted clients.";
            } finally {
              setConfirmRotation(false);
            }
          })
        }
        onCancel={() => setConfirmRotation(false)}
      />
    </div>
  );
}
