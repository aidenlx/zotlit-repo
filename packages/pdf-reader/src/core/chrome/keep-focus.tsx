/** @jsxImportSource preact */
import type { ComponentChildren, RefObject } from "preact";
import { Component } from "preact";

interface KeepFocusProps {
  readonly at: RefObject<HTMLElement | null>;
  readonly edge: string | null;
  readonly children: ComponentChildren;
}

/** The bar and the rail each draw their own button of a thing. The focus goes along to the same button when one takes the place of the other. */
export class KeepFocus extends Component<KeepFocusProps> {
  override getSnapshotBeforeUpdate(before: KeepFocusProps): string | null {
    const at = this.props.at.current;
    const focused = at?.ownerDocument.activeElement;
    if (before.edge === this.props.edge || !at?.contains(focused ?? null))
      return null;
    return (focused as HTMLElement).dataset.zprPart ?? null;
  }

  override componentDidUpdate(
    _props: KeepFocusProps,
    _state: unknown,
    part: string | null,
  ): void {
    if (part === null) return;
    this.props.at.current
      ?.querySelector<HTMLElement>(`[data-zpr-part="${part}"]`)
      ?.focus({ preventScroll: true });
  }

  override render(): ComponentChildren {
    return this.props.children;
  }
}
