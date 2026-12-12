import { regex } from "@zotlit/config/regex";
import type { Schema } from "effect";
import { Context, SchemaAST } from "effect";
import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { HttpApi } from "effect/http-api";

import { API_PREFIX, RetryClass } from "./conventions.ts";
import { ClientVersion } from "./middleware.ts";
import { ERROR_CODES, RequestProblems, problemType } from "./problems.ts";

export const SINGLETONS = [
  "account",
  "plan",
  "library",
  "zotero_connection",
] as const;

export type Rule =
  | "path"
  | "method"
  | "success"
  | "list-query"
  | "snake-case"
  | "open-enum"
  | "time"
  | "error-code"
  | "retry-class"
  | "shared-middleware";

export interface Violation {
  readonly rule: Rule;
  readonly endpoint: string;
  readonly message: string;
}

const NOUN = "[a-z]+(?:_[a-z]+)*s";
const COLLECTION = regex(`^${API_PREFIX}/${NOUN}$`);
const ITEM = regex(`^${API_PREFIX}/${NOUN}/:id$`);
const SNAKE_CASE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const TIME_KEY = /^(?:created|[a-z0-9_]+_at)$/;

const singletonOf = (path: string) =>
  SINGLETONS.find((name) => path === `${API_PREFIX}/${name}`);

const shapeOf = (path: string) =>
  ITEM.test(path)
    ? "item"
    : COLLECTION.test(path)
      ? "collection"
      : singletonOf(path) === undefined
        ? undefined
        : "singleton";

const METHOD_TABLE = {
  collection: ["GET", "POST"],
  item: ["GET", "PATCH", "DELETE"],
  singleton: ["GET", "PATCH"],
} as const;

type AST = SchemaAST.AST;

const MOMENTS = new Set([
  "effect/schema/Date",
  "effect/schema/DateTimeUtc",
  "effect/schema/DateTimeZoned",
]);

const isMoment = (ast: AST) => {
  const representation = SchemaAST.resolveAt<{ readonly id: string }>(
    "representation",
  )(SchemaAST.toType(ast));
  return representation !== undefined && MOMENTS.has(representation.id);
};

const leavesOf = (ast: AST): AST[] =>
  ast._tag === "Union" ? ast.types.flatMap(leavesOf) : [ast];

const holdsMoment = (ast: AST) => {
  const leaves = leavesOf(ast).filter((leaf) => leaf._tag !== "Null");
  return leaves.length > 0 && leaves.every(isMoment);
};

const isTimestamp = (ast: AST) =>
  SchemaAST.resolveIdentifier(SchemaAST.toEncoded(ast)) === "Timestamp";

const closedValueCount = (ast: AST): number | undefined => {
  switch (ast._tag) {
    case "Literal":
      return 1;
    case "Enum":
      return ast.enums.length;
    case "Union":
      return ast.types
        .filter((member) => member._tag !== "Null")
        .reduce<number | undefined>((total, member) => {
          const count = closedValueCount(member);
          return total === undefined || count === undefined
            ? undefined
            : total + count;
        }, 0);
    case "TemplateLiteral":
      return ast.parts.reduce<number | undefined>((total, part) => {
        const count = closedValueCount(part);
        return total === undefined || count === undefined
          ? undefined
          : total * count;
      }, 1);
    default:
      return undefined;
  }
};

const isClosedEnum = (ast: AST) => (closedValueCount(ast) ?? 0) > 1;

interface Position {
  readonly key: string | undefined;
  readonly inUnion: boolean;
}

const UNKEYED: Position = { key: undefined, inUnion: false };

function walk(
  root: AST,
  visit: {
    readonly key?: (key: string, value: AST) => void;
    readonly node?: (node: AST, position: Position) => void;
  },
) {
  const expanded = new Set<AST>();
  const go = (ast: AST, position: Position): void => {
    visit.node?.(ast, position);
    switch (ast._tag) {
      case "Objects":
        for (const property of ast.propertySignatures) {
          const key = String(property.name);
          visit.key?.(key, property.type);
          go(property.type, { key, inUnion: false });
        }
        for (const index of ast.indexSignatures) go(index.type, UNKEYED);
        return;
      case "Union":
        for (const member of ast.types)
          go(member, { key: position.key, inUnion: true });
        return;
      case "Arrays":
        for (const element of [...ast.elements, ...ast.rest])
          go(element, UNKEYED);
        return;
      case "Declaration":
        for (const parameter of ast.typeParameters) go(parameter, UNKEYED);
        return;
      case "Suspend":
        if (expanded.has(ast)) return;
        expanded.add(ast);
        go(ast.thunk(), UNKEYED);
        return;
      default:
        return;
    }
  };
  go(root, UNKEYED);
}

const encoded = (schema: Schema.Top) => SchemaAST.toEncoded(schema.ast);

const literalOf = (ast: AST, key: string) => {
  if (ast._tag !== "Objects") return undefined;
  const property = ast.propertySignatures.find(({ name }) => name === key);
  return property?.type._tag === "Literal" ? property.type.literal : undefined;
};

const keysOf = (schema: Schema.Top | undefined) => {
  const ast = schema === undefined ? undefined : encoded(schema);
  return ast?._tag === "Objects"
    ? ast.propertySignatures.map(({ name }) => String(name))
    : [];
};

const requestSchemas = (endpoint: HttpApiEndpoint.Top) => [
  ...[endpoint.params, endpoint.query].filter(
    (schema): schema is Schema.Top => schema !== undefined,
  ),
  ...[...endpoint.payload.values()].flatMap((payload) =>
    "schemas" in payload ? payload.schemas : [],
  ),
];

export function conformance<
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
>(api: HttpApi.HttpApi<Id, Groups>): Violation[] {
  const violations: Violation[] = [];
  HttpApi.reflect(api, {
    onGroup: () => undefined,
    onEndpoint: ({
      endpoint,
      mergedAnnotations,
      middleware,
      successes,
      errors,
    }) => {
      const name = `${endpoint.method} ${endpoint.path}`;
      const report = (rule: Rule, message: string) =>
        violations.push({ rule, endpoint: name, message });

      const middlewareKeys = new Set([...middleware].map(({ key }) => key));
      if (
        !middlewareKeys.has(ClientVersion.key) ||
        !middlewareKeys.has(RequestProblems.key)
      )
        report(
          "shared-middleware",
          "Add the group to the api before withConventions(api), so the endpoint gets /v1, the client-version gate and the request problems.",
        );

      const shape = shapeOf(endpoint.path);
      if (shape === undefined)
        report(
          "path",
          `Put the route at ${API_PREFIX}/<plural_snake_noun> or ${API_PREFIX}/<plural_snake_noun>/:id. A singleton path needs the maintainer's agreement and an entry in SINGLETONS.`,
        );
      else if (
        !(METHOD_TABLE[shape] as readonly string[]).includes(endpoint.method)
      )
        report(
          "method",
          `Use the method table: GET or POST on a collection, GET, PATCH or DELETE on an item, GET or PATCH on a singleton. ${endpoint.method} is not in it for a ${shape} path.`,
        );

      const successStatuses = [...successes.keys()];
      const successSchemas = [...successes.values()].flat();
      const objects = successSchemas.map((schema) =>
        literalOf(encoded(schema), "object"),
      );
      if (
        successStatuses.length !== 1 ||
        successStatuses[0] !== 200 ||
        objects.some((object) => typeof object !== "string")
      )
        report(
          "success",
          "Answer 200 with one schema made by resource(), singleton() or list().",
        );
      if (objects.includes("list")) {
        const query = keysOf(endpoint.query);
        if (!query.includes("limit") || !query.includes("starting_after"))
          report(
            "list-query",
            "Spread list(item) into the endpoint, so that it declares limit and starting_after.",
          );
      }

      const errorSchemas = [...errors.entries()].flatMap(([status, schemas]) =>
        schemas.map((schema) => ({ status, schema })),
      );
      for (const schema of [
        ...requestSchemas(endpoint),
        ...successSchemas,
        ...errorSchemas.map((error) => error.schema),
      ])
        walk(encoded(schema), {
          key: (key) => {
            if (!SNAKE_CASE.test(key))
              report(
                "snake-case",
                `Rename the key "${key}" to snake_case on the wire.`,
              );
          },
        });

      const responseSchemas = [
        ...successSchemas,
        ...errorSchemas.map((error) => error.schema),
      ];
      for (const schema of responseSchemas)
        walk(encoded(schema), {
          node: (node, { inUnion }) => {
            if (!inUnion && isClosedEnum(node))
              report(
                "open-enum",
                "Use openEnum(...) for an enum in a response; Schema.Literals stays for a request.",
              );
          },
        });
      for (const schema of responseSchemas)
        walk(schema.ast, {
          key: (key, value) => {
            if (TIME_KEY.test(key) && !holdsMoment(value))
              report(
                "time",
                `Give the key "${key}" a Timestamp value, or a name other than created or <event>_at.`,
              );
          },
          node: (node, { key }) => {
            if (!isMoment(node)) return;
            if (!isTimestamp(node))
              report(
                "time",
                `Use Timestamp for the time${key === undefined ? "" : ` on "${key}"`}: another date schema puts another format on the wire.`,
              );
            else if (key === undefined || !TIME_KEY.test(key))
              report(
                "time",
                "Put each Timestamp on a key named created or <event>_at.",
              );
          },
        });

      for (const { status, schema } of errorSchemas) {
        const ast = encoded(schema);
        const code = literalOf(ast, "code");
        const registered =
          typeof code === "string" && Object.hasOwn(ERROR_CODES, code)
            ? (code as keyof typeof ERROR_CODES)
            : undefined;
        if (
          registered === undefined ||
          ERROR_CODES[registered] !== status ||
          literalOf(ast, "type") !== problemType(registered)
        )
          report(
            "error-code",
            "Declare the error with problem(tag, { code, title }) and a code of ERROR_CODES.",
          );
      }

      if (
        (endpoint.method === "POST" || endpoint.method === "PATCH") &&
        Context.get(mergedAnnotations, RetryClass) === undefined
      )
        report(
          "retry-class",
          'Annotate the endpoint with RetryClass: "natural" when a repeat is safe by a unique key or absolute values, "keyed" when it needs an Idempotency-Key.',
        );
    },
  });
  return violations;
}
