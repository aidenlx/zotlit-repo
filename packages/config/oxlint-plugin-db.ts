import type { AstNode, Rule } from "./oxlint-ast.ts";
import { isAstNode } from "./oxlint-ast.ts";

const WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);

function isPreparedCall(node: AstNode): boolean {
  const { callee } = node;
  return (
    callee?.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "prepared"
  );
}

export const inlinePrepared: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require the statement of query.prepared(db) to run in the same expression, not to be kept in a binding.",
    },
    messages: {
      hoisted:
        "Run the statement where you take it: `query.prepared(db).all(params)`. `.prepared(db)` builds the query again each call, and the connection hands back the statement it compiled for that SQL text (packages/db/src/queries/_shared.ts).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const call: unknown = node;
        if (!isAstNode(call) || !isPreparedCall(call)) return;
        let child: AstNode = call;
        let parent = call.parent;
        while (parent && WRAPPERS.has(parent.type)) {
          child = parent;
          parent = parent.parent;
        }
        if (parent?.type === "MemberExpression" && parent.object === child)
          return;
        context.report({ node, messageId: "hoisted" });
      },
    };
  },
};

type Fields = Readonly<Record<string, unknown>>;

function fieldOf(node: unknown, key: string): AstNode | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const value = (node as Fields)[key];
  return isAstNode(value) ? value : undefined;
}

function listOf(node: unknown, key: string): AstNode[] {
  if (typeof node !== "object" || node === null) return [];
  const value = (node as Fields)[key];
  return Array.isArray(value) ? value.filter(isAstNode) : [];
}

function unwrap(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (current && WRAPPERS.has(current.type))
    current = fieldOf(current, "expression");
  return current;
}

function isNumericKeyMap(node: AstNode | undefined): boolean {
  const object = unwrap(node);
  if (object?.type !== "ObjectExpression") return false;
  const properties = listOf(object, "properties");
  return (
    properties.length > 0 &&
    properties.every((property) => {
      const key = fieldOf(property, "key");
      return key?.type === "Literal" && typeof key.value === "number";
    })
  );
}

const DOMAIN_MODULE = /\/src\/lib\/zt-[^/]+\.ts$/u;

export const privateDomainMap: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject an int-to-name map of a Zotero integer domain that a module exports, or that a module other than src/lib/zt-*.ts defines.",
    },
    messages: {
      exported:
        'Keep the int-to-name map of a Zotero integer domain module-private. Export its key and name types and a `<domain>ToName` converter that returns "unknown" and logs an unknown value (packages/db/policies/integer-domains.md).',
      outside:
        "Resolve a Zotero integer domain through the `<domain>ToName` converter of its src/lib/zt-*.ts module; that module owns the only int-to-name map (packages/db/policies/integer-domains.md).",
    },
    schema: [],
  },
  create(context) {
    const home = DOMAIN_MODULE.test(context.filename.split("\\").join("/"));
    const maps = new Set<string>();
    return {
      VariableDeclarator(node) {
        const declarator: unknown = node;
        if (!isAstNode(declarator)) return;
        const id = fieldOf(declarator, "id");
        if (id?.type !== "Identifier" || typeof id.name !== "string") return;
        if (!isNumericKeyMap(fieldOf(declarator, "init"))) return;
        if (!home) {
          context.report({ node, messageId: "outside" });
          return;
        }
        maps.add(id.name);
        if (declarator.parent?.parent?.type === "ExportNamedDeclaration")
          context.report({ node, messageId: "exported" });
      },
      ExportSpecifier(node) {
        const local = fieldOf(node, "local")?.name;
        if (typeof local === "string" && maps.has(local))
          context.report({ node, messageId: "exported" });
      },
      ExportDefaultDeclaration(node) {
        const declaration = fieldOf(node, "declaration");
        if (isNumericKeyMap(declaration)) {
          context.report({ node, messageId: home ? "exported" : "outside" });
          return;
        }
        if (
          declaration?.type === "Identifier" &&
          typeof declaration.name === "string" &&
          maps.has(declaration.name)
        )
          context.report({ node, messageId: "exported" });
      },
    };
  },
};

function namedTypeIn(
  node: unknown,
  names: ReadonlySet<string>,
): string | undefined {
  if (!isAstNode(node)) return undefined;
  if (node.type === "TSTypeReference") {
    const name = fieldOf(node, "typeName")?.name;
    if (typeof name === "string" && names.has(name)) return name;
  }
  const fields: object = node;
  for (const [key, value] of Object.entries(fields as Fields)) {
    if (key === "parent") continue;
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      const found = namedTypeIn(child, names);
      if (found) return found;
    }
  }
  return undefined;
}

export const noDomainCast: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject a type assertion or an sql<T> type argument that names a key type of a Zotero integer domain outside its src/lib/zt-*.ts module.",
    },
    messages: {
      cast: "Type the column with integer().$type<{{type}}>() in drizzle/schema.ts and read {{type}} from it; a cast to {{type}} hides a wrong column type (packages/db/policies/integer-domains.md).",
    },
    schema: [
      {
        type: "object",
        properties: { types: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (DOMAIN_MODULE.test(context.filename.split("\\").join("/"))) return {};
    const option: unknown = context.options[0];
    const types = new Set(listOfStrings(fieldValue(option, "types")));
    return {
      TSAsExpression(node) {
        const type = namedTypeIn(fieldOf(node, "typeAnnotation"), types);
        if (type) context.report({ node, messageId: "cast", data: { type } });
      },
      TSTypeAssertion(node) {
        const type = namedTypeIn(fieldOf(node, "typeAnnotation"), types);
        if (type) context.report({ node, messageId: "cast", data: { type } });
      },
      TaggedTemplateExpression(node) {
        const tag = fieldOf(node, "tag");
        if (tag?.type !== "Identifier" || tag.name !== "sql") return;
        const type = namedTypeIn(
          fieldOf(node, "typeArguments") ?? fieldOf(node, "typeParameters"),
          types,
        );
        if (type) context.report({ node, messageId: "cast", data: { type } });
      },
    };
  },
};

function fieldValue(node: unknown, key: string): unknown {
  return typeof node === "object" && node !== null
    ? (node as Fields)[key]
    : undefined;
}

function listOfStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function calledMethod(node: AstNode): string | undefined {
  const callee = fieldOf(node, "callee");
  if (callee?.type !== "MemberExpression" || callee.computed) return undefined;
  const name = fieldOf(callee, "property")?.name;
  return typeof name === "string" ? name : undefined;
}

const RUNS = new Set(["all", "get", "run", "values"]);

export const itemQueryStatement: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject an Item Query read that runs SQL on the client itself instead of through defineStatement.",
    },
    messages: {
      direct:
        "Define this statement with defineStatement in src/item-query/database.ts and name its reader. defineStatement adds the statement observer, the ItemQueryDatabaseError mapping and the layout check.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const specifier: unknown = node;
        if (!isAstNode(specifier)) return;
        if (fieldOf(specifier, "imported")?.name !== "ItemQueryDatabase")
          return;
        if (
          fieldValue(specifier, "importKind") === "type" ||
          fieldValue(specifier.parent, "importKind") === "type"
        )
          return;
        context.report({ node, messageId: "direct" });
      },
      CallExpression(node) {
        const call: unknown = node;
        if (!isAstNode(call)) return;
        const method = calledMethod(call);
        if (method === undefined) return;
        const args = listOf(call, "arguments");
        if (
          method === "prepare" ||
          method === "prepared" ||
          (RUNS.has(method) &&
            ((args.length === 0 && method !== "values") ||
              args[0]?.type === "TaggedTemplateExpression"))
        )
          context.report({ node, messageId: "direct" });
      },
    };
  },
};

const LOOPS = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const PER_ITEM = new Set([
  "map",
  "flatMap",
  "forEach",
  "filter",
  "reduce",
  "some",
  "every",
  "find",
]);

function runsPerItem(node: AstNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (LOOPS.has(parent.type)) return true;
    if (FUNCTIONS.has(parent.type)) {
      const caller = parent.parent;
      return (
        caller?.type === "CallExpression" &&
        listOf(caller, "arguments").includes(parent) &&
        PER_ITEM.has(calledMethod(caller) ?? "")
      );
    }
  }
  return false;
}

export const keyedReads: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject a query that binds an id or key list with inArray, or that runs a prepared statement once for each id.",
    },
    messages: {
      keyed:
        "Read a list of ids or keys with defineKeyedQuery from src/queries/_shared.ts. It binds the list as one JSON parameter, so a list of any size runs one statement and stays under the SQLite variable limit.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const call: unknown = node;
        if (!isAstNode(call)) return;
        const callee = fieldOf(call, "callee");
        if (callee?.type === "Identifier" && callee.name === "inArray") {
          const list = unwrap(listOf(call, "arguments")[1]);
          const literal =
            list?.type === "ArrayExpression" &&
            listOf(list, "elements").every((item) => item.type === "Literal");
          if (list && !literal) context.report({ node, messageId: "keyed" });
          return;
        }
        if (isPreparedCall(call) && runsPerItem(call))
          context.report({ node, messageId: "keyed" });
      },
    };
  },
};

function readsOnlyUserID(call: AstNode): boolean {
  const parent = call.parent;
  if (parent?.type === "MemberExpression" && parent.object === call)
    return !parent.computed && parent.property?.name === "userID";
  if (parent?.type !== "VariableDeclarator") return false;
  const pattern = fieldOf(parent, "id");
  const properties = listOf(pattern, "properties");
  return (
    pattern?.type === "ObjectPattern" &&
    properties.length > 0 &&
    properties.every((property) => fieldOf(property, "key")?.name === "userID")
  );
}

export const accountUserID: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject a getZoteroIdentity call whose caller reads only the user ID.",
    },
    messages: {
      userID:
        "Call getAccountUserID(db) for the account user ID alone. getZoteroIdentity warns when the database has no user ID and no local user key (packages/db/src/queries/account.ts).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const call: unknown = node;
        if (!isAstNode(call)) return;
        const callee = fieldOf(call, "callee");
        if (
          callee?.type === "Identifier" &&
          callee.name === "getZoteroIdentity" &&
          readsOnlyUserID(call)
        )
          context.report({ node, messageId: "userID" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-db" },
  rules: {
    "inline-prepared": inlinePrepared,
    "private-domain-map": privateDomainMap,
    "no-domain-cast": noDomainCast,
    "item-query-statement": itemQueryStatement,
    "keyed-reads": keyedReads,
    "account-user-id": accountUserID,
  },
};
