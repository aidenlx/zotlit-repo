import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import type { Detent } from "@zotlit/obsidian-kit/components/sheet-drag.ts";
import { Sheet } from "@zotlit/obsidian-kit/components/sheet.tsx";
import * as m from "@zotlit/plugin-messages/messages.ts";

export interface DetailsSheetHost {
  provide: (content: ReactNode) => ReactNode;
  moved: (detent: Detent) => void;
}

export class DetailsSheet {
  readonly #host: DetailsSheetHost;
  readonly #root: Root;
  /** Stable, because a second append of the body loses its scroll and its focus. */
  readonly #attach: (el: HTMLElement | null) => void;
  #detent: Detent = "closed";

  constructor(body: HTMLElement, host: DetailsSheetHost) {
    this.#attach = (el) => el?.append(body);
    this.#host = host;
    this.#root = createRoot(createDiv());
  }

  get detent(): Detent {
    return this.#detent;
  }

  show(detent: Detent): void {
    if (detent === this.#detent) return;
    this.#detent = detent;
    this.#root.render(
      this.#host.provide(
        <Sheet
          detents={["closed", "half", "full"]}
          detent={detent}
          onDetent={this.#host.moved}
          label={m.library_view_details_title()}
        >
          <div
            ref={this.#attach}
            className="zt:@container/card zt:relative zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:[--input-height:var(--touch-size-m)] zt:[--zt-library-card-ground:var(--background-secondary)]"
          />
        </Sheet>,
      ),
    );
  }

  unmount(): void {
    this.#root.unmount();
  }
}
