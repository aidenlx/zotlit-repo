import type { App } from "obsidian";
import { Modal } from "obsidian";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import {
  dialogFooter,
  frameDialog,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { titleOf } from "@zotlit/plugin-kernel/item-summary.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ItemSearchDeps } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";
import { pickItem } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";

import type { PaperDetailsGestures } from "./PaperDetailsForm.tsx";
import { PaperDetailsForm } from "./PaperDetailsForm.tsx";
import type { PaperDetails } from "./service.ts";

export interface PaperDetailsModalDeps extends Omit<ItemSearchDeps, "app"> {
  readonly registry: ViewRegistryHandle;
  readonly details: PaperDetails["Service"];
  readonly bridge: Pick<EffectBridge, "runSync" | "runAndForget" | "subscribe">;
}

export class PaperDetailsModal extends Modal {
  readonly #deps: PaperDetailsModalDeps;
  readonly #attachmentKey: string;
  #root: Root | null = null;
  #stopRecheck: (() => void) | null = null;

  constructor(app: App, attachmentKey: string, deps: PaperDetailsModalDeps) {
    super(app);
    this.#attachmentKey = attachmentKey;
    this.#deps = deps;
    this.setTitle(m.paper_details_modal_title());
  }

  override onOpen(): void {
    const { bridge, details, registry } = this.#deps;
    this.modalEl.addClass("zt-paper-details");
    frameDialog(this);
    bridge.runAndForget(details.open(this.#attachmentKey));
    const recheck = () => bridge.runAndForget(details.recheckZotero);
    const { win } = this.containerEl;
    win.addEventListener("focus", recheck);
    this.#stopRecheck = () => win.removeEventListener("focus", recheck);
    recheck();
    this.#root = createRoot(this.contentEl);
    this.#root.render(
      <ViewRegistryProvider registry={registry}>
        <PaperDetailsForm
          attachmentKey={this.#attachmentKey}
          gestures={this.#gesturesWith(dialogFooter(this))}
        />
      </ViewRegistryProvider>,
    );
  }

  override onClose(): void {
    const { bridge, details } = this.#deps;
    this.#stopRecheck?.();
    this.#root?.unmount();
    this.#root = null;
    bridge.runAndForget(details.close(this.#attachmentKey));
  }

  #gesturesWith(footer: HTMLElement): PaperDetailsGestures {
    const { bridge, details, lookup, settings } = this.#deps;
    const attachmentKey = this.#attachmentKey;
    return {
      online: details.writesOnline,
      footer,
      submit: (way) => bridge.runAndForget(details.submit(attachmentKey, way)),
      undo: () => bridge.runAndForget(details.undo(attachmentKey)),
      close: () => this.close(),
      choosePaper: async ({ libraryID, groupID }) => {
        const hit = await pickItem(
          { app: this.app, bridge, lookup, settings },
          m.paper_details_existing_placeholder(),
          [
            {
              libraryID,
              name: null,
              selector:
                groupID === null
                  ? { type: "personal" }
                  : { type: "group", groupID },
            },
          ],
        );
        if (!hit) return null;
        const { indexedKey, key, fields } = hit.item;
        return { key: indexedKey, title: titleOf(fields) ?? key };
      },
    };
  }
}
