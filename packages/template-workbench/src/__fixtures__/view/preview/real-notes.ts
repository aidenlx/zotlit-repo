import { Effect } from "effect";
import type { App } from "obsidian";
import { expect } from "vitest";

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
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

import {
  createRenderFixture,
  PROFILE_SOURCE,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";

export const LITERATURE_FOLDER = "notes";

type WriteFixture = Awaited<ReturnType<typeof createRenderFixture>> &
  Pick<NoteFeatureSources, "excerptImages">;

function realNotes(
  fixture: WriteFixture,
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
    renderFilename: (data: object) =>
      fixture.deps.bridge.runSync(fixture.deps.templates.renderFilename(data)),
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
    zoteroFiles: [],
    ...(fixture.excerptImages && { excerptImages: fixture.excerptImages }),
    settings: stubService<NoteFeatureSources["settings"]>("PluginSettings", {
      current: Effect.succeed(current),
      update: () => Effect.succeed(current),
    }),
  });

  return { host, entry, handle: noteFeatureHandle(deps, stack).handle };
}

export async function realCreate(
  fixture: WriteFixture,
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

export async function realUpdate(
  fixture: WriteFixture,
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
  ).toEqual({
    bodyUpdated: content.includes("%%zt-managed%%"),
    duplicateRegionCount: 0,
  });
  return host.text(path)!;
}

export const STAMPED_NOTE = SAVED_NOTE.replace(
  "tags: [mine]",
  "tags: [mine]\nzotero-key: MAIN2345\nzotlit-profile: Paper (PaperProfile)",
);

export const reversingSource = (property = "zt.title") => `---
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

export const listChangingSource = (call: string) =>
  reversingSource("zt.collections[0].path").replace(
    "{% managed %}",
    `{% managed %}<% zt.collections[0].path.${call}() %>`,
  );

export const DATE_ADDED_SETTINGS_FIELDS: Settings["note.frontmatter-fields"] = [
  { key: "added", expr: "zt.dateAdded", merge: "replace", language: "liquid" },
];

export const SOURCE_WITHOUT_FRONTMATTER_KEY = reversingSource().replace(
  /frontmatter:\n(?: .*\n)+/,
  "",
);

const BREAK = '<% throw new Error("This part cannot render") %>';

export const PARTS_THAT_AN_UPDATE_SKIPS = [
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
];

export const FIRST_QUOTE = "> beta alpha on Use readable figures.\n";
export const SECOND_QUOTE = "> beta on Label the axes.\n";

export async function twoAnnotations(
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

export const RELATED_PATHS_SOURCE = PROFILE_SOURCE.replace(
  "id: paper",
  "id: PaperProfile",
).replace(
  "filename: '{{ zt.title }}'",
  "folder: Drafts\nfilename: 'Paper {{ zt.key }}'",
).replace(
  "{% managed %}",
  "{% managed %}{% for item in zt.relatedItems %}{{ item.notePath }}{% endfor %} ",
);

export const RELATED_PATHS_PARTIAL =
  "{% for item in zt.relatedItems %}{{ item.notePath }}{% endfor %}";

export function seedRelatedPaper({
  client,
}: Pick<Awaited<ReturnType<typeof createRenderFixture>>, "client">) {
  client.sqlite.exec(`
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (9, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'RELP2345');
    insert or ignore into relationPredicates (predicateID, predicate) values (1, 'dc:relation');
    insert into itemRelations (itemID, predicateID, object)
      values (1, 1, 'http://zotero.org/users/local/AAAAAAAA/items/RELP2345');
  `);
}

export function splitNote(content: string): { block: string; body: string } {
  const end = content.indexOf("\n---\n", 4);
  return { block: content.slice(4, end + 1), body: content.slice(end + 5) };
}

