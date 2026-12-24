import type { App, EventRef, Plugin, Tasks, TFile } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { QueryFileText } from "./query-file-text.ts";

export interface QueryFileHold {
  readonly text: QueryFileText;
  release: () => Promise<void>;
}

interface OpenText {
  readonly text: QueryFileText;
  readonly events: readonly EventRef[];
  views: number;
}

export class QueryFiles {
  readonly #app: App;
  readonly #open = new Map<TFile, OpenText>();
  readonly #texts = new Set<QueryFileText>();

  constructor(plugin: Pick<Plugin, "app" | "registerEvent">) {
    this.#app = plugin.app;
    plugin.registerEvent(
      this.#app.workspace.on("quit", (tasks) => this.#beforeQuit(tasks)),
    );
  }

  hold(file: TFile): QueryFileHold {
    const { vault } = this.#app;
    let open = this.#open.get(file);
    if (!open) {
      const text = this.#text(file);
      const events = [
        vault.on("modify", (modified) => {
          if (modified === file) text.fileMayHaveChanged();
        }),
        vault.on("delete", (deleted) => {
          if (deleted === file) text.fileDeleted();
        }),
      ];
      open = { text, events, views: 0 };
      this.#open.set(file, open);
      this.#texts.add(text);
    }
    const { text, events } = open;
    open.views++;
    return {
      text,
      release: async () => {
        await text.flush();
        open.views--;
        if (open.views > 0) return;
        for (const event of events) vault.offref(event);
        this.#open.delete(file);
        this.#texts.delete(text);
      },
    };
  }

  saveAtQuit(text: QueryFileText): Pick<QueryFileHold, "release"> {
    this.#texts.add(text);
    return {
      release: async () => {
        await text.flush();
        this.#texts.delete(text);
      },
    };
  }

  #beforeQuit(tasks: Tasks): void {
    const unsaved = [...this.#texts].filter((text) => text.hasUnsavedText);
    if (unsaved.length === 0) return;
    tasks.add(async () => {
      await Promise.all(unsaved.map((text) => text.flush()));
      // Obsidian now closes its window. In the turn of the quit event, that close has no effect.
      await yieldToMain();
    });
  }

  #text(file: TFile): QueryFileText {
    const { vault, fileManager } = this.#app;
    return new QueryFileText({
      read: () => vault.read(file),
      canWrite: () => !file.deleted,
      write: async (text) => {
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
