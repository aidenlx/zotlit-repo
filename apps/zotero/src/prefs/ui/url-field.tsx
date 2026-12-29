import type { FluentMessage } from "#lib/l10n.ts";
import { cva } from "class-variance-authority";

import { fluent } from "./fluent.ts";
import { Icon } from "./icon.tsx";

const noteText = cva("", {
  variants: {
    invalid: { true: "zt:text-destructive", false: "zt:text-muted-foreground" },
  },
});

export function UrlField({
  id,
  label,
  note,
  error,
  value,
  onInput,
  onBlur,
}: {
  id: string;
  label: FluentMessage;
  note: FluentMessage;
  error: FluentMessage | undefined;
  value: string;
  onInput: (value: string) => void;
  onBlur: () => void;
}) {
  const invalid = error !== undefined;
  const noteId = `${id}-note`;
  return (
    <div className="zt:flex zt:flex-col zt:gap-1.5">
      <div className="zt:flex zt:flex-wrap zt:items-center zt:gap-x-3 zt:gap-y-1">
        <label htmlFor={id} {...fluent(label)} />
        <span
          className="zt-field zt:flex"
          data-invalid={invalid ? "" : undefined}
        >
          <input
            id={id}
            type="url"
            className="zt:w-60"
            value={value}
            aria-invalid={invalid}
            aria-describedby={noteId}
            onInput={(event) => onInput(event.currentTarget.value)}
            onBlur={onBlur}
          />
        </span>
        {invalid ? (
          <span className="zt:-ms-1 zt:text-destructive">
            <Icon name="error" className="zt:size-5" />
          </span>
        ) : null}
      </div>
      <p
        id={noteId}
        className={noteText({ invalid })}
        {...fluent(error ?? note)}
      />
    </div>
  );
}
