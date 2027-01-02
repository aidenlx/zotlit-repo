import type { SheetHandle, SheetRequest } from "#/core/index.ts";

export function plainSheet({
  owner,
  header,
  body,
  label,
  opensAt,
  onHidden,
}: SheetRequest): SheetHandle {
  const box = owner.ownerDocument.createElement("div");
  box.tabIndex = -1;
  box.setAttribute("role", "dialog");
  box.ariaLabel = label;
  box.style.cssText = `position: fixed; inset: auto 0 0; height: ${opensAt === "half" ? 50 : 90}vh; overflow-y: auto;`;
  if (header) box.append(header);
  box.append(body);
  owner.ownerDocument.body.append(box);
  box.focus({ preventScroll: true });
  return {
    setLabel: (next) => {
      box.ariaLabel = next;
    },
    hide: () => {
      if (!box.isConnected) return;
      const held = box.contains(box.ownerDocument.activeElement);
      box.remove();
      if (held) owner.focus({ preventScroll: true });
      onHidden?.();
    },
  };
}
