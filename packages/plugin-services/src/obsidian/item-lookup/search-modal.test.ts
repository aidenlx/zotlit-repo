import type { PluginSettings } from "#obsidian/settings/service.ts";
import { Effect } from "effect";
import type { App } from "obsidian";
import { SuggestModal } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { SearchSession, SearchSessionOptions } from "./handle.ts";
import type { SearchNotice } from "./search-component.ts";
import type { ItemSearchDeps } from "./search-modal.ts";
import { ItemSearchModal, pickItem } from "./search-modal.ts";
import type { SearchHit } from "./service.ts";

import { platformDefaults as defaultSettings } from "#__fixtures__/platform-settings.ts";

const figures = hit("DMRGRART");
const rules = hit("RUGIER24");

function hit(indexedKey: string): SearchHit {
  return { item: { indexedKey } } as unknown as SearchHit;
}

const enterEvent = {
  key: "Enter",
  type: "keydown",
  isComposing: false,
} as KeyboardEvent;
const click = { button: 0, type: "click" } as MouseEvent;

class TestModal extends ItemSearchModal {
  readonly chosen: string[] = [];

  override onChooseSuggestion(chosen: SearchHit): void {
    this.chosen.push(chosen.item.indexedKey);
  }
}

function searches(missing: SearchNotice | null = null) {
  const answers = new Map<string, PromiseWithResolvers<SearchHit[]>>();
  const opened: SearchSessionOptions[] = [];
  const session: SearchSession = {
    missingComponent: () => missing,
    search: (query) => {
      const answer = Promise.withResolvers<SearchHit[]>();
      answers.set(query, answer);
      return answer.promise;
    },
    close: () => undefined,
    [Symbol.dispose]: () => undefined,
  };
  const deps: ItemSearchDeps = {
    app: stubService<App>("App", {}),
    lookup: {
      openSession: (options) => {
        if (options) opened.push(options);
        return session;
      },
    },
    settings: stubService<Pick<PluginSettings["Service"], "current">>(
      "PluginSettings",
      {
        current: Effect.succeed(defaultSettings),
      },
    ),
    bridge: { runSync: Effect.runSync },
  };
  return { answers, deps, opened };
}

function driver(
  modal: ItemSearchModal,
  answers: Map<string, PromiseWithResolvers<SearchHit[]>>,
) {
  const shown = new Map<string, Promise<SearchHit[]>>();
  return {
    type: (query: string) => {
      shown.set(query, Promise.resolve(modal.getSuggestions(query)));
    },
    answer: async (query: string, hits: SearchHit[]) => {
      answers.get(query)!.resolve(hits);
      await shown.get(query);
    },
    enter: () => {
      const { handlers } = modal.scope as unknown as {
        handlers: {
          modifiers: string[] | null;
          key: string | null;
          func: (evt: KeyboardEvent) => unknown;
        }[];
      };
      const handler = handlers.find(
        (h) => h.key === "Enter" && h.modifiers?.length === 0,
      );
      handler!.func(enterEvent);
    },
  };
}

function setup() {
  const { answers, deps } = searches();
  const modal = new TestModal(deps);
  modal.onOpen();
  return { modal, ...driver(modal, answers) };
}

describe("ItemSearchModal", () => {
  const showMissing = (missing: SearchNotice) => {
    const { deps, opened } = searches(missing);
    const modal = new TestModal(deps);
    const shown: { text: string; press?: () => void }[] = [];
    const empty = {
      setAttribute: () => undefined,
      createDiv: ({ text }: { text: string }) => shown.push({ text }),
      createEl: (_tag: string, { text }: { text: string }) => {
        const row: { text: string; press?: () => void } = { text };
        shown.push(row);
        return {
          addEventListener: (_type: string, press: () => void) => {
            row.press = press;
          },
        };
      },
    };
    Object.defineProperty(modal, "resultContainerEl", {
      value: {
        setAttribute: () => undefined,
        removeAttribute: () => undefined,
        replaceChildren: () => {
          shown.length = 0;
        },
        createDiv: () => empty,
      },
    });
    modal.onOpen();
    modal.onNoSuggestion();
    return Object.assign(shown, { modal, opened });
  };

  it("shows the progress where the rows would be while the index of the local database builds, and searches again when the index changes", () => {
    const shown = showMissing({ done: 3, total: 7 });
    const typed = vi.fn<(event: Event) => boolean>(() => true);
    Object.defineProperty(shown.modal, "inputEl", {
      value: { dispatchEvent: typed },
    });

    expect(shown.map(({ text }) => text)).toEqual([
      m.item_search_index_building({ done: 3, total: 7 }),
    ]);
    shown.opened[0]?.onIndexChange?.();
    expect(typed.mock.calls.map(([event]) => event.type)).toEqual(["input"]);
  });

  it("names the Search index row when the index is not complete, with the button that opens it", () => {
    const open = vi.fn();
    const shown = showMissing({ incomplete: "disk I/O error", open });

    expect(shown.map(({ text }) => text)).toEqual([
      m.item_search_index_incomplete_row(),
      m.item_search_component_open_settings(),
    ]);
    shown[1]?.press?.();
    expect(open).toHaveBeenCalledOnce();
  });

  it("shows where the rows would be that search needs the search component, with the button that opens the pack", () => {
    const open = vi.fn();
    const shown = showMissing({ status: { kind: "pack-absent" }, open });

    expect(shown.map(({ text }) => text)).toEqual([
      m.item_search_component_missing(),
      m.settings_resource_pack_open(),
    ]);
    shown[1]?.press?.();
    expect(open).toHaveBeenCalledOnce();
  });

  it("says that search could not start, with the button that opens its settings row, when the installed search component did not start", () => {
    const open = vi.fn();
    const shown = showMissing({
      status: { kind: "failed", detail: "library load disallowed" },
      open,
    });

    expect(shown.map(({ text }) => text)).toEqual([
      m.item_search_component_failed(),
      m.item_search_component_open_settings(),
    ]);
    shown[1]?.press?.();
    expect(open).toHaveBeenCalledOnce();
  });

  it("names the plugin to update where the rows would be when the pack does not fit this ZotLit", () => {
    const shown = showMissing({
      status: { kind: "plugin-outdated" },
      open: vi.fn(),
    });

    expect(shown.map(({ text }) => text)).toEqual([
      m.settings_resource_pack_status_plugin_outdated(),
      m.settings_resource_pack_open(),
    ]);
  });

  it("chooses a row at once when its answer is the typed query's", async () => {
    const { modal, type, answer } = setup();
    type("ten simple");
    await answer("ten simple", [rules, figures]);

    modal.selectSuggestion(figures, click);

    expect(modal.chosen).toEqual(["DMRGRART"]);
  });

  it("chooses the first row of the typed query's answer when Enter comes before it", async () => {
    const { modal, type, answer, enter } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    enter();
    expect(modal.chosen).toEqual([]);

    await answer("ten simple", [rules, figures]);
    expect(modal.chosen).toEqual(["RUGIER24"]);
  });

  it("waits on Enter before the first answer, while the list has no row", async () => {
    const { modal, type, answer, enter } = setup();
    type("ten simple");

    enter();
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual(["RUGIER24"]);
  });

  it("waits on Enter after an answer with no hits, while the list has no row", async () => {
    const { modal, type, answer, enter } = setup();
    type("ten simpl");
    await answer("ten simpl", []);
    type("ten simple");

    enter();
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual(["RUGIER24"]);
  });

  it("waits for the last query typed before the answer", async () => {
    const { modal, type, answer, enter } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten");
    enter();
    type("ten simple");

    await answer("ten", [figures, rules]);
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual(["RUGIER24"]);
  });

  it("drops a click on a row of an earlier query's answer", async () => {
    const { modal, type, answer } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual([]);
  });

  it("chooses nothing when the modal closes before the answer", async () => {
    const { modal, type, answer, enter } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");
    enter();

    modal.close();
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual([]);
  });
});

describe("pickItem", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function openPicker() {
    const { answers, deps } = searches();
    let opened: ItemSearchModal | undefined;
    vi.spyOn(SuggestModal.prototype, "open").mockImplementation(function (
      this: SuggestModal<SearchHit>,
    ) {
      opened = this as unknown as ItemSearchModal;
      opened.onOpen();
    });
    const picked = pickItem(deps, "Pick an Item");
    return { picked, modal: opened!, ...driver(opened!, answers) };
  }

  it("resolves to the first row of the typed query's answer after Enter waited for it", async () => {
    const { picked, type, answer, enter } = openPicker();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");
    enter();

    await answer("ten simple", [rules, figures]);

    await expect(picked).resolves.toBe(rules);
  });

  it("resolves to null when the picker closes while Enter waits", async () => {
    const { picked, modal, type, answer, enter } = openPicker();
    type("ten simple");
    enter();

    modal.close();
    await answer("ten simple", [rules, figures]);

    await expect(picked).resolves.toBeNull();
  });

  it("resolves to null when a click on a row of an earlier answer is dropped and the picker closes", async () => {
    const { picked, modal, type, answer } = openPicker();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    modal.close();

    await expect(picked).resolves.toBeNull();
  });
});
