import type { DownloadArtifact } from "../api/types";
import { clickDownloadAnchor } from "../views/settings/settingsHelpers";
import { desktop } from "./bridge";

/** Bind one user-initiated export to its exact blob, then await OS publication. */
export async function downloadDesktopArtifact(
  filename: string,
  fetchArtifact: () => Promise<DownloadArtifact>,
): Promise<string> {
  await desktop.prepareDownload(filename);
  const artifact = await fetchArtifact();
  const url = URL.createObjectURL(artifact.blob);
  try {
    // WebKitGTK starts the bound download directly rather than navigating to the blob.
    const nativeStarted = await desktop.bindDownload(filename, url);
    if (!nativeStarted) clickDownloadAnchor(url, filename);
    return await desktop.finishDownload(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}
