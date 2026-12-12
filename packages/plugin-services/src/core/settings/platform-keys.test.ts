import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import type { SettingsEntries, SettingsSlice } from "./slice.ts";

const source = join(import.meta.dirname, "../..");
const TEST_SUPPORT =
  /\.(?:test|browser-test|bench)\.tsx?$|(?:^|[\\/])__fixtures__[\\/]/u;

const isSlice = (value: unknown): value is SettingsSlice<SettingsEntries> =>
  typeof value === "object" &&
  value !== null &&
  "entries" in value &&
  "defaults" in value &&
  Object.isFrozen(value.defaults);

const modules = readdirSync(source, { recursive: true, encoding: "utf8" })
  .filter((path) => /\.tsx?$/u.test(path) && !TEST_SUPPORT.test(path))
  .filter((path) =>
    /settingsSlice|SettingsSlice/u.test(
      readFileSync(join(source, path), "utf8"),
    ),
  );
const keys = new Set<string>();
for (const path of modules) {
  const exports = (await import(join(source, path))) as Record<string, unknown>;
  for (const value of Object.values(exports))
    if (isSlice(value))
      for (const key of Object.keys(value.entries)) keys.add(key);
}

it("holds only the settings keys of the platform services", () => {
  expect(
    [...keys].toSorted(),
    "A feature adds its settings key to its own slice, beside the feature: every host carries the slices of @zotlit/plugin-services. Add a key here only for a platform service.",
  ).toEqual([
    "attachment.folder-path",
    "attachment.import",
    "citation.show-citekey-in-suggester",
    "log.level",
    "log.to-file",
    "server.enabled",
    "server.hostname",
    "server.live-update",
    "server.port",
    "zotero.auto-refresh",
    "zotero.language",
    "zotero.library-scope",
    "zotero.read-mode",
  ]);
});
