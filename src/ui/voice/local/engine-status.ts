/**
 * Host-side local engine status, consent download, and selective remove.
 *
 * Does not create workers, import engine packages, open AudioContext, or run
 * inference. Cache admission still goes through exact size+SHA verification.
 */

import { listLocalVoicePackages } from "./manifest.ts";
import { OPFS_ROOT_DIR, readVerifiedMarker } from "./opfs-store.ts";
import type { LocalVoiceEngine, LocalVoiceLicense, LocalVoicePackage } from "./types.ts";
import {
  clearVerifiedPackageCache,
  ensureVerifiedPackage,
  reverifyCachedPackage,
  type FetchVerifiedOptions,
} from "./verify-fetch.ts";

export type LocalEngineFileStatus = {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly license: LocalVoiceLicense;
  readonly present: boolean;
};

export type LocalEngineStatus = {
  readonly engine: LocalVoiceEngine;
  readonly packageId: string;
  readonly displayName: string;
  readonly repo: string;
  readonly revision: string;
  readonly engineVersion: string;
  readonly license: LocalVoiceLicense;
  readonly cacheKey: string;
  readonly totalBytes: number;
  readonly files: readonly LocalEngineFileStatus[];
  /** True when every manifest file has a matching verified marker. */
  readonly installed: boolean;
  /** True when installed files re-verify (size+SHA) successfully. */
  readonly verified: boolean;
};

export function packageForEngine(engine: LocalVoiceEngine): LocalVoicePackage {
  const pkg = listLocalVoicePackages().find((entry) => entry.engine === engine);
  if (!pkg) {
    throw new Error(`No local voice package for engine ${engine}`);
  }
  return pkg;
}

export function packageIdForEngine(engine: LocalVoiceEngine): string {
  return packageForEngine(engine).id;
}

export function engineForPackageId(packageId: string): LocalVoiceEngine | null {
  const pkg = listLocalVoicePackages().find((entry) => entry.id === packageId);
  return pkg?.engine ?? null;
}

function statusFromPackage(
  pkg: LocalVoicePackage,
  files: LocalEngineFileStatus[],
  verified: boolean,
): LocalEngineStatus {
  const installed = files.every((file) => file.present);
  return {
    engine: pkg.engine,
    packageId: pkg.id,
    displayName: pkg.displayName,
    repo: pkg.repo,
    revision: pkg.revision,
    engineVersion: pkg.engineVersion,
    license: pkg.license,
    cacheKey: pkg.cacheKey,
    totalBytes: pkg.files.reduce((sum, file) => sum + file.bytes, 0),
    files,
    installed,
    verified: installed && verified,
  };
}

async function fileStatuses(pkg: LocalVoicePackage): Promise<LocalEngineFileStatus[]> {
  const out: LocalEngineFileStatus[] = [];
  for (const file of pkg.files) {
    const marker = await readVerifiedMarker(pkg.id, file.path);
    const present = marker !== null && marker.bytes === file.bytes && marker.sha256 === file.sha256;
    out.push({
      path: file.path,
      bytes: file.bytes,
      sha256: file.sha256,
      license: file.license,
      present,
    });
  }
  return out;
}

/** Inspect verified-store presence for one engine without network or workers. */
export async function getLocalEngineStatus(engine: LocalVoiceEngine): Promise<LocalEngineStatus> {
  const pkg = packageForEngine(engine);
  const files = await fileStatuses(pkg);
  let verified = false;
  if (files.every((file) => file.present)) {
    try {
      verified = await reverifyCachedPackage(pkg.id);
    } catch {
      verified = false;
    }
  }
  return statusFromPackage(pkg, files, verified);
}

let retiredDataCleanup: Promise<void> | undefined;

async function bestEffort(remove: () => Promise<unknown>, allowNonempty = false): Promise<void> {
  try {
    await remove();
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "NotFoundError" ||
        (allowNonempty && error.name === "InvalidModificationError"))
    )
      return;
    console.warn("Could not remove retired local voice data.", error);
  }
}

async function clearRetiredVoiceData(): Promise<void> {
  await Promise.all([
    bestEffort(async () => {
      if (typeof caches !== "undefined") await caches.delete("kokoro-voices");
    }),
    bestEffort(async () => {
      const root = await navigator.storage?.getDirectory?.();
      if (!root) return;
      await bestEffort(async () => {
        const packages = await root.getDirectoryHandle(OPFS_ROOT_DIR);
        await packages.removeEntry("piper-en_US-ljspeech-medium", { recursive: true });
      });
      const seed = await root.getDirectoryHandle("piper");
      for (const file of [
        "en_US-ljspeech-medium.onnx",
        "en_US-ljspeech-medium.onnx.json",
        "MODEL_CARD",
      ]) {
        await bestEffort(() => seed.removeEntry(file));
      }
      // Old loaders shared this directory; leave any other voices alone.
      await bestEffort(() => root.removeEntry("piper"), true);
    }),
  ]);
}

export async function getAllLocalEngineStatuses(): Promise<LocalEngineStatus[]> {
  await (retiredDataCleanup ??= clearRetiredVoiceData());
  const statuses: LocalEngineStatus[] = [];
  for (const pkg of listLocalVoicePackages()) {
    statuses.push(await getLocalEngineStatus(pkg.engine));
  }
  return statuses;
}

/**
 * Consent download path: admit every package file through size+SHA verification.
 * Does not construct workers or run inference.
 */
export async function downloadLocalEnginePackage(
  packageId: string,
  options: FetchVerifiedOptions = {},
): Promise<LocalEngineStatus> {
  const engine = engineForPackageId(packageId);
  if (!engine) {
    throw new Error(`Unknown local voice package ${packageId}`);
  }
  await ensureVerifiedPackage(packageId, options);
  return getLocalEngineStatus(engine);
}

/** Consent download by engine id. */
export async function downloadLocalEngine(
  engine: LocalVoiceEngine,
  options: FetchVerifiedOptions = {},
): Promise<LocalEngineStatus> {
  return downloadLocalEnginePackage(packageIdForEngine(engine), options);
}

/**
 * Remove one selected verified package.
 * Never clears other engines.
 */
export async function removeLocalEnginePackage(packageId: string): Promise<LocalEngineStatus> {
  const engine = engineForPackageId(packageId);
  if (!engine) {
    throw new Error(`Unknown local voice package ${packageId}`);
  }
  await clearVerifiedPackageCache(packageId);
  return getLocalEngineStatus(engine);
}

/** Convenience: remove by engine id. */
export async function removeLocalEngine(engine: LocalVoiceEngine): Promise<LocalEngineStatus> {
  return removeLocalEnginePackage(packageIdForEngine(engine));
}
