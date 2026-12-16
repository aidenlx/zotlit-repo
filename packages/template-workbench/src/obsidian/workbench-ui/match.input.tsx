import { prepareSimpleSearch } from "obsidian";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useUniqueId } from "@zotlit/ui";

import { useWorkbenchHost } from "./host.tsx";

export function inputSuggestionOptions(
  suggestions: readonly string[],
  query: string,
  {
    hint,
    label = (value) => value,
  }: {
    hint?: ((value: string) => string | null) | undefined;
    label?: ((value: string) => string) | undefined;
  } = {},
): { id: string; label: string; hint: string | undefined }[] {
  const search = prepareSimpleSearch(query);
  return suggestions
    .map((value) => ({
      id: value,
      label: label(value),
      hint: hint?.(value) ?? undefined,
    }))
    .filter(
      (option) => search(`${option.label} ${option.hint ?? ""}`) !== null,
    );
}

export function useInputSuggestions(
  inputRef: RefObject<HTMLInputElement | null>,
  {
    suggestions = [],
    hint,
    label,
    onSelect,
  }: {
    suggestions?: readonly string[];
    hint?: (value: string) => string | null;
    label?: (value: string) => string;
    onSelect: (value: string) => void;
  },
): { list: string | undefined; datalist: ReactNode } {
  const host = useWorkbenchHost();
  const id = useUniqueId();
  const latest = useRef({ suggestions, hint, label, onSelect });
  useLayoutEffect(() => {
    latest.current = { suggestions, hint, label, onSelect };
  });
  useEffect(() => {
    const input = inputRef.current;
    if (!input || !host.inputSuggestions) return;
    const popup = host.inputSuggestions({
      input,
      getSuggestions(query) {
        const { suggestions, hint, label } = latest.current;
        return inputSuggestionOptions(suggestions, query, { hint, label });
      },
      onSelect(value) {
        latest.current.onSelect(value);
      },
    });
    return () => popup.close();
  }, [host, inputRef]);
  const fallback = !host.inputSuggestions && suggestions.length > 0;
  return {
    list: fallback ? id : undefined,
    datalist: fallback && (
      <datalist id={id}>
        {suggestions.map((value) => (
          <option key={value} value={label?.(value) ?? value} />
        ))}
      </datalist>
    ),
  };
}

export function MatchInput({
  suggestions,
  hint,
  onChange,
  ...props
}: Omit<ComponentProps<"input">, "onChange" | "list" | "ref"> & {
  suggestions?: readonly string[];
  hint?: (value: string) => string | null;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { list, datalist } = useInputSuggestions(inputRef, {
    suggestions,
    hint,
    onSelect: onChange,
  });
  return (
    <>
      <input
        {...props}
        ref={inputRef}
        type="text"
        autoComplete="off"
        list={list}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {datalist}
    </>
  );
}
