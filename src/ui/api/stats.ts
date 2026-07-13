import type { DailyStat } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import { useDirectServices, BASE, buildApiUrl, handleResponse, apiFetch } from "./helpers.js";
import { executeDirectOperationMutation, getOperations } from "./direct-services.js";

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

export async function getTodayStats(mutation?: ApplicationMutationOptions): Promise<DailyStat> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.stats.today(retained),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/stats/today`);
  return handleResponse<DailyStat>(res);
}
