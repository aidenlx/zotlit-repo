/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";
import { useRef } from "preact/hooks";

import { Bar } from "./bar.tsx";
import { KeepFocus } from "./keep-focus.tsx";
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
  const paper = useRef<HTMLDivElement>(null);
  return (
    <div
      data-zpr-part="content"
      data-bar={edge === "bar" ? "" : undefined}
      className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1 zpr:[--zpr-covered-room:calc(var(--zpr-lower-room,0px)_+_var(--zpr-bar-room,0px))] zpr:data-bar:[--zpr-bar-room:calc(var(--zpr-bar-height)_+_1px)]"
    >
      <Sidebar />
      <div
        data-zpr-part="viewport"
        ref={paper}
        className="zpr:relative zpr:min-h-0 zpr:min-w-0 zpr:flex-1"
      >
        {props.children}
        <KeepFocus at={paper} edge={edge}>
          {edge === "bar" && <Bar place={place} />}
          {edge === "rail" && (
            <>
              <Rail place={place} />
              {openAt(place, "Over").map(([thing, Over]) => (
                <Over key={thing} />
              ))}
            </>
          )}
        </KeepFocus>
        <PassageBar />
        <Overlays />
      </div>
    </div>
  );
}
