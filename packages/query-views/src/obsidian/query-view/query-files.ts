import type { App, EventRef, TFile } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { QueryFileText } from "./query-file-text.ts";

export interface QueryFileHold {
  readonly text: QueryFileText;
  release: () => Promise<void>;
}

interface OpenText {
  readonly text: QueryFileText;
  readonly changed: EventRef;
  views: number;
}

export class QueryFiles {
  readonly #app: App;
  readonly #open = new Map<TFile, OpenText>();

  constructor(app: App) {
    this.#app = app;
  }

  hold(file: TFile): QueryFileHold {
    const { vault } = this.#app;
    let open = this.#open.get(file);
    if (!open) {
      const text = this.#text(file);
      const changed = vault.on("modify", (modified) => {
        if (modified === file) text.fileMayHaveChanged();
      });
      open = { text, changed, views: 0 };
      this.#open.set(file, open);
    }
    const { text, changed } = open;
    open.views++;
    return {
      text,
      release: async () => {
        await text.flush();
        open.views--;
        if (open.views > 0) return;
        vault.offref(changed);
        this.#open.delete(file);
      },
    };
  }

  #text(file: TFile): QueryFileText {
    const { vault, fileManager } = this.#app;
    return new QueryFileText({
      read: () => vault.read(file),
      write: async (text) => {
        if (file.deleted) return;
        try {
          await vault.process(file, () => text);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          new BaseNotice(
            m.query_file_save_failed({ file: file.path, message }),
            0,
          );
          void fileManager.storeTextFileBackup?.(file.path, text);
          throw error;
        }
      },
    });
  }
}
