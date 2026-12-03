import type { ReactNode } from "react";
import { Calendar, X } from "lucide-react";
import type { ProjectDto, QuickEntryDto, QuickEntryTokenDto, TagDto } from "../api/types";
import { catalogNameKey, resolveCatalogEntity } from "../lib/catalogResolve";
import { formatCivilTime, formatDate, formatTimestampTime } from "../lib/dates";
import { formatRecurrenceLabel } from "../lib/recurrence";

type Field = QuickEntryTokenDto["field"];
type Chip = {
  field: Field;
  value: ReactNode;
  tag?: string;
  inherited?: boolean;
  className?: string;
};

const priorityClasses = [
  "",
  "text-priority-1",
  "text-priority-2",
  "text-priority-3",
  "text-priority-4",
];

function colorDot(color?: string) {
  return color ? (
    <span
      aria-hidden="true"
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  ) : null;
}

export function quickEntryCatalogError(
  parsed: QuickEntryDto,
  projects: readonly ProjectDto[],
  tags: readonly TagDto[],
  catalogReady: boolean,
) {
  if (!catalogReady && (parsed.project_name || parsed.tag_names.length)) {
    return "Can’t check project and tag names yet. Try again when your lists load.";
  }
  if (parsed.project_name) {
    const project = resolveCatalogEntity(projects, parsed.project_name);
    if (project.kind === "ambiguous")
      return "More than one project has that name. Change the name or keep it as text.";
    if (project.kind === "not_found")
      return "Couldn’t find that project. Change the name or keep it as text.";
  }
  if (parsed.tag_names.some((tag) => resolveCatalogEntity(tags, tag).kind === "ambiguous")) {
    return "More than one tag has that name. Change the name or keep it as text.";
  }
  return null;
}

export function keepQuickEntryWords(text: string, tokens: readonly QuickEntryTokenDto[]) {
  let result = text;
  for (const { start, end } of [...tokens].sort((a, b) => b.start - a.start)) {
    const literal = result.slice(start, end).replace(/[^\p{White_Space}]+/gu, "\\$&");
    result = result.slice(0, start) + literal + result.slice(end);
  }
  return result;
}

export function QuickEntryPreview({
  input,
  parsed,
  dueDefault,
  projectDefault,
  projects,
  tags,
  catalogReady,
  disabled,
  stale,
  onSelect,
  onKeep,
}: {
  input: string;
  parsed: QuickEntryDto;
  dueDefault: string | null;
  projectDefault: ProjectDto | null;
  projects: readonly ProjectDto[];
  tags: readonly TagDto[];
  catalogReady: boolean;
  disabled: boolean;
  stale: boolean;
  onSelect: (token: QuickEntryTokenDto) => void;
  onKeep: (tokens: readonly QuickEntryTokenDto[]) => void;
}) {
  const chips: Chip[] = [];
  const due = parsed.due_date ?? dueDefault;
  if (due)
    chips.push({
      field: "due_date",
      inherited: !parsed.due_date,
      value: (
        <>
          <Calendar size={11} aria-hidden="true" /> Due {formatDate(due, undefined, "short")}
          {parsed.due_time &&
            ` · ${formatCivilTime(parsed.due_time.time)} ${parsed.due_time.time_zone}`}
        </>
      ),
    });
  if (parsed.priority)
    chips.push({
      field: "priority",
      className: priorityClasses[parsed.priority],
      value: `P${parsed.priority}`,
    });
  if (parsed.project_name || projectDefault) {
    const resolved = parsed.project_name
      ? resolveCatalogEntity(projects, parsed.project_name)
      : null;
    const project = resolved
      ? projects.find(({ id }) => resolved.kind === "found" && resolved.id === id)
      : projectDefault;
    chips.push({
      field: "project_name",
      inherited: !parsed.project_name,
      value: (
        <>
          {colorDot(project?.color)}
          {project?.name ?? parsed.project_name}
        </>
      ),
    });
  }
  for (const name of parsed.tag_names) {
    const resolved = resolveCatalogEntity(tags, name);
    const tag = tags.find(({ id }) => resolved.kind === "found" && resolved.id === id);
    chips.push({
      field: "tag_names",
      tag: name,
      className: "font-mono",
      value: (
        <>
          {colorDot(tag?.color)}
          {tag?.name ?? `#${name}`}
          {catalogReady && resolved.kind === "not_found" && (
            <span className="font-sans text-on-surface-muted">new</span>
          )}
        </>
      ),
    });
  }
  if (parsed.recurrence_rule)
    chips.push({
      field: "recurrence_rule",
      value: `Repeat: ${formatRecurrenceLabel(parsed.recurrence_rule)}`,
    });
  if (parsed.estimated_minutes)
    chips.push({ field: "estimated_minutes", value: `Estimate: ${parsed.estimated_minutes} min` });
  if (parsed.deadline)
    chips.push({
      field: "deadline",
      value: `Deadline: ${formatDate(parsed.deadline, undefined, "short")} ${formatTimestampTime(parsed.deadline)}`,
    });
  if (parsed.dread) chips.push({ field: "dread", value: `Dread ${parsed.dread}/5` });
  if (parsed.someday) chips.push({ field: "someday", value: "Someday / Maybe" });
  if (!chips.length) return null;

  const tokensByField = new Map<Field, QuickEntryTokenDto[]>();
  for (const token of parsed.tokens ?? []) {
    const tokens = tokensByField.get(token.field);
    if (tokens) tokens.push(token);
    else tokensByField.set(token.field, [token]);
  }
  const actionClass =
    "flex min-h-[44px] items-center gap-1 px-2 text-start hover:bg-surface-secondary focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus disabled:hover:bg-transparent md:min-h-6";
  return (
    <div className={`mt-2 space-y-1 ${stale ? "opacity-60" : ""}`} aria-busy={stale || undefined}>
      <p className="text-xs text-on-surface-secondary wrap-anywhere">
        <span className="font-medium">Title:</span> {parsed.title}
      </p>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-on-surface-secondary">
        {chips.map(({ field, value, inherited, className, tag }) => {
          const tokens = (tokensByField.get(field) ?? []).filter(
            ({ start, end }) =>
              tag === undefined ||
              catalogNameKey(input.slice(start + 1, end)) === catalogNameKey(tag),
          );
          const winner = tag === undefined ? tokens.at(-1) : tokens[0];
          const words = tokens.map(({ start, end }) => input.slice(start, end));
          const source = winner ? input.slice(winner.start, winner.end) : "";
          const key = tag === undefined ? field : `tag:${tag}`;
          if (inherited || !winner)
            return (
              <span
                key={key}
                className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border px-2 py-1"
              >
                {value}
              </span>
            );
          return (
            <span
              key={key}
              className={`inline-flex min-w-0 max-w-full rounded-md border border-border bg-surface-tertiary ${className ?? ""}`}
            >
              <button
                type="button"
                disabled={disabled || stale}
                className={`${actionClass} min-w-0 rounded-s-md wrap-anywhere`}
                title={`Select “${source}”`}
                onClick={() => onSelect(winner)}
              >
                {value}
                <span className="sr-only"> (select {source})</span>
              </button>
              <button
                type="button"
                disabled={disabled || stale}
                className={`${actionClass} min-w-[44px] shrink-0 justify-center rounded-e-md border-s border-border md:min-w-6`}
                aria-label={`Keep ${words.map((word) => `"${word}"`).join(", ")} as text`}
                onClick={() => onKeep(tokens)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}
