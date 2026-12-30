import type { ContentNode } from "#/core/extensions/contribution.ts";
import type { Fence } from "#/core/extensions/fence.ts";

interface Mount {
  readonly place: HTMLElement;
  container: HTMLElement | null;
  unmount: (() => void) | null;
}

/** The content node of an extension, as a view of the reader mounts it. */
export class DrawnNode implements ContentNode {
  readonly #node: ContentNode;
  readonly #fence: Fence;
  readonly #name: string;
  #mount: Mount | null = null;
  #closed = false;

  constructor(node: ContentNode, fence: Fence, name: string) {
    this.#node = node;
    this.#fence = fence;
    this.#name = name;
  }

  mount(place: HTMLElement): () => void {
    this.#leave();
    if (this.#closed) return () => {};
    const mount: Mount = { place, container: null, unmount: null };
    this.#mount = mount;
    this.#fill(mount);
    return () => {
      if (this.#mount === mount) this.#leave();
    };
  }

  /** The place is in the document of another window now. */
  windowMigrated(): void {
    const mount = this.#mount;
    if (!mount) return;
    this.#empty(mount);
    // A field that the unmount removes loses its focus, and the extension can answer that with a dispose.
    if (this.#mount === mount) this.#fill(mount);
  }

  close(): void {
    this.#closed = true;
    this.#leave();
  }

  #leave(): void {
    const mount = this.#mount;
    this.#mount = null;
    if (mount) this.#empty(mount);
  }

  #fill(mount: Mount): void {
    const container = mount.place.ownerDocument.createElement("div");
    const { extension } = this.#fence;
    if (extension !== null) container.dataset.zprExtension = extension;
    mount.container = container;
    mount.place.append(container);
    mount.unmount =
      this.#fence.run(`${this.#name}:mount`, () =>
        this.#node.mount(container),
      ) ?? null;
  }

  #empty(mount: Mount): void {
    const { container, unmount } = mount;
    mount.container = null;
    mount.unmount = null;
    if (unmount) this.#fence.run(`${this.#name}:unmount`, unmount);
    container?.remove();
  }
}
