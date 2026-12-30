// @vitest-environment happy-dom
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
import type { CreateNoteResult } from "@zotlit/notes/desktop/note-feature/operations.ts";
import { seedProfileEntry } from "@zotlit/notes/obsidian/profile/service.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SourceOrigin } from "@zotlit/plugin-services/desktop/attachment-import/source.ts";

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

async function realCreate(
  fixture: Awaited<ReturnType<typeof createRenderFixture>>,
  source: string = PROFILE_SOURCE,
): Promise<{
  result: CreateNoteResult;
  written: { path: string; content: string } | undefined;
}> {
  const document = fixture.deps.bridge.runSync(
    fixture.deps.templates.prepareLiteratureNoteTemplateSource(source),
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
  const host = createObsidianHost();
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
    frontmatterFields: [],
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

  const item = getItemsByKey(fixture.client, ["MAIN2345"], {
    libraryID: 1,
  })[0]!;
  await using stack = new AsyncDisposableStack();
  const { handle } = noteFeatureHandle(deps, stack);
  const result = await handle.createNote(item, { profile: entry.id });
  const [file] = host.vault.getMarkdownFiles();
  return {
    result,
    written: file && { path: file.path, content: host.text(file.path)! },
  };
}

function splitNote(content: string): { block: string; body: string } {
  const end = content.indexOf("\n---\n", 4);
  return { block: content.slice(4, end + 1), body: content.slice(end + 5) };
}

describe("Note Preview fidelity against the real create path", () => {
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
});
