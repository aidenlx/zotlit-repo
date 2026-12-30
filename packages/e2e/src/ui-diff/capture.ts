import { writeFile } from "node:fs/promises";

import { reportDesktopProgress } from "@zotlit/scripts/desktop-slot";

import type { CaptureFolder, Theme } from "./capture-folder.ts";
import { openCaptureFolder, selectGroups, THEMES } from "./capture-folder.ts";
import { Driver } from "./driver.ts";
import type { FixtureIdentity } from "./fixture.ts";
import type { Running } from "./instance.ts";
import { CLOCK, WINDOW } from "./paths.ts";
import type { SceneGroup } from "./scenes.ts";
import { HARNESS_FILES, reset, SCENES } from "./scenes.ts";
import type { CaptureOptions } from "./target.ts";

const keysOf = (groups: readonly SceneGroup[], themes: readonly Theme[]) =>
  groups.flatMap((group) =>
    themes.flatMap((theme) =>
      Object.keys(group.captures).map((name) => `${group.id}.${name}.${theme}`),
    ),
  );

export async function captureScenes(
  run: Running,
  fixture: FixtureIdentity,
  options: CaptureOptions,
): Promise<string[]> {
  const chosen = selectGroups(
    SCENES.map((group) => group.id),
    options.groups,
  );
  const groups = SCENES.filter((group) => chosen.includes(group.id));
  const themes = options.themes ?? THEMES;
  const driver = new Driver(run);
  await driver.inject();
  const folder = await openCaptureFolder(options, {
    setup: {
      "Obsidian version": await driver.ev<string>(
        "require('@electron/remote').app.getVersion()",
      ),
      window: JSON.stringify(WINDOW),
      language: String(
        await driver.ev<string | null>("localStorage.getItem('language')"),
      ),
      clock: CLOCK,
      "Fixture database": fixture.sqliteSha256,
      "Fixture cases": `${fixture.scopeCase}/${fixture.vaultCase}`,
    },
    allKeys: keysOf(SCENES, THEMES),
    keys: keysOf(groups, themes),
  });
  for (const [name, body] of Object.entries(HARNESS_FILES))
    await driver.js(
      `if (!app.vault.getFileByPath(${JSON.stringify(name)})) await app.vault.create(${JSON.stringify(name)}, ${JSON.stringify(body)}); return 1`,
    );
  await driver.js(
    "window.__uiDiffLayout = JSON.stringify(app.workspace.getLayout()); return 1",
  );
  const failures: string[] = [];
  for (const theme of themes) {
    await driver.setTheme(theme);
    for (const group of groups) {
      reportDesktopProgress(`ui-diff: ${group.id} ${theme}`);
      failures.push(...(await runGroup(driver, { group, theme, folder })));
    }
  }
  await folder.finish();
  return failures;
}

async function runGroup(
  driver: Driver,
  {
    group,
    theme,
    folder,
  }: { group: SceneGroup; theme: Theme; folder: CaptureFolder },
): Promise<string[]> {
  const taken = new Set<string>();
  const cap = async (name: string, park = true) => {
    if (!(name in group.captures))
      throw new Error(`undeclared capture ${group.id}.${name}`);
    if (park) await driver.park();
    await driver.settle(250);
    const dump = await driver.dump();
    const png = await driver.screenshot();
    const key = `${group.id}.${name}.${theme}`;
    await writeFile(folder.file(key, "png"), png);
    await writeFile(
      folder.file(key, "json"),
      JSON.stringify({
        scene: `${group.id}.${name}`,
        theme,
        props: await driver.ev("__u.PROPS"),
        ...dump,
      }),
    );
    taken.add(name);
    folder.captured(key);
  };
  try {
    await reset(driver);
    await driver.markBody();
    await group.run(driver, cap);
  } catch (error) {
    return folder.recordFailure(
      Object.keys(group.captures)
        .filter((name) => !taken.has(name))
        .map((name) => `${group.id}.${name}.${theme}`),
      error,
    );
  }
  return [];
}
