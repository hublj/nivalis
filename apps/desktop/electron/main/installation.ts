import { app } from "electron";
import { homedir } from "node:os";
import { APP_ID, APP_NAME } from "@xueer/shared";
import { applyDevelopmentUserData, desktopDataDir, legacyDataDir } from "./data-paths";
import { ignoreBrokenStdio } from "./logger";
import { installMainProcessErrorHandlers } from "./main-process-errors";
import { moveLegacyDataDir, seedLegacyAgentConfig } from "./storage/legacy-data-root";

// Complete identity and locking synchronously, before the ready promise or any writer.
ignoreBrokenStdio();
installMainProcessErrorHandlers();
export const isDevelopmentBuild =
  process.env.XUEER_DEV === "1" || process.env.PI_DESKTOP_DEV === "1" || !app.isPackaged;
app.setName(APP_NAME);
applyDevelopmentUserData(app, isDevelopmentBuild);
if (process.platform === "win32") app.setAppUserModelId(APP_ID);

// A managed restart inherits the root published for children, not an explicit profile override.
if (process.argv.includes("--pi-managed-storage")) {
  delete process.env.XUEER_DATA_DIR;
  delete process.env.PI_DESKTOP_DATA_DIR;
}
export const dataDirOverride = process.env.XUEER_DATA_DIR ?? process.env.PI_DESKTOP_DATA_DIR;
export const singleInstanceRequired = !dataDirOverride;
export const hasSingleInstanceLock = singleInstanceRequired ? app.requestSingleInstanceLock() : true;
export const defaultDataDir = desktopDataDir(isDevelopmentBuild);
export const legacyDefaultDataDir = legacyDataDir(isDevelopmentBuild);
if (!hasSingleInstanceLock) app.quit();

// Moving the profile before any reader sees it keeps the upgrade transparent:
// the database, secrets, and plugin data arrived with the directory.
if (!dataDirOverride) {
  moveLegacyDataDir(defaultDataDir, legacyDefaultDataDir);
  seedLegacyAgentConfig(homedir());
}

// Preserve the existing Chromium accessibility crash workaround before ready.
app.commandLine.appendSwitch("disable-renderer-accessibility");
