import type { ReleaseLine } from "#release/lines";
import type { Runtime } from "#runtime-table";
import type { PublishedPlugin } from "#shell/plugins";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import type { Rule, Selector } from "lightningcss";
import { Features, transform } from "lightningcss";
import { readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import type { ESTree } from "vite";
import { parseSync } from "vite";

import {
  ancestorVariant,
  outrankWithClass,
} from "@zotlit/config/oxlint-package-writing";
import { regex } from "@zotlit/config/regex";
import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";
import { floorApis } from "@zotlit/plugin-kernel/worker/fills.ts";

import { checkStatedSize } from "#pack-gate";
import { COMMAND_MODULES } from "#runtime-table";
import {
  apiOf,
  isGlobalRequire,
  isGuardedByTypeof,
  isReference,
  literalOf,
  walkScopes,
} from "#scope-walk";
import { BUNDLE_PACKAGE_DIR, PUBLISHED_PLUGINS } from "#shell/plugins";

export interface BundleReport {
  readonly name: string;
  readonly lines: readonly string[];
  readonly failures: readonly string[];
}

function requiredModules(file: string, code: string): string[] {
  const ids = new Set<string>();
  walkScopes(parseSync(file, code).program, ({ node }) => {
    if (node.type !== "CallExpression" || !isGlobalRequire(node.callee)) return;
    const id = literalOf(node.arguments[0]);
    if (id !== undefined) ids.add(id);
  });
  return [...ids].toSorted();
}

export function checkRequires(
  file: string,
  code: string,
  runtime: Runtime,
): { required: string[]; failures: string[] } {
  const required = requiredModules(file, code);
  return {
    required,
    failures: required
      .filter((id) => !runtime.modules.includes(id))
      .map((id) =>
        COMMAND_MODULES.includes(id)
          ? `${file} requires "${id}", and ZotLit runs no system command`
          : `${file} requires "${id}", which ${runtime.title} does not give`,
      ),
  };
}

export function checkModuleLevelRequires(
  file: string,
  code: string,
  runtime: Runtime,
): string[] {
  const failures = new Set<string>();
  walkScopes(parseSync(file, code).program, ({ node, inFunction, resolve }) => {
    if (
      node.type !== "CallExpression" ||
      inFunction ||
      !isGlobalRequire(node.callee) ||
      (node.callee.type === "Identifier" && resolve("require"))
    )
      return;
    const id = literalOf(node.arguments[0]);
    if (id === undefined)
      failures.add(
        `${file} requires a computed name at its module level, which ${runtime.title} cannot hold`,
      );
    else if (!runtime.modules.includes(id))
      failures.add(
        `${file} requires "${id}" at its module level, which ${runtime.title} does not give`,
      );
  });
  return [...failures].toSorted();
}

/** `globalThis.Buffer` gives undefined where the runtime lacks it, and `?.` stops there. */
const allowsMissing = (
  api: string,
  parent: ESTree.Node | undefined,
  key: string,
) =>
  key === "object" || key === "callee"
    ? parent !== undefined && "optional" in parent && parent.optional === true
    : !api.includes(".");

export function checkFreeGlobals(
  file: string,
  code: string,
  runtime: Runtime,
): string[] {
  const lacking = new Set(runtime.withoutApis);
  const first = new Map<string, string>();
  if (lacking.size === 0) return [];
  walkScopes(
    parseSync(file, code).program,
    ({ node, parent, key, path, resolve }) => {
      if (node.type === "Identifier" && !isReference(parent, key)) return;
      const api = apiOf(node, resolve);
      if (
        api !== undefined &&
        lacking.has(api) &&
        !first.has(api) &&
        !(parent?.type === "UnaryExpression" && parent.operator === "typeof") &&
        !(
          node.type === "MemberExpression" && allowsMissing(api, parent, key)
        ) &&
        !isGuardedByTypeof(path, api)
      )
        first.set(api, code.slice(Math.max(0, node.start - 40), node.end + 40));
    },
  );
  return [...first.keys()]
    .toSorted()
    .map(
      (name) =>
        `${file} reads the free global "${name}", which ${runtime.title} does not give, in ${JSON.stringify(first.get(name))}`,
    );
}

export interface BundleCode {
  readonly file: string;
  readonly code: string;
}

export async function bundleFile(path: string): Promise<BundleCode> {
  return { file: basename(path), code: await readFile(path, "utf8") };
}

export function developmentOnlyFailures(
  file: string,
  code: string,
  markers: readonly string[],
): string[] {
  return markers
    .filter((text) => code.includes(text))
    .map(
      (text) =>
        `${file} holds "${text}", which only a development build may hold`,
    );
}

export function nodeWorkerFailures(file: string, code: string): string[] {
  return code.includes("worker_threads")
    ? [
        `${file} holds "worker_threads", the Node worker support of fflate's Node build, which starts when the plugin loads. Alias fflate to fflate/browser (apps/obsidian/scripts/build-base.ts).`,
      ]
    : [];
}

export function checkBundleRuntime(
  name: string,
  {
    file,
    code,
    developmentOnly = [],
  }: BundleCode & { developmentOnly?: readonly string[] },
  runtime: Runtime,
): BundleReport {
  const { required, failures } = checkRequires(file, code, runtime);
  return {
    name,
    lines: [`requires ${required.join(", ") || "nothing"}`],
    failures: [
      ...failures,
      ...checkFreeGlobals(file, code, runtime),
      ...developmentOnlyFailures(file, code, developmentOnly),
    ],
  };
}

const MOBILE_OBSIDIAN: unknown = new Proxy(function () {}, {
  apply: () => MOBILE_OBSIDIAN,
  get(target, key) {
    if (key === "prototype") return target.prototype as unknown;
    if (key === "Platform") return { isMobile: true, isMobileApp: true };
    return key === "floor" || typeof key === "symbol"
      ? undefined
      : MOBILE_OBSIDIAN;
  },
});

async function loadMain(
  code: string,
  onScope: (scope: Record<string, object>) => void = () => {},
  onRequire: (id: string) => void = () => {},
): Promise<{ readonly floor?: Floor; readonly errors: readonly unknown[] }> {
  const module = { exports: {} as { readonly floor?: Floor } };
  const context = createContext();
  const scope = runInContext("globalThis", context) as Record<string, object>;
  for (const name of Object.getOwnPropertyNames(globalThis))
    if (!(name in scope))
      Object.defineProperty(scope, name, {
        ...Object.getOwnPropertyDescriptor(globalThis, name),
        configurable: true,
      });
  Object.assign(scope, { window: scope, self: scope });
  onScope(scope);
  const load = runInContext(
    `(function (module, exports, require) {${code}\n})`,
    context,
  ) as (
    module: object,
    exports: object,
    require: (id: string) => unknown,
  ) => void;
  const errors: unknown[] = [];
  const onError = (error: unknown) => errors.push(error);
  process.on("unhandledRejection", onError);
  try {
    load(module, module.exports, (id: string) => {
      onRequire(id);
      return MOBILE_OBSIDIAN;
    });
  } catch (error) {
    onError(error);
  }
  // An import() that the entry starts while it loads runs in a later microtask.
  await setImmediate();
  process.off("unhandledRejection", onError);
  return { floor: module.exports.floor, errors };
}

function recordReads(
  scope: Record<string, object>,
  api: string,
  read: Set<string>,
): void {
  const path = api.split(".");
  const name = path.pop()!;
  const [global, prototype] = path;
  if (global !== undefined && prototype === undefined) {
    scope[global] = new Proxy(scope[global]!, {
      get(target, key, receiver) {
        if (key === name) read.add(api);
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    return;
  }
  const holder =
    global === undefined
      ? scope
      : (Reflect.get(scope[global]!, "prototype") as object);
  const value: unknown = Reflect.get(holder, name);
  Object.defineProperty(holder, name, {
    configurable: true,
    get() {
      read.add(api);
      return value;
    },
    set(next: unknown) {
      Object.defineProperty(this, name, { value: next, writable: true });
    },
  });
}

const LOAD_THE_REST =
  "import the module that does it inside `load` of shellEntry (packages/plugin-shell/src/obsidian/entry.ts)";

/** A `typeof` test of a floor API answers as it does at the floor, so it counts as no read. */
function withoutTypeofTests(code: string, apis: readonly string[]): string {
  let next = "";
  let end = 0;
  walkScopes(parseSync("main.js", code).program, ({ node, resolve }) => {
    if (node.type !== "UnaryExpression" || node.operator !== "typeof") return;
    if (!apis.includes(apiOf(node.argument, resolve) ?? "")) return;
    next += `${code.slice(end, node.start)}"undefined"`;
    end = node.end;
  });
  return next + code.slice(end);
}

export async function checkFloorLoad(
  file: string,
  code: string,
): Promise<string[]> {
  const { floor, errors } = await loadMain(code);
  if (errors.length > 0)
    return errors.map(
      (error) =>
        `${file} runs more than its entry while it loads, before the floor fill (${String(error)}): ${LOAD_THE_REST}`,
    );
  if (!floor)
    return [
      `${file} exports a plugin class with no floor, and its package.json names a Mobile floor: make the class with shellEntry (packages/plugin-shell/src/obsidian/entry.ts)`,
    ];
  const read = new Set<string>();
  const apis = floorApis(floor);
  await loadMain(withoutTypeofTests(code, apis), (scope) => {
    for (const api of apis) recordReads(scope, api, read);
    read.clear();
  });
  return [...read].map(
    (api) =>
      `${file} reads ${api} while it loads, before the floor fill: ${LOAD_THE_REST}`,
  );
}

export async function checkLoadedBuiltins(
  file: string,
  code: string,
): Promise<{ line: string; failures: string[] }> {
  const builtins = requiredModules(file, code).filter((id) => isBuiltin(id));
  const loaded = new Set<string>();
  await loadMain(code, undefined, (id) => {
    if (isBuiltin(id)) loaded.add(id);
  });
  return {
    line: `${file} loads ${loaded.size} of its ${builtins.length} Node built-ins while it loads`,
    failures: [...loaded]
      .toSorted()
      .map(
        (id) =>
          `${file} loads "${id}" while it loads: read the module through the lazy getter of lazyBuiltins (packages/scripts/lib/shell/templates/scripts/build.mjs), at its first use`,
      ),
  };
}

function sizeLine(file: string, content: string): string {
  return `${file} ${Buffer.byteLength(content).toLocaleString("en-US")} B`;
}

const SELECTOR_LISTS = new Set(["is", "where", "any", "not"]);
const MATCHES_ANY = new Set(["is", "where", "any"]);

type Part = Selector[number];

function selectorLists(part: Part): Selector[] {
  if (part.type !== "pseudo-class" || !("selectors" in part)) return [];
  const selectors = part.selectors ?? [];
  return (Array.isArray(selectors[0]) ? selectors : [selectors]) as Selector[];
}

function compoundsOf(selector: Selector): Part[][] {
  const compounds: Part[][] = [[]];
  for (const part of selector)
    if (part.type === "combinator") compounds.push([]);
    else compounds.at(-1)!.push(part);
  return compounds;
}

const isHas = (part: Part) =>
  part.type === "pseudo-class" && part.kind === "has";

function namesElements(compound: readonly Part[]): boolean {
  return compound.some(
    (part) =>
      part.type === "class" ||
      part.type === "id" ||
      part.type === "attribute" ||
      (part.type === "pseudo-class" &&
        MATCHES_ANY.has(part.kind) &&
        selectorLists(part).every((each) =>
          namesElements(compoundsOf(each).at(-1)!),
        )),
  );
}

const ROOT_ELEMENTS = new Set(["html", "body"]);

function rootElement(compound: readonly Part[]): boolean {
  return compound.some(
    (part) =>
      (part.type === "type" && ROOT_ELEMENTS.has(part.name.toLowerCase())) ||
      (part.type === "pseudo-class" &&
        (part.kind === "root" ||
          (MATCHES_ANY.has(part.kind) &&
            selectorLists(part).some((each) =>
              rootElement(compoundsOf(each).at(-1)!),
            )))),
  );
}

// A compound pins its anchor to a few elements when it names a class, id or
// attribute, itself or in each choice of :is(). An element name does not: in
// Obsidian a div or an svg wraps the whole page, as html and body do.
function pinsElement(compound: readonly Part[]): boolean {
  return compound.some(
    (part) =>
      part.type === "class" ||
      part.type === "id" ||
      part.type === "attribute" ||
      (part.type === "pseudo-class" &&
        MATCHES_ANY.has(part.kind) &&
        selectorLists(part).every((each) =>
          pinsElement(compoundsOf(each).at(-1)!),
        )),
  );
}

const mayBeRoot = (element: readonly Part[]) =>
  rootElement(element) || !pinsElement(element);

function opensInsertFilter(argument: Selector): boolean {
  return argument.some(
    (part) =>
      part.type === "attribute" ||
      part.type === "universal" ||
      part.type === "type" ||
      (part.type === "pseudo-class" &&
        (part.kind === "not" || selectorLists(part).some(opensInsertFilter))),
  );
}

type CostlyHas =
  | "root-anchor"
  | "open-subject"
  | "nested-anchor"
  | "open-argument";

interface Found {
  readonly file: string;
  readonly text: string;
  readonly prefix: string;
}

const COSTLY_HAS: Record<CostlyHas, (found: Found) => string> = {
  "root-anchor": ({ file, text, prefix }) =>
    `${file} holds ":has()" before a combinator on an element that can be html or body or wrap the whole page, in ${text}: on html, :root or body, or on an element that names no class, id or attribute, as in ":has(.x) .y", "div:has(.x) .y" or ":not(html):has(.x) .y". Once any sheet holds a ":has()" with no class on its right, Chromium restyles the whole page after each insert. Anchor ":has()" on a class (".${prefix}-owner:has(…) .target"), make :root the subject (":root:has(…)"), or set a data attribute on <html> from the code that owns the state (policies/has-selectors.md).`,
  "open-subject": ({ file, text, prefix }) =>
    `${file} holds ":has()" before a combinator and ends with no class, id or attribute on its right, in ${text}: Chromium then restyles the whole subtree of each ":has()" anchor after each insert, and the whole page once any sheet anchors ":has()" on html or body. Name the target with a class or attribute and the ancestor outside ":is()": ":where(.owner):has(…) .target", in Tailwind ${ancestorVariant(prefix)} (policies/has-selectors.md).`,
  "nested-anchor": ({ file, text, prefix }) =>
    `${file} holds ":has()" before a combinator inside ":is()", ":where()" or ":not()", in ${text}: Tailwind's group-has-*, peer-has-* and in-[…:has()] variants compile to this form, and it restyles the whole subtree of each ":has()" anchor as soon as its right side names no class. Write the anchor at the top level: ":where(.owner):has(…) .target", in Tailwind ${ancestorVariant(prefix)} (policies/has-selectors.md).`,
  "open-argument": ({ file, text }) =>
    `${file} holds an attribute, ":not()", "*" or an element name inside ":has()", in ${text}: each insert of a matching element, any element for the first three, then makes Chromium walk its ancestors and scan the subtree of each ":has()" anchor it finds. Inside ":has()" use classes, ids and state pseudo-classes such as :checked or :focus-visible, or set a data attribute from the code that owns the state (policies/has-selectors.md).`,
};

interface Position {
  readonly subject: boolean;
  readonly namedRight: boolean;
  readonly nested: boolean;
  /** The parts of the compound that holds this selector inside :is(), :where() or :not(). */
  readonly element: readonly Part[];
}

const TOP: Position = {
  subject: true,
  namedRight: true,
  nested: false,
  element: [],
};

function costlyHas(
  selector: Selector,
  outer: Position,
  found: Set<CostlyHas>,
): void {
  const compounds = compoundsOf(selector);
  const namedRight = namesElements(compounds.at(-1)!);
  compounds.forEach((compound, index) => {
    const last = index === compounds.length - 1;
    const at: Position = last
      ? outer
      : { subject: false, namedRight, nested: outer.nested, element: [] };
    // The last compound of a selector in :is(), :where() or :not() matches the
    // element of the compound around it: html:where(:has(.x)) anchors on html.
    const element = last ? [...outer.element, ...compound] : compound;
    for (const part of compound) {
      if (isHas(part)) {
        if (!at.subject && mayBeRoot(element)) found.add("root-anchor");
        if (!at.subject && !at.namedRight) found.add("open-subject");
        if (outer.nested && !last) found.add("nested-anchor");
        if (selectorLists(part).some(opensInsertFilter))
          found.add("open-argument");
      } else if (part.type === "pseudo-class" && SELECTOR_LISTS.has(part.kind))
        for (const each of selectorLists(part))
          costlyHas(each, { ...at, nested: true, element }, found);
    }
  });
}

// The sheet with each comment and the text of each string turned to spaces,
// so that their braces, parentheses and ":has(" read as nothing.
function blankText(css: string): string {
  let out = "";
  let index = 0;
  while (index < css.length) {
    const char = css[index]!;
    if (char === "\\") {
      out += css.slice(index, index + 2);
      index += 2;
    } else if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(index, stop).replaceAll(/[^\n]/g, " ");
      index = stop;
    } else if (char === '"' || char === "'") {
      let stop = index + 1;
      while (stop < css.length && css[stop] !== char && css[stop] !== "\n")
        stop += css[stop] === "\\" ? 2 : 1;
      out += char + " ".repeat(Math.min(stop, css.length) - index - 1);
      if (stop < css.length) out += css[stop];
      index = stop + 1;
    } else {
      out += char;
      index++;
    }
  }
  return out;
}

// Whether the rule at a place of the sheet, or a rule around it, holds :has().
function holdsHas(code: string, line: number, column: number): boolean {
  const offset =
    code
      .split("\n")
      .slice(0, line - 1)
      .reduce((sum, each) => sum + each.length + 1, 0) +
    column -
    1;
  const around: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < Math.min(offset, code.length); index++) {
    const char = code[index];
    if (char === "\\") index++;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (char === "{") {
      around.push(code.slice(start, index));
      start = index + 1;
    } else if (char === "}") {
      around.pop();
      start = index + 1;
    } else if (char === ";") start = index + 1;
  }
  const rest = code.slice(offset).search(/[{};]/);
  around.push(code.slice(start, rest === -1 ? code.length : offset + rest));
  return around.some((text) => text.toLowerCase().includes(":has("));
}

// The selectors of the style rules in a rule list, inside @media, @supports,
// @layer, @container, a nested @scope and each other group rule.
function styleSelectors(rules: readonly Rule[]): Selector[] {
  return rules.flatMap((rule): Selector[] => {
    if (rule.type === "style")
      return [
        ...rule.value.selectors,
        ...styleSelectors(rule.value.rules ?? []),
      ];
    const inner = "value" in rule && (rule.value as { rules?: unknown }).rules;
    return Array.isArray(inner) ? styleSelectors(inner as Rule[]) : [];
  });
}

interface SheetReading {
  readonly failures: string[];
  readonly notes: string[];
}

function readSheet(file: string, css: string, prefix = "zt"): SheetReading {
  // A nested rule's selector is its parent's selector joined to its own, so
  // read the sheet with its nesting written out. The same pass splits a
  // selector list that holds a vendor pseudo-element and drops the
  // ::-moz-selection rules, which Chromium does not apply.
  const { code: flat, warnings } = transform({
    filename: file,
    code: Buffer.from(css),
    errorRecovery: true,
    include: Features.Nesting,
  });
  const failures: string[] = [];
  const notes: string[] = [];
  // lightningcss drops a rule that it cannot read, so the check below would not
  // see it, while Chromium may still apply it.
  const code = blankText(css);
  for (const { message, loc } of warnings) {
    const place = `at line ${loc.line}, column ${loc.column} (lightningcss: ${message})`;
    if (holdsHas(code, loc.line, loc.column))
      failures.push(
        `${file} holds a rule with ":has()" that lightningcss reads with a warning, ${place}. The ":has()" check cannot see such a rule whole, and Chromium may still apply it. Write the rule so that lightningcss reads it with no warning (policies/has-selectors.md).`,
      );
    else
      notes.push(
        `${file}: lightningcss gives a warning ${place}, on a rule with no ":has()"`,
      );
  }
  const lines = flat.toString().split("\n");
  const preludeAt = (loc: { line: number; column: number }) =>
    (lines[loc.line] ?? "").slice(loc.column - 1).split("{", 1)[0]!;
  const report = (selector: Selector, at: Position, text: string) => {
    const found = new Set<CostlyHas>();
    costlyHas(selector, at, found);
    for (const shape of found)
      failures.push(
        COSTLY_HAS[shape]({ file, text: JSON.stringify(text.trim()), prefix }),
      );
  };
  transform({
    filename: file,
    code: flat,
    errorRecovery: true,
    visitor: {
      Rule: {
        style({ value: { selectors, loc } }) {
          const prelude = preludeAt(loc);
          const texts = prelude.split(",");
          selectors.forEach((selector, index) => {
            report(
              selector,
              TOP,
              texts.length === selectors.length ? texts[index]! : prelude,
            );
          });
        },
        // A rule inside @scope matches below its scope root, as a selector
        // after a combinator does: @scope (html:has(.x)) { .y {} } is
        // html:has(.x) .y.
        scope({ value: { scopeStart, scopeEnd, rules, loc } }) {
          const namedRight = styleSelectors(rules).every((each) =>
            namesElements(compoundsOf(each).at(-1)!),
          );
          for (const selector of [...(scopeStart ?? []), ...(scopeEnd ?? [])])
            report(
              selector,
              { subject: false, namedRight, nested: false, element: [] },
              preludeAt(loc),
            );
        },
      },
    },
  });
  return { failures, notes };
}

/** The failures of a sheet's selectors, and the notes on the lightningcss warnings it passes. */
export const readSelectors = readSheet;

export function checkSelectors(file: string, css: string): string[] {
  return readSheet(file, css).failures;
}

interface Cascade {
  readonly order: Set<string>;
  readonly resets: (string | undefined)[];
  utilities: boolean;
}

type StyleRule = Extract<Rule, { type: "style" }>["value"];

function isScopedReset({ selectors, declarations }: StyleRule): boolean {
  return (
    selectors.some(
      ([root, combinator, every, ...rest]) =>
        root?.type === "class" &&
        root.name === "zt-root" &&
        combinator?.type === "combinator" &&
        combinator.value === "descendant" &&
        every?.type === "universal" &&
        rest.length === 0,
    ) &&
    (declarations?.declarations ?? []).some(({ property }) =>
      /^(?:padding|border|margin)/.test(property),
    )
  );
}

function readCascade(
  rules: readonly Rule[],
  cascade: Cascade,
  layer?: string,
): void {
  for (const rule of rules) {
    if (rule.type === "layer-statement") {
      if (layer === undefined)
        for (const [name] of rule.value.names) cascade.order.add(name!);
    } else if (rule.type === "layer-block") {
      const name =
        layer ?? rule.value.name?.[0] ?? `anonymous ${cascade.order.size}`;
      cascade.order.add(name);
      readCascade(rule.value.rules, cascade, name);
    } else if (
      rule.type === "media" ||
      rule.type === "supports" ||
      rule.type === "container"
    )
      readCascade(rule.value.rules, cascade, layer);
    else if (rule.type === "style") {
      cascade.utilities ||= layer === "utilities";
      if (isScopedReset(rule.value)) cascade.resets.push(layer);
    }
  }
}

export function checkResetLayer(file: string, css: string): string[] {
  const cascade: Cascade = { order: new Set(), resets: [], utilities: false };
  transform({
    filename: file,
    code: Buffer.from(css),
    errorRecovery: true,
    visitor: {
      StyleSheet({ rules }) {
        readCascade(rules, cascade);
      },
    },
  });
  if (!cascade.utilities) return [];
  const order = [...cascade.order];
  const fix =
    'Start packages/obsidian-kit/src/theme.css with "@layer theme, base, components, utilities;", keep the preflight under .zt-root in "@layer base", and name no layer before that statement.';
  if (cascade.resets.length === 0)
    return [
      `${file} holds the zt: utilities and no reset ".zt-root *" of padding and borders. ${fix}`,
    ];
  return cascade.resets
    .filter(
      (layer) =>
        layer === undefined ||
        order.indexOf(layer) >= order.indexOf("utilities"),
    )
    .map(
      (layer) =>
        `${file} holds the reset ".zt-root *" ${
          layer === undefined
            ? "outside the cascade layers"
            : `in the layer "${layer}", which is not before "utilities"`
        } (layers: ${order.join(", ")}), so it removes the spacing and the borders that the zt: utilities set. ${fix}`,
    );
}

const UTILITY_CLASS = regex("(?:^|[\"'\\s])([a-z]+):[a-z@[*-]", "g");

function namedPrefixes(mainJs: string): Set<string> {
  const prefixes = new Set<string>();
  walkScopes(parseSync("main.js", mainJs).program, ({ node }) => {
    const text =
      node.type === "TemplateElement"
        ? node.value.raw
        : node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : "";
    for (const match of text.matchAll(UTILITY_CLASS)) prefixes.add(match[1]!);
  });
  return prefixes;
}

export function checkUtilityPrefix(
  bundle: { readonly mainJs: string; readonly styles: string },
  own: string | undefined,
  prefixes: readonly string[],
): string[] {
  const named = namedPrefixes(bundle.mainJs);
  return prefixes
    .filter((prefix) => prefix !== own)
    .flatMap((prefix) => [
      ...(bundle.styles.includes(`.${prefix}\\:`)
        ? [
            `styles.css ships "${prefix}:" utilities of another plugin. In a vault with both plugins, the sheet that loads last then hides controls of the other plugin. Remove the import of the "${prefix}" theme.`,
          ]
        : []),
      ...(named.has(prefix)
        ? [
            `main.js names a "${prefix}:" class, which only another plugin ships. ${own ? `Use a "${own}:" utility` : "Use no utility"}, or an attribute such as "hidden".`,
          ]
        : []),
    ]);
}

const UTILITY_PREFIXES = Object.values<PublishedPlugin>(
  PUBLISHED_PLUGINS,
).flatMap(({ utilityPrefix }) => utilityPrefix ?? []);

interface StylesheetEntry {
  readonly stylesheet: string;
  readonly base: string;
  readonly prefix: string;
}

export const STYLESHEET_ENTRIES: readonly StylesheetEntry[] = [
  {
    stylesheet: "apps/obsidian/src/zt-main.css",
    base: "apps/obsidian",
    prefix: "zt",
  },
  {
    stylesheet: "packages/pdf-reader/src/core/styles/index.css",
    base: "packages/pdf-reader",
    prefix: "zpr",
  },
];

const UNSHIPPED_SOURCE =
  /\.(?:test|browser-test|bench)\.[cm]?[jt]sx?$|(?:^|\/)(?:__fixtures__|__snapshots__|__mocks__)\/|\.md$/;

export async function checkStyleSources(
  workspaceRoot: string,
  { stylesheet, base, prefix }: StylesheetEntry,
): Promise<string[]> {
  const from = join(workspaceRoot, stylesheet);
  const compiler = await compile(await readFile(from, "utf8"), {
    base: dirname(from),
    from,
    onDependency: () => {},
  });
  const root = compiler.root;
  const scanner = new Scanner({
    sources: [
      ...(root === null
        ? [{ base: join(workspaceRoot, base), pattern: "**/*", negated: false }]
        : root === "none"
          ? []
          : [{ ...root, negated: false }]),
      ...compiler.sources,
    ],
  });
  const candidates = scanner.scan();
  const held = scanner.files
    .map((file) => relative(workspaceRoot, file))
    .filter((file) => UNSHIPPED_SOURCE.test(file))
    .toSorted();
  return [
    ...(held.length === 0
      ? []
      : [
          `${stylesheet} scans ${held.length} test, fixture or Markdown files, so their class names compile into the shipped sheet, for example ${held.slice(0, 3).join(", ")}. Leave them out with an "@source not" rule.`,
        ]),
    ...importantCandidates((more) => compiler.build(more), candidates).map(
      (candidate) =>
        `${stylesheet} compiles "${candidate}" with !important, which a user snippet cannot override. Drop the important modifier, and in the feature's stylesheet ${outrankWithClass(prefix)}.`,
    ),
  ];
}

const important = /!\s*important/gi;

/** The candidates that add an !important declaration to the output of an incremental Tailwind build. */
export function importantCandidates(
  build: (candidates: string[]) => string,
  candidates: readonly string[],
): string[] {
  const count = (css: string) => css.match(important)?.length ?? 0;
  let declared = count(build([]));
  return candidates
    .filter((candidate) => candidate.includes("!"))
    .toSorted()
    .filter((candidate) => {
      const now = count(build([candidate]));
      const adds = now > declared;
      declared = now;
      return adds;
    });
}

export async function checkBundle(
  name: string,
  plugin: Pick<
    PublishedPlugin,
    | "profile"
    | "runtime"
    | "moduleLevelRuntime"
    | "developmentOnly"
    | "utilityPrefix"
  >,
  appDir: string,
): Promise<BundleReport> {
  const { profile } = plugin;
  const distDir = join(appDir, "dist");
  const mainJs = await readFile(join(distDir, "main.js"), "utf8");
  const styles = profile.builtFiles.includes("styles.css")
    ? await readFile(join(distDir, "styles.css"), "utf8")
    : "";
  const packageJson = JSON.parse(
    await readFile(join(appDir, "package.json"), "utf8"),
  ) as { obsidian?: { mobileFloor?: unknown }; mainBytes?: number };
  const pack = await profile.checkMain(mainJs, packageJson, appDir);
  const requires = checkRequires("main.js", mainJs, plugin.runtime);
  const builtins = await checkLoadedBuiltins("main.js", mainJs);
  const selectors = readSelectors("styles.css", styles, plugin.utilityPrefix);
  return {
    name,
    lines: [
      sizeLine("main.js", mainJs),
      sizeLine("styles.css", styles),
      builtins.line,
      ...pack.lines,
      ...selectors.notes,
    ],
    failures: [
      ...selectors.failures,
      ...(plugin.utilityPrefix === PUBLISHED_PLUGINS.desktop.utilityPrefix
        ? checkResetLayer("styles.css", styles)
        : []),
      ...checkUtilityPrefix(
        { mainJs, styles },
        plugin.utilityPrefix,
        UTILITY_PREFIXES,
      ),
      ...requires.failures,
      ...builtins.failures,
      ...nodeWorkerFailures("main.js", mainJs),
      ...(packageJson.obsidian?.mobileFloor
        ? await checkFloorLoad("main.js", mainJs)
        : []),
      ...(plugin.moduleLevelRuntime
        ? checkModuleLevelRequires("main.js", mainJs, plugin.moduleLevelRuntime)
        : []),
      ...developmentOnlyFailures(
        "main.js",
        mainJs,
        plugin.developmentOnly ?? [],
      ),
      ...pack.failures,
      ...(packageJson.mainBytes === undefined
        ? []
        : checkStatedSize(mainJs, packageJson.mainBytes)),
    ],
  };
}

export async function publishedBundleReports({
  name,
  plugin,
  appDir,
  line,
}: {
  name: string;
  plugin: PublishedPlugin;
  appDir: string;
  line: ReleaseLine;
}): Promise<BundleReport[]> {
  const bundle = await checkBundle(`${name}, ${line}`, plugin, appDir);
  if (!plugin.developmentOnly) return [bundle];
  const packaged = await bundleFile(
    join(appDir, BUNDLE_PACKAGE_DIR, "main.js"),
  );
  return [
    bundle,
    {
      name: `${name} packaged host, ${line}`,
      lines: ["checked development-only markers"],
      failures: developmentOnlyFailures(
        packaged.file,
        packaged.code,
        plugin.developmentOnly,
      ),
    },
  ];
}
