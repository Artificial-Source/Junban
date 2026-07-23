#!/usr/bin/env node
import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  activeRustTarget,
  verifyPreparedTauriDesktopServer,
} from "./prepare-tauri-desktop-server.mjs";

export async function verifyTauriDesktopServerForActiveTarget(source = process.env) {
  const target = activeRustTarget(undefined, source);
  return verifyPreparedTauriDesktopServer(target);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  const manifest = await verifyTauriDesktopServerForActiveTarget();
  console.log(`Verified Tauri desktop-server resources for ${manifest.target}`);
}
