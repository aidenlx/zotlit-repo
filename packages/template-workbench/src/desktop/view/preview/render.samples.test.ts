import { describe, expect, it } from "vitest";

import { matching } from "#__fixtures__/matching.ts";
import { livePreview } from "#__fixtures__/view/preview/live-render.ts";
import { WorkbenchDocumentController } from "#core/document/index.ts";
import {
  currentSliceSite,
  DEFAULT_PROFILE_SOURCE,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "#core/render/index.ts";
import { ANNOTATION_LIST_PROFILE_SOURCE } from "#core/render/test-profiles.ts";
import { workbenchDiagnoses } from "#obsidian/workbench-ui/problems.ts";

const render = livePreview();

describe("a Profile over the Sample Items", () => {
  it("locates a runtime error's traced expression for highlighting", async () => {
    const expression = '{{ "bad" | pandoc_cite }}';
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "## Annotations",
      expression,
    );
    const result = await render(source, SAMPLE_ITEMS[1]!);
    expect(result.diagnostics[0]).toMatchObject({
      code: "render-error",
      sourceSite: {
        from: source.indexOf(expression),
        to: source.indexOf(expression) + expression.length,
      },
    });
  });

  it.each([
    {
      place: "the note template",
      from: "# {{ zt.title }}",
      to: "# {{ zt.libraryID }}",
    },
    {
      place: "the note name",
      from: "{{ zt.citationKey",
      to: "{{ zt.libraryID",
    },
    {
      place: "the annotation section",
      from: "{{ zt.imgLink | embed }}{{ zt.text }}",
      to: "{{ zt.libraryID }}",
    },
    {
      place: "the parent of an annotation",
      from: "{{ zt.imgLink | embed }}{{ zt.text }}",
      to: "{{ zt.parentItem.libraryID }}",
    },
  ])(
    "names the field that replaces a removed one in $place",
    async ({ from, to }) => {
      const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(from, to);
      expect(source).not.toBe(ANNOTATION_LIST_PROFILE_SOURCE);
      const { diagnostics } = await render(source, SAMPLE_ITEMS[1]!);
      expect(diagnostics).toMatchObject([
        {
          code: "removed-field",
          params: { field: "libraryID", replacement: "groupID" },
        },
      ]);
    },
  );

  it("places a removed field at the expression that reads it", async () => {
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "## Annotations",
      "{{ zt.libraryID }}",
    );
    const { diagnostics } = await render(source, SAMPLE_ITEMS[1]!);
    const { from, to } = diagnostics[0]!.sourceSite!;
    expect(source.slice(from, to)).toBe("zt.libraryID");
  });

  it.each([
    ["JSON-e", 'value: {"$eval":"zt.libraryID"}'],
    ["Liquid", "expr: zt.libraryID"],
  ])(
    "names the field that replaces a removed one in a %s property",
    async (_language, value) => {
      const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
        'value: {"$eval":"zt.citationKey"}',
        value,
      );
      expect(source).not.toBe(ANNOTATION_LIST_PROFILE_SOURCE);
      const { diagnostics } = await render(source, SAMPLE_ITEMS[1]!);
      expect(diagnostics).toMatchObject([
        {
          code: "property-error",
          params: {
            key: "citekey",
            field: "libraryID",
            replacement: "groupID",
          },
        },
      ]);
    },
  );

  it("renders the default Profile and the annotation-listing Profile over every Sample Item without diagnostics", async () => {
    for (const source of [
      DEFAULT_PROFILE_SOURCE,
      ANNOTATION_LIST_PROFILE_SOURCE,
    ])
      for (const sample of SAMPLE_ITEMS) {
        const result = await render(source, sample);

        expect(result.diagnostics).toEqual([]);
        expect(result.filename).toBeTruthy();
        expect(result.creationBody).toContain(sample.item.title);
      }
  });

  it("previews a free filename without exposing the collision marker", async () => {
    expect(
      (await render(ANNOTATION_LIST_PROFILE_SOURCE, SAMPLE_ITEMS[0]!)).filename,
    ).toBe("ioannidisWhyMost2005");
  });

  it("resolves the note path the way note creation writes it", async () => {
    const withName = (filename: string) =>
      ANNOTATION_LIST_PROFILE_SOURCE.replace(
        /^filename: .*$/m,
        `filename: '${filename}'`,
      );
    expect(
      (await render(ANNOTATION_LIST_PROFILE_SOURCE, SAMPLE_ITEMS[0]!)).notePath,
    ).toBe("ioannidisWhyMost2005");
    const routed = await render(
      withName("{{ zt.citationKey }}/Why: most?{% suffix %}"),
      SAMPLE_ITEMS[0]!,
    );
    expect(routed.filename).toBe("ioannidisWhyMost2005/Why: most?");
    expect(routed.notePath).toBe("ioannidisWhyMost2005/Why_ most_");
    const empty = await render(withName("{% suffix %}"), SAMPLE_ITEMS[0]!);
    expect(empty.filename).toBe("");
    expect(empty.notePath).toBeNull();
  });

  it("renders fixed property text without YAML quoting and restores its field with undo", async () => {
    const controller = new WorkbenchDocumentController(
      ANNOTATION_LIST_PROFILE_SOURCE,
    );
    const text = 'To read: John\'s "paper"';
    controller.editManagedEntry({
      action: "language",
      position: 1,
      language: "value",
      text,
    });
    const result = await render(controller.source, SAMPLE_ITEMS[0]!);
    expect(result.diagnostics).toEqual([]);
    expect(result.fold.find(({ key }) => key === "title")?.value).toBe(text);
    controller.editManagedEntry({
      action: "language",
      position: 1,
      language: "value",
    });
    expect(
      (await render(controller.source, SAMPLE_ITEMS[0]!)).fold.find(
        ({ key }) => key === "title",
      )?.value,
    ).toBe("Why Most Published Research Findings Are False");
    controller.undo();
    expect(
      (await render(controller.source, SAMPLE_ITEMS[0]!)).fold.find(
        ({ key }) => key === "title",
      )?.value,
    ).toBe(text);
    controller.undo();
    expect(controller.source).toBe(ANNOTATION_LIST_PROFILE_SOURCE);
  });

  it("locates each rendered highlight inside the note it produced", async () => {
    const sample = SAMPLE_ITEMS[1]!;
    const result = await render(ANNOTATION_LIST_PROFILE_SOURCE, sample);
    const body = result.creationBody!;

    expect(sample.roots.annotations.length).toBeGreaterThan(0);
    expect(result.annotationRanges).toHaveLength(
      sample.roots.annotations.length,
    );
    let last = 0;
    for (const [index, { from, to }] of result.annotationRanges.entries()) {
      expect(from).toBeGreaterThanOrEqual(last);
      expect(to).toBeGreaterThan(from);
      expect(body.slice(from, to)).toContain(
        sample.roots.annotations[index]!.text as string,
      );
      last = to;
    }
  });

  it("repairs a blamed template at its one call, and names none where two spell it", async () => {
    const withPartial = (body: string) =>
      ANNOTATION_LIST_PROFILE_SOURCE.replace(
        "filename:",
        [
          "partials:",
          "  - name: venue-line",
          "    language: liquid",
          "    source: '{{ zt.title | bogus_filter }}'",
          "filename:",
        ].join("\n"),
      ).replace("# {{ zt.title }}", body);
    const call = "{% render 'venue-line' %}";
    const one = withPartial(call);

    const single = (await render(one, SAMPLE_ITEMS[0]!)).diagnostics[0]!;
    expect(single.engine).toEqual({
      template: "venue-line",
      line: 1,
      column: 1,
    });
    expect(single.callSite).toEqual({
      from: one.indexOf(call),
      to: one.indexOf(call) + call.length,
    });

    const several = (
      await render(withPartial(`${call}\n${call}`), SAMPLE_ITEMS[0]!)
    ).diagnostics[0]!;
    expect(several.engine).toEqual(single.engine);
    expect(several.callSite).toBeUndefined();
  });

  it("keeps a selected problem after an edit above the failing call", async () => {
    const call = "{% render 'venue-line' %}";
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "filename:",
      [
        "partials:",
        "  - name: venue-line",
        "    language: liquid",
        "    source: '{{ zt.title | pandoc_cite }}'",
        "filename:",
      ].join("\n"),
    ).replace("# {{ zt.title }}", call);
    const edited = source.replace(call, `A new line.\n${call}`);
    const before = await render(source, SAMPLE_ITEMS[0]!);
    const after = await render(edited, SAMPLE_ITEMS[0]!);
    expect(before.diagnostics[0]!.callSite?.from).toBe(source.indexOf(call));
    expect(after.diagnostics[0]!.callSite?.from).toBe(edited.indexOf(call));

    const [selected] = workbenchDiagnoses([], before.diagnostics);
    expect(
      workbenchDiagnoses([], after.diagnostics).map(({ id }) => id),
    ).toEqual([selected!.id]);
  });

  it("keeps the note preview when a broken format is never called", async () => {
    const silent = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "{% render_annotation annotation %}\n",
      "",
    ).replace("{{ zt.imgLink | embed }}{{ zt.text }}", "{% if zt.text %}");
    const result = await render(silent, SAMPLE_ITEMS[1]!, {
      annotation: SAMPLE_ANNOTATIONS[0]!,
    });

    expect(result.creationBody).toContain("## Annotations");
    expect(result.annotation).toBeNull();
    expect(result.diagnostics.map(({ part }) => part)).toEqual(["annotation"]);
  });

  it("keeps successful note output and its marks when only the selected example fails", async () => {
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "{{ zt.imgLink | embed }}{{ zt.text }}",
      "{% if zt.type == 'note' %}{% render 'missing-example' %}{% endif %}{{ zt.text }}",
    );
    const result = await render(source, SAMPLE_ITEMS[1]!, {
      annotation: SAMPLE_ANNOTATIONS[2]!,
    });
    expect(result.annotation).toBeNull();
    expect(result.creationBody).toContain(
      "# Designing reproducible research interfaces",
    );
    expect(
      result.annotationRanges.map(({ from, to }) =>
        result.creationBody!.slice(from, to),
      ),
    ).toEqual(
      SAMPLE_ITEMS[1]!.roots.annotations.map(({ text }) =>
        matching(expect.stringContaining(String(text))),
      ),
    );
    expect(result.diagnostics.map(({ part }) => part)).toEqual(["annotation"]);
  });

  it("names the note name as the part that failed and leaves the rest on screen", async () => {
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "{{ zt.citationKey | default: zt.DOI | default: zt.title | default: zt.key }}{% suffix %}",
      "{% for tag i zt.tags %}{{ tag }}{% endfor %}",
    );
    expect(source).not.toBe(ANNOTATION_LIST_PROFILE_SOURCE);
    const result = await render(source, SAMPLE_ITEMS[0]!);

    expect(result.filename).toBeNull();
    expect(result.creationBody).toContain(
      "# Why Most Published Research Findings Are False",
    );
    expect(result.managedRegion).not.toBeNull();
    expect(result.properties.map(({ key }) => key)).toContain("title");
    expect(result.diagnostics.map(({ code, part }) => [code, part])).toEqual([
      ["liquid-syntax-error", "filename"],
    ]);
    const failure = result.diagnostics[0]!;
    expect(failure.sourceSite).toBeUndefined();
    const pane = new WorkbenchDocumentController(source).sliceText("filename");
    const site = currentSliceSite(failure, pane)!;
    expect(pane.slice(site.from, site.to)).toBe("{% for tag i zt.tags %}");
  });

  it("marks a note name YAML wrote as a block scalar, and names no other pane", async () => {
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "filename: '{{ zt.citationKey | default: zt.DOI | default: zt.title | default: zt.key }}{% suffix %}'",
      `filename: |\n  {% assign part = "book-details" %}{% render part %}`,
    ).replace(
      "# {{ zt.title }}",
      "{% if false %}{% render 'book-details' %}{% endif %}# {{ zt.title }}",
    );
    const result = await render(source, SAMPLE_ITEMS[0]!);

    const failure = result.diagnostics[0]!;
    expect(failure.part).toBe("filename");
    expect(failure.callSite).toBeUndefined();
    const pane = new WorkbenchDocumentController(source).sliceText("filename");
    const site = currentSliceSite(failure, pane)!;
    expect(pane.slice(site.from, site.to)).toBe("{% render part %}");
  });

  it("locates no highlight when the note calls the format nowhere", async () => {
    const silent = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "{% render_annotation annotation %}\n",
      "",
    );

    expect((await render(silent, SAMPLE_ITEMS[1]!)).annotationRanges).toEqual(
      [],
    );
  });
});

const ROWS_PROFILE = ANNOTATION_LIST_PROFILE_SOURCE.replace(
  "---\n# {{ zt.title }}",
  `  - value: { title: 'From the spread', kind: { $eval: 'zt.itemType' } }
    merge: replace
  - key: broken
    value: { $eval: 'zt.nowhere.deep' }
    merge: replace
  - key: computed
    js: zt.title
    merge: replace
---
# {{ zt.title }}`,
);

const MERGE_PROFILE = ANNOTATION_LIST_PROFILE_SOURCE.replace(
  "---\n# {{ zt.title }}",
  `  - key: doi
    expr: zt.nowhere
    merge: replace
  - value: { doi: { $eval: 'zt.title' } }
    merge: replace
  - key: tags
    expr: zt.title
    merge: replace
  - value: { tags: { $eval: '[zt.title]' } }
    merge: append
---
# {{ zt.title }}`,
);

describe("Managed Frontmatter rows", () => {
  const sample = SAMPLE_ITEMS[0]!;

  it("stamps every produced field with the entry that produced it", async () => {
    const result = await render(ROWS_PROFILE, sample);

    expect(
      result.properties.map(({ position, key }) => [position, key]),
    ).toEqual([
      [1, "title"],
      [2, "related"],
      [3, "collections"],
      [4, "citekey"],
      [5, "title"],
      [5, "kind"],
    ]);
  });

  it("folds the contributions in first-producer order", async () => {
    const result = await render(ROWS_PROFILE, sample);

    expect(result.fold.map(({ position, key }) => [position, key])).toEqual([
      [1, "title"],
      [2, "related"],
      [3, "collections"],
      [4, "citekey"],
      [5, "kind"],
      [0, "zotero-key"],
    ]);
    expect(result.fold[0]?.value).toBe("From the spread");
  });

  it("names the entry every property diagnostic came from", async () => {
    const result = await render(ROWS_PROFILE, sample);

    expect(
      result.diagnostics.map(({ code, part, position }) => ({
        code,
        part,
        position,
      })),
    ).toEqual([
      { code: "property-error", part: "properties", position: 6 },
      { code: "javascript-templates-off", part: "properties", position: 7 },
    ]);
    expect(result.diagnostics[0]?.message).toContain("broken");
    expect(result.diagnostics[1]?.params).toEqual({ key: "computed" });
  });

  it("folds a key with the value of the entry that produced it, not the one that tried", async () => {
    const result = await render(MERGE_PROFILE, sample);

    expect(result.properties.filter(({ key }) => key === "doi")).toMatchObject([
      { position: 5, missing: true },
      { position: 6 },
    ]);
    expect(result.fold.find(({ key }) => key === "doi")).toMatchObject({
      value: sample.item.title,
    });
  });

  it("names the entry whose append the fold could not take", async () => {
    const result = await render(MERGE_PROFILE, sample);

    expect(result.diagnostics).toMatchObject([
      {
        code: "property-append-conflict",
        params: { key: "tags" },
        part: "properties",
        position: 8,
      },
    ]);
    expect(result.fold.find(({ key }) => key === "tags")).toMatchObject({
      position: 7,
    });
  });
});

describe("an Eta Profile over a Sample Item", () => {
  const renderEta = livePreview({ javascript: true });

  it("names the field that replaces a removed one", async () => {
    const { diagnostics } = await renderEta(
      `---
id: reading
name: Reading
version: 1.0.0
contract: 2
filename: note
language: eta
---
# <%= zt.libraryID %>
--- zotlit:annotation ---
<%= zt.text %>
`,
      SAMPLE_ITEMS[0]!,
    );

    expect(diagnostics).toMatchObject([
      {
        code: "removed-field",
        params: { field: "libraryID", replacement: "groupID" },
      },
    ]);
  });
});
