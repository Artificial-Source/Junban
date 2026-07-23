#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_SUFFIXES = [
  "/desktop-server/artifact/manifest.json",
  "/desktop-server/artifact/resources/desktop-server/server.mjs",
  "/desktop-server/artifact/resources/desktop-server/frontend/index.html",
  "/desktop-server/artifact/resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
];
const RUNTIME_PATTERN = /\/desktop-server\/artifact\/bin\/junban-desktop-server-[^/]+$/;

export function verifyLinuxDesktopServerBundleListing(listing) {
  const paths = listing
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).at(-1)?.replaceAll("\\", "/"))
    .filter((entry) => entry?.includes("/"));
  for (const suffix of REQUIRED_SUFFIXES) {
    if (!paths.some((entry) => entry.endsWith(suffix))) {
      throw new Error(
        `Linux release bundle is missing required desktop-server resource: ${suffix}`,
      );
    }
  }
  if (!paths.some((entry) => RUNTIME_PATTERN.test(entry))) {
    throw new Error("Linux release bundle is missing the desktop-server runtime executable");
  }
  return paths;
}

async function findSingleDeb(bundleRoot) {
  const entries = await readdir(bundleRoot, { recursive: true, withFileTypes: true });
  const debs = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".deb"))
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));
  if (debs.length !== 1) {
    throw new Error(`Expected exactly one Linux DEB below ${bundleRoot}; found ${debs.length}`);
  }
  return debs[0];
}

export async function verifyLinuxTauriBundleResources(bundleRoot) {
  const deb = await findSingleDeb(path.resolve(bundleRoot));
  const listing = execFileSync("dpkg-deb", ["--contents", deb], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  verifyLinuxDesktopServerBundleListing(listing);
  return deb;
}

function parseArgs(argv) {
  if (argv.length !== 2 || argv[0] !== "--bundle-root" || !argv[1]) {
    throw new Error(
      "Usage: verify-tauri-bundle-resources.mjs --bundle-root <tauri-bundle-directory>",
    );
  }
  return argv[1];
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  const deb = await verifyLinuxTauriBundleResources(parseArgs(process.argv.slice(2)));
  console.log(`Verified recursive desktop-server resources in ${deb}`);
}
