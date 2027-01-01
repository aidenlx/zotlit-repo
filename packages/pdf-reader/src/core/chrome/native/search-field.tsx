/** @jsxImportSource preact */
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { unlessComposing } from "@zotlit/ui/ime.ts";

export function SearchField(props: {
  readonly value: string;
  readonly label: string;
  readonly clearLabel: string;
  readonly part: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onChange: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly onPress?: () => void;
}): JSX.Element {
  const { value, label, inputRef, onChange, onKeyDown, onPress } = props;
  const composesRef = useRef(false);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input && !composesRef.current && input.value !== value)
      input.value = value;
  }, [inputRef, value]);
  const write = (text: string) => {
    if (!composesRef.current) onChange(text);
  };
  return (
    <div className="search-input-container zpr:min-w-0 zpr:flex-1">
      <input
        ref={inputRef}
        type="search"
        enterKeyHint="search"
        spellcheck={false}
        data-zpr-part={props.part}
        aria-label={label}
        placeholder={label}
        onInput={(event) => write(event.currentTarget.value)}
        onCompositionStart={() => {
          composesRef.current = true;
        }}
        onCompositionEnd={(event) => {
          composesRef.current = false;
          write(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown && unlessComposing(onKeyDown)}
        onFocus={onPress}
        onClick={onPress}
      />
      <div
        role="button"
        tabIndex={-1}
        aria-label={props.clearLabel}
        className="search-input-clear-button"
        onClick={() => {
          const input = inputRef.current!;
          input.value = "";
          write("");
          input.focus();
        }}
      />
    </div>
  );
}
