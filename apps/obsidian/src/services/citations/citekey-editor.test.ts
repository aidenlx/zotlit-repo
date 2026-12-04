import { it } from "@effect/vitest";
import {
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Queue,
  References,
  Stream,
} from "effect";
import type { App } from "obsidian";
import { SuggestModal, TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import {
  CitekeyEditor,
  citekeyTreatment,
  layerCitekeyEditor,
} from "@zotlit/citations/obsidian/citekey-editor/service.ts";
import type { CitekeyEditorEvent } from "@zotlit/citations/obsidian/citekey-editor/service.ts";
import { layerCitekeyNoteActions } from "@zotlit/notes/desktop/note-feature/citekey-actions.ts";
import type {
  PlannedCreation,
  PlannedCreationProfile,
} from "@zotlit/notes/desktop/note-feature/creation-planning.ts";
import type { CreationProfileSelection } from "@zotlit/notes/desktop/note-feature/index.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import type { LiteratureNoteProfileChoice } from "@zotlit/notes/desktop/profile/profile-picker.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { FIELD_ZOTERO_KEY } from "@zotlit/plugin-kernel/constants.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { createNoteHost } from "@zotlit/plugin-services/obsidian/note-index/__fixtures__.ts";
import { layerNoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  inProcessClient,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { SeededWork } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";
import type { CitationLookupRequest } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ResolvedLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { layerSettings } from "#obsidian/settings/layer.ts";
import { defaults } from "#obsidian/settings/schema.ts";

const MY_LIBRARY: AvailableLibrary = {
  selector: { type: "personal" },
  libraryID: 1,
  name: null,
};
const GROUP_LIBRARY: AvailableLibrary = {
  selector: { type: "group", groupID: 7 },
  libraryID: 4,
  name: "Shared group",
};
const BOTH_LIBRARIES: ResolvedLibraryScope = {
  mode: "all",
  invalid: false,
  available: [MY_LIBRARY, GROUP_LIBRARY],
  unavailable: [],
};

interface EditorOptions {
  notes?: Record<string, string>;
  resolutions?: Record<string, CitekeyResolution>;
  works?: readonly SeededWork[];
  planCreations?: NoteFeature["Service"]["planCreations"];
  readsState?: ZoteroReadsState["state"];
  readsServed?: boolean;
}

const openEditor = Effect.fnUntraced(function* ({
  notes = {},
  resolutions = {},
  works = [],
  planCreations = () =>
    cannotFail("No note is planned", "planCreations was called"),
  readsState = "ready",
  readsServed = false,
}: EditorOptions = {}) {
  const host = createNoteHost(
    Object.fromEntries(
      Object.entries(notes).map(([path, itemKey]) => [
        path,
        { frontmatter: { [FIELD_ZOTERO_KEY]: itemKey } },
      ]),
    ),
    { enabledAtRuntime: true },
  );
  const { workspace } = host;
  const sql = `${seedWorksSql(works)}
    insert into libraries (libraryID, type) values (4, 'group');
    insert into groups (groupID, libraryID, name) values (7, 4, 'Shared group');`;
  const citekeysRead: string[] = [];
  const lookup = Layer.mock(CitationLookup, {
    read: ({ citekeys = [] }: CitationLookupRequest) =>
      Effect.sync(() => {
        citekeysRead.push(...citekeys);
        return lookupAnswerFor(citekeys, resolutions, "test");
      }),
  });
  const contextResult = yield* Layer.build(
    layerZoteroReads(inProcessClient(layerRcRef(memoryOpener(() => sql).open))),
  );
  const { reads, snapshot } = Context.get(contextResult, ZoteroReads);
  const context = yield* Layer.build(
    layerCitekeyEditor.pipe(
      Layer.provide(
        layerCitekeyNoteActions({
          app: stubService<App>("App", {}),
          createProfile: stubService("CreateProfile", {}),
          importProfile: stubService("ImportProfile", {}),
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Profile, {}),
          Layer.mock(Template, {}),
          Layer.succeed(
            FileSystem.FileSystem,
            stubService<FileSystem.FileSystem>("FileSystem", {}),
          ),
          Layer.mock(NoteFeature, { planCreations }),
          testNotifier().layer,
          Layer.mock(ZoteroPref, {
            current: Effect.succeed(
              stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
                dataDir: "",
              }),
            ),
          }),
          layerNoteIndex,
          Layer.mock(ZoteroReads, {
            reads,
            snapshot,
            current: Effect.succeed({
              state: readsState,
              ...(readsServed && { served: true }),
              error: null,
              moved: false,
              dbFileMissing: false,
              activeReadMode: null,
            }),
          }),
          lookup,
          Layer.mock(LibraryScope, {
            current: Effect.succeed(BOTH_LIBRARIES),
          }),
        ),
      ),
      Layer.provideMerge(
        layerSettings({
          loadData: () => Promise.resolve(null),
          saveData: () => Promise.resolve(),
        }),
      ),
      Layer.provide(layerHost(host)),
    ),
  );
  const editor = Context.get(context, CitekeyEditor);
  const settings = Context.get(context, PluginSettings);
  const events: CitekeyEditorEvent[] = [];
  const arrivals = yield* Queue.unbounded<CitekeyEditorEvent>();
  yield* Stream.runForEach(editor.events, (event) => {
    events.push(event);
    return Queue.offer(arrivals, event);
  }).pipe(Effect.forkScoped({ startImmediately: true }));
  return {
    editor,
    settings,
    events,
    received: (count: number) => Queue.takeN(arrivals, count),
    workspace,
    citekeysRead,
  };
});

const paper = {
  itemID: 11,
  libraryID: 1,
  indexedKey: "PAPER234",
  key: "PAPER234",
};

function created(path: string): TFile {
  return Object.assign(new TFile(), { path });
}

describe("CitekeyEditor note creation", () => {
  it.effect("opens the note the creation flow made in the requested pane", () =>
    Effect.gen(function* () {
      const asked = Promise.withResolvers<ProfilePicker>();
      using pickers = profilePickers((picker) => asked.resolve(picker));
      const { planCreations, create } = planning();
      const { editor, workspace } = yield* openEditor({
        resolutions: { paper2024: { kind: "unique", item: paper } },
        works: [{ itemID: paper.itemID, key: paper.key }],
        planCreations,
      });

      const opening = yield* editor
        .openCitekey("paper2024", "tab")
        .pipe(Effect.forkScoped);
      const picker = yield* Effect.promise(() => asked.promise);
      expect(planCreations.mock.calls).toHaveLength(1);
      expect(pickers).toHaveBeenCalledOnce();
      expect(planCreations.mock.calls[0]?.[0]).toEqual(["PAPER234"]);
      expect(create).not.toHaveBeenCalled();
      expect(workspace.opened).toEqual([]);

      const choices = yield* Effect.promise(async () =>
        picker.getSuggestions(""),
      );
      picker.selectSuggestion(
        choices.find(({ id }) => id === books)!,
        stubService<MouseEvent>("MouseEvent", {}),
      );
      yield* Fiber.join(opening);
      expect(create).toHaveBeenCalledOnce();
      expect(workspace.opened).toEqual([
        {
          linktext: "Books/Paper.md",
          sourcePath: "",
          newLeaf: "tab",
          openViewState: { active: true },
        },
      ]);
    }),
  );

  it.effect("keeps hover read-only and a cancelled creation silent", () =>
    Effect.gen(function* () {
      using _pickers = profilePickers((picker) => picker.close());
      const { planCreations, create } = planning();
      const { editor, workspace, events } = yield* openEditor({
        resolutions: { paper2024: { kind: "unique", item: paper } },
        works: [{ itemID: paper.itemID, key: paper.key }],
        planCreations,
      });
      const answer = lookupAnswerFor(["paper2024"], {
        paper2024: { kind: "unique", item: paper },
      });

      const hoverNotePath = yield* editor.hoverNotePath("paper2024", answer);
      expect(hoverNotePath).toBeNull();
      expect(planCreations).not.toHaveBeenCalled();

      yield* editor.openCitekey("paper2024", false);
      expect(planCreations).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
      expect(workspace.opened).toEqual([]);
      expect(events).toEqual([]);
    }),
  );

  it.effect(
    "logs a failed creation and opens nothing, as a cancelled one",
    () =>
      Effect.gen(function* () {
        const refused = DbUnavailable.make({ message: "the read failed" });
        const { editor, workspace, events } = yield* openEditor({
          resolutions: { paper2024: { kind: "unique", item: paper } },
          works: [{ itemID: paper.itemID, key: paper.key }],
          planCreations: () => Effect.fail(refused),
        });
        const errors: {
          message: unknown;
          annotations: Readonly<Record<string, unknown>>;
        }[] = [];
        const logs = Logger.layer([
          Logger.make(({ logLevel, message, fiber }) => {
            if (logLevel !== "Error") return;
            errors.push({
              message: Array.isArray(message) ? message[0] : message,
              annotations: fiber.getRef(References.CurrentLogAnnotations),
            });
          }),
        ]);

        yield* editor
          .openCitekey("paper2024", false)
          .pipe(Effect.provide(logs));

        expect(workspace.opened).toEqual([]);
        expect(events).toEqual([]);
        expect(errors).toEqual([
          {
            message: "Cannot create the citekey note",
            annotations: objectContaining({
              indexedKey: "PAPER234",
              error: refused,
            }),
          },
        ]);
      }),
  );

  it.effect(
    "creates the note of an exact ambiguous-citekey candidate at once under a match-selected Profile, without resolving the key",
    () =>
      Effect.gen(function* () {
        using pickers = profilePickers();
        const { planCreations, create } = planning({
          selector: books,
          source: "match",
          shouldAsk: true,
          reason: m.profile_match_selected({ profile: "Books" }),
        });
        const { editor, workspace, citekeysRead } = yield* openEditor({
          works: [{ itemID: paper.itemID, key: paper.key }],
          planCreations,
        });

        yield* editor.openCandidate(
          { ...paper, summary: "A study of citations", library: null },
          true,
        );

        expect(citekeysRead).toEqual([]);
        expect(pickers).not.toHaveBeenCalled();
        expect(create).toHaveBeenCalledOnce();
        expect(
          workspace.opened.map(({ linktext, newLeaf }) => [linktext, newLeaf]),
        ).toEqual([["Books/Paper.md", true]]);
      }),
  );
});

describe("CitekeyEditor navigation", () => {
  it.effect("opens the existing Literature Note before any creation", () =>
    Effect.gen(function* () {
      const { editor, workspace } = yield* openEditor({
        notes: { "Paper.md": "PAPER234" },
        resolutions: { paper2024: { kind: "unique", item: paper } },
      });
      const answer = lookupAnswerFor(["paper2024"], {
        paper2024: { kind: "unique", item: paper },
      });

      const hoverNotePath = yield* editor.hoverNotePath("paper2024", answer);
      expect(hoverNotePath).toBe("Paper.md");
      yield* editor.openCitekey("paper2024", "split");
      expect(
        workspace.opened.map(({ linktext, newLeaf }) => [linktext, newLeaf]),
      ).toEqual([["Paper.md", "split"]]);
    }),
  );

  it.effect("reports a citekey that names no Item", () =>
    Effect.gen(function* () {
      const { editor, events, received, workspace } = yield* openEditor();

      yield* editor.openCitekey("nobody2024", false);
      yield* received(1);

      expect(events).toEqual([
        { _tag: "citekey-not-found", citekey: "nobody2024" },
      ]);
      expect(workspace.opened).toEqual([]);
    }),
  );

  it.effect(
    "reports a missing citekey as a database problem while the database is not ready",
    () =>
      Effect.gen(function* () {
        const { editor, events, received } = yield* openEditor({
          readsState: "degraded",
        });

        yield* editor.openCitekey("nobody2024", false);
        yield* editor.openIndexedKey("PAPER234", false);
        yield* received(2);

        expect(events).toEqual([
          { _tag: "db-unavailable", citekey: "nobody2024" },
          { _tag: "item-unavailable", reason: "database" },
        ]);
      }),
  );

  it.effect(
    "answers from the database while a degraded source still serves a client",
    () =>
      Effect.gen(function* () {
        const { editor, events, received } = yield* openEditor({
          readsState: "degraded",
          readsServed: true,
        });

        yield* editor.openCitekey("nobody2024", false);
        yield* editor.openIndexedKey("GONE2345", false);
        yield* received(2);

        expect(events).toEqual([
          { _tag: "citekey-not-found", citekey: "nobody2024" },
          { _tag: "item-unavailable", reason: "item" },
        ]);
      }),
  );

  it.effect("reports an Indexed Key the database holds no Item for", () =>
    Effect.gen(function* () {
      const { editor, events, received } = yield* openEditor();

      yield* editor.openIndexedKey("GONE2345", false);
      yield* received(1);

      expect(events).toEqual([{ _tag: "item-unavailable", reason: "item" }]);
    }),
  );

  it.effect(
    "gates the palette commands on Pandoc citations and open-as-links",
    () =>
      Effect.gen(function* () {
        const { editor, settings } = yield* openEditor();
        const navigationEnabled = yield* editor.navigationEnabled;
        expect(navigationEnabled).toBe(false);

        yield* settings.update({ "citation.open-as-links": true });
        const afterLinksOn = yield* editor.navigationEnabled;
        expect(afterLinksOn).toBe(true);

        yield* settings.update({ "citation.pandoc-citations": false });
        const afterPandocOff = yield* editor.navigationEnabled;
        expect(afterPandocOff).toBe(false);
      }),
  );
});

describe("CitekeyEditor ambiguous citation keys", () => {
  const AMBIGUOUS: CitekeyResolution = {
    kind: "ambiguous",
    candidates: [
      { itemID: 11, libraryID: 1, key: "DEAA2345", indexedKey: "DEAA2345" },
      { itemID: 22, libraryID: 4, key: "REBB3456", indexedKey: "REBB3456g7" },
    ],
  };

  function zoteroItem(
    itemID: number,
    title: string,
    lastName: string,
  ): SeededWork {
    const personal = itemID === 11;
    return {
      itemID,
      libraryID: personal ? 1 : 4,
      key: personal ? "DEAA2345" : "REBB3456",
      title,
      date: "2024",
      creators: [["A", lastName]],
    };
  }

  it.effect(
    "reports every candidate with its summary, Library name, and bare Zotero item key",
    () =>
      Effect.gen(function* () {
        const { editor, events, received, workspace } = yield* openEditor({
          resolutions: { doe2024: AMBIGUOUS },
          works: [
            zoteroItem(11, "A study of citations", "Doe"),
            zoteroItem(22, "Another study", "Roe"),
          ],
        });

        yield* editor.openCitekey("doe2024", false);
        yield* received(1);

        expect(workspace.opened).toEqual([]);
        expect(events).toHaveLength(1);
        const [event] = events;
        expect(event?._tag).toBe("citekey-ambiguous");
        if (event?._tag !== "citekey-ambiguous") return;
        expect(event.ambiguous).toMatchObject({
          citekey: "doe2024",
          pane: false,
        });
        expect(
          event.ambiguous.candidates.map(({ summary, library, key }) => ({
            summary,
            library: library?.name ?? null,
            key,
          })),
        ).toEqual([
          {
            summary: "Doe (2024): A study of citations",
            library: null,
            key: "DEAA2345",
          },
          {
            summary: "Roe (2024): Another study",
            library: "Shared group",
            key: "REBB3456",
          },
        ]);
      }),
  );

  it.effect("previews no note for a citekey that names several Items", () =>
    Effect.gen(function* () {
      const { editor } = yield* openEditor({
        notes: { "Doe 2024.md": "DEAA2345", "Roe 2025.md": "REBB3456g7" },
        resolutions: { doe2024: AMBIGUOUS },
      });
      const answer = lookupAnswerFor(["doe2024"], { doe2024: AMBIGUOUS });

      const hoverNotePath = yield* editor.hoverNotePath("doe2024", answer);
      expect(hoverNotePath).toBeNull();
    }),
  );

  it.effect(
    "opens a chosen candidate by its exact Indexed Key without resolving the key again",
    () =>
      Effect.gen(function* () {
        const { editor, events, received, workspace, citekeysRead } =
          yield* openEditor({
            notes: { "Roe 2025.md": "REBB3456g7" },
            resolutions: { doe2024: AMBIGUOUS },
          });
        yield* editor.openCitekey("doe2024", "tab");
        yield* received(1);
        citekeysRead.length = 0;
        const [event] = events;
        expect(event?._tag).toBe("citekey-ambiguous");
        if (event?._tag !== "citekey-ambiguous") return;

        yield* editor.openCandidate(event.ambiguous.candidates[1]!, "tab");

        expect(
          workspace.opened.map(({ linktext, newLeaf }) => [linktext, newLeaf]),
        ).toEqual([["Roe 2025.md", "tab"]]);
        expect(citekeysRead).toEqual([]);
      }),
  );
});

type ProfilePicker = SuggestModal<LiteratureNoteProfileChoice>;

function profilePickers(onOpen: (picker: ProfilePicker) => void = () => {}) {
  const open = Reflect.get<ProfilePicker, "open">(
    SuggestModal.prototype,
    "open",
  );
  return vi.spyOn(SuggestModal.prototype, "open").mockImplementation(function (
    this: ProfilePicker,
  ) {
    open.call(this);
    onOpen(this);
  });
}

const books = "Bk3Qn7XvT2Lp" as ProfileId;

function planning(
  selection: CreationProfileSelection = {
    selector: "default",
    source: "bound",
    shouldAsk: true,
  },
) {
  const create = vi.fn(() =>
    Effect.succeed({
      outcome: "created" as const,
      file: created("Books/Paper.md"),
    }),
  );
  const previews: PlannedCreationProfile[] = [
    {
      selector: "default",
      label: undefined,
      folder: "Literature",
      citationStyle: null,
      document: undefined,
      path: "Literature/Paper.md",
      create: vi.fn(),
    },
    {
      selector: books,
      label: "Books",
      folder: "Books",
      citationStyle: null,
      document: undefined,
      path: "Books/Paper.md",
      create,
    },
  ];
  const planCreations = vi.fn<NoteFeature["Service"]["planCreations"]>((keys) =>
    Effect.succeed(
      new Map<string, PlannedCreation>(
        keys.map((key) => [key, { item: undefined, selection, previews }]),
      ),
    ),
  );
  return { planCreations, create };
}

describe("citekeyTreatment", () => {
  it.each([
    [{}, false],
    [{ "citation.render-annotation-citations": true }, false],
    [
      {
        "citation.render-annotation-citations": true,
        "citation.annotation-citations": true,
      },
      true,
    ],
    [
      {
        "citation.render-annotation-citations": true,
        "citation.annotation-citations": true,
        "citation.show-formatted": false,
      },
      false,
    ],
    [
      {
        "citation.render-annotation-citations": true,
        "citation.annotation-citations": true,
        "citation.pandoc-citations": false,
      },
      true,
    ],
  ] as const)(
    "shows Annotation Citations as citations only once they count and show formatted (%o)",
    (changed, annotationCitations) => {
      expect(
        citekeyTreatment({ ...defaults, ...changed }).annotationCitations,
      ).toBe(annotationCitations);
    },
  );
});
