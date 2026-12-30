import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { BundleInfo } from "./bundles.ts";
import type { CaptureOptions } from "./target.ts";

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const OK = "ok";

export interface CaptureMeta {
  bundle: BundleInfo;
  /** What two captures must share to be compared, such as the version of the app. */
  setup: Record<string, string>;
  capturedAt: string;
  /** The keys of a capture of every scene. */
  expected: string[];
  scenes: Record<string, string>;
}

export async function readMeta(dir: string): Promise<CaptureMeta | undefined> {
  return readFile(join(dir, "meta.json"), "utf8").then(
    (text) => JSON.parse(text) as CaptureMeta,
    () => undefined,
  );
}

export function selectGroups(
  all: readonly string[],
  chosen: readonly string[] | undefined,
): readonly string[] {
  const unknown = (chosen ?? []).filter((id) => !all.includes(id));
  if (unknown.length > 0)
    throw new Error(
      `no scene group ${unknown.join(", ")}; the groups are ${all.join(", ")}`,
    );
  return chosen ?? all;
}

export interface CaptureFolder {
  file: (key: string, extension: "json" | "png") => string;
  captured: (key: string) => void;
  /** Records the scenes that a failure kept from their state, and gives a line for each. */
  missed: (keys: readonly string[], error: unknown) => string[];
  finish: () => Promise<void>;
}

/** Opens the folder of a capture. A capture of some `keys` keeps the other scenes of the folder. */
export async function openCaptureFolder(
  { out, bundle, groups, themes, say }: CaptureOptions,
  {
    setup,
    expected,
    keys,
  }: Pick<CaptureMeta, "setup" | "expected"> & { keys: readonly string[] },
): Promise<CaptureFolder> {
  const file: CaptureFolder["file"] = (key, extension) =>
    join(out, `${key}.${extension}`);
  const before = groups || themes ? await readMeta(out) : undefined;
  const scenes = before?.scenes ?? {};
  if (before) {
    if (
      before.bundle.label !== bundle.label ||
      before.bundle.builtAt !== bundle.builtAt ||
      JSON.stringify(before.setup) !== JSON.stringify(setup)
    )
      throw new Error(
        `${out} holds a capture of bundle ${before.bundle.label} built ${before.bundle.builtAt} on ${JSON.stringify(before.setup)}; a partial capture adds to the same bundle and setup only. Capture every scene, or name another --out.`,
      );
    for (const key of keys) {
      delete scenes[key];
      for (const extension of ["json", "png"] as const)
        await rm(file(key, extension), { force: true });
    }
  } else {
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
  }
  return {
    file,
    captured: (key) => {
      scenes[key] = OK;
      say(`  captured ${key}`);
    },
    missed: (missing, error) => {
      const message = (error as Error).message.split("\n")[0]!;
      say(`  FAILED ${missing.join(", ")}: ${message}`);
      for (const key of missing) scenes[key] = `not reached: ${message}`;
      return missing.map((key) => `${key}: ${message}`);
    },
    finish: async () => {
      const meta: CaptureMeta = {
        bundle,
        setup,
        capturedAt: Temporal.Now.instant().toString(),
        expected: [...expected],
        scenes,
      };
      await writeFile(join(out, "meta.json"), JSON.stringify(meta, null, 2));
    },
  };
}
