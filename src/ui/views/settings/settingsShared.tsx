/**
 * Shared presentation components for Phase 4 Settings surfaces.
 */
import type { ReactNode } from "react";
import type { SettingsSection } from "../../hooks/useRouting";
import { SETTINGS_NAV } from "./settingsHelpers";

export function SettingsShell({
  title,
  description,
  section,
  onNavigateSection,
  children,
  actions,
}: {
  title: string;
  description?: string;
  section: SettingsSection;
  onNavigateSection: (section: SettingsSection) => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col gap-6">
      <header className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-on-surface">{title}</h1>
          {description && <p className="mt-1 text-sm text-on-surface-secondary">{description}</p>}
        </div>
        {actions}
      </header>

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <nav
          aria-label="Settings sections"
          className="flex shrink-0 gap-1 overflow-x-auto lg:w-48 lg:flex-col"
        >
          {SETTINGS_NAV.map((item) => {
            const active = item.section === section;
            return (
              <button
                key={item.section}
                type="button"
                onClick={() => onNavigateSection(item.section)}
                aria-current={active ? "page" : undefined}
                className={`whitespace-nowrap rounded-md px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                  active
                    ? "bg-accent-action/10 font-medium text-accent-foreground"
                    : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

export function SettingsCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-surface p-4 sm:p-5">
      <div className="mb-4">
        <h2 className="text-base font-semibold text-on-surface">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-on-surface-secondary">{description}</p>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-on-surface">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={hintId} className="text-xs text-on-surface-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-xs text-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  disabled,
  error,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  error?: string | null;
  hint?: string;
}) {
  return (
    <Field id={id} label={label} error={error} hint={hint}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        className="w-full max-w-md rounded-lg border border-border bg-surface px-3 py-2 text-sm text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function ToggleField({
  id,
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-sm font-medium text-on-surface">
          {label}
        </label>
        {description && <p className="mt-0.5 text-xs text-on-surface-muted">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 ${
          checked ? "bg-accent-action" : "bg-surface-tertiary"
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-surface shadow transition-transform ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

export function TextInput({
  id,
  value,
  onChange,
  type = "text",
  placeholder,
  disabled,
  min,
  max,
  step,
  inputMode,
  error,
  className = "",
}: {
  id: string;
  value: string | number;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: "text" | "numeric" | "decimal";
  error?: string | null;
  className?: string;
}) {
  return (
    <input
      id={id}
      type={type}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      min={min}
      max={max}
      step={step}
      inputMode={inputMode}
      aria-invalid={error ? true : undefined}
      onChange={(event) => onChange(event.target.value)}
      className={`w-full max-w-md rounded-lg border border-border bg-surface px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 ${className}`}
    />
  );
}

export function StatusBanner({
  kind,
  children,
}: {
  kind: "info" | "success" | "error" | "warning";
  children: ReactNode;
}) {
  const styles =
    kind === "success"
      ? "border-success/30 bg-success/10 text-on-surface"
      : kind === "error"
        ? "border-error/30 bg-error/10 text-on-surface"
        : kind === "warning"
          ? "border-border bg-surface-secondary text-on-surface"
          : "border-border bg-surface-secondary text-on-surface-secondary";
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`rounded-lg border px-3 py-2 text-sm ${styles}`}
    >
      {children}
    </div>
  );
}
