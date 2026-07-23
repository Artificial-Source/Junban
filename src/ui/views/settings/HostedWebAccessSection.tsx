import { useState, useEffect, useRef } from "react";
import {
  Globe,
  Copy,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  RotateCw,
  Loader2,
  ExternalLink,
  Terminal,
  CircleCheck,
  CircleAlert,
  LifeBuoy,
} from "lucide-react";
import { SettingRow, Toggle } from "./components.js";
import {
  type DesktopRuntimeConfig,
  setPackagedDesktopHostedAccess,
  rotatePackagedDesktopApiToken,
  retryPackagedDesktopRuntimeConfig,
  getPackagedDesktopAutostartEnabled,
  mutatePackagedDesktopAutostartEnabled,
} from "../../desktop-runtime-config.js";
import type { SettingsInitialFocus } from "./types.js";

type ClipboardStatus = "idle" | "success" | "error";
type ApplyPhase = "idle" | "applying" | "recovering" | "unknown";
type RotationPhase =
  | "idle"
  | "confirming"
  | "rotating"
  | "recovering"
  | "success"
  | "error"
  | "unknown";
type AutostartPhase = "loading" | "ready" | "toggling" | "unknown";
type AutostartOutcome = "none" | "mismatch" | "reconciled";

const COPY_RESET_MS = 2000;
const SUCCESS_RESET_MS = 5000;

/** Apply failed and recovery confirmed the desired config is not live.
 * Truthfully distinguishes the retained unapplied drafts from the reconciled
 * live authority. */
const HOSTED_NOT_APPLIED_MESSAGE =
  "Could not apply the requested settings. Your entries are retained so you can retry. The live configuration has been reconciled to the current state.";
/** Unknown-state recovery succeeded but confirmed the desired config is not
 * live. Reports current authority recovered while retaining unapplied drafts. */
const HOSTED_RECOVER_NOT_APPLIED_MESSAGE =
  "Recovery confirmed the requested settings are not live. Your entries are retained so you can retry. The current configuration has been reconciled.";

/** Test whether a string contains only ASCII characters (code points 0-127).
 * Matches Rust's `str::is_ascii()` so non-ASCII hostname tokens are rejected
 * before any normalization, exactly as native does. */
function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return false;
  }
  return true;
}

/** Lowercase only ASCII A-Z to a-z, leaving all other characters unchanged.
 * This matches Rust's `to_ascii_lowercase()` and never Unicode-folds
 * characters like the Kelvin sign (U+212A) that native would reject. */
function asciiToLower(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    result += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : value[i];
  }
  return result;
}

/** Return the first non-ASCII hostname token in the input, or null when all
 * tokens are ASCII. Detection happens before any normalization so non-ASCII
 * values native would reject are surfaced inline and never dispatched. */
function findNonAsciiHostnameToken(input: string): string | null {
  for (const part of input.split(/[,\s]+/)) {
    if (part.length === 0) continue;
    if (!isAscii(part)) return part.trim();
  }
  return null;
}

/** Canonicalize parsed hostname drafts to match native BTreeSet
 * normalization: ASCII-only lowercase/trim, deduplicate, and sort lexically.
 * Non-ASCII tokens are rejected before normalization — native does the same
 * — and are surfaced separately as inline guidance. This ensures that an
 * applied request with unsorted or duplicate hostnames recovers sorted/deduped
 * and is correctly recognized as live. Native strict validation remains the
 * authority for what is accepted. */
function parseHostnames(input: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of input.split(/[,\s]+/)) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    // Reject non-ASCII tokens before any normalization — native rejects them
    // with DESKTOP_RUNTIME_HOSTNAMES_INVALID.
    if (!isAscii(trimmed)) continue;
    const normalized = asciiToLower(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  result.sort();
  return result;
}

function hostnamesEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((h, i) => h === b[i]);
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reusable copy button with visible role=status success / role=alert failure.
 * Manages its own transient status and async-unmount safety.
 */
function CopyButton({
  text,
  label,
  disabled,
}: {
  text: string;
  label: string;
  disabled?: boolean;
}) {
  const [status, setStatus] = useState<ClipboardStatus>("idle");
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    const success = await copyToClipboard(text);
    if (!mountedRef.current) return;
    setStatus(success ? "success" : "error");
    timeoutRef.current = setTimeout(() => {
      if (mountedRef.current) setStatus("idle");
    }, COPY_RESET_MS);
  };

  return (
    <span className="inline-flex flex-shrink-0 items-center gap-2">
      <button
        type="button"
        onClick={handleCopy}
        disabled={disabled}
        aria-label={label}
        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-on-surface-secondary transition-colors hover:bg-surface-secondary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
      >
        {status === "success" ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
        Copy
      </button>
      {status === "success" && (
        <span role="status" className="text-xs text-success">
          Copied
        </span>
      )}
      {status === "error" && (
        <span role="alert" className="text-xs text-error">
          Copy failed
        </span>
      )}
    </span>
  );
}

function ServerStatusInfo({ authority }: { authority: DesktopRuntimeConfig }) {
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface-secondary p-4 text-sm">
      <div className="flex items-center gap-2">
        <span
          className="inline-flex h-2 w-2 flex-shrink-0 rounded-full bg-success"
          aria-hidden="true"
        />
        <span className="font-medium text-on-surface">Local server running</span>
      </div>
      <dl className="space-y-1 text-on-surface-secondary">
        <div className="flex items-start gap-2">
          <dt className="flex-shrink-0 text-xs text-on-surface-muted">Database:</dt>
          <dd className="min-w-0 break-all font-mono text-xs text-on-surface-secondary">
            {authority.databaseLocation}
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="flex-shrink-0 text-xs text-on-surface-muted">Loopback port:</dt>
          <dd className="font-mono text-xs text-on-surface-secondary">{authority.port}</dd>
        </div>
      </dl>
      <p className="text-xs text-on-surface-muted">
        Desktop and hosted web clients share this one database through the local server.
      </p>
    </div>
  );
}

function HostedAccessForm({
  authority,
  onAuthorityChange,
  initialFocus,
  onInitialFocusApplied,
}: {
  authority: DesktopRuntimeConfig;
  onAuthorityChange: (config: DesktopRuntimeConfig) => void;
  initialFocus?: SettingsInitialFocus;
  onInitialFocusApplied?: () => void;
}) {
  const [hostedDraft, setHostedDraft] = useState(authority.hostedAccess);
  const [hostnameDraft, setHostnameDraft] = useState(authority.hostnames.join(", "));
  const [applyPhase, setApplyPhase] = useState<ApplyPhase>("idle");
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applySuccess, setApplySuccess] = useState(false);
  const [applyRecovered, setApplyRecovered] = useState(false);
  const mountedRef = useRef(true);
  const applyGenerationRef = useRef(0);
  const successTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toggleWrapperRef = useRef<HTMLDivElement>(null);
  const initialFocusAppliedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (initialFocus !== "server-connection" || initialFocusAppliedRef.current) return;
    queueMicrotask(() => {
      if (initialFocusAppliedRef.current) return;
      const checkbox =
        toggleWrapperRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!checkbox?.isConnected) return;
      initialFocusAppliedRef.current = true;
      checkbox.focus({ preventScroll: true });
      onInitialFocusApplied?.();
    });
  }, [initialFocus, onInitialFocusApplied]);

  const parsedDraftHostnames = parseHostnames(hostnameDraft);
  const nonAsciiToken = findNonAsciiHostnameToken(hostnameDraft);
  const hasNonAsciiError = nonAsciiToken !== null;
  const draftChanged =
    hostedDraft !== authority.hostedAccess ||
    !hostnamesEqual(parsedDraftHostnames, authority.hostnames);
  const applying = applyPhase === "applying";
  const recovering = applyPhase === "recovering";
  const unknown = applyPhase === "unknown";
  const busy = applying || recovering;
  const missingHostname = hostedDraft && parsedDraftHostnames.length === 0 && !hasNonAsciiError;

  const handleToggle = () => {
    if (busy) return;
    setHostedDraft(!hostedDraft);
    setApplyError(null);
    setApplySuccess(false);
  };

  const handleHostnameChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setHostnameDraft(event.target.value);
    setApplyError(null);
    setApplySuccess(false);
  };

  const handleApply = async () => {
    if (busy || unknown || missingHostname) return;
    const desiredHostedAccess = hostedDraft;
    const desiredHostnames = parsedDraftHostnames;
    setApplyPhase("applying");
    setApplyError(null);
    setApplySuccess(false);
    setApplyRecovered(false);
    if (successTimeoutRef.current) {
      clearTimeout(successTimeoutRef.current);
      successTimeoutRef.current = null;
    }
    const generation = ++applyGenerationRef.current;
    try {
      const config = await setPackagedDesktopHostedAccess(desiredHostedAccess, desiredHostnames);
      if (!mountedRef.current || generation !== applyGenerationRef.current) return;
      onAuthorityChange(config);
      setHostedDraft(config.hostedAccess);
      setHostnameDraft(config.hostnames.join(", "));
      setApplyPhase("idle");
      setApplySuccess(true);
      successTimeoutRef.current = setTimeout(() => {
        if (mountedRef.current) setApplySuccess(false);
      }, SUCCESS_RESET_MS);
    } catch {
      if (!mountedRef.current || generation !== applyGenerationRef.current) return;
      // The native mutation persists before the sidecar restart, so a rejection
      // is ambiguous: the config may already be written. Reconcile authority via
      // recovery — never re-run the mutation automatically.
      setApplyPhase("recovering");
      try {
        const recovered = await retryPackagedDesktopRuntimeConfig();
        if (!mountedRef.current || generation !== applyGenerationRef.current) return;
        onAuthorityChange(recovered);
        const isLive =
          recovered.hostedAccess === desiredHostedAccess &&
          hostnamesEqual(recovered.hostnames, desiredHostnames);
        if (isLive) {
          // The desired config is live — the restart completed despite the rejection.
          setHostedDraft(recovered.hostedAccess);
          setHostnameDraft(recovered.hostnames.join(", "));
          setApplyPhase("idle");
          setApplySuccess(true);
          setApplyRecovered(true);
          successTimeoutRef.current = setTimeout(() => {
            if (mountedRef.current) setApplySuccess(false);
          }, SUCCESS_RESET_MS);
        } else {
          // Recovery confirmed the desired config was not applied.
          // Preserve the user's drafts so they can retry without re-entering,
          // and truthfully distinguish the live recovered authority from the
          // retained unapplied drafts.
          setApplyPhase("idle");
          setApplyError(HOSTED_NOT_APPLIED_MESSAGE);
        }
      } catch {
        if (!mountedRef.current || generation !== applyGenerationRef.current) return;
        setApplyPhase("unknown");
      }
    }
  };

  const handleRetry = () => {
    setApplyError(null);
    void handleApply();
  };

  const handleRecover = async () => {
    if (recovering) return;
    // Capture the user's drafts before recovery so the recovered authority can
    // be compared to them instead of silently discarding unapplied drafts.
    const desiredHostedAccess = hostedDraft;
    const desiredHostnames = parsedDraftHostnames;
    setApplyPhase("recovering");
    setApplyError(null);
    setApplySuccess(false);
    setApplyRecovered(false);
    if (successTimeoutRef.current) {
      clearTimeout(successTimeoutRef.current);
      successTimeoutRef.current = null;
    }
    const generation = ++applyGenerationRef.current;
    try {
      const recovered = await retryPackagedDesktopRuntimeConfig();
      if (!mountedRef.current || generation !== applyGenerationRef.current) return;
      onAuthorityChange(recovered);
      const isLive =
        recovered.hostedAccess === desiredHostedAccess &&
        hostnamesEqual(recovered.hostnames, desiredHostnames);
      if (isLive) {
        // Desired config is live — update drafts to match and report success.
        setHostedDraft(recovered.hostedAccess);
        setHostnameDraft(recovered.hostnames.join(", "));
        setApplyPhase("idle");
        setApplySuccess(true);
        setApplyRecovered(true);
        successTimeoutRef.current = setTimeout(() => {
          if (mountedRef.current) setApplySuccess(false);
        }, SUCCESS_RESET_MS);
      } else {
        // Recovery confirmed the desired config is not applied. Retain the
        // user's drafts and report the current authority recovered / the
        // request still unapplied. Never auto-repeat the mutation.
        setApplyPhase("idle");
        setApplyError(HOSTED_RECOVER_NOT_APPLIED_MESSAGE);
      }
    } catch {
      if (!mountedRef.current || generation !== applyGenerationRef.current) return;
      setApplyPhase("unknown");
    }
  };

  return (
    <div
      className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4"
      aria-busy={busy || undefined}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-on-surface">Hosted web access</p>
          <p className="text-xs text-on-surface-muted">
            Serve the Junban web interface to other devices on your Tailnet or MagicDNS network. Off
            by default.
          </p>
        </div>
        <div ref={toggleWrapperRef}>
          <Toggle
            enabled={hostedDraft}
            onToggle={handleToggle}
            disabled={busy}
            label="Enable hosted web access"
          />
        </div>
      </div>

      <label className="block">
        <span className="block text-sm font-medium text-on-surface-secondary mb-1">
          Tailnet or MagicDNS hostname
        </span>
        <input
          type="text"
          value={hostnameDraft}
          onChange={handleHostnameChange}
          disabled={busy}
          placeholder="junban.tailnet.ts.net"
          aria-label="Tailnet or MagicDNS hostname"
          aria-describedby="hosted-hostname-hint"
          className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-surface text-on-surface disabled:cursor-not-allowed disabled:opacity-50"
        />
        <span id="hosted-hostname-hint" className="block mt-1 text-xs text-on-surface-muted">
          Enter your exact Tailscale hostname. Separate multiple hostnames with commas. Required
          when hosting is enabled.
        </span>
      </label>

      {missingHostname && (
        <p role="alert" className="text-xs text-error">
          Enter at least one hostname before enabling hosted web access.
        </p>
      )}

      {hasNonAsciiError && (
        <p role="alert" className="text-xs text-error">
          Hostnames must contain only ASCII characters (a-z, 0-9, hyphens, and dots). Non-ASCII
          characters are not valid DNS names and were not applied.
        </p>
      )}

      {applying && (
        <p
          role="status"
          aria-live="polite"
          className="flex items-center gap-1.5 text-xs text-on-surface-muted"
        >
          <Loader2
            size={14}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          Applying changes. Junban will restart its local server.
        </p>
      )}

      {recovering && (
        <p
          role="status"
          aria-live="polite"
          className="flex items-center gap-1.5 text-xs text-on-surface-muted"
        >
          <Loader2
            size={14}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          Reconciling configuration after the restart…
        </p>
      )}

      {applySuccess && !busy && (
        <p role="status" className="flex items-center gap-1.5 text-xs text-success">
          <CircleCheck size={14} aria-hidden="true" />
          {applyRecovered
            ? "Settings were applied during the server restart. The displayed configuration is now live."
            : "Settings applied. The displayed configuration is now live."}
        </p>
      )}

      {applyError && !busy && (
        <div role="alert" className="space-y-1.5">
          <p className="flex items-start gap-1.5 text-xs text-error">
            <CircleAlert size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
            {applyError}
          </p>
          <button
            type="button"
            onClick={handleRetry}
            className="text-xs font-medium text-accent-foreground underline hover:opacity-80"
          >
            Retry
          </button>
        </div>
      )}

      {unknown && (
        <div role="alert" className="space-y-1.5">
          <p className="flex items-start gap-1.5 text-xs text-error">
            <CircleAlert size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
            Could not confirm whether the hosted access settings were applied. Use desktop server
            recovery to reconcile the configuration.
          </p>
          <button
            type="button"
            onClick={handleRecover}
            disabled={recovering}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LifeBuoy size={14} aria-hidden="true" />
            Recover configuration
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleApply}
          disabled={busy || unknown || !draftChanged || missingHostname || hasNonAsciiError}
          className="min-h-[40px] rounded-lg bg-on-surface px-4 py-2 text-sm text-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {applying ? "Applying…" : "Apply"}
        </button>
      </div>
    </div>
  );
}

function TailscaleGuidance({ authority }: { authority: DesktopRuntimeConfig }) {
  if (!authority.hostedAccess) {
    return (
      <div className="space-y-2 rounded-lg border border-border bg-surface-secondary p-4">
        <p className="text-sm font-medium text-on-surface">Tailscale Serve</p>
        {authority.hostnames.length > 0 ? (
          <p className="text-xs text-on-surface-muted">
            Hosted access is off. Retained hostname settings are inactive. Enable and apply hosted
            access first, then run the Tailscale Serve command shown here.
          </p>
        ) : (
          <p className="text-xs text-on-surface-muted">
            Hosted access is off. Enable and apply hosted access with a hostname to serve the web
            interface on your Tailnet or MagicDNS network.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
      <p className="text-sm font-medium text-on-surface">Tailscale Serve</p>
      <p className="text-xs text-on-surface-muted">
        Run this command once on this machine after Tailscale is connected. Junban does not install,
        log in to, or configure Tailscale — it only displays the command for you to run.
      </p>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Terminal size={14} className="flex-shrink-0 text-on-surface-muted" aria-hidden="true" />
          <code className="min-w-0 flex-1 overflow-x-auto rounded-md bg-surface-tertiary px-2 py-1.5 text-xs font-mono text-on-surface">
            {authority.tailscaleServeCommand}
          </code>
          <CopyButton text={authority.tailscaleServeCommand} label="Copy Tailscale Serve command" />
        </div>

        {authority.servedUrls.length > 0 ? (
          authority.servedUrls.map((url) => (
            <div key={url} className="flex items-center gap-2">
              <ExternalLink
                size={14}
                className="flex-shrink-0 text-on-surface-muted"
                aria-hidden="true"
              />
              <code className="min-w-0 flex-1 overflow-x-auto rounded-md bg-surface-tertiary px-2 py-1.5 text-xs font-mono text-on-surface">
                {url}
              </code>
              <CopyButton text={url} label={`Copy ${url}`} />
            </div>
          ))
        ) : (
          <p className="text-xs text-on-surface-muted">
            Served URLs appear here after you enable hosting with a hostname.
          </p>
        )}
      </div>
      <p className="text-xs text-on-surface-muted">
        Hosted access stays active while Junban is running (including in the tray) and stops when
        you explicitly quit the app.
      </p>
    </div>
  );
}

function TokenControls({
  authority,
  onAuthorityChange,
}: {
  authority: DesktopRuntimeConfig;
  onAuthorityChange: (config: DesktopRuntimeConfig) => void;
}) {
  const [tokenRevealed, setTokenRevealed] = useState(false);
  const [rotationPhase, setRotationPhase] = useState<RotationPhase>("idle");
  const [rotationError, setRotationError] = useState<string | null>(null);
  const [rotationNote, setRotationNote] = useState<"recovered" | null>(null);
  const mountedRef = useRef(true);
  const rotationGenerationRef = useRef(0);
  // Retains the exact token held when an explicit rotation began, preserved
  // across ambiguous failure/unknown/status-only retry. HostedAccessForm can
  // update the parent authority (and therefore authority.apiToken) while token
  // status remains unknown, so recovery comparisons must use this retained
  // value rather than the current shared authority token. Cleared only after
  // settled dismissal or replaced by a new explicit rotation.
  const preActionTokenRef = useRef<string | null>(null);

  // Focus management refs.
  const rotateButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const pendingStatusRef = useRef<HTMLParagraphElement>(null);
  const successDismissRef = useRef<HTMLButtonElement>(null);
  const errorRetryRef = useRef<HTMLButtonElement>(null);
  const unknownMessageRef = useRef<HTMLParagraphElement>(null);
  const restoreFocusToRotateRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Mask the token whenever it changes (e.g. after rotation).
  useEffect(() => {
    setTokenRevealed(false);
  }, [authority.apiToken]);

  // Deliberate focus management on every phase settlement.
  useEffect(() => {
    switch (rotationPhase) {
      case "confirming":
        confirmButtonRef.current?.focus({ preventScroll: true });
        break;
      case "rotating":
      case "recovering":
        pendingStatusRef.current?.focus({ preventScroll: true });
        break;
      case "success":
        successDismissRef.current?.focus({ preventScroll: true });
        break;
      case "error":
        errorRetryRef.current?.focus({ preventScroll: true });
        break;
      case "unknown":
        unknownMessageRef.current?.focus({ preventScroll: true });
        break;
      case "idle":
        if (restoreFocusToRotateRef.current) {
          restoreFocusToRotateRef.current = false;
          rotateButtonRef.current?.focus({ preventScroll: true });
        }
        break;
    }
  }, [rotationPhase]);

  const rotating = rotationPhase === "rotating";
  const recovering = rotationPhase === "recovering";
  const unknown = rotationPhase === "unknown";
  const busy = rotating || recovering;

  const handleRotateClick = () => {
    setRotationPhase("confirming");
    setRotationError(null);
    setRotationNote(null);
  };

  const handleRotateCancel = () => {
    restoreFocusToRotateRef.current = true;
    setRotationPhase("idle");
    setRotationError(null);
    setRotationNote(null);
  };

  const handleRotateConfirm = async () => {
    // Store the pre-rotation token in a ref at the start of each explicit
    // rotation so it persists across ambiguous failure/unknown/status-only
    // retry and is not affected by intervening authority updates.
    preActionTokenRef.current = authority.apiToken;
    const preActionToken = preActionTokenRef.current;
    setRotationPhase("rotating");
    setRotationError(null);
    setRotationNote(null);
    const generation = ++rotationGenerationRef.current;
    try {
      const config = await rotatePackagedDesktopApiToken();
      if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
      // Compare the returned token to the pre-action token to report truthfully.
      onAuthorityChange(config);
      if (config.apiToken !== preActionToken) {
        setRotationPhase("success");
      } else {
        // Rotation returned the same token — treat as not applied rather than
        // success. A retry is safe because this path has confirmed authority.
        setRotationPhase("error");
        setRotationError(
          "Token rotation did not apply. The token was not changed. Retry to rotate the token again.",
        );
      }
    } catch {
      if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
      // Mutation failed. Recover/reload authority without generating another token.
      setRotationPhase("recovering");
      try {
        const recovered = await retryPackagedDesktopRuntimeConfig();
        if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
        onAuthorityChange(recovered);
        if (recovered.apiToken !== preActionToken) {
          // The token was rotated during the failed restart.
          setRotationPhase("success");
          setRotationNote("recovered");
        } else {
          // Recovery confirmed the previous token is still active.
          setRotationPhase("error");
          setRotationError(
            "Token rotation did not apply. The previous token is still active and remote clients are unaffected.",
          );
        }
      } catch {
        if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
        // Immediately mask the token on entering unknown — an already-revealed
        // stale token must not stay visible, and reveal/copy stay disabled until
        // status is reconciled.
        setTokenRevealed(false);
        setRotationPhase("unknown");
      }
    }
  };

  const handleRecoverTokenStatus = async () => {
    if (rotationPhase !== "unknown") return;
    // Compare against the exact token retained when rotation began, not the
    // current shared authority.apiToken, because HostedAccessForm can update
    // the parent authority while token status remains unknown. If the
    // retained token is unavailable, remain fail-closed unknown.
    const preActionToken = preActionTokenRef.current;
    if (preActionToken === null) return;
    setRotationPhase("recovering");
    setRotationError(null);
    setRotationNote(null);
    const generation = ++rotationGenerationRef.current;
    try {
      const recovered = await retryPackagedDesktopRuntimeConfig();
      if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
      onAuthorityChange(recovered);
      if (recovered.apiToken !== preActionToken) {
        // The token was rotated during the failed restart.
        setRotationPhase("success");
        setRotationNote("recovered");
      } else {
        // Recovery confirmed the previous token is still active — not applied.
        setRotationPhase("error");
        setRotationError(
          "Token rotation did not apply. The previous token is still active and remote clients are unaffected.",
        );
      }
    } catch {
      if (!mountedRef.current || generation !== rotationGenerationRef.current) return;
      setTokenRevealed(false);
      setRotationPhase("unknown");
    }
  };

  const handleRotationDismiss = () => {
    restoreFocusToRotateRef.current = true;
    preActionTokenRef.current = null;
    setRotationPhase("idle");
    setRotationError(null);
    setRotationNote(null);
  };

  const successMessage =
    rotationNote === "recovered"
      ? "Token was rotated during the server restart. The displayed token is now active. Reconnect remote clients with the new token."
      : "Token rotated successfully. Reconnect remote clients with the new token.";

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
      <div className="flex items-center gap-2">
        <KeyRound size={16} className="flex-shrink-0 text-on-surface-muted" aria-hidden="true" />
        <p className="text-sm font-medium text-on-surface">Full-admin access token</p>
      </div>
      <p className="text-xs text-on-surface-muted">
        This token grants full administrator access to the local Junban API. Anyone with it can read
        and modify all data.
      </p>

      <div className="space-y-2">
        <label className="block">
          <span className="block text-sm font-medium text-on-surface-secondary mb-1">
            API token
          </span>
          <div className="flex items-stretch gap-2">
            <input
              type={tokenRevealed ? "text" : "password"}
              value={authority.apiToken}
              readOnly
              aria-label="API token"
              className="min-w-0 flex-1 px-3 py-2 text-sm font-mono border border-border rounded-lg bg-surface text-on-surface"
            />
            <button
              type="button"
              onClick={() => setTokenRevealed(!tokenRevealed)}
              disabled={busy || unknown}
              aria-label={tokenRevealed ? "Hide token" : "Reveal token"}
              aria-pressed={tokenRevealed}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
            >
              {tokenRevealed ? (
                <EyeOff size={14} aria-hidden="true" />
              ) : (
                <Eye size={14} aria-hidden="true" />
              )}
              {tokenRevealed ? "Hide" : "Reveal"}
            </button>
          </div>
        </label>

        <div className="flex items-center gap-2">
          <CopyButton text={authority.apiToken} label="Copy API token" disabled={busy || unknown} />
        </div>
      </div>

      {rotationPhase === "idle" && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs text-on-surface-muted">
            Rotating the token disconnects all remote clients and invalidates the old token.
            Reconnect each client with the new token after rotation.
          </p>
          <button
            ref={rotateButtonRef}
            type="button"
            onClick={handleRotateClick}
            disabled={busy}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCw size={14} aria-hidden="true" />
            Rotate token
          </button>
        </div>
      )}

      {(rotationPhase === "confirming" || rotationPhase === "rotating") && (
        <div
          role="group"
          aria-labelledby="token-rotation-confirm-title"
          aria-describedby="token-rotation-confirm-desc"
          className="space-y-3 border-t border-border pt-3"
        >
          <h4 id="token-rotation-confirm-title" className="text-sm font-medium text-on-surface">
            Confirm token rotation
          </h4>
          <p id="token-rotation-confirm-desc" className="text-xs text-on-surface-secondary">
            This disconnects all remote clients and invalidates the old token. The local server will
            restart with a new token.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              ref={confirmButtonRef}
              type="button"
              onClick={handleRotateConfirm}
              disabled={busy}
              className="min-h-[40px] rounded-lg bg-on-surface px-4 py-2 text-sm text-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Confirm rotation
            </button>
            <button
              type="button"
              onClick={handleRotateCancel}
              disabled={busy}
              className="min-h-[40px] px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-tertiary focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {rotating && (
            <p
              ref={pendingStatusRef}
              role="status"
              aria-live="polite"
              tabIndex={-1}
              className="flex items-center gap-1.5 text-xs text-on-surface-muted"
            >
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              Rotating token. The local server is restarting.
            </p>
          )}
        </div>
      )}

      {rotationPhase === "recovering" && (
        <div className="space-y-2 border-t border-border pt-3">
          <p
            ref={pendingStatusRef}
            role="status"
            aria-live="polite"
            tabIndex={-1}
            className="flex items-center gap-1.5 text-xs text-on-surface-muted"
          >
            <Loader2
              size={14}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            Reconciling token state after a failed restart…
          </p>
        </div>
      )}

      {rotationPhase === "success" && (
        <div role="status" className="space-y-2 border-t border-border pt-3">
          <p className="flex items-center gap-1.5 text-xs text-success">
            <CircleCheck size={14} aria-hidden="true" />
            {successMessage}
          </p>
          <button
            ref={successDismissRef}
            type="button"
            onClick={handleRotationDismiss}
            className="text-xs font-medium text-on-surface-secondary underline hover:text-on-surface"
          >
            Dismiss
          </button>
        </div>
      )}

      {rotationPhase === "error" && (
        <div role="alert" className="space-y-2 border-t border-border pt-3">
          <p className="flex items-start gap-1.5 text-xs text-error">
            <CircleAlert size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
            {rotationError}
          </p>
          <button
            ref={errorRetryRef}
            type="button"
            onClick={handleRotateConfirm}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <RotateCw size={14} aria-hidden="true" />
            Retry rotation
          </button>
        </div>
      )}

      {rotationPhase === "unknown" && (
        <div role="alert" className="space-y-2 border-t border-border pt-3">
          <p
            ref={unknownMessageRef}
            tabIndex={-1}
            className="flex items-start gap-1.5 text-xs text-error"
          >
            <CircleAlert size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
            Could not confirm whether the token was rotated. Use desktop server recovery to
            reconcile. Do not reconnect remote clients until the token is confirmed.
          </p>
          <button
            type="button"
            onClick={handleRecoverTokenStatus}
            disabled={recovering}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LifeBuoy size={14} aria-hidden="true" />
            Recover token status
          </button>
        </div>
      )}
    </div>
  );
}

function AutostartToggle() {
  const [phase, setPhase] = useState<AutostartPhase>("loading");
  const [enabled, setEnabled] = useState(false);
  const [outcome, setOutcome] = useState<AutostartOutcome>("none");
  const mountedRef = useRef(true);
  const toggleGenerationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    const generation = ++toggleGenerationRef.current;
    getPackagedDesktopAutostartEnabled()
      .then((result) => {
        if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
        setEnabled(result);
        setPhase("ready");
      })
      .catch(() => {
        if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
        setPhase("unknown");
      });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const toggling = phase === "toggling";

  const handleToggle = async () => {
    if (toggling) return;
    const targetEnabled = !enabled;
    setPhase("toggling");
    setOutcome("none");
    const generation = ++toggleGenerationRef.current;
    let mutationRejected = false;
    try {
      await mutatePackagedDesktopAutostartEnabled(targetEnabled);
    } catch {
      // Mutation rejected — fall through to status reconciliation below.
      mutationRejected = true;
    }
    if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
    // Reconcile actual OS state after every mutation outcome so a
    // verification failure surfaces as unknown rather than stale.
    try {
      const result = await getPackagedDesktopAutostartEnabled();
      if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
      setEnabled(result);
      setPhase("ready");
      if (result === targetEnabled) {
        // Desired state is live. A clean success is reflected by the toggle
        // itself; if the mutation rejected, truthfully report reconciled.
        setOutcome(mutationRejected ? "reconciled" : "none");
      } else {
        // The OS read returned a state different from the requested change.
        // Keep and display the exact reconciled toggle state, but surface a
        // visible alert that the requested change did not take effect.
        setOutcome("mismatch");
      }
    } catch {
      if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
      setPhase("unknown");
    }
  };

  // Retry only reads status — it never repeats enable/disable.
  const handleRetry = () => {
    const generation = ++toggleGenerationRef.current;
    setPhase("loading");
    setOutcome("none");
    getPackagedDesktopAutostartEnabled()
      .then((result) => {
        if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
        setEnabled(result);
        setPhase("ready");
      })
      .catch(() => {
        if (!mountedRef.current || generation !== toggleGenerationRef.current) return;
        setPhase("unknown");
      });
  };

  return (
    <div className="rounded-lg border border-border bg-surface-secondary p-4">
      {phase === "loading" ? (
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-on-surface">Launch Junban at login</p>
            <p className="text-xs text-on-surface-muted">Checking system setting…</p>
          </div>
          <div
            className="h-5 w-9 animate-pulse motion-reduce:animate-none rounded-full bg-surface-tertiary"
            aria-hidden="true"
          />
        </div>
      ) : phase === "unknown" ? (
        <div>
          <p className="text-sm text-on-surface">Launch Junban at login</p>
          <p className="text-xs text-on-surface-muted">
            Could not confirm the login-start status. Retry to read the current system setting.
          </p>
          <div role="alert" className="mt-2 space-y-1.5">
            <button
              type="button"
              onClick={handleRetry}
              className="text-xs font-medium text-accent-foreground underline hover:opacity-80"
            >
              Retry
            </button>
          </div>
        </div>
      ) : (
        <>
          <SettingRow
            label="Launch Junban at login"
            description="Starts Junban hidden in the tray at OS login. The local server starts normally; an explicit Quit stops everything including hosted access."
          >
            <Toggle
              enabled={enabled}
              onToggle={handleToggle}
              disabled={toggling}
              label="Launch Junban at login"
            />
          </SettingRow>
          {toggling && (
            <p
              role="status"
              aria-live="polite"
              className="mt-2 flex items-center gap-1.5 text-xs text-on-surface-muted"
            >
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              Applying…
            </p>
          )}
          {phase === "ready" && outcome === "mismatch" && (
            <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-error">
              <CircleAlert size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
              The requested change did not take effect. The toggle shows the current system state.
            </p>
          )}
          {phase === "ready" && outcome === "reconciled" && (
            <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-success">
              <CircleCheck size={14} aria-hidden="true" />
              Login start is now {enabled ? "enabled" : "disabled"}. The requested change took
              effect despite the error.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function HostedWebAccessSection({
  authority: initialAuthority,
  initialFocus,
  onInitialFocusApplied,
}: {
  authority: DesktopRuntimeConfig;
  initialFocus?: SettingsInitialFocus;
  onInitialFocusApplied?: () => void;
}) {
  const [authority, setAuthority] = useState(initialAuthority);

  return (
    <section className="mb-8" aria-labelledby="hosted-web-access-heading">
      <div className="mb-3 flex items-center gap-2">
        <Globe size={18} className="text-on-surface-muted" aria-hidden="true" />
        <h2 id="hosted-web-access-heading" className="text-lg font-semibold text-on-surface">
          Hosted web access
        </h2>
      </div>
      <div className="space-y-4 max-w-xl">
        <ServerStatusInfo authority={authority} />
        <HostedAccessForm
          authority={authority}
          onAuthorityChange={setAuthority}
          initialFocus={initialFocus}
          onInitialFocusApplied={onInitialFocusApplied}
        />
        <TailscaleGuidance authority={authority} />
        <TokenControls authority={authority} onAuthorityChange={setAuthority} />
        <AutostartToggle />
      </div>
    </section>
  );
}
