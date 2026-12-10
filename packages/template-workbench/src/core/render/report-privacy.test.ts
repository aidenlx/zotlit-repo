import { describe, expect, it } from "vitest";

import type { AnnotationExample } from "@zotlit/notes/core/template-preview/sample-annotations.ts";
import { REPORT_MAX_LENGTH } from "@zotlit/notes/core/template/render-report.ts";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import {
  captureRenderReport,
  DEFAULT_PROFILE_SOURCE,
  formatRenderReport,
  renderProfile,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "./index.ts";

interface Data {
  readonly snapshot: ItemSnapshot;
  readonly annotation: AnnotationExample;
}

const sample = SAMPLE_ITEMS[0]!;
const example = SAMPLE_ANNOTATIONS[0]!;

/** The sample Item and Annotation with one value in each field the failures read. */
function dataOf(value: string): Data {
  const fields = {
    title: value,
    publicationTitle: value,
    abstract: value,
    extra: value,
    creators: [{ family: value, given: value, fullName: value }],
    tags: [value],
  };
  return {
    snapshot: {
      ...sample,
      roots: {
        ...sample.roots,
        note: { ...sample.roots.note, ...fields },
        filename: { ...sample.roots.filename, ...fields },
      },
    },
    annotation: {
      ...example,
      root: { ...example.root, text: value, comment: value },
    },
  };
}

/** Data of every shape that a research library holds. */
const SHAPES = {
  "one English word": "read",
  "a surname": "Smith",
  "a Chinese title without punctuation": "人工智能与医学影像分析研究进展综述",
  "a Chinese title with punctuation": "人工智能：医学影像分析（综述）",
  "a two-character name": "王五",
  "a Chinese tag": "待读",
  "a long value": "evidence ".repeat(2000).trim(),
  "a value with a Liquid expression mark": "Smith {{ et al.",
  "a multi-line value with an indented line":
    "Background: cell growth was measured\n    at 37 °C by 王伟 in Kraków",
  "a word that the template also writes": "Annotations",
  "a replacement pattern": "$& and $1",
  "a number": "2024",
} as const;
const other = dataOf("Zqxv other value");

function profile(body: string, format = "{{ zt.text }}"): string {
  const start = DEFAULT_PROFILE_SOURCE.replace("# {{ zt.title }}", body);
  return `${start.slice(0, start.indexOf("--- zotlit:annotation ---"))}--- zotlit:annotation ---\n${format}`;
}

function eta(body: string, format = "<%= zt.text %>"): string {
  return `---
id: report-probe
name: Report probe
version: 1.0.0
contract: ${sample.contractVersion}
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

function reports(source: string, data: Data): string[] {
  const result = renderProfile(source, data.snapshot, {
    annotation: data.annotation,
    javascript: grantJavaScriptTemplates(),
  });
  expect(result.diagnostics).not.toHaveLength(0);
  const texts = result.diagnostics.map((diagnostic) =>
    formatRenderReport(
      captureRenderReport({
        diagnostic,
        identity: result,
        trigger: "explicit",
        sequence: 1,
        capturedAt: "2026-12-10T00:00:00Z",
        context: {
          document: "Research/Private seminar/Literature.md",
          language: "liquid",
          root: "note",
          selection: data.snapshot.item.indexedKey,
        },
      }),
    ),
  );
  // An Eta case proves that Eta ran: each failure names an Eta error class.
  const eta = source.includes("\nlanguage: eta\n");
  expect(
    result.diagnostics.filter(
      ({ evidence }) =>
        eta &&
        !evidence?.public?.classes.some((name) =>
          ["Eta RuntimeError", "Eta ParseError"].includes(name),
        ),
    ),
  ).toEqual([]);
  return texts;
}

/** Reports of one failure with two sets of data, from one call site so both stacks name the same frame. */
function compared(source: string, data: Data): [string[], string[]] {
  const [given, others] = [data, other].map((each) => reports(source, each));
  return [given!, others!];
}

const RUNTIME_FAILURES = {
  "a Liquid partial whose name is data": profile("{% render zt.title %}"),
  "a Liquid include whose name is data": profile(
    "{% include zt.publicationTitle %}",
  ),
  "an Eta error that throws a value": eta("<% throw new Error(zt.title) %>"),
  "an Eta error that throws a bare value": eta("<% throw zt.title %>"),
  "an Eta cause chain": eta(
    '<% throw new Error("outer", { cause: new Error(zt.abstract) }) %>',
  ),
  "an Eta error built by concatenation": eta(
    '<% throw new Error("Bad: " + zt.title + " by " + zt.creators[0].family) %>',
  ),
  "an Eta error with the value in upper case": eta(
    "<% throw new Error(zt.title.toUpperCase()) %>",
  ),
  "an Eta error with a slice of the value": eta(
    "<% throw new Error(zt.title.slice(1, 4)) %>",
  ),
  "V8 cutting the value in JSON.parse": eta(
    '<%= JSON.parse("x" + zt.title) %>',
  ),
  "an Eta undefined property": eta("<%= zt.title.foo.bar %>"),
  "an Eta include whose name is data": eta("<%~ include(zt.title) %>"),
  "an Eta annotation failure": eta("ok", '<%= JSON.parse("x" + zt.text) %>'),
  "a JSON-e call of a data value": property('{"$eval":"zt.title(1)"}'),
  "a JSON-e time expression from data": property(
    '{"$eval":"fromNow(zt.title)"}',
  ),
  "a JSON-e type error": property('{"$eval":"zt.title - 1"}'),
  "a JSON-e syntax error": property('{"$eval":"zt.title )"}'),
  "an Eta key read from data": eta("<%= zt.nothing[zt.title] %>"),
} as const;

describe("a runtime failure", () => {
  for (const [shape, value] of Object.entries(SHAPES)) {
    const data = dataOf(value);
    it.each(Object.entries(RUNTIME_FAILURES))(
      `gives the same report for ${shape} as for other data: %s`,
      (_name, source) => {
        const [given, others] = compared(source, data);
        expect(given).toEqual(others);
      },
    );
  }

  it("gives a value read through a getter after the snapshot no way in", () => {
    const data = dataOf("Zqxv other value");
    const note = { ...data.snapshot.roots.note };
    Object.defineProperty(note, "title", {
      enumerable: true,
      get: () => "人工智能 read later",
    });
    const late: Data = {
      ...data,
      snapshot: { ...data.snapshot, roots: { ...data.snapshot.roots, note } },
    };
    const [given, others] = compared(
      RUNTIME_FAILURES["an Eta error that throws a value"],
      late,
    );
    expect(given).toEqual(others);
  });

  it("leaves the engine message out and says where to read it", () => {
    const [text] = reports(
      RUNTIME_FAILURES["an Eta error that throws a value"],
      dataOf("Smith"),
    );
    expect(text).toContain(
      "Engine message: left out of this copy, because it can contain your Zotero data.",
    );
    expect(text).toContain("Engine name: Eta RuntimeError");
    expect(text).toContain("Template document: Literature.md");
  });

  it("names a missing partial only when the template writes its name", () => {
    expect(reports(profile('{% render "missing-note" %}'), other)[0]).toContain(
      'Engine message:\nTemplate "missing-note" not found',
    );
    expect(
      reports(
        RUNTIME_FAILURES["a Liquid partial whose name is data"],
        other,
      )[0],
    ).toContain('Template "[a template name from your data]" not found');
  });
});

const ORDINARY = dataOf("read");

const PARSE_FAILURES = {
  "a Liquid syntax error": [
    profile("{% if zt.title %} unclosed"),
    "tag {% if zt.title %} not closed",
  ],
  "an illegal Liquid tag": [
    profile("{% for note i zt.notes %}{% endfor %}"),
    "illegal tag: {% for note i zt.notes %}",
  ],
  "an unknown Liquid filter": [
    profile("{{ zt.title | no_such_filter }}"),
    "undefined filter: no_such_filter",
  ],
  "an Eta syntax error": [
    eta("<%= zt.title( %>"),
    "Bad expression — Unexpected token ';' at line 1 col 5:",
  ],
  "a JSON-e syntax error": [
    property('{"$eval":"zt.title )"}'),
    "Found: ) token, expected one of: !=, &&, (, *, **, +, -, ., /, <, <=, ==, >, >=, [, in, ||",
  ],
  "a JSON-e interpolation without its end": [
    property('"${zt.title"'),
    "unterminated ${..} expression",
  ],
} as const;

const PAIRED_FAILURES = {
  "a Liquid where_exp filter that parses data": [
    profile("{{ zt.creators | where_exp: 'c', zt.title }}"),
    "Smith {{ et al.",
    "Zqxv {{ other.",
  ],
  "a Liquid group_by_exp filter that parses data": [
    profile("{{ zt.creators | group_by_exp: 'c', zt.title }}"),
    "Smith {{ et al.",
    "Zqxv {{ other.",
  ],
  "an Eta renderString of data": [
    eta("<%~ this.renderString(zt.title, zt) %>"),
    "Smith <% et al.",
    "Zqxv <% other.",
  ],
  "a JSON-e call of data that reads as broken syntax": [
    property('{"$eval":"zt.title(1)"}'),
    "Smith ) et al.",
    "Zqxv ( other.",
  ],
} as const;

describe("a parse of data while the template runs", () => {
  it.each(Object.entries(PAIRED_FAILURES))(
    "gives the same report for two values: %s",
    (_name, [source, value, otherValue]) => {
      const [given, others] = [value, otherValue].map((each) =>
        reports(source, dataOf(each)),
      );
      expect(given).toEqual(others);
      expect(given![0]).toContain(
        "Engine message: left out of this copy, because it can contain your Zotero data.",
      );
    },
  );
});

describe("a failure while the template is read", () => {
  for (const [shape, data] of [
    ["ordinary words", ORDINARY],
    ["Chinese text", dataOf("人工智能与医学影像分析")],
  ] as const)
    it.each(Object.entries(PARSE_FAILURES))(
      `keeps the engine's words of %s with data made of ${shape}`,
      (_name, [source, words]) => {
        const [given, others] = compared(source, data);
        expect(given).toEqual(others);
        // The message ends where the engine's own words end: Liquid's `, file:<name>` suffix stays out.
        expect(given[0]).toContain(`Engine message:\n${words}\n`);
      },
    );

  it("leaves a JSON-e value from data unparsed", () => {
    const result = renderProfile(
      property('{"$eval":"zt.title"}'),
      dataOf("Smith ) et al.").snapshot,
    );
    expect(result.diagnostics).toEqual([]);
  });

  it("keeps a JSON-e branch that json-e does not reach out of the parse", () => {
    const result = renderProfile(
      property('{"$if":"false","then":"${zt.title","else":"kept"}'),
      other.snapshot,
    );
    expect(result.diagnostics).toEqual([]);
  });
});

describe("where each part of the report comes from", () => {
  const failing = "{{ zt.nothing | arr_prefix: 'x' }}";

  it("ends a Liquid TokenizationError message before Liquid's file suffix", () => {
    expect(reports(profile("{{ zt.title "), other)[0]).toContain(
      'Engine message:\nunexpected token "{{ zt.backlink", value expected\n',
    );
  });

  it("cuts a runtime excerpt from the Profile document, with its line numbers", () => {
    const source = profile(failing);
    const line = source.split("\n").indexOf(failing) + 1;
    expect(reports(source, other)[0]).toContain(`>> ${line}| ${failing}`);
  });

  it("gives no runtime excerpt when the parsed source occurs twice in the Profile", () => {
    const twice = `---
id: twice
name: Twice
version: 1.0.0
contract: ${sample.contractVersion}
language: liquid
filename: 'twice'
frontmatter: []
---
${failing}
--- zotlit:annotation ---
${failing}
`;
    expect(reports(twice, other)[0]).toContain("Source excerpt: unavailable");
  });
});

describe("an Eta Profile while JavaScript Templates are off", () => {
  it("names the reason, which is ZotLit's own fixed text", () => {
    const result = renderProfile(eta("<%= zt.title %>"), other.snapshot, {
      annotation: other.annotation,
    });
    const [text] = result.diagnostics.map((diagnostic) =>
      formatRenderReport(
        captureRenderReport({
          diagnostic,
          identity: result,
          trigger: "explicit",
          sequence: 1,
          capturedAt: "2026-12-10T00:00:00Z",
          context: {},
        }),
      ),
    );
    expect(text).toContain(
      "Eta templates need JavaScript Templates, which are off on this device",
    );
  });
});

describe("the report size limit", () => {
  const long = "x".repeat(REPORT_MAX_LENGTH * 2);

  it.each([
    ["a long engine message", eta(`<%= zt.title( ${long} %>`)],
    ["a long source excerpt", profile(`{% if zt.title %} ${long}`)],
  ])("cuts %s to the limit and keeps the closing fields", (_name, source) => {
    for (const text of reports(source, other)) {
      expect(text.length).toBeLessThanOrEqual(REPORT_MAX_LENGTH);
      expect(text).toContain("[cut to the report limit]");
      expect(text).toContain("Engine version: ");
    }
  });

  it("cuts the excerpt before the engine message", () => {
    const [text] = reports(profile(`{% if zt.title %} ${long}`), other);
    expect(text).toContain(
      "Engine message:\ntag {% if zt.title %} not closed\n",
    );
  });
});
