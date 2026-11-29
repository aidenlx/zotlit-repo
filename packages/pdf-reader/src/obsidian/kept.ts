import type { KeptValues } from "@zotlit/reader-api";

export function keptValues(
  values: Map<string, string>,
  changed: () => void,
): KeptValues {
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      if ((values.get(key) ?? null) === value) return;
      if (value === null) values.delete(key);
      else values.set(key, value);
      changed();
    },
  };
}

export function keptOf(state: unknown): Map<string, string> {
  const kept =
    typeof state === "object" && state !== null
      ? (state as Record<string, unknown>).kept
      : undefined;
  if (typeof kept !== "object" || kept === null) return new Map();
  return new Map(
    Object.entries(kept).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}
