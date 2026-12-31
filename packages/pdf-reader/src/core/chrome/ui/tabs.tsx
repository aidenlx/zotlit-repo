import { Tabs } from "@base-ui/react/tabs";
/** @jsxImportSource preact */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";

import { Icon } from "#/core/chrome/controls.tsx";

/** The open tab shows its name, and each other tab its icon. */
export function IconTabs<T extends string>(props: {
  readonly tabs: readonly {
    readonly value: T;
    readonly icon: string;
    readonly name: string;
  }[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  /** Gives the focus to the open tab once. */
  readonly takesFocus: boolean;
  readonly onFocusTaken: () => void;
}): JSX.Element {
  const { value, takesFocus, onFocusTaken } = props;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!takesFocus) return;
    list.current
      ?.querySelector<HTMLElement>("[role='tab'][data-active]")
      ?.focus({ preventScroll: true });
    onFocusTaken();
  }, [takesFocus, onFocusTaken]);
  return (
    <Tabs.Root
      value={value}
      onValueChange={(next: T) => props.onValueChange(next)}
      render={<div className="zpr:min-w-0 zpr:flex-1" />}
    >
      <Tabs.List
        ref={list}
        activateOnFocus
        className="zpr:flex zpr:items-center zpr:gap-1"
      >
        {props.tabs.map((tab) => (
          <Tabs.Tab
            key={tab.value}
            value={tab.value}
            data-zpr-control=""
            data-zpr-part="tab"
            data-tab={tab.value}
            aria-label={tab.name}
            className="zpr:flex zpr:h-8 zpr:min-w-8 zpr:items-center zpr:justify-center zpr:gap-1.5 zpr:rounded-icon zpr:px-2 zpr:text-icon zpr:hover:bg-hover zpr:hover:text-icon-hover zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent zpr:data-active:min-w-0 zpr:data-active:bg-active zpr:data-active:text-foreground zpr:finger:h-11 zpr:finger:min-w-11"
          >
            <Icon name={tab.icon} />
            {tab.value === value && (
              <span className="zpr:truncate zpr:text-sm">{tab.name}</span>
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}
