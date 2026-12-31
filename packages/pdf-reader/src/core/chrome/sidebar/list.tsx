/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import type { IconTabs } from "#/core/chrome/ui/tabs.tsx";
import type {
  ContentFrame,
  Offer,
  ReaderForm,
} from "#/core/extensions/contribution.ts";
import type { ListTab } from "#/core/shell/list-tabs.ts";
import { useAtomValue } from "@effect/atom-react";
import { cx } from "class-variance-authority";
import type { JSX } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";

import { useUniqueId } from "@zotlit/ui";

import { Contents } from "./contents.tsx";
import { Pages } from "./pages.tsx";

import { Icon } from "#/core/chrome/controls.tsx";
import { useChrome } from "#/core/chrome/model.ts";
import { IconButton } from "#/core/chrome/native/icon-button.tsx";
import { usePaneSheet } from "#/core/chrome/pane-sheet.ts";
import { openPanel } from "#/core/chrome/panel.tsx";
import { SidebarHandle } from "#/core/chrome/ui/split-handle.tsx";
import { listTabs, openTab } from "#/core/shell/list-tabs.ts";

export type ListAt = "docked" | "floating" | "sheet";

interface TabStrip {
  /** From a file that loads later, because only that file may read Base UI. */
  readonly IconTabs: typeof IconTabs;
}

function useTabs() {
  const { host, state, contributed } = useChrome();
  const tabs = listTabs(useAtomValue(contributed));
  const open = openTab(tabs, useAtomValue(state).sidebar.panel);
  const nameOf = ({ panel, offer }: ListTab) =>
    offer?.value.name ??
    host.t(panel === "outline" ? "pdf_reader_contents" : "pdf_reader_pages");
  return { tabs, open, nameOf };
}

function Pin({ docked }: { readonly docked: boolean }): JSX.Element {
  const { host, actions, listRoom } = useChrome();
  const { fitsBeside } = useAtomValue(listRoom);
  const label = docked
    ? "pdf_reader_unpin_sidebar"
    : fitsBeside
      ? "pdf_reader_pin_sidebar"
      : "pdf_reader_widen_to_pin";
  return (
    <IconButton
      icon={docked ? "lucide-pin-off" : "lucide-pin"}
      part="list-pin"
      label={host.t(label)}
      disabled={!docked && !fitsBeside}
      onClick={() =>
        actions.set({ sidebar: { place: docked ? "over" : "beside" } })
      }
    />
  );
}

function Head(props: TabStrip & { readonly at: ListAt }): JSX.Element {
  const { at, IconTabs } = props;
  const { host, actions, registry, focusListOnDraw } = useChrome();
  const { tabs, open, nameOf } = useTabs();
  return (
    <div
      data-zpr-part="list-head"
      className="zpr:flex zpr:shrink-0 zpr:items-center zpr:gap-1 zpr:p-1"
    >
      <IconTabs
        tabs={tabs.map((tab) => ({
          value: tab.panel,
          name: nameOf(tab),
          icon: (
            <Icon
              name={
                tab.offer?.value.icon ??
                (tab.panel === "outline"
                  ? "lucide-list-tree"
                  : "lucide-layout-grid")
              }
            />
          ),
        }))}
        value={open.panel}
        onValueChange={(panel) => actions.set({ sidebar: { panel } })}
        takesFocus={useAtomValue(focusListOnDraw)}
        onFocusTaken={useCallback(
          () => registry.set(focusListOnDraw, false),
          [focusListOnDraw, registry],
        )}
      />
      {at !== "sheet" && <Pin docked={at === "docked"} />}
      <IconButton
        icon="lucide-x"
        part="list-close"
        label={host.t("pdf_reader_close")}
        onClick={() => actions.send({ type: "close-list" })}
      />
    </div>
  );
}

function ExtensionTab(props: {
  readonly offer: Offer<"sidebar-tab">;
  readonly at: ListAt;
}): JSX.Element {
  const { shell, registry } = useChrome();
  const place = useRef<HTMLDivElement>(null);
  const { content } = props.offer.value;
  const form: ReaderForm = props.at === "sheet" ? "narrow" : "wide";
  const formRef = useRef(form);
  const followersRef = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    if (formRef.current === form) return;
    formRef.current = form;
    for (const tell of followersRef.current) tell();
  }, [form]);
  useLayoutEffect(() => {
    const frame: ContentFrame = {
      form: {
        get: () => formRef.current,
        subscribe: (listener) => {
          let last = formRef.current;
          const tell = () => {
            const before = last;
            last = formRef.current;
            listener(last, before);
          };
          const { current } = followersRef;
          current.add(tell);
          return () => current.delete(tell);
        },
      },
      shown: {
        get: () => registry.get(shell).front,
        subscribe: (listener) => {
          let last = registry.get(shell).front;
          return registry.subscribe(shell, ({ front }) => {
            if (front === last) return;
            last = front;
            listener(front, !front);
          });
        },
      },
    };
    const mount = content.mount(place.current!, frame);
    return () => void mount.saveAndUnmount();
  }, [content, registry, shell]);
  return (
    <div
      ref={place}
      data-zpr-part="list-extension"
      className="zpr:min-h-0 zpr:flex-1 zpr:overflow-y-auto"
    />
  );
}

function Body({ at }: { readonly at: ListAt }): JSX.Element {
  const { open, nameOf } = useTabs();
  const { panel, offer } = open;
  const nameId = useUniqueId();
  return (
    <div
      role="tabpanel"
      aria-labelledby={nameId}
      data-zpr-part="list-body"
      data-panel={panel}
      className="zpr:flex zpr:min-h-0 zpr:flex-1 zpr:flex-col"
    >
      <span id={nameId} hidden>
        {nameOf(open)}
      </span>
      {offer ? (
        <ExtensionTab key={offer.contributionId} offer={offer} at={at} />
      ) : panel === "outline" ? (
        <Contents at={at} nameId={nameId} />
      ) : (
        <Pages nameId={nameId} />
      )}
    </div>
  );
}

const LOOK: Record<ListAt, string> = {
  docked:
    "zpr:relative zpr:w-(--zpr-sidebar-width) zpr:max-w-1/2 zpr:shrink-0 zpr:border-e",
  floating:
    "zpr:absolute zpr:inset-y-0 zpr:start-0 zpr:z-20 zpr:w-(--zpr-sidebar-width) zpr:max-w-1/2 zpr:border-e zpr:shadow-md",
  sheet:
    "zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-20 zpr:rounded-t-lg zpr:border-t zpr:shadow-md",
};

/** One element for all places, so that a change of place keeps the content mounted. */
export function List({ IconTabs }: TabStrip): JSX.Element {
  const { host, kind, shell, state, actions } = useChrome();
  const { sidebar } = useAtomValue(shell);
  const { width } = useAtomValue(state).sidebar;
  const [pulled, setPulled] = useState<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const at = sidebar === "closed" ? "sheet" : sidebar;
  const sheet = usePaneSheet(() => actions.send({ type: "close-list" }));
  useLayoutEffect(() => {
    const element = frame.current!;
    const pane = element.parentElement!;
    return () => {
      if (!element.contains(element.ownerDocument.activeElement)) return;
      const browse = pane.querySelector<HTMLElement>(
        "[data-zpr-part='browse']",
      );
      if (browse) browse.focus({ preventScroll: true });
      else actions.focusPaper();
    };
  }, [actions]);
  const shown = pulled ?? width;
  return (
    <div
      ref={frame}
      // A press on an empty part keeps the focus in the list, so that the close can hand it on.
      tabIndex={-1}
      data-zpr-part="sidebar"
      data-at={at}
      style={
        at === "sheet" ? sheet.style : { "--zpr-sidebar-width": `${shown}px` }
      }
      onFocusIn={(event) => {
        if (
          host.platform.touchScreen &&
          (event.target as Element).matches("input")
        )
          sheet.raise();
      }}
      className={cx(
        "zpr:flex zpr:min-w-50 zpr:flex-col zpr:border-border zpr:bg-bar zpr:text-foreground",
        LOOK[at],
      )}
    >
      {at === "sheet" ? (
        <div
          {...sheet.strip}
          className="zpr:shrink-0 zpr:cursor-grab zpr:touch-none"
        >
          <div className="zpr:mx-auto zpr:mt-1.5 zpr:h-1 zpr:w-9 zpr:rounded-full zpr:bg-border" />
          <Head at={at} IconTabs={IconTabs} />
        </div>
      ) : (
        <Head at={at} IconTabs={IconTabs} />
      )}
      <Body at={at} />
      {at !== "sheet" && kind === "view" && (
        <SidebarHandle
          width={shown}
          docked={at === "docked"}
          onWidthChange={setPulled}
          onResized={(resized) => {
            actions.set({
              sidebar: {
                width: resized,
                ...(at === "docked" && { place: "beside" }),
              },
            });
            setPulled(null);
          }}
        />
      )}
    </div>
  );
}

export function openListSheet(
  model: ChromeModel,
  { owner, IconTabs }: TabStrip & { readonly owner: HTMLElement },
): Disposable {
  return openPanel(
    model,
    {
      owner,
      part: "list-sheet",
      label: model.host.t("pdf_reader_browse"),
      content: (
        <div className="zpr:flex zpr:h-[100cqh] zpr:flex-col">
          <Body at="sheet" />
        </div>
      ),
    },
    { head: <Head at="sheet" IconTabs={IconTabs} /> },
  );
}
