import { Effect, Schema, SchemaAST, SchemaGetter } from "effect";
import { describe, expect, it } from "vitest";

import * as protocol from "./index.ts";

const bodies = {
  "GET /literature-notes answer": protocol.noteStatusResponseSchema,
  "POST /notify": protocol.notifyEventSchema,
  "POST /zotlit/files/download": protocol.fileDownloadRequestSchema,
  "POST /zotlit/files/download answer": protocol.fileDownloadResponseSchema,
  "POST /zotlit/paper-details/complete":
    protocol.completePaperDetailsRequestSchema,
  "POST /zotlit/paper-details/complete answer":
    protocol.completePaperDetailsResponseSchema,
  "POST /zotlit/paper-details/undo": protocol.undoPaperDetailsRequestSchema,
  "POST /zotlit/paper-details/undo answer":
    protocol.undoPaperDetailsResponseSchema,
  "PUT /literature-notes": protocol.batchUpdateRequestSchema,
  "PUT /zotero-notes": protocol.importNotesRequestSchema,
};

// The Companion shows its general message when it cannot read this body, so no
// change of the body breaks a peer.
const readWithFallback: readonly Schema.Top[] = [
  protocol.sourceMismatchResponseSchema,
];

const headers = {
  [protocol.PROTOCOL_VERSION_HEADER]: "required",
  [protocol.SOURCE_ID_HEADER]: "required",
} satisfies Record<string, "required" | "optional">;

type Wire =
  | { type: string }
  | { fields: Record<string, Field>; checks?: string }
  | { items: Wire; checks?: string }
  | { oneOf: Record<string, Wire>; checks?: string };
type Field = Wire & { optional?: true; whenAbsent?: unknown };

const checkNames = (
  checks: readonly SchemaAST.Check<never>[] | undefined,
): string[] =>
  (checks ?? []).flatMap((check) => {
    const known = check.annotations?.representation;
    if (!known && check._tag === "FilterGroup") return checkNames(check.checks);
    if (!known)
      throw new Error(
        "http-surface.json cannot show a custom check (Schema.makeFilter) of an HTTP body. Use a check that Effect names, such as Schema.isPattern.",
      );
    const name = known.id.split("/").at(-1)!;
    // JSON has finite numbers only.
    if (name === "isFinite") return [];
    return [
      known.payload == null ? name : `${name} ${JSON.stringify(known.payload)}`,
    ];
  });

const ownChecks = (ast: SchemaAST.AST) => {
  const names = checkNames(ast.checks).sort();
  return names.length > 0 ? { checks: names.join(", ") } : {};
};

const alternatives = (ast: SchemaAST.AST): SchemaAST.AST[] =>
  SchemaAST.isUnion(ast) && !ast.checks
    ? ast.types.flatMap(alternatives)
    : SchemaAST.isUndefined(ast)
      ? []
      : [ast];

const sorted = <T>(entries: (readonly [string, T])[]): Record<string, T> =>
  Object.fromEntries(entries.toSorted(([a], [b]) => (a < b ? -1 : 1)));

function wireOf(ast: SchemaAST.AST): Wire {
  if (SchemaAST.isUnion(ast)) {
    const members = ast.types.flatMap(alternatives);
    if (members.length === 1 && !ast.checks) return wireOf(members[0]!);
    const scalars = members
      .map(wireOf)
      .flatMap((wire) => ("type" in wire ? [wire.type] : []));
    if (scalars.length === members.length && !ast.checks)
      return { type: scalars.sort().join(" | ") };
    const named = members.map(
      (member) => [nameOf(member), wireOf(member)] as const,
    );
    if (new Set(named.map(([name]) => name)).size < named.length)
      throw new Error(
        "Give each member of an HTTP union its own literal field",
      );
    return { oneOf: sorted(named), ...ownChecks(ast) };
  }
  if (SchemaAST.isObjects(ast) && ast.indexSignatures.length === 0)
    return {
      fields: sorted(
        ast.propertySignatures.map(({ name, type }) => [
          String(name),
          {
            ...wireOf(type),
            ...(SchemaAST.isOptional(type) ? { optional: true as const } : {}),
          },
        ]),
      ),
      ...ownChecks(ast),
    };
  if (
    SchemaAST.isArrays(ast) &&
    ast.elements.length === 0 &&
    ast.rest.length === 1
  )
    return { items: wireOf(ast.rest[0]!), ...ownChecks(ast) };
  if (SchemaAST.isLiteral(ast)) return { type: JSON.stringify(ast.literal) };
  if (
    SchemaAST.isString(ast) ||
    SchemaAST.isNumber(ast) ||
    SchemaAST.isBoolean(ast) ||
    SchemaAST.isNull(ast)
  )
    return {
      type: [ast._tag.toLowerCase(), ...checkNames(ast.checks).sort()].join(
        " ",
      ),
    };
  throw new Error(`wireOf has no wire form for ${ast._tag}: add it`);
}

function nameOf(ast: SchemaAST.AST): string {
  if (!SchemaAST.isObjects(ast)) return ast._tag.toLowerCase();
  return (
    ast.propertySignatures
      .flatMap(({ type }) =>
        SchemaAST.isLiteral(type) && !SchemaAST.isOptional(type)
          ? [String(type.literal)]
          : [],
      )
      .join(" ") || "object"
  );
}

/** The parts of a schema, and each stage that a transformation reads from. */
function childrenOf(ast: SchemaAST.AST): SchemaAST.AST[] {
  const parts = SchemaAST.isObjects(ast)
    ? ast.propertySignatures.map(({ type }) => type)
    : SchemaAST.isArrays(ast)
      ? [...ast.elements, ...ast.rest]
      : SchemaAST.isUnion(ast)
        ? ast.types
        : [];
  return [...parts, ...(ast.encoding ?? []).map(({ to }) => to)];
}

const allChecks = (ast: SchemaAST.AST): string[] => [
  ...checkNames(ast.checks),
  ...childrenOf(ast).flatMap(allChecks),
];

/** The checks that the wire side of the same field does not have. */
function hiddenChecks(ast: SchemaAST.AST): string[] {
  const wire = allChecks(SchemaAST.toEncoded(ast));
  return [
    ...allChecks(ast).filter((name) => !wire.includes(name)),
    ...childrenOf(ast).flatMap(hiddenChecks),
  ];
}

const examples = [1, true, null, "ABCD2345", "V1StGXR8Z5jd"];

/** A message with the required fields only. */
function leastMessage(ast: SchemaAST.AST): unknown {
  if (SchemaAST.isObjects(ast))
    return Object.fromEntries(
      ast.propertySignatures
        .filter(({ type }) => !SchemaAST.isOptional(type))
        .map(({ name, type }) => [name, leastMessage(type)]),
    );
  const fits = Schema.is(Schema.make<Schema.Top>(ast));
  if (SchemaAST.isArrays(ast)) {
    const list = [leastMessage(ast.rest[0]!)];
    if (fits(list)) return list;
    throw new Error(
      `Make leastMessage in http-surface.test.ts give a list that fits: ${JSON.stringify(wireOf(ast))}`,
    );
  }
  if (SchemaAST.isUnion(ast)) return leastMessage(alternatives(ast)[0]!);
  if (SchemaAST.isLiteral(ast)) return ast.literal;
  const example = examples.find(fits);
  if (example === undefined)
    throw new Error(
      `Add a value to examples in http-surface.test.ts that fits: ${JSON.stringify(wireOf(ast))}`,
    );
  return example;
}

function addDefaults(wire: Wire, read: unknown): void {
  if ("items" in wire) addDefaults(wire.items, (read as unknown[])[0]);
  if (!("fields" in wire)) return;
  for (const [name, field] of Object.entries(wire.fields)) {
    const value = (read as Record<string, unknown>)[name];
    if (!field.optional) addDefaults(field, value);
    else if (value !== undefined) field.whenAbsent = value;
  }
}

function bodySurface(schema: (typeof bodies)[keyof typeof bodies]): Wire {
  const codec: Schema.Codec<unknown, unknown> = schema;
  const encoded = SchemaAST.toEncoded(schema.ast);
  const wire = wireOf(encoded);
  for (const message of alternatives(encoded))
    addDefaults(
      "oneOf" in wire ? wire.oneOf[nameOf(message)]! : wire,
      Schema.encodeSync(codec)(
        Schema.decodeUnknownSync(codec)(leastMessage(message)),
      ),
    );
  return wire;
}

describe("http-surface.json", () => {
  it("holds the HTTP bodies and headers of this PROTOCOL_VERSION", async () => {
    const surface = {
      version: protocol.PROTOCOL_VERSION,
      headers: sorted(Object.entries(headers)),
      bodies: sorted(
        Object.entries(bodies).map(([route, schema]) => [
          route,
          bodySurface(schema),
        ]),
      ),
    };
    await expect(`${JSON.stringify(surface, null, 2)}\n`).toMatchFileSnapshot(
      "./http-surface.json",
    );
  });

  it.each(
    Object.entries<unknown>(protocol).flatMap(([name, value]) =>
      Schema.isSchema(value) ? [{ name, schema: value }] : [],
    ),
  )("covers the exported schema $name", ({ name, schema }) => {
    expect(
      [...Object.values<Schema.Top>(bodies), ...readWithFallback].includes(
        schema,
      ),
      `Add ${name} to bodies under its route, so pnpm lint compares it with the last release.`,
    ).toBe(true);
  });

  it.each(
    Object.entries<unknown>(protocol).flatMap(([name, value]) =>
      typeof value === "string" &&
      (name.endsWith("_HEADER") || /^x-/i.test(value))
        ? [{ name, value }]
        : [],
    ),
  )("covers the exported header $name", ({ name, value }) => {
    expect(
      Object.keys(headers),
      `Add ${name} to headers: "required" when the plugin refuses a request without it.`,
    ).toContain(value);
  });

  it.each(Object.entries(bodies))(
    "shows each check of %s on the wire side",
    (_route, { ast }) => {
      expect(
        [...new Set(hiddenChecks(ast))],
        "A check after a transformation is not in http-surface.json. Put it on the schema before decodeTo.",
      ).toEqual([]);
    },
  );

  const list = Schema.Array(Schema.Int);
  const limited = list.check(Schema.isMinLength(1));
  const copy = {
    decode: SchemaGetter.transform((ids: readonly number[]) => ids),
    encode: SchemaGetter.transform((ids: readonly number[]) => ids),
  };

  it.each([
    [
      "after a transformation, when another field shows the same check",
      list.pipe(Schema.decodeTo(limited, copy)),
    ],
    [
      "between two transformations",
      list.pipe(Schema.decodeTo(limited, copy), Schema.decodeTo(list, copy)),
    ],
  ])("finds a check %s", (_place, pages) => {
    expect(
      hiddenChecks(Schema.Struct({ items: limited, pages }).ast),
    ).toContain('isMinLength {"minLength":1}');
  });

  it("accepts a check on the wire side, with a default or a transformation after it", () => {
    const { ast } = Schema.Struct({
      items: limited.pipe(Schema.decodeTo(list, copy)),
      pages: limited.pipe(Schema.withDecodingDefault(Effect.succeed([1]))),
    });
    expect(hiddenChecks(ast)).toEqual([]);
  });
});
