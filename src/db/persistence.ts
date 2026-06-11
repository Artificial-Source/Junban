import {
  readFile,
  writeFile,
  exists,
  mkdir,
  remove,
  rename,
  BaseDirectory,
} from "@tauri-apps/plugin-fs";
import { isTauri } from "../utils/tauri.js";

const DB_DIR = "ASF Junban";
const DB_FILE = "junban.db";
const DB_TEMP_FILE = `${DB_FILE}.tmp`;
const DB_BACKUP_FILE = `${DB_FILE}.bak`;
const DB_PATH = `${DB_DIR}/${DB_FILE}`;
const DB_TEMP_PATH = `${DB_DIR}/${DB_TEMP_FILE}`;
const DB_BACKUP_PATH = `${DB_DIR}/${DB_BACKUP_FILE}`;

export async function loadDbFile(): Promise<Uint8Array | null> {
  try {
    const dirExists = await exists(DB_DIR, { baseDir: BaseDirectory.AppData });
    if (!dirExists) return null;

    const fileExists = await exists(DB_PATH, { baseDir: BaseDirectory.AppData });
    if (!fileExists) return null;

    return await readFile(DB_PATH, {
      baseDir: BaseDirectory.AppData,
    });
  } catch (err) {
    if (isTauri()) {
      throw new Error(
        `Failed to load persisted database; refusing to start with an empty replacement: ${String(err)}`,
      );
    }
    return null;
  }
}

export async function saveDbFile(data: Uint8Array): Promise<void> {
  await mkdir(DB_DIR, { baseDir: BaseDirectory.AppData, recursive: true });

  await remove(DB_TEMP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  await writeFile(DB_TEMP_PATH, data, {
    baseDir: BaseDirectory.AppData,
  });

  const finalExists = await exists(DB_PATH, { baseDir: BaseDirectory.AppData });
  if (finalExists) {
    await remove(DB_BACKUP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
    await rename(DB_PATH, DB_BACKUP_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  }

  try {
    await rename(DB_TEMP_PATH, DB_PATH, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData,
    });
  } catch (err) {
    if (finalExists) {
      await rename(DB_BACKUP_PATH, DB_PATH, {
        oldPathBaseDir: BaseDirectory.AppData,
        newPathBaseDir: BaseDirectory.AppData,
      }).catch(() => undefined);
    }
    throw err;
  }

  if (finalExists) {
    await remove(DB_BACKUP_PATH, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
  }
}
