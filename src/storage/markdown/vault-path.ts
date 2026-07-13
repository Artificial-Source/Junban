import fs from "node:fs";
import path from "node:path";
import { StorageError } from "../../core/errors.js";

export type MarkdownPathIdentity = { dev: number; ino: number };

/**
 * Canonical physical identity for one Markdown vault. `basePath` is the real
 * spelling used for filesystem access; `identityPath` is additionally folded
 * on case-insensitive filesystems and is the only value suitable for lock or
 * recovery identity derivation.
 */
export type MarkdownVaultPath = {
  basePath: string;
  identityPath: string;
  /** Pre-canonical path key used only to recover an interrupted prior release. */
  legacyIdentityPath: string;
  caseInsensitive: boolean;
  rootIdentity?: MarkdownPathIdentity;
  anchorPath: string;
  anchorIdentity: MarkdownPathIdentity;
  missingSegments: string[];
};

function lstatIfPresent(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function pathIdentity(stats: fs.Stats): MarkdownPathIdentity {
  return { dev: stats.dev, ino: stats.ino };
}

function sameIdentity(left: MarkdownPathIdentity, right: MarkdownPathIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function foldPathPart(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

export function markdownVaultIdentityPath(basePath: string, caseInsensitive: boolean): string {
  const normalized = path.normalize(basePath);
  return caseInsensitive ? normalized.normalize("NFC").toLowerCase() : normalized;
}

function nearestExistingPath(resolvedPath: string): {
  path: string;
  missingSegments: string[];
} {
  const missingSegments: string[] = [];
  let candidate = resolvedPath;
  while (!lstatIfPresent(candidate)) {
    const parent = path.dirname(candidate);
    if (parent === candidate) {
      throw new StorageError(`cannot find an existing ancestor for Markdown vault ${resolvedPath}`);
    }
    missingSegments.unshift(path.basename(candidate));
    candidate = parent;
  }
  return { path: candidate, missingSegments };
}

function alternateCase(value: string): string | undefined {
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const lower = character.toLowerCase();
    const upper = character.toUpperCase();
    if (lower === upper) continue;
    return `${value.slice(0, index)}${character === lower ? upper : lower}${value.slice(index + 1)}`;
  }
  return undefined;
}

/**
 * APFS/HFS+ are normally case-insensitive but can be formatted case-sensitive.
 * Probe an existing component on the target filesystem without creating a
 * sentinel. An inaccessible or alphabet-free chain uses the platform default
 * (insensitive) rather than incorrectly splitting aliases.
 */
function detectDarwinCaseInsensitivity(existingPath: string): boolean {
  let candidate = fs.realpathSync.native(existingPath);
  while (true) {
    const name = path.basename(candidate);
    const alternate = alternateCase(name);
    if (alternate) {
      const original = fs.lstatSync(candidate);
      try {
        const alternateStats = fs.lstatSync(path.join(path.dirname(candidate), alternate));
        return sameIdentity(pathIdentity(original), pathIdentity(alternateStats));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        return true;
      }
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return true;
    candidate = parent;
  }
}

function resolveCaseInsensitivePath(
  resolvedPath: string,
  simulate: boolean,
): {
  basePath: string;
  anchorPath: string;
  missingSegments: string[];
} {
  const parsed = path.parse(resolvedPath);
  let current = fs.realpathSync.native(parsed.root);
  const segments = resolvedPath.slice(parsed.root.length).split(path.sep).filter(Boolean);

  for (let index = 0; index < segments.length; index += 1) {
    const requested = segments[index];
    const directPath = path.join(current, requested);

    // Native insensitive filesystems resolve a differently-cased direct path.
    // Linux test simulation scans so it can both find aliases and reject a
    // directory containing multiple fold-equivalent physical entries.
    if (!simulate) {
      const directStats = lstatIfPresent(directPath);
      if (directStats) {
        current = fs.realpathSync.native(directPath);
        continue;
      }
    }

    const currentStats = fs.lstatSync(current);
    if (currentStats.isSymbolicLink() || !currentStats.isDirectory()) {
      throw new StorageError(`Markdown vault ancestor is not a real directory: ${current}`);
    }
    const foldedRequested = foldPathPart(requested);
    const matches = fs
      .readdirSync(current)
      .filter((entry) => foldPathPart(entry) === foldedRequested);
    if (matches.length > 1) {
      throw new StorageError(
        `ambiguous case-fold-equivalent Markdown vault path below ${current}: ${matches.join(", ")}`,
      );
    }
    if (matches.length === 1) {
      current = fs.realpathSync.native(path.join(current, matches[0]));
      continue;
    }

    const missingSegments = segments.slice(index).map(foldPathPart);
    return {
      basePath: path.join(current, ...missingSegments),
      anchorPath: current,
      missingSegments,
    };
  }

  return { basePath: current, anchorPath: current, missingSegments: [] };
}

/** Resolve a user-selected path to one physical Markdown vault identity. */
export function canonicalizeMarkdownVaultPath(
  requestedPath: string,
  caseInsensitiveOverride?: boolean,
): MarkdownVaultPath {
  const resolvedPath = path.resolve(requestedPath);
  const nearest = nearestExistingPath(resolvedPath);
  const caseInsensitive =
    caseInsensitiveOverride ??
    (process.platform === "win32" ||
      (process.platform === "darwin" && detectDarwinCaseInsensitivity(nearest.path)));

  let canonical: { basePath: string; anchorPath: string; missingSegments: string[] };
  if (caseInsensitive) {
    canonical = resolveCaseInsensitivePath(
      resolvedPath,
      caseInsensitiveOverride === true &&
        process.platform !== "win32" &&
        process.platform !== "darwin",
    );
  } else {
    const realAnchor = fs.realpathSync.native(nearest.path);
    canonical = {
      basePath: path.join(realAnchor, ...nearest.missingSegments),
      anchorPath: realAnchor,
      missingSegments: nearest.missingSegments,
    };
  }

  const anchorStats = fs.lstatSync(canonical.anchorPath);
  if (anchorStats.isSymbolicLink() || !anchorStats.isDirectory()) {
    if (canonical.missingSegments.length === 0) {
      const realStats = fs.statSync(canonical.anchorPath);
      return {
        basePath: canonical.basePath,
        identityPath: markdownVaultIdentityPath(canonical.basePath, caseInsensitive),
        legacyIdentityPath: resolvedPath,
        caseInsensitive,
        rootIdentity: pathIdentity(realStats),
        anchorPath: canonical.anchorPath,
        anchorIdentity: pathIdentity(realStats),
        missingSegments: [],
      };
    }
    throw new StorageError(
      `Markdown vault existing parent is not a directory: ${canonical.anchorPath}`,
    );
  }

  const anchorIdentity = pathIdentity(anchorStats);
  return {
    basePath: canonical.basePath,
    identityPath: markdownVaultIdentityPath(canonical.basePath, caseInsensitive),
    legacyIdentityPath: resolvedPath,
    caseInsensitive,
    rootIdentity: canonical.missingSegments.length === 0 ? anchorIdentity : undefined,
    anchorPath: canonical.anchorPath,
    anchorIdentity,
    missingSegments: canonical.missingSegments,
  };
}

/** Re-canonicalize after an authorized recovery or locked root creation. */
export function refreshMarkdownVaultPath(expected: MarkdownVaultPath): MarkdownVaultPath {
  const current = canonicalizeMarkdownVaultPath(expected.basePath, expected.caseInsensitive);
  if (current.identityPath !== expected.identityPath) {
    throw new StorageError(
      `Markdown vault path changed physical identity from ${expected.basePath} to ${current.basePath}`,
    );
  }
  return { ...current, legacyIdentityPath: expected.legacyIdentityPath };
}

export type MarkdownVaultPathValidationOptions = {
  /** Accept another canonical writer having completed creation of a formerly absent root. */
  allowCreatedRoot?: boolean;
};

/**
 * Re-resolve and compare the path immediately around lock/recovery boundaries.
 * Existing roots retain inode identity; absent roots retain their real ancestor
 * identity until one complete canonical root appears.
 */
export function validateMarkdownVaultPath(
  expected: MarkdownVaultPath,
  options: MarkdownVaultPathValidationOptions = {},
): MarkdownVaultPath {
  const anchorStats = lstatIfPresent(expected.anchorPath);
  if (
    !anchorStats ||
    anchorStats.isSymbolicLink() ||
    !anchorStats.isDirectory() ||
    !sameIdentity(pathIdentity(anchorStats), expected.anchorIdentity)
  ) {
    throw new StorageError(
      `Markdown vault physical ancestor changed after path selection: ${expected.anchorPath}`,
    );
  }

  const current = canonicalizeMarkdownVaultPath(expected.basePath, expected.caseInsensitive);
  if (current.identityPath !== expected.identityPath) {
    throw new StorageError(
      `Markdown vault path changed physical identity from ${expected.basePath} to ${current.basePath}`,
    );
  }

  if (expected.rootIdentity) {
    if (!current.rootIdentity) {
      throw new StorageError(
        `Markdown vault disappeared after path selection: ${expected.basePath}`,
      );
    }
    if (!sameIdentity(current.rootIdentity, expected.rootIdentity)) {
      throw new StorageError(
        `Markdown vault ownership/path identity changed after path selection: ${expected.basePath}`,
      );
    }
    return { ...current, legacyIdentityPath: expected.legacyIdentityPath };
  }

  if (current.rootIdentity) {
    if (!options.allowCreatedRoot) {
      throw new StorageError(
        `formerly absent Markdown vault appeared before locked creation: ${expected.basePath}`,
      );
    }
    return { ...current, legacyIdentityPath: expected.legacyIdentityPath };
  }

  if (
    current.anchorPath !== expected.anchorPath ||
    !sameIdentity(current.anchorIdentity, expected.anchorIdentity) ||
    current.missingSegments.join("\0") !== expected.missingSegments.join("\0")
  ) {
    throw new StorageError(
      `Markdown vault missing parent chain changed before locked creation: ${expected.basePath}`,
    );
  }
  return { ...current, legacyIdentityPath: expected.legacyIdentityPath };
}
