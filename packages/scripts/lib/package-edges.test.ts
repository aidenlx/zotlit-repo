import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { WorkspacePackage } from "./package-edges.ts";
import { packageEdgeErrors, readWorkspacePackages } from "./package-edges.ts";

const pkg = (
  name: string,
  dependencies: string[] = [],
  feature = false,
): WorkspacePackage => ({
  name,
  dir: `packages/${name.replace("@zotlit/", "")}`,
  dependencies,
  feature,
});

const errorsOf = (from: WorkspacePackage, ...others: WorkspacePackage[]) =>
  packageEdgeErrors([from, ...others]);

describe("packageEdgeErrors", () => {
  const notes = pkg("@zotlit/notes", [], true);
  const libraryView = pkg("@zotlit/library-view", [], true);
  const shared = pkg("@zotlit/shared");
  const config = pkg("@zotlit/config");

  it("refuses a feature dependency of the annotations, in any field, and keeps the others", () => {
    expect(
      errorsOf(pkg("@zotlit/annotations", ["@zotlit/notes"]), notes),
    ).toEqual([
      expect.stringMatching(
        /^packages\/annotations\/package\.json names @zotlit\/notes\. The annotations feature imports no other feature/,
      ),
    ]);
    expect(
      errorsOf(pkg("@zotlit/annotations", ["@zotlit/shared"]), shared),
    ).toEqual([]);
  });

  it("lets only the host and the e2e journeys depend on the Library View", () => {
    for (const host of ["@zotlit/obsidian", "@zotlit/e2e"])
      expect(
        errorsOf(pkg(host, ["@zotlit/library-view"]), libraryView),
      ).toEqual([]);
    expect(
      errorsOf(pkg("@zotlit/account", ["@zotlit/library-view"]), libraryView),
    ).toEqual([expect.stringContaining("Only the host (@zotlit/obsidian)")]);
  });

  it("lets @zotlit/zotero-compat depend on @zotlit/config alone", () => {
    expect(
      errorsOf(pkg("@zotlit/zotero-compat", ["@zotlit/config"]), config),
    ).toEqual([]);
    expect(
      errorsOf(pkg("@zotlit/zotero-compat", ["@zotlit/shared"]), shared),
    ).toEqual([expect.stringContaining("standalone record")]);
  });

  it("refuses the notes feature as a dependency of the citations", () => {
    expect(
      errorsOf(pkg("@zotlit/citations", ["@zotlit/notes"], true), notes),
    ).toEqual([
      expect.stringContaining(
        "CitationTemplate, CitekeyNoteActions and ProfileStyles",
      ),
    ]);
  });
});

describe("readWorkspacePackages", () => {
  const packages = readWorkspacePackages(join(import.meta.dirname, "../../.."));
  const named = (name: string) => packages.find((each) => each.name === name);

  it("reads the workspace dependencies of each field and marks the feature packages", () => {
    expect(named("@zotlit/annotations")).toMatchObject({
      dir: "packages/annotations",
      feature: true,
    });
    expect(named("@zotlit/annotations")?.dependencies).toEqual(
      expect.arrayContaining(["@zotlit/shared", "@zotlit/pdf-reader"]),
    );
    expect(named("@zotlit/zotero-compat")).toMatchObject({
      feature: false,
      dependencies: ["@zotlit/config"],
    });
    expect(named("@zotlit/plugin-shell")?.feature).toBe(false);
    expect(named("@zotlit/library-view")?.dependencies).not.toContain("effect");
  });

  it("finds no refused edge in the workspace", () => {
    expect(packageEdgeErrors(packages)).toEqual([]);
  });
});

describe("readWorkspacePackages on an alias or a path", () => {
  it("reads the workspace package that a workspace: alias or a link: path names", async () => {
    const root = await mkdtemp(join(tmpdir(), "zt-package-edges-"));
    afterAll(() => rm(root, { recursive: true, force: true }));
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    const manifest = async (dir: string, value: object) => {
      await mkdir(join(root, "packages", dir), { recursive: true });
      await writeFile(
        join(root, "packages", dir, "package.json"),
        JSON.stringify(value),
      );
    };
    await manifest("annotations", {
      name: "@zotlit/annotations",
      dependencies: {
        notes: "workspace:@zotlit/notes@*",
        "@zotlit/plugin-shell": "workspace:*",
      },
      devDependencies: { views: "link:../query-views" },
    });
    await manifest("notes", { name: "@zotlit/notes" });
    await manifest("query-views", { name: "@zotlit/query-views" });
    await manifest("plugin-shell", { name: "@zotlit/plugin-shell" });
    const packages = readWorkspacePackages(root);
    expect(
      packages.find(({ name }) => name === "@zotlit/annotations")?.dependencies,
    ).toEqual(["@zotlit/notes", "@zotlit/plugin-shell", "@zotlit/query-views"]);
  });
});
