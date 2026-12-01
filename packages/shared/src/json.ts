import { Schema } from "effect";

const json = Schema.fromJsonString(Schema.Unknown);
const prettyJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

export const decodeJson = Schema.decodeUnknownEffect(json);

export const encodeJson = Schema.encodeUnknownEffect(json);

export const encodePrettyJson = Schema.encodeUnknownEffect(prettyJson);
