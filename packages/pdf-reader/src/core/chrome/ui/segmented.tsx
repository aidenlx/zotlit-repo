/** @jsxImportSource preact */
import type { DisplayOption } from "#/core/state/display.ts";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { JSX } from "preact";

export function Segmented(props: {
  readonly labelledBy: string;
  readonly options: readonly Omit<DisplayOption, "icon">[];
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
      {options.map(({ id, label, unavailable }) => (
        <Toggle
          key={id}
          aria-disabled={unavailable}
          value={id}
          data-zpr-control=""
          className="zpr:min-h-8 zpr:flex-1 zpr:rounded-sm zpr:px-1 zpr:text-center zpr:text-xs zpr:text-muted zpr:cursor-(--cursor,default) zpr:finger:min-h-11 zpr:aria-disabled:opacity-60 zpr:data-pressed:bg-pop zpr:data-pressed:text-foreground zpr:data-pressed:inset-ring zpr:data-pressed:inset-ring-chosen zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent"
        >
          {label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
