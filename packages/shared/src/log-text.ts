import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";

/** Safe in a log, a span or an abort reason: no part of a search or a library. */
export type LogText = string & { readonly "~zotlit/LogText": true };

const FORMATS = {
  /** A Zotero object key or an Indexed Key. */
  key: /^[0-9A-Z]{8}(?:g\d+)?$/u,
  /** A schema word: an item type, a column, a locale. */
  schemaWord: /^[A-Za-z][\w.-]{0,59}$/u,
  id: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?::\d+)?$/u,
  route: /^\/(?:users|groups|keys)(?:\/[A-Za-z0-9]+)*$/u,
  database: /(?:^|[\\/])zotero\.sqlite(?:-wal)?$/u,
  /** A release version, such as the version of an add-on. */
  version: /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,20})?$/u,
  origin: /^https?:\/\/[\w.:[\]-]{1,255}\/?$/u,
  obsidianLink:
    /^obsidian:\/\/zotlit\/(?:open|update|update-many|update-all|open-attachment|explore|import-note|import-notes|import-all-notes)\?(?:(?:item=\d{1,16}|items=\d{1,16}(?:%2C\d{1,16})*|source-id=[0-9a-f]{8}|library=\d{1,16}|(?:annotation|collection)=[0-9A-Z]{8}|mode=(?:note|child)|scope=metadata|paneType=(?:tab|split|window))(?:&(?!$)|$))+$/u,
} as const;

export const logText = (format: keyof typeof FORMATS, text: string): LogText =>
  (FORMATS[format].test(text) ? text : `<not a ${format}>`) as LogText;

const CLASS_NAME = /^[A-Za-z_$][\w$.:/@-]{0,79}$/u;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,59}$/u;
const FRAME =
  /^\s+at .+(?::\d+:\d+|<anonymous>|native)\)?$|^[^\s@]*@\S+:\d+:\d+$/u;
const MAX_FRAMES = 20;
const MAX_CAUSES = 8;

const open = (value: unknown): unknown => {
  const plain = Redacted.isRedacted(value) ? Redacted.value(value) : value;
  return Cause.isCause(plain) ? Cause.squash(plain) : plain;
};

function causesOf(error: unknown): readonly unknown[] {
  const found: unknown[] = [];
  let at = open(error);
  while (at !== undefined && at !== null && found.length < MAX_CAUSES) {
    found.push(at);
    at = Predicate.hasProperty(at, "cause") ? open(at.cause) : undefined;
  }
  return found;
}

function className(error: unknown): string {
  const name =
    Predicate.hasProperty(error, "_tag") && typeof error._tag === "string"
      ? error._tag
      : error instanceof Error
        ? error.name
        : typeof error;
  return CLASS_NAME.test(name) ? name : "Error";
}

function errorCode(error: unknown): string {
  if (!Predicate.isObject(error)) return "";
  const { errcode, code } = error as { errcode?: unknown; code?: unknown };
  if (typeof errcode === "number") return ` ${errcode}`;
  return typeof code === "string" && ERROR_CODE.test(code) ? ` ${code}` : "";
}

function framesOf(error: unknown): LogText | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string")
    return undefined;
  const stack =
    error.message === ""
      ? error.stack
      : error.stack.replaceAll(error.message, "");
  const frames = stack.split("\n").filter((line) => FRAME.test(line));
  return frames.length === 0
    ? undefined
    : (frames.slice(0, MAX_FRAMES).join("\n") as LogText);
}

/** A statement binds each value, so its text holds none. */
function statementOf(error: unknown): {
  readonly statement?: LogText;
  readonly reader?: LogText;
} {
  if (
    Predicate.isTagged(error, "ItemQueryDatabaseError") &&
    Predicate.hasProperty(error, "query") &&
    Predicate.hasProperty(error, "reader")
  )
    return {
      statement: String(error.query) as LogText,
      reader: String(error.reader) as LogText,
    };
  return error instanceof Error &&
    error.name === "QueryError" &&
    Predicate.hasProperty(error, "text")
    ? { statement: String(error.text) as LogText }
    : {};
}

export interface FailureFacts {
  /** The class and code of the error, then of each cause: `QueryError < SqliteError 10`. */
  readonly errors: LogText;
  readonly statement?: LogText;
  readonly reader?: LogText;
  readonly stack?: LogText;
}

/**
 * Leaves out each message: SQLite, `JSON.parse` and `Temporal` quote in it the
 * text that they read.
 */
export function failureFacts(error: unknown): FailureFacts {
  const causes = causesOf(error);
  const statement = causes.map(statementOf).find((found) => found.statement);
  const stack = causes.map(framesOf).findLast((found) => found !== undefined);
  return {
    errors: causes
      .map((cause) => className(cause) + errorCode(cause))
      .join(" < ") as LogText,
    ...statement,
    ...(stack === undefined ? {} : { stack }),
  };
}
