import type { MobileFloor } from "#obsidian-manifest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ESTree, Plugin } from "vite";
import { parseSync, Visitor } from "vite";

import { regex } from "@zotlit/config/regex";

import { MOBILE_FLOOR_APIS } from "./mobile-floor-apis.ts";

import { walkScopes } from "#scope-walk";

export interface FloorList {
  readonly globals: readonly string[];
  readonly statics: readonly (readonly [owner: string, name: string])[];
  readonly methods: readonly (readonly [owner: string, name: string])[];
}

export const NO_FILLS: FloorList = { globals: [], statics: [], methods: [] };

export interface AllowedUse {
  readonly api: string;
  readonly module: string;
  readonly reason: string;
}

export type MissingApis = ReadonlyMap<string, readonly string[]>;

export interface FloorApiGate {
  readonly missing: MissingApis;
  readonly floor: FloorList;
  readonly allow: readonly AllowedUse[];
}

export interface ApiUse {
  readonly apis: readonly string[];
  readonly offset: number;
  readonly module: string | undefined;
}

type Node = ESTree.Node;
type Comments = ReturnType<typeof parseSync>["comments"];

const require = createRequire(import.meta.url);

const literalValue = (node: Node | undefined) =>
  node?.type === "Literal" ? node.value : undefined;

function coreJsApis(module: string): string[] {
  const path = require.resolve(`core-js/modules/${module}.js`);
  const apis: string[] = [];
  new Visitor({
    CallExpression(node) {
      if (node.callee.type !== "Identifier") return;
      const [options, members] = node.arguments;
      const symbol = literalValue(options);
      if (
        node.callee.name === "defineWellKnownSymbol" &&
        typeof symbol === "string"
      )
        apis.push(`Symbol.${symbol}`);
      if (
        node.callee.name !== "$" ||
        options?.type !== "ObjectExpression" ||
        members?.type !== "ObjectExpression"
      )
        return;
      const flags = new Map(
        options.properties.flatMap((property) =>
          property.type === "Property" && property.key.type === "Identifier"
            ? [[property.key.name, literalValue(property.value)] as const]
            : [],
        ),
      );
      const target = flags.get("target");
      for (const property of members.properties) {
        if (property.type !== "Property" || property.key.type !== "Identifier")
          continue;
        const name = property.key.name;
        if (flags.get("global") === true) apis.push(name);
        else if (typeof target !== "string") continue;
        else if (flags.get("stat") === true) apis.push(`${target}.${name}`);
        else if (flags.get("proto") === true)
          apis.push(`${target}.prototype.${name}`);
      }
    },
  }).visit(parseSync(path, readFileSync(path, "utf8")).program);
  return apis;
}

export function missingAtFloor(floor: MobileFloor): MissingApis {
  const compat = require("core-js-compat") as (options: object) => {
    list: string[];
  };
  const { version } = require("core-js/package.json") as { version: string };
  const missing = new Map<string, string[]>();
  for (const [key, target] of [
    ["ios", "ios"],
    ["androidWebView", "android"],
  ] as const) {
    const data = MOBILE_FLOOR_APIS[key];
    if (data.version !== floor[key])
      throw new Error(
        `The APIs missing at the Mobile floor were measured on ${data.platform} ${data.version}, and the floor is ${data.platform} ${floor[key]}: measure them on ${data.platform} ${floor[key]} and update mobile-floor-apis.ts`,
      );
    const where = `${data.platform} ${data.version}`;
    const { list } = compat({
      targets: { [target]: floor[key] },
      modules: "core-js/es",
      version,
    });
    const present = new Set<string>(data.present);
    for (const api of [...list.flatMap(coreJsApis), ...data.missing])
      if (!present.has(api) && !missing.get(api)?.includes(where))
        missing.set(api, [...(missing.get(api) ?? []), where]);
  }
  return missing;
}

export const floorKeys = (floor: FloorList): ReadonlySet<string> =>
  new Set([
    ...floor.globals,
    ...floor.statics.map(([owner, name]) => `${owner}.${name}`),
    ...floor.methods.map(([owner, name]) => `${owner}.prototype.${name}`),
  ]);

// A method name that a built-in of the floor also has (`map`, `includes`)
// says nothing about its receiver, so the scan reads only the rest.
function sharedMethodNames(missing: MissingApis): ReadonlySet<string> {
  const shared = new Set<string>();
  for (const owner of Object.getOwnPropertyNames(globalThis)) {
    const value: unknown = Object.getOwnPropertyDescriptor(
      globalThis,
      owner,
    )?.value;
    if (typeof value !== "function") continue;
    for (
      let proto: unknown = value.prototype;
      typeof proto === "object" && proto !== null;
      proto = Object.getPrototypeOf(proto)
    )
      for (const name of Object.getOwnPropertyNames(proto))
        if (!missing.has(`${owner}.prototype.${name}`)) shared.add(name);
  }
  return shared;
}

const GLOBAL_OBJECTS = new Set([
  "globalThis",
  "self",
  "window",
  "activeWindow",
]);

const propertyName = (node: ESTree.MemberExpression) => {
  const value = node.computed
    ? literalValue(node.property)
    : node.property.type === "Identifier"
      ? node.property.name
      : undefined;
  return typeof value === "string" ? value : undefined;
};

function isReference(parent: Node | undefined, key: string): boolean {
  switch (parent?.type) {
    case "MemberExpression":
      return key !== "property" || parent.computed;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
    case "AccessorProperty":
      return key !== "key" || parent.computed;
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
    case "MetaProperty":
      return false;
    default:
      return true;
  }
}

// `typeof X` tests a feature, and `x.union = 1` writes a property.
const isUse = (parent: Node | undefined, key: string) =>
  !(parent?.type === "UnaryExpression" && parent.operator === "typeof") &&
  !(parent?.type === "AssignmentExpression" && key === "left") &&
  parent?.type !== "UpdateExpression";

const MODULE_MARK = regex(`^ (?:\\.\\./)*(?<module>\\S+/\\S+)$`);
const METHOD = regex(`^\\w+\\.prototype\\.(?<name>\\w+)$`);

// An unminified chunk marks the start of each module with `// <path>`.
function moduleMarks(comments: Comments) {
  return comments.flatMap((comment) => {
    const module =
      comment.type === "Line"
        ? MODULE_MARK.exec(comment.value)?.groups.module
        : undefined;
    return module ? [{ start: comment.start, module }] : [];
  });
}

export function missingApiUses(
  program: ESTree.Program,
  comments: Comments,
  missing: MissingApis,
): ApiUse[] {
  const statics = new Set<string>();
  const methods = new Map<string, string[]>();
  for (const api of missing.keys()) {
    const name = METHOD.exec(api)?.groups.name;
    if (name) methods.set(name, [...(methods.get(name) ?? []), api]);
    else if (api.includes(".")) statics.add(api);
  }
  for (const name of sharedMethodNames(missing)) methods.delete(name);
  const marks = moduleMarks(comments);
  const uses: ApiUse[] = [];
  const use = (apis: readonly string[], node: Node) =>
    uses.push({
      apis,
      offset: node.start,
      module: marks.findLast((mark) => mark.start <= node.start)?.module,
    });
  walkScopes(program, ({ node, parent, key, resolve }) => {
    if (!isUse(parent, key)) return;
    const globalName = (object: Node) =>
      object.type === "Identifier" && resolve(object.name) === undefined
        ? object.name
        : undefined;
    if (node.type === "Identifier") {
      if (
        missing.has(node.name) &&
        isReference(parent, key) &&
        resolve(node.name) === undefined
      )
        use([node.name], node);
      return;
    }
    if (node.type !== "MemberExpression") return;
    const name = propertyName(node);
    if (name === undefined) return;
    const owner =
      globalName(node.object) ??
      (node.object.type === "MemberExpression" &&
      GLOBAL_OBJECTS.has(globalName(node.object.object) ?? "")
        ? propertyName(node.object)
        : undefined);
    if (owner !== undefined && GLOBAL_OBJECTS.has(owner) && missing.has(name))
      use([name], node);
    else if (statics.has(`${owner}.${name}`)) use([`${owner}.${name}`], node);
    else if (methods.has(name)) use(methods.get(name)!, node);
  });
  return uses;
}

export interface FloorApiReport {
  readonly failures: readonly string[];
  readonly allowed: ReadonlySet<AllowedUse>;
}

export function aboveFloorApis(
  fileName: string,
  code: string,
  gate: FloorApiGate,
): FloorApiReport {
  const { program, comments } = parseSync(fileName, code);
  const filled = floorKeys(gate.floor);
  const allowed = new Set<AllowedUse>();
  const failures = missingApiUses(program, comments, gate.missing).flatMap(
    (use) => {
      const open = use.apis.filter((api) => !filled.has(api));
      const entry = gate.allow.find(
        (entry) =>
          open.includes(entry.api) &&
          use.module?.endsWith(entry.module) === true,
      );
      if (entry) allowed.add(entry);
      if (open.length === 0 || entry) return [];
      const where = [
        ...new Set(open.flatMap((api) => gate.missing.get(api) ?? [])),
      ].join(", ");
      const snippet = code
        .slice(Math.max(0, use.offset - 40), use.offset + 60)
        .replaceAll(/\s+/g, " ");
      return [
        `${open.join(" or ")} (missing on ${where}) in ${use.module ?? "the chunk"} at offset ${use.offset}: ${snippet}`,
      ];
    },
  );
  return { failures, allowed };
}

// An allowlist entry that no use matches fails the build, so the list keeps
// only the uses that the bundle still has.
export function floorApis(gate: FloorApiGate): Plugin {
  const allowed = new Set<AllowedUse>();
  return {
    name: "floor-apis",
    apply: "build",
    buildStart() {
      allowed.clear();
    },
    renderChunk(code, chunk) {
      const report = aboveFloorApis(chunk.fileName, code, gate);
      for (const entry of report.allowed) allowed.add(entry);
      if (report.failures.length > 0)
        this.error(
          `${chunk.fileName} uses APIs that the Mobile floor lacks and its fills do not give:\n${report.failures.join("\n")}\nAdd each API to the Floor of the chunk and to its fill, or add a feature-tested use to the allowlist with its reason.`,
        );
      return null;
    },
    generateBundle() {
      const stale = gate.allow.filter((entry) => !allowed.has(entry));
      if (stale.length > 0)
        this.error(
          `The floor API allowlist has entries that match no use in the bundle:\n${stale.map((entry) => `${entry.api} in ${entry.module}`).join("\n")}\nRemove each entry.`,
        );
    },
  };
}
