import type { BinaryOperator } from "@zotlit/filter-expression";

import { addDuration } from "./filter-dates.ts";
import { errorValue, firstError, isError, quotedText } from "./filter-error.ts";
import { finite, invoke, methodOf, propertyOf } from "./filter-functions.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { FilterValue } from "./filter-values.ts";
import {
  compare,
  equals,
  isDate,
  isDuration,
  isList,
  joinText,
  toText,
  truthy,
  typeOf,
} from "./filter-values.ts";
import type { QueryClock } from "./query-clock.ts";
import { MAX_TEXT_LENGTH, textTooLong } from "./text-limit.ts";
import type { CallContext } from "./work-budget.ts";
import {
  chargedCall,
  NO_RESCAN_CHARGE,
  WORK_UNITS,
  workForValueOccurrence,
} from "./work-budget.ts";

type Bindings = ReadonlyMap<string, FilterValue>;

interface Context<Item> {
  readonly item: Item;
  readonly clock: QueryClock;
  readonly bindings: Bindings;
}

export function matches<Item>(
  root: FilterNode<Item>,
  item: Item,
  clock: QueryClock,
): boolean {
  return truthy(evaluate(root, item, clock));
}

export function evaluate<Item>(
  node: FilterNode<Item>,
  item: Item,
  clock: QueryClock,
): FilterValue {
  return valueOf(node, { item, clock, bindings: EMPTY_BINDINGS });
}

const EMPTY_BINDINGS: Bindings = new Map();

interface CachedValue {
  readonly clock: QueryClock;
  readonly value: FilterValue;
}

const formulaValues = new WeakMap<
  object,
  Map<FilterNode<never>, CachedValue>
>();

export function evaluateFormula<Item>(
  root: FilterNode<Item>,
  item: Item,
  clock: QueryClock,
): FilterValue {
  if (typeof item !== "object" || item === null)
    return evaluate(root, item, clock);
  let values = formulaValues.get(item);
  if (!values) {
    clock.work?.charge(WORK_UNITS.binding);
    formulaValues.set(
      item,
      (values = new Map<FilterNode<never>, CachedValue>()),
    );
  }
  const known = values.get(root);
  if (known?.clock === clock) return known.value;
  const memory = clock.work?.memory;
  const mark = memory?.scratch ?? 0;
  const value = evaluate(root, item, clock);
  memory?.charge("entry", 1);
  memory?.keepForRow(mark);
  clock.work?.charge(WORK_UNITS.binding);
  values.set(root, { clock, value });
  return value;
}

export function releaseFormulas(item: object, work: QueryClock["work"]) {
  if (!formulaValues.has(item)) return;
  work?.charge(WORK_UNITS.binding);
  formulaValues.delete(item);
}

function valueOf<Item>(
  node: FilterNode<Item>,
  context: Context<Item>,
  scope?: number | "predicate",
): FilterValue {
  const { work } = context.clock;
  const memory = work?.memory;
  const mark = typeof scope === "number" ? scope : (memory?.scratch ?? 0);
  const value = computed(node, context);
  work?.charge(WORK_UNITS.node + workForValueOccurrence(value, work));
  memory?.finishStep(mark, scope === "predicate" ? null : value);
  return value;
}

function valuesOf<Item>(
  nodes: readonly FilterNode<Item>[],
  context: Context<Item>,
): readonly FilterValue[] {
  context.clock.work?.memory?.charge("list", nodes.length);
  if (nodes.length === 0) return [];
  context.clock.work?.charge(nodes.length * WORK_UNITS.listElement);
  return nodes.map((node) => valueOf(node, context));
}

function computed<Item>(
  node: FilterNode<Item>,
  context: Context<Item>,
): FilterValue {
  const { item, clock, bindings } = context;
  const value = (child: FilterNode<Item>) => valueOf(child, context);
  switch (node.kind) {
    case "literal":
      return node.value;
    case "list":
      return valuesOf(node.elements, context);
    case "field":
    case "custom-field":
      clock.work?.charge(WORK_UNITS.field);
      return node.value.read(item, clock.work);
    case "binding":
      return bindings.get(node.name) ?? null;
    case "formula":
      return evaluateFormula(node.root, item, clock);
    case "unary": {
      const operand = value(node.operand);
      const rateKey = node.operator === "!" ? "operator.!" : "operator.unary -";
      return chargedCall(clock, { rateKey, reads: [operand] }, () => {
        if (node.operator === "!") return !truthy(operand);
        if (operand === null || isError(operand)) return operand;
        return typeof operand === "number"
          ? -operand
          : errorValue({
              code: "wrong-operand-type",
              operator: "-",
              found: [typeOf(operand)],
            });
      });
    }
    case "binary":
      return binary(node, context);
    case "if": {
      if (truthy(value(node.condition))) return value(node.whenTrue);
      return node.whenFalse ? value(node.whenFalse) : null;
    }
    case "function":
      return invoke(
        node.definition,
        { name: node.name, subject: null, args: valuesOf(node.args, context) },
        clock,
      );
    case "method": {
      if (node.membership) {
        return invoke(
          node.membership,
          {
            name: node.name,
            subject: null,
            args: valuesOf(node.args, context),
          },
          clock,
        );
      }
      const subject = value(node.subject);
      const method = methodOf(typeOf(subject), node.name);
      if (!method) return wrongSubject(subject, `${node.name}()`);
      return invoke(
        method,
        { name: node.name, subject, args: valuesOf(node.args, context) },
        clock,
      );
    }
    case "element":
      return element(node, context);
    case "property": {
      const subject = value(node.subject);
      if (isError(subject)) return subject;
      if (node.read) {
        clock.work?.charge(WORK_UNITS.node);
        return node.read(subject, clock.work);
      }
      const property = propertyOf(typeOf(subject), node.name);
      return property
        ? chargedCall(
            clock,
            { rateKey: property.rateKey, reads: [subject] },
            () => {
              clock.work?.charge(WORK_UNITS.node);
              return property.read(subject, clock);
            },
          )
        : wrongSubject(subject, node.name);
    }
    case "index": {
      const subject = value(node.subject);
      const index = value(node.index);
      return chargedCall(
        clock,
        { rateKey: "operator.[]", reads: [subject, index] },
        () => indexed(subject, index, clock),
      );
    }
  }
}

function indexed(
  subject: FilterValue,
  index: FilterValue,
  clock: QueryClock,
): FilterValue {
  if (isError(subject)) return subject;
  if (isError(index)) return index;
  if (subject === null || index === null) return null;
  if (!isList(subject) && typeof subject !== "string") {
    return wrongSubject(subject, "index access");
  }
  if (typeof index !== "number" || !Number.isInteger(index)) {
    const found =
      typeof index === "string"
        ? quotedText(index, clock.work)
        : toText(index, clock.work);
    return isError(found)
      ? found
      : errorValue({ code: "invalid-index", found });
  }
  if (typeof subject === "string") clock.work?.memory?.charge("text", 1);
  return subject[index < 0 ? index + subject.length : index] ?? null;
}

function wrongSubject(subject: FilterValue, callee: string): FilterValue {
  if (subject === null || isError(subject)) return subject;
  return errorValue({
    code: "wrong-subject-type",
    callee,
    found: typeOf(subject),
  });
}

function element<Item>(
  node: Extract<FilterNode<Item>, { kind: "element" }>,
  context: Context<Item>,
): FilterValue {
  const subject = valueOf(node.subject, context);
  if (!isList(subject)) return wrongSubject(subject, `${node.name}()`);
  const args = valuesOf(node.args, context);
  const failed = firstError(args);
  if (failed !== undefined) return failed;
  const scope =
    node.name === "reduce"
      ? context.clock.work?.memory?.scratch
      : node.name === "filter"
        ? "predicate"
        : undefined;
  const at = (index: number, acc?: FilterValue): FilterValue => {
    context.clock.work?.charge(
      WORK_UNITS.binding * (context.bindings.size + 2),
    );
    const bindings = new Map(context.bindings)
      .set("value", subject[index]!)
      .set("index", index);
    if (acc !== undefined) {
      context.clock.work?.charge(WORK_UNITS.binding);
      bindings.set("acc", acc);
    }
    return valueOf(
      node.expression,
      {
        item: context.item,
        clock: context.clock,
        bindings,
      },
      scope,
    );
  };
  return chargedCall(
    context.clock,
    {
      rateKey: `list.${node.name}`,
      reads: [subject, args],
    },
    () => {
      if (node.name !== "reduce")
        context.clock.work?.memory?.charge("list", subject.length);
      switch (node.name) {
        case "filter":
          context.clock.work?.charge(subject.length * WORK_UNITS.listElement);
          return subject.filter((_element, index) => truthy(at(index)));
        case "map":
          context.clock.work?.charge(subject.length * WORK_UNITS.listElement);
          return subject.map((_element, index) => at(index));
        case "reduce":
          context.clock.work?.charge(subject.length * WORK_UNITS.listElement);
          return subject.reduce<FilterValue>(
            (acc, _element, index) => at(index, acc),
            args[0] ?? null,
          );
        default:
          return null;
      }
    },
  );
}

function shifted(date: FilterValue, operator: string): FilterValue {
  return date ?? errorValue({ code: "date-out-of-range", operator });
}

function binary<Item>(
  node: Extract<FilterNode<Item>, { kind: "binary" }>,
  context: Context<Item>,
): FilterValue {
  const { operator } = node;
  const { clock } = context;
  const value = (child: FilterNode<Item>) => valueOf(child, context);
  if (operator === "&&" || operator === "||")
    clock.work?.charge(WORK_UNITS.call);
  if (operator === "&&") {
    return truthy(value(node.left)) && truthy(value(node.right));
  }
  if (operator === "||") {
    return truthy(value(node.left)) || truthy(value(node.right));
  }
  const left = value(node.left);
  const right = value(node.right);
  if (typeof left === "number" && typeof right === "number") {
    clock.work?.charge(WORK_UNITS.call);
    return operate(operator, [left, right], {
      clock,
      chargeRescan: NO_RESCAN_CHARGE,
    });
  }
  return chargedCall(
    clock,
    { rateKey: `operator.${operator}`, reads: [left, right] },
    (call) => operate(operator, [left, right], call),
  );
}

function operate(
  operator: Exclude<BinaryOperator, "&&" | "||">,
  [left, right]: readonly [FilterValue, FilterValue],
  context: CallContext,
): FilterValue {
  const { clock } = context;
  if (operator === "==") return equals(left, right, context);
  if (operator === "!=") return !equals(left, right, context);
  if (isError(left)) return left;
  if (isError(right)) return right;
  switch (operator) {
    case "<":
    case "<=":
    case ">":
    case ">=":
      return compare(operator, [left, right], clock);
    case "+":
      if (typeof left === "string" || typeof right === "string") {
        if (isList(left) || isList(right))
          return joinText(
            [left, right],
            { separator: "", callee: "+" },
            clock.work,
          );
        const before = left === null ? "" : toText(left, clock.work);
        const after = right === null ? "" : toText(right, clock.work);
        if (isError(before)) return before;
        if (isError(after)) return after;
        const length = before.length + after.length;
        if (length > MAX_TEXT_LENGTH) return textTooLong(operator, 1);
        clock.work?.charge(length >>> 6);
        clock.work?.memory?.charge("text", length);
        return before + after;
      }
      if (isList(left) && isList(right)) {
        clock.work?.charge(
          (left.length + right.length) * WORK_UNITS.listElement,
        );
        clock.work?.memory?.charge("list", left.length + right.length);
        return left.concat(right);
      }
      if (isDate(left) && isDuration(right)) {
        clock.work?.memory?.charge("temporal", 1);
        return shifted(addDuration(left, right.duration, clock), operator);
      }
      if (isDuration(left) && isDate(right)) {
        clock.work?.memory?.charge("temporal", 1);
        return shifted(addDuration(right, left.duration, clock), operator);
      }
      break;
    case "-":
      if (isDate(left) && isDuration(right)) {
        clock.work?.charge(WORK_UNITS.date);
        clock.work?.memory?.charge("temporal", 1);
        return shifted(
          addDuration(left, right.duration.negated(), clock),
          operator,
        );
      }
      break;
    case "%":
    case "*":
    case "/":
      break;
  }
  if (left === null || right === null) return null;
  if (typeof left !== "number" || typeof right !== "number") {
    return errorValue({
      code: "wrong-operand-type",
      operator,
      found: [typeOf(left), typeOf(right)],
    });
  }
  switch (operator) {
    case "+":
      return finite(left + right, operator);
    case "-":
      return finite(left - right, operator);
    case "*":
      return finite(left * right, operator);
    case "/":
      return finite(left / right, operator);
    case "%":
      return finite(left % right, operator);
  }
}
