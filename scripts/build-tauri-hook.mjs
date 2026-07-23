#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { prepareTauriDesktopServer } from "./prepare-tauri-desktop-server.mjs";

const packageManager = process.env.npm_execpath;
if (!packageManager) throw new Error("The Tauri build hook requires the locked pnpm runtime");
execFileSync(process.execPath, [packageManager, "build"], { stdio: "inherit" });
const result = await prepareTauriDesktopServer();
console.log(`Prepared verified Tauri desktop-server resources for ${result.target}`);
