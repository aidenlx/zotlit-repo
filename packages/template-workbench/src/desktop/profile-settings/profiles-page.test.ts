import type { CustomizeRequest } from "#desktop/view/customize.ts";
// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Cause, Effect, Layer, Queue } from "effect";
import type {
  App,
  ConfirmationModal,
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingDefinitionPage,
} from "obsidian";
import { TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import { templatesReady } from "@zotlit/notes/__fixtures__/compiled-templates.ts";
import { profileReader } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import { profilesReady } from "@zotlit/notes/__fixtures__/profile/registry.ts";
import { defaults } from "@zotlit/notes/__fixtures__/settings.ts";
import {
  literatureNoteItems,
  literatureNoteSlots,
} from "@zotlit/notes/obsidian/profile/main-page-rows.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type {
  LiteratureNoteProfile,
  ProfileCreation,
} from "@zotlit/notes/obsidian/profile/service.ts";
import type { ProfileRegistry } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import type { TemplateFailure } from "@zotlit/notes/obsidian/template/service.ts";
import { answerConfirmation } from "@zotlit/obsidian-kit/__fixtures__/confirm.ts";
import {
  ButtonComponent,
  ExtraButtonComponent,
  Menu,
  Modal,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  failureOf,
  recordingRuns,
} from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import {
  defaultDocumentItem,
  ExcludedDocumentChanged,
  partialItems,
  profilesPage,
} from "./profiles-page.ts";

import { answerPartialPrompt } from "#__fixtures__/partial-prompt.ts";
import { rebuildingSettingTab } from "#__fixtures__/setting-tab.ts";
import { workbenchOpens } from "#__fixtures__/workbench-opens.ts";
import { Customize } from "#desktop/view/customize.ts";
import { TEMPLATE_WORKBENCH_VIEW_TYPE } from "#desktop/view/view.tsx";

const books = "Bk3Qn7XvT2Lp" as ProfileId;
const BOOKS: LiteratureNoteProfile = {
  id: books,
  label: "Books",
  document: "zotlit-profile.books.md",
  path: "templates/zotlit-profile.books.md",
  bindings: {},
  match: { state: "absent", summary: "No match" },
};

function fileAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  for (const field of [
    "vault",
    "name",
    "parent",
    "stat",
    "basename",
    "extension",
  ])
    Reflect.deleteProperty(file, field);
  return file;
}

const tabOver = Effect.fnUntraced(function* (
  fakes: {
    profile?: Partial<Profile["Service"]>;
    vault?: Partial<Vault["Service"]>;
    fileManager?: Partial<FileManager["Service"]>;
    settings?: Settings;
  } = {},
) {
  const settings = {
    current: Effect.succeed(fakes.settings ?? defaults),
    update: vi.fn(
      (_patch: Parameters<PluginSettings["Service"]["update"]>[0]) =>
        Effect.succeed(fakes.settings ?? defaults),
    ),
  };
  const customize = vi.fn((_request: CustomizeRequest) => {});
  const opens = workbenchOpens();
  const { tab, rebuilt } = yield* rebuildingSettingTab(
    Layer.mergeAll(
      Layer.mock(Customize, {
        open: (request) => Effect.sync(() => customize(request)),
      }),
      Layer.mock(Profile, {
        ...profilesReady(),
        ...fakes.profile,
      }),
      Layer.mock(Template, {
        ...templatesReady(),
      }),
      Layer.mock(Vault, {
        getFileByPath: () => Effect.succeed(null),
        ...fakes.vault,
      }),
      Layer.mock(FileManager, fakes.fileManager ?? {}),
      Layer.mock(PluginSettings, settings),
      Layer.mock(Workspace, opens.workspace),
    ),
  );
  const ctx: SettingTabContext = stubService<SettingTabContext>(
    "SettingTabContext",
    {
      tab,
      app: stubService<App>("App", {}),
      slot: (id) =>
        id === literatureNoteSlots.document
          ? [defaultDocumentItem(ctx) as SettingDefinitionItem<SettingsKey>]
          : [],
    },
  );
  return { ctx, rebuilt, customize, opens };
});

const everyFile = {
  getFileByPath: (path: string) => Effect.succeed(fileAt(path)),
};

function list(page: SettingDefinitionPage, id: string): SettingDefinitionList {
  const found = page.items?.find(
    (row): row is SettingDefinitionList =>
      "type" in row && row.type === "list" && row.id === id,
  );
  if (!found) throw new Error(`No settings list ${id}`);
  return found;
}

function documentRow(ctx: SettingTabContext): SettingDefinitionItem {
  const row = literatureNoteItems(ctx).find(
    (item) => "id" in item && item.id === "settings_profile_document",
  );
  if (!row) throw new Error("No Template document row");
  return row;
}

function pageRows(ctx: SettingTabContext): {
  defaultRow: SettingDefinitionItem;
  profileRow: SettingDefinitionItem | undefined;
} {
  const page = profilesPage(ctx);
  return {
    defaultRow: page.items![0]!,
    profileRow: list(page, "settings_profile_other").items![0],
  };
}

function customizeButton(row: SettingDefinitionItem): ButtonComponent {
  const button = renderRow(row)
    .components.filter((control) => control instanceof ButtonComponent)
    .find(({ tooltip }) => tooltip === m.settings_profile_edit());
  if (!button) throw new Error("No Customize button");
  return button;
}

describe("Profile settings", () => {
  it.effect("opens a connected Profile in Customize", () =>
    Effect.gen(function* () {
      const { ctx, rebuilt, customize } = yield* tabOver({
        profile: profilesReady({ profiles: [BOOKS] }),
      });
      const { profileRow } = pageRows(ctx);

      customizeButton(profileRow!).click();
      yield* Queue.take(rebuilt);
      expect(customize).toHaveBeenCalledWith({ profileId: books });
    }),
  );

  it.effect.each([
    { outcome: { state: "running" as const }, text: "Loading…" },
    {
      outcome: {
        state: "failed" as const,
        cause: Cause.die(new Error("Vault unavailable")),
      },
      text: "ZotLit could not load this: Vault unavailable",
    },
  ])(
    "says $text and withholds both ways in until the Profiles are read",
    ({ outcome, text }) =>
      Effect.gen(function* () {
        const { ctx } = yield* tabOver({ profile: fixedLoad(outcome) });
        const profiles = list(profilesPage(ctx), "settings_profile_other");
        expect(profiles.emptyState).toBe(text);
        expect(profiles.addItem).toBeUndefined();
        expect(profiles.extraButtons).toBeUndefined();
      }),
  );
});

it.effect(
  "warns once about repeated IDs and lists each excluded file with its own actions",
  () =>
    Effect.gen(function* () {
      using confirmation = answerConfirmation(true);
      const paths = [
        "templates/zotlit-profile.one.md",
        "templates/zotlit-profile.two.md",
      ];
      const trashFile = vi.fn(() => Effect.void);
      const { ctx, rebuilt, opens } = yield* tabOver({
        profile: profilesReady({
          diagnostics: paths.map((path) => ({
            code: "duplicate-profile-id" as const,
            path,
            paths,
            message: "Repeated ID",
          })),
        }),
        vault: everyFile,
        fileManager: { trashFile },
      });
      const page = profilesPage(ctx);
      const banners = page.items!.filter(
        (row) => "id" in row && row.id === "settings_profile_duplicate_id",
      );
      expect(banners).toHaveLength(1);
      const excluded = list(page, "settings_profile_excluded");
      renderRow(excluded.items![0]!)
        .components.filter((control) => control instanceof ExtraButtonComponent)
        .find((button) => button.tooltip === m.settings_template_open())!
        .click();
      yield* Queue.take(rebuilt);
      expect(opens.opened).toEqual([
        {
          place: "window",
          from: null,
          type: TEMPLATE_WORKBENCH_VIEW_TYPE,
          state: { file: paths[0] },
        },
      ]);

      excluded.onDelete!(1);
      yield* Queue.take(rebuilt);
      expect(trashFile).toHaveBeenCalledWith(
        expect.objectContaining({ path: paths[1] }),
      );
      expect(confirmation.opened).toHaveBeenCalledOnce();
    }),
);

function trackDisabledButtons() {
  const disabled = new WeakMap<ButtonComponent, boolean>();
  const spy = vi
    .spyOn(ButtonComponent.prototype, "setDisabled")
    .mockImplementation(function (this: ButtonComponent, value: boolean) {
      disabled.set(this, value);
      return this;
    });
  return {
    disabled: (button: ButtonComponent) => disabled.get(button) ?? false,
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}

const PROFILE_ACTION_STATES = [
  { state: "ready", locked: false, listed: true, fakes: {} },
  {
    state: "loading the Profile registry",
    locked: true,
    listed: false,
    fakes: {
      profile: fixedLoad<ProfileRegistry, TemplateFailure>({
        state: "running",
      }),
    },
  },
  {
    state: "a legacy template conversion is pending",
    locked: true,
    listed: true,
    fakes: {
      settings: { ...defaults, "note.template-conversion-pending": true },
    },
  },
];

describe("Profile actions", () => {
  for (const { state, locked, listed, fakes } of PROFILE_ACTION_STATES)
    it.effect(`${locked ? "wait" : "are offered"} while ${state}`, () =>
      Effect.gen(function* () {
        using buttons = trackDisabledButtons();
        const { ctx } = yield* tabOver({
          profile: profilesReady({ profiles: [BOOKS] }),
          ...fakes,
          vault: everyFile,
        });
        const profiles = list(profilesPage(ctx), "settings_profile_other");
        const { defaultRow, profileRow } = pageRows(ctx);
        expect(profileRow !== undefined).toBe(listed);
        const offered = (row: SettingDefinitionItem) =>
          renderRow(row).components.flatMap((control) => {
            if (control instanceof ButtonComponent)
              return [
                { action: control.tooltip, waits: buttons.disabled(control) },
              ];
            if (
              !(control instanceof ExtraButtonComponent) ||
              control.icon !== "more-horizontal"
            )
              return [];
            if (control.disabled)
              return [{ action: control.tooltip, waits: true }];
            Object.assign(control, {
              extraSettingsEl: document.createElement("button"),
            });
            control.click();
            return Menu.instances.at(-1)!.items.map((item) => ({
              action: item.title,
              waits: item.disabled,
            }));
          });
        const actions = [
          ...offered(defaultRow),
          ...offered(documentRow(ctx)),
          ...(profileRow ? offered(profileRow) : []),
        ];

        expect(actions.length).toBeGreaterThan(listed ? 5 : 2);
        expect(
          actions.filter(({ waits }) => waits !== locked),
          locked
            ? "a Profile action can race the Profile registry"
            : "a Profile action waits while nothing is pending",
        ).toEqual([]);
        expect(profiles.addItem === undefined).toBe(locked);
        expect(profiles.extraButtons === undefined).toBe(locked);
      }),
    );
});

it.effect(
  "trashes an excluded document only while it is still refused after the confirmation",
  () =>
    Effect.gen(function* () {
      using confirmation = answerConfirmation(true);
      const [fixed, refused] = [
        "templates/zotlit-profile.fixed.md",
        "templates/zotlit-profile.refused.md",
      ];
      let repaired = false;
      const press = confirmation.opened.getMockImplementation()!;
      confirmation.opened.mockImplementation(function (
        this: ConfirmationModal,
      ) {
        repaired = true;
        press.call(this);
      });
      const diagnostic = (path: string) => ({
        code: "invalid-profile-document" as const,
        path,
        message: "Unreadable manifest",
      });
      const trashFile = vi.fn(() => Effect.void);
      const { ctx } = yield* tabOver({
        profile: {
          ...profilesReady({ diagnostics: [fixed, refused].map(diagnostic) }),
          diagnostics: Effect.sync(() =>
            (repaired ? [refused] : [fixed, refused]).map(diagnostic),
          ),
        },
        vault: everyFile,
        fileManager: { trashFile },
      });
      const recorded = recordingRuns(ctx.tab);
      const excluded = list(
        profilesPage(
          stubService<SettingTabContext>("SettingTabContext", {
            tab: recorded.tab,
            app: ctx.app,
          }),
        ),
        "settings_profile_excluded",
      );

      excluded.onDelete!(0);
      yield* recorded.ran(1);
      expect(
        trashFile,
        "a document the reader repaired during the confirmation went to the trash",
      ).not.toHaveBeenCalled();
      expect(failureOf(recorded.runs[0]!)).toBeInstanceOf(
        ExcludedDocumentChanged,
      );

      excluded.onDelete!(1);
      yield* recorded.ran(2);
      expect(trashFile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ path: refused }),
      );
    }),
);

it.effect("trashes no excluded document when the reader cancels", () =>
  Effect.gen(function* () {
    using _answer = answerConfirmation(false);
    const path = "templates/zotlit-profile.refused.md";
    const trashFile = vi.fn(() => Effect.void);
    const { ctx } = yield* tabOver({
      profile: profilesReady({
        diagnostics: [
          { code: "invalid-profile-document" as const, path, message: "x" },
        ],
      }),
      vault: everyFile,
      fileManager: { trashFile },
    });
    const recorded = recordingRuns(ctx.tab);
    const excluded = list(
      profilesPage(
        stubService<SettingTabContext>("SettingTabContext", {
          tab: recorded.tab,
          app: ctx.app,
        }),
      ),
      "settings_profile_excluded",
    );

    excluded.onDelete!(0);
    yield* recorded.ran(1);
    expect(
      trashFile,
      "Cancel put the document in the trash",
    ).not.toHaveBeenCalled();
  }),
);

const opening = (prototype: { open: () => void }) =>
  Effect.acquireDisposable(
    Effect.sync(() => {
      const opened = Effect.runSync(Queue.unbounded<void>());
      const open = prototype.open;
      const spy = vi.spyOn(prototype, "open").mockImplementation(function (
        this: unknown,
      ) {
        open.call(this);
        Queue.offerUnsafe(opened, undefined);
      });
      return Object.assign(spy, { opened: Queue.take(opened) });
    }),
  );

it.effect(
  "collects a destination before creating a Profile and cancels without a write",
  () =>
    Effect.gen(function* () {
      const create = vi.fn(() => Effect.succeed(BOOKS));
      const resolved = profileReader().resolveProfile("default")!;
      const plan: ProfileCreation = {
        profile: resolved,
        source: "",
        inherited: [],
        constraint: {
          kind: "invalid-name",
          message: "Invalid name",
        },
        create,
      };
      const { ctx, rebuilt, opens } = yield* tabOver({
        profile: {
          resolveProfile: () => Effect.succeed(resolved),
          prepareCreate: () => Effect.succeed(plan),
        },
      });
      const profiles = list(profilesPage(ctx), "settings_profile_other");
      const before = Modal.instances.length;
      const shown = yield* opening(Modal.prototype);
      profiles.addItem!.action(document.createElement("div"));
      yield* shown.opened;
      expect(Modal.instances).toHaveLength(before + 1);
      const modal = Modal.instances.at(-1)!;
      modal.onOpen();
      modal.close();
      modal.onClose();
      yield* Queue.take(rebuilt);
      expect(create).not.toHaveBeenCalled();
      expect(opens.opened).toEqual([]);
    }),
);

const partialsTabOver = Effect.fnUntraced(function* (
  template: Partial<Template["Service"]>,
  options: {
    vault?: Partial<Vault["Service"]>;
    close?: () => void;
  } = {},
) {
  const opens = workbenchOpens();
  const { tab, rebuilt } = yield* rebuildingSettingTab(
    Layer.mergeAll(
      Layer.mock(Template, template),
      Layer.mock(Vault, options.vault ?? {}),
      Layer.mock(Workspace, opens.workspace),
    ),
    options,
  );
  const app = stubService<App>("App", {});
  const ctx = stubService<SettingTabContext>("SettingTabContext", { tab, app });
  return { ctx, rebuilt, opens };
});

const AUTHORS = {
  name: "authors",
  path: "Templates/zotlit-partial.authors.md",
  language: "liquid",
} as const;

function partialList(
  ctx: SettingTabContext,
): SettingDefinitionList<SettingsKey> {
  const list = partialItems(ctx).find(
    (row): row is SettingDefinitionList<SettingsKey> =>
      "type" in row && row.type === "list",
  );
  if (!list) throw new Error("Expected the Partials list");
  return list;
}
it.effect(
  "holds Delete in the row's menu and trashes the partial once confirmed",
  () =>
    Effect.gen(function* () {
      using _answer = answerConfirmation(true);
      const deletePartial = vi.fn(() => Effect.void);
      const { ctx, rebuilt } = yield* partialsTabOver({
        ...templatesReady({ partials: [AUTHORS] }),
        deletePartial,
      });
      const more = renderRow(partialList(ctx).items![0]!)
        .components.filter((control) => control instanceof ExtraButtonComponent)
        .find((button) => button.icon === "more-horizontal")!;
      Object.assign(more, {
        extraSettingsEl: document.createElement("button"),
      });
      more.click();

      const menu = Menu.instances.at(-1)!;
      menu.items[0]!.click();
      yield* Queue.take(rebuilt);
      expect(deletePartial).toHaveBeenCalledWith("authors");
    }),
);

it.effect("closes settings only once Add partial has created a document", () =>
  Effect.gen(function* () {
    const close = vi.fn();
    const createPartial = vi.fn(() => Effect.succeed(new TFile()));
    const partialFile = new TFile();
    partialFile.path = AUTHORS.path;
    const { ctx, rebuilt, opens } = yield* partialsTabOver(
      {
        ...templatesReady(),
        getPartialNames: Effect.succeed([]),
        createPartial,
      },
      {
        vault: { getFileByPath: () => Effect.succeed(partialFile) },
        close,
      },
    );
    const prompt = yield* opening(Modal.prototype);
    const promptAnswers = Effect.fnUntraced(function* (name: string | null) {
      list.addItem!.action(document.createElement("button"));
      yield* prompt.opened;
      answerPartialPrompt(Modal.instances.at(-1)!, name);
      yield* Queue.take(rebuilt);
    });
    const list = partialList(ctx);

    yield* promptAnswers(null);
    expect(createPartial).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(opens.opened).toEqual([]);

    yield* promptAnswers("authors");
    expect(createPartial).toHaveBeenCalledWith("authors", {});
    expect(close).toHaveBeenCalled();
    expect(opens.opened.map(({ state }) => state)).toEqual([
      { file: AUTHORS.path },
    ]);
  }),
);
