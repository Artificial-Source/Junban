//! First available civil-time intervals for a reviewed day, without any provider.
use std::collections::BTreeSet;

use jiff::civil::{Date, Time};
use junban_app::TimeblockingRangePage;
use junban_domain::{MAX_ENTITY_NAME_CHARS, Task, WorkHours};
use serde::Serialize;
use utoipa::ToSchema;

#[derive(Serialize, ToSchema)]
pub struct ProposedScheduleBlock {
    pub task_id: String,
    pub title: String,
    pub date: String,
    pub start: String,
    pub end: String,
    pub time_zone: String,
    pub estimated_minutes: u32,
}

#[derive(Serialize, ToSchema)]
pub struct SchedulePreviewResponse {
    pub proposed_blocks: Vec<ProposedScheduleBlock>,
    pub revision: u64,
    pub event_epoch: String,
}

/// Ephemeral first-fit calculation; only the ordinary block create commits a result.
pub(crate) struct DaySchedule {
    date: Date,
    cursor: Time,
    end: Time,
    occupied: Vec<(Time, Time)>,
    scheduled: BTreeSet<junban_domain::TaskId>,
    pub blocks: Vec<ProposedScheduleBlock>,
}

impl DaySchedule {
    pub fn new(date: Date, hours: WorkHours, schedule: &TimeblockingRangePage) -> Self {
        let mut scheduled: BTreeSet<_> = schedule
            .blocks
            .iter()
            .filter_map(|block| block.task_id)
            .collect();
        for slot in &schedule.slots {
            scheduled.extend(slot.task_ids.as_slice().iter().copied());
        }
        Self {
            date,
            scheduled,
            blocks: Vec::new(),
            cursor: minutes_to_time(hours.start_minute),
            end: minutes_to_time(hours.end_minute),
            occupied: occupied_intervals_for_day(date, &schedule.blocks, &schedule.slots, hours),
        }
    }

    /// Returns false when no further page can add a proposal.
    pub fn fill<'a>(
        &mut self,
        tasks: impl Iterator<Item = &'a Task>,
        zone: &str,
        default_minutes: u32,
        limit: usize,
    ) -> bool {
        for task in tasks {
            if self.scheduled.contains(&task.id) {
                continue;
            }
            let minutes = task
                .estimated_minutes
                .map(|value| value.get())
                .unwrap_or(default_minutes)
                .clamp(15, 240);
            let Some((start, end)) =
                find_gap_for_duration(self.cursor, self.end, minutes, &self.occupied)
            else {
                continue;
            };
            self.scheduled.insert(task.id);
            self.blocks.push(ProposedScheduleBlock {
                task_id: task.id.to_string(),
                title: task
                    .title
                    .as_str()
                    .chars()
                    .take(MAX_ENTITY_NAME_CHARS)
                    .collect(),
                date: self.date.to_string(),
                start: start.to_string(),
                end: end.to_string(),
                time_zone: zone.to_owned(),
                estimated_minutes: minutes,
            });
            self.cursor = end;
            if self.cursor == self.end || self.blocks.len() == limit {
                return false;
            }
        }
        find_gap_for_duration(self.cursor, self.end, 15, &self.occupied).is_some()
    }
}

pub(crate) fn minutes_to_time(minute: u16) -> Time {
    // A same-date block cannot end at 24:00.
    let minute = minute.min(1439);
    Time::constant((minute / 60) as i8, (minute % 60) as i8, 0, 0)
}

fn time_to_minutes(time: Time) -> u32 {
    time.hour() as u32 * 60 + time.minute() as u32
}

/// Combine authoritative blocks and slots into clamped, merged occupied intervals.
pub(crate) fn occupied_intervals_for_day(
    date: Date,
    blocks: &[junban_domain::TimeBlock],
    slots: &[junban_domain::TimeSlot],
    work_hours: WorkHours,
) -> Vec<(Time, Time)> {
    let window_start = minutes_to_time(work_hours.start_minute);
    let window_end = minutes_to_time(work_hours.end_minute);
    let mut raw = Vec::new();
    for block in blocks {
        if block.range.date == date {
            raw.push((block.range.start, block.range.end));
        }
    }
    for slot in slots {
        if slot.range.date == date {
            raw.push((slot.range.start, slot.range.end));
        }
    }
    clamp_and_merge_intervals(raw, window_start, window_end)
}

pub(crate) fn clamp_and_merge_intervals(
    mut intervals: Vec<(Time, Time)>,
    window_start: Time,
    window_end: Time,
) -> Vec<(Time, Time)> {
    let mut clamped = Vec::new();
    for (start, end) in intervals.drain(..) {
        let start = if start < window_start {
            window_start
        } else {
            start
        };
        let end = if end > window_end { window_end } else { end };
        if start < end {
            clamped.push((start, end));
        }
    }
    clamped.sort_by_key(|(start, end)| (time_to_minutes(*start), time_to_minutes(*end)));
    let mut merged = Vec::new();
    for (start, end) in clamped {
        if let Some((_, last_end)) = merged.last_mut() {
            // Adjacent or overlapping intervals merge so availability is continuous.
            if start <= *last_end {
                if end > *last_end {
                    *last_end = end;
                }
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

/// Choose the first gap at/after `cursor` large enough for the whole duration.
pub(crate) fn find_gap_for_duration(
    cursor: Time,
    day_end: Time,
    duration_minutes: u32,
    occupied: &[(Time, Time)],
) -> Option<(Time, Time)> {
    let mut start = cursor;
    loop {
        if start >= day_end {
            return None;
        }
        let start_m = time_to_minutes(start);
        let end_m = start_m + duration_minutes;
        let day_end_m = time_to_minutes(day_end);
        if end_m > day_end_m {
            return None;
        }
        let end = minutes_to_time(end_m as u16);
        // Overlap if any occupied interval intersects [start, end).
        if let Some((_, occ_end)) = occupied
            .iter()
            .copied()
            .find(|(occ_start, occ_end)| *occ_start < end && *occ_end > start)
        {
            start = if occ_end > start { occ_end } else { start };
            // Guard against zero-progress loops on degenerate data.
            if time_to_minutes(start) <= start_m {
                start = minutes_to_time((start_m + 1) as u16);
            }
            continue;
        }
        return Some((start, end));
    }
}
