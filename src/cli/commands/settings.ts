import type { AppServices } from "../../bootstrap.js";
import { loadEnv } from "../../config/env.js";
import { ValidationError } from "../../core/errors.js";
import {
  isWritableSettingKey,
  listSettingsForClient,
  readSettingForClient,
} from "../../core/settings-policy.js";

interface JsonOptions {
  json?: boolean;
}

export async function listSettings(
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const settings = listSettingsForClient(services.storage.listAllAppSettings());

  if (options.json) {
    console.log(JSON.stringify(settings, null, 2));
    return;
  }

  const entries = Object.entries(settings).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    console.log("No settings found.");
    return;
  }

  for (const [key, value] of entries) {
    console.log(`${key}=${value}`);
  }
}

export async function getSetting(
  key: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  const row = services.storage.getAppSetting(key);
  const value = readSettingForClient(key, row?.value);

  if (options.json) {
    console.log(JSON.stringify({ key, value }, null, 2));
    return;
  }

  console.log(`${key}: ${value ?? "<unset>"}`);
}

export async function setSetting(
  key: string,
  value: string,
  services: AppServices,
  options: JsonOptions = {},
): Promise<void> {
  if (!isWritableSettingKey(key)) {
    throw new ValidationError(`Setting key "${key}" is not allowed.`);
  }

  services.storage.setAppSetting(key, value);

  if (options.json) {
    console.log(JSON.stringify({ success: true, key }, null, 2));
    return;
  }

  console.log(`Set ${key}.`);
}

export async function showStorageSettings(options: JsonOptions = {}): Promise<void> {
  const env = loadEnv();
  const info = {
    mode: env.STORAGE_MODE,
    path: env.STORAGE_MODE === "markdown" ? env.MARKDOWN_PATH : env.DB_PATH,
  };

  if (options.json) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  console.log(`mode: ${info.mode}`);
  console.log(`path: ${info.path}`);
}
