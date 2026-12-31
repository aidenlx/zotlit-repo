import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { buildConstants } from "@zotlit/config/vitest";
import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { getPackageRoot } from "@zotlit/scripts/package-roots";

import type { NoteInput, NoteReport } from "./note-document.browser-test.ts";

const ITEMS = "http://zotero.org/users/local/XmplLib8/items";
const GROUP_ITEMS = "http://zotero.org/groups/9/items";

const attribute = (value: unknown) => encodeURIComponent(JSON.stringify(value));

const note = (body: string, version = "10") =>
  `<div data-schema-version="${version}">${body}</div>`;

const cite = (...uris: string[]) =>
  `<span class="citation" data-citation="${attribute({
    citationItems: uris.map((uri) => ({ uris: [uri] })),
    properties: {},
  })}">(citation)</span>`;

const excerpt = (key: string) =>
  `<span class="highlight" data-annotation="${attribute({
    attachmentURI: `${ITEMS}/XMPLATC4`,
    annotationKey: key,
    color: "#ffd400",
  })}">excerpt</span>`;

const excerptParagraph = (key: string) =>
  `<p>${excerpt(key)} ${cite(`${ITEMS}/XMPLITM3`)} trailing comment</p>`;

const image = '<p><img data-attachment-key="XMPLATC5" alt=""></p>';

const callout = (key: string) => `> [!note]\n>\n> callout ${key}`;

const fixture = (name: string) =>
  readFileSync(
    join(
      getPackageRoot(import.meta.filename),
      "src/__fixtures__/note-import/turndown",
      name,
    ),
    "utf8",
  );

const EXCERPT_NOTE_KEYS = [
  "XMPLANN9",
  "XMPLANNC",
  "XMPLANNA",
  "XMPLANN7",
  "XMPLANND",
  "XMPLANNB",
];

const INPUTS = {
  empty: { html: "" },
  legacy: { html: note("<p>x</p>", "5") },
  plain: {
    html: `
      <h2>Summary of a Research Article</h2>
      <p><strong>Source:</strong> Academic literature review</p>
      <div>
        <h3>Key findings</h3>
        <ul>
          <li>The method improves consistency.</li>
          <li>The approach scales to large areas.</li>
        </ul>
      </div>
      <p>${cite(`${ITEMS}/XMPLITM3`)}</p>${image}
    `,
  },
  wrapped: {
    html: `<div class="zotero-note znv1">${note("<p>x</p>", "9")}</div>`,
  },
  trailingMarker: { html: note("<p>x</p>", "6invalid") },
  malformedMarker: {
    html: note('<p><span style="color: red">Summary</span></p>', "v6"),
  },
  blankLines: { html: note("<pre>\n\nfirst\n\n\n\nlast</pre>") },
  references: {
    html: note(
      `<p>${cite(`${ITEMS}/XMPLITM3`)} ${cite(`${GROUP_ITEMS}/GRP1TEM`, `${ITEMS}/XMPLITM3`)}</p>${image}${image}`,
    ),
  },
  groupReferences: {
    html: note(`<p>${cite(`${ITEMS}/XMPLITM3`)}</p>`),
    groupID: 5,
  },
  subsumed: {
    html: note(excerptParagraph("K1")),
    calloutByAnnotationKey: { K1: callout("K1") },
  },
  declined: {
    html: note(excerptParagraph("GONE")),
    calloutByAnnotationKey: {},
  },
  leadIn: {
    html: note(`<p>an invented lead-in before ${excerpt("K1")}</p>`),
    calloutByAnnotationKey: { K1: callout("K1") },
  },
  aside: {
    html: note(`<p>${excerpt("K1")} <em>hand-written aside</em></p>`),
    calloutByAnnotationKey: { K1: callout("K1") },
  },
  inList: {
    html: note(`<ul><li>${excerptParagraph("K1")}</li></ul>`),
    calloutByAnnotationKey: { K1: callout("K1") },
  },
  citationOnly: {
    html: note(`<p>${cite(`${ITEMS}/XMPLITM3`)} plain note text</p>`),
    calloutByAnnotationKey: { K1: callout("K1") },
  },
  looseCallout: {
    html: note(excerptParagraph("K1")),
    calloutByAnnotationKey: { K1: "> line one\n\n\n\n> line two\n\n\n" },
  },
  exampleFile: { html: fixture("zt-note-example.html") },
  excerptFile: { html: fixture("zt-excerpt-note.html") },
  excerptFileAsTemplate: {
    html: fixture("zt-excerpt-note.html"),
    calloutByAnnotationKey: Object.fromEntries(
      EXCERPT_NOTE_KEYS.map((key) => [key, callout(key)]),
    ),
  },
} satisfies Record<string, NoteInput>;

describe.skipIf(!testElectron)("the HTML document of a Zotero note", () => {
  let notes: Record<keyof typeof INPUTS, NoteReport>;

  beforeAll(async () => {
    notes = (await runInElectron({
      entry: resolve(import.meta.dirname, "note-document.browser-test.ts"),
      name: "noteDocumentTrial",
      marker: "NOTE_DOCUMENT_RESULT",
      define: { ...buildConstants, __NOTE_INPUTS__: JSON.stringify(INPUTS) },
      timeoutMs: 60_000,
    })) as typeof notes;
  }, 90_000);

  it("converts by the schema version that Zotero reads", () => {
    expect(notes.wrapped.schema).toEqual({ supported: true, version: 9 });
    expect(notes.references.schema).toEqual({ supported: true, version: 10 });
    expect(notes.trailingMarker.schema).toEqual({
      supported: true,
      version: 6,
    });
    expect(notes.legacy.schema).toEqual({ supported: false, version: 5 });
    expect(notes.plain.schema).toEqual({
      supported: false,
      version: null,
      fallbackReason: "missing-schema-marker",
    });
    expect(notes.malformedMarker.schema).toEqual({
      supported: false,
      version: null,
      fallbackReason: "malformed-schema-marker",
    });
  });

  it("writes a warning callout for a note of an old schema, and nothing for an empty note", () => {
    expect(notes.legacy.markdown).toContain("[!warning]");
    expect(notes.empty.markdown).toBe("");
  });

  it("converts a note without the schema of Zotero with basic formatting, and reads no references from it", () => {
    expect(notes.plain.markdown).toContain(
      "## Summary of a Research Article\n\n" +
        "**Source:** Academic literature review\n\n" +
        "### Key findings\n\n" +
        "- The method improves consistency.\n" +
        "- The approach scales to large areas.",
    );
    expect(notes.plain.references).toEqual({
      citedIndexedKeys: [],
      attachmentKeys: [],
    });
    expect(notes.malformedMarker.markdown).toBe("Summary");
  });

  it("names each cited Item and each embedded image once, in the library of the note", () => {
    expect(notes.references.references).toEqual({
      citedIndexedKeys: ["XMPLITM3", "GRP1TEMg9"],
      attachmentKeys: ["XMPLATC5"],
    });
    expect(notes.groupReferences.references).toEqual({
      citedIndexedKeys: ["XMPLITM3g5"],
      attachmentKeys: [],
    });
  });

  it("puts the callout of an annotation in the place of its paragraph", () => {
    expect(notes.subsumed.annotationKeys).toEqual(["K1"]);
    expect(notes.subsumed.renderedKeys).toEqual([["K1"]]);
    expect(notes.subsumed.markdown).toBe(callout("K1"));
    expect(notes.looseCallout.markdown).toBe("> line one\n\n> line two");
  });

  it("keeps an annotation inline when the template declines it", () => {
    expect(notes.declined.renderedKeys).toEqual([["GONE"]]);
    expect(notes.declined.markdown).toContain('<mark class="zotlit-hl"');
  });

  it.each([
    ["prose precedes it", "leadIn", "an invented lead-in before"],
    ["another element joins its paragraph", "aside", "_hand-written aside_"],
    ["a list holds its paragraph", "inList", "trailing comment"],
  ] as const)("keeps an annotation inline when %s", (_, name, prose) => {
    expect(notes[name].annotationKeys).toEqual([]);
    expect(notes[name].renderedKeys).toEqual([]);
    expect(notes[name].markdown).toContain("<mark");
    expect(notes[name].markdown).toContain(prose);
  });

  it("asks no template for a paragraph that holds only a citation", () => {
    expect(notes.citationOnly.renderedKeys).toEqual([]);
    expect(notes.citationOnly.markdown).toBe("[@XMPLITM3?] plain note text");
  });

  it("keeps the blank lines of a preformatted block", () => {
    expect(notes.blankLines.markdown).toContain("first\n\n\n\nlast");
  });

  it("converts the images, citations and formulas of a real note", () => {
    const { markdown } = notes.exampleFile;
    expect(markdown).toContain("![[XMPLATC5-img.png]]");
    expect(markdown).not.toContain("<img");
    expect(markdown).toContain("[@Kang2013; @Hensher2011]");
    expect(markdown).not.toContain("data-citation");
    expect(markdown).toContain("$e^{i\\pi}+1=0$");
    expect(markdown).toContain("$$\\frac{a_1}{b_2}$$");
  });

  it("converts the annotations of a real note inline", () => {
    const { markdown } = notes.excerptFile;
    expect(markdown).toContain('<mark class="zotlit-hl" data-color="red"');
    expect(markdown).toContain("annotation=XMPLANN9&page=62)");
    expect(markdown).toContain("annotation=XMPLANNA&page=62)");
    expect(markdown).toContain('<u class="zotlit-ul" data-color="yellow"');
    expect(markdown).toContain("annotation=XMPLANNC&page=62)");
    expect(markdown).toContain("![[XMPLATC2-img.png]]");
    expect(markdown).not.toContain("<img");
    expect(markdown).toContain("[@Hensher2011, p. 62]");
    expect(markdown).not.toContain("data-citation");
  });

  it("puts a callout in the place of each annotation paragraph of a real note", () => {
    const { annotationKeys, renderedKeys, markdown } =
      notes.excerptFileAsTemplate;
    expect(annotationKeys).toEqual(EXCERPT_NOTE_KEYS);
    expect(renderedKeys).toEqual([EXCERPT_NOTE_KEYS]);
    for (const key of EXCERPT_NOTE_KEYS)
      expect(markdown).toContain(callout(key));
    expect(markdown).toContain("an invented lead-in before");
    expect(markdown).toContain("annotation=XMPLANN5&page=62)");
    expect(markdown).not.toContain("![[XMPLATC2");
  });
});
