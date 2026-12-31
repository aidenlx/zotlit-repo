/** @jsxImportSource preact */
import type { JSX, RefObject } from "preact";

import { unlessComposing } from "@zotlit/ui/ime.ts";

/** The text field of Obsidian, for a few letters. */
export function TextField(props: {
  readonly value: string;
  readonly label: string;
  readonly part: string;
  readonly inputMode: "numeric" | "text";
  readonly invalid: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onChange: (value: string) => void;
  /** Not for the key that ends the letters of an IME. */
  readonly onEnter: () => void;
}): JSX.Element {
  return (
    <input
      ref={props.inputRef}
      type="text"
      inputMode={props.inputMode}
      enterKeyHint="go"
      autocomplete="off"
      spellcheck={false}
      data-zpr-part={props.part}
      aria-label={props.label}
      aria-invalid={props.invalid}
      value={props.value}
      onFocus={(event) => event.currentTarget.select()}
      onInput={(event) => props.onChange(event.currentTarget.value)}
      onKeyDown={unlessComposing((event: KeyboardEvent) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        props.onEnter();
      })}
      className="zpr:w-16 zpr:shrink-0 zpr:text-center zpr:tabular-nums zpr:finger:min-h-9"
    />
  );
}
