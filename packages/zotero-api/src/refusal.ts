import { Schema, SchemaTransformation } from "effect";
import { HttpApiSchema } from "effect/http-api";

export const refusal = <const Tag extends string>(tag: Tag, status: number) =>
  Schema.String.pipe(
    Schema.decodeTo(
      Schema.TaggedStruct(tag, { text: Schema.String }),
      SchemaTransformation.transform({
        decode: (text) => ({ _tag: tag, text }),
        encode: ({ text }) => text,
      }),
    ),
    HttpApiSchema.asText(),
    HttpApiSchema.status(status),
  );
