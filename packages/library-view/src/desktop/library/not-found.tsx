import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { Component } from "obsidian";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { PaneState } from "@zotlit/obsidian-kit/components/pane-state.tsx";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { zoteroStateAtom } from "@zotlit/zotero-reads/client/atoms.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";

import { refreshFailed, unavailable } from "#desktop/welcome/connection.ts";

export interface ZoteroNotFoundDeps {
  registry: ViewRegistryHandle;
  setupActions: Pick<SetupActions, "locateZotero" | "openSettings">;
}

export interface ZoteroNotFoundSlots {
  shell: HTMLElement;
  tree: HTMLElement;
  list: HTMLElement;
  note: HTMLElement;
}

export class ZoteroNotFound extends Component {
  readonly #deps: ZoteroNotFoundDeps;
  readonly #slots: ZoteroNotFoundSlots;
  readonly #found: () => void;
  #roots: Root[] = [];
  #note: Root | null = null;

  constructor(
    deps: ZoteroNotFoundDeps,
    slots: ZoteroNotFoundSlots,
    found: () => void,
  ) {
    super();
    this.#deps = deps;
    this.#slots = slots;
    this.#found = found;
  }

  override onload(): void {
    const { registry, setupActions } = this.#deps;
    const { shell, tree, list, note } = this.#slots;
    this.#note = this.#mount(note, null);
    const update = (reads: ZoteroReadsState) => {
      const missing = unavailable({ reads });
      const was = shell.hasAttribute("data-zotero-missing");
      shell.toggleAttribute("data-zotero-missing", missing);
      this.#note?.render(
        refreshFailed({ reads }) ? (
          <RefreshFailedNote actions={setupActions} />
        ) : null,
      );
      if (was && !missing) this.#found();
    };
    this.register(
      registry.subscribe(zoteroStateAtom, update, { immediate: true }),
    );
    this.#mount(tree, <TreeNotFound />);
    this.#mount(list, <ListNotFound actions={setupActions} />);
  }

  #mount(el: HTMLElement, content: ReactNode): Root {
    const root = createRoot(el);
    root.render(content);
    this.#roots.push(root);
    return root;
  }

  override onunload(): void {
    for (const root of this.#roots) root.unmount();
    this.#roots = [];
    this.#note = null;
  }
}

type Actions = ZoteroNotFoundDeps["setupActions"];

function TreeNotFound() {
  return (
    <div
      data-library-not-found="tree"
      className="zt:flex zt:items-center zt:gap-(--size-2-3) zt:p-(--size-4-2) zt:px-(--size-4-4) zt:text-(length:--nav-item-size) zt:text-warning"
    >
      <Icon name="triangle-alert" size="s" />
      {m.library_view_not_found()}
    </div>
  );
}

function RefreshFailedNote({ actions }: { actions: Actions }) {
  return (
    <Notice
      variant="outline"
      tone="warning"
      size="xs"
      className="zt:mx-(--zt-query-toolbar-inset-start) zt:mt-(--size-4-2)"
      data-library-refresh-failed=""
    >
      <div className="zt:flex zt:flex-wrap zt:items-center zt:gap-(--size-4-2)">
        <span className="zt:min-w-0 zt:flex-1">
          {m.library_view_refresh_failed()}
        </span>
        <Button icon="folder-search" onClick={actions.locateZotero}>
          {m.library_view_locate()}
        </Button>
      </div>
    </Notice>
  );
}

function ListNotFound({ actions }: { actions: Actions }) {
  return (
    <PaneState
      className="zt:max-w-120"
      data-library-not-found="list"
      title={m.library_view_not_found()}
      description={m.library_view_not_found_body()}
      actions={
        <>
          <Button
            variant="cta"
            icon="folder-search"
            onClick={actions.locateZotero}
          >
            {m.library_view_locate()}
          </Button>
          <Button icon="settings" onClick={actions.openSettings}>
            {m.welcome_action_open_settings()}
          </Button>
        </>
      }
    />
  );
}
