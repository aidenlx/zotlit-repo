/** @jsxImportSource preact */

import type { JSX } from "preact";

import type { ShellPlace } from "./places.tsx";
import { buttonsAt, openAt } from "./places.tsx";

export function Bar(props: { readonly place: ShellPlace }): JSX.Element {
  const { place } = props;
  const rows = openAt(place, "Row");
  const buttonsOf = (end: "start" | "end") =>
    buttonsAt(place).flatMap(({ id, Button, end: at }) =>
      at === end ? [<Button key={id} />] : [],
    );
  const above = openAt(place, "Above");
  return (
    <div
      data-zpr-part="bar"
      className="zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:flex zpr:max-h-full zpr:flex-col zpr:border-t zpr:border-border zpr:bg-bar zpr:pb-(--zpr-lower-room,0px)"
    >
      {above.map(([thing, Above]) => (
        <div
          key={thing}
          className="zpr:flex zpr:min-h-0 zpr:flex-col zpr:border-b zpr:border-border"
        >
          <Above />
        </div>
      ))}
      <div className="zpr:flex zpr:h-(--zpr-bar-height) zpr:shrink-0 zpr:items-center zpr:px-1">
        {rows.length > 0 ? (
          rows.map(([thing, Row]) => <Row key={thing} />)
        ) : (
          <>
            {buttonsOf("start")}
            <div className="zpr:flex-1" />
            {buttonsOf("end")}
          </>
        )}
      </div>
    </div>
  );
}
