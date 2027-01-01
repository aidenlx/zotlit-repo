// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import { presentCitations } from "./markdown.tsx";
import type { PreviewRenderResult } from "./render.ts";
import { retainPreviewOutputs, previewBaseline } from "./render.ts";

import { matching } from "#__fixtures__/matching.ts";
import {
  createRenderFixture,
  PROFILE_SOURCE,
  renderPreviewProfile,
  renderPreviewTemplate,
  renderRegisteredPartial,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";
import { emptyRender, SAMPLE_ANNOTATIONS } from "#core/render/index.ts";
import {
  getSampleItem,
  SAMPLE_ITEM_CHOICES,
} from "#core/workbench-ui/selection-data.ts";
import { annotationSamples } from "#obsidian/workbench-ui/index.tsx";

const BODY_RENDERS = "__zotlitPreviewBodyRenders";

describe("Profile Preview rendering", () => {
  it("locates and groups malformed Liquid syntax in the managed note", async () => {
    await using fixture = await createRenderFixture();
    const tag = "{% for annotation i zt.annotations %}";
    const source = PROFILE_SOURCE.replace(
      "{% for annotation in zt.annotations %}",
      tag,
    );
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "liquid-syntax-error",
        sourceSite: matching(
          expect.objectContaining({
            from: source.indexOf(tag),
            to: source.indexOf(tag) + tag.length,
          }),
        ),
        evidence: matching(expect.objectContaining({ name: "ParseError" })),
      }),
    ]);
  });

  it("attributes a failed render_annotation call to the Annotation section", async () => {
    await using fixture = await createRenderFixture();
    const source = PROFILE_SOURCE.replace(
      "{% render 'annotation' with annotation as zt %}",
      "{% render_annotation annotation %}",
    ).replace("{{ zt.text }}", "{{ zt.text | missing_filter }}");
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "liquid-syntax-error",
        part: "annotation",
        engine: matching(expect.objectContaining({ template: "annotation" })),
      }),
    ]);
  });

  it.each(SAMPLE_ITEM_CHOICES)(
    "renders $id with installed templates and no database",
    async ({ id, title }) => {
      await using fixture = await createRenderFixture();
      const acquire = vi
        .spyOn(fixture.deps.zoteroReads, "acquireRead")
        .mockRejectedValue(new Error("Database offline"));
      const lookup = vi.spyOn(fixture.deps.noteIndex, "getNotesByItemKey");
      const snapshot = getSampleItem(id)!;
      const result = await renderPreviewProfile(fixture.deps, {
        source: PROFILE_SOURCE.replace(
          "Personal space.",
          "See [@figures2014].",
        ),
        snapshot,
        annotation: annotationSamples(snapshot, null).example,
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.filename).toBe(title);
      expect(result.notePath).toBe(title?.replaceAll(":", "_"));
      expect(result.creationBody).toContain(`# ${title}`);
      expect(result.creationBody).toContain("See [@figures2014].");
      expect(result.properties[0]?.value).toBe(title);
      expect(result.annotation).toBeTruthy();
      expect(result.sourcePath).toBe("");
      expect(acquire).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(fixture.renderCitations).not.toHaveBeenCalled();
    },
  );

  it("names the note name as the part that failed and leaves the rest on screen", async () => {
    await using fixture = await createRenderFixture();
    const source = PROFILE_SOURCE.replace(
      "filename: '{{ zt.title }}'",
      "filename: '{% for tag i zt.tags %}{{ tag }}{% endfor %}'",
    );
    expect(source).not.toBe(PROFILE_SOURCE);
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(result.filename).toBeNull();
    expect(result.creationBody).not.toBeNull();
    expect(result.managedRegion).not.toBeNull();
    expect(result.properties.length).toBeGreaterThan(0);
    expect(result.diagnostics.map(({ code, part }) => [code, part])).toEqual([
      ["liquid-syntax-error", "filename"],
    ]);
    expect(result.diagnostics[0]!.sourceSite).toBeUndefined();
  });

  it("keeps the note name when the note itself cannot render", async () => {
    await using fixture = await createRenderFixture();
    const source = PROFILE_SOURCE.replace(
      "{% managed %}",
      "{% render 'missing-note' %}{% managed %}",
    );
    expect(source).not.toBe(PROFILE_SOURCE);
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(result.creationBody).toBeNull();
    expect(result.filename).toBe(fixture.snapshot.roots.filename["title"]);
    expect(result.notePath).toBe(fixture.snapshot.roots.filename["title"]);
    expect(result.diagnostics.map(({ part }) => part)).toEqual(["render"]);
  });

  it("keeps a colliding sample key separate from an existing Literature Note in update mode", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    const sample = getSampleItem("sample:conference-paper")!;
    const acquire = vi
      .spyOn(fixture.deps.zoteroReads, "acquireRead")
      .mockRejectedValue(new Error("Database offline"));
    const lookup = vi.spyOn(fixture.deps.noteIndex, "getNotesByItemKey");
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: { ...sample, item: { ...sample.item, indexedKey: "MAIN2345" } },
      mode: "update",
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.sourcePath).toBe("");
    expect(result.creationBody).toContain(
      "# Designing reproducible research interfaces",
    );
    expect(result.creationBody).toContain("Personal space.");
    expect(result.creationBody).not.toContain("Personal introduction.");
    expect(parse(result.frontmatterBlock!)).not.toHaveProperty("private");
    expect(acquire).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(fixture.vault.contents.get("notes/paper.md")).toBe(SAVED_NOTE);
  });

  it("restores sample helpers, dates, and coercions for installed Eta and JavaScript", async () => {
    const source = `---
id: sample-eta
name: Sample Eta
version: 1.0.0
contract: 5
language: eta
filename: '<%= zt.title %>'
frontmatter:
  - key: author
    merge: replace
    js: String(zt.creators[0])
---
<%= zt.dateAdded.toZonedDateTimeISO('UTC').year %>|<%= zt.creators.join(', ') %>|<%= zt.noteLink() === null %>
--- zotlit:annotation ---
<%= String(zt.parentItem) %>|<%= zt.fileLink() === null %>`;
    const snapshot = getSampleItem("sample:conference-paper")!;
    await using gated = await createRenderFixture();
    const disabled = await renderPreviewProfile(gated.deps, {
      source,
      snapshot,
    });
    expect(disabled.creationBody).toBeNull();
    expect(disabled.diagnostics[0]?.message).toContain("JavaScript templates");
    await using fixture = await createRenderFixture({ javascript: true });
    const acquire = vi
      .spyOn(fixture.deps.zoteroReads, "acquireRead")
      .mockRejectedValue(new Error("Database offline"));
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot,
      annotation: annotationSamples(snapshot, null).example,
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.creationBody?.trim()).toBe("2025|Mara Rivera, Tao Chen|true");
    expect(result.properties[0]?.value).toBe("Mara Rivera");
    expect(result.annotation?.trim()).toBe(
      "Designing reproducible research interfaces|true",
    );
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each(SAMPLE_ANNOTATIONS)(
    "renders $id against its own parent when the note Item differs",
    async (annotation) => {
      await using fixture = await createRenderFixture();
      const result = await renderPreviewProfile(fixture.deps, {
        source: PROFILE_SOURCE.replace(
          "> {{ zt.text }}",
          "> {{ zt.parentItem.title }}: {{ zt.type }}",
        ),
        snapshot: fixture.snapshot,
        annotation,
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.creationBody).toContain("# Better figures");
      expect(result.annotation).toBe(
        `> [!quote]\n> Designing reproducible research interfaces: ${String(annotation.root.type)}\n`,
      );
      expect(result.annotationCitation).toContain(
        "riveraResearchInterfaces2026",
      );
    },
  );

  it("renders real TemplateService data with inert links and preserves the source files", async () => {
    await using fixture = await createRenderFixture();
    const { example } = annotationSamples(fixture.snapshot, null);
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "create",
      annotation: example,
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.filename).toBe("Better figures");
    expect(result.creationBody).toContain("# Better figures");
    expect(result.managedRegion).toContain("Managed Better figures.");
    expect(result.annotation).toBe("> [!quote]\n> Use readable figures.\n");
    expect(result.annotationRanges).toHaveLength(1);
    expect(
      result.creationBody!.slice(
        result.annotationRanges[0]!.from,
        result.annotationRanges[0]!.to,
      ),
    ).toBe(result.annotation);
    expect(result.properties).toEqual([
      { key: "title", value: "Better figures", position: 1, missing: false },
      { key: "tags", value: ["review"], position: 2, missing: false },
    ]);
    expect(parse(result.frontmatterBlock!)).toEqual({
      title: "Better figures",
      tags: ["review"],
      "zotero-key": "MAIN2345",
      "zotlit-profile": "Paper (paper)",
      "zotlit-csl": "numeric",
    });
    for (const write of Object.values(fixture.writes))
      expect(write).not.toHaveBeenCalled();
    expect([...fixture.vault.contents]).toEqual([]);
  });

  it("updates the real note's managed body and properties without changing personal content", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.creationBody).toBe(
      "Personal introduction.\n\n%%zt-managed%%\nManaged Better figures.\n> [!quote]\n> Use readable figures.\n\n%%/zt-managed%%\n\nPersonal conclusion.\n",
    );
    expect(parse(result.frontmatterBlock!)).toEqual({
      title: "Better figures",
      private: "Keep this",
      number: 7,
      tags: ["mine", "review"],
      "zotero-key": "MAIN2345",
      "zotlit-profile": "Paper (paper)",
      "zotlit-csl": "numeric",
    });
    expect(fixture.vault.contents.get("notes/paper.md")).toBe(SAVED_NOTE);
    for (const write of Object.values(fixture.writes))
      expect(write).not.toHaveBeenCalled();
  });

  it("updates an open note's unsaved text, as the real update does", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    fixture.host
      .openInEditor(fixture.host.file("notes/paper.md"))
      .edit(
        SAVED_NOTE.replace("Personal introduction.", "Typed introduction."),
      );
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    expect(result.creationBody).toContain("Typed introduction.");
  });

  it("uses the synthesized form when no Literature Note exists and keeps a real note with no region", async () => {
    await using fixture = await createRenderFixture();
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    expect(result.creationBody).toContain("# Better figures");
    expect(result.creationBody).toContain("Personal space.");
    expect(
      previewBaseline("Personal note.\n", "A new note.", "Replacement").body,
    ).toBe("Personal note.\n");
  });

  it("runs Eta and JavaScript only when the installed TemplateService gate allows them", async () => {
    await using fixture = await createRenderFixture();
    const eta = `---
id: eta-paper
name: Eta paper
version: 1.0.0
contract: 5
language: eta
filename: '<%= zt.title %>'
frontmatter: []
---
<%= zt.title %>
--- zotlit:annotation ---
<%= zt.text %>`;
    const gated = await renderPreviewProfile(fixture.deps, {
      source: eta,
      snapshot: fixture.snapshot,
    });
    expect(gated.creationBody).toBeNull();
    expect(gated.diagnostics[0]?.message).toContain("JavaScript templates");
    await using enabled = await createRenderFixture({ javascript: true });
    const rendered = await renderPreviewProfile(enabled.deps, {
      source: eta,
      snapshot: enabled.snapshot,
    });
    expect(rendered.creationBody?.trim()).toBe("Better figures");
    expect(rendered.filename).toBe("Better figures");
    expect(rendered.diagnostics).toEqual([]);
  });

  it("reports a JavaScript property at its authored row and runs it after consent", async () => {
    await using fixture = await createRenderFixture();
    const source = PROFILE_SOURCE.replace(
      "expr: zt.title",
      'js: zt.title + "!"',
    );
    const gated = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(gated.diagnostics).toContainEqual(
      expect.objectContaining({
        part: "properties",
        position: 1,
        code: "javascript-templates-off",
      }),
    );
    await using enabled = await createRenderFixture({ javascript: true });
    const rendered = await renderPreviewProfile(enabled.deps, {
      source,
      snapshot: enabled.snapshot,
    });
    expect(rendered.properties[0]?.value).toBe("Better figures!");
    expect(rendered.diagnostics).toEqual([]);
  });

  it("keeps selected built-in examples separate from the real annotation", async () => {
    await using fixture = await createRenderFixture();
    const example = SAMPLE_ANNOTATIONS[0]!;
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      annotation: example,
    });
    expect(result.annotation).toContain(
      "Clear methods make research easier to reproduce.",
    );
    expect(result.annotation).not.toContain("Use readable figures.");
    expect(result.annotationId).toBe(example.id);
  });

  it("shows formatted citation text from an unsaved style change, not only its property", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    const source = PROFILE_SOURCE.replace(
      "Personal space.",
      "See [@figures2014].",
    );
    const numeric = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    const author = await renderPreviewProfile(fixture.deps, {
      source: source.replace(
        "citationStyle: numeric",
        "citationStyle: author-date",
      ),
      snapshot: fixture.snapshot,
    });
    expect(numeric.diagnostics).toEqual([]);
    expect(author.diagnostics).toEqual([]);
    expect(numeric.citations[0]?.text.content).toEqual([
      { t: "Str", c: "[1]" },
    ]);
    expect(author.citations[0]?.text.content).toEqual([
      { t: "Str", c: "(Rougier 2014)" },
    ]);
    expect(fixture.renderCitations).toHaveBeenLastCalledWith(
      [[expect.objectContaining({ citationId: "MAIN2345" })]],
      [expect.objectContaining({ id: "MAIN2345", title: "Better figures" })],
      { styleId: "author-date", locale: null },
    );
    expect(fixture.vault.contents.get("notes/paper.md")).toBe(SAVED_NOTE);
  });

  it("places citations after an inline footnote in the draft body", async () => {
    await using fixture = await createRenderFixture({});
    const markdown =
      "First [@figures2014]. Foot^[note [@figures2014, p. 3]] then [@figures2014].";
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace("Personal space.", markdown),
      snapshot: fixture.snapshot,
    });
    const el = document.createElement("div");
    el.innerHTML =
      '<p>First [@figures2014]. Foot<sup class="footnote-ref">1</sup> then [@figures2014].</p><section class="footnotes"><ol><li>note [@figures2014, p. 3]</li></ol></section>';
    await presentCitations(el, result.citations, {
      markdown: result.creationBody!,
      parseElements: result.parseElements,
    });
    expect(el.querySelector("p")!.children).toHaveLength(3);
    expect(el.querySelector("li")!.children).toHaveLength(1);
  });

  it("leaves the escaped key in a draft and places both real citations", async () => {
    await using fixture = await createRenderFixture({});
    const markdown = "\\@figures2014 then @figures2014 and @figures2014";
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace("Personal space.", markdown),
      snapshot: fixture.snapshot,
    });
    const element = document.createElement("div");
    element.textContent = markdown.slice(1);
    await presentCitations(element, result.citations, {
      markdown: result.creationBody!,
      parseElements: result.parseElements,
    });
    expect(
      Array.from(element.children, (node) => node.previousSibling?.nodeValue),
    ).toEqual(["@figures2014 then ", " and "]);
  });

  it("renders an inherited style while keeping the note's style stamp sparse", async () => {
    await using fixture = await createRenderFixture({
      defaultStyle: "author-date",
    });
    const source = PROFILE_SOURCE.replace(
      "citationStyle: numeric\n",
      "",
    ).replace("Personal space.", "See [@figures2014].");
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(result.diagnostics).toEqual([]);
    expect(parse(result.frontmatterBlock!)).not.toHaveProperty("zotlit-csl");
    expect(fixture.renderCitations).toHaveBeenCalledWith(
      [[expect.objectContaining({ citationId: "MAIN2345" })]],
      expect.any(Array),
      { styleId: "author-date", locale: null },
    );
  });

  it("uses the real note's document language and stops CSL for an invalid language", async () => {
    const source = PROFILE_SOURCE.replace(
      "Managed {{ zt.title }}.",
      "See [@figures2014].",
    );
    await using fixture = await createRenderFixture({
      existing: SAVED_NOTE.replace(
        "title: Old title",
        "title: Old title\nlang: de-DE",
      ),
    });
    const result = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    expect(result.diagnostics).toEqual([]);
    expect(fixture.renderCitations).toHaveBeenCalledWith(
      [[expect.objectContaining({ citationId: "MAIN2345" })]],
      expect.any(Array),
      { styleId: "numeric", locale: "de-DE" },
    );
    await using invalid = await createRenderFixture({
      existing: SAVED_NOTE.replace(
        "title: Old title",
        "title: Old title\nlang: 7",
      ),
    });
    const failed = await renderPreviewProfile(invalid.deps, {
      source,
      snapshot: invalid.snapshot,
      mode: "update",
    });
    expect(failed.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "citation-style-error",
        message: "This note's document language is invalid",
      }),
    );
    expect(invalid.renderCitations).not.toHaveBeenCalled();
  });

  it.each(["", "#cite:locator=3"])(
    "formats native Literature Note links with '%s' through the same draft presentation and retains their target",
    async (fragment) => {
      await using fixture = await createRenderFixture({
        existing: SAVED_NOTE,
        wikilinks: true,
      });
      const target = `notes/paper.md${fragment}`;
      const result = await renderPreviewProfile(fixture.deps, {
        source: PROFILE_SOURCE.replace("Personal space.", `[[${target}]]`),
        snapshot: fixture.snapshot,
      });
      expect(result.diagnostics).toEqual([]);
      const element = document.createElement("div");
      element.innerHTML = `<a class="internal-link" data-href="${target}" href="${target}">${target}</a>`;
      await presentCitations(element, result.citations, {
        markdown: `[[${target}]]`,
        parseElements: result.parseElements,
      });
      expect(result.citations[0]?.text.content).toEqual([
        { t: "Str", c: "[1]" },
      ]);
      expect(element.querySelector("a")?.getAttribute("href")).toBe(target);
      expect(result.citations[0]?.links[0]?.citation.item.citekey).toBe(
        "figures2014",
      );
    },
  );

  it("shows update mode the body the preparation rendered, without a second render", async () => {
    await using fixture = await createRenderFixture({ javascript: true });
    const counting = `---
id: counting-paper
name: Counting paper
version: 1.0.0
contract: 5
language: eta
filename: '<%= zt.title %>'
frontmatter: []
---
Body render <%= (globalThis.${BODY_RENDERS} = (globalThis.${BODY_RENDERS} ?? 0) + 1) %>
--- zotlit:annotation ---
<%= zt.text %>`;
    try {
      const result = await renderPreviewProfile(fixture.deps, {
        source: counting,
        snapshot: fixture.snapshot,
        mode: "update",
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.creationBody?.trim()).toBe("Body render 1");
    } finally {
      delete (globalThis as Record<string, unknown>)[BODY_RENDERS];
    }
  });

  it("ignores citations in code and comments", async () => {
    await using fixture = await createRenderFixture();
    const source = PROFILE_SOURCE.replace(
      "Personal space.",
      "`[@figures2014]`\n\n%% [@figures2014] %%",
    );
    await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
    });
    expect(fixture.renderCitations).not.toHaveBeenCalled();
  });
});

describe("Citation Preview rendering", () => {
  it("reads a real Item from the database, not from the snapshot it was chosen with", async () => {
    await using fixture = await createRenderFixture();
    fixture.client.sqlite.exec(
      "update itemDataValues set value = 'Readable figures' where valueID = 1;",
    );

    const result = await renderPreviewTemplate(fixture.deps, {
      source: "{{ zt.items[0].title }}",
      snapshot: fixture.snapshot,
      citation: { variant: "main", example: null },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.citation).toBe("Readable figures");
  });
});

describe("renderRegisteredPartial", () => {
  it("reads the caller's own annotation data under the Annotation context, unlike the Note context", async () => {
    await using fixture = await createRenderFixture({
      partials: { "venue-line": "Page {{ zt.pageLabel }}" },
    });
    const { example } = annotationSamples(fixture.snapshot, null);
    const request = {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      annotation: example,
    };

    const underAnnotation = await renderRegisteredPartial(
      fixture.deps,
      request,
      { name: "venue-line", context: "annotation", profile: null },
    );
    const underNote = await renderRegisteredPartial(fixture.deps, request, {
      name: "venue-line",
      context: "note",
      profile: null,
    });

    expect(underAnnotation).toBe("Page 2");
    expect(underNote).not.toBe(underAnnotation);
  });

  it("renders from a partial document's own source, which names no Profile", async () => {
    await using fixture = await createRenderFixture({
      partials: { "venue-line": "Venue {{ zt.title }}" },
    });

    const rendered = await renderRegisteredPartial(
      fixture.deps,
      {
        source: "---\nlanguage: liquid\n---\nVenue {{ zt.title }}",
        snapshot: fixture.snapshot,
      },
      { name: "venue-line", context: "note", profile: null },
    );

    expect(rendered).toBe("Venue Better figures");
  });

  it("fails as unavailable data when the Annotation context has no Annotation chosen", async () => {
    await using fixture = await createRenderFixture({
      partials: { "venue-line": "Page {{ zt.pageLabel }}" },
    });

    await expect(
      renderRegisteredPartial(
        fixture.deps,
        { source: PROFILE_SOURCE, snapshot: fixture.snapshot },
        { name: "venue-line", context: "annotation", profile: null },
      ),
    ).rejects.toMatchObject({
      _tag: "PreviewDataUnavailable",
    });
  });
});

describe("retained output metadata", () => {
  const kept: PreviewRenderResult = {
    ...emptyRender({ sourceRevision: "first", snapshotRevision: "paper" }),
    creationBody: "First note [@paper]",
    managedRegion: "First note [@paper]",
    annotation: "First highlight [@paper]",
    annotationCitation: "(Author, 2020)",
    sourcePath: "notes/paper.md",
    citations: [
      {
        start: 11,
        source: "First note",
        links: [],
        display: null,
        keys: [],
        serials: [],
        text: { content: [], citations: [] },
      },
    ],
    annotationCitations: [
      {
        start: 16,
        source: "First highlight",
        links: [],
        display: null,
        keys: [],
        serials: [],
        text: { content: [], citations: [] },
      },
    ],
  };

  it("keeps note metadata while publishing a successful Annotation after a Property failure", () => {
    const result: PreviewRenderResult = {
      ...emptyRender({ sourceRevision: "second", snapshotRevision: "paper" }),
      annotation: "New highlight [@paper]",
      annotationCitation: "(Author, 2021)",
      sourcePath: "notes/renamed-paper.md",
      citations: [],
      annotationCitations: [
        {
          start: 14,
          source: "New highlight",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      diagnostics: [{ code: "property-error", part: "properties" }],
    };

    expect(retainPreviewOutputs(kept, result)).toMatchObject({
      creationBody: "First note [@paper]",
      managedRegion: "First note [@paper]",
      sourcePath: "notes/paper.md",
      citations: [
        {
          start: 11,
          source: "First note",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      annotation: "New highlight [@paper]",
      annotationSourcePath: "notes/renamed-paper.md",
      annotationCitation: "(Author, 2021)",
      annotationCitations: [
        {
          start: 14,
          source: "New highlight",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      sourceRevision: "second",
      diagnostics: [{ code: "property-error", part: "properties" }],
    });
  });

  it("keeps Annotation metadata while publishing a successful note", () => {
    const result: PreviewRenderResult = {
      ...emptyRender({ sourceRevision: "second", snapshotRevision: "paper" }),
      creationBody: "New note [@paper]",
      managedRegion: "New note [@paper]",
      sourcePath: "notes/renamed-paper.md",
      citations: [
        {
          start: 9,
          source: "New note",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      annotationCitations: [],
      diagnostics: [{ code: "render-error", part: "annotation" }],
    };

    expect(retainPreviewOutputs(kept, result)).toMatchObject({
      creationBody: "New note [@paper]",
      managedRegion: "New note [@paper]",
      sourcePath: "notes/renamed-paper.md",
      citations: [
        {
          start: 9,
          source: "New note",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      annotation: "First highlight [@paper]",
      annotationSourcePath: "notes/paper.md",
      annotationCitation: "(Author, 2020)",
      annotationCitations: [
        {
          start: 16,
          source: "First highlight",
          links: [],
          display: null,
          keys: [],
          serials: [],
          text: { content: [], citations: [] },
        },
      ],
      sourceRevision: "second",
      diagnostics: [{ code: "render-error", part: "annotation" }],
    });
  });

  it("replaces metadata with successful empty output and with another selection", () => {
    const empty = {
      ...kept,
      creationBody: "",
      annotation: "",
      citations: [],
      annotationCitations: [],
    };
    expect(retainPreviewOutputs(kept, empty)).toBe(empty);

    const other = {
      ...empty,
      ...emptyRender({ sourceRevision: "second", snapshotRevision: "other" }),
    };
    expect(retainPreviewOutputs(kept, other)).toBe(other);
  });
});
