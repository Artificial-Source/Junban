import type { SettingDefinition } from "./types.js";
import { hasSettingsPermission, settingsPermissionError } from "./route-policy.js";
import {
  expectRpcObject,
  expectRpcOptionalString,
  expectRpcString,
  expectRpcStringArray,
  validateTimeblockingRpcPayload,
} from "./timeblocking-rpc-validation.js";

interface TimeblockingStoreRpcTarget {
  listBlocks(date?: string): unknown;
  listBlocksInRange(startDate: string, endDate: string): unknown;
  listSlots(date?: string): unknown;
  listSlotsInRange(startDate: string, endDate: string): unknown;
  createBlock(input: Record<string, unknown>): Promise<unknown>;
  updateBlock(id: string, updates: Record<string, unknown>): Promise<unknown>;
  deleteBlock(id: string): Promise<unknown>;
  createSlot(input: Record<string, unknown>): Promise<unknown>;
  updateSlot(id: string, updates: Record<string, unknown>): Promise<unknown>;
  deleteSlot(id: string): Promise<unknown>;
  addTaskToSlot(slotId: string, taskId: string): Promise<unknown>;
  reorderSlotTasks(slotId: string, taskIds: string[]): Promise<unknown>;
}

interface TimeblockingPluginRecord {
  enabled: boolean;
  manifest: {
    id: string;
    permissions: string[];
    settings?: SettingDefinition[];
  };
  instance?: unknown;
}

interface TimeblockingRpcServices {
  pluginLoader: { getAll(): TimeblockingPluginRecord[] };
  settingsManager: {
    get(pluginId: string, key: string, definitions?: SettingDefinition[]): unknown;
    setSetting(
      pluginId: string,
      key: string,
      value: unknown,
      definitions?: SettingDefinition[],
    ): Promise<void> | void;
  };
  taskService: { list(): Promise<unknown[]> };
}

export type TimeblockingRpcResult =
  | { ok: true; result: unknown }
  | { ok: false; status: number; error: string };

function rpcError(status: number, error: string): TimeblockingRpcResult {
  return { ok: false, status, error };
}

function getTimeblockingStore(instance: unknown): TimeblockingStoreRpcTarget | undefined {
  if (typeof instance !== "object" || instance === null || !("store" in instance)) return undefined;
  return (instance as { store?: TimeblockingStoreRpcTarget }).store;
}

export async function executeTimeblockingRpc(
  services: TimeblockingRpcServices,
  payload: unknown,
): Promise<TimeblockingRpcResult> {
  const payloadValidation = validateTimeblockingRpcPayload(payload);
  if (!payloadValidation.ok) return rpcError(400, payloadValidation.error);

  const { method, args } = payloadValidation.value;
  const plugin = services.pluginLoader.getAll().find((p) => p.manifest.id === "timeblocking");
  if (!plugin || !plugin.enabled) return rpcError(404, "Timeblocking plugin not loaded");

  const store = getTimeblockingStore(plugin.instance);
  if (!store) return rpcError(500, "Timeblocking store not available");

  let result: unknown;
  switch (method) {
    case "listBlocks": {
      const date = expectRpcOptionalString(args, 0, "date");
      if (!date.ok) return rpcError(400, date.error);
      result = store.listBlocks(date.value);
      break;
    }
    case "listBlocksInRange": {
      const start = expectRpcString(args, 0, "startDate");
      if (!start.ok) return rpcError(400, start.error);
      const end = expectRpcString(args, 1, "endDate");
      if (!end.ok) return rpcError(400, end.error);
      result = store.listBlocksInRange(start.value, end.value);
      break;
    }
    case "listSlots": {
      const date = expectRpcOptionalString(args, 0, "date");
      if (!date.ok) return rpcError(400, date.error);
      result = store.listSlots(date.value);
      break;
    }
    case "listSlotsInRange": {
      const start = expectRpcString(args, 0, "startDate");
      if (!start.ok) return rpcError(400, start.error);
      const end = expectRpcString(args, 1, "endDate");
      if (!end.ok) return rpcError(400, end.error);
      result = store.listSlotsInRange(start.value, end.value);
      break;
    }
    case "createBlock": {
      const input = expectRpcObject(args, 0, "block input");
      if (!input.ok) return rpcError(400, input.error);
      result = await store.createBlock(input.value);
      break;
    }
    case "updateBlock": {
      const id = expectRpcString(args, 0, "blockId");
      if (!id.ok) return rpcError(400, id.error);
      const updates = expectRpcObject(args, 1, "block updates");
      if (!updates.ok) return rpcError(400, updates.error);
      result = await store.updateBlock(id.value, updates.value);
      break;
    }
    case "deleteBlock": {
      const id = expectRpcString(args, 0, "blockId");
      if (!id.ok) return rpcError(400, id.error);
      result = await store.deleteBlock(id.value);
      break;
    }
    case "createSlot": {
      const input = expectRpcObject(args, 0, "slot input");
      if (!input.ok) return rpcError(400, input.error);
      result = await store.createSlot(input.value);
      break;
    }
    case "updateSlot": {
      const id = expectRpcString(args, 0, "slotId");
      if (!id.ok) return rpcError(400, id.error);
      const updates = expectRpcObject(args, 1, "slot updates");
      if (!updates.ok) return rpcError(400, updates.error);
      result = await store.updateSlot(id.value, updates.value);
      break;
    }
    case "deleteSlot": {
      const id = expectRpcString(args, 0, "slotId");
      if (!id.ok) return rpcError(400, id.error);
      result = await store.deleteSlot(id.value);
      break;
    }
    case "addTaskToSlot": {
      const slotId = expectRpcString(args, 0, "slotId");
      if (!slotId.ok) return rpcError(400, slotId.error);
      const taskId = expectRpcString(args, 1, "taskId");
      if (!taskId.ok) return rpcError(400, taskId.error);
      result = await store.addTaskToSlot(slotId.value, taskId.value);
      break;
    }
    case "reorderSlotTasks": {
      const slotId = expectRpcString(args, 0, "slotId");
      if (!slotId.ok) return rpcError(400, slotId.error);
      const taskIds = expectRpcStringArray(args, 1, "taskIds");
      if (!taskIds.ok) return rpcError(400, taskIds.error);
      result = await store.reorderSlotTasks(slotId.value, taskIds.value);
      break;
    }
    case "getSettings": {
      if (!hasSettingsPermission(plugin.manifest.permissions)) {
        return rpcError(403, settingsPermissionError(plugin.manifest.id));
      }
      const key = expectRpcString(args, 0, "settingKey");
      if (!key.ok) return rpcError(400, key.error);
      result = services.settingsManager.get(
        plugin.manifest.id,
        key.value,
        plugin.manifest.settings ?? [],
      );
      break;
    }
    case "setSettings": {
      if (!hasSettingsPermission(plugin.manifest.permissions)) {
        return rpcError(403, settingsPermissionError(plugin.manifest.id));
      }
      const key = expectRpcString(args, 0, "settingKey");
      if (!key.ok) return rpcError(400, key.error);
      if (args[1] === undefined) return rpcError(400, "settingValue (args[1]) is required");
      await services.settingsManager.setSetting(
        plugin.manifest.id,
        key.value,
        args[1],
        plugin.manifest.settings ?? [],
      );
      result = { ok: true };
      break;
    }
    case "listTasks": {
      result = await services.taskService.list();
      break;
    }
    default:
      return rpcError(400, `Unknown method: ${method}`);
  }

  return { ok: true, result: result ?? null };
}
