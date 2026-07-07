/**
 * AES-256-GCM encryption for sensitive settings (API keys, OAuth tokens).
 *
 * New writes use enc:v2 with high-entropy key material that is separate from
 * the settings database. Node/server mode reads JUNBAN_SECRET_KEY or a 0600 key
 * file (JUNBAN_SECRET_KEY_FILE, defaulting beside DB_PATH). Browser/sql.js mode
 * uses origin-local random key material. Legacy enc:v1 values remain readable so
 * older deterministic host/user-agent encrypted settings can be migrated on the
 * next write, but v1 is no longer used for new encryption.
 */

import {
  ENCRYPTED_VALUE_PREFIX,
  ENCRYPTED_VALUE_PREFIXES,
  LEGACY_ENCRYPTED_VALUE_PREFIX,
} from "./crypto-constants.js";

const SALT = "junban-aes256-v2";
const LEGACY_SALT = "junban-aes256-v1";
const PBKDF2_ITERATIONS = 100_000;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32; // 256 bits
const BROWSER_KEY_STORAGE_KEY = "junban:secret-key:v2";

let nodeSeedPromise: Promise<Uint8Array> | null = null;
let browserSeedPromise: Promise<Uint8Array> | null = null;
let browserEphemeralSeed: Uint8Array | null = null;

/** Check if a value was encrypted by this module. */
export function isEncryptedValue(value: string): boolean {
  return ENCRYPTED_VALUE_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function resetCryptoKeyCacheForTests(): void {
  nodeSeedPromise = null;
  browserSeedPromise = null;
  browserEphemeralSeed = null;
}

// ── Key material ──

async function getLegacyDeviceSeed(): Promise<string> {
  if (
    typeof window !== "undefined" &&
    typeof globalThis.crypto?.subtle !== "undefined" &&
    typeof navigator !== "undefined"
  ) {
    return navigator.userAgent + "junban-encryption-key";
  }

  try {
    const os = await import("node:os");
    return os.hostname() + os.userInfo().username + "junban-encryption-key";
  } catch {
    return "junban-fallback-device-seed";
  }
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function getConfiguredSecretBytes(): Uint8Array | null {
  const configured = typeof process !== "undefined" ? process.env.JUNBAN_SECRET_KEY : undefined;
  if (!configured) return null;
  return encodeUtf8(configured);
}

async function getDefaultNodeKeyPath(): Promise<string> {
  const path = await import("node:path");
  const os = await import("node:os");
  const configuredPath = process.env.JUNBAN_SECRET_KEY_FILE?.trim();
  if (configuredPath) return path.resolve(configuredPath);

  const dbPath = process.env.DB_PATH?.trim();
  if (dbPath) return path.resolve(path.dirname(dbPath), ".junban-secret-key");

  return path.join(os.homedir(), ".config", "junban", "secret.key");
}

async function getNodeProtectedSeed(): Promise<Uint8Array> {
  const configured = getConfiguredSecretBytes();
  if (configured) return configured;

  if (!nodeSeedPromise) {
    nodeSeedPromise = (async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const crypto = await import("node:crypto");
      const keyPath = await getDefaultNodeKeyPath();

      try {
        const raw = (await fs.readFile(keyPath, "utf-8")).trim();
        if (raw) return base64Decode(raw);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") throw err;
      }

      const key = crypto.randomBytes(KEY_LENGTH);
      await fs.mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
      await fs.writeFile(keyPath, key.toString("base64"), { encoding: "utf-8", mode: 0o600 });
      try {
        await fs.chmod(keyPath, 0o600);
      } catch {
        // Best-effort on filesystems that do not expose POSIX modes.
      }
      return new Uint8Array(key);
    })();
  }

  return nodeSeedPromise;
}

async function getBrowserProtectedSeed(): Promise<Uint8Array> {
  if (!browserSeedPromise) {
    browserSeedPromise = (async () => {
      const configured = getConfiguredSecretBytes();
      if (configured) return configured;

      const storage = (() => {
        try {
          return typeof window !== "undefined" ? window.localStorage : null;
        } catch {
          return null;
        }
      })();

      if (storage) {
        const existing = storage.getItem(BROWSER_KEY_STORAGE_KEY);
        if (existing) return base64Decode(existing);

        const generated = globalThis.crypto.getRandomValues(new Uint8Array(KEY_LENGTH));
        storage.setItem(BROWSER_KEY_STORAGE_KEY, base64Encode(generated));
        return generated;
      }

      browserEphemeralSeed ??= globalThis.crypto.getRandomValues(new Uint8Array(KEY_LENGTH));
      return browserEphemeralSeed;
    })();
  }

  return browserSeedPromise;
}

// ── Shared helpers ──

function base64Encode(data: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(data).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  return btoa(binary);
}

function base64Decode(str: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(str, "base64"));
  }
  const binary = atob(str);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encryptedPrefix(
  value: string,
): typeof ENCRYPTED_VALUE_PREFIX | typeof LEGACY_ENCRYPTED_VALUE_PREFIX | null {
  if (value.startsWith(ENCRYPTED_VALUE_PREFIX)) return ENCRYPTED_VALUE_PREFIX;
  if (value.startsWith(LEGACY_ENCRYPTED_VALUE_PREFIX)) return LEGACY_ENCRYPTED_VALUE_PREFIX;
  return null;
}

// ── Node.js implementation ──

async function deriveKeyNode(legacy = false): Promise<Buffer> {
  const crypto = await import("node:crypto");
  const seed = legacy ? encodeUtf8(await getLegacyDeviceSeed()) : await getNodeProtectedSeed();
  const salt = legacy ? LEGACY_SALT : SALT;
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(seed, salt, PBKDF2_ITERATIONS, KEY_LENGTH, "sha256", (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

async function encryptNode(plaintext: string): Promise<string> {
  const crypto = await import("node:crypto");
  const key = await deriveKeyNode();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const combined = new Uint8Array(iv.length + encrypted.length + authTag.length);
  combined.set(iv, 0);
  combined.set(encrypted, iv.length);
  combined.set(authTag, iv.length + encrypted.length);

  return ENCRYPTED_VALUE_PREFIX + base64Encode(combined);
}

async function decryptNode(encrypted: string, legacy = false): Promise<string> {
  const crypto = await import("node:crypto");
  const key = await deriveKeyNode(legacy);
  const prefix = legacy ? LEGACY_ENCRYPTED_VALUE_PREFIX : ENCRYPTED_VALUE_PREFIX;
  const raw = encrypted.slice(prefix.length);
  const combined = base64Decode(raw);

  if (combined.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Encrypted value is truncated");
  }

  const iv = combined.slice(0, IV_LENGTH);
  const authTag = combined.slice(combined.length - AUTH_TAG_LENGTH);
  const ciphertext = combined.slice(IV_LENGTH, combined.length - AUTH_TAG_LENGTH);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

// ── Browser (Web Crypto) implementation ──

async function deriveKeyBrowser(legacy = false): Promise<CryptoKey> {
  const seed = legacy
    ? new Uint8Array(encodeUtf8(await getLegacyDeviceSeed()))
    : new Uint8Array(await getBrowserProtectedSeed());
  const encoder = new TextEncoder();
  const keyMaterial = await globalThis.crypto.subtle.importKey("raw", seed, "PBKDF2", false, [
    "deriveKey",
  ]);
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: encoder.encode(legacy ? LEGACY_SALT : SALT),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptBrowser(plaintext: string): Promise<string> {
  const key = await deriveKeyBrowser();
  const encoder = new TextEncoder();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));

  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: AUTH_TAG_LENGTH * 8 },
    key,
    encoder.encode(plaintext),
  );

  const encryptedBytes = new Uint8Array(encrypted);
  const combined = new Uint8Array(iv.length + encryptedBytes.length);
  combined.set(iv, 0);
  combined.set(encryptedBytes, iv.length);

  return ENCRYPTED_VALUE_PREFIX + base64Encode(combined);
}

async function decryptBrowser(encrypted: string, legacy = false): Promise<string> {
  const key = await deriveKeyBrowser(legacy);
  const prefix = legacy ? LEGACY_ENCRYPTED_VALUE_PREFIX : ENCRYPTED_VALUE_PREFIX;
  const raw = encrypted.slice(prefix.length);
  const combined = base64Decode(raw);

  if (combined.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Encrypted value is truncated");
  }

  const iv = combined.slice(0, IV_LENGTH);
  const data = combined.slice(IV_LENGTH);

  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, tagLength: AUTH_TAG_LENGTH * 8 },
    key,
    data,
  );

  return new TextDecoder().decode(decrypted);
}

// ── Detection: which runtime are we in? ──

function useWebCrypto(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof globalThis.crypto?.subtle !== "undefined" &&
    typeof globalThis.crypto?.getRandomValues === "function" &&
    typeof navigator !== "undefined"
  );
}

// ── Public API ──

/**
 * Encrypt a plaintext value using AES-256-GCM.
 * Returns a prefixed base64 string: "enc:v2:" + base64(iv + ciphertext + authTag).
 */
export async function encryptValue(plaintext: string): Promise<string> {
  if (useWebCrypto()) {
    return encryptBrowser(plaintext);
  }
  return encryptNode(plaintext);
}

/**
 * Decrypt an encrypted value.
 * If the value doesn't have an encryption prefix or decryption fails,
 * returns the input unchanged only for plaintext migration values.
 */
export async function decryptValue(encrypted: string): Promise<string | null> {
  const prefix = encryptedPrefix(encrypted);
  if (!prefix) {
    return encrypted;
  }

  const legacy = prefix === LEGACY_ENCRYPTED_VALUE_PREFIX;
  try {
    if (useWebCrypto()) {
      return await decryptBrowser(encrypted, legacy);
    }
    return await decryptNode(encrypted, legacy);
  } catch {
    return null;
  }
}
