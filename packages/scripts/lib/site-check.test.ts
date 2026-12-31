import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import beta from "./__fixtures__/site-manifest/beta.json" with { type: "json" };
import ir from "./__fixtures__/site-manifest/ir.json" with { type: "json" };
import vocabulary from "./__fixtures__/site-manifest/query.schema.json" with { type: "json" };
import type { ProductNames, SiteCheckInput } from "./site-check.ts";
import {
  checkSite,
  queryFunctionNames,
  readProductNames,
  readSiteNames,
} from "./site-check.ts";
import type { ManifestSource, SiteManifest } from "./site-manifest.ts";
import { BETA_MANIFEST_URL, decodeSiteManifest } from "./site-manifest.ts";

const manifest = decodeSiteManifest(beta, BETA_MANIFEST_URL);
const line: ManifestSource = { kind: "line", url: BETA_MANIFEST_URL, manifest };

const provides = (names: SiteManifest): ProductNames => ({
  messages: new Set(names.messages),
  templateFields: new Set(names.templateFields),
  queryFunctions: new Set(names.queryFunctions),
  skills: new Set(names.skills),
});

const check = (overrides: Partial<SiteCheckInput> = {}) =>
  checkSite({
    pairBranch: "feat/x",
    source: line,
    base: provides(manifest),
    head: provides(manifest),
    pluginVersion: { base: "2.3.0-beta.0", head: "2.3.0-beta.0" },
    ...overrides,
  });

function product(files: Record<string, string>) {
  const workspace = mkdtempDisposableSync(join(tmpdir(), "zt-site-check-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(workspace.path, path)), { recursive: true });
    writeFileSync(join(workspace.path, path), text);
  }
  return workspace;
}

describe("the names of the product", () => {
  it("gives the names of the beta site manifest from the data of its product commit", async () => {
    using workspace = product({
      "packages/db/src/contract/generated/ir.json": JSON.stringify(ir),
      "packages/item-query/generated/query.schema.json":
        JSON.stringify(vocabulary),
    });
    expect(await readSiteNames(workspace.path, "Next step.")).toEqual({
      templateFields: new Set(manifest.templateFields),
      queryFunctions: new Set(manifest.queryFunctions),
    });
  });

  it("leaves out a method or a property on a type that the schema does not list", () => {
    expect(
      queryFunctionNames({
        functions: [],
        methods: [
          { on: "any", name: "isEmpty" },
          { on: "secret", name: "reveal" },
        ],
        properties: [
          { on: "list", name: "length" },
          { on: "any", name: "size" },
        ],
        types: ["list"],
      }),
    ).toEqual(["any.isEmpty()", "list.length"]);
  });
});

describe("readProductNames", () => {
  const files = {
    "project.inlang/settings.json": JSON.stringify({
      baseLocale: "en",
      locales: ["en", "zh-CN"],
    }),
    "messages/en.json": JSON.stringify({ $schema: "x", kept: "Kept" }),
    "messages/zh-CN.json": JSON.stringify({ kept: "留", gone: "去" }),
    "packages/db/src/contract/generated/ir.json": JSON.stringify({
      types: {},
      itemTypes: {},
    }),
    "packages/item-query/generated/query.schema.json": JSON.stringify({
      functions: [],
      methods: [],
      properties: [],
      types: [],
    }),
    "skills/whole/SKILL.md": "",
    "skills/whole/agents/openai.yaml": "",
    "skills/half/SKILL.md": "",
  };

  it("reads the message keys of the base locale only, and the skills with both files", async () => {
    using workspace = product(files);
    const names = await readProductNames(workspace.path, "Next step.");
    expect([...names.messages]).toEqual(["kept"]);
    expect([...names.skills]).toEqual(["whole"]);
  });

  it("names a missing product file and the next step of the caller", async () => {
    const { "packages/item-query/generated/query.schema.json": _, ...rest } =
      files;
    using workspace = product(rest);
    await expect(
      readProductNames(workspace.path, "Next step."),
    ).rejects.toThrow(/query\.schema\.json is missing\. Next step\./);
  });
});

describe("checkSite", () => {
  it("passes a merge result that provides each name of the manifest", () => {
    expect(check()).toEqual({ failures: [], notes: [] });
  });

  describe("a template field that the site reads", () => {
    const [name = "", ...left] = manifest.templateFields;
    const without = { ...provides(manifest), templateFields: new Set(left) };

    it("fails when the base provides it and the merge result does not", () => {
      expect(check({ head: without })).toEqual({
        failures: [
          expect.stringContaining(
            `reads the template field ${name}, and the merge result has no such name`,
          ),
        ],
        notes: [],
      });
    });

    it("gives a note when the base already lacks it", () => {
      expect(check({ base: without, head: without })).toEqual({
        failures: [],
        notes: [
          expect.stringContaining(
            `reads the template field ${name}, and the base already lacks it`,
          ),
        ],
      });
    });

    it("gives a note when the pair and the line read it and the base already lacks it", () => {
      const source: ManifestSource = { ...line, kind: "pair", line };
      expect(check({ source, base: without, head: without })).toEqual({
        failures: [],
        notes: [
          expect.stringContaining(
            `reads the template field ${name}, and the base already lacks it`,
          ),
        ],
      });
    });

    it("fails when only the pair reads it and neither the base nor the merge result provides it", () => {
      const source: ManifestSource = {
        ...line,
        kind: "pair",
        line: { ...line, manifest: { ...manifest, templateFields: left } },
      };
      expect(check({ source, base: without, head: without })).toEqual({
        failures: [
          expect.stringContaining(
            `The pair reads the template field ${name}, and neither the base nor the merge result has it`,
          ),
        ],
        notes: [],
      });
    });
  });

  it("fails a raised plugin version that has no changelog page", () => {
    expect(
      check({ pluginVersion: { base: "2.3.0-beta.1", head: "2.3.0-beta.2" } })
        .failures,
    ).toEqual([
      expect.stringContaining(
        "from 2.3.0-beta.1 to 2.3.0-beta.2, and the site has no changelog page for 2.3.0-beta.2",
      ),
    ]);
  });

  it.each([
    ["raised to a version with a page", "2.3.0-beta.0", "2.3.0-beta.1"],
  ])("passes a plugin version that is %s", (_, base, head) => {
    expect(check({ pluginVersion: { base, head } }).failures).toEqual([]);
  });
});
