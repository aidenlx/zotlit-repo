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

function fieldOf(state: unknown, name: string): unknown {
  return typeof state === "object" && state !== null
    ? (state as Record<string, unknown>)[name]
    : undefined;
}

export function fileOf(state: unknown): string | null {
  const file = fieldOf(state, "file");
  return typeof file === "string" ? file : null;
}

export function keptOf(state: unknown): Map<string, string> | null {
  const kept = fieldOf(state, "kept");
  if (typeof kept !== "object" || kept === null) return null;
  return new Map(
    Object.entries(kept).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}
