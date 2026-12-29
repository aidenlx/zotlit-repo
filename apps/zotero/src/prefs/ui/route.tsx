import type { FluentMessage } from "#lib/l10n.ts";
import { Fragment } from "preact";

import { fluent } from "./fluent.ts";
import type { IconName } from "./icon.tsx";
import { Icon } from "./icon.tsx";

export interface Place {
  readonly icon: IconName;
  readonly name: FluentMessage;
  readonly note?: FluentMessage;
}

export function Route({ places }: { places: readonly Place[] }) {
  return (
    <ul className="zt:flex zt:items-start zt:gap-2 zt:px-3 zt:py-4">
      {places.map(({ icon, name, note }, index) => (
        <Fragment key={name.id}>
          {index > 0 && (
            <li
              aria-hidden="true"
              className="zt:mt-1 zt:shrink-0 zt:text-muted-foreground"
            >
              <Icon name="both-ways" className="zt:size-6" />
            </li>
          )}
          <li className="zt:flex zt:min-w-0 zt:flex-1 zt:flex-col zt:items-center zt:text-center">
            <span className="zt:mb-1.5 zt:text-meter">
              <Icon name={icon} className="zt:size-8" />
            </span>
            <span className="zt:font-semibold" {...fluent(name)} />
            {note && (
              <span className="zt:text-muted-foreground" {...fluent(note)} />
            )}
          </li>
        </Fragment>
      ))}
    </ul>
  );
}
