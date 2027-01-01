import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { matching } from "#__fixtures__/matching.ts";
import {
  DATE_ADDED_SETTINGS_FIELDS,
  FIRST_QUOTE,
  listChangingSource,
  LITERATURE_FOLDER,
  realCreate,
  realUpdate,
  reversingSource,
  SECOND_QUOTE,
  SOURCE_WITHOUT_FRONTMATTER_KEY,
  splitNote,
  STAMPED_NOTE,
  twoAnnotations,
} from "#__fixtures__/view/preview/real-notes.ts";
import {
  createRenderFixture,
  PROFILE_SOURCE,
  renderPreviewProfile,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";
import { propertyText } from "#obsidian/workbench-ui/property-list.tsx";

const BREAK = '<% throw new Error("This part cannot render") %>';

const EXPECTED_BLOCK = `title: Better figures
tags:
  - review
zotero-key: MAIN2345
zotlit-profile: Paper (paper)
zotlit-csl: numeric
`;

describe("Note Preview fidelity against the real create and update paths", () => {
  it("shows the filename, Properties block, key order, and body the created note carries", async () => {
    await using fixture = await createRenderFixture();
    const preview = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "create",
    });
    const { result, written } = await realCreate(fixture);

    expect(result.outcome).toBe("created");
    expect(written!.path).toBe(`${LITERATURE_FOLDER}/${preview.filename}.md`);
    const note = splitNote(written!.content);
    expect(note.block).toBe(EXPECTED_BLOCK);
    expect(preview.frontmatterBlock).toBe(note.block);
    expect(preview.creationBody).toBe(note.body);
  });

  it("shows the saved note's own Properties in update mode, not the created block", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    const update = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    const { written } = await realCreate(fixture);

    expect(update.creationBody).toBe(
      "Personal introduction.\n\n%%zt-managed%%\nManaged Better figures.\n> [!quote]\n> Use readable figures.\n\n%%/zt-managed%%\n\nPersonal conclusion.\n",
    );
    expect(update.frontmatterBlock).not.toBe(splitNote(written!.content).block);
    expect(parse(update.frontmatterBlock!)).toEqual({
      title: "Better figures",
      private: "Keep this",
      number: 7,
      tags: ["mine", "review"],
      "zotero-key": "MAIN2345",
      "zotlit-profile": "Paper (paper)",
      "zotlit-csl": "numeric",
    });
  });

  it("keeps rendering a note whose Managed Frontmatter field fails, where create refuses", async () => {
    await using fixture = await createRenderFixture({ javascript: true });
    const source = PROFILE_SOURCE.replace(
      "expr: zt.title",
      "js: zt.missing.deep",
    );
    const preview = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
      mode: "create",
    });
    const { result, written } = await realCreate(fixture, source);

    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "property-error",
        part: "properties",
        position: 1,
        params: {
          key: "title",
          detail: "Cannot read properties of undefined (reading 'deep')",
        },
      }),
    );
    expect(preview.creationBody).toContain("# Better figures");
    expect(preview.properties.map(({ key }) => key)).toEqual(["tags"]);
    expect(written).toBeUndefined();
    expect(result).toEqual({
      outcome: "refused",
      diagnostic: matching(
        expect.objectContaining({
          code: "managed-frontmatter-refused",
          failures: [expect.objectContaining({ field: "title" })],
        }),
      ),
    });
  });

  it("carries a draft manifest's label and citation style into the preview through the shared resolver", async () => {
    await using fixture = await createRenderFixture({
      defaultStyle: "numeric",
    });
    const draft = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace("name: Paper", "name: Draft paper")
        .replace("citationStyle: numeric", "citationStyle: author-date")
        .replace("filename:", "folder: Drafts\nfilename:")
        .replace("Personal space.", "See [@figures2014]."),
      snapshot: fixture.snapshot,
      mode: "create",
    });

    expect(draft.diagnostics).toEqual([]);
    expect(parse(draft.frontmatterBlock!)).toMatchObject({
      "zotlit-profile": "Draft paper (paper)",
      "zotlit-csl": "author-date",
    });
    expect(draft.filename).toBe("Better figures");
    expect(fixture.renderCitations).toHaveBeenCalledWith(
      [[expect.objectContaining({ citationId: "MAIN2345" })]],
      expect.any(Array),
      { styleId: "author-date", locale: null },
    );
  });

  it.each([
    {
      what: "the managed block",
      source: reversingSource(),
      quotes: [SECOND_QUOTE, FIRST_QUOTE],
    },
    {
      what: "a property and the managed block",
      source: reversingSource("zt.annotations.reverse() && zt.title"),
      quotes: [FIRST_QUOTE, SECOND_QUOTE],
    },
  ])(
    "shows the note that an update writes when $what reverses a list in place",
    async ({ source, quotes }) => {
      await using fixture = await twoAnnotations();
      const preview = await renderPreviewProfile(fixture.deps, {
        source,
        snapshot: fixture.snapshot,
        mode: "update",
      });
      const note = splitNote(await realUpdate(fixture, source, STAMPED_NOTE));

      expect(preview.diagnostics).toEqual([]);
      expect(note.body).toContain(quotes.join(""));
      expect(preview.creationBody).toBe(note.body);
    },
  );

  it.each(["reverse", "sort", "pop"])(
    "shows the properties that an update writes when the managed block calls .%s() on a property's list",
    async (call) => {
      await using fixture = await twoAnnotations();
      const source = listChangingSource(call);
      const preview = await renderPreviewProfile(fixture.deps, {
        source,
        snapshot: fixture.snapshot,
        mode: "update",
      });
      const note = splitNote(await realUpdate(fixture, source, STAMPED_NOTE));
      const written = parse(note.block) as Record<string, unknown>;

      expect(preview.diagnostics).toEqual([]);
      expect(written.title).toEqual(["Thesis", "Methods"]);
      expect(parse(preview.frontmatterBlock!)).toEqual(written);
      expect(
        Object.fromEntries(preview.fold.map(({ key, value }) => [key, value])),
      ).toEqual(written);
      expect(preview.properties.map(({ value }) => value)).toEqual([
        written.title,
      ]);
      expect(preview.creationBody).toBe(note.body);
    },
  );

  it.each(["create", "update"] as const)(
    "shows the date that the real %s writes for a frontmatter field of the settings",
    async (mode) => {
      await using fixture = await twoAnnotations({
        frontmatterFields: DATE_ADDED_SETTINGS_FIELDS,
      });
      const source = SOURCE_WITHOUT_FRONTMATTER_KEY;
      const preview = await renderPreviewProfile(fixture.deps, {
        source,
        snapshot: fixture.snapshot,
        mode,
      });
      const note = splitNote(
        mode === "update"
          ? await realUpdate(fixture, source, STAMPED_NOTE)
          : (await realCreate(fixture, source)).written!.content,
      );
      const written = parse(note.block) as Record<string, unknown>;

      expect(preview.diagnostics).toEqual([]);
      expect(written.added).toBe("2024-01-01T00:00:00Z");
      expect(parse(preview.frontmatterBlock!)).toEqual(written);
      expect(
        propertyText(preview.fold.find(({ key }) => key === "added")!.value),
      ).toBe(written.added);
      expect(
        Object.fromEntries(preview.fold.map(({ key, value }) => [key, value])),
      ).toEqual(written);
      expect(preview.creationBody).toBe(note.body);
    },
  );

  it.each([
    {
      part: "the managed section",
      note: "has no managed region",
      existing: STAMPED_NOTE.replace(
        /%%zt-managed%%[\s\S]*%%\/zt-managed%%\n/,
        "",
      ),
      source: reversingSource().replace(
        "{% managed %}",
        `{% managed %}${BREAK}`,
      ),
    },
    {
      part: "the text before the managed section",
      note: "has a managed region",
      existing: STAMPED_NOTE,
      source: reversingSource().replace(
        "{% managed %}",
        `${BREAK}{% managed %}`,
      ),
    },
  ])(
    "shows the note that an update writes when $part cannot render and the note $note",
    async ({ existing, source }) => {
      await using fixture = await createRenderFixture({
        existing,
        javascript: true,
      });
      const note = splitNote(await realUpdate(fixture, source, existing));
      const preview = await renderPreviewProfile(fixture.deps, {
        source,
        snapshot: fixture.snapshot,
        mode: "update",
      });

      expect(preview.diagnostics).toEqual([]);
      expect(preview.creationBody).toBe(note.body);
      expect(preview.managedRegion !== null).toBe(
        existing.includes("%%zt-managed%%"),
      );
      expect(parse(preview.frontmatterBlock!)).toEqual(parse(note.block));
    },
  );

  it("names the item's note when the preview of a new note cannot render", async () => {
    await using fixture = await createRenderFixture({ existing: SAVED_NOTE });
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace(
        "Personal space.",
        '{{ "x" | pandoc_cite }}',
      ),
      snapshot: fixture.snapshot,
      mode: "create",
    });
    expect(result.creationBody).toBeNull();
    expect(result.sourcePath).toBe("notes/paper.md");
  });

  it("shows the updated note when the note index finishes after the preview starts", async () => {
    await using fixture = await createRenderFixture({
      existing: SAVED_NOTE,
      lateIndex: true,
    });
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    expect(result.sourcePath).toBe("notes/paper.md");
    expect(result.creationBody).toContain("Personal introduction.");
  });

  it.each(["create", "update"] as const)(
    "marks each annotation of the %s preview when the template reverses lists in place",
    async (mode) => {
      await using fixture = await twoAnnotations();
      const preview = await renderPreviewProfile(fixture.deps, {
        source: reversingSource(),
        snapshot: fixture.snapshot,
        mode,
      });

      expect(
        preview.annotationRanges.map(({ from, to }) =>
          preview.creationBody!.slice(from, to),
        ),
      ).toEqual([SECOND_QUOTE, FIRST_QUOTE]);
    },
  );
});
