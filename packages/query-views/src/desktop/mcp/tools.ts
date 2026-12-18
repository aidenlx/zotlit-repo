import type { QueryRuns } from "#desktop/item-query/cli.ts";
import type { QueryCliCommand } from "#worker/item-query/contract.ts";
import { Cause, Effect, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";

import type { CliCommandHandler } from "@zotlit/obsidian-kit/cli-command.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";

import { guideHandler } from "#desktop/item-query/cli.ts";
import {
  diagnostic,
  failure,
  QUERY_COMMAND,
  QUERY_VALUES_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
} from "#worker/item-query/contract.ts";
import { queryFlags, queryValuesFlags } from "#worker/item-query/flags.ts";

const optional = (flag: { description: string }) =>
  Schema.optionalKey(Schema.String.annotate({ description: flag.description }));
const limit = Schema.optionalKey(
  Schema.Union([
    Schema.String,
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    ),
  ]).annotate({ description: queryFlags.limit.description }),
);
const from = optional(queryFlags.from);
const library = optional(queryFlags.library);

// Allow only inline reads. Never forward arbitrary CLI parameters (especially output).
const failed = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ ok: Schema.Literal(false) })),
);
function readTool({
  name,
  title,
  description,
  fields,
  command,
  run,
}: {
  name: string;
  title: string;
  description: string;
  fields: Record<string, typeof limit | typeof from | typeof Schema.String>;
  command: QueryCliCommand;
  run: CliCommandHandler;
}) {
  const schema = Schema.Struct(fields);
  const decode = Schema.decodeUnknownOption(schema, {
    onExcessProperty: "error",
  });
  const tool = McpSchema.Tool.make({
    name,
    title,
    description,
    inputSchema: Schema.toJsonSchemaDocument(schema, {
      onExcessProperty: "error",
    }).schema,
    annotations: {
      title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  });
  return {
    tool,
    call: Effect.fn("LocalMcp.call")(function* (
      payload: Readonly<Record<string, unknown>>,
    ) {
      const args = decode(payload);
      if (args._tag === "None")
        return failure(
          command,
          diagnostic(
            "invalid-argument",
            "Check the argument names and types in tools/list.",
          ),
        );
      const input = cliInput(
        Object.fromEntries(
          Object.entries(args.value).map(([key, value]) => [
            key,
            String(value),
          ]),
        ),
      );
      return yield* run(input).pipe(
        Effect.timeout("25 seconds"),
        Effect.catch((error) =>
          Effect.succeed(
            failure(
              command,
              diagnostic(
                "database-error",
                Cause.isTimeoutError(error)
                  ? "The query exceeded 25 seconds."
                  : "The query could not be completed.",
              ),
            ),
          ),
        ),
      );
    }),
  };
}

export function queryTools(
  runs: Pick<QueryRuns, "query" | "schema" | "values">,
) {
  const tools = [
    readTool({
      name: "zotlit_query",
      title: "Search the Zotero library",
      description:
        "Search the Zotero library of the user with ZotLit Query: items, attachments or annotations, with a search string, a filter, the fields to return, formulas, a sort, a group and a limit. The answer is the JSON answer of ZotLit Query: when no limit is given, at most 100 rows, or at most 100 rows in each group with group. An answer over 1 MiB is refused: for a large answer, ask a narrower query (a filter, fewer fields or a limit). Read zotlit_query_guide first for the filter language and the fields.",
      fields: {
        from,
        search: optional(queryFlags.search),
        filter: optional(queryFlags.filter),
        fields: optional(queryFlags.fields),
        formulas: optional(queryFlags.formulas),
        sort: optional(queryFlags.sort),
        group: optional(queryFlags.group),
        limit,
        library,
      },
      command: QUERY_COMMAND,
      run: runs.query,
    }),
    readTool({
      name: "zotlit_query_values",
      title: "List collections or tags",
      description:
        "List the exact collection paths or tag names of the Zotero libraries of the user, to write a correct filter.",
      fields: {
        kind: Schema.String.annotate({
          description: queryValuesFlags.kind.description,
        }),
        library,
        match: optional(queryValuesFlags.match),
        limit,
      },
      command: QUERY_VALUES_COMMAND,
      run: runs.values,
    }),
    readTool({
      name: "zotlit_query_schema",
      title: "List the query fields",
      description:
        "List the fields of each dataset of ZotLit Query and the defaults of zotlit_query.",
      fields: { from },
      command: QUERY_SCHEMA_COMMAND,
      run: runs.schema,
    }),
    readTool({
      name: "zotlit_query_guide",
      title: "Read the ZotLit Query guide",
      description:
        "Read the guide to ZotLit Query: the datasets, the filter language, the fields, sort, group and the answer. Give a topic to read one part.",
      fields: {
        topic: optional({
          description: "Guide topic, such as filter or fields",
        }),
      },
      command: QUERY_GUIDE_COMMAND,
      run: guideHandler,
    }),
  ];
  const byName = new Map(tools.map((entry) => [entry.tool.name, entry]));
  return McpServer.toolSource({
    list: Effect.succeed(tools.map((entry) => entry.tool)),
    owns: (name) => byName.has(name),
    call: Effect.fn("LocalMcp.answer")(function* (
      name: string,
      payload: Readonly<Record<string, unknown>>,
    ) {
      const entry = byName.get(name);
      if (!entry) return yield* new Cause.NoSuchElementError();
      const text = yield* entry.call(payload);
      const isError = text.startsWith("{") && failed(text)._tag === "Some";
      return McpSchema.CallToolResult.make({
        content: [{ type: "text", text }],
        isError,
      });
    }),
  });
}
