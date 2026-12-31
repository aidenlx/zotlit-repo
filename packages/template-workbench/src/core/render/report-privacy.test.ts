import { describe, expect, it } from "vitest";

import type { AnnotationExample } from "@zotlit/notes/core/template-preview/sample-annotations.ts";
import { REPORT_MAX_LENGTH } from "@zotlit/notes/core/template/render-report.ts";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import {
  captureRenderReport,
  DEFAULT_PROFILE_SOURCE,
  formatRenderReport,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "./index.ts";

import { livePreview } from "#__fixtures__/view/preview/live-render.ts";

const render = livePreview({ javascript: true });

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
  "a Chinese title with punctuation": "人工智能：医学影像分析（综述）",
  "a long value": "evidence ".repeat(2000).trim(),
  "a word that the template also writes": "Annotations",
  "a replacement pattern": "$& and $1",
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

async function reports(source: string, data: Data): Promise<string[]> {
  const result = await render(source, data.snapshot, {
    annotation: data.annotation,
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
async function compared(
  source: string,
  data: Data,
): Promise<[string[], string[]]> {
  const [given, others] = await Promise.all(
    [data, other].map((each) => reports(source, each)),
  );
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
      async (_name, source) => {
        const [given, others] = await compared(source, data);
        expect(given).toEqual(others);
      },
    );
  }

  it("gives a value read through a getter after the snapshot no way in", async () => {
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
    const [given, others] = await compared(
      RUNTIME_FAILURES["an Eta error that throws a value"],
      late,
    );
    expect(given).toEqual(others);
  });

  it("leaves the engine message out and says where to read it", async () => {
    const [text] = await reports(
      RUNTIME_FAILURES["an Eta error that throws a value"],
      dataOf("Smith"),
    );
    expect(text).toContain(
      "Engine message: left out of this copy, because it can contain your Zotero data.",
    );
    expect(text).toContain("Engine name: Eta RuntimeError");
    expect(text).toContain("Template document: Literature.md");
  });

  it("names a missing partial only when the template writes its name", async () => {
    expect(
      (await reports(profile('{% render "missing-note" %}'), other))[0],
    ).toContain('Engine message:\nTemplate "missing-note" not found');
    expect(
      (
        await reports(
          RUNTIME_FAILURES["a Liquid partial whose name is data"],
          other,
        )
      )[0],
    ).toContain('Template "[a template name from your data]" not found');
  });
});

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
    async (_name, [source, value, otherValue]) => {
      const [given, others] = await Promise.all(
        [value, otherValue].map((each) => reports(source, dataOf(each))),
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
    ["Chinese text", dataOf("人工智能与医学影像分析")],
  ] as const)
    it.each(Object.entries(PARSE_FAILURES))(
      `keeps the engine's words of %s with data made of ${shape}`,
      async (_name, [source, words]) => {
        const [given, others] = await compared(source, data);
        expect(given).toEqual(others);
        // The message ends where the engine's own words end: Liquid's `, file:<name>` suffix stays out.
        expect(given[0]).toContain(`Engine message:\n${words}\n`);
      },
    );

  it("leaves a JSON-e value from data unparsed", async () => {
    const result = await render(
      property('{"$eval":"zt.title"}'),
      dataOf("Smith ) et al.").snapshot,
    );
    expect(result.diagnostics).toEqual([]);
  });

  it("keeps a JSON-e branch that json-e does not reach out of the parse", async () => {
    const result = await render(
      property('{"$if":"false","then":"${zt.title","else":"kept"}'),
      other.snapshot,
    );
    expect(result.diagnostics).toEqual([]);
  });
});

describe("where each part of the report comes from", () => {
  const failing = "{{ zt.nothing | arr_prefix: 'x' }}";

  it("ends a Liquid TokenizationError message before Liquid's file suffix", async () => {
    expect((await reports(profile("{{ zt.title "), other))[0]).toContain(
      'Engine message:\nunexpected token "{{ zt.backlink", value expected\n',
    );
  });

  it("cuts a runtime excerpt from the Profile document, with its line numbers", async () => {
    const source = profile(failing);
    const line = source.split("\n").indexOf(failing) + 1;
    expect((await reports(source, other))[0]).toContain(
      `>> ${line}| ${failing}`,
    );
  });

  it("gives no runtime excerpt when the parsed source occurs twice in the Profile", async () => {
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
    expect((await reports(twice, other))[0]).toContain(
      "Source excerpt: unavailable",
    );
  });
});

describe("an Eta Profile while JavaScript Templates are off", () => {
  const renderGated = livePreview();

  it("names the reason by its problem code", async () => {
    const result = await renderGated(eta("<%= zt.title %>"), other.snapshot, {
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
    expect(text).toContain("Problem code: javascript-templates-off");
  });
});

describe("the report size limit", () => {
  const long = "x".repeat(REPORT_MAX_LENGTH * 2);

  it.each([
    ["a long engine message", eta(`<%= zt.title( ${long} %>`)],
    ["a long source excerpt", profile(`{% if zt.title %} ${long}`)],
  ])(
    "cuts %s to the limit and keeps the closing fields",
    async (_name, source) => {
      for (const text of await reports(source, other)) {
        expect(text.length).toBeLessThanOrEqual(REPORT_MAX_LENGTH);
        expect(text).toContain("[cut to the report limit]");
        expect(text).toContain("Engine version: ");
      }
    },
  );

  it("cuts the excerpt before the engine message", async () => {
    const [text] = await reports(profile(`{% if zt.title %} ${long}`), other);
    expect(text).toContain(
      "Engine message:\ntag {% if zt.title %} not closed\n",
    );
  });
});
