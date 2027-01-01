import { describe, expect, it } from "vitest";

import { companionDocsUrl } from "@zotlit/obsidian-kit/docs-url.ts";

import type { WelcomeState } from "./presentation.ts";
import { bannerBadge, bannerSections, welcomeSteps } from "./presentation.ts";

const SET_UP: WelcomeState = {
  source: "file",
  migrationPending: false,
  dismissed: false,
  requested: false,
  requests: 0,
  stepsShown: false,
  converted: false,
  connection: { status: "connected", path: "~/Zotero", itemCount: 3 },
  companionInstalled: false,
  readerStatus: "connected",
  literatureFolder: "literatures",
  literatureFolderExists: true,
  templateConversionPending: false,
  templateFolder: "templates",
  templateConversionResult: null,
  v1TemplatesPresent: false,
  notFound: false,
  version: "2.2.0",
  updatePending: false,
  noticesEnabled: true,
};
const RESULT = { document: "templates/Default.md", trashed: 4 };

describe("bannerSections", () => {
  it.each<[string, Partial<WelcomeState>, ReturnType<typeof bannerSections>]>([
    ["nothing once setup is complete", {}, null],
    [
      "the steps while the folder is missing",
      { literatureFolderExists: false },
      {
        steps: "open",
        connect: true,
        conversion: null,
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "the folder step alone while the Library View says Zotero is not found",
      {
        literatureFolderExists: false,
        connection: { status: "missing" },
        notFound: true,
      },
      {
        steps: "open",
        connect: false,
        conversion: null,
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "no Connect step while the online library builds its first copy",
      { source: "web-api", connection: { status: "missing" } },
      {
        steps: "open",
        connect: false,
        conversion: null,
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "nothing while the connection is checked",
      { literatureFolderExists: false, connection: { status: "checking" } },
      null,
    ],
    [
      "nothing after a dismissal, setup incomplete",
      { literatureFolderExists: false, dismissed: true },
      null,
    ],
    [
      "the steps on request, setup complete",
      { requested: true },
      {
        steps: "open",
        connect: true,
        conversion: null,
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "the conversion offer while it is pending, the done steps folded",
      { templateConversionPending: true },
      {
        steps: "folded",
        connect: true,
        conversion: "offer",
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "the conversion result while cleanup remains, the done steps folded",
      { templateConversionResult: { ...RESULT, pendingCleanup: ["a.md"] } },
      {
        steps: "folded",
        connect: true,
        conversion: "result",
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "nothing for a clean conversion result, setup complete",
      { templateConversionResult: { ...RESULT, pendingCleanup: [] } },
      null,
    ],
    [
      "the Migration Prompt and the Zotero 10 guidance of a v1 upgrade, dismissed before",
      { migrationPending: true, dismissed: true, v1TemplatesPresent: true },
      {
        steps: "folded",
        connect: true,
        conversion: null,
        migration: true,
        companion: true,
        update: false,
      },
    ],
    [
      "the conversion offer in place of the v1 guide",
      {
        migrationPending: true,
        v1TemplatesPresent: true,
        templateConversionPending: true,
      },
      {
        steps: "folded",
        connect: true,
        conversion: "offer",
        migration: false,
        companion: true,
        update: false,
      },
    ],
    [
      "the update alone, setup complete",
      { updatePending: true },
      {
        steps: false,
        connect: false,
        conversion: null,
        migration: false,
        companion: false,
        update: true,
      },
    ],
    [
      "the update alone after a dismissal, setup incomplete",
      { updatePending: true, dismissed: true, literatureFolderExists: false },
      {
        steps: false,
        connect: false,
        conversion: null,
        migration: false,
        companion: false,
        update: true,
      },
    ],
    [
      "nothing for an update while release notices are off",
      { updatePending: true, noticesEnabled: false },
      null,
    ],
    [
      "no steps beside a notice while the connection is checked",
      { templateConversionPending: true, connection: { status: "checking" } },
      {
        steps: false,
        connect: false,
        conversion: "offer",
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "the result of a conversion run in this session, the done steps folded",
      {
        converted: true,
        templateConversionResult: { ...RESULT, pendingCleanup: [] },
      },
      {
        steps: "folded",
        connect: true,
        conversion: "result",
        migration: false,
        companion: false,
        update: false,
      },
    ],
    [
      "the conversion result of a v1 upgrade, the done steps folded",
      {
        migrationPending: true,
        templateConversionResult: { ...RESULT, pendingCleanup: [] },
      },
      {
        steps: "folded",
        connect: true,
        conversion: "result",
        migration: false,
        companion: true,
        update: false,
      },
    ],
  ])("shows %s", (_, state, sections) => {
    expect(bannerSections({ ...SET_UP, ...state })).toEqual(sections);
  });
});

describe("bannerBadge", () => {
  it.each<[string, Partial<WelcomeState>, string]>([
    ["a fresh install", { literatureFolderExists: false }, "get-started"],
    ["an update alone", { updatePending: true }, "updated"],
    [
      "an update while release notices are off",
      { updatePending: true, noticesEnabled: false, requested: true },
      "get-started",
    ],
    [
      "a v1 upgrade beside an update",
      { migrationPending: true, updatePending: true },
      "upgraded",
    ],
  ])("names %s", (_, state, badge) => {
    expect(bannerBadge({ ...SET_UP, ...state })).toBe(badge);
  });
});

describe("welcomeSteps", () => {
  const ids = (state: Partial<WelcomeState> = {}, connect = true) =>
    welcomeSteps({ ...SET_UP, ...state }, connect).map((step) => step.id);
  const step = (
    id: ReturnType<typeof welcomeSteps>[number]["id"],
    state: Partial<WelcomeState> = {},
    connect = true,
  ) => welcomeSteps({ ...SET_UP, ...state }, connect).find((s) => s.id === id)!;

  it("opens the first unfinished step and keeps every completed action available", () => {
    const steps = welcomeSteps(
      {
        ...SET_UP,
        companionInstalled: true,
        readerStatus: "connected",
      },
      true,
    );
    expect(steps.map(({ id, open }) => [id, open])).toEqual([
      ["connect", false],
      ["folder", false],
      ["library", false],
      ["companion", false],
      ["reader", false],
    ]);
    expect(steps.map((s) => s.action?.kind)).toEqual([
      "open-settings",
      "pick-folder",
      "search-library",
      undefined,
      undefined,
    ]);
  });

  it("opens Folder after a connected Zotero library", () => {
    const steps = welcomeSteps(
      { ...SET_UP, literatureFolderExists: false },
      true,
    );
    expect(steps.map(({ id, open }) => [id, open])).toEqual([
      ["connect", false],
      ["folder", true],
      ["library", false],
      ["companion", false],
      ["reader", false],
    ]);
  });

  it.each([
    {
      name: "missing",
      connection: { status: "missing" } as const,
      expected: {
        state: "warn",
        action: { kind: "locate-zotero" },
      },
    },
    {
      name: "checking",
      connection: { status: "checking" } as const,
      expected: {
        state: "checking",
        action: undefined,
      },
    },
    {
      name: "connected",
      connection: {
        status: "connected",
        path: "~/Zotero",
        itemCount: 1_204,
      } as const,
      expected: {
        state: "done",
        action: { kind: "open-settings" },
      },
    },
  ])("describes a $name Zotero connection", ({ connection, expected }) => {
    expect(step("connect", { connection })).toMatchObject(expected);
  });

  it("leaves Connect out and offers no Library search when Zotero is not found", () => {
    const state = {
      connection: { status: "missing" } as const,
      notFound: true,
    };
    expect(ids(state, false)).toEqual([
      "folder",
      "library",
      "companion",
      "reader",
    ]);
    expect(step("library", state, false).action).toBeUndefined();
  });

  it("recommends Companion until Zotero reports it installed", () => {
    expect(step("companion")).toMatchObject({
      state: "todo",
      action: { kind: "open-external", url: companionDocsUrl() },
    });
    expect(step("companion", { companionInstalled: true })).toMatchObject({
      state: "done",
      action: undefined,
    });
  });

  it.each([
    [
      "install",
      {
        kind: "open-external",
        url: "obsidian://show-plugin?id=zotlit-reader",
      },
    ],
    ["turn-on", { kind: "turn-on-reader" }],
    ["connected", undefined],
  ] as const)("gives Reader its %s action", (readerStatus, action) => {
    expect(step("reader", { readerStatus })).toMatchObject({
      state: readerStatus === "connected" ? "done" : "todo",
      action,
    });
  });
});

function* combinations(): Generator<Partial<WelcomeState>> {
  const flags = [
    "migrationPending",
    "requested",
    "converted",
    "templateConversionPending",
    "v1TemplatesPresent",
    "updatePending",
    "notFound",
  ] as const;
  for (let mask = 0; mask < 1 << flags.length; mask++) {
    for (const folder of [true, false]) {
      for (const result of [
        null,
        { ...RESULT, pendingCleanup: [] },
        { ...RESULT, pendingCleanup: ["a.md"] },
      ]) {
        const state: Partial<WelcomeState> = {
          literatureFolderExists: folder,
          templateConversionResult: result,
        };
        flags.forEach((flag, i) => {
          state[flag] = (mask & (1 << i)) !== 0;
        });
        yield state;
      }
    }
  }
}

describe("a dismissal", () => {
  const DISMISSED = {
    dismissed: true,
    requested: false,
    converted: false,
    migrationPending: false,
    updatePending: false,
  } as const;

  it("keeps it hidden after a reload, until a later update or a new Migration Prompt", () => {
    for (const state of combinations()) {
      const reloaded = { ...SET_UP, ...state, ...DISMISSED };
      expect(bannerSections(reloaded)).toBeNull();
      expect(bannerSections({ ...reloaded, updatePending: true })?.update).toBe(
        true,
      );
      expect(
        bannerSections({ ...reloaded, migrationPending: true }),
      ).not.toBeNull();
    }
  });
});
