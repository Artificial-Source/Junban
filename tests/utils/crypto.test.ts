import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import {
  decryptValue,
  encryptValue,
  isEncryptedValue,
  resetCryptoKeyCacheForTests,
} from "../../src/utils/crypto.js";

describe("crypto", () => {
  afterEach(() => {
    delete process.env.JUNBAN_SECRET_KEY;
    delete process.env.JUNBAN_SECRET_KEY_FILE;
    resetCryptoKeyCacheForTests();
  });
  describe("isEncryptedValue", () => {
    it("returns true for legacy and current encryption prefixes", () => {
      expect(isEncryptedValue("enc:v1:abc123")).toBe(true);
      expect(isEncryptedValue("enc:v2:abc123")).toBe(true);
    });

    it("returns false for plain text", () => {
      expect(isEncryptedValue("sk-abc123")).toBe(false);
    });

    it("returns false for empty string", () => {
      expect(isEncryptedValue("")).toBe(false);
    });

    it("returns false for partial prefix", () => {
      expect(isEncryptedValue("enc:v1")).toBe(false);
      expect(isEncryptedValue("enc:")).toBe(false);
    });
  });

  describe("encryptValue / decryptValue round-trip", () => {
    it("encrypts and decrypts a simple string", async () => {
      const plaintext = "sk-test-api-key-12345";
      const encrypted = await encryptValue(plaintext);

      expect(isEncryptedValue(encrypted)).toBe(true);
      expect(encrypted.startsWith("enc:v2:")).toBe(true);
      expect(encrypted).not.toContain(plaintext);

      const decrypted = await decryptValue(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it("encrypts and decrypts an empty string", async () => {
      const encrypted = await encryptValue("");
      expect(isEncryptedValue(encrypted)).toBe(true);

      const decrypted = await decryptValue(encrypted);
      expect(decrypted).toBe("");
    });

    it("encrypts and decrypts a long API key", async () => {
      const plaintext = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      const encrypted = await encryptValue(plaintext);
      const decrypted = await decryptValue(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it("encrypts and decrypts unicode content", async () => {
      const plaintext = "token-with-émojis-🔑-and-ünïcödë";
      const encrypted = await encryptValue(plaintext);
      const decrypted = await decryptValue(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it("uses a separate protected key file instead of deterministic host/user derivation", async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-crypto-"));
      const keyPath = path.join(tempDir, "secret.key");
      process.env.JUNBAN_SECRET_KEY_FILE = keyPath;
      resetCryptoKeyCacheForTests();

      const encrypted = await encryptValue("file-protected-secret");

      expect(encrypted.startsWith("enc:v2:")).toBe(true);
      expect(fs.existsSync(keyPath)).toBe(true);
      if (process.platform !== "win32") {
        expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
      }
      expect(await decryptValue(encrypted)).toBe("file-protected-secret");
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it("repairs an existing protected key file before using it", async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-crypto-"));
      const keyPath = path.join(tempDir, "secret.key");
      fs.writeFileSync(keyPath, Buffer.alloc(32, 7).toString("base64"), { mode: 0o644 });
      process.env.JUNBAN_SECRET_KEY_FILE = keyPath;
      resetCryptoKeyCacheForTests();

      await encryptValue("existing-key-secret");

      if (process.platform !== "win32") {
        expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it.skipIf(process.platform === "win32")(
      "rejects a symlink protected key without changing its target",
      async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-crypto-"));
        const externalPath = path.join(tempDir, "external.key");
        const keyPath = path.join(tempDir, "secret.key");
        fs.writeFileSync(externalPath, Buffer.alloc(32, 9).toString("base64"), { mode: 0o644 });
        fs.symlinkSync(externalPath, keyPath);
        process.env.JUNBAN_SECRET_KEY_FILE = keyPath;
        resetCryptoKeyCacheForTests();

        await expect(encryptValue("linked-key-secret")).rejects.toThrow(/symbolic link/i);
        expect(fs.statSync(externalPath).mode & 0o777).toBe(0o644);
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    );

    it("produces different ciphertexts for the same plaintext (random IV)", async () => {
      const plaintext = "same-key-different-encryption";
      const enc1 = await encryptValue(plaintext);
      const enc2 = await encryptValue(plaintext);

      // Both should decrypt to the same value
      expect(await decryptValue(enc1)).toBe(plaintext);
      expect(await decryptValue(enc2)).toBe(plaintext);

      // But the encrypted values should differ (different IV each time)
      expect(enc1).not.toBe(enc2);
    });
  });

  describe("decryptValue fallback behavior", () => {
    it("returns plaintext unchanged when value is not encrypted", async () => {
      const plaintext = "sk-not-encrypted-key";
      const result = await decryptValue(plaintext);
      expect(result).toBe(plaintext);
    });

    it("returns empty string unchanged", async () => {
      const result = await decryptValue("");
      expect(result).toBe("");
    });

    it("returns null for corrupted encrypted values", async () => {
      const corrupted = "enc:v1:not-valid-base64!!!";
      const result = await decryptValue(corrupted);
      expect(result).toBeNull();
    });

    it("returns null for truncated encrypted values", async () => {
      // Encrypt something, then truncate the base64 data
      const encrypted = await encryptValue("test-value");
      const truncated = encrypted.slice(0, encrypted.length - 10);
      const result = await decryptValue(truncated);
      expect(result).toBeNull();
    });
  });
});
