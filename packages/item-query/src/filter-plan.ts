import { dynamicRegExp } from "@zotlit/config/regex";
import {
  isIdentifierName,
  parseExpressionAst,
  parsePartialExpressionAst,
} from "@zotlit/filter-expression";
import type { BinaryOperator, ExpressionNode } from "@zotlit/filter-expression";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  Callee,
  FaultedFormulaRead,
  Fault,
  Receiver,
  Role,
  Span,
} from "./fault.ts";
import { methodsNamed, propertiesNamed } from "./filter-signatures.ts";
export type { Span } from "./fault.ts";
import type {
  FieldNeeds,
  FilterValueDefinition,
  QueryItem,
  FilterField,
} from "./fields.ts";
import { BUILT_IN_NAMES, itemFilterRegistry } from "./fields.ts";
import type { FunctionDefinition } from "./filter-functions.ts";
import {
  GLOBAL_FUNCTION_NAMES,
  GLOBAL_FUNCTIONS,
  IF_FUNCTION,
  methodOf,
  parameterAt,
  parameterTypes,
  propertyOf,
  takesType,
} from "./filter-functions.ts";
import type {
  FilterValue,
  FilterValueType,
  RecordValue,
} from "./filter-values.ts";
import { isQueryRecord } from "./filter-values.ts";
import { FORMULA_SEGMENT } from "./formulas.ts";
import { linearRegExp, regexpProblem } from "./linear-regexp.ts";
import { testMembership } from "./list-membership.ts";
import { literalProblem } from "./literal-limit.ts";
import type { MatchUse } from "./match-condition.ts";
import {
  conjuncts,
  MATCH,
  matchFault,
  matchPart,
  matchRead,
  mergeHits,
} from "./match-condition.ts";
import type { FilterNavigation } from "./record-field.ts";
import { LinearRegExp } from "./regexp-runtime.ts";
import type { QueryContext } from "./request.ts";
import type { HitCondition } from "./search.ts";
import type { LongForms, ShortForm } from "./short-forms.ts";
import { isShortForm } from "./short-forms.ts";
import { MAX_SEARCH_TEXT_LENGTH, searchTextLength } from "./text-limit.ts";
import type { WorkMeter } from "./work-budget.ts";
import { keyWork, WORK_UNITS } from "./work-budget.ts";

export type StaticType = FilterValueType | "unknown";

interface NodeBase extends Span {
  readonly valueType: StaticType;
  readonly recordDataset?: FilterNavigation<never>["dataset"];
}

export type FilterNode<Item = QueryItem> = NodeBase &
  (
    | { readonly kind: "literal"; readonly value: FilterValue }
    | { readonly kind: "list"; readonly elements: readonly FilterNode<Item>[] }
    | {
        readonly kind: "field";
        readonly name: string;
        readonly value: FilterValueDefinition<Item>;
      }
    | {
        readonly kind: "custom-field";
        readonly name: string;
        readonly bare: boolean;
        readonly value: FilterValueDefinition<Item>;
      }
    | {
        readonly kind: "binding";
        readonly name: string;
      }
    | {
        readonly kind: "element";
        readonly name: string;
        readonly subject: FilterNode<Item>;
        readonly scope: readonly string[];
        readonly expression: FilterNode<Item>;
        readonly args: readonly FilterNode<Item>[];
        /** Gives a list that is empty when the list of this node is, for a caller that asks no more. */
        readonly emptiness?: FilterValueDefinition<Item>["read"];
      }
    | {
        readonly kind: "unary";
        readonly operator: "!" | "-";
        readonly operand: FilterNode<Item>;
      }
    | {
        readonly kind: "binary";
        readonly operator: BinaryOperator;
        readonly left: FilterNode<Item>;
        readonly right: FilterNode<Item>;
      }
    | {
        readonly kind: "if";
        readonly condition: FilterNode<Item>;
        readonly whenTrue: FilterNode<Item>;
        readonly whenFalse: FilterNode<Item> | null;
      }
    | {
        readonly kind: "function";
        readonly name: string;
        readonly definition: FunctionDefinition;
        readonly args: readonly FilterNode<Item>[];
      }
    | {
        readonly kind: "method";
        readonly name: string;
        readonly subject: FilterNode<Item>;
        readonly args: readonly FilterNode<Item>[];
        readonly membership?: FunctionDefinition;
      }
    | {
        readonly kind: "property";
        readonly read?: (subject: FilterValue, work?: WorkMeter) => FilterValue;
        readonly name: string;
        readonly subject: FilterNode<Item>;
      }
    | {
        readonly kind: "index";
        readonly subject: FilterNode<Item>;
        readonly index: FilterNode<Item>;
      }
    | {
        readonly kind: "formula";
        readonly name: string;
        readonly root: FilterNode<Item>;
      }
  );

export interface FilterPlan<Item = QueryItem, Needs = FieldNeeds> {
  readonly root: FilterNode<Item>;
  readonly warnings: readonly Extract<Fault, { kind: "constant" }>[];
  readonly needs: readonly Needs[];
  readonly customFields: readonly FilterCustomFieldUse[];
  readonly matchHit?: HitCondition;
}

interface FilterCustomFieldUse extends Span {
  readonly name: string;
  readonly bare: boolean;
  readonly deferred?: Extract<Fault, { kind: "unknown" }>;
  readonly dotted?: Span & { readonly name: string };
}

export type FilterFailure = Extract<
  Fault,
  {
    readonly kind:
      | "plain"
      | "custom-key"
      | "unknown"
      | "arity"
      | "argument-type"
      | "operand-type"
      | "unreadable"
      | "formula-cycle";
  }
> & { readonly at: Span };

export interface FormulaRead<Item, Needs> {
  readonly root: FilterNode<Item>;
  readonly needs: readonly Needs[];
}

export type FormulaResolver<Item, Needs> = (
  name: string,
  at: Span,
) => FormulaRead<Item, Needs> | FilterFailure | FaultedFormulaRead;
export type FilterProblem =
  | FilterFailure
  | Extract<Fault, { readonly kind: "syntax" }>;

class Invalid extends Error {
  readonly problem: FilterFailure | FaultedFormulaRead;

  constructor(problem: FilterFailure | FaultedFormulaRead) {
    super(problem.kind);
    this.problem = problem;
  }
}

const quote = (text: string): string => JSON.stringify(text);

export interface FilterRegistry<Item, Needs = FieldNeeds> {
  readonly field: (name: string) => FilterField<Item, Needs> | undefined;
  readonly emptinessField?: FilterRegistry<Item, Needs>["field"];
  readonly filterEmptinessField?: (
    node: FilterNode<never>,
  ) => FilterField<Item, Needs> | undefined;
  readonly custom: (name: string) => {
    value: FilterValueDefinition<Item>;
    needs: Needs;
  };
  readonly prefix?: string;
  readonly equalityField?: (name: string, literal: string) => string;
  readonly longForms?: LongForms;
}

const anyItemRegistry: FilterRegistry<never, unknown> = itemFilterRegistry;

export interface PlanFilterOptions<Item, Needs> {
  readonly registry?: FilterRegistry<Item, Needs>;
  readonly context?: QueryContext | undefined;
  readonly formula?: FormulaResolver<Item, Needs> | undefined;
  readonly match?: MatchUse | undefined;
  /** For a filter whose literals hold values that the caller already read, not text that a person wrote. */
  readonly longLiterals?: boolean | undefined;
}

export function planFilter<Item = QueryItem, Needs = FieldNeeds>(
  text: string,
  options?: PlanFilterOptions<Item, Needs> & { readonly formula?: undefined },
): FilterPlan<Item, Needs> | FilterProblem;
export function planFilter<Item = QueryItem, Needs = FieldNeeds>(
  text: string,
  options: PlanFilterOptions<Item, Needs>,
): FilterPlan<Item, Needs> | FilterProblem | FaultedFormulaRead;
export function planFilter<Item = QueryItem, Needs = FieldNeeds>(
  text: string,
  {
    registry = anyItemRegistry as FilterRegistry<Item, Needs>,
    context,
    formula,
    match,
    longLiterals = false,
  }: PlanFilterOptions<Item, Needs> = {},
): FilterPlan<Item, Needs> | FilterProblem | FaultedFormulaRead {
  const parsed = parseExpressionAst(text);
  if (parsed.ast === null)
    return parsed.error === null
      ? {
          kind: "plain",
          code: "invalid-filter",
          at: parsed.tooDeep,
          reason: ["depth"],
        }
      : { kind: "syntax", fault: parsed.error };
  const { ast } = parsed;
  const oversized = longLiterals
    ? undefined
    : literalProblem(ast, (name) => {
        const field = registry.field(name);
        return field?.filterable ? field.value.type : undefined;
      });
  if (oversized) return oversized;
  const lifted =
    match === "lift"
      ? conjuncts(ast).filter((part) => matchRead(part) !== null)
      : [];
  const hits: HitCondition[] = [];
  for (const part of lifted) {
    const hit = matchPart(part, customForm(registry.prefix, MATCH));
    if ("kind" in hit) return hit;
    hits.push(hit);
  }
  const needs: Needs[] = [];
  const customFields: FilterCustomFieldUse[] = [];
  try {
    const warnings: Extract<Fault, { kind: "constant" }>[] = [];
    const root = new Validator({ needs, customFields, warnings }, registry, {
      context,
      formula,
      match,
      lifted: new Set(lifted),
    }).node(ast);
    warnings.sort((a, b) => a.at.from - b.at.from);
    const hit = mergeHits(hits);
    return {
      root,
      needs: [...new Set(needs)],
      customFields,
      warnings,
      ...(hit && { matchHit: hit }),
    };
  } catch (thrown) {
    if (thrown instanceof Invalid) return thrown.problem;
    throw thrown;
  }
}

export interface PlannedSubexpression {
  readonly valueType: StaticType;
  readonly member?: (name: string) => StaticType | undefined;
  readonly names?: readonly string[];
}

export const CONTEXT_RECORD_MEMBERS: readonly string[] = ["indexedKey", "key"];

export function planSubexpression<Item, Needs>(
  text: string,
  at: Span,
  {
    registry = anyItemRegistry as FilterRegistry<Item, Needs>,
    context,
    formula,
  }: PlanFilterOptions<Item, Needs>,
): PlannedSubexpression | undefined {
  const ast = parsePartialExpressionAst(text, { typing: at });
  if (!ast) return undefined;
  let node: FilterNode<Item> | undefined;
  const validator = new Validator<Item, Needs>(
    { needs: [], customFields: [], warnings: [] },
    registry,
    {
      context,
      formula,
      observe: (planned, filter) => {
        if (planned.from === at.from && planned.to === at.to) node = filter;
      },
    },
  );
  try {
    validator.node(ast);
  } catch (thrown) {
    if (!(thrown instanceof Invalid)) throw thrown;
  }
  if (!node) return undefined;
  const navigation = validator.navigation(node);
  const members = navigation?.member;
  if (members)
    return {
      valueType: node.valueType,
      ...(navigation.names && { names: navigation.names }),
      member: (name) => {
        if (name === "custom") return undefined;
        const field = members(name);
        return field?.filterable && !field.customField
          ? field.value.type
          : undefined;
      },
    };
  if (node.kind === "literal" && node.recordDataset)
    return {
      valueType: node.valueType,
      member: (name) =>
        CONTEXT_RECORD_MEMBERS.includes(name) ? "string" : undefined,
      names: CONTEXT_RECORD_MEMBERS,
    };
  return { valueType: node.valueType };
}

export function hasBareForm(customFieldName: string): boolean {
  return (
    !RESERVED_NAMES.has(customFieldName) && isIdentifierName(customFieldName)
  );
}

const RESERVED_NAMES: ReadonlySet<string> = new Set([
  "this",
  MATCH,
  FORMULA_SEGMENT,
  ...BUILT_IN_NAMES,
  ...GLOBAL_FUNCTION_NAMES,
]);

const customForm = (prefix: string | undefined, name: string): string =>
  `${prefix ? `${prefix}.` : ""}custom.${name}`;

function fail(fault: FilterFailure | FaultedFormulaRead): never {
  throw new Invalid(fault);
}

const arity = (
  callee: Callee,
  at: Span,
  given: number,
): Extract<Fault, { readonly kind: "arity" }> => ({
  kind: "arity",
  callee,
  at,
  given,
});

const argumentType = <Item>(
  callee: Callee,
  args: readonly FilterNode<Item>[],
  wrong: {
    readonly index: number;
    readonly found: string;
    readonly expected: string;
  },
): Extract<Fault, { readonly kind: "argument-type" }> => ({
  kind: "argument-type",
  callee,
  at: { from: args[wrong.index]!.from, to: args[wrong.index]!.to },
  ...wrong,
});

const operandType = <Item>(
  operator: string,
  operands: readonly FilterNode<Item>[],
  at: Span,
): Extract<Fault, { readonly kind: "operand-type" }> => ({
  kind: "operand-type",
  operator,
  operands: operands.map(receiver),
  at: { from: at.from, to: at.to },
});

function takesOperands(
  operator: BinaryOperator,
  left: Exclude<FilterValueType, "null">,
  right: Exclude<FilterValueType, "null">,
): boolean {
  const numbers = left === "number" && right === "number";
  switch (operator) {
    case "+":
      return (
        numbers ||
        left === "string" ||
        right === "string" ||
        (left === "list" && right === "list") ||
        (left === "date" && right === "duration") ||
        (left === "duration" && right === "date")
      );
    case "-":
      return numbers || (left === "date" && right === "duration");
    case "*":
    case "/":
    case "%":
      return numbers;
    default:
      return true;
  }
}

const unreadable = (
  name: string,
  at: Span,
): Extract<Fault, { readonly kind: "unreadable" }> => ({
  kind: "unreadable",
  name,
  at,
});
function unknown(fact: {
  readonly role: Role;
  readonly name: string;
  readonly at: Span;
  readonly receiver?: Receiver;
}): FilterFailure {
  const { role, name, at, receiver } = fact;
  return {
    kind: "unknown",
    role,
    name,
    at: { from: at.from, to: at.to },
    ...(receiver ? { receiver } : {}),
  };
}

function receiver<Item>(subject: FilterNode<Item>): Receiver {
  const field = receiverField(subject);
  return {
    type: subject.valueType,
    at: { from: subject.from, to: subject.to },
    ...(field ? { field } : {}),
  };
}

function receiverField<Item>(node: FilterNode<Item>): string | undefined {
  switch (node.kind) {
    case "field":
      return node.name;
    case "element":
    case "method":
    case "property":
    case "index":
      return receiverField(node.subject);
    default:
      return undefined;
  }
}

function takesCount(
  definition: Pick<FunctionDefinition, "parameters" | "optional" | "rest">,
  count: number,
): boolean {
  const least = definition.parameters.length;
  const most = least + (definition.optional?.length ?? 0);
  return count >= least && (definition.rest !== undefined || count <= most);
}

function isDefinite(
  type: StaticType,
): type is Exclude<FilterValueType, "null"> {
  return type !== "unknown" && type !== "null";
}

function mismatch<Item>(
  definition: Pick<FunctionDefinition, "parameters" | "optional" | "rest">,
  args: readonly FilterNode<Item>[],
): { index: number; found: string; expected: string } | null {
  for (const [index, arg] of args.entries()) {
    const parameter = parameterAt(definition, index);
    if (!parameter) continue;
    if (isDefinite(arg.valueType) && !takesType(parameter, arg.valueType)) {
      return {
        index,
        found: `a ${arg.valueType}`,
        expected: parameterTypes(parameter)
          .map((type) => `a ${type}`)
          .join(" or "),
      };
    }
    if (
      parameter.values &&
      arg.kind === "literal" &&
      typeof arg.value === "string" &&
      !parameter.values.includes(arg.value)
    ) {
      return {
        index,
        found: quote(arg.value),
        expected: `one of ${parameter.values.map(quote).join(", ")}`,
      };
    }
    if (
      parameter.search !== undefined &&
      arg.kind === "literal" &&
      typeof arg.value === "string"
    ) {
      const length = searchTextLength(arg.value, parameter.search);
      const after = parameter.search === "folded" ? " after fold" : "";
      if (length > MAX_SEARCH_TEXT_LENGTH)
        return {
          index,
          found: `a text of ${length} UTF-16 code units${after}`,
          expected: `a text of at most ${MAX_SEARCH_TEXT_LENGTH} UTF-16 code units${after}`,
        };
    }
  }
  return null;
}

class Validator<Item, Needs> {
  readonly context: QueryContext | undefined;
  readonly formula: FormulaResolver<Item, Needs> | undefined;
  readonly #needs: Needs[];
  readonly #customFields: FilterCustomFieldUse[];
  readonly #warnings: Extract<Fault, { kind: "constant" }>[];
  readonly #patterns = new Map<string, LinearRegExp>();
  readonly #scopes: (readonly string[])[] = [];
  readonly #elements: (FilterNavigation<Needs> | undefined)[] = [];
  readonly #navigation = new WeakMap<
    FilterNode<Item>,
    FilterNavigation<Needs>
  >();

  navigation(node: FilterNode<Item>): FilterNavigation<Needs> | undefined {
    return this.#navigation.get(node);
  }

  #track(
    node: FilterNode<Item>,
    navigation?: FilterNavigation<Needs>,
  ): FilterNode<Item> {
    const tracked = navigation?.dataset
      ? { ...node, recordDataset: navigation.dataset }
      : node;
    if (navigation) this.#navigation.set(tracked, navigation);
    return tracked;
  }

  #mergeNavigation(
    left: FilterNavigation<Needs> | undefined,
    right: FilterNavigation<Needs> | undefined,
  ): FilterNavigation<Needs> | undefined {
    if (!left || !right) return undefined;
    if (left.element && right.element) {
      const element = this.#mergeNavigation(left.element, right.element);
      return element ? { element } : undefined;
    }
    if (left.dataset !== right.dataset || !left.member || !right.member)
      return undefined;
    return {
      dataset: left.dataset,
      equalityField: left.equalityField,
      ...(left.names && right.names && { names: left.names }),
      member: (name) => {
        const a = left.member?.(name);
        const b = right.member?.(name);
        if (!a?.filterable || !b?.filterable) return a;
        this.#needs.push(b.needs);
        return {
          ...a,
          navigation: this.#mergeNavigation(a.navigation, b.navigation),
        };
      },
    };
  }

  readonly registry: FilterRegistry<Item, Needs>;

  constructor(
    {
      needs,
      customFields,
      warnings,
    }: {
      needs: Needs[];
      customFields: FilterCustomFieldUse[];
      warnings: Extract<Fault, { kind: "constant" }>[];
    },
    registry: FilterRegistry<Item, Needs>,
    {
      context,
      formula,
      observe,
      match,
      lifted = new Set(),
    }: {
      context: QueryContext | undefined;
      formula: FormulaResolver<Item, Needs> | undefined;
      observe?: (ast: ExpressionNode, node: FilterNode<Item>) => void;
      match?: MatchUse | undefined;
      lifted?: ReadonlySet<ExpressionNode>;
    },
  ) {
    this.registry = registry;

    this.context = context;
    this.formula = formula;
    this.#match = match;
    this.#lifted = lifted;
    this.#needs = needs;
    this.#customFields = customFields;
    this.#warnings = warnings;
    this.#observe = observe;
  }

  readonly #observe:
    | ((ast: ExpressionNode, node: FilterNode<Item>) => void)
    | undefined;

  readonly #match: MatchUse | undefined;
  readonly #lifted: ReadonlySet<ExpressionNode>;

  readonly #testedForEmpty = new Set<ExpressionNode>();

  node(ast: ExpressionNode): FilterNode<Item> {
    const tested = listTestedForEmpty(ast);
    if (tested) this.#testedForEmpty.add(tested);
    const planned = this.#lifted.has(ast)
      ? {
          ...literal({ from: ast.from, to: ast.to }, true),
          valueType: "boolean" as const,
        }
      : this.#plan(ast);
    this.#observe?.(ast, planned);
    return planned;
  }

  #plan(ast: ExpressionNode): FilterNode<Item> {
    const { from, to } = ast;
    const span = { from, to };
    switch (ast.type) {
      case "group":
        return this.node(ast.expression);
      case "null":
        return { ...span, kind: "literal", value: null, valueType: "null" };
      case "boolean":
        return { ...literal(span, ast.value), valueType: "boolean" };
      case "number":
        return { ...literal(span, ast.value), valueType: "number" };
      case "string":
        return { ...literal(span, ast.value), valueType: "string" };
      case "regexp":
        return {
          ...literal(span, { type: "regexp", regexp: this.#regexp(ast) }),
          valueType: "regexp",
        };
      case "array":
        return {
          ...span,
          kind: "list",
          elements: ast.elements.map((element) => this.node(element)),
          valueType: "list",
        };
      case "identifier":
        return this.#identifier(
          ast.name,
          span,
          this.#testedForEmpty.has(ast)
            ? this.registry.emptinessField?.(ast.name)
            : undefined,
        );
      case "unary": {
        const operand = this.node(ast.operand);
        if (
          ast.operator === "-" &&
          isDefinite(operand.valueType) &&
          operand.valueType !== "number"
        ) {
          fail(operandType("-", [operand], span));
        }
        return {
          ...span,
          kind: "unary",
          operator: ast.operator,
          operand,
          valueType: ast.operator === "!" ? "boolean" : "number",
        };
      }
      case "binary": {
        const planned = this.#needs.length;
        let left = this.node(ast.left);
        let right = this.node(ast.right);
        if (ast.operator === "==" || ast.operator === "!=") {
          const replace = (
            field: FilterNode<Item>,
            literal: FilterNode<Item>,
          ) => {
            if (literal.kind !== "literal" || typeof literal.value !== "string")
              return field;
            if (field.kind === "field") {
              const name =
                this.registry.equalityField?.(field.name, literal.value) ??
                field.name;
              return name === field.name
                ? field
                : this.#identifier(name, field);
            }
            if (field.kind === "property") {
              const name =
                this.#navigation
                  .get(field.subject)
                  ?.equalityField?.(field.name, literal.value) ?? field.name;
              return name === field.name
                ? field
                : this.#property(field.subject, name, field);
            }
            return field;
          };
          left = replace(left, right);
          right = replace(right, left);
          const byKey = (field: FilterNode<Item>, other: FilterNode<Item>) =>
            field.kind === "field" &&
            field.recordDataset !== undefined &&
            other.kind === "literal" &&
            other.recordDataset === field.recordDataset &&
            isQueryRecord(other.value);
          const keyed = byKey(left, right)
            ? ([left, right] as const)
            : byKey(right, left)
              ? ([right, left] as const)
              : null;
          if (keyed) {
            const [field, record] = keyed;
            this.#needs.length = planned;
            const keyField = this.#identifier(
              `${(field as { name: string }).name}.indexedKey`,
              field,
            );
            const key: FilterNode<Item> = {
              ...literal(
                record,
                (record as { value: RecordValue }).value.read("indexedKey"),
              ),
              valueType: "string",
            };
            [left, right] = field === left ? [keyField, key] : [key, keyField];
          }
        }
        if (
          isDefinite(left.valueType) &&
          isDefinite(right.valueType) &&
          !takesOperands(ast.operator, left.valueType, right.valueType)
        ) {
          fail(operandType(ast.operator, [left, right], span));
        }
        const equality = ast.operator === "==" || ast.operator === "!=";
        const ordering = ["<", "<=", ">", ">="].includes(ast.operator);
        const nonNull = (node: FilterNode<Item>) =>
          node.kind === "list" ||
          (node.kind === "literal" && node.value !== null);
        if (
          (ordering || (equality && (nonNull(left) || nonNull(right)))) &&
          left.valueType !== "unknown" &&
          right.valueType !== "unknown" &&
          left.valueType !== right.valueType
        ) {
          this.#warnings.push({
            kind: "constant",
            value: ast.operator === "!=",
            operator: ast.operator,
            left: {
              type: left.valueType,
              at: { from: ast.left.from, to: ast.left.to },
            },
            right: {
              type: right.valueType,
              at: { from: ast.right.from, to: ast.right.to },
            },
            at: span,
          });
        }
        return {
          ...span,
          kind: "binary",
          operator: ast.operator,
          left,
          right,
          valueType: binaryType(ast.operator, left.valueType, right.valueType),
        };
      }
      case "object-access": {
        const object = ast.object;
        if (isThis(object)) return this.#contextRecord(ast.property, span);
        if (
          object.type === "identifier" &&
          object.name === FORMULA_SEGMENT &&
          !this.#scopes.some((scope) => scope.includes(object.name))
        ) {
          return this.#formula(ast.property, span);
        }
        if (object.type === "object-access" && isThis(object.object)) {
          const record = this.#contextRecord(object.property, object);
          return this.#contextMember(record, ast.property, span);
        }
        if (
          object.type === "identifier" &&
          !this.#scopes.some((scope) => scope.includes(object.name)) &&
          (object.name === this.registry.prefix ||
            this.registry.field(`${object.name}.${ast.property}`) !== undefined)
        ) {
          return this.#identifier(`${object.name}.${ast.property}`, span);
        }
        if (this.#isCustomRoot(ast.object)) {
          return this.#customField(ast.property, span, false);
        }
        if (
          object.type === "identifier" &&
          object.name === MATCH &&
          !this.#scopes.some((scope) => scope.includes(MATCH))
        )
          return fail(
            matchFault(this.#match === "no-search" ? "no-search" : "place", {
              from: object.from,
              to: object.to,
            }),
          );
        return this.#objectAccess(ast, span);
      }
      case "array-access": {
        if (this.#isCustomRoot(ast.object)) {
          if (ast.index.type !== "string") {
            return fail({
              kind: "custom-key",
              at: { from: ast.index.from, to: ast.index.to },
            });
          }
          return this.#customField(ast.index.value, span, false);
        }
        const subject = this.node(ast.object);
        if (
          ast.index.type === "string" &&
          this.#navigation.get(subject)?.member
        )
          return this.#property(subject, ast.index.value, span);
        return this.#track(
          {
            ...span,
            kind: "index",
            subject,
            index: this.node(ast.index),
            valueType: "unknown",
          },
          this.#navigation.get(subject)?.element,
        );
      }
      case "call":
        return this.#call(ast, span);
    }
  }

  #objectAccess(
    ast: Extract<ExpressionNode, { type: "object-access" }>,
    span: Span,
  ): FilterNode<Item> {
    const subject = this.node(ast.object);
    let root: ExpressionNode = ast;
    const parts: string[] = [];
    while (root.type === "object-access") {
      parts.unshift(root.property);
      root = root.object;
    }
    if (
      root.type === "identifier" &&
      root.name !== "custom" &&
      root.name !== this.registry.prefix
    )
      parts.unshift(root.name);
    if (
      this.registry.prefix &&
      root.type === "identifier" &&
      root.name === this.registry.prefix &&
      parts[0] === "custom"
    )
      parts.shift();
    const useIndex =
      root.type === "identifier"
        ? this.#customFields.findIndex((use) => use.from === root.from)
        : -1;
    const use = this.#customFields[useIndex];
    let deferred = use?.deferred;
    if (!deferred) {
      try {
        const property = this.#property(subject, ast.property, span);
        if (use)
          this.#customFields[useIndex] = {
            ...use,
            dotted: { ...span, name: parts.join(".") },
          };
        return property;
      } catch (error) {
        if (
          !(error instanceof Invalid) ||
          error.problem.kind !== "unknown" ||
          error.problem.role !== "property" ||
          !use
        )
          throw error;
        deferred = error.problem;
      }
    }
    const name = parts.join(".");
    this.#customFields[useIndex] = { ...span, name, bare: use!.bare, deferred };
    return {
      ...span,
      kind: "property",
      name: ast.property,
      subject,
      valueType: "unknown",
    };
  }

  #regexp(ast: Extract<ExpressionNode, { type: "regexp" }>): RegExp {
    const at = { from: ast.from, to: ast.to };
    const literal = `/${ast.source}/${ast.flags}`;
    const compiled = this.#patterns.get(literal);
    if (compiled) return new LinearRegExp(compiled, ast.flags);
    try {
      dynamicRegExp(
        "a pattern that the user wrote in the filter",
        ast.source,
        ast.flags,
      );
    } catch {
      return fail({
        kind: "plain",
        code: "invalid-filter",
        at,
        reason: ["invalid-regexp", literal, regexpProblem(literal)],
      });
    }
    const linear = linearRegExp(ast.source, ast.flags);
    if (linear instanceof RegExp) {
      this.#patterns.set(literal, linear);
      return linear;
    }
    return fail({
      kind: "plain",
      code: "unsupported-regexp",
      at,
      reason: ["unsupported-regexp", literal, linear],
    });
  }

  #identifier(
    name: string,
    span: Span,
    field = this.registry.field(name),
  ): FilterNode<Item> {
    if (this.#scopes.some((scope) => scope.includes(name))) {
      const navigation = name === "value" ? this.#elements.at(-1) : undefined;
      return this.#track(
        {
          ...span,
          kind: "binding",
          name,
          valueType:
            name === "index"
              ? "number"
              : navigation?.member
                ? "record"
                : "unknown",
        },
        navigation,
      );
    }
    if (name === MATCH)
      return fail(
        matchFault(
          this.#match === "no-search" ? "no-search" : "place",
          span,
          customForm(this.registry.prefix, MATCH),
        ),
      );
    if (name === "this") {
      return fail({
        kind: "plain",
        code: this.context ? "invalid-filter" : "unbound-context",
        at: span,
        reason: ["context", !!this.context],
      });
    }
    if (field?.filterable) {
      this.#needs.push(field.needs);
      return this.#track(
        {
          ...span,
          kind: "field",
          name,
          value: field.value,
          valueType: field.value.type,
        },
        field.navigation,
      );
    }
    if (name === FORMULA_SEGMENT) return this.#formula("", span);
    if (name === "custom") {
      return fail(unreadable(name, span));
    }
    if (field) {
      return fail(unreadable(name, span));
    }
    if (GLOBAL_FUNCTION_NAMES.includes(name)) {
      return fail(unknown({ role: "field", name, at: span }));
    }
    if (this.registry.prefix && !name.startsWith(`${this.registry.prefix}.`)) {
      return fail(unknown({ role: "field", name, at: span }));
    }
    return this.#customField(
      this.registry.prefix ? name.slice(this.registry.prefix.length + 1) : name,
      span,
      true,
    );
  }

  #formula(name: string, span: Span): FilterNode<Item> {
    const read = this.formula?.(name, span) ?? {
      kind: "unknown",
      role: "formula",
      name,
      at: span,
    };
    if ("kind" in read) return fail(read);
    this.#needs.push(...read.needs);
    return {
      ...span,
      kind: "formula",
      name,
      root: read.root,
      valueType: read.root.valueType,
    };
  }

  #contextRecord(member: string, span: Span): FilterNode<Item> {
    if (member !== "item" && member !== "attachment") {
      return fail({
        kind: "plain",
        code: "unknown-property",
        at: span,
        reason: ["context-member", member],
      });
    }

    const key = this.context?.[member];
    if (key === undefined) {
      return fail({
        kind: "plain",
        code: "unbound-context",
        at: span,
        reason: ["unbound", member],
      });
    }
    const dataset = member === "item" ? "items" : "attachments";
    const value: RecordValue = {
      type: "record",
      identity: `${dataset}:${key}`,
      read: (name) =>
        name === "indexedKey"
          ? key
          : name === "key"
            ? (parseIndexedKey(key)?.key ?? null)
            : null,
    };
    return {
      ...literal(span, value),
      valueType: "record",
      recordDataset: dataset,
    };
  }

  #contextMember(
    record: FilterNode<Item>,
    name: string,
    span: Span,
  ): FilterNode<Item> {
    const subject = (record as { value: RecordValue }).value;
    if (!CONTEXT_RECORD_MEMBERS.includes(name)) {
      const at = { from: span.to - name.length, to: span.to };
      return fail({
        kind: "plain",
        code: "unknown-property",
        at,
        reason: ["context-field", name],
      });
    }
    return { ...literal(span, subject.read(name)), valueType: "string" };
  }

  #isCustomRoot(ast: ExpressionNode): boolean {
    if (!this.registry.prefix) return isCustomRoot(ast);
    return (
      ast.type === "object-access" &&
      ast.property === "custom" &&
      ast.object.type === "identifier" &&
      ast.object.name === this.registry.prefix
    );
  }

  #customField(name: string, span: Span, bare: boolean): FilterNode<Item> {
    const { value, needs } = this.registry.custom(name);
    this.#needs.push(needs);
    this.#customFields.push({ ...span, name, bare });
    return {
      ...span,
      kind: "custom-field",
      name,
      bare,
      value,
      valueType: value.type,
    };
  }

  #property(
    subject: FilterNode<Item>,
    name: string,
    span: Span,
  ): FilterNode<Item> {
    const member = this.#navigation.get(subject)?.member;
    const nameSpan = { from: span.to - name.length, to: span.to };
    if (member) {
      const field = member(name);
      if (!field)
        return fail(
          unknown({
            role: "property",
            name,
            at: nameSpan,
            receiver: receiver(subject),
          }),
        );
      if (!field.filterable) return fail(unreadable(name, span));
      this.#needs.push(field.needs);
      if (field.customField)
        this.#customFields.push({
          ...span,
          name: field.customField,
          bare: false,
        });
      return this.#track(
        {
          ...span,
          kind: "property",
          name,
          subject,
          read: field.value.read,
          valueType: field.value.type,
        },
        field.navigation,
      );
    }
    const named = propertiesNamed(name);
    if (named.length === 0) {
      return fail(
        unknown({
          role: "property",
          name,
          at: nameSpan,
          receiver: receiver(subject),
        }),
      );
    }
    const type = subject.valueType;
    if (isDefinite(type) && !propertyOf(type, name)) {
      return fail(
        unknown({
          role: "property",
          name,
          at: nameSpan,
          receiver: receiver(subject),
        }),
      );
    }
    return {
      ...span,
      kind: "property",
      name,
      subject,
      valueType: commonType(named.map(([, property]) => property.returns)),
    };
  }

  #call(
    ast: Extract<ExpressionNode, { type: "call" }>,
    span: Span,
  ): FilterNode<Item> {
    const { callee } = ast;
    if (callee.type === "identifier") {
      return this.#globalCall(
        { name: callee.name, nameSpan: callee, args: ast.args },
        span,
      );
    }
    if (callee.type === "object-access") {
      const nameSpan = {
        from: callee.to - callee.property.length,
        to: callee.to,
      };
      const planned = this.#needs.length;
      const subject = this.node(callee.object);
      const call = { name: callee.property, nameSpan, subject };
      if (methodsNamed(call.name).some(([, method]) => method.scope)) {
        const element = this.#elementCall({ ...call, args: ast.args }, span);
        const field = this.#testedForEmpty.has(ast)
          ? this.registry.filterEmptinessField?.(element)
          : undefined;
        if (!field?.filterable || element.kind !== "element") return element;
        this.#needs.length = planned;
        this.#needs.push(field.needs);
        return this.#track(
          { ...element, emptiness: field.value.read },
          this.#navigation.get(element),
        );
      }
      const args = ast.args.map((arg) => this.node(arg));
      return this.#methodCall({ ...call, args }, span);
    }
    return fail({
      kind: "plain",
      code: "invalid-filter",
      at: { from: callee.from, to: callee.to },
      reason: ["call"],
    });
  }

  #globalCall(
    call: { name: string; nameSpan: Span; args: readonly ExpressionNode[] },
    span: Span,
  ): FilterNode<Item> {
    const { name, nameSpan } = call;
    const definition = name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(name);
    if (!definition) {
      return fail(unknown({ role: "global", name, at: nameSpan }));
    }
    const args = call.args.map((arg) => this.node(arg));
    if (!takesCount(definition, args.length)) {
      return fail(arity({ name }, span, args.length));
    }
    const wrong = mismatch(definition, args);
    if (wrong) {
      return fail(argumentType({ name }, args, wrong));
    }
    if (name === "if") {
      const [condition, whenTrue, whenFalse = null] = args;
      const empty = (node: FilterNode<Item> | null) =>
        node?.kind === "list" && node.elements.length === 0;
      const trueNavigation = this.#navigation.get(whenTrue!);
      const falseNavigation = whenFalse
        ? this.#navigation.get(whenFalse)
        : undefined;
      return this.#track(
        {
          ...span,
          kind: "if",
          condition: condition!,
          whenTrue: whenTrue!,
          whenFalse,
          valueType:
            whenFalse && whenFalse.valueType === whenTrue!.valueType
              ? whenTrue!.valueType
              : "unknown",
        },
        empty(whenTrue!)
          ? falseNavigation
          : empty(whenFalse)
            ? trueNavigation
            : this.#mergeNavigation(trueNavigation, falseNavigation),
      );
    }
    if (isShortForm(name))
      return this.#shortForm({ name, nameSpan, args }, span);
    const global = definition as FunctionDefinition;
    return {
      ...span,
      kind: "function",
      name,
      definition: global,
      args,
      valueType: global.returns ?? "unknown",
    };
  }

  #shortForm(
    {
      name,
      nameSpan,
      args,
    }: {
      name: ShortForm;
      nameSpan: Span;
      args: readonly FilterNode<Item>[];
    },
    span: Span,
  ): FilterNode<Item> {
    const forms = this.registry.longForms;
    if (!forms) return fail(unknown({ role: "global", name, at: nameSpan }));
    const values = args.flatMap((arg) =>
      arg.kind === "literal" && typeof arg.value === "string"
        ? [arg.value]
        : [],
    );
    if (values.length === 0 || values.length < args.length)
      return fail({
        kind: "plain",
        code: "invalid-filter",
        at: span,
        reason: ["short-form", name],
      });
    const parsed = parseExpressionAst(forms[name](values));
    if (parsed.ast === null)
      throw new Error(`The long form of ${name} does not parse.`);
    return this.node(spanned(parsed.ast, span));
  }

  #candidates(
    name: string,
    nameSpan: Span,
    subject: FilterNode<Item>,
  ): readonly FunctionDefinition[] {
    const named = methodsNamed(name);
    if (named.length === 0) {
      return fail(
        unknown({
          role: "method",
          name,
          at: nameSpan,
          receiver: receiver(subject),
        }),
      );
    }
    const type = subject.valueType;
    if (!isDefinite(type)) return named.map(([, method]) => method);
    const method = methodOf(type, name);
    if (!method) {
      return fail(
        unknown({
          role: "method",
          name,
          at: nameSpan,
          receiver: receiver(subject),
        }),
      );
    }
    return [method];
  }

  #elementCall(
    call: {
      name: string;
      nameSpan: Span;
      subject: FilterNode<Item>;
      args: readonly ExpressionNode[];
    },
    span: Span,
  ): FilterNode<Item> {
    const { name, nameSpan, subject } = call;
    const definition = this.#candidates(name, nameSpan, subject).find(
      (method) => method.scope,
    );
    const scope = definition?.scope;
    if (!definition || !scope) {
      const args = call.args.map((arg) => this.node(arg));
      return this.#methodCall({ ...call, args }, span);
    }
    const [first, ...others] = call.args;
    let expression: FilterNode<Item> | null = null;
    if (first) {
      this.#scopes.push(scope);
      this.#elements.push(this.#navigation.get(subject)?.element);
      try {
        expression = this.node(first);
      } finally {
        this.#scopes.pop();
        this.#elements.pop();
      }
    }
    const args = others.map((arg) => this.node(arg));
    if (!expression || !takesCount(definition, args.length + 1)) {
      return fail(arity(this.#callee(name, subject), span, call.args.length));
    }
    return this.#track(
      {
        ...span,
        kind: "element",
        name,
        subject,
        scope,
        expression,
        args,
        valueType: definition.returns ?? "unknown",
      },
      name === "filter"
        ? this.#navigation.get(subject)
        : name === "map"
          ? { element: this.#navigation.get(expression) }
          : undefined,
    );
  }

  #methodCall(
    call: {
      name: string;
      nameSpan: Span;
      subject: FilterNode<Item>;
      args: readonly FilterNode<Item>[];
    },
    span: Span,
  ): FilterNode<Item> {
    const { name, nameSpan, subject, args } = call;
    const candidates = this.#candidates(name, nameSpan, subject);
    if (name === "named" && (args.length === 0 || args.some(isBlank))) {
      const called = `${receiverField(subject) ?? "value"}.named`;
      return fail({
        kind: "plain",
        code: "wrong-argument-count",
        at: span,
        reason: ["names", called],
      });
    }
    const fitting = candidates.filter((method) =>
      takesCount(method, args.length),
    );
    if (fitting.length === 0) {
      return fail(arity(this.#callee(name, subject), span, args.length));
    }
    if (fitting.every((method) => mismatch(method, args) !== null)) {
      const wrong = mismatch(fitting[0]!, args)!;
      return fail(argumentType(this.#callee(name, subject), args, wrong));
    }
    const valueType = commonType(fitting.map((method) => method.returns));
    const literals =
      subject.kind === "list" ? literalValues(subject.elements) : undefined;
    const membership = literals && literalMembership(name, literals);
    return this.#track(
      {
        ...span,
        kind: "method",
        name,
        subject,
        args,
        valueType,
        ...(membership ? { membership } : {}),
      },
      valueType === "list"
        ? name === "flat"
          ? (this.#navigation.get(subject)?.element ??
            this.#navigation.get(subject))
          : this.#navigation.get(subject)
        : undefined,
    );
  }

  #callee(name: string, subject: FilterNode<Item>): Callee {
    const receiver: Receiver = {
      type: subject.valueType,
      at: { from: subject.from, to: subject.to },
      ...(subject.kind === "field" ? { field: subject.name } : {}),
    };
    return { name, receiver };
  }
}

function spanned(node: ExpressionNode, span: Span): ExpressionNode {
  const visit = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(visit)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([key, field]) => [
              key,
              key === "from"
                ? span.from
                : key === "to"
                  ? span.to
                  : visit(field),
            ]),
          )
        : value;
  return visit(node) as ExpressionNode;
}

function literal(
  span: Span,
  value: FilterValue,
): Span & { kind: "literal"; value: FilterValue } {
  return { ...span, kind: "literal", value };
}

function literalMembership(
  name: string,
  elements: readonly FilterValue[],
): FunctionDefinition | undefined {
  const method = methodOf("list", name);
  const mode = method?.membership;
  if (!method || !mode) return undefined;
  if (!elements.every((value) => value === null || typeof value !== "object"))
    return undefined;
  const members = new Set<FilterValue>(elements);
  let longest = 0;
  for (const element of members)
    if (typeof element === "string")
      longest = Math.max(longest, element.length);
  return {
    ...method,
    call: (_subject, args, { clock }) =>
      testMembership(mode, args, (value) => {
        if (typeof value === "string" && value.length > longest) {
          clock.work?.charge(WORK_UNITS.comparison);
          return false;
        }
        clock.work?.charge(keyWork(value));
        return !Number.isNaN(value) && members.has(value);
      }),
  };
}

const isBlank = (node: FilterNode<never>) =>
  node.kind === "literal" &&
  typeof node.value === "string" &&
  node.value.trim() === "";

function literalValues(
  nodes: readonly FilterNode<never>[],
): FilterValue[] | undefined {
  const values: FilterValue[] = [];
  for (const node of nodes) {
    if (node.kind !== "literal") return undefined;
    values.push(node.value);
  }
  return values;
}

function listTestedForEmpty(ast: ExpressionNode): ExpressionNode | null {
  if (ast.type === "unary") return ast.operator === "!" ? ast.operand : null;
  if (ast.type === "call")
    return ast.callee.type === "object-access" &&
      ast.callee.property === "isEmpty"
      ? ast.callee.object
      : null;
  if (
    ast.type !== "binary" ||
    ast.left.type !== "object-access" ||
    ast.left.property !== "length" ||
    ast.right.type !== "number"
  )
    return null;
  const emptinessOperators: readonly BinaryOperator[] =
    ast.right.value === 0
      ? [">", "==", "!=", "<="]
      : ast.right.value === 1
        ? [">=", "<"]
        : [];
  return emptinessOperators.includes(ast.operator) ? ast.left.object : null;
}

function isThis(node: ExpressionNode): boolean {
  return node.type === "identifier" && node.name === "this";
}

function isCustomRoot(node: ExpressionNode): boolean {
  return node.type === "identifier" && node.name === "custom";
}

function commonType(
  types: readonly (Exclude<FilterValueType, "null"> | null)[],
): StaticType {
  const [first] = types;
  return first && types.every((type) => type === first) ? first : "unknown";
}

function binaryType(
  operator: BinaryOperator,
  left: StaticType,
  right: StaticType,
): StaticType {
  switch (operator) {
    case "||":
    case "&&":
    case "==":
    case "!=":
    case "<":
    case "<=":
    case ">":
    case ">=":
      return "boolean";
    case "+":
      if (left === "string" || right === "string") return "string";
      if (left === "list" && right === "list") return "list";
      if (left === "number" && right === "number") return "number";
      if (
        (left === "date" && right === "duration") ||
        (left === "duration" && right === "date")
      ) {
        return "date";
      }
      return "unknown";
    case "-":
      if (left === "date" && right === "duration") return "date";
      return left === "date" ||
        left === "unknown" ||
        right === "duration" ||
        right === "unknown"
        ? "unknown"
        : "number";
    case "*":
    case "/":
    case "%":
      return "number";
  }
}
