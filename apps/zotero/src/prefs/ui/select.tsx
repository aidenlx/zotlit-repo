import type { FluentMessage } from "#lib/l10n.ts";

import { fluent } from "./fluent.ts";

export interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: FluentMessage;
}

export function Select<V extends string>({
  id,
  value,
  options,
  onChange,
}: {
  id: string;
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (value: V) => void;
}) {
  return (
    <select
      id={id}
      value={value}
      // The search of Zotero's settings marks a matching option inside the closed menu, where the user cannot see it. With this attribute it also marks the menu.
      data-search-strings={options.map(({ label }) => label.id).join()}
      onChange={(event) => onChange(event.currentTarget.value as V)}
    >
      {options.map((option) => (
        <option
          key={option.value}
          value={option.value}
          {...fluent(option.label)}
        />
      ))}
    </select>
  );
}
