import { Schema } from "effect";

export const QueryContext = Schema.Struct({
  item: Schema.optionalKey(Schema.String),
  attachment: Schema.optionalKey(Schema.String),
});
export type QueryContext = typeof QueryContext.Type;

export function queryContext(
  item: string | null = null,
  attachment: string | null = null,
): QueryContext | undefined {
  if (item === null) return attachment === null ? undefined : { attachment };
  return attachment === null ? { item } : { item, attachment };
}
