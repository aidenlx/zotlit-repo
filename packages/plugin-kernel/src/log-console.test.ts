import { Cause, Effect, Schema } from "effect";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LogOutputs } from "./effect-log.ts";
import { currentLogOutputs, logServices, setLogOutputs } from "./effect-log.ts";
import { consoleLogSink } from "./log-console.ts";

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

class LibraryUnavailable extends Schema.TaggedError<
  LibraryUnavailable,
  { readonly brand: unique symbol }
>()("LibraryUnavailable", { message: Schema.String, code: Schema.String }) {}

class ApiRefused extends Schema.TaggedError<
  ApiRefused,
  { readonly brand: unique symbol }
>()("ApiRefused", {
  message: Schema.String,
  status: Schema.Finite,
  details: Schema.Struct({
    endpoint: Schema.String,
    retryAfter: Schema.Finite,
    token: Schema.String,
  }),
}) {}

const unavailable = () =>
  LibraryUnavailable.make({
    message: "The Zotero database is locked",
    code: "SQLITE_BUSY",
  });

const written: unknown[][] = [];
let previous: LogOutputs;

beforeEach(() => {
  previous = currentLogOutputs();
  setLogOutputs({ level: "trace", sinks: [consoleLogSink] });
  for (const method of ["debug", "info", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      written.push(args);
    });
});

afterEach(() => {
  setLogOutputs(previous);
  vi.restoreAllMocks();
  written.length = 0;
});

const log = (effect: Effect.Effect<void>): unknown[] => {
  Effect.runSyncWith(logServices)(effect);
  return written.at(-1)!;
};

function pathsHoldingReferences(
  args: readonly unknown[],
  logged: readonly object[],
): string[] {
  const found: string[] = [];
  const visit = (value: unknown, at: string) => {
    if (typeof value === "function" || typeof value === "symbol") {
      found.push(at);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const prototype = Reflect.getPrototypeOf(value);
    if (
      logged.includes(value) ||
      (prototype !== Object.prototype && prototype !== Array.prototype)
    ) {
      found.push(at);
      return;
    }
    for (const [key, item] of Object.entries(value))
      visit(item, `${at}.${key}`);
  };
  args.forEach((arg, index) => visit(arg, `$${index}`));
  return found;
}

describe("consoleLogSink", () => {
  it("writes a failure in an Effect Cause as the name, message, code and stack of its error", () => {
    const error = unavailable();
    const args = log(
      Effect.logWarning("Citation lookup refresh failed", Cause.fail(error)),
    );

    expect(pathsHoldingReferences(args, [error])).toEqual([]);
    const { error: copied } = args.at(-1) as { error: Record<string, unknown> };
    expect(copied).toMatchObject({
      name: "LibraryUnavailable",
      message: "The Zotero database is locked",
      code: "SQLITE_BUSY",
    });
    expect(copied["stack"]).toContain("The Zotero database is locked");
  });

  it("writes a Cause in an annotation and an Error with its chain of causes as text", () => {
    const missing = Object.assign(
      new Error("ENOENT: no such file or directory, open 'extensions.json'"),
      { code: "ENOENT" },
    );
    const cause = Cause.die(
      new Error("Cannot read the add-on list", { cause: missing }),
    );
    const args = log(
      Effect.logDebug("Cannot read the Zotero add-on list").pipe(
        Effect.annotateLogs({
          error: cause,
          profileDir: "/profiles/abcd.default",
        }),
      ),
    );

    expect(pathsHoldingReferences(args, [cause, missing])).toEqual([]);
    expect(args.at(-1)).toMatchObject({
      error: {
        name: "Error",
        message: "Cannot read the add-on list",
        cause: {
          message: "ENOENT: no such file or directory, open 'extensions.json'",
          code: "ENOENT",
        },
      },
      profileDir: "/profiles/abcd.default",
    });
  });

  it("writes a tagged error in the details of a record as plain data", () => {
    const error = unavailable();
    const args = log(
      Effect.logWarning("The Library Tree could not read the Collections", {
        error,
      }),
    );

    expect(pathsHoldingReferences(args, [error])).toEqual([]);
    expect(args.at(-1)).toMatchObject({
      details: [
        {
          error: {
            name: "LibraryUnavailable",
            message: "The Zotero database is locked",
            code: "SQLITE_BUSY",
          },
        },
      ],
    });
  });

  it("writes an interpolated value as a copy that shares no object with it", () => {
    class Library {
      readonly name = "My Library";
      readonly items = [{ key: "ABCD2345" }];
      readonly refresh = () => undefined;
    }
    const library = new Library();
    const args = log(
      Effect.logInfo("Opened {library}").pipe(Effect.annotateLogs({ library })),
    );

    expect(
      pathsHoldingReferences(args, [library, library.items, library.items[0]!]),
    ).toEqual([]);
    expect(args).toContainEqual({
      name: "My Library",
      items: [{ key: "ABCD2345" }],
      refresh: "[Function refresh]",
    });
  });

  it("bounds what it writes and leaves out the values of credential fields", () => {
    let nested: Record<string, unknown> = { leaf: "end" };
    for (let depth = 0; depth < 40; depth++)
      nested = { nested, wide: Array.from({ length: 200 }, (_, i) => i) };
    const args = log(
      Effect.logError("The request failed").pipe(
        Effect.annotateLogs({
          body: "x".repeat(100_000),
          nested,
          headers: { Authorization: "Bearer abc.def" },
          accessToken: "tok_123",
        }),
      ),
    );

    const text = JSON.stringify(args);
    expect(text.length).toBeLessThan(20_000);
    expect(text).not.toContain("abc.def");
    expect(text).not.toContain("tok_123");
  });

  it("writes the own fields of an error, with the values of credential fields left out at each depth", () => {
    const refused = ApiRefused.make({
      message: "Forbidden",
      status: 403,
      details: { endpoint: "/users/1/items", retryAfter: 30, token: "tok_123" },
    });
    const noAccess = Object.assign(new Error("No access to the library"), {
      path: "/groups/2/items",
      reason: "forbidden",
      apiKey: "key_456",
    });
    const args = log(
      Effect.logError(
        "The Web API refused the request",
        Cause.fail(refused),
      ).pipe(Effect.annotateLogs({ noAccess })),
    );

    expect(pathsHoldingReferences(args, [refused, noAccess])).toEqual([]);
    expect(args.at(-1)).toMatchObject({
      error: {
        name: "ApiRefused",
        message: "Forbidden",
        status: 403,
        details: {
          endpoint: "/users/1/items",
          retryAfter: 30,
          token: "[redacted]",
        },
      },
      noAccess: {
        message: "No access to the library",
        path: "/groups/2/items",
        reason: "forbidden",
        apiKey: "[redacted]",
      },
    });
    const text = JSON.stringify(args);
    expect(text).not.toContain("tok_123");
    expect(text).not.toContain("key_456");
  });

  it("writes a record with a value it cannot read, with a marker in its place", () => {
    class Snapshot {
      toJSON(): never {
        throw new Error("The snapshot is gone");
      }
    }
    const { proxy: watched, revoke } = Proxy.revocable({}, {});
    revoke();
    const args = log(
      Effect.logWarning("Saved {item} from {snapshot}").pipe(
        Effect.annotateLogs({
          item: "ABCD2345",
          snapshot: new Snapshot(),
          watched,
        }),
      ),
    );

    expect(written).toHaveLength(1);
    expect(args).toContain("ABCD2345");
    expect(args.at(-1)).toEqual({
      item: "ABCD2345",
      snapshot: "[unreadable]",
      watched: "[unreadable]",
    });
  });

  it("lets an error it wrote be collected while the console keeps its arguments", async () => {
    const logged = ((): WeakRef<object> => {
      const error = unavailable();
      log(
        Effect.logWarning("Citation lookup refresh failed", Cause.fail(error)),
      );
      return new WeakRef(error);
    })();

    expect(written).toHaveLength(1);
    await expect
      .poll(() => {
        collectGarbage();
        return logged.deref() === undefined;
      })
      .toBe(true);
  });
});
