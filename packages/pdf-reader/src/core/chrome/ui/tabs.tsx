/** @jsxImportSource preact */
import { Tabs } from "@base-ui/react/tabs";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

export function IconTabs<T extends string>(props: {
  readonly tabs: readonly {
    readonly value: T;
    readonly icon: JSX.Element;
    readonly name: string;
  }[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly takesFocus: boolean;
  readonly onFocusTaken: () => void;
}): JSX.Element {
  const { value, takesFocus, onFocusTaken } = props;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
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
      style={{ "--zpr-tabs": props.tabs.length }}
      render={
        <div className="zpr:min-w-[calc(var(--zpr-tabs)*--spacing(9)---spacing(1))] zpr:flex-1 zpr:finger:min-w-[calc(var(--zpr-tabs)*--spacing(12)---spacing(1))]" />
      }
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
            {tab.icon}
            {tab.value === value && (
              <span className="zpr:truncate zpr:text-sm">{tab.name}</span>
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}
