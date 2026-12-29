import type { FluentMessage } from "#lib/l10n.ts";
import type { ComponentChildren } from "preact";

import { fluent } from "./fluent.ts";
import { Row } from "./row.tsx";

export function CheckboxRow({
  id,
  label,
  note,
  checked,
  onChange,
  below,
}: {
  id: string;
  label: FluentMessage;
  note: FluentMessage;
  checked: boolean;
  onChange: (checked: boolean) => void;
  below?: ComponentChildren;
}) {
  const noteId = `${id}-note`;
  return (
    <Row
      lead={
        <input
          id={id}
          type="checkbox"
          checked={checked}
          aria-describedby={noteId}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
      }
      below={below}
    >
      <label htmlFor={id} {...fluent(label)} />
      <p id={noteId} className="zt:text-muted-foreground" {...fluent(note)} />
    </Row>
  );
}
