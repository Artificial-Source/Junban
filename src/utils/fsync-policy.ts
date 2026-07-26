export type NodePlatform = NodeJS.Platform;

/** Node cannot open directory handles for fsync on Windows. */
export function directoryFsyncSupported(platform: NodePlatform = process.platform): boolean {
  return platform !== "win32";
}

/** Windows FlushFileBuffers requires a writable ordinary-file handle. */
export function fileFsyncOpenFlag(platform: NodePlatform = process.platform): "r" | "r+" {
  return platform === "win32" ? "r+" : "r";
}
