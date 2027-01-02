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
import { isAtRest } from "#/core/shell/state.ts";

export function Shell(props: {
  readonly children: ComponentChildren;
}): JSX.Element {
  const { contributed, host, justMade, kind, shell, listButtonPlace } =
    useChrome();
  const place = {
    kind,
    state: useAtomValue(shell),
    contributed: useAtomValue(contributed),
    hasJustMade: useAtomValue(justMade) !== null,
  };
  const edge = edgeAt(place);
  const { state } = place;
  const bar = state.bar === "thin" && !isAtRest(state) ? "full" : state.bar;
  const content = useRef<HTMLDivElement>(null);
  const pane = { kind, touchScreen: host.platform.touchScreen, edge };
  const page = pagePart(pane);
  const sideLine = hasSideLine(pane);
  return (
    <div
      ref={content}
      data-zpr-part="content"
      data-bar={edge === "bar" && bar !== "away" ? bar : undefined}
      data-foot={page === "foot" && bar !== "away" ? "" : undefined}
      data-side-line={sideLine ? "" : undefined}
      className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1"
    >
      <KeepFocus
        at={content}
        listButtonPlace={listButtonPlace}
        edge={edge === "bar" ? bar : edge}
      >
        <Sidebar />
        <div
          data-zpr-part="viewport"
          className="zpr:relative zpr:min-h-0 zpr:min-w-0 zpr:flex-1"
        >
          {props.children}
          {edge === "bar" && <Bar place={place} page={page} bar={bar} />}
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
          <PassageBar />
          <Overlays />
        </div>
      </KeepFocus>
    </div>
  );
}
