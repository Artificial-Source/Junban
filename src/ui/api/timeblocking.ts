import { authenticatedJson, createTimeBlock } from "./client";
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
  return createTimeBlock(
    {
      task_id,
      title,
      date,
      start,
      end,
      time_zone,
      expected_schedule_revision: preview.revision + index,
    },
    operationId,
    preview.event_epoch,
  );
}
