import type { FilterLocation } from "#core/query-view/query-file.ts";
import type {
  ConditionFault,
  VaultCondition,
  VaultRead,
} from "#core/query-view/view-plan/filter-split.ts";
import type { ViewDiagnostic } from "#obsidian/query-view/reader-failure.ts";
import type { VaultValue } from "#obsidian/query-view/table-notes.ts";

import type { ExpressionNode } from "@zotlit/filter-expression";
import { keyFilter, planItemFilter, REPORTED_FAULT } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Span } from "@zotlit/template-workbench/core/language/index.ts";

export interface VaultFilterNotes {
  itemKeys(): Iterable<string>;
  read(itemKey: string, name: string): VaultValue;
}

export type SkippedValueType = "text" | "number" | "checkbox" | "list";

export interface SkippedNote {
  readonly itemKey: string;
  readonly property: string;
  readonly type: SkippedValueType;
}

export type VaultFilter =
  | {
      readonly condition: string | null;
      readonly skipped: {
        readonly condition: string;
        readonly notes: readonly SkippedNote[];
      } | null;
    }
  | { readonly fault: VaultFilterFault };

interface VaultFilterFault {
  readonly at: FilterLocation | ConditionFault;
  readonly diagnostic: ViewDiagnostic;
}

export interface VaultFilterInput {
  readonly conditions: readonly VaultCondition[];
  readonly stranded: readonly FilterLocation[];
  readonly notes: VaultFilterNotes;
  readonly keyPath?: string;
}

export function planVaultFilter({
  conditions,
  stranded,
  notes,
  keyPath = "indexedKey",
}: VaultFilterInput): VaultFilter {
  const [nested] = stranded;
  if (nested)
    return fault(nested, {
      code: "vault-filter-nested",
      message: m.query_view_vault_filter_nested(),
      hint: m.query_view_vault_filter_nested_hint(),
    });
  if (conditions.length === 0) return { condition: null, skipped: null };
  const answers = new Answers();
  const tests: VaultTest[] = [];
  for (const condition of conditions) {
    const { section, path, reads } = condition;
    if (reads === null)
      return fault(
        { section, path },
        {
          code: "vault-filter-mixed",
          message: m.query_view_vault_filter_mixed(),
          hint: m.query_view_vault_filter_mixed_hint(),
        },
      );
    const planned = planTest(condition, reads, answers);
    if ("fault" in planned) return planned;
    tests.push(planned);
  }
  const test: VaultTest = { kind: "and", tests };
  const withoutNote = holds(test, noValue, answers) === true;
  const listed: string[] = [];
  const skipped: SkippedNote[] = [];
  for (const itemKey of notes.itemKeys()) {
    const passes = holds(
      test,
      (name) => {
        const read = notes.read(itemKey, name);
        return read.note ? read.value : null;
      },
      answers,
    );
    if (typeof passes !== "boolean") skipped.push({ itemKey, ...passes });
    if ((passes === true) !== withoutNote) listed.push(itemKey);
  }
  listed.sort();
  return {
    condition:
      withoutNote && listed.length === 0
        ? null
        : keyFilter(keyPath, listed, { except: withoutNote }),
    skipped:
      skipped.length === 0
        ? null
        : {
            condition: keyFilter(
              keyPath,
              skipped.map(({ itemKey }) => itemKey),
            ),
            notes: skipped,
          },
  };
}

type ReadValue = (name: string) => unknown;

const noValue: ReadValue = () => null;

interface VaultLeaf {
  readonly kind: "leaf";
  readonly text: string;
  readonly reads: readonly VaultRead[];
  readonly failsForNoValue: boolean;
}

type VaultTest =
  | VaultLeaf
  | { readonly kind: "and" | "or"; readonly tests: readonly VaultTest[] }
  | { readonly kind: "not"; readonly test: VaultTest };

type Unusable = Pick<SkippedNote, "property" | "type">;

class Answers {
  readonly #byText = new Map<string, boolean | "error">();

  of({ text, reads }: Pick<VaultLeaf, "text" | "reads">, value: ReadValue) {
    const filled = substitute(text, reads, value).text;
    let answer = this.#byText.get(filled);
    if (answer === undefined) {
      const filter = planItemFilter(filled, { skipLiteralLimit: true });
      answer = "code" in filter ? "error" : filter.answer({} as never);
      this.#byText.set(filled, answer);
    }
    return answer;
  }
}

function planTest(
  { section, path, node: condition, within }: VaultCondition,
  reads: readonly VaultRead[],
  answers: Answers,
): VaultTest | { readonly fault: VaultFilterFault } {
  const faults: VaultFilterFault[] = [];
  const visit = (node: ExpressionNode): VaultTest => {
    if (node.type === "group") return visit(node.expression);
    if (node.type === "unary" && node.operator === "!")
      return { kind: "not", test: visit(node.operand) };
    if (
      node.type === "binary" &&
      (node.operator === "&&" || node.operator === "||")
    )
      return {
        kind: node.operator === "&&" ? "and" : "or",
        tests: [visit(node.left), visit(node.right)],
      };
    const { from, to } = node;
    const shift = from - within.offset;
    const leaf = {
      text: within.text.slice(from, to),
      reads: reads
        .map(({ name, ...at }) => ({
          name,
          from: at.from - shift,
          to: at.to - shift,
        }))
        .filter((read) => read.from >= 0 && read.to <= to - from),
    };
    const fault = faultForNoValue(leaf, from);
    if (fault) faults.push(fault);
    return {
      kind: "leaf",
      ...leaf,
      failsForNoValue: answers.of(leaf, noValue) === "error",
    };
  };
  const faultForNoValue = (
    leaf: Pick<VaultLeaf, "text" | "reads">,
    start: number,
  ): VaultFilterFault | null => {
    const filled = substitute(leaf.text, leaf.reads, noValue);
    const filter = planItemFilter(filled.text, { skipLiteralLimit: true });
    if (!("code" in filter)) return null;
    const { code, message, hint, location } = filter;
    const place = location?.span && filled.source(location.span);
    return {
      at: {
        section,
        path,
        ...(place && {
          fault: {
            text: within.text,
            span: { from: start + place.from, to: start + place.to },
          },
        }),
      },
      diagnostic: {
        code,
        message,
        hint,
        [REPORTED_FAULT]: filter[REPORTED_FAULT],
      },
    };
  };
  const test = visit(condition);
  const [fault] = faults;
  return fault ? { fault } : test;
}

function holds(
  test: VaultTest,
  value: ReadValue,
  answers: Answers,
): boolean | Unusable {
  switch (test.kind) {
    case "leaf": {
      const answer = answers.of(test, value);
      if (answer !== "error") return answer;
      return test.failsForNoValue ? false : unusable(test, value, answers);
    }
    case "not": {
      const held = holds(test.test, value, answers);
      return typeof held === "boolean" ? !held : held;
    }
    case "and":
    case "or": {
      const decides = test.kind === "or";
      let open: Unusable | null = null;
      for (const part of test.tests) {
        const held = holds(part, value, answers);
        if (held === decides) return held;
        if (typeof held !== "boolean") open ??= held;
      }
      return open ?? !decides;
    }
    default:
      return test satisfies never;
  }
}

function unusable(
  leaf: VaultLeaf,
  value: ReadValue,
  answers: Answers,
): Unusable {
  const names = leaf.reads
    .map(({ name }) => name)
    .filter((name) => literal(value(name)) !== "null");
  const property =
    names.find(
      (name) =>
        answers.of(leaf, (read) => (read === name ? null : value(read))) !==
        "error",
    ) ?? names[0]!;
  return { property, type: valueType(value(property)) };
}

function valueType(value: unknown): SkippedValueType {
  if (Array.isArray(value)) return "list";
  if (typeof value === "number") return "number";
  return typeof value === "boolean" ? "checkbox" : "text";
}

function fault(
  { section, path }: FilterLocation,
  diagnostic: ViewDiagnostic,
): VaultFilter {
  return { fault: { at: { section, path }, diagnostic } };
}

function substitute(
  text: string,
  reads: readonly VaultRead[],
  value: ReadValue,
): { text: string; source(span: Span): Span } {
  let out = "";
  let last = 0;
  const values: { from: number; to: number; read: VaultRead }[] = [];
  for (const read of [...reads].sort((a, b) => a.from - b.from)) {
    out += text.slice(last, read.from);
    const from = out.length;
    out += literal(value(read.name));
    values.push({ from, to: out.length, read });
    last = read.to;
  }
  out += text.slice(last);
  const back = (at: number, side: "from" | "to") => {
    let shift = 0;
    for (const put of values) {
      if (at < put.from || (side === "to" && at === put.from)) break;
      if (at < put.to || (side === "to" && at === put.to))
        return put.read[side];
      shift = put.read.to - put.to;
    }
    return at + shift;
  };
  return {
    text: out,
    source: ({ from, to }) => ({
      from: back(from, "from"),
      to: back(to, "to"),
    }),
  };
}

function literal(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number")
    return Number.isFinite(value) ? `(${value})` : "null";
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  return "null";
}
