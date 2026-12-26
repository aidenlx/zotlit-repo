import type { InputHTMLAttributes, Ref } from "react";

import { unlessComposing } from "@zotlit/ui/ime.ts";

import { cn, tooltipAttrs } from "#utils.ts";

export interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type"
> {
  value: string;
  onChange: (next: string) => void;
  clearLabel: string;
  type?: "search" | "text";
  ref?: Ref<HTMLInputElement>;
}

export function SearchInput({
  value,
  onChange,
  className,
  placeholder = "Search…",
  clearLabel,
  type = "search",
  ref,
  onKeyDown,
  ...rest
}: SearchInputProps) {
  return (
    <div className={cn("search-input-container", className)}>
      <input
        ref={ref}
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={onKeyDown && unlessComposing(onKeyDown)}
        {...rest}
      />
      <div
        className="search-input-clear-button"
        role="button"
        {...tooltipAttrs(clearLabel)}
        onClick={() => onChange("")}
      />
    </div>
  );
}
