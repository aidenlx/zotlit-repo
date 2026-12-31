/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";

import { Bar } from "./bar.tsx";
import { Overlays } from "./overlays.tsx";
import { PassageBar } from "./passage-bar.tsx";
import { edgeAt, openAt } from "./places.tsx";
import { Rail } from "./rail.tsx";
import { Sidebar } from "./sidebar.tsx";

import { useChrome } from "#/core/chrome/model.ts";

export function Shell(props: {
  readonly children: ComponentChildren;
}): JSX.Element {
  const { contributed, kind, shell } = useChrome();
  const place = {
    kind,
    state: useAtomValue(shell),
    contributed: useAtomValue(contributed),
  };
  const edge = edgeAt(place);
  return (
    <div
      data-zpr-part="content"
      data-bar={edge === "bar" ? "" : undefined}
      className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1 zpr:data-bar:[--zpr-bar-room:var(--zpr-bar-height)]"
    >
      <Sidebar />
      <div
        data-zpr-part="viewport"
        className="zpr:relative zpr:min-h-0 zpr:min-w-0 zpr:flex-1"
      >
        {props.children}
        {edge === "bar" && <Bar place={place} />}
        {edge === "rail" && (
          <>
            <Rail place={place} />
            {openAt(place, "Over").map(([thing, Over]) => (
              <Over key={thing} />
            ))}
          </>
        )}
        <PassageBar />
        <Overlays />
      </div>
    </div>
  );
}
