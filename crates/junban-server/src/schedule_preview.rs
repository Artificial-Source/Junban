//! First available civil-time intervals for a reviewed day, without any provider.
use std::{
    collections::{BTreeSet, VecDeque},
    ops::Range,
};

use jiff::civil::{Date, Time};
use junban_app::{SyncState, TimeblockingRangePage};
use junban_domain::{MAX_ENTITY_NAME_CHARS, Task, TaskId, TaskTitle, WorkHours};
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

impl ProposedScheduleBlock {
    fn new(
        id: TaskId,
        title: &TaskTitle,
        date: Date,
        start: Time,
        end: Time,
        zone: &str,
        minutes: u32,
    ) -> Self {
        Self {
            task_id: id.to_string(),
            title: title.as_str().chars().take(MAX_ENTITY_NAME_CHARS).collect(),
            date: date.to_string(),
            start: start.to_string(),
            end: end.to_string(),
            time_zone: zone.to_owned(),
            estimated_minutes: minutes,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct SchedulePreviewResponse {
    pub proposed_blocks: Vec<ProposedScheduleBlock>,
    /// Eligible tasks with no proposed block, excluding partial placements.
    pub unplaced_tasks: u64,
    pub unplaced_minutes: u64,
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

    pub fn fill<'a>(
        &mut self,
        tasks: impl Iterator<Item = &'a Task>,
        zone: &str,
        default_minutes: u32,
        limit: usize,
    ) {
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
            self.blocks.push(ProposedScheduleBlock::new(
                task.id,
                &task.title,
                self.date,
                start,
                end,
                zone,
                minutes,
            ));
            self.cursor = end;
            if self.cursor == self.end || self.blocks.len() == limit {
                break;
            }
        }
    }

    /// The timeline can propose a partial estimate; chat tools retain their
    /// exact-duration first-fit policy. Both use the same occupied intervals.
    pub fn review(self, grid: u32) -> ScheduleReview {
        let mut gaps = VecDeque::new();
        let mut start = self.cursor;
        let mut capacity = 0;
        for (occupied_start, occupied_end) in
            self.occupied.into_iter().chain([(self.end, self.end)])
        {
            let whole_minute = time_to_minutes(start);
            let first = whole_minute + u32::from(start > minutes_to_time(whole_minute as u16));
            let from = first.div_ceil(grid) * grid;
            let to = time_to_minutes(occupied_start) / grid * grid;
            if from < to {
                capacity += ((to - from) / grid) as usize;
                gaps.push_back(from..to);
            }
            start = occupied_end;
        }
        ScheduleReview {
            date: self.date,
            grid,
            gaps,
            capacity,
            scheduled: self.scheduled,
            ranked: Vec::new(),
            unplaced_tasks: 0,
            unplaced_minutes: 0,
        }
    }
}

struct RankedTask {
    id: TaskId,
    title: TaskTitle,
    minutes: u32,
    early: bool,
    score: f64,
}

pub(crate) struct ScheduleReview {
    date: Date,
    grid: u32,
    gaps: VecDeque<Range<u32>>,
    capacity: usize,
    scheduled: BTreeSet<TaskId>,
    ranked: Vec<RankedTask>,
    unplaced_tasks: u64,
    unplaced_minutes: u64,
}

impl ScheduleReview {
    pub fn consider(&mut self, tasks: Vec<Task>, today: Date, default_minutes: u32) {
        for task in tasks {
            if self.scheduled.contains(&task.id) {
                continue;
            }
            let minutes = task.estimated_minutes.map_or(default_minutes, |m| m.get());
            self.unplaced_tasks += 1;
            self.unplaced_minutes += u64::from(minutes);
            if self.capacity == 0 {
                continue;
            }
            let priority = task.priority.map_or(4, |p| p.get());
            let early = priority <= 2;
            let days = task
                .due_date
                .and_then(|due| today.until(due).ok())
                .map(|span| span.get_days());
            let urgency = match days {
                None => 0.2,
                Some(..=0) => 1.0,
                Some(1) => 0.9,
                Some(2..=3) => 0.7,
                Some(4..=7) => 0.4,
                Some(n) => (0.4 * (-0.1 * f64::from(n - 7)).exp()).max(0.1),
            };
            let energy = if early { 0.9 } else { 0.3 };
            let score = 0.4 * f64::from(5 - priority) / 4.0 + 0.35 * urgency + 0.25 * energy;
            // Only as many titles as could fit on this day are retained, even
            // when a later page contains the most urgent task in the profile.
            let index = self.ranked.partition_point(|other| {
                other.score > score || (other.score == score && other.id < task.id)
            });
            if index >= self.capacity {
                continue;
            }
            if self.ranked.len() == self.capacity {
                self.ranked.pop();
            }
            self.ranked.insert(
                index,
                RankedTask {
                    id: task.id,
                    title: task.title,
                    minutes,
                    early,
                    score,
                },
            );
        }
    }

    pub fn finish(mut self, zone: &str, snapshot: SyncState) -> SchedulePreviewResponse {
        let mut blocks = Vec::new();
        for task in self.ranked {
            let gap = if task.early {
                self.gaps.front_mut()
            } else {
                self.gaps.back_mut()
            };
            let Some(gap) = gap else {
                break;
            };
            let start = gap.start;
            let duration = task.minutes.max(self.grid).min(gap.end - start);
            let end = start + duration / self.grid * self.grid;
            blocks.push(ProposedScheduleBlock::new(
                task.id,
                &task.title,
                self.date,
                minutes_to_time(start as u16),
                minutes_to_time(end as u16),
                zone,
                task.minutes,
            ));
            self.unplaced_tasks -= 1;
            self.unplaced_minutes -= u64::from(task.minutes);
            // Leave five minutes between proposed blocks, then advance to the next grid mark.
            gap.start = (end + 5).div_ceil(self.grid) * self.grid;
            if gap.start >= gap.end {
                if task.early {
                    self.gaps.pop_front();
                } else {
                    self.gaps.pop_back();
                }
            }
        }
        blocks.sort_unstable_by(|a, b| a.start.cmp(&b.start));
        SchedulePreviewResponse {
            proposed_blocks: blocks,
            unplaced_tasks: self.unplaced_tasks,
            unplaced_minutes: self.unplaced_minutes,
            revision: snapshot.revision,
            event_epoch: snapshot.event_epoch,
        }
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
    clamped.sort_unstable();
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

#[cfg(test)]
mod tests {
    use super::*;
    use junban_domain::{
        CivilTimeRange, EntityName, EstimatedMinutes, Priority, TimeBlock, TimeBlockDraft,
        TimeBlockId, TimeZoneName,
    };

    #[test]
    fn review_ranks_across_pages_and_reports_grid_aligned_partials_and_omissions() {
        let date = Date::constant(2027, 7, 23);
        let now = "2027-07-23T00:00Z".parse().unwrap();
        let booked = |start: &str, end: &str| {
            let range = CivilTimeRange::new(
                date,
                start.parse().unwrap(),
                end.parse().unwrap(),
                TimeZoneName::new("UTC").unwrap(),
            )
            .unwrap();
            TimeBlock::from_draft(
                TimeBlockId::new(),
                TimeBlockDraft::new(EntityName::new("Booked").unwrap(), range),
                now,
                1,
            )
        };
        let day = DaySchedule::new(
            date,
            WorkHours::new(550, 1270).unwrap(),
            &TimeblockingRangePage {
                blocks: vec![booked("11:05", "11:11"), booked("12:09", "14:06")],
                slots: vec![],
                revision: 1,
            },
        );
        let task = |title: &str, priority, due, minutes: Option<u32>| {
            let mut task = Task::new(TaskId::new(), TaskTitle::new(title).unwrap(), due, now, 1);
            task.priority = Some(Priority::new(priority).unwrap());
            task.estimated_minutes = minutes.map(|m| EstimatedMinutes::new(m).unwrap());
            task
        };
        let mut review = day.review(30);
        review.consider(
            vec![
                task("Important", 1, None, Some(75)),
                task("Long reading", 3, None, Some(400)),
                task("No room", 4, Some(Date::constant(2027, 9, 30)), Some(75)),
            ],
            date,
            30,
        );
        review.consider(
            vec![
                task("Due today", 2, Some(date), Some(30)),
                task("Short reading", 4, None, None),
            ],
            date,
            30,
        );
        let result = review.finish(
            "UTC",
            SyncState {
                revision: 1,
                event_epoch: "test".into(),
            },
        );
        let blocks: Vec<_> = result
            .proposed_blocks
            .iter()
            .map(|b| {
                (
                    b.title.as_str(),
                    b.start.as_str(),
                    b.end.as_str(),
                    b.estimated_minutes,
                )
            })
            .collect();
        assert_eq!(
            blocks,
            [
                ("Due today", "09:30:00", "10:00:00", 30),
                ("Important", "10:30:00", "11:00:00", 75),
                ("Short reading", "11:30:00", "12:00:00", 30),
                ("Long reading", "14:30:00", "21:00:00", 400),
            ]
        );
        assert_eq!((result.unplaced_tasks, result.unplaced_minutes), (1, 75));
    }
}
