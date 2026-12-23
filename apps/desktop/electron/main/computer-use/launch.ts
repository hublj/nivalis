import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { isUrlLikeTarget, launchMatchTokens, shortcutStemScore } from "./app-identity";

type StartApp = { name: string; appId: string };
let startAppsCache: StartApp[] | undefined;

function startMenuRoots(): string[] {
  if (process.platform !== "win32") return [];
  const roots: string[] = [];
  if (process.env.APPDATA) {
    roots.push(join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  if (process.env.ProgramData) {
    roots.push(join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  return roots.filter((root) => existsSync(root));
}

function walkShortcuts(root: string, out: string[], depth = 0): void {
  if (depth > 7) return;
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(root, entry);
    try {
      const info = statSync(full);
      if (info.isDirectory()) walkShortcuts(full, out, depth + 1);
      else if (entry.toLowerCase().endsWith(".lnk")) out.push(full);
    } catch {
      // Unreadable entries are skipped; the next resolver can still try.
    }
  }
}

/**
 * Resolve any installed application's friendly name through its Start Menu
 * shortcut. No per-app branches: matching uses the shared identity tokens.
 */
export function resolveWindowsShortcut(target: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  if (isUrlLikeTarget(target) || existsSync(target)) return undefined;

  const tokens = launchMatchTokens(target);
  if (tokens.length === 0) return undefined;

  const shortcuts: string[] = [];
  for (const root of startMenuRoots()) walkShortcuts(root, shortcuts);

  let best: { path: string; score: number; length: number } | undefined;
  for (const shortcut of shortcuts) {
    const stem = basename(shortcut, extname(shortcut));
    const score = shortcutStemScore(stem, tokens);
    if (score === 0) continue;
    const candidate = { path: shortcut, score, length: stem.length };
    if (
      !best
      || score > best.score
      || (score === best.score && candidate.length < best.length)
    ) {
      best = candidate;
    }
  }
  return best?.path;
}

function queryStartApps(): Promise<StartApp[]> {
  if (startAppsCache) return Promise.resolve(startAppsCache);
  return new Promise((resolve) => {
    const script =
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; "
      + "Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress";
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", windowsHide: true, timeout: 5_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          startAppsCache = [];
          resolve([]);
          return;
        }
        try {
          const parsed: unknown = JSON.parse(stdout.trim() || "[]");
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          startAppsCache = rows.flatMap((row) => {
            if (!row || typeof row !== "object") return [];
            const record = row as Record<string, unknown>;
            const name = typeof record.Name === "string" ? record.Name : "";
            const appId =
              typeof record.AppID === "string"
                ? record.AppID
                : typeof record.AppId === "string"
                  ? record.AppId
                  : "";
            return name && appId ? [{ name, appId }] : [];
          });
        } catch {
          startAppsCache = [];
        }
        resolve(startAppsCache);
      },
    );
  });
}

/**
 * Fallback for packaged apps (Settings, Calculator, Store apps) that have no
 * classic `.lnk` under the Start Menu folders. `Get-StartApps` also covers
 * ordinary desktop apps, so this works for any installed application.
 */
async function resolveStartMenuAppId(target: string): Promise<string | undefined> {
  if (process.platform !== "win32") return undefined;
  const tokens = launchMatchTokens(target);
  if (tokens.length === 0) return undefined;
  const apps = await queryStartApps();
  let best: { appId: string; score: number; length: number } | undefined;
  for (const app of apps) {
    const score = shortcutStemScore(app.name, tokens);
    if (score === 0) continue;
    const candidate = { appId: app.appId, score, length: app.name.length };
    if (
      !best
      || score > best.score
      || (score === best.score && candidate.length < best.length)
    ) {
      best = candidate;
    }
  }
  return best?.appId;
}

function spawnDetached(command: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * Open a URL, file, or application through the operating system's default
 * handler. The process is detached so it outlives the Computer tool call.
 */
export async function launchComputerTarget(target: string): Promise<void> {
  const trimmed = target.trim();
  if (!trimmed) throw new Error("launch target is empty");

  if (process.platform === "win32") {
    if (existsSync(trimmed)) {
      const ext = extname(trimmed).toLowerCase();
      if (ext === ".exe" || ext === ".com") {
        await spawnDetached(trimmed, []);
        return;
      }
      await spawnDetached("explorer.exe", [trimmed]);
      return;
    }

    if (isUrlLikeTarget(trimmed)) {
      // cmd expands `%` inside URLs; double it so percent-encoded URLs survive.
      await spawnDetached(process.env.ComSpec || "cmd.exe", [
        "/d",
        "/s",
        "/c",
        "start",
        "",
        trimmed.replace(/%/g, "%%"),
      ]);
      return;
    }

    const shortcut = resolveWindowsShortcut(trimmed);
    if (shortcut) {
      await spawnDetached("explorer.exe", [shortcut]);
      return;
    }

    const appId = await resolveStartMenuAppId(trimmed);
    if (appId) {
      await spawnDetached("explorer.exe", [`shell:AppsFolder\\${appId}`]);
      return;
    }
  }

  const command =
    process.platform === "win32"
      ? process.env.ComSpec || "cmd.exe"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  const args =
    process.platform === "win32"
      ? ["/d", "/s", "/c", "start", "", trimmed.replace(/%/g, "%%")]
      : [trimmed];
  await spawnDetached(command, args);
}