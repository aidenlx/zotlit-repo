import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
import type { SettingsMutationError } from "#obsidian/settings/service.ts";
// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import type {
  AvailableLibrary,
  LibraryScope as SavedLibraryScope,
  ResolvedLibraryScope,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { LibraryScope } from "./service.ts";
import { selectedLibrariesList, unreadableScopeText } from "./settings-rows.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { packStatusSentence } from "#obsidian/managed-binary/pack-row.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

const MY_LIBRARY: AvailableLibrary = {
  selector: { type: "personal" },
  libraryID: 1,
  name: null,
};
const LAB_GROUP: AvailableLibrary = {
  selector: { type: "group", groupID: 7 },
  libraryID: 4,
  name: "Reading group",
};

interface ScopeState {
  effective: SavedLibraryScope;
  current: ResolvedLibraryScope | null;
  invalid?: boolean;
  libraries?: readonly AvailableLibrary[];
  reads?: ZoteroReadsState;
}

const setup = Effect.fn("setup")(function* (
  state: ScopeState,
  failure?: SettingsMutationError,
) {
  const saved: Parameters<PluginSettings["Service"]["update"]>[0][] = [];
  const refused: typeof saved = [];
  let updates = 0;
  const services = yield* Layer.build(
    Layer.mergeAll(
      Layer.mock(LibraryScope, {
        effective: Effect.succeed(state.effective),
        current: Effect.succeed(state.current),
        invalid: Effect.succeed(state.invalid ?? false),
        libraries: Effect.succeed(state.libraries ?? []),
      }),
      Layer.mock(ZoteroReads, {
        reads: stubService<ZoteroReadsApi>("ZoteroReads.reads", {}),
        current: Effect.succeed(
          state.reads ??
            stubService<ZoteroReadsState>("ZoteroReadsState", {
              state: "loading",
              error: null,
            }),
        ),
      }),
      Layer.mock(PluginSettings, {
        update: (patch) =>
          failure
            ? Effect.sync(() => refused.push(patch)).pipe(
                Effect.andThen(Effect.fail(failure)),
              )
            : Effect.sync(() => {
                saved.push(patch);
                return platformDefaults;
              }),
      }),
    ),
  );
  const { tab } = yield* scopedSettingTab(services, {
    update: () => void (updates += 1),
  });
  const ctx = stubService<SettingTabContext>("SettingTabContext", { tab });
  return { ctx, saved, refused, updates: () => updates };
});

const resolved = (
  available: readonly AvailableLibrary[],
  unavailable: ResolvedLibraryScope["unavailable"] = [],
): ResolvedLibraryScope => ({
  mode: "selected",
  invalid: false,
  available,
  unavailable,
});

it.effect(
  "locks the scope controls and keeps the saved value while the database is unreadable",
  () =>
    Effect.gen(function* () {
      const { ctx } = yield* setup({
        effective: { mode: "selected", libraries: [{ type: "personal" }] },
        current: null,
      });
      const list = selectedLibrariesList(ctx);
      expect(list.addItem).toBeUndefined();
      expect(list.onDelete).toBeUndefined();
      expect(list.items!.map((item) => item.desc)).toEqual([undefined]);
    }),
);

it.effect.each([
  {
    cause: "the Resource Pack",
    refusal: { pack: { kind: "pack-absent" } as const },
    text: () => packStatusSentence("core", { kind: "pack-absent" }),
  },
  {
    cause: "the connection to Zotero",
    refusal: {},
    text: m.settings_library_scope_db_unavailable,
  },
])("names $cause when it keeps the libraries unreadable", ({ refusal, text }) =>
  Effect.gen(function* () {
    const { ctx } = yield* setup({
      effective: { mode: "selected", libraries: [{ type: "personal" }] },
      current: null,
      reads: stubService<ZoteroReadsState>("ZoteroReadsState", {
        state: "degraded",
        error: DbUnavailable.make({ message: "No worker", ...refusal }),
      }),
    });
    expect(unreadableScopeText(ctx)).toBe(text());
  }),
);

it.effect(
  "saves the removal of a selected Library that the database does not hold",
  () =>
    Effect.gen(function* () {
      const { ctx, saved, updates } = yield* setup({
        effective: {
          mode: "selected",
          libraries: [
            { type: "personal" },
            { type: "group", groupID: 7 },
            { type: "group", groupID: 9 },
          ],
        },
        current: resolved(
          [MY_LIBRARY, LAB_GROUP],
          [{ type: "group", groupID: 9 }],
        ),
        libraries: [MY_LIBRARY, LAB_GROUP],
      });
      const list = selectedLibrariesList(ctx);
      yield* Effect.promise(async () => list.onDelete?.(2));
      expect(saved).toEqual([
        {
          "zotero.library-scope": {
            mode: "selected",
            libraries: [{ type: "personal" }, { type: "group", groupID: 7 }],
          },
        },
      ]);
      expect(updates()).toBe(1);
    }),
);
