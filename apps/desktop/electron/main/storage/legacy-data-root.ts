import { cpSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import type { StoragePreferences } from "./preferences";

/** Windows paths compare case-insensitively; both resolve relative input. */
function samePath(left: string, right: string, platform: string = process.platform): boolean {
  const path = platform === "win32" ? win32 : posix;
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

/**
 * The profile directory a build used before the rename lives beside the new
 * one under the user's home. A user who upgrades must keep their database,
 * secrets, plugins, and renderer state without re-selecting storage, so the
 * persisted pointer is rewritten the first time the new build starts.
 *
 * Only the exact legacy path is rewritten: an explicitly chosen storage root
 * is a user decision and never changes.
 */
export function rewriteLegacyDataRoot(
  preferences: StoragePreferences,
  legacy: string,
  target: string,
): StoragePreferences | undefined {
  const isLegacy = (path: string) => samePath(path, legacy) && !samePath(path, target);
  const rootsChanged = isLegacy(preferences.roots.data);
  const backupsChanged = preferences.backups.some((backup) => isLegacy(backup.data));
  if (!rootsChanged && !backupsChanged) return undefined;
  return {
    ...preferences,
    roots: rootsChanged ? { ...preferences.roots, data: target } : preferences.roots,
    backups: preferences.backups.map((backup) =>
      isLegacy(backup.data) ? { ...backup, data: target } : backup,
    ),
  };
}

/**
 * Seed the renamed agent directory from the pi CLI's own `~/.pi` tree.
 *
 * Copying instead of moving keeps a standalone pi CLI working. Best-effort:
 * a missing or unreadable source simply leaves the new profile empty.
 */
export function seedLegacyAgentConfig(home: string): void {
  copyIfMissing(join(home, ".pi", "agent"), join(home, ".xueer", "agent"));
  copyIfMissing(join(home, ".pi", "modes"), join(home, ".xueer", "modes"));
}

/**
 * Rename the pre-rename profile in place. A same-volume rename is atomic and
 * leaves nothing behind; a cross-device or locked file falls back to a copy so
 * a partially moved profile is never the only copy.
 */
export function moveLegacyDataDir(target: string, legacy: string): void {
  if (target === legacy || existsSync(target) || !existsSync(legacy)) return;
  try {
    renameSync(legacy, target);
  } catch {
    copyIfMissing(legacy, target);
  }
}

export function copyIfMissing(source: string, target: string): void {
  if (existsSync(target) || !existsSync(source)) return;
  try {
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { recursive: true, force: false, errorOnExist: false });
  } catch {
    // Seeding is a convenience; the runtime can start with an empty profile.
  }
}
