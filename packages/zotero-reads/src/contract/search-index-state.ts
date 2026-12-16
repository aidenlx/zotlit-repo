import { Schema } from "effect";

export const SearchComponentSchema = Schema.Literals([
  "search-tokenizer",
  "sqlite-engine",
]);
export type SearchComponentName = typeof SearchComponentSchema.Type;

export const SearchIndexStateSchema = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Building", {
    done: Schema.Int,
    total: Schema.Int,
  }),
  Schema.TaggedStruct("Ready", { updating: Schema.Boolean }),
  Schema.TaggedStruct("Incomplete", { problem: Schema.String }),
  Schema.TaggedStruct("ComponentMissing", { component: SearchComponentSchema }),
  Schema.TaggedStruct("Unavailable", { problem: Schema.String }),
]);
export type SearchIndexState = typeof SearchIndexStateSchema.Type;

export const READY: SearchIndexState = { _tag: "Ready", updating: false };

const PROGRESS_STEPS = 20;

export const progressStep = ({
  done,
  total,
}: {
  readonly done: number;
  readonly total: number;
}) => Math.floor((done * PROGRESS_STEPS) / Math.max(total, 1));

export function sameSearchIndexState(
  a: SearchIndexState,
  b: SearchIndexState,
): boolean {
  switch (a._tag) {
    case "Idle":
      return b._tag === "Idle";
    case "Building":
      return b._tag === "Building" && a.done === b.done && a.total === b.total;
    case "Ready":
      return b._tag === "Ready" && a.updating === b.updating;
    case "Incomplete":
      return b._tag === "Incomplete" && a.problem === b.problem;
    case "ComponentMissing":
      return b._tag === "ComponentMissing" && a.component === b.component;
    case "Unavailable":
      return b._tag === "Unavailable" && a.problem === b.problem;
  }
}
