import { globSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const services = import.meta.dirname;
const packages = join(services, "../../../../packages");

// A folder here named after a feature package holds the tests across features.
const featureFolders = globSync("*/", { cwd: services })
  .map((folder) => folder.replace(/\/$/, ""))
  .filter(
    (name) =>
      globSync(`${name}/src/*/feature.ts`, { cwd: packages }).length > 0,
  );

it("finds the folders named after a feature package", () => {
  expect(featureFolders).toContain("citations");
});

it("holds only tests and their fixtures in the folders of feature packages", () => {
  const production = featureFolders.flatMap((folder) =>
    globSync(`${folder}/**/*.{ts,tsx,js,css}`, {
      cwd: services,
      exclude: ["**/*.test.{ts,tsx}", "**/__fixtures__/**"],
    }),
  );
  expect(
    production,
    "Production code of a feature lives in its package, packages/<feature>/src; this folder holds only tests across feature packages",
  ).toEqual([]);
});
