import type { ChromeModel } from "#/core/chrome/model.ts";
/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { HeaderButton } from "./native/header-button.tsx";
import { IconButton } from "./native/icon-button.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { hasListIn } from "#/core/shell/list-tabs.ts";
import { isSmall } from "#/core/shell/state.ts";

type ListModule = typeof import("./sidebar/list.tsx");

let loaded: ListModule | null = null;

/** The list loads when it first opens, and not with the first PDF. */
function useList(open: boolean): ListModule | null {
  const [, draw] = useState(loaded);
  useEffect(() => {
    if (!open || loaded) return;
    let live = true;
    void import("./sidebar/list.tsx").then((module) => {
      loaded = module;
      if (live) draw(module);
    });
    return () => {
      live = false;
    };
  }, [open]);
  return loaded;
}

function press(
  { registry, listFocus, actions }: ChromeModel,
  { open, button }: { open: boolean; button: HTMLButtonElement },
): void {
  if (!open && button.matches(":focus-visible")) registry.set(listFocus, true);
  actions.send({ type: open ? "close-list" : "open-list" });
}

/** The button of a wide pane: in the header of the view, and at the corner of the paper with no header in sight. */
function ListButton(): JSX.Element | null {
  const model = useChrome();
  const { host, shell, listRoom, listButtonPlace } = model;
  const { sidebar } = useAtomValue(shell);
  const { header } = useAtomValue(listRoom);
  const open = sidebar !== "closed";
  const button = {
    icon: "lucide-notebook-tabs",
    label: host.t(open ? "pdf_reader_hide_sidebar" : "pdf_reader_show_sidebar"),
    part: "list-button",
    expanded: open,
  };
  if (header && listButtonPlace)
    return createPortal(
      <HeaderButton
        {...button}
        onClick={(pressed) => press(model, { open, button: pressed })}
      />,
      listButtonPlace,
    );
  if (open) return null;
  return (
    <div className="zpr:absolute zpr:start-2 zpr:top-2 zpr:z-10 zpr:rounded-md zpr:border zpr:border-border zpr:bg-bar zpr:p-0.5 zpr:shadow-md">
      <IconButton
        {...button}
        onClick={(pressed) => press(model, { open, button: pressed })}
      />
    </div>
  );
}

export function Sidebar(): JSX.Element | null {
  const { kind, host, shell, state } = useChrome();
  const at = useAtomValue(shell);
  const { width } = useAtomValue(state).sidebar;
  const inPane =
    at.sidebar !== "closed" || (at.panel === "list" && !host.platform.phone);
  const list = useList(inPane);
  if (!hasListIn(kind)) return null;
  return (
    <>
      {!isSmall(at) && <ListButton />}
      {inPane && list && <list.List />}
      {!list && at.sidebar === "docked" && (
        <div
          style={{ "--zpr-sidebar-width": `${width}px` }}
          className="zpr:w-(--zpr-sidebar-width) zpr:max-w-1/2 zpr:shrink-0 zpr:border-e zpr:border-border zpr:bg-bar"
        />
      )}
    </>
  );
}

/** The way to the list in the small forms. On a phone the list is a sheet of the host. */
export function Browse(): JSX.Element {
  const model = useChrome();
  const { host, shell } = model;
  const open = useAtomValue(shell).panel === "list";
  const inSheet = open && host.platform.phone;
  const list = useList(open);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!inSheet || !list || !button.current) return;
    const sheet = list.openListSheet(model, button.current);
    return () => sheet[Symbol.dispose]();
  }, [inSheet, list, model]);
  return (
    <IconButton
      icon="lucide-notebook-tabs"
      label={host.t("pdf_reader_browse")}
      part="browse"
      popup="dialog"
      expanded={open}
      buttonRef={button}
      onClick={(pressed) => press(model, { open, button: pressed })}
    />
  );
}
