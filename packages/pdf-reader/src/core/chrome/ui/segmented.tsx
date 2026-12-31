/** @jsxImportSource preact */
import type { DisplayOption } from "#/core/state/display.ts";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { JSX } from "preact";

/** One choice of a few, which a press sets at once. */
export function Segmented(props: {
  readonly labelledBy: string;
  readonly options: readonly DisplayOption[];
}): JSX.Element {
  const { labelledBy, options } = props;
  return (
    <ToggleGroup
      aria-labelledby={labelledBy}
      value={options.filter(({ checked }) => checked).map(({ id }) => id)}
      onValueChange={([chosen]) =>
        options.find(({ id }) => id === chosen)?.choose()
      }
      className="zpr:flex zpr:rounded-md zpr:bg-hover zpr:p-0.5"
    >
      {options.map(({ id, label }) => (
        <Toggle
          key={id}
          value={id}
          data-zpr-control=""
          className="zpr:min-h-7 zpr:flex-1 zpr:rounded-sm zpr:px-1 zpr:text-center zpr:text-xs zpr:text-muted zpr:cursor-(--cursor,default) zpr:finger:min-h-10 zpr:data-pressed:bg-pop zpr:data-pressed:text-foreground zpr:data-pressed:shadow-md zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent"
        >
          {label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
