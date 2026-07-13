import type { DailyStat } from "../../core/types.js";
import { useDirectServices, BASE, buildApiUrl, handleResponse, apiFetch } from "./helpers.js";
import { getOperations } from "./direct-services.js";

export async function getDailyStats(startDate: string, endDate: string): Promise<DailyStat[]> {
  if (useDirectServices()) {
    return (await getOperations()).stats.daily({ startDate, endDate });
  }
  const res = await apiFetch(
    buildApiUrl("/stats/daily", {
      startDate,
      endDate,
    }),
  );
  return handleResponse<DailyStat[]>(res);
}

export async function getTodayStats(): Promise<DailyStat> {
  if (useDirectServices()) return (await getOperations()).stats.today();
  const res = await apiFetch(`${BASE}/stats/today`);
  return handleResponse<DailyStat>(res);
}
