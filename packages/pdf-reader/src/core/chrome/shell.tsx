/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";
import { useRef } from "preact/hooks";

import { Bar } from "./bar.tsx";
import { FootLine } from "./foot-line.tsx";
import { KeepFocus } from "./keep-focus.tsx";
import { Overlays } from "./overlays.tsx";
import { PassageBar } from "./passage-bar.tsx";
import { edgeAt, openAt } from "./places.tsx";
import { Rail } from "./rail.tsx";
import { SideLine } from "./side-line.tsx";
import { Sidebar } from "./sidebar.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { hasSideLine, pagePart } from "#/core/shell/progress.ts";

export function Shell(props: {
  readonly children: ComponentChildren;
}): JSX.Element {
  const { contributed, host, kind, shell } = useChrome();
  const place = {
    kind,
    state: useAtomValue(shell),
    contributed: useAtomValue(contributed),
  };
  const edge = edgeAt(place);
  const paper = useRef<HTMLDivElement>(null);
  const pane = { kind, touchScreen: host.platform.touchScreen, edge };
  const page = pagePart(pane);
  const sideLine = hasSideLine(pane);
  return (
    <div
      data-zpr-part="content"
      data-bar={edge === "bar" ? "" : undefined}
      data-foot={page === "foot" ? "" : undefined}
      data-side-line={sideLine ? "" : undefined}
      className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1 zpr:[--zpr-covered-room:calc(var(--zpr-lower-room,0px)_+_var(--zpr-bar-room,0px))]"
    >
      <Sidebar />
      <div
        data-zpr-part="viewport"
        ref={paper}
        className="zpr:relative zpr:min-h-0 zpr:min-w-0 zpr:flex-1"
      >
        {props.children}
        <KeepFocus at={paper} edge={edge}>
          {edge === "bar" && <Bar place={place} page={page} />}
          {edge === "rail" && (
            <>
              <Rail place={place} hasPage={page === "card"} />
              {sideLine && <SideLine />}
              {page === "foot" && (
                <div className="zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:border-t zpr:border-border zpr:bg-bar zpr:pb-(--zpr-lower-room,0px) zpr:keyboard:invisible">
                  <FootLine />
                </div>
              )}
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
