import { Schema } from "effect";

import { regex } from "@zotlit/config/regex";

export const SOURCE_ID_HEADER = "X-Zotlit-Source-Id";
export const SOURCE_MISMATCH_STATUS = 409;

export const sourceMismatchResponseSchema = Schema.Struct({
  reason: Schema.Literals(["other-database", "online-library"]),
});

export type SourceMismatchResponse = typeof sourceMismatchResponseSchema.Type;

const DJB2A_SEED = 5381;

// Adapted from sindresorhus/djb2a, © Sindre Sorhus, MIT License. See NOTICE.
export function djb2a(input: string): number {
  let hash = DJB2A_SEED;
  for (let index = 0; index < input.length; index++) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(index);
  }
  return hash >>> 0;
}

export function normalizeFileUri(uri: string): string {
  return uri
    .normalize("NFC")
    .replace(/\/+$/, "")
    .replace(
      regex("^(file:///)([a-z]):", "i"),
      (_, prefix, drive) => `${prefix}${(drive as string).toUpperCase()}:`,
    );
}

export function sourceIdFromUris(profileUri: string, dataUri: string): string {
  const input = `${normalizeFileUri(profileUri)}\0${normalizeFileUri(dataUri)}`;
  return djb2a(input).toString(16).padStart(8, "0");
}

export function acceptedSourceIds(
  profilePath: string,
  dataPath: string,
  toFileUri: (path: string) => string,
): readonly string[] {
  const ids = [
    sourceIdFromUris(toFileUri(profilePath), toFileUri(dataPath)),
    ...UNICODE_FORMS.map((form) =>
      sourceIdFromUris(
        toFileUri(profilePath.normalize(form)),
        toFileUri(dataPath.normalize(form)),
      ),
    ),
  ];
  return [...new Set(ids)];
}

const UNICODE_FORMS = ["NFC", "NFD"] as const;
