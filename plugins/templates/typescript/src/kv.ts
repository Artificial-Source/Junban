import { getKv } from "junban:plugin/host-storage@0.1.0";
import type { PluginOutcome } from "junban:plugin/types@0.1.0";

/** Read one key; a denied or unavailable host call throws instead of appearing missing. */
export function readKv(key: string): Uint8Array | undefined {
  return getKv([key]).find((entry) => entry.key === key)?.value;
}

/** Return one KV effect from a command, event, or action; this does not write immediately. */
export function setKv(key: string, value: Uint8Array): PluginOutcome {
  return {
    effect: { tag: "kv-patch", val: { operations: [{ tag: "set", val: { key, value } }] } },
  };
}
