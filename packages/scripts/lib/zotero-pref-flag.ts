import { parseSync } from "oxc-parser";

// The position of the `global` flag in Zotero.Prefs (chrome/content/zotero/xpcom/prefs.js).
const GLOBAL_FLAG_INDEX: Readonly<Record<string, number>> = {
  get: 1,
  set: 2,
  clear: 1,
  registerObserver: 2,
};

interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

function isPrefs(node: Node): boolean {
  if (node.type === "Identifier") return node.name === "Prefs";
  if (node.type !== "MemberExpression" || !isNode(node.property)) return false;
  return node.property.type === "Identifier" && node.property.name === "Prefs";
}

function extensionsKey(node: unknown): boolean {
  if (!isNode(node)) return false;
  if (node.type === "Literal") {
    return (
      typeof node.value === "string" && node.value.startsWith("extensions.")
    );
  }
  if (node.type !== "TemplateLiteral") return false;
  const [head] = node.quasis as readonly { value: { raw: string } }[];
  return head?.value.raw.startsWith("extensions.") ?? false;
}

function unflagged(node: Node): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const { callee } = node;
  if (
    callee.type !== "MemberExpression" ||
    !isNode(callee.object) ||
    !isPrefs(callee.object) ||
    !isNode(callee.property) ||
    callee.property.type !== "Identifier"
  )
    return false;
  const index = GLOBAL_FLAG_INDEX[callee.property.name as string];
  const args = node.arguments as readonly unknown[];
  if (index === undefined || !extensionsKey(args[0])) return false;
  const flag = args[index];
  return !(isNode(flag) && flag.type === "Literal" && flag.value === true);
}

/**
 * The Zotero.Prefs calls in `expression` that name an "extensions.*" key
 * without the global flag true. Zotero puts "extensions.zotero." before such
 * a key, so the call reads or writes another pref.
 */
export function prefCallsWithoutGlobalFlag(expression: string): string[] {
  const calls: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isNode(value)) return;
    if (unflagged(value)) {
      calls.push(expression.slice(value.start as number, value.end as number));
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== "type") visit(child);
    }
  };
  visit(parseSync("expression.js", expression).program);
  return calls;
}
