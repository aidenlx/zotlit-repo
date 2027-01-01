import { LOCATOR_TERMS } from "./locator-terms.ts";

export type PandocFilterVariant = "cli" | "sandbox";

const VARIANTS: readonly PandocFilterVariant[] = ["cli", "sandbox"];

const OPEN = "--@variant ";
const CLOSE = "--@end";

export function buildFilterVariant(
  source: string,
  variant: PandocFilterVariant,
): string {
  const kept: string[] = [];
  let open: string | undefined;
  let matched = false;

  for (const [index, line] of source.split("\n").entries()) {
    const at = `line ${index + 1}`;
    if (line.startsWith(OPEN)) {
      const name = line.slice(OPEN.length);
      if (open) throw new Error(`Nested --@variant region at ${at}`);
      if (!VARIANTS.includes(name as PandocFilterVariant)) {
        throw new Error(`Unknown filter variant "${name}" at ${at}`);
      }
      open = name;
      matched ||= name === variant;
      continue;
    }
    if (line === CLOSE) {
      if (!open) throw new Error(`--@end without a --@variant region at ${at}`);
      open = undefined;
      continue;
    }
    if (!open || open === variant) kept.push(line);
  }

  if (open) throw new Error(`Unclosed --@variant ${open} region`);
  if (!matched)
    throw new Error(`The source has no --@variant ${variant} region`);
  const filter = kept.join("\n");
  return variant === "cli"
    ? filter.replace("ZOTLIT_LOCATOR_TERMS", () =>
        JSON.stringify(LOCATOR_TERMS),
      )
    : filter;
}
