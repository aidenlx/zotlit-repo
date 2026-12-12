import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const packages = join(import.meta.dirname, "../../../../../packages");
const NOT_SOURCE = [
  "**/*.test.{ts,tsx}",
  "**/__fixtures__/**",
  "**/__mocks__/**",
];

const sliceOf = (value: unknown): object | undefined =>
  typeof value === "object" &&
  value !== null &&
  "entries" in value &&
  "defaults" in value &&
  typeof value.defaults === "object" &&
  value.defaults !== null
    ? value.defaults
    : undefined;

// Each settings key of the notes feature, from the slices that its modules export.
const sliceModules = globSync("src/**/*.{ts,tsx}", {
  cwd: join(packages, "notes"),
  exclude: NOT_SOURCE,
}).filter((file) =>
  readFileSync(join(packages, "notes", file), "utf8").includes(
    "settingsSlice(",
  ),
);
const notesKeys = (
  await Promise.all(
    sliceModules.map(async (file) =>
      Object.values(
        (await import(join(packages, "notes", file))) as Record<
          string,
          unknown
        >,
      ),
    ),
  )
)
  .flat()
  .flatMap((value) => Object.keys(sliceOf(value) ?? {}));

it("reads the settings keys of the notes feature", () => {
  expect(notesKeys).toEqual(
    expect.arrayContaining([
      "note.default-profile",
      "note.import-highlight-mappings",
      "note.template-conversion-pending",
    ]),
  );
});

it("names no settings key of the notes feature in the citations package", () => {
  const files = globSync("src/**/*", {
    cwd: join(packages, "citations"),
    withFileTypes: true,
  }).filter((entry) => entry.isFile());
  const named = files.flatMap((entry) => {
    const text = readFileSync(join(entry.parentPath, entry.name), "utf8");
    return notesKeys
      .filter((key) =>
        [`"${key}"`, `'${key}'`, `\`${key}\``].some((quoted) =>
          text.includes(quoted),
        ),
      )
      .map(
        (key) =>
          `${join(entry.parentPath, entry.name).slice(packages.length + 1)}: ${key}`,
      );
  });
  expect(
    named,
    "The citations reach the notes feature only through the ports CitationTemplate, CitekeyNoteActions and ProfileStyles, which the host fills (docs/adr/0091-the-citations-are-one-layered-package.md). Read the value through a port member; a test that reads the Profiles stays in apps/obsidian/src/services/citations/.",
  ).toEqual([]);
});
