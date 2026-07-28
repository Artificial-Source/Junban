import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assembleMacosDmg } from "../../scripts/assemble-macos-dmg.mjs";

const temporaryDirectories: string[] = [];

async function fixture(): Promise<{ root: string; app: string; output: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "junban-macos-dmg-test-"));
  temporaryDirectories.push(root);
  const app = path.join(root, "Junban.app");
  await mkdir(app);
  return { root, app, output: path.join(root, "Junban_2.1.1_x64.dmg") };
}

async function exists(item: string): Promise<boolean> {
  try {
    await access(item);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("macOS DMG assembly", () => {
  it("requires Darwin, an exact real Junban.app, and an exact release DMG basename", async () => {
    const { root, app, output } = await fixture();
    const commands: unknown[] = [];
    const runCommand = async (...command: unknown[]) => {
      commands.push(command);
    };

    await expect(assembleMacosDmg({ app, output }, { runCommand })).rejects.toThrow(
      "requires Darwin",
    );
    await expect(
      assembleMacosDmg(
        { app: path.join(root, "Other.app"), output },
        { platform: "darwin", runCommand },
      ),
    ).rejects.toThrow("exactly Junban.app");
    await expect(
      assembleMacosDmg(
        { app, output: path.join(root, "Junban_2.1_x64.dmg") },
        { platform: "darwin", runCommand },
      ),
    ).rejects.toThrow("Junban_X.Y.Z_(x64|aarch64).dmg");

    const realApp = path.join(root, "real", "Junban.app");
    await mkdir(realApp, { recursive: true });
    const linkedApp = path.join(root, "linked", "Junban.app");
    await mkdir(path.dirname(linkedApp));
    await symlink(realApp, linkedApp);
    await expect(
      assembleMacosDmg({ app: linkedApp, output }, { platform: "darwin", runCommand }),
    ).rejects.toThrow("real non-symlink directory");
    expect(commands).toEqual([]);
  });

  it("copies the app, creates the Applications link, runs one visible hdiutil create, and cleans up", async () => {
    const { app, output } = await fixture();
    const commands: Array<{ command: string; args: string[] }> = [];
    let temporaryRoot = "";
    await writeFile(output, "stale-image");

    await assembleMacosDmg(
      { app, output },
      {
        platform: "darwin",
        runCommand: async (command: string, args: string[]) => {
          commands.push({ command, args });
          if (command === "/usr/bin/ditto") {
            temporaryRoot = path.dirname(args[1]);
            await mkdir(args[1]);
            return;
          }
          expect(command).toBe("/usr/bin/hdiutil");
          expect(await readlink(path.join(temporaryRoot, "Applications"))).toBe("/Applications");
          expect((await lstat(temporaryRoot)).mode & 0o777).toBe(0o700);
          await writeFile(args.at(-1)!, "dmg-bytes");
        },
      },
    );

    expect(commands).toEqual([
      {
        command: "/usr/bin/ditto",
        args: [path.resolve(app), path.join(temporaryRoot, "Junban.app")],
      },
      {
        command: "/usr/bin/hdiutil",
        args: [
          "create",
          "-volname",
          "Junban",
          "-srcfolder",
          temporaryRoot,
          "-ov",
          "-format",
          "UDZO",
          path.resolve(output),
        ],
      },
    ]);
    expect(await readFile(output, "utf8")).toBe("dmg-bytes");
    expect(await exists(temporaryRoot)).toBe(false);
  });

  it("rejects an empty or non-regular output and still removes its private root", async () => {
    for (const outputKind of ["empty", "symlink"] as const) {
      const { root, app, output } = await fixture();
      let temporaryRoot = "";
      await expect(
        assembleMacosDmg(
          { app, output },
          {
            platform: "darwin",
            runCommand: async (command: string, args: string[]) => {
              if (command === "/usr/bin/ditto") {
                temporaryRoot = path.dirname(args[1]);
                await mkdir(args[1]);
                return;
              }
              if (outputKind === "empty") {
                await writeFile(output, "");
              } else {
                await symlink(path.join(root, "missing"), output);
              }
            },
          },
        ),
      ).rejects.toThrow("DMG output must be a nonempty regular file");
      expect(await exists(temporaryRoot)).toBe(false);
    }
  });

  it("cleans the private root when a command fails", async () => {
    const { app, output } = await fixture();
    let temporaryRoot = "";
    await expect(
      assembleMacosDmg(
        { app, output },
        {
          platform: "darwin",
          runCommand: async (_command: string, args: string[]) => {
            temporaryRoot = path.dirname(args[1]);
            throw new Error("ditto failed");
          },
        },
      ),
    ).rejects.toThrow("ditto failed");
    expect(await exists(temporaryRoot)).toBe(false);
  });
});
