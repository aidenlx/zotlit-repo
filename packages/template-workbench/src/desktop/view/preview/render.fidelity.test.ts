import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { matching } from "#__fixtures__/matching.ts";
import {
  DATE_ADDED_SETTINGS_FIELDS,
  FIRST_QUOTE,
  listChangingSource,
  LITERATURE_FOLDER,
  PARTS_THAT_AN_UPDATE_SKIPS,
  realCreate,
  realUpdate,
  RELATED_PATHS_PARTIAL,
  RELATED_PATHS_SOURCE,
  reversingSource,
  SECOND_QUOTE,
  seedRelatedPaper,
  SOURCE_WITHOUT_FRONTMATTER_KEY,
  splitNote,
  STAMPED_NOTE,
  twoAnnotations,
} from "#__fixtures__/view/preview/real-notes.ts";
import {
  createRenderFixture,
  PROFILE_SOURCE,
  renderPreviewProfile,
  renderRegisteredPartial,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";
import { propertyText } from "#obsidian/workbench-ui/property-list.tsx";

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

  it("shows the path that the created note gives a related item without a note", async () => {
    await using fixture = await createRenderFixture();
    seedRelatedPaper(fixture);
    const preview = await renderPreviewProfile(fixture.deps, {
      source: RELATED_PATHS_SOURCE,
      snapshot: fixture.snapshot,
      mode: "create",
    });
    const { written } = await realCreate(fixture, RELATED_PATHS_SOURCE);
    const note = splitNote(written!.content);

    expect(note.body).toContain("Drafts/Paper RELP2345.md");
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
    expect(fixture.readNote).toHaveBeenCalledWith(
      {
        citations: [[expect.objectContaining({ citationId: "MAIN2345" })]],
        items: [expect.objectContaining({ id: "MAIN2345" })],
      },
      { presentation: { styleId: "author-date", locale: null } },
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

  it.each(PARTS_THAT_AN_UPDATE_SKIPS)(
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
});

const PARTIAL_SOURCE = `---\nlanguage: liquid\n---\n${RELATED_PATHS_PARTIAL}`;

describe("the preview of a Shared Partial", () => {
  it.each([
    {
      from: "the chosen Profile",
      source: PARTIAL_SOURCE,
      profile: "PaperProfile",
    },
    {
      from: "the open Profile draft",
      source: RELATED_PATHS_SOURCE,
      profile: null,
    },
  ])(
    "names the note of a related item from $from",
    async ({ source, profile }) => {
      await using fixture = await createRenderFixture({
        partials: { "related-paths": RELATED_PATHS_PARTIAL },
        savedProfile: RELATED_PATHS_SOURCE,
      });
      seedRelatedPaper(fixture);

      const rendered = await renderRegisteredPartial(
        fixture.deps,
        { source, snapshot: fixture.snapshot },
        { name: "related-paths", context: "note", profile },
      );

      expect(rendered).toBe("Drafts/Paper RELP2345.md");
    },
  );
});
