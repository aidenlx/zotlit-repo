import { Component } from "obsidian";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { PaneState } from "@zotlit/obsidian-kit/components/pane-state.tsx";
import { held } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { zoteroStateAtom } from "@zotlit/zotero-reads/client/atoms.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";

import type { EmptyState, EmptyStateAction } from "./empty-state.ts";
import { emptyStates, packEmptyState } from "./empty-state.ts";
import type { LibraryRecovery } from "./host-port.ts";

import { refreshFailed, unavailable } from "#core/welcome/connection-state.ts";

export interface ZoteroSetupActions {
  recovery: LibraryRecovery;
  openSettings: () => void;
  openKeySetting: () => void;
}

export interface ZoteroNotFoundDeps {
  registry: ViewRegistryHandle;
  run: ViewRun;
  setupActions: ZoteroSetupActions;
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
    const { registry, run, setupActions } = this.#deps;
    const { shell, tree, list, note } = this.#slots;
    this.#note = this.#mount(note, null);
    const update = (reads: ZoteroReadsState) => {
      const missing = unavailable({ reads });
      const was = shell.hasAttribute("data-zotero-missing");
      shell.toggleAttribute("data-zotero-missing", missing);
      this.#note?.render(
        refreshFailed({ reads }) ? (
          <RefreshFailedNote run={run} actions={setupActions} />
        ) : null,
      );
      if (was && !missing) this.#found();
    };
    this.register(
      registry.subscribe(zoteroStateAtom, update, { immediate: true }),
    );
    const treeRoot = this.#mount(tree, null);
    const listRoot = this.#mount(list, null);
    let recovery: EmptyState | null = null;
    let pack: PackBinaryRefusal | null = null;
    const render = () => {
      const state = pack ? packEmptyState(pack) : recovery;
      if (!state) return;
      treeRoot.render(<TreeNotFound title={state.title} />);
      listRoot.render(
        <ListNotFound state={state} run={run} actions={setupActions} />,
      );
    };
    this.register(
      registry.subscribe(
        held<EmptyState | null>(emptyStates(setupActions.recovery), null),
        (state) => {
          recovery = state;
          render();
        },
        { immediate: true },
      ),
    );
    this.register(
      registry.subscribe(
        zoteroStateAtom,
        (reads) => {
          const next = reads.error?.pack ?? null;
          if (next?.kind === pack?.kind) return;
          pack = next;
          render();
        },
        { immediate: true },
      ),
    );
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

function TreeNotFound({ title }: { title: string }) {
  return (
    <div
      data-library-not-found="tree"
      className="zt:flex zt:items-center zt:gap-(--size-2-3) zt:p-(--size-4-2) zt:px-(--size-4-4) zt:text-(length:--nav-item-size) zt:text-warning"
    >
      <Icon name="triangle-alert" size="s" />
      {title}
    </div>
  );
}

interface RecoveryProps {
  run: ViewRun;
  actions: ZoteroSetupActions;
}

function RefreshFailedNote({ run, actions }: RecoveryProps) {
  const { recovery, openSettings } = actions;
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
        {recovery.kind === "locate-zotero" ? (
          <Button icon="folder-search" onClick={() => run(recovery.locate)}>
            {m.library_view_locate()}
          </Button>
        ) : (
          <Button icon="settings" onClick={openSettings}>
            {m.welcome_action_open_settings()}
          </Button>
        )}
      </div>
    </Notice>
  );
}

const ICONS: Readonly<Record<EmptyStateAction["kind"], string>> = {
  "locate-zotero": "folder-search",
  "open-key": "key-round",
  "open-settings": "settings",
};

function ListNotFound({
  state,
  run,
  actions,
}: RecoveryProps & { state: EmptyState }) {
  const { recovery, openSettings, openKeySetting } = actions;
  const handlers: Readonly<Record<EmptyStateAction["kind"], () => void>> = {
    "locate-zotero": () => {
      if (recovery.kind === "locate-zotero") run(recovery.locate);
    },
    "open-key": openKeySetting,
    "open-settings": openSettings,
  };
  return (
    <PaneState
      className="zt:max-w-120"
      data-library-not-found="list"
      title={state.title}
      description={state.body}
      actions={[state.action, ...state.more].map((action) => (
        <Button
          key={action.kind}
          variant={action === state.action ? "cta" : undefined}
          icon={ICONS[action.kind]}
          onClick={handlers[action.kind]}
        >
          {action.label}
        </Button>
      ))}
    />
  );
}
