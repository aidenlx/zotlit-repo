import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";

import { iconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { useOptionalEditor, useWorkbenchModel } from "./editor.tsx";
import { useContainerName, useWorkbenchHost } from "./host.tsx";
import { setTab as tabTransition } from "./model.ts";
import { SliceEditorVisibility } from "./slice-editor.tsx";
import type { WorkbenchTab } from "./tabs.ts";
import {
  enabledTabs,
  tabDisabled,
  TABS,
  tabDocs,
  tabLabel,
  tabLede,
} from "./tabs.ts";
import { useRetention } from "./visited.ts";

const tabBarTabBar = lazyClasses(() =>
  cn(
    "zt:flex zt:shrink-0 zt:flex-wrap zt:gap-1 zt:border-b zt:border-border zt:px-3 zt:py-2",
  ),
);
const tabPanelDocsLink = "external-link";
const tabPanelDescription = lazyClasses(() =>
  cn(
    "zt:text-xs zt:leading-normal zt:text-muted-foreground zt:text-pretty",
    "zt:mb-3",
  ),
);

function tabId(prefix: string, tab: WorkbenchTab): string {
  return `${prefix}tab-${tab}`;
}

function panelId(prefix: string, tab: WorkbenchTab): string {
  return `${prefix}panel-${tab}`;
}

function keyTarget(key: string, index: number, length: number): number | null {
  const last = length - 1;
  switch (key) {
    case "ArrowRight":
      return index === last ? 0 : index + 1;
    case "ArrowLeft":
      return index === 0 ? last : index - 1;
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

export function TabBar({
  onTabChange,
  defaultProfile,
  tabs = TABS,
}: {
  onTabChange?: (tab: WorkbenchTab) => void;
  defaultProfile?: boolean;
  tabs?: readonly WorkbenchTab[];
} = {}) {
  const editor = useOptionalEditor();
  const model = useWorkbenchModel();
  const tab = useAtomValue(model.tab);
  const setView = useAtomSet(model.view);
  const setTab = (next: WorkbenchTab) => setView(tabTransition(next));
  const name = useContainerName(m.workbench_title());
  const prefix = editor?.id ?? "";
  useAtomValue(model.document.revision);
  const current = useAtomValue(model.controller);
  const controller = editor === null ? undefined : current;
  const disabled = editor === null;
  const [identity, setIdentity] = useState({
    controller,
    id: controller?.document?.manifest.id,
  });
  const id = controller?.document
    ? controller.document.manifest.id
    : identity.controller === controller
      ? identity.id
      : undefined;
  if (identity.controller !== controller || identity.id !== id)
    setIdentity({ controller, id });
  const isDefault = defaultProfile ?? id === "default";
  const activeTabs = enabledTabs(tabs, isDefault);
  useEffect(() => {
    if (isDefault && tab === "match") setView(tabTransition("note"));
  }, [isDefault, tab, setView]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = keyTarget(
      event.key,
      activeTabs.indexOf(tab),
      activeTabs.length,
    );
    if (target === null) return;
    event.preventDefault();
    const next = activeTabs[target]!;
    setTab(next);
    onTabChange?.(next);
    event.currentTarget
      .querySelector<HTMLElement>(`#${CSS.escape(tabId(prefix, next))}`)
      ?.focus();
  }

  return (
    <div
      role="tablist"
      {...name.attrs}
      aria-orientation="horizontal"
      onKeyDown={disabled ? undefined : onKeyDown}
      data-part="tab-bar"
      className={tabBarTabBar()}
    >
      {name.hiddenName}
      {tabs.map((id) => {
        const disabledTab = tabDisabled(id, {
          editor: !disabled,
          defaultProfile: isDefault,
        });
        const active = id === tab && !disabledTab;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={tabId(prefix, id)}
            aria-selected={active}
            aria-controls={panelId(prefix, id)}
            aria-disabled={disabledTab || undefined}
            disabled={disabledTab}
            tabIndex={active ? 0 : -1}
            onClick={() => {
              if (disabledTab) return;
              setTab(id);
              onTabChange?.(id);
            }}
            data-part="tab"
            data-state={active ? "active" : "inactive"}
            className={cn(
              iconButton(),
              "zt:disabled:opacity-50 zt:shrink-0 zt:text-sm",
            )}
          >
            {tabLabel(id)}
          </button>
        );
      })}
    </div>
  );
}

export function TabDocsLink({ tab }: { tab: WorkbenchTab }) {
  const { docsUrl } = useWorkbenchHost();
  const { label, path } = tabDocs(tab);
  return (
    <a
      href={`${docsUrl}${path}`}
      target="_blank"
      rel="noreferrer"
      data-part="docs-link"
      className={tabPanelDocsLink}
    >
      {label}
    </a>
  );
}

export function TabPanel({
  tab,
  modeActive = true,
  children,
  description = true,
}: {
  tab: WorkbenchTab;
  modeActive?: boolean;
  children?: ReactNode;
  description?: boolean;
}) {
  const editor = useOptionalEditor();
  const active = useAtomValue(useWorkbenchModel().tab) === tab;
  const prefix = editor?.id ?? "";
  const occupants = useMemo(() => new Map([[tab, tab]]), [tab]);
  const retention = useRetention(occupants);
  const { open } = retention;
  useEffect(() => {
    if (active) open(tab);
  }, [active, open, tab]);
  if (!active && !retention.isRetained(tab)) return null;
  const shown = active && modeActive;
  return (
    <div
      role="tabpanel"
      id={panelId(prefix, tab)}
      aria-labelledby={tabId(prefix, tab)}
      hidden={!shown}
      data-part="tab-panel"
      data-state={shown ? "active" : "inactive"}
      className="zt:min-w-0 zt:p-3"
    >
      {description && tab !== "match" && (
        <p data-part="description" className={tabPanelDescription()}>
          {tabLede(tab)} <TabDocsLink tab={tab} />
        </p>
      )}
      <SliceEditorVisibility visible={shown}>{children}</SliceEditorVisibility>
    </div>
  );
}
