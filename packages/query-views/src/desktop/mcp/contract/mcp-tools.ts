// Copied from packages/contract/src of ZotLit Cloud at 3c1518d3 (MIT). Import
// @zotlit/cloud-contract/mcp and delete this folder when the package exports it.
import { Cause, Clock, Effect, Result, Schema } from "effect";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

interface ToolArgument {
  readonly schema: Schema.Codec<string | number>;
  readonly expected: string;
  readonly description: string;
  readonly required?: true;
}

const text = (description: string, required?: true): ToolArgument => ({
  schema: Schema.String,
  expected: "text",
  description,
  ...(required === undefined ? {} : { required }),
});

const library = text(
  "The libraries to read: personal (My Library, the default), group:<groupID>, a comma list of these, or all.",
);
const limit: ToolArgument = {
  schema: Schema.Union([
    Schema.String,
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    ),
  ]),
  expected: `text, or a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`,
  description:
    "The largest number of rows, or all. With group, the limit is for each group. The default is 100.",
};
const from = text(
  "The dataset: items (the default), attachments or annotations.",
);

const tool = <const Name extends string, const Command extends string>(
  name: Name,
  {
    command,
    title,
    description,
    args,
  }: {
    readonly command: Command;
    readonly title: string;
    readonly description: string;
    readonly args: Readonly<Record<string, ToolArgument>>;
  },
) => {
  const parameters = Schema.Struct(
    Object.fromEntries(
      Object.entries(args).map(([key, { schema, description, required }]) => {
        const described = schema.annotate({ description });
        return [
          key,
          required === undefined ? Schema.optionalKey(described) : described,
        ];
      }),
    ),
  );
  return Object.assign(
    Tool.make(name, {
      description,
      parameters,
      success: McpSchema.CallToolResult,
    }),
    { command, title, args: new Map(Object.entries(args)) },
  );
};

export interface McpHost {
  readonly name: string;
  readonly instructions: string;
  readonly wordSearch: "index" | "none";
}

const searchDescription = (wordSearch: McpHost["wordSearch"]) =>
  [
    "A search string of conditions, such as tag:figure year:2015..2019 or author:Meadows, with the keys tag:, author:, year:, type:, collection: and color:.",
    wordSearch === "index"
      ? "Use a word or a quoted phrase to search the index."
      : 'The cloud copy has no search index yet, so a word or a quoted phrase finds no row and the answer gives the warning search-incomplete: to find a word, use filter, such as title.contains("visualization").',
    "Read zotlit_query_guide with topic=search for the keys.",
  ].join(" ");

export const toolsOf = (wordSearch: McpHost["wordSearch"]) =>
  Toolkit.make(
    tool("zotlit_query", {
      command: "query",
      title: "Search the Zotero library",
      description:
        "Search the Zotero library of the user with ZotLit Query: items, attachments or annotations, with a search string, a filter, the fields to return, formulas, a sort, a group and a limit. The answer is the JSON answer of ZotLit Query: when no limit is given, at most 100 rows, or at most 100 rows in each group with group. An answer over 1 MiB is refused: for a large answer, ask a narrower query (a filter, fewer fields or a limit). Read zotlit_query_guide first for the filter language and the fields.",
      args: {
        from,
        search: text(searchDescription(wordSearch)),
        filter: text(
          'A ZotLit Query filter expression, such as tags.contains("to-read").',
        ),
        fields: text(
          "The fields of each row, as a comma list, such as title,date.year,creators[0].fullName.",
        ),
        formulas: text(
          'Named expressions as a JSON object, such as {"year":"date.year"}; give formula.<name> in fields, filter or sort to use one.',
        ),
        sort: text(
          "The sort, as a comma list of fields; -field sorts in descending order.",
        ),
        group: text(
          "A field to group the rows by, such as itemType or tags[].name.",
        ),
        limit,
        library,
      },
    }),
    tool("zotlit_query_values", {
      command: "values",
      title: "List collections or tags",
      description:
        "List the exact collection paths or tag names of the Zotero libraries of the user, to write a correct filter.",
      args: {
        kind: text("collections or tags.", true),
        library,
        match: text("Return only the values that contain this text."),
        limit,
      },
    }),
    tool("zotlit_query_schema", {
      command: "schema",
      title: "List the query fields",
      description:
        "List the fields of each dataset of ZotLit Query and the defaults of zotlit_query.",
      args: { from },
    }),
    tool("zotlit_query_guide", {
      command: "guide",
      title: "Read the ZotLit Query guide",
      description:
        "Read the guide to ZotLit Query: the datasets, the filter language, the fields, sort, group and the answer. Give a topic to read one part.",
      args: {
        topic: text(
          "One topic of the guide, such as filter or fields. The guide names its topics.",
        ),
      },
    }),
  ).tools;

type Tools = ReturnType<typeof toolsOf>;
export type ToolName = keyof Tools;

export const CLI_ONLY = {
  commands: ["cancel"],
  arguments: [
    "vault",
    "output",
    "format",
    "id",
    "this-item",
    "this-attachment",
  ],
} as const;

export const serverInstructions = (introduction: string) =>
  [
    `${introduction} The tools only read the library.`,
    `Read zotlit_query_guide before the first query. The guide shows commands of the ZotLit command line, such as obsidian zotlit:query filter=... fields=...: give the same name=value pairs as the arguments of zotlit_query. The arguments ${CLI_ONLY.arguments.join(", ")}, and the ${CLI_ONLY.commands.join(", ")} command, do not apply here.`,
    "Use zotlit_query_values to get the exact collection paths and tag names before a filter on them.",
    "A query reads the personal library (My Library) when it has no library argument. library=all reads the group libraries too.",
  ].join("\n\n");

export const argumentsOf = (
  { name, args: known }: Tools[ToolName],
  payload: Readonly<Record<string, unknown>>,
):
  | { readonly args: Readonly<Record<string, string>> }
  | { readonly problem: string } => {
  const names = [...known.keys()].join(", ");
  const args = new Map<string, string>();
  for (const [key, value] of Object.entries(payload)) {
    const argument = known.get(key);
    if (argument === undefined)
      return {
        problem: `${name} has no argument ${key}. Its arguments are ${names}.`,
      };
    const decoded = Schema.decodeUnknownResult(argument.schema)(value);
    if (Result.isFailure(decoded))
      return {
        problem: `The argument ${key} of ${name} must be ${argument.expected}, not ${value === null ? "null" : typeof value}. Leave an argument out to use its default.`,
      };
    args.set(key, String(decoded.success));
  }
  const missing = [...known].find(
    ([key, { required }]) => required === true && !args.has(key),
  );
  if (missing !== undefined)
    return {
      problem: `${name} needs the argument ${missing[0]}: ${missing[1].description}`,
    };
  return { args: Object.fromEntries(args) };
};

export interface ToolAnswer {
  readonly isError: boolean;
  readonly texts: readonly [string, ...string[]];
}

export interface ToolHandlers<R> {
  readonly call: (
    name: ToolName,
    args: Readonly<Record<string, string>>,
    started: number,
  ) => Effect.Effect<ToolAnswer, never, R>;
  readonly invalidArguments?: (
    name: ToolName,
    answer: ToolAnswer,
    started: number,
  ) => Effect.Effect<void, never, R>;
}

const toolList = (tools: Tools) =>
  Object.values(tools).map((tool) =>
    McpSchema.Tool.make({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: Schema.toJsonSchemaDocument(tool.parametersSchema, {
        onExcessProperty: "error",
      }).schema,
      annotations: {
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    }),
  );

export const toolSource = <R>(tools: Tools, handlers: ToolHandlers<R>) => {
  const isToolName = (name: string): name is ToolName =>
    Object.hasOwn(tools, name);
  return McpServer.toolSource({
    list: Effect.succeed(toolList(tools)),
    owns: isToolName,
    call: Effect.fnUntraced(function* (name, payload) {
      if (!isToolName(name)) return yield* new Cause.NoSuchElementError();
      const started = yield* Clock.currentTimeMillis;
      const decoded = argumentsOf(tools[name], payload);
      let result: ToolAnswer;
      if ("problem" in decoded) {
        result = { isError: true, texts: [decoded.problem] };
        if (handlers.invalidArguments)
          yield* handlers.invalidArguments(name, result, started);
      } else {
        result = yield* handlers.call(name, decoded.args, started);
      }
      return McpSchema.CallToolResult.make({
        isError: result.isError,
        content: result.texts.map((text) => ({ type: "text", text })),
      });
    }),
  });
};
