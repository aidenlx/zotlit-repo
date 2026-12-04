import type { LocalizedString } from "#paraglide/runtime.js";
import { asMarkdown, md } from "fumadocs-core/server";

export interface UiLabelProps {
  name: LocalizedString;
}

export function UiLabel({ name }: UiLabelProps) {
  if (asMarkdown()) {
    return md`**${name}**`;
  }

  return <strong>{name}</strong>;
}
