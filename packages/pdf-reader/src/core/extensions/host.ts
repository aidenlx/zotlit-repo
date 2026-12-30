import type { Contributions } from "#/core/extensions/contributions.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type { Subpath } from "#/core/subpath/parse.ts";
import type {
  ContextTarget,
  Observable,
  PdfReader,
  ReaderEvents,
  ReaderExtension,
  ReaderPage,
  ReaderSlot,
  ReaderTextSelection,
} from "#/core/types.ts";

import { DEFAULT_KINDS } from "#/core/extensions/contributions.ts";
import { Fence } from "#/core/extensions/fence.ts";

interface Entry<H> {
  readonly extension: ReaderExtension<H>;
  readonly fence: Fence;
  readonly reader: PdfReader;
  readonly offs: Set<() => void>;
  readonly layers: Set<string>;
  readonly slots: Map<ReaderSlot, HTMLElement>;
  readonly pages: WeakMap<ReaderPage, ReaderPage>;
  instance: Disposable | null;
}

export interface AttachContext<H> {
  readonly host: H;
  readonly subpath: Subpath | null;
}

interface ExtensionHostOptions {
  readonly host: ReaderHost;
  readonly reader: PdfReader;
  readonly contributions: Contributions;
  readonly dropLayer: (id: string) => void;
}

export class ExtensionHost<H> {
  readonly #options: ExtensionHostOptions;
  #entries: Entry<H>[] = [];

  constructor(options: ExtensionHostOptions) {
    this.#options = options;
  }

  attach(
    extensions: readonly ReaderExtension<H>[],
    context: AttachContext<H>,
  ): void {
    for (const extension of extensions) this.add(extension, context);
  }

  add(extension: ReaderExtension<H>, context: AttachContext<H>): void {
    const { host, reader } = this.#options;
    if (!(extension.kinds ?? DEFAULT_KINDS).includes(reader.kind)) return;
    const entry: Entry<H> = {
      extension,
      fence: new Fence({
        extension: extension.id,
        report: (error, where) => host.report(error, where),
        onFailure: () => this.#retire(entry),
      }),
      reader: this.#facade(reader, () => entry),
      offs: new Set(),
      layers: new Set(),
      slots: new Map(),
      pages: new WeakMap(),
      instance: null,
    };
    this.#entries.push(entry);
    entry.fence.run("attach", () => {
      const instance = extension.attach?.({
        reader: entry.reader,
        host: context.host,
        subpath: context.subpath,
      });
      if (instance) entry.instance = instance;
    });
  }

  remove(extension: ReaderExtension<H>): void {
    const removed = this.#entries.filter(
      (entry) => entry.extension === extension,
    );
    this.#entries = this.#entries.filter(
      (entry) => entry.extension !== extension,
    );
    for (const entry of removed) this.#retire(entry);
  }

  drawPage(page: ReaderPage): void {
    for (const entry of this.#entries) {
      const { extension, fence } = entry;
      if (!fence.live || !extension.drawPage) continue;
      fence.run("draw-page", () => {
        const owned = this.#page(entry, page);
        return extension.drawPage?.(
          owned,
          owned.layer(extension.id),
          entry.reader,
        );
      });
    }
  }

  contextMenu(target: ContextTarget): MenuItem[] {
    const items: MenuItem[] = [];
    for (const entry of this.#entries) {
      const { extension, fence } = entry;
      if (!fence.live || !extension.contextMenu) continue;
      fence.run("context-menu", () => {
        for (const item of extension.contextMenu?.(target, entry.reader) ??
          []) {
          items.push({
            ...item,
            run: () => {
              if (fence.live) fence.run("menu-item", () => item.run());
            },
          });
        }
      });
    }
    return items;
  }

  [Symbol.dispose](): void {
    for (const entry of [...this.#entries].reverse()) this.#retire(entry);
  }

  #page(entry: Entry<H>, page: ReaderPage): ReaderPage {
    const known = entry.pages.get(page);
    if (known) return known;
    const owned = Object.create(page, {
      layer: {
        value: (id: string, options?: Parameters<ReaderPage["layer"]>[1]) => {
          if (!entry.fence.live)
            return page.div.ownerDocument.createElement("div");
          entry.layers.add(id);
          return page.layer(id, options);
        },
      },
    }) as ReaderPage;
    entry.pages.set(page, owned);
    return owned;
  }

  #slot(entry: Entry<H>, reader: PdfReader, name: ReaderSlot): HTMLElement {
    const known = entry.slots.get(name);
    if (known) return known;
    if (!entry.fence.live)
      return reader.root.ownerDocument.createElement("div");
    const slot = reader.slot(name);
    const owned = slot.ownerDocument.createElement("div");
    owned.className = "zpr:contents";
    owned.dataset.zprExtension = entry.extension.id;
    slot.append(owned);
    entry.slots.set(name, owned);
    return owned;
  }

  #facade(reader: PdfReader, entry: () => Entry<H>): PdfReader {
    const on = <K extends keyof ReaderEvents>(
      event: K,
      listener: ReaderEvents[K],
    ): (() => void) => {
      const owner = entry();
      if (!owner.fence.live) return () => {};
      const fenced = ((payload: Parameters<ReaderEvents[K]>[0]) => {
        if (!owner.fence.live) return;
        const owned =
          event === "page-rendered"
            ? {
                page: this.#page(
                  owner,
                  (payload as Parameters<ReaderEvents["page-rendered"]>[0])
                    .page,
                ),
              }
            : payload;
        owner.fence.run(`event:${event}`, () =>
          (listener as (event: typeof owned) => void)(owned),
        );
      }) as ReaderEvents[K];
      const off = reader.on(event, fenced);
      owner.offs.add(off);
      return () => {
        owner.offs.delete(off);
        off();
      };
    };
    const observed = <T>(
      name: "state" | "document" | "text-selection",
      source: Observable<T>,
    ): Observable<T> => ({
      get: () => source.get(),
      subscribe: (listener) => {
        const owner = entry();
        if (!owner.fence.live) return () => {};
        const off = source.subscribe((value, previous) => {
          if (!owner.fence.live) return;
          owner.fence.run(`subscribe:${name}`, () => listener(value, previous));
        });
        owner.offs.add(off);
        return () => {
          owner.offs.delete(off);
          off();
        };
      },
    });
    const { textSelection } = reader;
    const ownedSelection: ReaderTextSelection | null = textSelection && {
      ...observed("text-selection", textSelection),
      clear: () => textSelection.clear(),
      endOn: (pageIndex) => textSelection.endOn(pageIndex),
      hideBar: () => {
        const owner = entry();
        if (!owner.fence.live) return () => {};
        const off = textSelection.hideBar();
        owner.offs.add(off);
        return () => {
          owner.offs.delete(off);
          off();
        };
      },
    };
    const pageOf = (page: ReaderPage | null) =>
      page && this.#page(entry(), page);
    return Object.create(reader, {
      on: { value: on },
      state: { value: observed("state", reader.state) },
      document: { value: observed("document", reader.document) },
      textSelection: { value: ownedSelection },
      pageAt: {
        value: (pageIndex: number) => pageOf(reader.pageAt(pageIndex)),
      },
      renderedPages: {
        value: () => reader.renderedPages().map((page) => pageOf(page)!),
      },
      whenRendered: {
        value: async (pageIndex: number) =>
          pageOf(await reader.whenRendered(pageIndex)),
      },
      contribute: {
        value: ((kind, value, options) =>
          this.#options.contributions.by(entry().fence)(
            kind,
            value,
            options,
          )) satisfies PdfReader["contribute"],
      },
      slot: {
        value: (name: ReaderSlot) => this.#slot(entry(), reader, name),
      },
    }) as PdfReader;
  }

  /** Removes all that the extension added to this reader. */
  #retire(entry: Entry<H>): void {
    const { fence, instance } = entry;
    if (!fence.live) return;
    fence.end();
    this.#options.contributions.release(fence);
    for (const off of entry.offs) off();
    entry.offs.clear();
    entry.instance = null;
    if (instance) fence.run("dispose", () => instance[Symbol.dispose]());
    for (const layer of entry.layers) this.#options.dropLayer(layer);
    for (const slot of entry.slots.values()) slot.remove();
  }
}
