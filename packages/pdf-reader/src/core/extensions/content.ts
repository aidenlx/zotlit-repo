import type {
  ContentFrame,
  ContentNode,
  DrawnContent,
  DrawnMount,
  MountedContent,
} from "#/core/extensions/contribution.ts";
import type { Fence, ListenerOwner } from "#/core/extensions/fence.ts";
import * as Predicate from "effect/Predicate";

import { fencedObservable } from "#/core/extensions/fence.ts";
import { settledWithin } from "#/core/internal/scheduler.ts";

const SAVE_LIMIT = "1 second";

interface Place {
  readonly element: HTMLElement;
  readonly frame: ContentFrame;
}

interface Mount extends ListenerOwner {
  readonly place: Place;
  readonly container: HTMLElement;
  content: MountedContent | null;
  saved: boolean;
  leaving: Promise<void> | null;
}

export class DrawnNode implements DrawnContent {
  readonly #node: ContentNode;
  readonly #fence: Fence;
  readonly #name: string;
  #wanted: Place | null = null;
  #mount: Mount | null = null;
  #ended = false;

  constructor(node: ContentNode, fence: Fence, name: string) {
    this.#node = node;
    this.#fence = fence;
    this.#name = name;
  }

  mount(element: HTMLElement, frame: ContentFrame): DrawnMount {
    if (this.#ended) return { saveAndUnmount: () => Promise.resolve() };
    const place: Place = { element, frame };
    this.#wanted = place;
    if (this.#mount) void this.#saveThenMove();
    else this.#fill();
    return {
      saveAndUnmount: async () => {
        if (this.#wanted === place) this.#wanted = null;
        if (this.#mount?.place === place) await this.#saveThenMove();
      },
    };
  }

  windowMigrated(): void {
    void this.#saveThenMove();
  }

  finish(): Promise<void> | undefined {
    this.#ended = true;
    return this.#saveThenMove();
  }

  end(): void {
    this.#ended = true;
    const mount = this.#mount;
    if (!mount) return;
    void this.#save(mount);
    this.#moveToWanted(mount);
  }

  #saveThenMove(): Promise<void> | undefined {
    const mount = this.#mount;
    if (!mount) return undefined;
    if (mount.leaving) return mount.leaving;
    const saving = this.#save(mount);
    if (!saving) {
      this.#moveToWanted(mount);
      return undefined;
    }
    mount.leaving = saving.then(() => this.#moveToWanted(mount));
    return mount.leaving;
  }

  #save(mount: Mount): Promise<void> | undefined {
    const { content, saved } = mount;
    if (!content || saved) return undefined;
    mount.saved = true;
    const answer = this.#fence.run(
      `${this.#name}:save`,
      () => content.save?.(),
      () => true,
    );
    return Predicate.isPromiseLike(answer)
      ? settledWithin(answer, SAVE_LIMIT)
      : undefined;
  }

  #fill(): void {
    const place = this.#wanted;
    if (!place || this.#mount || this.#ended) return;
    const container = place.element.ownerDocument.createElement("div");
    const { extension } = this.#fence;
    if (extension !== null) container.dataset.zprExtension = extension;
    const mount: Mount = {
      fence: this.#fence,
      offs: new Set(),
      place,
      container,
      content: null,
      saved: false,
      leaving: null,
    };
    this.#mount = mount;
    place.element.append(container);
    const content = this.#fence.run(`${this.#name}:mount`, () =>
      this.#node.mount(container, this.#frame(mount)),
    );
    if (!content) return;
    mount.content = content;
    if (this.#mount === mount) return;
    void this.#save(mount);
    this.#unmount(content);
  }

  #frame(mount: Mount): ContentFrame {
    const { form, shown } = mount.place.frame;
    const liveOwner = () => (this.#mount === mount ? mount : null);
    return {
      form: fencedObservable(form, `${this.#name}:form`, liveOwner),
      shown: fencedObservable(shown, `${this.#name}:shown`, liveOwner),
    };
  }

  #moveToWanted(mount: Mount): void {
    if (this.#mount !== mount) return;
    this.#mount = null;
    for (const off of mount.offs) off();
    if (mount.content) this.#unmount(mount.content);
    mount.container.remove();
    this.#fill();
  }

  #unmount(content: MountedContent): void {
    this.#fence.run(`${this.#name}:unmount`, () => content.unmount());
  }
}
