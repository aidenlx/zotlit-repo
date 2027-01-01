/** @jsxImportSource preact */

import type { PagePart } from "#/core/shell/progress.ts";
import type { JSX } from "preact";

import { FootLine } from "./foot-line.tsx";
import { PageInBar } from "./page-card.tsx";
import type { ShellPlace } from "./places.tsx";
import { buttonsAt, openAt } from "./places.tsx";

import { pagePlace } from "#/core/shell/state.ts";

export function Bar(props: {
  readonly place: ShellPlace;
  readonly page: PagePart | null;
}): JSX.Element {
  const { place, page } = props;
  const rows = openAt(place, "Row");
  const buttonsOf = (end: "start" | "end") =>
    buttonsAt(place).flatMap(({ id, Button, end: at }) =>
      at === end ? [<Button key={id} />] : [],
    );
  const above = openAt(place, "Above");
  return (
    <div
      data-zpr-part="bar"
      className="zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:flex zpr:max-h-full zpr:flex-col zpr:border-t zpr:border-border zpr:bg-bar zpr:pb-(--zpr-lower-room,0px) zpr:portrait:pb-[max(var(--zpr-lower-room,0px),var(--zotlit-keyboard-button-height,0px))]"
    >
      {above.map(([thing, Above]) => (
        <div
          key={thing}
          className="zpr:flex zpr:min-h-0 zpr:flex-col zpr:border-b zpr:border-border"
        >
          <Above />
        </div>
      ))}
      {page === "foot" && pagePlace(place.state) === "line" && <FootLine />}
      <div className="zpr:flex zpr:h-(--zpr-bar-height) zpr:shrink-0 zpr:items-center zpr:px-1 zpr:landscape:pe-[max(--spacing(1),var(--zotlit-keyboard-button-width,0px))]">
        {rows.length > 0 ? (
          rows.map(([thing, Row]) => <Row key={thing} />)
        ) : (
          <>
            {buttonsOf("start")}
            {page === "bar" && <PageInBar place={place} />}
            <div className="zpr:flex-1" />
            {buttonsOf("end")}
          </>
        )}
      </div>
    </div>
  );
}
