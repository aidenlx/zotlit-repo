import type { FluentMessage } from "#lib/l10n.ts";

import { fluent } from "./fluent.ts";
import type { IconName } from "./icon.tsx";
import { Icon } from "./icon.tsx";

export interface Fact {
  readonly icon: IconName;
  readonly text: FluentMessage;
}

export function FactList({ facts }: { facts: readonly Fact[] }) {
  return (
    <ul className="zt:flex zt:flex-col zt:gap-1">
      {facts.map(({ icon, text }) => (
        <li key={text.id} className="zt:flex zt:gap-2">
          <span className="zt:mt-0.25 zt:text-muted-foreground">
            <Icon name={icon} className="zt:size-3.5" />
          </span>
          <span {...fluent(text)} />
        </li>
      ))}
    </ul>
  );
}
