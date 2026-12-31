import { Menu } from "obsidian";
import type {
  DragEvent,
  HTMLAttributes,
  KeyboardEvent,
  MouseEvent,
} from "react";
import { useState } from "react";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [entry] = next.splice(from, 1);
  if (entry === undefined) return next;
  next.splice(Math.max(0, Math.min(to, next.length)), 0, entry);
  return next;
}

export interface ReorderSteps {
  readonly up: number | null;
  readonly down: number | null;
}

export function reorderSteps(index: number, count: number): ReorderSteps {
  return {
    up: index > 0 ? index - 1 : null,
    down: index < count - 1 ? index + 1 : null,
  };
}

function showReorderMenu(
  handle: HTMLElement,
  { up, down }: ReorderSteps,
  onMove: (to: number) => void,
): void {
  const menu = new Menu();
  for (const [to, title, icon] of [
    [up, m.query_view_move_up(), "lucide-arrow-up"],
    [down, m.query_view_move_down(), "lucide-arrow-down"],
  ] as const)
    menu.addItem((item) =>
      item
        .setTitle(title)
        .setIcon(icon)
        .setDisabled(to === null)
        .onClick(() => {
          if (to !== null) onMove(to);
        }),
    );
  showMenuAtButton(menu, handle);
}

const DRAG_TYPE = "application/x-zotlit-query-row";

export function useReorder(
  count: number,
  onMove: (from: number, to: number) => void,
) {
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  return (index: number) => ({
    row: {
      "data-drag-over": over === index && dragging !== index ? "" : undefined,
      className: cn(
        dragging === index && "zt:opacity-50",
        over === index &&
          dragging !== index &&
          "zt:shadow-(--metadata-property-box-shadow-focus)",
      ),
      onDragOver: (event: DragEvent) => {
        if (dragging === null) return;
        event.preventDefault();
        setOver(index);
      },
      onDragLeave: () => setOver((at) => (at === index ? null : at)),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        if (dragging !== null && dragging !== index) onMove(dragging, index);
        setDragging(null);
        setOver(null);
      },
    } satisfies HTMLAttributes<HTMLElement> & Record<string, unknown>,
    handle: {
      draggable: true,
      role: "button" as const,
      tabIndex: 0,
      "aria-label": Platform.isMobile
        ? m.query_view_reorder()
        : m.query_view_drag_to_reorder(),
      "data-reorder-handle": "",
      className: cn(
        "zt:flex zt:shrink-0 zt:items-center zt:self-center zt:rounded-sm zt:cursor-grab zt:text-(--text-faint) zt:hover:text-muted-foreground zt:active:cursor-grabbing zt:focus-visible:shadow-focus zt:focus-visible:outline-none zt:tablet:min-h-(--touch-size-m) zt:tablet:min-w-(--touch-size-xs) zt:tablet:justify-center",
      ),
      ...(Platform.isMobile && {
        onClick: (event: MouseEvent<HTMLElement>) => {
          // The handle of a group stands in the label of its checkbox.
          event.preventDefault();
          showReorderMenu(
            event.currentTarget,
            reorderSteps(index, count),
            (to) => onMove(index, to),
          );
        },
      }),
      onDragStart: (event: DragEvent) => {
        event.dataTransfer?.setData(DRAG_TYPE, String(index));
        if (event.dataTransfer != null)
          event.dataTransfer.effectAllowed = "move";
        setDragging(index);
      },
      onDragEnd: () => {
        setDragging(null);
        setOver(null);
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (!event.altKey) return;
        const { up, down } = reorderSteps(index, count);
        const to =
          event.key === "ArrowUp"
            ? up
            : event.key === "ArrowDown"
              ? down
              : null;
        if (to === null) return;
        event.preventDefault();
        onMove(index, to);
      },
    },
  });
}

export function GripIcon() {
  return <Icon name="grip-vertical" size="s" />;
}
