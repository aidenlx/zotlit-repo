import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(id: string): Promise<string> {
      return Promise.resolve(id);
    }
  };
});

import { layerMenuKit } from "./__fixtures__/menu-kit.ts";
import { layerObsidianLinks } from "./obsidian.ts";
import { layerReaderPageMenu } from "./reader-page.ts";

type PageMenuEvent = _ZoteroTypes.Reader.EventParams<"createViewContextMenu">;

const ATTACHMENT_ID = 2;

const paper = {
  isRegularItem: () => true,
} satisfies Partial<Zotero.Item> as Zotero.Item;

function attachment(
  contentType: "epub" | "pdf",
  parent?: Zotero.Item,
): Zotero.Item {
  const item = {
    isRegularItem: () => false,
    isPDFAttachment: () => contentType === "pdf",
    get topLevelItem(): Zotero.Item {
      return parent ?? (item as Zotero.Item);
    },
  } satisfies Partial<Zotero.Item>;
  return item as Zotero.Item;
}

async function pageMenuOf(opened: Zotero.Item): Promise<string[]> {
  const handlers: ((event: PageMenuEvent) => void)[] = [];
  vi.stubGlobal("Zotero", {
    Items: { get: (id: number) => id === ATTACHMENT_ID && opened },
    Reader: {
      registerEventListener: (
        _type: string,
        handler: (event: PageMenuEvent) => void,
      ) => void handlers.push(handler),
    },
  });
  await using companion = ManagedRuntime.make(
    layerReaderPageMenu.pipe(
      Layer.provide(layerObsidianLinks("2.3.0")),
      Layer.provide(layerMenuKit),
    ),
  );
  await companion.runPromise(Effect.void);

  const entries: string[] = [];
  for (const handler of handlers)
    handler({
      reader: { itemID: ATTACHMENT_ID } as _ZoteroTypes.ReaderInstance,
      params: {},
      append: ({ label }) => void entries.push(label),
    });
  return entries;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the page menu of Zotero's reader", () => {
  it.each([
    [
      "a PDF of a paper",
      attachment("pdf", paper),
      ["zotlit-menu-reader-page-open", "zotlit-menu-reader-page-open-pdf"],
    ],
    [
      "a standalone PDF",
      attachment("pdf"),
      ["zotlit-menu-reader-page-open-pdf"],
    ],
    ["a standalone EPUB", attachment("epub"), []],
  ])(
    "offers on %s the entries that Obsidian can open",
    async (_, item, ids) => {
      expect(await pageMenuOf(item)).toEqual(ids);
    },
  );
});
