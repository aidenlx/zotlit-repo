/** @jsxImportSource preact */
import type { ComponentChildren, RefObject } from "preact";
import { Component } from "preact";

/** One way to the list: a button beside the paper of a wide pane, and Browse in the bar of a narrow one. */
const STANDS_FOR: Readonly<Record<string, string>> = {
  browse: "list-button",
  "list-button": "browse",
};

interface KeepFocusProps {
  readonly at: RefObject<HTMLElement | null>;
  /** The header of the view, which stands outside the reader. */
  readonly header: HTMLElement | undefined;
  readonly edge: string | null;
  readonly children: ComponentChildren;
}

/** The bar and the rail each draw their own button of a thing, so a change of edge drops the focus. */
export class KeepFocus extends Component<KeepFocusProps> {
  override getSnapshotBeforeUpdate(before: KeepFocusProps): HTMLElement | null {
    if (before.edge === this.props.edge) return null;
    const focused = this.props.at.current?.ownerDocument.activeElement ?? null;
    const isHere = this.#places().some((place) => place.contains(focused));
    return isHere ? (focused as HTMLElement) : null;
  }

  override componentDidUpdate(
    _props: KeepFocusProps,
    _state: unknown,
    left: HTMLElement | null,
  ): void {
    if (!left || left.isConnected) return;
    const part = left.dataset.zprPart;
    if (!part) return;
    const next = STANDS_FOR[part] ?? part;
    for (const place of this.#places()) {
      const found = place.querySelector<HTMLElement>(
        `[data-zpr-part="${next}"]`,
      );
      if (found) {
        found.focus({ preventScroll: true });
        return;
      }
    }
  }

  #places(): readonly HTMLElement[] {
    const { at, header } = this.props;
    return [at.current, header].filter((place) => place != null);
  }

  override render(): ComponentChildren {
    return this.props.children;
  }
}
