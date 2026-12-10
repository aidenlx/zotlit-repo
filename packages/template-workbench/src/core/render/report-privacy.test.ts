import { describe, expect, it } from "vitest";

import type { AnnotationExample } from "@zotlit/notes/core/template-preview/sample-annotations.ts";
import { REPORT_MAX_LENGTH } from "@zotlit/notes/core/template/render-report.ts";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import {
  captureRenderReport,
  DEFAULT_PROFILE_SOURCE,
  formatRenderReport,
  renderProfile,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "./index.ts";

const MARK = "ZLMARK";
const VAULT_MARK = "ZLVAULT";
const STRUCTURAL = new Set([
  "$helper",
  "annotationType",
  "color",
  "contentType",
  "dateAdded",
  "dateModified",
  "indexedKey",
  "itemType",
  "key",
  "kind",
  "linkMode",
  "primaryCreatorType",
  "raw",
  "role",
  "signature",
  "type",
]);

/** Gives every researcher-written string of the data a new value. */
function rewritten<T>(value: T, next: (old: string) => string): T {
  if (typeof value === "string") return next(value) as T;
  if (Array.isArray(value))
    return value.map((entry: unknown) => rewritten(entry, next)) as T;
  if (value === null || typeof value !== "object") return value;
  if ("$helper" in value) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      STRUCTURAL.has(key) ? field : rewritten(field, next),
    ]),
  ) as T;
}

interface Data {
  readonly snapshot: ItemSnapshot;
  readonly annotation: AnnotationExample;
}

const sample = SAMPLE_ITEMS[0]!;
const example = SAMPLE_ANNOTATIONS[0]!;

function dataOf(
  next: (old: string) => string,
  fields: Readonly<Record<string, string>> = {},
): Data {
  const roots = rewritten(sample.roots, next);
  return {
    snapshot: {
      ...sample,
      roots: {
        ...roots,
        note: { ...roots.note, ...fields },
        filename: { ...roots.filename, ...fields },
      },
    },
    annotation: { ...example, root: rewritten(example.root, next) },
  };
}

let marks = 0;
/** A recognisable marker in every researcher-written string of the data. */
const marked: Data = (() => {
  const data = dataOf((old) => `${MARK}${++marks}-${old}`);
  return {
    ...data,
    annotation: {
      ...data.annotation,
      root: {
        ...data.annotation.root,
        text: `${String(data.annotation.root.text)} ${"a long annotation ".repeat(400)}`,
      },
    },
  };
})();
const { snapshot } = marked;

function profile(body: string, format = "{{ zt.text }}"): string {
  const start = DEFAULT_PROFILE_SOURCE.replace("# {{ zt.title }}", body);
  return `${start.slice(0, start.indexOf("--- zotlit:annotation ---"))}--- zotlit:annotation ---\n${format}`;
}

function eta(body: string, format = "<%= zt.text %>"): string {
  return `---
id: report-probe
name: Report probe
version: 1.0.0
contract: ${snapshot.contractVersion}
language: eta
filename: 'probe'
frontmatter: []
---
${body}
--- zotlit:annotation ---
${format}`;
}

function property(value: string): string {
  return DEFAULT_PROFILE_SOURCE.replace(
    "frontmatter:\n",
    `frontmatter:\n  - key: probe\n    value: ${value}\n    merge: replace\n`,
  );
}

function reports(source: string, data: Data = marked): string[] {
  const result = renderProfile(source, data.snapshot, {
    annotation: data.annotation,
  });
  expect(result.diagnostics).not.toHaveLength(0);
  return result.diagnostics.map((diagnostic) =>
    formatRenderReport(
      captureRenderReport({
        diagnostic,
        identity: result,
        trigger: "explicit",
        sequence: 1,
        capturedAt: "2026-12-10T00:00:00Z",
        context: {
          document: `Research/${VAULT_MARK} seminar/Literature.md`,
          language: "liquid",
          root: "note",
          selection: data.snapshot.item.indexedKey,
        },
      }),
    ),
  );
}

const FAILURES = {
  "a thrown value from data": eta("<% throw new Error(zt.title) %>"),
  "a cause chain that carries the data": eta(
    '<% throw new Error("outer", { cause: new Error(zt.abstract ?? zt.title) }) %>',
  ),
  "string concatenation before the throw": eta(
    '<% throw new Error("Bad title: " + zt.title + " by " + zt.creators[0].family) %>',
  ),
  "an undefined property on an item field": eta("<%= zt.title.foo.bar %>"),
  "a cut of a value that the engine quotes": eta("<%= JSON.parse(zt.title) %>"),
  "a filter that fails on a long annotation": eta(
    "ok",
    "<%= JSON.parse(zt.text) %>",
  ),
  "a partial whose name is data": profile("{% render zt.title %}"),
  "an include whose name is data": profile("{% include zt.publicationTitle %}"),
  "a missing partial": profile('{% render "no-such-partial" %}'),
  "a syntax error": profile("{% if zt.title %} unclosed"),
  "a property that calls a data value": property('{"$eval":"zt.title(1)"}'),
} as const;

describe("the copied error report", () => {
  it("renders the marked data without a failure", () => {
    expect(
      renderProfile(DEFAULT_PROFILE_SOURCE, snapshot, {
        annotation: marked.annotation,
      }).diagnostics,
    ).toEqual([]);
  });

  it.each(Object.entries(FAILURES))(
    "holds no template data or vault folder for %s",
    (_name, source) => {
      for (const text of reports(source)) {
        expect(text).not.toContain(MARK);
        expect(text).not.toContain(VAULT_MARK);
        expect(text).toContain("Template document: Literature.md");
        expect(text).not.toContain(import.meta.dirname);
      }
    },
  );

  it("keeps the engine's own words beside the masked data", () => {
    expect(
      reports(FAILURES["an undefined property on an item field"])[0],
    ).toContain("Cannot read properties of undefined (reading 'bar')");
    expect(reports(FAILURES["a partial whose name is data"])[0]).toContain(
      'Template "[template data]" not found',
    );
    expect(
      reports(FAILURES["a cut of a value that the engine quotes"])[0],
    ).toContain("is not valid JSON");
  });
});

/** Words that engine messages hold too; "at", "of" and "not" are shorter than any masked value. */
const WORDS = [
  "read",
  "Template",
  "found",
  "line",
  "string",
  "undefined",
  "not",
  "at",
  "of",
  "Error",
  "illegal",
];
let word = 0;
const ordinary = dataOf(() => WORDS[word++ % WORDS.length]!, {
  title: "Methods",
});
let token = 0;
const neutral = dataOf(
  () => `Zqxv${String.fromCodePoint(97 + (token++ % 26))}`,
  { title: "Zqxvtitle" },
);

const ORDINARY_FAILURES = {
  "a Liquid syntax error": profile("{% if zt.title %} unclosed"),
  "an illegal Liquid tag": profile("{% for note i zt.notes %}{% endfor %}"),
  "an unknown Liquid filter": profile("{{ zt.title | no_such_filter }}"),
  "a missing partial": profile('{% render "missing-note" %}'),
  "an Eta undefined property": eta("<%= zt.title.foo.bar %>"),
  "an Eta syntax error": eta("<%= zt.title( %>"),
  "a JSON-e type error": property('{"$eval":"zt.title - 1"}'),
  "a JSON-e undefined property": property('{"$eval":"zt.nowhere.deep"}'),
} as const;

describe("data made of ordinary words", () => {
  it.each(Object.entries(ORDINARY_FAILURES))(
    "keeps the engine's own words of %s",
    (_name, source) => {
      // One call site, so both stacks name the same frame.
      const [words, plain] = [ordinary, neutral].map((data) =>
        reports(source, data),
      );
      expect(words).toEqual(plain);
    },
  );

  it("masks a one-word title that the engine quotes or gives alone", () => {
    for (const source of [
      eta("<% throw new Error(zt.title) %>"),
      profile("{% render zt.title %}"),
    ])
      for (const text of reports(source, ordinary))
        expect(text).not.toContain("Methods");
  });

  it("keeps a one-word title inside a sentence of the engine", () => {
    // The engine's words win here: a plain word inside its sentence cannot be told from them.
    const [text] = reports(property('{"$eval":"zt.title(1)"}'), ordinary);
    expect(text).toContain("Methods is not callable");
  });
});

describe("the report size limit", () => {
  const long = "x".repeat(REPORT_MAX_LENGTH * 2);

  it.each([
    ["a long engine message", eta(`<% throw new Error("${long}") %>`)],
    [
      "a long cause chain",
      eta(
        `<% throw new Error("outer", { cause: new Error("${long}", { cause: new Error("${long}") }) }) %>`,
      ),
    ],
    ["a long source excerpt", eta(`<%= zt.title.foo.bar %>${long}`)],
  ])("cuts %s to the limit and keeps the closing fields", (_name, source) => {
    for (const text of reports(source)) {
      expect(text.length).toBeLessThanOrEqual(REPORT_MAX_LENGTH);
      expect(text).toContain("[cut to the report limit]");
      expect(text).toContain("Engine version: ");
    }
  });
});
