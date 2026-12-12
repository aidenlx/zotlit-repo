import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const oxlint = join(
  dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
  "bin/oxlint",
);
const config = join(import.meta.dirname, "..", "oxlint.config.ts");
const dir = mkdtempSync(join(tmpdir(), "zotlit-zotero-rules-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const reported = [
  {
    name: "Zotero.debug",
    code: 'Zotero.debug("loaded");',
    rule: "eslint(no-restricted-properties)",
    fix: "getLogger",
  },
  {
    name: "Zotero.HTTP.request",
    code: 'void Zotero.HTTP.request("GET", url);',
    rule: "eslint(no-restricted-properties)",
    fix: "Use fetch",
  },
  {
    name: "monkey-around",
    code: 'import { around } from "monkey-around";\nexport { around };',
    rule: "eslint(no-restricted-imports)",
    fix: "plain assignment",
  },
  {
    name: "LogTape configure",
    code: 'import { configure as setup } from "@logtape/logtape";\nawait setup({ sinks: {}, loggers: [] });',
    rule: "eslint(no-restricted-imports)",
    fix: "setupLogging()",
  },
  {
    name: "LogTape namespace",
    code: 'import * as logtape from "@logtape/logtape";\nawait logtape.configure({ sinks: {}, loggers: [] });',
    rule: "eslint(no-restricted-imports)",
    fix: "setupLogging()",
  },
  {
    name: "LogTape configure re-export",
    code: 'export { configure } from "@logtape/logtape";',
    rule: "eslint(no-restricted-imports)",
    fix: "setupLogging()",
  },
  {
    name: "aliased getLogger",
    code: 'import { getLogger as loggerFor } from "@logtape/logtape";\nexport const logger = loggerFor(["zotlit", "cloud"]);',
    rule: "zotlit-zotero(logger-category)",
    fix: '["zotlit", "zotero", "<module>"]',
  },
  {
    name: "global Zotero.Prefs",
    code: 'export const notify: unknown = globalThis.Zotero.Prefs.get("extensions.zotlit.notify");',
    rule: "zotlit-zotero(pref-global-flag)",
    fix: "global flag",
  },
  {
    name: "createXULElement",
    code: 'export const button = (doc: Document) => doc.createXULElement("toolbarbutton");',
    rule: "eslint(no-restricted-properties)",
    fix: "Zotero registry",
  },
  {
    name: "createElement",
    code: 'export const wrapper = (win: Window) => win.document.createElement("div");',
    rule: "eslint(no-restricted-properties)",
    fix: "Zotero registry",
  },
  {
    name: "parseXULToFragment",
    code: 'export const menu = (win: { MozXULElement: { parseXULToFragment(xul: string): unknown } }) => win.MozXULElement.parseXULToFragment("<menuitem/>");',
    rule: "eslint(no-restricted-properties)",
    fix: "Zotero registry",
  },
  {
    name: "collectionTreeRow",
    code: "export const row = ({ collectionTreeRow }: { collectionTreeRow?: unknown }) => collectionTreeRow;",
    rule: "eslint(no-restricted-properties)",
    fix: "collection-scope.ts",
  },
] as const;

const passed = [
  { name: "fetch", code: "export const response = fetch(url);" },
  { name: "a logger", code: 'logger.debug("loaded");' },
  {
    name: "a local debug",
    code: 'const debug = (text: string) => text; debug("x");',
  },
  {
    name: "a rooted logger",
    code: 'import { getLogger } from "@logtape/logtape";\nexport const logger = getLogger(["zotlit", "zotero", "cloud"]);',
  },
  {
    name: "a global pref read",
    code: 'export const notify: unknown = globalThis.Zotero.Prefs.get("extensions.zotlit.notify", true);',
  },
] as const;

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
  readonly help?: string;
}

const caseFile = (name: string) => `${name.replaceAll(/\W+/g, "-")}.ts`;

function lintAll(): ReadonlyMap<string, { code: string; help: string }[]> {
  const files = [...reported, ...passed].map(({ name, code }) => {
    writeFileSync(join(dir, caseFile(name)), code);
    return caseFile(name);
  });
  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [oxlint, "-c", config, "--format", "json", ...files],
      { cwd: dir, encoding: "utf8" },
    );
  } catch (error) {
    output = (error as { stdout: string }).stdout;
  }
  const byFile = new Map<string, { code: string; help: string }[]>();
  for (const { code, filename, message, help } of (
    JSON.parse(output) as { diagnostics: readonly Diagnostic[] }
  ).diagnostics) {
    if (!code.includes("no-restricted-") && !code.includes("zotlit-zotero"))
      continue;
    byFile.set(filename, [
      ...(byFile.get(filename) ?? []),
      { code, help: `${message} ${help ?? ""}` },
    ]);
  }
  return byFile;
}

const reports = lintAll();

describe("Companion host rules", () => {
  it.each(reported)("reports $name", ({ name, rule, fix }) => {
    expect(
      reports
        .get(caseFile(name))
        ?.map(({ code, help }) => ({ code, named: help.includes(fix) })),
    ).toEqual([{ code: rule, named: true }]);
  });

  it.each(passed)("passes $name", ({ name }) => {
    expect(reports.get(caseFile(name))).toBeUndefined();
  });
});
