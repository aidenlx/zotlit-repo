import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ReactNode, RefObject } from "react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { iconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { surface } from "@zotlit/obsidian-kit/components/surface.tsx";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";
import { composing } from "@zotlit/ui/ime.ts";

import { useWorkbenchEditor, useWorkbenchModel } from "./editor.tsx";
import { useWorkbenchHost } from "./host.tsx";
import type { FieldsFocusHolder } from "./model.ts";
import { moveFieldsFocus, pressFieldsPin } from "./model.ts";
import type { FieldsPlacement } from "./panel-layout.ts";

const fieldsPanelPanel = lazyClasses(() =>
  cn(
    "zt:flex zt:h-full zt:min-w-0 zt:flex-col zt:text-foreground",
    "zt:data-[state=popover]:w-80 zt:data-[state=popover]:max-w-full",
    "zt:data-[state=popover]:transition-[translate,opacity] zt:data-[state=popover]:duration-150 zt:data-[state=popover]:ease-out zt:motion-reduce:transition-none zt:data-[state=popover]:starting:translate-x-2 zt:data-[state=popover]:starting:opacity-0",
  ),
);
const fieldsPanelPin = lazyClasses(() =>
  cn(
    iconButton(),
    "zt:shrink-0 zt:aria-disabled:cursor-not-allowed zt:aria-disabled:opacity-50",
  ),
);

interface FieldsPanelContent {
  readonly label: string;
  readonly content: ReactNode;
  readonly actions?: ReactNode;
}

export const fieldsDockId = (popoverId: string) => `${popoverId}-docked`;

export function fieldsActionAttributes(
  placement: FieldsPlacement,
  popoverId: string,
): {
  readonly "aria-haspopup": "dialog" | undefined;
  readonly "aria-expanded": "true" | "false";
  readonly "aria-controls": string | undefined;
} {
  return {
    "aria-haspopup": placement === "docked" ? undefined : "dialog",
    "aria-expanded": placement === "closed" ? "false" : "true",
    "aria-controls":
      placement === "docked"
        ? fieldsDockId(popoverId)
        : placement === "popover"
          ? popoverId
          : undefined,
  };
}

export interface FieldsPanelRows {
  readonly escape: RefObject<() => boolean>;
  readonly panel: RefObject<HTMLElement | null>;
  readonly actions: HTMLElement | null;
  readonly takeSearchFocus: () => boolean;
}

const FieldsPanelRowsContext = createContext<FieldsPanelRows | null>(null);

function focusHolder(panel: HTMLElement): FieldsFocusHolder {
  const doc = panel.ownerDocument;
  const active = doc.activeElement;
  if (active === null || active === doc.body) return "free";
  return panel.contains(active) && active.matches("[data-part=pin]")
    ? "pin"
    : "other";
}

export function useFieldsPanelRows(): FieldsPanelRows | null {
  return useContext(FieldsPanelRowsContext);
}

export function FieldsPopoverPanel(props: FieldsPanelContent) {
  const model = useWorkbenchModel();
  const host = useWorkbenchHost();
  const [state, setState] = useAtom(model.fieldsPanel);
  const { fields } = useAtomValue(model.placement);
  const titleId = useUniqueId();
  const escape = useRef<() => boolean>(() => false);
  const Popover = host.fieldsAction?.popover;
  if (!Popover) return null;
  return (
    <Popover
      open={fields === "popover"}
      onClose={() => setState("closed")}
      labelledBy={titleId}
      returnFocus={state !== "to-editor"}
      onEscape={() => escape.current()}
    >
      <FieldsPanelBody
        {...props}
        titleId={titleId}
        placement="popover"
        escape={escape}
      />
    </Popover>
  );
}

export function DockedFieldsPanel(
  props: FieldsPanelContent & { readonly titleId: string },
) {
  const escape = useRef<() => boolean>(() => false);
  return <FieldsPanelBody {...props} placement="docked" escape={escape} />;
}

function FieldsPanelBody({
  label,
  content,
  titleId,
  placement,
  escape,
  actions: hostActions,
}: FieldsPanelContent & {
  readonly titleId: string;
  readonly placement: "popover" | "docked";
  readonly escape: RefObject<() => boolean>;
}) {
  const { model, registry } = useWorkbenchEditor();
  const setState = useAtomSet(model.fieldsPanel);
  const { pinned, canPin } = useAtomValue(model.fieldsPin);
  const panel = useRef<HTMLDivElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const rows = useMemo<FieldsPanelRows>(
    () => ({
      escape,
      panel,
      actions,
      takeSearchFocus: () =>
        panel.current !== null &&
        moveFieldsFocus(registry, model, {
          moment: "search",
          holder: focusHolder(panel.current),
        }) === "search",
    }),
    [escape, actions, registry, model],
  );
  const closeLabel = m.workbench_fields_close();
  const closeTooltip = tooltipAttrs(closeLabel);
  const pinLabel = !canPin
    ? m.workbench_fields_pin_unavailable()
    : pinned
      ? m.workbench_fields_unpin()
      : m.workbench_fields_pin();
  const pinTooltip = tooltipAttrs(pinLabel);
  useLayoutEffect(() => {
    const search =
      panel.current?.querySelector<HTMLElement>("[data-part=body] input") ??
      null;
    const move = moveFieldsFocus(registry, model, {
      moment: "open",
      search: search !== null,
    });
    (move === "search"
      ? search
      : move === "pin"
        ? panel.current?.querySelector<HTMLElement>("[data-part=pin]")
        : null
    )?.focus({ preventScroll: true });
  }, [placement, registry, model]);
  return (
    <div
      ref={panel}
      data-part="panel"
      data-state={placement}
      className={cn(
        fieldsPanelPanel(),
        placement === "popover" && surface({ variant: "panel" }),
      )}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (composing(event)) return;
        if (!escape.current()) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div
        data-part="header"
        className="zt:flex zt:shrink-0 zt:items-center zt:gap-1 zt:px-(--size-4-2) zt:pt-(--size-4-2)"
      >
        <span
          aria-hidden="true"
          data-part="icon"
          className="zt:flex zt:shrink-0 zt:ps-1 zt:text-(--icon-color) zt:[&_svg]:size-(--icon-s)"
        >
          <Icon name="braces" />
        </span>
        <span
          id={titleId}
          data-part="title"
          className="zt:min-w-0 zt:flex-1 zt:truncate zt:px-1 zt:text-sm zt:font-semibold"
        >
          {label}
        </span>
        <span ref={setActions} data-part="actions" className="zt:contents" />
        {hostActions}
        <button
          type="button"
          aria-disabled={canPin ? undefined : true}
          onClick={() => pressFieldsPin(registry, model)}
          {...pinTooltip}
          data-part="pin"
          data-state={pinned && canPin ? "pinned" : undefined}
          className={fieldsPanelPin()}
        >
          <Icon name={pinned && canPin ? "pin-off" : "pin"} />
        </button>
        {placement === "popover" && (
          <button
            type="button"
            onClick={() => setState("closed")}
            {...closeTooltip}
            data-part="close"
            className={cn(iconButton(), "zt:shrink-0")}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
      {pinned && !canPin && (
        <p
          data-part="note"
          className="zt:shrink-0 zt:px-(--size-4-3) zt:pt-(--size-2-1) zt:text-xs zt:text-muted-foreground"
        >
          {m.workbench_fields_pinned_narrow()}
        </p>
      )}
      <FieldsPanelRowsContext.Provider value={rows}>
        <div
          data-part="body"
          className="zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:overflow-auto"
        >
          {content}
        </div>
      </FieldsPanelRowsContext.Provider>
    </div>
  );
}
