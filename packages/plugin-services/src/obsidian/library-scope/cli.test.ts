import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { ResolvedLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { LIBRARY_SCOPE_COMMAND, registerLibraryScopeCli } from "./cli.ts";

function setup(current: ResolvedLibraryScope | null) {
  const { host, command } = fakeCliHost();
  registerLibraryScopeCli(host, {
    libraryScope: { current: Effect.succeed(current), settled: Effect.void },
  });
  return { handler: command(LIBRARY_SCOPE_COMMAND).handler };
}

describe("Library Scope CLI registration", () => {
  it.effect(
    "reports a selected-scope resolution with available and unavailable selectors",
    () =>
      Effect.gen(function* () {
        const { handler } = setup({
          mode: "selected",
          invalid: false,
          available: [
            { selector: { type: "personal" }, libraryID: 1, name: null },
            {
              selector: { type: "group", groupID: 5 },
              libraryID: 7,
              name: "Lab Group",
            },
          ],
          unavailable: [{ type: "group", groupID: 9 }],
        });

        const handlerResult = yield* handler(cliInput({}));
        expect(JSON.parse(handlerResult)).toEqual({
          contractVersion: 1,
          command: LIBRARY_SCOPE_COMMAND,
          ok: true,
          mode: "selected",
          invalid: false,
          available: [
            { selector: { type: "personal" }, libraryID: 1, name: null },
            {
              selector: { type: "group", groupID: 5 },
              libraryID: 7,
              name: "Lab Group",
            },
          ],
          unavailable: [{ type: "group", groupID: 9 }],
        });
      }),
  );

  it.effect(
    "reports invalid: true when the saved value failed validation",
    () =>
      Effect.gen(function* () {
        const { handler } = setup({
          mode: "selected",
          invalid: true,
          available: [
            { selector: { type: "personal" }, libraryID: 1, name: null },
          ],
          unavailable: [],
        });

        const handlerResult = yield* handler(cliInput({}));
        const output: unknown = JSON.parse(handlerResult);
        expect(output).toMatchObject({ ok: true, invalid: true });
      }),
  );

  it.effect("reports the database as unreadable when current is null", () =>
    Effect.gen(function* () {
      const { handler } = setup(null);

      const handlerResult = yield* handler(cliInput({}));
      expect(JSON.parse(handlerResult)).toEqual({
        contractVersion: 1,
        command: LIBRARY_SCOPE_COMMAND,
        ok: false,
        diagnostic: {
          code: "DATABASE_UNREADABLE",
          message: "The connected Zotero source is not currently readable.",
          hint: "Run the command again once the connected Zotero source is readable.",
        },
      });
    }),
  );

  it.effect("rejects an unknown parameter before reading the database", () =>
    Effect.gen(function* () {
      const { handler } = setup({
        mode: "all",
        invalid: false,
        available: [],
        unavailable: [],
      });

      const handlerResult = yield* handler(cliInput({ bogus: "1" }));
      const output: unknown = JSON.parse(handlerResult);
      expect(output).toMatchObject({
        contractVersion: 1,
        command: LIBRARY_SCOPE_COMMAND,
        ok: false,
        diagnostic: {
          code: "INVALID_SELECTOR",
          details: { parameter: "bogus" },
        },
      });
    }),
  );
});
