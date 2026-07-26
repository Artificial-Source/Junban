import { constants } from "node:fs";

export type NodePlatform = NodeJS.Platform;

/** Node cannot open directory handles for fsync on Windows. */
export function directoryFsyncSupported(platform: NodePlatform = process.platform): boolean {
  return platform !== "win32";
}

/** Windows FlushFileBuffers requires a writable ordinary-file handle. */
export function fileFsyncOpenFlag(platform: NodePlatform = process.platform): "r" | "r+" {
  return platform === "win32" ? "r+" : "r";
}

/** Numeric equivalent for synchronous ordinary-file opens, retaining POSIX no-follow. */
export function fileFsyncOpenFlags(platform: NodePlatform = process.platform): number {
  return platform === "win32" ? constants.O_RDWR : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
}
