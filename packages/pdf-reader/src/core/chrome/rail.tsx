/** @jsxImportSource preact */

import type { JSX } from "preact";

import { PageCard } from "./page-card.tsx";
import type { ShellPlace } from "./places.tsx";
import { buttonsAt, openAt } from "./places.tsx";

export function Rail(props: {
  readonly place: ShellPlace;
  readonly hasPage: boolean;
}): JSX.Element {
  const { place, hasPage } = props;
  const buttons = buttonsAt(place);
  return (
    <div className="zpr:pointer-events-none zpr:absolute zpr:inset-x-4 zpr:inset-y-3 zpr:z-10 zpr:mb-[calc(var(--zpr-lower-room,0px)+var(--zpr-foot-room,0px))] zpr:flex zpr:items-end zpr:justify-end zpr:gap-2 zpr:*:max-h-full">
      {openAt(place, "Beside").map(([thing, Beside]) => (
        <div
          key={thing}
          className="zpr:pointer-events-auto zpr:flex zpr:min-w-0 zpr:flex-col"
        >
          <Beside />
        </div>
      ))}
      <div
        data-zpr-part="rail"
        className="zpr:flex zpr:shrink-0 zpr:flex-col zpr:items-end zpr:gap-2 zpr:*:pointer-events-auto"
      >
        {buttons.length > 0 && (
          <div
            data-zpr-part="rail-buttons"
            className="zpr:flex zpr:flex-col zpr:rounded-md zpr:border zpr:border-border zpr:bg-bar zpr:p-0.5 zpr:shadow-md"
          >
            {buttons.map(({ id, Button }) => (
              <Button key={id} />
            ))}
          </div>
        )}
        {hasPage && <PageCard place={place} />}
      </div>
    </div>
  );
}
