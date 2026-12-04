import type { CitedByHost } from "#__fixtures__/cited-by.ts";
import type { App } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { previewAtom } from "./atoms.ts";
import { holdCitedByModel, makeCitedByModel } from "./model.ts";
import { sameLayout, watchCitedByView } from "./view.tsx";

import { makeCitedByHost } from "#__fixtures__/cited-by.ts";

let host: CitedByHost;
let releaseModel: () => void;
let stopWatching: () => void;
let requestSaveLayout: App["workspace"]["requestSaveLayout"];
let model: ReturnType<typeof makeCitedByModel>;

beforeEach(async () => {
  host = await makeCitedByHost();
  model = makeCitedByModel();
  releaseModel = holdCitedByModel(host.registry, model);
  requestSaveLayout = Object.assign(
    vi.fn(() => requestSaveLayout),
    {
      cancel: () => requestSaveLayout,
      run: () => Promise.resolve(),
    },
  );
  const app = stubService<App>("App", {
    workspace: stubService<App["workspace"]>("Workspace", {
      requestSaveLayout,
    }),
  });
  stopWatching = watchCitedByView(app, host.registry, model);
});

afterEach(async () => {
  stopWatching();
  releaseModel();
  await host.close();
});

describe("Cited By view state", () => {
  it("requests a layout save when a persisted control changes", async () => {
    host.registry.update(model.layout, (layout) => ({
      ...layout,
      searchVisible: true,
      search: "cites",
    }));

    await vi.waitFor(() => expect(requestSaveLayout).toHaveBeenCalledOnce());
  });

  it("keeps controls and clears note-local state when the target changes", async () => {
    host.registry.set(model.layout, {
      searchVisible: true,
      search: "cites",
      moreContext: true,
      sort: "alphabeticalReverse",
    });
    host.registry.set(model.note, {
      collapsed: ["Notes/alpha.md"],
      expansions: { "Notes/alpha.md\ncitekey:0:8:key": { start: 0, end: 20 } },
    });

    host.follow("Literature/Item.md", "ABCD2345");

    await vi.waitFor(() =>
      expect(host.registry.get(model.note)).toEqual({
        collapsed: [],
        expansions: {},
      }),
    );
    expect(host.registry.get(model.layout)).toEqual({
      searchVisible: true,
      search: "cites",
      moreContext: true,
      sort: "alphabeticalReverse",
    });
  });

  it("drops only the excerpt expansions of a changed source", async () => {
    const changed = host.vault.add("Notes/alpha.md");
    const kept = host.vault.add("Notes/beta.md");
    host.registry.set(model.note, {
      collapsed: [],
      expansions: {
        [`${changed.path}\ncitekey:0:8:key`]: { start: 0, end: 20 },
        [`${kept.path}\ncitekey:0:8:key`]: { start: 0, end: 20 },
      },
    });

    host.metadataCache.change(changed, {});

    await vi.waitFor(() =>
      expect(host.registry.get(model.note).expansions).toEqual({
        [`${kept.path}\ncitekey:0:8:key`]: { start: 0, end: 20 },
      }),
    );
  });

  it("reads a preview from the note text with no parse", async () => {
    const source = host.vault.add("Notes/alpha.md", "Alpha cites @doe2024.");
    using _held = {
      [Symbol.dispose]: host.registry.mount(previewAtom(source.path)),
    };

    await vi.waitFor(() =>
      expect(host.registry.get(previewAtom(source.path))).toMatchObject({
        status: "ready",
        source: "Alpha cites @doe2024.",
      }),
    );
    host.vault.modify(source, "Typed. Alpha cites @doe2024.");
    host.metadataCache.change(source, {});

    await vi.waitFor(() =>
      expect(host.registry.get(previewAtom(source.path))).toMatchObject({
        status: "ready",
        source: "Typed. Alpha cites @doe2024.",
      }),
    );
  });

  it("compares only the persisted layout fields", () => {
    const layout = host.registry.get(model.layout);
    expect(sameLayout(layout, { ...layout })).toBe(true);
    expect(sameLayout(layout, { ...layout, moreContext: true })).toBe(false);
  });
});
