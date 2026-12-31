import { Effect, Layer } from "effect";

import type {
  CliCommandHandler,
  CliHost,
} from "@zotlit/obsidian-kit/cli-command.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  INVALID_ARGUMENT_HINT,
  createCliDiagnostics,
} from "@zotlit/obsidian-kit/worker/cli-diagnostic.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  catchRejection,
  decodeCliParams,
  noCliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";

import { LibraryScope } from "./service.ts";

export const CONTRACT_VERSION = 1;

export const LIBRARY_SCOPE_COMMAND = "zotlit:library-scope" as const;
export const LIBRARY_SCOPE_GUIDE_COMMAND =
  "zotlit:library-scope-guide" as const;

type LibraryScopeCommand =
  | typeof LIBRARY_SCOPE_COMMAND
  | typeof LIBRARY_SCOPE_GUIDE_COMMAND;

const DIAGNOSTIC_HINTS = {
  INVALID_SELECTOR: INVALID_ARGUMENT_HINT,
  DATABASE_UNREADABLE:
    "Run the command again once the connected Zotero source is readable.",
} as const satisfies Record<string, string>;

type DiagnosticCode = keyof typeof DIAGNOSTIC_HINTS;

interface Diagnostic {
  code: DiagnosticCode;
  message: string;
  hint: string;
  details?: { parameter: string };
}

const { diagnostic, rejectionDiagnostic } = createCliDiagnostics<
  typeof DIAGNOSTIC_HINTS,
  Diagnostic["details"]
>(DIAGNOSTIC_HINTS, "INVALID_SELECTOR");

function envelope(command: LibraryScopeCommand, tail: object): string {
  return JSON.stringify({
    contractVersion: CONTRACT_VERSION,
    command,
    ...tail,
  });
}

interface LibraryScopeCliDeps {
  libraryScope: Pick<LibraryScope["Service"], "current" | "settled">;
}

export const layerLibraryScopeCli: Layer.Layer<
  never,
  never,
  PluginHost | LibraryScope
> = __DEV__
  ? Layer.effectDiscard(
      Effect.gen(function* () {
        const pluginHost = yield* PluginHost;
        registerLibraryScopeCli(pluginHost, {
          libraryScope: yield* LibraryScope,
        });
      }),
    )
  : Layer.empty;

export function registerLibraryScopeCli(
  host: CliHost,
  deps: LibraryScopeCliDeps,
): void {
  host.registerCliCommand(LIBRARY_SCOPE_COMMAND, {
    description:
      "Report the resolved Library Scope: mode, available Libraries, and unavailable selectors",
    flags: null,
    handler: createLibraryScopeHandler(deps),
  });
  host.registerCliCommand(LIBRARY_SCOPE_GUIDE_COMMAND, {
    description: "Print the zotlit:library-scope CLI guide",
    flags: null,
    handler: guideHandler,
  });
}

function createLibraryScopeHandler(
  deps: LibraryScopeCliDeps,
): CliCommandHandler {
  return Effect.fn("LibraryScopeCli.report")(function* (params: CliInput) {
    yield* decodeCliParams(params, noCliParams, {
      command: LIBRARY_SCOPE_COMMAND,
    });

    yield* deps.libraryScope.settled;
    const current = yield* deps.libraryScope.current;
    if (current === null) {
      return envelope(LIBRARY_SCOPE_COMMAND, {
        ok: false,
        diagnostic: diagnostic(
          "DATABASE_UNREADABLE",
          "The connected Zotero source is not currently readable.",
        ),
      });
    }

    return envelope(LIBRARY_SCOPE_COMMAND, {
      ok: true,
      mode: current.mode,
      invalid: current.invalid,
      available: current.available.map(({ selector, name }) => ({
        selector,
        name,
      })),
      unavailable: current.unavailable,
    });
  }, answerRejection(LIBRARY_SCOPE_COMMAND));
}

const guideHandler: CliCommandHandler = (params) =>
  decodeCliParams(params, noCliParams, {
    command: LIBRARY_SCOPE_GUIDE_COMMAND,
  }).pipe(
    Effect.as(renderGuide()),
    answerRejection(LIBRARY_SCOPE_GUIDE_COMMAND),
  );

const answerRejection = (command: LibraryScopeCommand) =>
  catchRejection((rejected) => invalidRequest(command, rejected));

function invalidRequest(
  command: LibraryScopeCommand,
  rejected: CliRejection,
): string {
  return envelope(command, {
    ok: false,
    diagnostic: rejectionDiagnostic(rejected),
  });
}

function renderGuide(): string {
  return [
    "zotlit:library-scope",
    "",
    "Reports the resolved Library Scope: which Zotero Libraries ZotLit reads",
    "Items from. Read-only, no parameters.",
    "",
    "Response:",
    "  { contractVersion, command, ok, ... }. contractVersion versions the",
    "  library-scope commands alone; every other zotlit:* namespace versions",
    "  its own CLI Contract independently.",
    "",
    "  ok: true",
    '    mode: "all" | "selected"',
    "    invalid: whether the saved value failed validation, so the report",
    "      describes the runtime My Library fallback rather than the saved value",
    "    available: Libraries the connected Zotero source holds that are in",
    "      scope, each { selector, name }",
    "    unavailable: selected selectors the connected source holds no",
    "      Library for",
    "  ok: false",
    "    diagnostic: { code, message, hint, details? }",
    "      DATABASE_UNREADABLE: the connected Zotero source cannot be read",
    "        right now; retry once it is.",
    "      INVALID_SELECTOR: an unrecognized parameter was passed; this",
    "        command and zotlit:library-scope-guide both take none.",
    "",
    "zotlit:library-scope-guide",
    "",
    "Prints this page. Read-only, no parameters.",
  ].join("\n");
}
