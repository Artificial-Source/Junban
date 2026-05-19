import type { AppServices } from "../../bootstrap.js";
import { ValidationError } from "../../core/errors.js";
import type { DailyStat } from "../../core/types.js";
import { parseDateKeyOption } from "../options.js";

interface JsonOptions {
  json?: boolean;
}

interface StatsRangeOptions extends JsonOptions {
  from: string;
  to: string;
}

export async function showTodayStats(
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const today = await services.statsService.getToday();
  const currentStreak = await services.statsService.getCurrentStreak();
  const output = { ...today, currentStreak };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(
    `Today (${today.date}): completed ${today.tasksCompleted}, created ${today.tasksCreated}, tracked ${formatMinutes(today.minutesTracked)}, current streak ${currentStreak}`,
  );
}

export async function showRangeStats(
  services: AppServices,
  options: StatsRangeOptions,
): Promise<void> {
  const from = parseDateKeyOption(options.from, "From date");
  const to = parseDateKeyOption(options.to, "To date");
  if (from > to) throw new ValidationError("--from must be on or before --to.");

  const stats = await services.statsService.getStats(from, to);
  const bestStreak = await services.statsService.getBestStreak(from, to);
  const output = { from, to, bestStreak, stats };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`Stats ${from} to ${to}: best streak ${bestStreak}`);
  if (stats.length === 0) {
    console.log("No stats found for range.");
    return;
  }

  for (const stat of stats) {
    console.log(formatDailyStatRow(stat));
  }
}

function formatDailyStatRow(stat: DailyStat): string {
  return [
    stat.date,
    `completed:${stat.tasksCompleted}`,
    `created:${stat.tasksCreated}`,
    `tracked:${formatMinutes(stat.minutesTracked)}`,
    `streak:${stat.streak}`,
  ].join("  ");
}

function formatMinutes(minutes: number): string {
  if (minutes === 0) return "0m";
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return `${hours}h${remainder}m`;
  }
  return `${minutes}m`;
}
