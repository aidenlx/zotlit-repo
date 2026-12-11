import { describe, expect, it } from "vitest";

import beta from "./__fixtures__/site-manifest/beta.json" with { type: "json" };
import ir from "./__fixtures__/site-manifest/ir.json" with { type: "json" };
import vocabulary from "./__fixtures__/site-manifest/query.schema.json" with { type: "json" };
import type {
  ManifestSource,
  ProductNames,
  SiteManifest,
} from "./site-check.ts";
import {
  BETA_MANIFEST_URL,
  checkSite,
  decodeSiteManifest,
  previewManifestUrl,
  queryFunctionNames,
  templateFieldNames,
} from "./site-check.ts";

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
  url: previewManifestUrl("feat/x"),
  manifest: { ...manifest, contentDigest },
  line: { url: BETA_MANIFEST_URL, manifest },
});

const check = (overrides: Partial<Parameters<typeof checkSite>[0]> = {}) =>
  checkSite({
    branch: "feat/x",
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
});

describe("decodeSiteManifest", () => {
  it("names the URL and the field of a manifest that it cannot read", () => {
    const { contentDigest: _, ...partial } = manifest;
    expect(() => decodeSiteManifest(partial, "https://example.test/m")).toThrow(
      /https:\/\/example\.test\/m is not a site manifest[\s\S]*contentDigest/,
    );
  });
});

describe("previewManifestUrl", () => {
  it("reads the Preview at the slug of the branch", () => {
    expect(previewManifestUrl("feat/Workers_Builds")).toBe(
      "https://feat-workers-builds-zotlit-docs-beta.aiden-lx.workers.dev/site-manifest.json",
    );
  });
});

describe("checkSite", () => {
  it("passes a head that provides each name of the manifest", () => {
    expect(check()).toEqual([]);
  });

  it("names a message key that the head renamed", () => {
    const head = provides(manifest);
    const messages = new Set(head.messages);
    messages.delete("annot_history_changed_in_zotero");
    messages.add("annot_history_changed_in_zotero_app");
    expect(check({ head: { ...head, messages } })).toEqual([
      expect.stringContaining(
        "reads the message key annot_history_changed_in_zotero, and the head has no such name in messages/*.json",
      ),
    ]);
  });

  it("fails a change of interface files with no paired content change and no 网站 section", () => {
    const failures = check({ interfaceFiles: ["messages/en.json"] });
    expect(failures).toEqual([
      expect.stringMatching(/no paired site branch[\s\S]*messages\/en\.json/),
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
    expect(
      check({ pluginVersion: { base: "2.3.0-beta.0", head: "2.3.0-beta.1" } }),
    ).toEqual([]);
  });
});
