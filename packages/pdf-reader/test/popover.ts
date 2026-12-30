import type { PopoverHandle, PopoverRequest } from "#/core/index.ts";

/** The popover of a host with no popover of its own. Only the reader closes it. */
export function plainPopover({
  anchor,
  place,
  body,
  initialFocus,
  onHidden,
}: PopoverRequest): PopoverHandle {
  const owner = "rect" in anchor ? anchor.owner : anchor;
  const box = owner.ownerDocument.createElement("div");
  box.tabIndex = -1;
  box.style.position = "fixed";
  box.append(body);
  const reposition = () => {
    const rect =
      "rect" in anchor ? anchor.rect() : anchor.getBoundingClientRect();
    const { left, top } = place?.({
      anchor: rect,
      width: box.offsetWidth,
      height: box.offsetHeight,
    }) ?? { left: rect.left, top: rect.bottom };
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  };
  owner.ownerDocument.body.append(box);
  reposition();
  if (initialFocus) box.focus({ preventScroll: true });
  return {
    reposition,
    hide: () => {
      if (!box.isConnected) return;
      box.remove();
      onHidden?.();
    },
  };
}
