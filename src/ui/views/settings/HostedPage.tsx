/**
 * Hosted operations — allowed hosts list and one-time token rotation.
 */
import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  generateOperationId,
  getHosts,
  putHosts,
  rotateToken,
  storeToken,
} from "../../api/client";
import { useWorkspace } from "../../context/WorkspaceContext";
import type { SettingsSection } from "../../hooks/useRouting";
import {
  Field,
  SettingsCard,
  SettingsShell,
  StatusBanner,
  TextInput,
} from "./settingsShared";
import {
  isValidHostname,
  primaryButtonClass,
  secondaryButtonClass,
} from "./settingsHelpers";

export function HostedPage({
  onNavigateSection,
}: {
  onNavigateSection: (section: SettingsSection) => void;
}) {
  const { showToast } = useWorkspace();
  const [hosts, setHosts] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [draftHost, setDraftHost] = useState("");
  const [rotating, setRotating] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadHosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getHosts();
      setHosts(response.hosts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load allowed hosts.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHosts();
  }, [loadHosts]);

  const persistHosts = useCallback(
    async (next: string[]) => {
      setSaving(true);
      setError(null);
      setFieldError(null);
      try {
        const response = await putHosts({ hosts: next });
        setHosts(response.hosts);
        showToast("success", "Hosts updated");
      } catch (err) {
        if (err instanceof ApiError) {
          setError(err.message);
          if (err.fields) {
            const first = Object.values(err.fields)[0];
            if (first) setFieldError(first);
          }
        } else {
          setError("Could not update hosts.");
        }
      } finally {
        setSaving(false);
      }
    },
    [showToast],
  );

  const handleAdd = useCallback(() => {
    const host = draftHost.trim().toLowerCase();
    setFieldError(null);
    if (!host) {
      setFieldError("Enter a hostname.");
      return;
    }
    if (!isValidHostname(host)) {
      setFieldError("Hostname must be ASCII-only without ports, paths, or wildcards.");
      return;
    }
    if (hosts.some((existing) => existing.toLowerCase() === host)) {
      setFieldError("That host is already listed.");
      return;
    }
    setDraftHost("");
    void persistHosts([...hosts, host]);
  }, [draftHost, hosts, persistHosts]);

  const handleRemove = useCallback(
    (host: string) => {
      void persistHosts(hosts.filter((item) => item !== host));
    },
    [hosts, persistHosts],
  );

  const handleRotate = useCallback(async () => {
    if (rotating) return;
    const confirmed = window.confirm(
      "Rotate the access token? Existing clients will need the new token immediately.",
    );
    if (!confirmed) return;
    setRotating(true);
    setError(null);
    setNewToken(null);
    setCopied(false);
    try {
      const response = await rotateToken(generateOperationId());
      setNewToken(response.token);
      storeToken(response.token);
      showToast("info", "Token rotated — copy it now");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Token rotation failed.");
    } finally {
      setRotating(false);
    }
  }, [rotating, showToast]);

  const handleCopy = useCallback(async () => {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken);
      setCopied(true);
      showToast("success", "Token copied");
    } catch {
      setFieldError("Could not copy automatically — select and copy the token manually.");
    }
  }, [newToken, showToast]);

  return (
    <SettingsShell
      title="Hosted"
      description="Access control for the hosted server"
      section="hosted"
      onNavigateSection={onNavigateSection}
    >
      <div className="space-y-5">
        {error && <StatusBanner kind="error">{error}</StatusBanner>}

        <SettingsCard
          title="Allowed hosts"
          description="CLI hosts are always retained. Extra hostnames must be plain ASCII without ports."
        >
          {loading ? (
            <p className="text-sm text-on-surface-muted">Loading hosts…</p>
          ) : (
            <>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {hosts.length === 0 ? (
                  <li className="px-3 py-3 text-sm text-on-surface-muted">No hosts configured.</li>
                ) : (
                  hosts.map((host) => (
                    <li
                      key={host}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 truncate font-mono text-on-surface">{host}</span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleRemove(host)}
                        className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </li>
                  ))
                )}
              </ul>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <Field id="hosted-add-host" label="Add hostname" error={fieldError}>
                    <TextInput
                      id="hosted-add-host"
                      value={draftHost}
                      placeholder="example.ts.net"
                      disabled={saving}
                      error={fieldError}
                      className="max-w-none font-mono"
                      onChange={setDraftHost}
                    />
                  </Field>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleAdd}
                  className={primaryButtonClass(saving)}
                >
                  {saving ? "Saving…" : "Add host"}
                </button>
              </div>
            </>
          )}
        </SettingsCard>

        <SettingsCard title="Access token" description="Rotate the bearer token used by this profile">
          <p className="text-sm text-on-surface-secondary">
            Rotation invalidates the previous token immediately. Save the new value somewhere safe
            — it is shown only once.
          </p>
          <button
            type="button"
            disabled={rotating}
            onClick={() => void handleRotate()}
            className={secondaryButtonClass(rotating)}
          >
            {rotating ? "Rotating…" : "Rotate token"}
          </button>

          {newToken && (
            <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-3">
              <StatusBanner kind="warning">
                Save this token — it will not be shown again.
              </StatusBanner>
              <label htmlFor="rotated-token" className="block text-sm font-medium text-on-surface">
                New access token
              </label>
              <textarea
                id="rotated-token"
                readOnly
                value={newToken}
                rows={3}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                onFocus={(event) => event.currentTarget.select()}
              />
              <button type="button" onClick={() => void handleCopy()} className={primaryButtonClass()}>
                {copied ? "Copied" : "Copy to clipboard"}
              </button>
            </div>
          )}
        </SettingsCard>
      </div>
    </SettingsShell>
  );
}
