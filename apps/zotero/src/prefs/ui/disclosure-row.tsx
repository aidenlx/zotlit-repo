import type { FluentMessage } from "#lib/l10n.ts";
import type { ComponentChildren } from "preact";

import { fluent } from "./fluent.ts";
import type { IconName } from "./icon.tsx";
import { Icon } from "./icon.tsx";
import { Row } from "./row.tsx";

export function DisclosureRow({
  icon,
  label,
  initiallyOpen,
  onToggle,
  children,
}: {
  icon: IconName;
  label: FluentMessage;
  initiallyOpen: boolean;
  /** Also runs once for a row that starts open. */
  onToggle: (open: boolean) => void;
  children: ComponentChildren;
}) {
  return (
    <details
      open={initiallyOpen}
      className="zt:group"
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary className="zt:list-none">
        <Row
          lead={
            <span className="zt:text-muted-foreground">
              <Icon name={icon} className="zt:size-5" />
            </span>
          }
          trail={
            <span className="zt:text-muted-foreground">
              <Icon
                name="chevron"
                className="zt:-rotate-90 zt:group-open:rotate-0"
              />
            </span>
          }
        >
          <span {...fluent(label)} />
        </Row>
      </summary>
      <div className="zt:px-3 zt:pt-1 zt:pb-3">{children}</div>
    </details>
  );
}
