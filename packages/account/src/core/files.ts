import { Clock, Effect, Option, Schema } from "effect";

import { AttachmentKey, FILE_ADDRESS_SECONDS } from "@zotlit/cloud-contract";
import type { AttachmentFile, ErrorCode } from "@zotlit/cloud-contract";
import type {
  FileIdentity,
  FileUnavailableReason,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

import type { AccountApiError } from "./api.ts";
import { AccountApiFailed } from "./api.ts";

const FILE_ADDRESS_MARGIN_MS = 2 * CLOUD_REQUEST_DEADLINE_MS;
const RENEW_AFTER_MS = FILE_ADDRESS_SECONDS * 1000 - FILE_ADDRESS_MARGIN_MS;

export interface LocatedFile extends FileIdentity {
  readonly url: string;
  readonly renewAt: number;
  readonly name: string;
}

export type CloudFileReason = Extract<
  FileUnavailableReason,
  {
    readonly kind:
      | "not-in-source"
      | "several-files"
      | "plan-required"
      | "offline";
  }
>;

export type FileLocation =
  | { readonly kind: "located"; readonly file: LocatedFile }
  | { readonly kind: "unavailable"; readonly reason: CloudFileReason };

export interface AccountFiles {
  locate(key: string): Effect.Effect<FileLocation, AccountApiError>;
}

const REFUSED: Partial<Record<string, CloudFileReason["kind"]>> = {
  resource_missing: "not-in-source",
  file_not_readable: "several-files",
  plan_required: "plan-required",
} satisfies Partial<Record<ErrorCode, CloudFileReason["kind"]>>;

function refusalOf(error: AccountApiError): Option.Option<CloudFileReason> {
  const offline =
    (error._tag === "AccountApiFailed" && error.category === "transport") ||
    (error._tag === "AccountRefreshUnsettled" && error.reason === "transport");
  if (offline) return Option.some({ kind: "offline" });
  const kind =
    error._tag === "AccountApiFailed" && error.code !== undefined
      ? REFUSED[error.code]
      : undefined;
  return kind === undefined ? Option.none() : Option.some({ kind });
}

const SANE_EXTENSION = /^\.[\dA-Za-z]{1,10}$/u;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
const NAME_BYTES = 255;
const utf8 = new TextEncoder();

function withinBytes(name: string): string {
  if (utf8.encode(name).byteLength <= NAME_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const extension =
    dot > 0 && SANE_EXTENSION.test(name.slice(dot)) ? name.slice(dot) : "";
  let stem = "";
  let bytes = extension.length;
  for (const char of name.slice(0, name.length - extension.length)) {
    bytes += utf8.encode(char).byteLength;
    if (bytes > NAME_BYTES) break;
    stem += char;
  }
  return stem + extension;
}

function baseName(name: string, key: string) {
  const base = name
    .slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1)
    .replaceAll(CONTROL, " ")
    .trim();
  if (!base.startsWith(".")) return base === "" ? key : withinBytes(base);
  const extension = base.slice(base.lastIndexOf("."));
  return SANE_EXTENSION.test(extension) ? key + extension : key;
}

const decodeKey = Schema.decodeUnknownOption(AttachmentKey);
const decodeMd5 = Schema.decodeUnknownOption(Md5);

const locatedOf = (
  file: AttachmentFile,
): Effect.Effect<FileLocation, AccountApiFailed> =>
  Option.match(decodeMd5(file.md5), {
    onNone: () => Effect.fail(AccountApiFailed.make({ category: "malformed" })),
    onSome: (md5) =>
      Effect.map(Clock.currentTimeMillis, (now) => ({
        kind: "located",
        file: {
          url: file.url,
          renewAt: now + RENEW_AFTER_MS,
          size: file.size,
          md5,
          name: baseName(file.name, file.id),
        },
      })),
  });

export const locateFile = <R>(
  key: string,
  request: (
    id: AttachmentKey,
  ) => Effect.Effect<AttachmentFile, AccountApiError, R>,
): Effect.Effect<FileLocation, AccountApiError, R> =>
  Option.match(decodeKey(key), {
    onNone: () =>
      Effect.succeed({
        kind: "unavailable",
        reason: { kind: "not-in-source" },
      }),
    onSome: (id) =>
      request(id).pipe(
        Effect.flatMap((file) => locatedOf(file)),
        Effect.catch((error) =>
          Option.match(refusalOf(error), {
            onNone: () => Effect.fail(error),
            onSome: (reason): Effect.Effect<FileLocation> =>
              Effect.succeed({ kind: "unavailable", reason }),
          }),
        ),
      ),
  });
