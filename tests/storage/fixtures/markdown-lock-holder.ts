import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  beginMarkdownTransaction,
  rollbackMarkdownTransaction,
} from "../../../src/storage/markdown/recovery.js";
import { canonicalizeMarkdownVaultPath } from "../../../src/storage/markdown/vault-path.js";
import { setDefaultLogLevel } from "../../../src/utils/logger.js";

setDefaultLogLevel("error");

const [vaultPath, privateValue, readyPath, releasePath, caseInsensitiveValue] =
  process.argv.slice(2);
if (!vaultPath || !privateValue || !readyPath || !releasePath) {
  throw new Error("expected vault, mode, ready, and release paths");
}

const privateFiles = privateValue === "true";
const caseInsensitive = caseInsensitiveValue === "true" ? true : undefined;
const vaultIdentity = canonicalizeMarkdownVaultPath(vaultPath, caseInsensitive);
const transaction = beginMarkdownTransaction(vaultIdentity, privateFiles);
fs.writeFileSync(readyPath, JSON.stringify({ basePath: transaction.marker.basePath }));

while (!fs.existsSync(releasePath)) await delay(10);
rollbackMarkdownTransaction(transaction, privateFiles);
