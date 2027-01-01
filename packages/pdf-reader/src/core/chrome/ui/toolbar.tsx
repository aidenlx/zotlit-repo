/** @jsxImportSource preact */
import { Toolbar as Base } from "@base-ui/react/toolbar";
import type { ComponentChildren, JSX } from "preact";

export function Toolbar(props: {
  readonly label: string;
  readonly upright?: boolean;
  readonly className: string;
  readonly children: ComponentChildren;
}): JSX.Element {
  return (
    <Base.Root
      aria-label={props.label}
      orientation={props.upright ? "vertical" : "horizontal"}
      className={props.className}
    >
      {props.children}
    </Base.Root>
  );
}

export function ToolbarItem(props: {
  readonly children: JSX.Element;
}): JSX.Element {
  return <Base.Button render={props.children} />;
}
