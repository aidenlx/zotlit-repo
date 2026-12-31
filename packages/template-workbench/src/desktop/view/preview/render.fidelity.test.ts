import { Effect } from "effect";
import type { App } from "obsidian";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { getItemsByKey } from "@zotlit/db";
import { noteFeatureHandle } from "@zotlit/notes/__fixtures__/note-feature/note-feature.ts";
import type { NoteFeatureSources } from "@zotlit/notes/__fixtures__/note-feature/note-feature.ts";
import { profileReader } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import type { ProfileFixtureSettings } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import { defaults as settingsDefaults } from "@zotlit/notes/__fixtures__/settings.ts";
import type { CreateNoteResult } from "@zotlit/notes/obsidian/note-feature/types.ts";
import { seedProfileEntry } from "@zotlit/notes/obsidian/profile/service.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SourceOrigin } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";

import { matching } from "#__fixtures__/matching.ts";
import {
  createRenderFixture,
  PROFILE_SOURCE,
  SAVED_NOTE,
  renderPreviewProfile,
} from "#__fixtures__/view/preview/render.ts";

const LITERATURE_FOLDER = "notes";

const EXPECTED_BLOCK = `title: Better figures
tags:
  - review
zotero-key: MAIN2345
zotlit-profile: Paper (paper)
zotlit-csl: numeric
`;

function realNotes(
  fixture: Awaited<ReturnType<typeof createRenderFixture>>,
  stack: AsyncDisposableStack,
  options: { source: string; files?: Record<string, string> },
) {
  const document = fixture.deps.bridge.runSync(
    fixture.deps.templates.prepareLiteratureNoteTemplateSource(options.source),
  );
  const entry = seedProfileEntry(document.manifest, {
    document: "zotlit-profile.paper.md",
    path: "templates/zotlit-profile.paper.md",
  });
  const current: ProfileFixtureSettings = {
    ...settingsDefaults,
    "note.default-profile": {
      ...settingsDefaults["note.default-profile"],
      bindings: {
        ...settingsDefaults["note.default-profile"].bindings,
        "note.literature-folder": LITERATURE_FOLDER,
      },
    },
    profiles: [entry],
  };
  const host = createObsidianHost(options.files);
  const vault: object = host.vault;
  const metadataCache: object = host.metadataCache;
  const workspace: object = host.workspace;
  const app = stubService<App>("App", {
    vault: vault as App["vault"],
    metadataCache: metadataCache as App["metadataCache"],
    workspace: workspace as App["workspace"],
    fileManager: stubService<App["fileManager"]>("FileManager", {
      generateMarkdownLink: (target: { path: string }) => `[[${target.path}]]`,
      renameFile: async () => undefined,
    }),
  });
  const profile = profileReader(current, host.metadataCache);
  const template = stubService<NoteFeatureSources["template"]>("Template", {
    get frontmatterFields() {
      return fixture.deps.bridge.runSync(
        fixture.deps.templates.frontmatterFields,
      );
    },
    getLiteratureNoteTemplate: () => document,
    renderFilename: (data: object) => document.renderFilename(data),
    render: (name: string, data: object) =>
      fixture.deps.bridge.runSync(
        fixture.deps.templates.render(name as "note", data),
      ),
  });
  const noteIndex: NoteFeatureSources["noteIndex"] = {
    whenIndexed: async () => {},
    getNotesByItemKey: () => [],
    getImportedNoteByNoteKey: () => [],
  };
  const deps = stubService<NoteFeatureSources>("NoteFeatureSources", {
    profile,
    app,
    template,
    zoteroReads: fixture.zoteroReads,
    noteIndex,
    zoteroPref: { dataDir: "/Zotero", baseAttachmentPath: null },
    settings: stubService<NoteFeatureSources["settings"]>("PluginSettings", {
      current: Effect.succeed(current),
      update: () => Effect.succeed(current),
    }),
    attachmentImport: stubService<NoteFeatureSources["attachmentImport"]>(
      "AttachmentImport",
      {
        prepare: () =>
          Effect.succeed({
            decide: (path: string, origin: SourceOrigin) => ({
              approved: false,
              path,
              origin,
              reason: "no-trusted-root",
            }),
            resolveLink: () => () => "",
            flush: Effect.succeed({
              copied: 0,
              skipped: 0,
              missing: 0,
              blocked: 0,
              refused: 0,
            }),
            discard: Effect.void,
          }),
      },
    ),
  });

  return { host, entry, handle: noteFeatureHandle(deps, stack).handle };
}

async function realCreate(
  fixture: Awaited<ReturnType<typeof createRenderFixture>>,
  source: string = PROFILE_SOURCE,
): Promise<{
  result: CreateNoteResult;
  written: { path: string; content: string } | undefined;
}> {
  await using stack = new AsyncDisposableStack();
  const { host, entry, handle } = realNotes(fixture, stack, { source });
  const item = getItemsByKey(fixture.client, ["MAIN2345"], {
    libraryID: 1,
  })[0]!;
  const result = await handle.createNote(item, { profile: entry.id });
  const [file] = host.vault.getMarkdownFiles();
  return {
    result,
    written: file && { path: file.path, content: host.text(file.path)! },
  };
}

async function realUpdate(
  fixture: Awaited<ReturnType<typeof createRenderFixture>>,
  source: string,
  content: string,
): Promise<string> {
  await using stack = new AsyncDisposableStack();
  const path = `${LITERATURE_FOLDER}/paper.md`;
  const { host, handle } = realNotes(fixture, stack, {
    source,
    files: { [path]: content },
  });
  expect(
    await handle.updateNote(host.file(path), { indexedKey: "MAIN2345" }),
  ).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
  return host.text(path)!;
}

const STAMPED_NOTE = SAVED_NOTE.replace(
  "tags: [mine]",
  "tags: [mine]\nzotero-key: MAIN2345\nzotlit-profile: Paper (PaperProfile)",
);

const reversingSource = (property = "zt.title") => `---
id: PaperProfile
name: Paper
version: 1.0.0
contract: 5
language: eta
filename: '<%= zt.title %>'
frontmatter:
  - key: title
    merge: replace
    js: ${property}
---
{% managed %}<% for (const a of zt.annotations.reverse()) { %><%~ include("annotation", a) %><% } %>{% endmanaged %}
--- zotlit:annotation ---
> <%= zt.tags.reverse().map((tag) => tag.name).join(" ") %> on <%= zt.text %>
`;

const listChangingSource = (call: string) =>
  reversingSource("zt.collections[0].path").replace(
    "{% managed %}",
    `{% managed %}<% zt.collections[0].path.${call}() %>`,
  );

const FIRST_QUOTE = "> beta alpha on Use readable figures.\n";
const SECOND_QUOTE = "> beta on Label the axes.\n";

async function twoAnnotations(
  options: Pick<
    NonNullable<Parameters<typeof createRenderFixture>[0]>,
    "frontmatterFields"
  > = {},
) {
  const fixture = await createRenderFixture({
    existing: STAMPED_NOTE,
    javascript: true,
    ...options,
  });
  fixture.client.sqlite.exec(`
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (4, 3, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ANNB2345');
    insert into itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal)
      values (4, 2, 1, null, 'Label the axes.', null, '#ffd400', '3', '00001|000001|00000', '{"pageIndex":2,"rects":[]}', 0);
    insert into tags (tagID, name) values (1, 'alpha'), (2, 'beta');
    insert into itemTags (itemID, tagID, type) values (3, 1, 0), (3, 2, 0), (4, 2, 0);
    insert into collections (collectionID, collectionName, parentCollectionID, libraryID, key) values
      (1, 'Thesis', null, 1, 'COLL2345'), (2, 'Methods', 1, 1, 'COLM2345');
    insert into collectionItems (collectionID, itemID) values (2, 1);
  `);
  return fixture;
}

function splitNote(content: string): { block: string; body: string } {
  const end = content.indexOf("\n---\n", 4);
  return { block: content.slice(4, end + 1), body: content.slice(end + 5) };
}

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

  it("shows the date that an update writes for a frontmatter field of the settings", async () => {
    await using fixture = await twoAnnotations({
      frontmatterFields: [
        {
          key: "added",
          expr: "zt.dateAdded",
          merge: "replace",
          language: "liquid",
        },
      ],
    });
    const withFields = reversingSource();
    const source =
      withFields.slice(0, withFields.indexOf("frontmatter:")) +
      withFields.slice(withFields.indexOf("---\n{% managed %}"));
    const preview = await renderPreviewProfile(fixture.deps, {
      source,
      snapshot: fixture.snapshot,
      mode: "update",
    });
    const note = splitNote(await realUpdate(fixture, source, STAMPED_NOTE));
    const written = parse(note.block) as Record<string, unknown>;

    expect(preview.diagnostics).toEqual([]);
    expect(written.added).toBe("2024-01-01T00:00:00Z");
    expect(parse(preview.frontmatterBlock!)).toEqual(written);
    expect(
      Object.fromEntries(preview.fold.map(({ key, value }) => [key, value])),
    ).toEqual(written);
    expect(preview.creationBody).toBe(note.body);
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
