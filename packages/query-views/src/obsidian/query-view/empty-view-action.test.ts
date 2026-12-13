import type { App, WorkspaceLeaf } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { installEmptyViewAction } from "./empty-view-action.ts";

const OWNED = ".zt-empty-state-new-query";

class FakeElement extends EventTarget {
  readonly classes: readonly string[];
  readonly #list: FakeActionList | null;
  constructor(classes: readonly string[], list: FakeActionList | null) {
    super();
    this.classes = classes;
    this.#list = list;
  }
  createSpan(): FakeElement {
    return new FakeElement([], null);
  }
  setAttribute(): void {}
  replaceChildren(): void {}
  remove(): void {
    if (this.#list)
      this.#list.items = this.#list.items.filter((it) => it !== this);
  }
}

class FakeActionList {
  items: FakeElement[] = [];
  readonly children = { item: (index: number) => this.items[index] ?? null };
  instanceOf(): boolean {
    return true;
  }
  createDiv({ cls }: { cls: string[] }): FakeElement {
    const element = new FakeElement(cls, this);
    this.items.push(element);
    return element;
  }
  insertBefore(): void {}
  querySelector(selector: string): FakeElement | null {
    return (
      this.items.find((it) => it.classes.includes(selector.slice(1))) ?? null
    );
  }
}

/** Obsidian's view of an empty tab, which builds its actions again on each open. */
class FakeEmptyView {
  readonly actionListEl = new FakeActionList();
  opening: Promise<void> = Promise.resolve();
  getViewType(): string {
    return "empty";
  }
  async onOpen(): Promise<void> {
    this.actionListEl.items = [];
    await this.opening;
  }
}

interface FakeLeaf {
  view: object;
  _empty: FakeEmptyView;
}

const tab = (): FakeLeaf => {
  const empty = new FakeEmptyView();
  return { view: empty, _empty: empty };
};

// The fakes hold only the members of Obsidian's private views that the action reads.
const asLeaf = (leaf: FakeLeaf): WorkspaceLeaf => leaf as never;

const install = (leaves: FakeLeaf[], run = vi.fn()) =>
  installEmptyViewAction(
    stubService<App>("App", {
      workspace: stubService<App["workspace"]>("Workspace", {
        iterateAllLeaves: (callback: (leaf: WorkspaceLeaf) => unknown) => {
          for (const leaf of leaves) callback(asLeaf(leaf));
        },
      }),
      internalPlugins: stubService<App["internalPlugins"]>("InternalPlugins", {
        getEnabledPluginById: () => null,
      }),
    }),
    { commandId: "zotlit:new-query-file", run },
  );

const button = (view: FakeEmptyView) => view.actionListEl.querySelector(OWNED);

beforeEach(() => {
  vi.stubGlobal("HTMLElement", FakeElement);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("installEmptyViewAction", () => {
  it("removes its button from an empty view that another view hides, and the button runs nothing after", () => {
    const leaf = tab();
    const run = vi.fn();
    const action = install([leaf], run);
    const added = button(leaf._empty);
    expect(added).not.toBeNull();

    leaf.view = {};
    action[Symbol.dispose]();
    added?.dispatchEvent(new Event("click"));

    expect(button(leaf._empty)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("adds no button when an open that started before the disposal ends after it", async () => {
    const leaf = tab();
    const action = install([leaf]);
    let finish!: () => void;
    leaf._empty.opening = new Promise((resolve) => (finish = resolve));
    const opened = leaf._empty.onOpen();

    action[Symbol.dispose]();
    finish();
    await opened;

    expect(button(leaf._empty)).toBeNull();
  });

  it("leaves the actions that it did not add", () => {
    const leaf = tab();
    const action = install([leaf]);
    const other = leaf._empty.actionListEl.createDiv({
      cls: ["other-plugin-action"],
    });

    action[Symbol.dispose]();

    expect(leaf._empty.actionListEl.items).toEqual([other]);
  });
});
