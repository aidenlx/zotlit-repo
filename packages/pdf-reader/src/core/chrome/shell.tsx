/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";

import { Bar } from "./bar.tsx";
import { Overlays } from "./overlays.tsx";
import { PassageBar } from "./passage-bar.tsx";
import { Rail } from "./rail.tsx";
import { Sidebar } from "./sidebar.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isSmall } from "#/core/shell/state.ts";

export function Shell(props: {
  readonly children: ComponentChildren;
}): JSX.Element {
  const { contributed, shell } = useChrome();
  const state = useAtomValue(shell);
  const hasButton = useAtomValue(contributed).commands.length > 0;
  const small = isSmall(state);
  return (
    <div
      data-zpr-part="content"
      data-bar={small && hasButton ? "" : undefined}
      className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1 zpr:data-bar:[--zpr-bar-room:var(--zpr-bar-height)]"
    >
      <Sidebar />
      <div
        data-zpr-part="viewport"
        className="zpr:relative zpr:min-h-0 zpr:min-w-0 zpr:flex-1"
      >
        {props.children}
        {hasButton && (small ? <Bar /> : <Rail />)}
        <PassageBar />
        <Overlays />
      </div>
    </div>
  );
}
