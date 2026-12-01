import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { reportDesktopProgress } from "@zotlit/scripts/desktop-slot";

import type { BundleInfo } from "./bundles.ts";
import { Driver } from "./driver.ts";
import type { FixtureIdentity } from "./fixture.ts";
import type { Running } from "./instance.ts";
import { CLOCK, WINDOW } from "./paths.ts";
import type { SceneGroup } from "./scenes.ts";
import { HARNESS_FILES, reset, SCENES } from "./scenes.ts";

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export interface CaptureMeta {
  bundle: BundleInfo;
  obsidian: string;
  window: typeof WINDOW;
  language: string | null;
  clock: string;
  fixture: FixtureIdentity;
  capturedAt: string;
  scenes: Record<string, string>;
}

export const OK = "ok";

export function expectedScenes(): string[] {
  return SCENES.flatMap((group) =>
    THEMES.flatMap((theme) =>
      Object.keys(group.captures).map((name) => `${group.id}.${name}.${theme}`),
    ),
  );
}

export async function readMeta(dir: string): Promise<CaptureMeta | undefined> {
  return readFile(join(dir, "meta.json"), "utf8").then(
    (text) => JSON.parse(text) as CaptureMeta,
    () => undefined,
  );
}

export interface CaptureOptions {
  out: string;
  bundle: BundleInfo;
  fixture: FixtureIdentity;
  groups?: readonly string[];
  themes?: readonly Theme[];
  say: (message: string) => void;
}

function selected(options: CaptureOptions) {
  const unknown = (options.groups ?? []).filter(
    (id) => !SCENES.some((group) => group.id === id),
  );
  if (unknown.length > 0)
    throw new Error(
      `no scene group ${unknown.join(", ")}; the groups are ${SCENES.map((group) => group.id).join(", ")}`,
    );
  return {
    groups: SCENES.filter(
      (group) => !options.groups || options.groups.includes(group.id),
    ),
    themes: options.themes ?? THEMES,
  };
}

async function prepareOut(
  options: CaptureOptions,
  groups: readonly SceneGroup[],
  themes: readonly Theme[],
): Promise<Record<string, string>> {
  const partial = Boolean(options.groups || options.themes);
  const before = partial ? await readMeta(options.out) : undefined;
  if (!before) {
    await rm(options.out, { recursive: true, force: true });
    await mkdir(options.out, { recursive: true });
    return {};
  }
  if (
    before.bundle.label !== options.bundle.label ||
    before.bundle.builtAt !== options.bundle.builtAt ||
    before.fixture.sqliteSha256 !== options.fixture.sqliteSha256
  )
    throw new Error(
      `${options.out} holds a capture of bundle ${before.bundle.label} built ${before.bundle.builtAt} on Fixture ${before.fixture.sqliteSha256}; a partial capture adds to the same bundle and Fixture only. Capture every scene, or name another --out.`,
    );
  for (const group of groups)
    for (const theme of themes)
      for (const name of Object.keys(group.captures)) {
        const key = `${group.id}.${name}.${theme}`;
        delete before.scenes[key];
        for (const ext of [".json", ".png"])
          await rm(join(options.out, key + ext), { force: true });
      }
  return before.scenes;
}

export async function captureScenes(
  run: Running,
  options: CaptureOptions,
): Promise<string[]> {
  const { groups, themes } = selected(options);
  const scenes = await prepareOut(options, groups, themes);
  const driver = new Driver(run);
  await driver.inject();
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
      failures.push(
        ...(await runGroup(driver, { group, theme, scenes }, options)),
      );
    }
  }
  const meta: CaptureMeta = {
    bundle: options.bundle,
    obsidian: await driver.ev<string>(
      "require('@electron/remote').app.getVersion()",
    ),
    window: WINDOW,
    language: await driver.ev<string | null>(
      "localStorage.getItem('language')",
    ),
    clock: CLOCK,
    fixture: options.fixture,
    capturedAt: Temporal.Now.instant().toString(),
    scenes,
  };
  await writeFile(
    join(options.out, "meta.json"),
    JSON.stringify(meta, null, 2),
  );
  return failures;
}

async function runGroup(
  driver: Driver,
  {
    group,
    theme,
    scenes,
  }: { group: SceneGroup; theme: Theme; scenes: Record<string, string> },
  options: CaptureOptions,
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
    await writeFile(join(options.out, `${key}.png`), png);
    await writeFile(
      join(options.out, `${key}.json`),
      JSON.stringify({
        scene: `${group.id}.${name}`,
        theme,
        props: await driver.ev("__u.PROPS"),
        ...dump,
      }),
    );
    taken.add(name);
    scenes[key] = OK;
    options.say(`  captured ${key}`);
  };
  try {
    await reset(driver);
    await driver.markBody();
    await group.run(driver, cap);
  } catch (error) {
    const message = (error as Error).message.split("\n")[0]!;
    options.say(`  FAILED ${group.id}.${theme}: ${message}`);
    const missed = Object.keys(group.captures).filter(
      (name) => !taken.has(name),
    );
    for (const name of missed)
      scenes[`${group.id}.${name}.${theme}`] = `not reached: ${message}`;
    return missed.map((name) => `${group.id}.${name}.${theme}: ${message}`);
  }
  return [];
}
