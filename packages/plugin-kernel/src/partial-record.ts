import { Schema } from "effect";

export function partialRecord<
  const K extends Schema.Literals<ReadonlyArray<string>>,
  V extends Schema.Top,
>(keys: K, value: V) {
  const isKey = Schema.is(keys);
  return Schema.Record(Schema.String, Schema.Unknown)
    .check(
      Schema.makeFilter((record: { readonly [key: string]: unknown }) => {
        const unknown = Object.keys(record).find((key) => !isKey(key));
        return unknown === undefined || `Unknown key "${unknown}"`;
      }),
    )
    .pipe(Schema.decodeTo(Schema.Record(keys, Schema.optionalKey(value))));
}
