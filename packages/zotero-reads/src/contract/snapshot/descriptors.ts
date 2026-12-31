import { hasRemovedFields } from "@zotlit/db/template-data";
import type { TemplatePathSegment } from "@zotlit/db/template-data";

import type {
  SnapshotGraphReference,
  SnapshotRootDescriptors,
  SnapshotStringCoercion,
  SnapshotTemporalValue,
} from "./schema.ts";

export type { SnapshotRootDescriptors } from "./schema.ts";

export function collectRootDescriptors(root: object): SnapshotRootDescriptors {
  const stringCoercions: SnapshotStringCoercion[] = [];
  const temporalValues: SnapshotTemporalValue[] = [];
  const graphReferences: SnapshotGraphReference[] = [];
  const removedFields: (readonly TemplatePathSegment[])[] = [];
  const active = new WeakMap<object, readonly TemplatePathSegment[]>();

  const visit = (
    value: unknown,
    path: readonly TemplatePathSegment[],
  ): void => {
    if (!value || typeof value !== "object") return;
    const target = active.get(value);
    if (target) {
      graphReferences.push({ path, target });
      return;
    }

    const temporalType = temporalTypeOf(value);
    if (temporalType) {
      temporalValues.push({ path, type: temporalType });
      return;
    }
    if (hasRemovedFields(value)) removedFields.push(path);
    const toString: unknown = Object.getOwnPropertyDescriptor(
      value,
      "toString",
    )?.value;
    if (typeof toString === "function") {
      const rendered: unknown = Reflect.apply(toString, value, []);
      if (typeof rendered === "string") {
        stringCoercions.push({ path, value: rendered });
      }
    }

    active.set(value, path);
    try {
      if (Array.isArray(value)) {
        value.forEach((entry, index) => visit(entry, [...path, index]));
        return;
      }
      for (const key of Object.keys(value)) {
        visit((value as Record<string, unknown>)[key], [...path, key]);
      }
    } finally {
      active.delete(value);
    }
  };

  visit(root, []);
  return { stringCoercions, temporalValues, graphReferences, removedFields };
}

function temporalTypeOf(value: object): SnapshotTemporalValue["type"] | null {
  if (value instanceof Temporal.Instant) return "Temporal.Instant";
  if (value instanceof Temporal.PlainDate) return "Temporal.PlainDate";
  if (value instanceof Temporal.PlainYearMonth)
    return "Temporal.PlainYearMonth";
  return null;
}
