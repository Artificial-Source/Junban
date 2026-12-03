import { authenticatedJson, type MutationResponse } from "./client";
import type { components } from "./generated";

export type SchedulePreview = components["schemas"]["SchedulePreviewResponse"];

export function previewSchedule(date: string, signal: AbortSignal) {
  return authenticatedJson<SchedulePreview>(
    `/api/v1/time-blocks/schedule-preview?date=${encodeURIComponent(date)}`,
    { signal },
  );
}

export function applyScheduledBlock(preview: SchedulePreview, index: number, operationId: string) {
  const { task_id, title, date, start, end, time_zone } = preview.proposed_blocks[index]!;
  return authenticatedJson<MutationResponse>("/api/v1/time-blocks", {
    method: "POST",
    operationId,
    headers: { "X-Junban-Event-Epoch": preview.event_epoch },
    body: {
      task_id,
      title,
      date,
      start,
      end,
      time_zone,
      expected_schedule_revision: preview.revision + index,
    },
  });
}
