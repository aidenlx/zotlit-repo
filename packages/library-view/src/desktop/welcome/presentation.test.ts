import { describe, expect, it } from "vitest";

import { companionDocsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { WelcomeState } from "./presentation.ts";
import {
  bannerBadge,
  bannerSections,
  conversionOfferPresentation,
  conversionResultPresentation,
  welcomeSteps,
} from "./presentation.ts";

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
      "the Connect step while only a refresh failed",
      { connection: { status: "missing" } },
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
      "the conversion result on request",
      {
        requested: true,
        templateConversionResult: { ...RESULT, pendingCleanup: [] },
      },
      {
        steps: "open",
        connect: true,
        conversion: "result",
        migration: false,
        companion: false,
        update: false,
      },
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
      "the update with the steps while setup is incomplete",
      { updatePending: true, literatureFolderExists: false },
      {
        steps: "open",
        connect: true,
        conversion: null,
        migration: false,
        companion: false,
        update: true,
      },
    ],
    [
      "the update with the Migration Prompt of a v1 upgrade",
      { updatePending: true, migrationPending: true, v1TemplatesPresent: true },
      {
        steps: "folded",
        connect: true,
        conversion: null,
        migration: true,
        companion: true,
        update: true,
      },
    ],
    [
      "the update with the conversion offer, the done steps folded",
      { updatePending: true, templateConversionPending: true },
      {
        steps: "folded",
        connect: true,
        conversion: "offer",
        migration: false,
        companion: false,
        update: true,
      },
    ],
    [
      "the update with the steps open on request",
      { updatePending: true, requested: true },
      {
        steps: "open",
        connect: true,
        conversion: null,
        migration: false,
        companion: false,
        update: true,
      },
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
      "the steps open on request while the connection is checked",
      { requested: true, connection: { status: "checking" } },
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
    ["the steps on request", { requested: true }, "get-started"],
    ["an update alone", { updatePending: true }, "updated"],
    [
      "an update beside the conversion offer",
      { updatePending: true, templateConversionPending: true },
      "updated",
    ],
    [
      "an update while setup is incomplete",
      { updatePending: true, literatureFolderExists: false },
      "updated",
    ],
    [
      "an update while release notices are off",
      { updatePending: true, noticesEnabled: false, requested: true },
      "get-started",
    ],
    ["a v1 upgrade", { migrationPending: true }, "upgraded"],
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
    expect(step("folder", { literatureFolderExists: false }).body).toBe(
      m.welcome_step_folder_body({ folder: "literatures" }),
    );
  });

  it.each([
    {
      name: "missing",
      connection: { status: "missing" } as const,
      expected: {
        state: "warn",
        body: m.welcome_step_connect_missing(),
        action: { kind: "locate-zotero" },
      },
    },
    {
      name: "checking",
      connection: { status: "checking" } as const,
      expected: {
        state: "checking",
        body: m.welcome_step_connect_checking(),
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
        body: m.welcome_step_connect_missing(),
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
      summary: m.welcome_step_companion_recommended(),
      body: m.welcome_step_companion_body(),
      action: {
        kind: "open-external",
        label: m.welcome_action_install_companion(),
        url: companionDocsUrl(),
      },
    });
    expect(step("companion", { companionInstalled: true })).toMatchObject({
      state: "done",
      summary: m.welcome_step_companion_installed(),
      action: undefined,
    });
  });

  it.each([
    ["turn-on", "obsidian://show-plugin?id=zotlit-reader"],
    ["connected", undefined],
  ] as const)("gives Reader its %s action", (readerStatus, url) => {
    expect(step("reader", { readerStatus })).toMatchObject({
      state: readerStatus === "connected" ? "done" : "todo",
      summary:
        readerStatus === "connected"
          ? m.welcome_step_reader_connected()
          : m.welcome_step_reader_recommended(),
      action: url ? { kind: "open-external", url } : undefined,
    });
  });
});

describe("template conversion presentation", () => {
  it("offers conversion to the converted default profile", () => {
    expect(conversionOfferPresentation("Research templates", null)).toEqual({
      title: m.welcome_template_conversion_title(),
      lead: m.welcome_template_conversion_lead(),
      detail: m.welcome_template_conversion_body({
        path: "Research templates/zotlit-profile.default.md",
      }),
      action: m.welcome_template_conversion_action(),
      refusal: null,
    });
  });

  it("keeps a conversion refusal readable after its notice is gone", () => {
    expect(
      conversionOfferPresentation("templates", {
        outcome: "refused",
        diagnostic: {
          code: "unsupported-legacy-template",
          message:
            "Legacy note template must contain one supported content insertion",
          difference: "content insertion",
          hint: "Keep one standard content render in the legacy note template.",
          files: ["templates/zotlit-note.liquid.md"],
        },
      }).refusal,
    ).toBe(
      m.notice_literature_note_template_conversion_unsupported({
        detail:
          "Legacy note template must contain one supported content insertion",
        files: "templates/zotlit-note.liquid.md",
      }),
    );
  });

  it.each([
    {
      name: "converted document",
      result: {
        document: "Research templates/zotlit-profile.default.md",
        trashed: 4,
        pendingCleanup: [] as string[],
      },
      body: m.welcome_template_conversion_completed_body({
        path: "Research templates/zotlit-profile.default.md",
        count: 4,
      }),
      retry: null,
    },
    {
      name: "retained legacy file",
      result: {
        document: null,
        trashed: 1,
        pendingCleanup: ["templates/zt-note.eta.md"],
      },
      body: m.welcome_template_conversion_completed_files({ count: 1 }),
      retry: m.welcome_template_cleanup_retry(),
    },
  ])("describes a $name", ({ result, body, retry }) => {
    expect(conversionResultPresentation(result)).toEqual({
      title: m.welcome_template_conversion_completed_title(),
      body,
      retained: result.pendingCleanup,
      retry,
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

  it("hides the banner in every combination of its sections", () => {
    for (const state of combinations()) {
      const before = { ...SET_UP, ...state };
      expect(
        bannerSections({ ...before, ...DISMISSED }),
        JSON.stringify(state),
      ).toBeNull();
    }
  });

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
