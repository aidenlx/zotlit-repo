/** @jsxImportSource preact */

import type { PagePart } from "#/core/shell/progress.ts";
import type { JSX } from "preact";

import { FootLine } from "./foot-line.tsx";
import { Button } from "./native/button.tsx";
import { IconButton } from "./native/icon-button.tsx";
import { PageInBar } from "./page-card.tsx";
import type { ShellPlace } from "./places.tsx";
import { buttonsAt, openAt } from "./places.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isPhone, pagePlace } from "#/core/shell/state.ts";

export function Bar(props: {
  readonly place: ShellPlace;
  readonly page: PagePart | null;
  readonly bar: ShellPlace["state"]["bar"];
}): JSX.Element {
  const { place, page, bar } = props;
  const { host, actions } = useChrome();
  if (bar === "away")
    return (
      <div className="zpr:absolute zpr:inset-x-0 zpr:bottom-(--zpr-bar-padding) zpr:z-10 zpr:flex zpr:justify-center zpr:pb-2">
        <Button
          part="show-reader"
          label={host.t("pdf_reader_back_to_reader")}
          icon="chevron-up"
          onClick={() => actions.send({ type: "press-reader-bar" })}
        />
      </div>
    );
  const rows = openAt(place, "Row");
  const buttonsOf = (end: "start" | "end") =>
    buttonsAt(place).flatMap(({ id, Button, end: at }) =>
      at === end ? [<Button key={id} />] : [],
    );
  const above = openAt(place, "Above");
  return (
    <div
      data-zpr-part="bar"
      className="zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:flex zpr:max-h-full zpr:flex-col zpr:border-t zpr:border-border zpr:bg-bar zpr:pb-(--zpr-bar-padding)"
    >
      {above.map(([thing, Above]) => (
        <div
          key={thing}
          className="zpr:flex zpr:min-h-0 zpr:flex-col zpr:border-b zpr:border-border zpr:empty:hidden"
        >
          <Above />
        </div>
      ))}
      {page === "foot" && pagePlace(place.state) === "line" && (
        <FootLine thin={bar === "thin"} />
      )}
      {bar === "full" && (
        <div className="zpr:flex zpr:h-(--zpr-bar-height) zpr:shrink-0 zpr:items-center zpr:px-1 zpr:landscape:pe-[max(--spacing(1),var(--zotlit-keyboard-button-width,0px))]">
          {rows.length > 0 ? (
            rows.map(([thing, Row]) => <Row key={thing} />)
          ) : (
            <>
              {buttonsOf("start")}
              {page === "bar" && <PageInBar place={place} />}
              <div className="zpr:flex-1" />
              {buttonsOf("end")}
              {host.hideBars && isPhone(place.state) && (
                <IconButton
                  part="show-obsidian"
                  label={host.t("pdf_reader_show_obsidian")}
                  icon="chevron-down"
                  onClick={() => actions.send({ type: "press-obsidian" })}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
