import type { PluginSettings } from "#obsidian/settings/service.ts";
import { Effect } from "effect";
import type { App } from "obsidian";
import { SuggestModal } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { SearchTarget } from "./guidance.ts";
import type { SearchSession, SearchSessionOptions } from "./handle.ts";
import type { ItemSearchDeps } from "./search-modal.ts";
import { ItemSearchModal, pickItem } from "./search-modal.ts";
import type { SearchState } from "./search-state.ts";
import type { SearchHit } from "./service.ts";

import { platformDefaults as defaultSettings } from "#__fixtures__/platform-settings.ts";

const figures = hit("DMRGRART");
const rules = hit("RUGIER24");

function hit(indexedKey: string): SearchHit {
  return Object.assign({} satisfies Partial<SearchHit> as SearchHit, {
    item: { indexedKey },
  });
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

function searches(state: SearchState = { _tag: "Ready", updating: false }) {
  const answers = new Map<string, PromiseWithResolvers<SearchHit[]>>();
  const opened: SearchSessionOptions[] = [];
  const targets: SearchTarget[] = [];
  const searched: Parameters<SearchSession["search"]>[1][] = [];
  const session: SearchSession = {
    state: () => state,
    search: (query, options) => {
      searched.push(options);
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
      open: (target) => {
        targets.push(target);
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
  return { answers, deps, opened, searched, targets };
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
      const { handlers } = modal.scope as typeof modal.scope & {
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
  const showMissing = (state: SearchState) => {
    const { deps, opened, targets } = searches(state);
    const modal = new TestModal(deps);
    const close = vi.spyOn(modal, "close");
    const shown: { press?: () => void }[] = [];
    const empty = {
      setAttribute: () => undefined,
      createDiv: () => shown.push({}),
      createEl: () => {
        const row: { press?: () => void } = {};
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
    return Object.assign(shown, { modal, opened, targets, close });
  };

  it("searches again when the state of search changes", () => {
    const shown = showMissing({ _tag: "Building", done: 3, total: 7 });
    const typed = vi.fn<(event: Event) => boolean>(() => true);
    Object.defineProperty(shown.modal, "inputEl", {
      value: { dispatchEvent: typed },
    });

    shown.opened[0]?.onStateChange?.();
    expect(typed.mock.calls.map(([event]) => event.type)).toEqual(["input"]);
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

  it("chooses a row clicked on an earlier query's answer when the typed query's answer has it", async () => {
    const { modal, type, answer } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    expect(modal.chosen).toEqual([]);

    await answer("ten simple", [hit("RUGIER24"), hit("DMRGRART")]);
    expect(modal.chosen).toEqual(["DMRGRART"]);
  });

  it("stays open and chooses nothing when the typed query's answer does not have a row clicked on an earlier answer", async () => {
    const { modal, type, answer } = setup();
    const close = vi.spyOn(modal, "close");
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    await answer("ten simple", [rules]);

    expect(modal.chosen).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    modal.selectSuggestion(rules, click);
    expect(modal.chosen).toEqual(["RUGIER24"]);
  });

  it("chooses the row clicked after Enter while the typed query's answer is pending", async () => {
    const { modal, type, answer, enter } = setup();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    enter();
    modal.selectSuggestion(figures, click);
    await answer("ten simple", [rules, figures]);

    expect(modal.chosen).toEqual(["DMRGRART"]);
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

  function openPicker(libraries?: Parameters<typeof pickItem>[2]) {
    const { answers, deps, searched } = searches();
    let opened: ItemSearchModal | undefined;
    vi.spyOn(SuggestModal.prototype, "open").mockImplementation(function (
      this: SuggestModal<SearchHit>,
    ) {
      opened = this as ItemSearchModal;
      opened.onOpen();
    });
    const picked = pickItem(deps, "Pick an Item", libraries);
    return { picked, searched, modal: opened!, ...driver(opened!, answers) };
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

  it("searches only the libraries that the caller names", () => {
    const personal = {
      libraryID: 1,
      name: null,
      selector: { type: "personal" },
    } as const;
    const { searched, type } = openPicker([personal]);
    type("ten simple");
    expect(searched).toEqual([
      expect.objectContaining({ libraries: [personal] }),
    ]);
  });

  it("resolves to null when the picker closes while Enter waits", async () => {
    const { picked, modal, type, answer, enter } = openPicker();
    type("ten simple");
    enter();

    modal.close();
    await answer("ten simple", [rules, figures]);

    await expect(picked).resolves.toBeNull();
  });

  it("resolves to the row clicked on an earlier answer when the typed query's answer has it", async () => {
    const { picked, modal, type, answer } = openPicker();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    const later = hit("DMRGRART");
    await answer("ten simple", [rules, later]);

    await expect(picked).resolves.toBe(later);
  });

  it("resolves to null when the picker closes while a click on a row of an earlier answer waits", async () => {
    const { picked, modal, type, answer } = openPicker();
    type("");
    await answer("", [figures, rules]);
    type("ten simple");

    modal.selectSuggestion(figures, click);
    modal.close();

    await expect(picked).resolves.toBeNull();
  });
});
