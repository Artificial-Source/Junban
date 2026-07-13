import { ValidationError } from "./errors.js";
import {
  PostCommitMutationCoordinator,
  postCommitEvent,
  type PostCommitMutationOptions,
} from "./post-commit.js";
import {
  isWritableSettingKey,
  listSettingsForClient,
  readSettingForClient,
} from "./settings-policy.js";
import type { AppSettingRow, IStorage } from "../storage/interface.js";

export interface AppSettingWriteOutcome {
  key: string;
  value: string;
}

/**
 * Application service for the generic client-settings contract.
 *
 * This is intentionally separate from privileged settings writers (AI secrets,
 * plugin permissions, and runtime policy). It owns the public allowlist and
 * redaction boundary so every transport exposes the same privacy behavior.
 */
export class AppSettingsService {
  private readonly commits: PostCommitMutationCoordinator;

  constructor(
    private readonly storage: Pick<
      IStorage,
      | "getAppSetting"
      | "listAllAppSettings"
      | "setAppSetting"
      | "deleteAppSetting"
      | "runInTransaction"
    >,
    private readonly mutationOptions: PostCommitMutationOptions = {},
  ) {
    this.commits = new PostCommitMutationCoordinator(mutationOptions);
  }

  listForClient(): Record<string, string> {
    return listSettingsForClient(this.storage.listAllAppSettings());
  }

  getForClient(key: string): string | null {
    return readSettingForClient(key, this.storage.getAppSetting(key)?.value);
  }

  async setForClient(key: string, input: unknown): Promise<AppSettingWriteOutcome> {
    if (!isWritableSettingKey(key)) {
      throw new ValidationError(`Setting key "${key}" is not allowed`);
    }
    const value =
      typeof input === "object" && input !== null && "value" in input
        ? (input as { value: unknown }).value
        : input;
    if (typeof value !== "string") {
      throw new ValidationError("value must be a string");
    }

    return this.commits.execute(
      `setting:set:${JSON.stringify([key, value])}`,
      () =>
        this.storage.runInTransaction(() => {
          this.storage.setAppSetting(key, value);
          return { key, value };
        }),
      () => postCommitEvent("setting:change", { key }),
    );
  }

  /** Trusted writers use this for dedicated, separately authorized contracts. */
  setRaw(key: string, value: string): AppSettingWriteOutcome {
    this.assertRawInput(key, value);
    const outcome = this.storage.runInTransaction(() => {
      this.storage.setAppSetting(key, value);
      return { key, value };
    });
    this.mutationOptions.eventPublisher?.emit("setting:change", { key });
    return outcome;
  }

  deleteRaw(key: string): { key: string; changed: boolean } {
    this.assertRawInput(key, "");
    const outcome = this.storage.runInTransaction(() => ({
      key,
      changed: this.storage.deleteAppSetting(key).changes > 0,
    }));
    if (outcome.changed) {
      this.mutationOptions.eventPublisher?.emit("setting:change", { key });
    }
    return outcome;
  }

  /** Raw reads remain available to trusted application services, never transports. */
  getRaw(key: string): AppSettingRow | undefined {
    return this.storage.getAppSetting(key);
  }

  private assertRawInput(key: string, value: string): void {
    const hasControlCharacter = Array.from(key).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    });
    if (!key || key.length > 500 || hasControlCharacter) {
      throw new ValidationError("Invalid setting key");
    }
    if (typeof value !== "string") throw new ValidationError("value must be a string");
  }
}
