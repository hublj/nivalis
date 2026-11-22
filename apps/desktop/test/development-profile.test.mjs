import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { register } from "node:module";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readMainModule } from "./helpers/source-contracts.mjs";

const here = dirname(fileURLToPath(import.meta.url));

register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const {
  applyDevelopmentUserData,
  DEVELOPMENT_DATA_DIR_NAME,
  DEVELOPMENT_INSTALLATION_NAME,
  INSTALLATION_DATA_DIR_NAME,
  LEGACY_DEVELOPMENT_DATA_DIR_NAME,
  LEGACY_INSTALLATION_DATA_DIR_NAME,
  legacyDataDir,
  resolveDataDir,
} = await import("../electron/main/data-paths.ts");
const { moveLegacyDataDir, rewriteLegacyDataRoot, seedLegacyAgentConfig } =
  await import("../electron/main/storage/legacy-data-root.ts");

const indexSource = await readMainModule("index.ts");
const installationSource = await readMainModule("installation.ts");
const entrySource = await readMainModule("entry.ts");

test("a development build owns a different data directory than the shipped app", () => {
  const home = join(tmpdir(), "pi-desktop-profile-home");

  assert.equal(
    resolveDataDir({ override: undefined, development: false, home }),
    join(home, INSTALLATION_DATA_DIR_NAME),
  );
  assert.equal(
    resolveDataDir({ override: undefined, development: true, home }),
    join(home, DEVELOPMENT_DATA_DIR_NAME),
  );

  // The shipped profile is the product's own hidden directory, and the
  // development split only changes the suffix.
  assert.equal(INSTALLATION_DATA_DIR_NAME, ".xueer");
  assert.equal(DEVELOPMENT_DATA_DIR_NAME, ".xueer-dev");
  assert.equal(DEVELOPMENT_INSTALLATION_NAME, "雪儿 Dev");
});

test("the pre-rename profile is remembered for a one-time move", () => {
  const home = join(tmpdir(), "xueer-profile-home");
  assert.equal(
    legacyDataDir(false, home),
    join(home, LEGACY_INSTALLATION_DATA_DIR_NAME),
  );
  assert.equal(
    legacyDataDir(true, home),
    join(home, LEGACY_DEVELOPMENT_DATA_DIR_NAME),
  );
  assert.equal(LEGACY_INSTALLATION_DATA_DIR_NAME, ".pi-desktop");
});

test("an upgraded profile repoints only the legacy default root", () => {
  const home = join(tmpdir(), "xueer-profile-home");
  const legacy = join(home, LEGACY_INSTALLATION_DATA_DIR_NAME);
  const target = join(home, INSTALLATION_DATA_DIR_NAME);
  const browser = join(home, "browser");
  const preferences = { version: 1, roots: { data: legacy, browser }, backups: [] };

  assert.deepEqual(rewriteLegacyDataRoot(preferences, legacy, target)?.roots, {
    data: target,
    browser,
  });
  // An explicitly chosen root is a user decision and must not be rewritten.
  const custom = { ...preferences, roots: { data: join(home, "chosen"), browser } };
  assert.equal(rewriteLegacyDataRoot(custom, legacy, target), undefined);
});

test("the legacy profile is moved into place exactly once", () => {
  const root = join(tmpdir(), `xueer-move-${Date.now()}`);
  const legacy = join(root, ".pi-desktop");
  const target = join(root, ".xueer");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "pi.sqlite"), "db");

  moveLegacyDataDir(target, legacy);
  assert.equal(existsSync(legacy), false);
  assert.equal(readFileSync(join(target, "pi.sqlite"), "utf8"), "db");

  // A profile that already exists wins; the legacy copy is left alone.
  const secondLegacy = join(root, ".pi-desktop-dev");
  mkdirSync(secondLegacy, { recursive: true });
  writeFileSync(join(secondLegacy, "old.sqlite"), "old");
  moveLegacyDataDir(target, secondLegacy);
  assert.equal(existsSync(join(secondLegacy, "old.sqlite")), true);
  rmSync(root, { recursive: true, force: true });
});

test("agent config is seeded from the pi CLI tree without moving it", () => {
  const home = join(tmpdir(), `xueer-seed-${Date.now()}`);
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  mkdirSync(join(home, ".pi", "modes", "goal"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "SYSTEM.md"), "persona");
  writeFileSync(join(home, ".pi", "modes", "goal", "mode.md"), "mode");

  seedLegacyAgentConfig(home);
  assert.equal(readFileSync(join(home, ".xueer", "agent", "SYSTEM.md"), "utf8"), "persona");
  assert.equal(readFileSync(join(home, ".xueer", "modes", "goal", "mode.md"), "utf8"), "mode");
  // Copying, not moving, keeps a standalone pi CLI working.
  assert.equal(existsSync(join(home, ".pi", "agent", "SYSTEM.md")), true);
  rmSync(home, { recursive: true, force: true });
});

test("XUEER_DATA_DIR still overrides either profile", () => {
  const home = join(tmpdir(), "pi-desktop-profile-home");
  const override = join(tmpdir(), "pi-desktop-explicit-profile");

  for (const development of [false, true]) {
    assert.equal(
      resolveDataDir({ override, development, home }),
      override,
    );
  }

  // Every call site this replaced treated a blank value as unset, which is what
  // keeps `PI_DESKTOP_DATA_DIR=` from naming a relative directory.
  assert.equal(
    resolveDataDir({ override: "   ", development: true, home }),
    join(home, DEVELOPMENT_DATA_DIR_NAME),
  );
});

test("an explicit data directory reaches the child processes as an absolute path", () => {
  // host-core and the plugin host read the value as an environment variable
  // from a different working directory, so a relative override would resolve to
  // two different trees.
  const relative = join("pi-desktop-relative-profile");
  assert.equal(
    resolveDataDir({
      override: relative,
      development: false,
      home: join(tmpdir(), "pi-desktop-profile-home"),
    }),
    resolve(relative),
  );
});

test("applyDevelopmentUserData sets userData unless --user-data-dir is set", () => {
  const calls = [];
  const app = {
    commandLine: { hasSwitch: () => false },
    getPath: () => "/tmp/appData",
    setPath: (name, path) => calls.push([name, path]),
  };
  applyDevelopmentUserData(app, true);
  assert.deepEqual(calls, [
    ["userData", join("/tmp/appData", DEVELOPMENT_INSTALLATION_NAME)],
  ]);
  calls.length = 0;
  applyDevelopmentUserData(app, false);
  assert.equal(calls.length, 0);
  applyDevelopmentUserData(
    { ...app, commandLine: { hasSwitch: (name) => name === "user-data-dir" } },
    true,
  );
  assert.equal(calls.length, 0);
});

test("a development build takes its own userData before the single-instance lock", async () => {
  // The lock lives under `userData`, so the profile has to be applied before
  // Electron asks for it; otherwise a running packaged app refuses the lock and
  // `pnpm dev` quits on arrival.
  const pathsSource = await readMainModule("data-paths.ts");
  const apply = installationSource.indexOf("applyDevelopmentUserData(app, isDevelopmentBuild)");
  const setName = installationSource.indexOf("app.setName(APP_NAME)");
  const lock = installationSource.indexOf("app.requestSingleInstanceLock()");

  assert.ok(apply > 0, "main must give the development build its own userData");
  assert.ok(lock > 0, "main must request the single-instance lock");
  assert.ok(setName > 0 && setName < apply);
  assert.ok(apply < lock);

  // An explicit `--user-data-dir` wins. The E2E harnesses point a build at a
  // throwaway profile with that switch, so overriding it would run their
  // assertions against the developer's own state instead.
  assert.match(
    pathsSource,
    /if \(development && !app\.commandLine\.hasSwitch\("user-data-dir"\)\) \{/,
  );
  assert.match(
    pathsSource,
    /app\.setPath\(\s*"userData",\s*join\(app\.getPath\("appData"\), DEVELOPMENT_INSTALLATION_NAME\)/,
  );

  // The two profiles are told apart by the same verdict everywhere, and it is
  // reached before the name the lock path derives from.
  const development = installationSource.search(
    /const isDevelopmentBuild =\s*\n?\s*process\.env\.XUEER_DEV === "1" \|\| process\.env\.PI_DESKTOP_DEV === "1" \|\| !app\.isPackaged;/,
  );
  assert.ok(development > 0 && development < apply);
});

test("main resolves one data directory and publishes it to everything below", () => {
  assert.match(installationSource, /const defaultDataDir = desktopDataDir\(isDevelopmentBuild\);/);
  assert.match(
    entrySource,
    /prepareStorage\(defaultDataDir, !singleInstanceRequired, legacyDefaultDataDir\)/,
  );
  assert.match(indexSource, /const storage = getStorageBootstrap\(\);/);
  assert.match(indexSource, /const dataDir = storage\.preferences\.roots\.data;/);
  // The plugin runtime resolves this root from the environment rather than
  // taking it as a parameter, so the resolved value has to be the one it reads.
  assert.match(indexSource, /process\.env\.XUEER_DATA_DIR = dataDir;/);
  assert.doesNotMatch(indexSource, /join\(homedir\(\), "\.pi-desktop"\)/);

  // Publishing happens after the lock verdict, which reads the same variable:
  // moving the write above `singleInstanceRequired` would make every launch
  // look like it had been given an explicit data directory and skip the lock.
  const lockVerdict = installationSource.indexOf(
    "const singleInstanceRequired = !dataDirOverride;",
  );
  assert.ok(lockVerdict > 0);
  assert.doesNotMatch(installationSource, /process\.env\.PI_DESKTOP_DATA_DIR = dataDir;/);
  assert.match(entrySource, /from ["']\.\/installation["']/);
  assert.match(entrySource, /\.then\([\s\S]*?import\(["']\.\/index["']\)/);
});

test("downstream data directories follow the profile instead of the shipped default", async () => {
  const runtimeSource = await readMainModule("plugin-runtime.ts");
  assert.match(runtimeSource, /const root = desktopDataDir\(\);/);
  assert.doesNotMatch(runtimeSource, /join\(homedir\(\), "\.pi-desktop"\)/);

  // The plugin services already receive the resolved directory; the scratch
  // root was the one place that re-derived it.
  const servicesSource = await readMainModule("services/plugin-services.ts");
  assert.match(servicesSource, /return join\(dataDir, "scratch", sessionId\);/);
  assert.doesNotMatch(servicesSource, /join\(homedir\(\), "\.pi-desktop"\)/);
});
