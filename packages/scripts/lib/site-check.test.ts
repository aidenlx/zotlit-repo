import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import beta from "./__fixtures__/site-manifest/beta.json" with { type: "json" };
import ir from "./__fixtures__/site-manifest/ir.json" with { type: "json" };
import vocabulary from "./__fixtures__/site-manifest/query.schema.json" with { type: "json" };
import type { ProductNames, SiteCheckInput } from "./site-check.ts";
import {
  THEME_REGISTRY,
  checkSite,
  queryFunctionNames,
  readProductNames,
  siteInterfaceFiles,
  templateFieldNames,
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

const pair = (contentDigest: string): ManifestSource => ({
  kind: "pair",
  url: "https://feat-x-zotlit-docs-beta.aiden-lx.workers.dev/site-manifest.json",
  manifest: { ...manifest, contentDigest },
  line: { url: BETA_MANIFEST_URL, manifest },
});

const check = (overrides: Partial<SiteCheckInput> = {}) =>
  checkSite({
    pairBranch: "feat/x",
    source: line,
    head: provides(manifest),
    interfaceFiles: [],
    body: "## Why\n\nA reason.\n",
    pluginVersion: { base: "2.3.0-beta.0", head: "2.3.0-beta.0" },
    ...overrides,
  });

describe("the names of the product", () => {
  it("gives the template fields of the beta site manifest from the ir.json of its product commit", () => {
    expect(new Set(templateFieldNames(ir))).toEqual(
      new Set(manifest.templateFields),
    );
  });

  it("gives the query functions of the beta site manifest from the query schema of its product commit", () => {
    expect(new Set(queryFunctionNames(vocabulary))).toEqual(
      new Set(manifest.queryFunctions),
    );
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
  function product(files: Record<string, string>) {
    const workspace = mkdtempDisposableSync(join(tmpdir(), "zt-site-check-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(workspace.path, path)), { recursive: true });
      writeFileSync(join(workspace.path, path), text);
    }
    return workspace;
  }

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
    const names = await readProductNames(workspace.path);
    expect([...names.messages]).toEqual(["kept"]);
    expect([...names.skills]).toEqual(["whole"]);
  });

  it("names a missing product file and the next step", async () => {
    const { "packages/item-query/generated/query.schema.json": _, ...rest } =
      files;
    using workspace = product(rest);
    await expect(readProductNames(workspace.path)).rejects.toThrow(
      /query\.schema\.json is missing\. .*Merge the base branch/,
    );
  });
});

describe("checkSite", () => {
  it("passes a merge result that provides each name of the manifest", () => {
    expect(check()).toEqual([]);
  });

  it.each([
    ["messages", "message key", manifest.messages[0]],
    ["templateFields", "template field", manifest.templateFields[0]],
    ["queryFunctions", "query function", manifest.queryFunctions[0]],
    ["skills", "skill", manifest.skills[0]],
  ] as const)(
    "names a %s entry that the merge result removes",
    (key, noun, name) => {
      const head = provides(manifest);
      const left = new Set(head[key]);
      left.delete(name ?? "");
      expect(check({ head: { ...head, [key]: left } })).toEqual([
        expect.stringContaining(
          `reads the ${noun} ${name}, and the merge result has no such name`,
        ),
      ]);
    },
  );

  it("fails a change of interface files with no paired content change and no 网站 section", () => {
    const failures = check({ interfaceFiles: ["messages/en.json"] });
    expect(failures).toEqual([
      expect.stringMatching(
        /no paired site branch[\s\S]*wait for its Preview build[\s\S]*messages\/en\.json/,
      ),
    ]);
    expect(
      check({
        interfaceFiles: ["messages/en.json"],
        source: pair(manifest.contentDigest),
      }),
    ).toEqual(failures);
    expect(
      check({
        interfaceFiles: ["messages/en.json"],
        body: "## 网站\n\n<!-- Why the site needs no change. -->\n",
      }),
    ).toEqual(failures);
  });

  it("gives no pair as a next step when the pull request cannot have one", () => {
    expect(
      check({ interfaceFiles: ["messages/en.json"], pairBranch: undefined }),
    ).toEqual([expect.not.stringContaining("Push a branch")]);
  });

  it("passes a change of interface files with a 网站 section or a pair that changes the content", () => {
    expect(
      check({
        interfaceFiles: ["messages/en.json"],
        body: "## 网站\n\nThe label is new, and no page names it.\n",
      }),
    ).toEqual([]);
    expect(
      check({
        interfaceFiles: ["messages/en.json"],
        source: pair("0".repeat(64)),
      }),
    ).toEqual([]);
  });

  it("fails a raised plugin version that has no changelog page", () => {
    expect(
      check({ pluginVersion: { base: "2.3.0-beta.1", head: "2.3.0-beta.2" } }),
    ).toEqual([
      expect.stringContaining(
        "from 2.3.0-beta.1 to 2.3.0-beta.2, and the site has no changelog page for 2.3.0-beta.2",
      ),
    ]);
  });

  it.each([
    ["raised to a version with a page", "2.3.0-beta.0", "2.3.0-beta.1"],
    ["the same", "2.3.0-beta.2", "2.3.0-beta.2"],
    ["lower", "2.3.0-beta.3", "2.3.0-beta.2"],
  ])("passes a plugin version that is %s", (_, base, head) => {
    expect(check({ pluginVersion: { base, head } })).toEqual([]);
  });
});

describe("siteInterfaceFiles", () => {
  it("counts a change of the theme registry, whose names the theme-hooks reference of the site lists", () => {
    const files = siteInterfaceFiles([
      { filename: THEME_REGISTRY },
      { filename: "packages/plugin-kernel/src/brand.ts" },
    ]);
    expect(files).toEqual([THEME_REGISTRY]);
    expect(check({ interfaceFiles: files })).toEqual([
      expect.stringContaining(THEME_REGISTRY),
    ]);
  });

  it("names the registry at its path in the repository", () => {
    expect(
      existsSync(join(import.meta.dirname, "../../..", THEME_REGISTRY)),
    ).toBe(true);
  });
});
