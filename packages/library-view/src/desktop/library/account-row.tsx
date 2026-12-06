import { useAtomValue } from "@effect/atom-react";
import { Component } from "obsidian";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";

import {
  accountEntryLabel,
  accountEntryStateAtom,
} from "#obsidian/library/account-entry.ts";

export const ACCOUNT_ICON = "user-round";

export class AccountRow extends Component {
  readonly #registry: ViewRegistryHandle;
  readonly #el: HTMLElement;
  readonly #activate: (anchor: HTMLElement) => void;
  #root: Root | null = null;

  constructor(
    registry: ViewRegistryHandle,
    el: HTMLElement,
    activate: (anchor: HTMLElement) => void,
  ) {
    super();
    this.#registry = registry;
    this.#el = el;
    this.#activate = activate;
  }

  override onload(): void {
    this.#root = createRoot(this.#el);
    this.#root.render(
      <ViewRegistryProvider registry={this.#registry}>
        <AccountRowButton activate={this.#activate} />
      </ViewRegistryProvider>,
    );
  }

  override onunload(): void {
    this.#root?.unmount();
    this.#root = null;
  }
}

function AccountRowButton({
  activate,
}: {
  activate: (anchor: HTMLElement) => void;
}) {
  const label = useAtomValue(accountEntryStateAtom, accountEntryLabel);
  return (
    <div
      role="button"
      tabIndex={0}
      data-library-account=""
      className="zt:flex zt:min-w-0 zt:cursor-(--cursor) zt:items-center zt:gap-(--size-4-2) zt:border-t-(length:--border-width) zt:border-(--divider-color) zt:px-(--size-4-4) zt:py-(--size-4-2) zt:text-(length:--nav-item-size) zt:text-(--nav-item-color) zt:outline-hidden zt:hover:bg-(--nav-item-background-hover) zt:focus-visible:shadow-focus-inset"
      onClick={(event) => activate(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate(event.currentTarget);
      }}
    >
      <Icon
        name={ACCOUNT_ICON}
        size="s"
        className="zt:shrink-0 zt:text-(--icon-color)"
      />
      <span
        data-library-account-label=""
        className="zt:min-w-0 zt:flex-1 zt:truncate"
      >
        {label}
      </span>
    </div>
  );
}
