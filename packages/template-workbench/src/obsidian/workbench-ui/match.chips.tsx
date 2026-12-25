import { useRef } from "react";

import { iconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { searchFold } from "@zotlit/shared/search-fold";
import { TagsInput, useTagsInput } from "@zotlit/ui";

import { useContainerName } from "./host.tsx";
import { useInputSuggestions } from "./match.input.tsx";

const matchChips = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-(--input-height) zt:min-w-0 zt:flex-wrap zt:items-start zt:gap-x-1.5 zt:px-2 zt:[--metadata-divider-width:0px] zt:[--metadata-input-font-size:var(--font-ui-small)] zt:[--metadata-input-text-color:var(--text-normal)]",
  ),
);
const matchChipInput = lazyClasses(() =>
  cn(
    "zt:[field-sizing:content] zt:w-auto zt:max-w-full zt:min-w-[2ch] zt:flex-none zt:[--background-modifier-form-field:transparent] zt:[--input-padding:0px]",
  ),
);
export type Choice = readonly [value: string, label: string];

export interface ChipInputProps {
  values: readonly string[];
  onChange: (values: string[]) => void;
  placeholder: string;
  suggestions?: readonly string[];
  choices?: readonly Choice[];
  hint?: (value: string) => string | null;
  inputMode?: "numeric";
}

const COMMIT_KEYS = ["Enter", ","];

export function chipValues(
  typed: readonly string[],
  choices: readonly Choice[],
): string[] {
  const valueOf = new Map(
    choices.flatMap(([value, label]) => [
      [searchFold(label), value] as const,
      [searchFold(value), value] as const,
    ]),
  );
  return [
    ...new Set(typed.map((text) => valueOf.get(searchFold(text)) ?? text)),
  ];
}

export function chipLabel(
  choices: readonly Choice[] | undefined,
): (value: string) => string {
  const labels = new Map(choices);
  return (value) => labels.get(value) ?? value;
}

export function ChipInput({
  values,
  onChange,
  placeholder,
  suggestions,
  choices,
  hint,
  inputMode,
}: ChipInputProps) {
  const label = chipLabel(choices);
  return (
    <TagsInput.Root
      data-part="chips"
      className={matchChips()}
      data-chip-input=""
      value={values}
      onValueChange={(next) =>
        onChange(choices ? chipValues(next, choices) : next)
      }
      commitKeys={COMMIT_KEYS}
    >
      {values.map((value, index) => (
        <TagsInput.Item
          key={index}
          value={value}
          index={index}
          data-part="chip-item"
          className="zt:flex zt:min-w-0 zt:max-w-full zt:flex-col"
        >
          <div
            data-part="chip-line"
            className="metadata-property-value zt:min-w-0"
          >
            <span data-part="chip" className="multi-select-pill">
              <span
                data-part="chip-value"
                className="multi-select-pill-content"
              >
                {label(value)}
              </span>
              <TagsInput.ItemRemove
                data-part="chip-remove"
                className={cn(iconButton(), "multi-select-pill-remove-button")}
                {...tooltipAttrs(
                  m.workbench_match_chip_remove({ value: label(value) }),
                )}
              >
                <Icon name="x" />
              </TagsInput.ItemRemove>
            </span>
          </div>
          {hint?.(value) && (
            <span
              data-part="hint"
              className="zt:pb-1 zt:text-xs zt:leading-normal zt:text-pretty zt:text-muted-foreground"
            >
              {hint(value)}
            </span>
          )}
        </TagsInput.Item>
      ))}
      <ChipField
        placeholder={placeholder}
        suggestions={choices?.map(([value]) => value) ?? suggestions}
        label={choices && label}
        hint={hint}
        inputMode={inputMode}
      />
    </TagsInput.Root>
  );
}

function ChipField({
  placeholder,
  suggestions,
  label,
  hint,
  inputMode,
}: Pick<
  ChipInputProps,
  "placeholder" | "suggestions" | "hint" | "inputMode"
> & { label: ((value: string) => string) | undefined }) {
  const { value: values, add } = useTagsInput();
  const inputRef = useRef<HTMLInputElement>(null);
  const { list, datalist } = useInputSuggestions(inputRef, {
    suggestions: suggestions?.filter((value) => !values.includes(value)),
    hint,
    label,
    onSelect: add,
  });
  const name = useContainerName(m.workbench_match_value());
  return (
    <>
      <TagsInput.Input
        inputRef={inputRef}
        data-part="chip-input"
        className={matchChipInput()}
        {...name.attrs}
        placeholder={values.length === 0 ? placeholder : ""}
        inputMode={inputMode}
        autoComplete="off"
        list={list}
      />
      {name.hiddenName}
      {datalist}
    </>
  );
}
