import { fileURLToPath } from "node:url";
import type { Span, Statement } from "oxc-parser";
import { parseSync, Visitor } from "oxc-parser";

const counter = fileURLToPath(
  new URL("../src/__fixtures__/observed-work.ts", import.meta.url),
);

const scans = new Set([
  "includes",
  "normalize",
  "toLowerCase",
  "toUpperCase",
  "replaceAll",
  "split",
  "trim",
  "toSorted",
  "reverse",
]);
const temporal = new Set([
  "add",
  "toString",
  "toInstant",
  "toZonedDateTime",
  "with",
  "negated",
]);

// Insert observations at the operations themselves. No knowledge of charge
// sites, rates or even the existence of a meter in the code under test.
export function instrumentWork(code: string, id: string) {
  const matcher = id.endsWith("/re2js/build/index.js");
  if (
    !matcher &&
    !id.endsWith("/shared/src/search-fold.ts") &&
    !(
      id.includes("/item-query/src/") &&
      id.endsWith(".ts") &&
      !id.includes("/__fixtures__/") &&
      !id.endsWith(".test.ts")
    )
  )
    return;

  const edits: [number, string][] = [];
  const step = matcher ? "observed.regex++;" : "observed.visits++;";
  function loop({ body }: { body: Statement }) {
    edits.push([body.start, `{${step}`], [body.end, "}"]);
  }
  function wrap(node: Span, method: string) {
    edits.push([node.start, `observed.${method}(`], [node.end, ")"]);
  }
  new Visitor({
    ForStatement: loop,
    ForOfStatement: loop,
    ForInStatement: loop,
    WhileStatement: loop,
    DoWhileStatement: loop,
    FunctionDeclaration({ body }) {
      if (body && !matcher) edits.push([body.start + 1, step]);
    },
    ArrowFunctionExpression({ body }) {
      if (matcher) return;
      if (body.type === "BlockStatement") edits.push([body.start + 1, step]);
      else wrap(body, "visit");
    },
    CallExpression(node) {
      const { callee, arguments: args } = node;
      if (
        callee.type !== "MemberExpression" ||
        callee.computed ||
        callee.property.type !== "Identifier"
      )
        return;
      const name = callee.property.name;
      if (scans.has(name) || (name === "indexOf" && args.length === 1))
        wrap(callee.object, "scan");
      if (name === "repeat" || name === "join" || name === "toReversed")
        wrap(node, "output");
      if (
        name === "test" ||
        name === "parse" ||
        name === "compare" ||
        name === "startsWith" ||
        name === "endsWith"
      ) {
        for (const arg of args)
          if (arg.type !== "SpreadElement") wrap(arg, "scan");
      }
      if (temporal.has(name) && !matcher) wrap(callee.object, "temporal");
    },
  }).visit(parseSync(id, code).program);
  let result = `import { observed } from ${JSON.stringify(counter)};\n`;
  let offset = 0;
  for (const [at, insert] of edits.sort(([a], [b]) => a - b)) {
    result += code.slice(offset, at) + insert;
    offset = at;
  }
  return result + code.slice(offset);
}
