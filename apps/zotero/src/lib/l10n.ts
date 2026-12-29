import type { FluentMessageId, FluentMessages } from "#types/fluent.ts";

import { localization } from "#kit/l10n.ts";
import { getLogger } from "#kit/log.ts";

const logger = getLogger(["zotlit", "zotero", "l10n"]);

type InputFreeMembers<I extends FluentMessageId> = I extends FluentMessageId
  ? [FluentMessages[I]] extends [never]
    ? true
    : never
  : never;

export type FluentMessageArgs<I extends FluentMessageId> = [
  FluentMessages[I],
] extends [never]
  ? []
  : [InputFreeMembers<I>] extends [never]
    ? [args: FluentMessages[I]]
    : [args?: FluentMessages[I]];

export type FluentMessage = {
  [I in FluentMessageId]: [FluentMessages[I]] extends [never]
    ? { readonly id: I }
    : { readonly id: I; readonly args: FluentMessages[I] };
}[FluentMessageId];

export function formatValue<I extends FluentMessageId>(
  id: I,
  ...[args]: FluentMessageArgs<I>
): Promise<string | null> {
  return localization.formatValue(id, args);
}

export function l10nArgs<I extends FluentMessageId>(
  id: I,
  args: FluentMessages[I],
): string {
  return JSON.stringify(args);
}

export async function requireMessage<I extends FluentMessageId>(
  id: I,
  ...args: FluentMessageArgs<I>
): Promise<string> {
  const message = await formatValue(id, ...args);
  if (message === null) {
    logger.error("missing FTL message", { id });
    throw new Error(`missing FTL message: ${id}`);
  }
  return message;
}
