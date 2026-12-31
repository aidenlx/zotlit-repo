import type { Comparison, ReportedFault, StaticType } from "@zotlit/item-query";
import {
  callSignature,
  FORMS,
  isMisplacedColumn,
  METHOD_ENTRIES,
  PROPERTY_ENTRIES,
  usageOf,
} from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

type Fault = ReportedFault["fault"];
type FaultOf<Kind extends Fault["kind"]> = Extract<
  Fault,
  { readonly kind: Kind }
>;
type Reason = FaultOf<"plain">["reason"];
type TypeName =
  | StaticType
  | Extract<
      FaultOf<"argument-type">["problem"],
      { kind: "type" }
    >["takes"][number];

const TYPES: Readonly<Record<TypeName, () => string>> = {
  unknown: m.query_fault_type_any,
  any: m.query_fault_type_any,
  null: m.query_fault_type_null,
  boolean: m.query_fault_type_boolean,
  record: m.query_fault_type_record,
  number: m.query_fault_type_number,
  string: m.query_fault_type_string,
  list: m.query_fault_type_list,
  date: m.query_fault_type_date,
  duration: m.query_fault_type_duration,
  regexp: m.query_fault_type_regexp,
  error: m.query_fault_type_error,
};

const typeText = (type: TypeName) => TYPES[type]();

const SYNTAX_WORDS: ReadonlyMap<string, () => string> = new Map([
  ["a name", m.query_view_formula_takes_name],
  ["a number", m.query_view_formula_takes_number],
  ["a string", m.query_view_formula_takes_text],
  ["a regular expression", m.query_view_formula_takes_regexp],
  ["end of filter", m.query_view_formula_takes_end],
]);

/** The forms that a place of an expression takes, in the language of the reader. */
export const syntaxForms = (expected: readonly string[]): string =>
  expected.map((word) => SYNTAX_WORDS.get(word)?.() ?? word).join(", ");

/** Joins sentences as the language of the reader does. */
export const sentences = (
  ...parts: readonly (string | false | undefined)[]
): string =>
  parts
    .filter((part): part is string => Boolean(part))
    .reduce(
      (first, next) =>
        first === "" ? next : m.query_fault_sentences({ first, next }),
      "",
    );

/** The text of a fault of a filter, a Formula or another part of a query that a person wrote. */
export function queryFaultText(reported: ReportedFault): string {
  const text = faultText(reported);
  return reported.formula === undefined
    ? text
    : m.query_fault_in_formula({ name: reported.formula, text });
}

function faultText({ fault, customPrefix }: ReportedFault): string {
  switch (fault.kind) {
    case "syntax":
      return syntaxText(fault.fault);
    case "unknown":
      return unknownText(fault, customPrefix);
    case "group":
      return fault.problem === "each"
        ? m.query_fault_group_twice({ name: fault.name })
        : m.query_fault_group_many({ name: fault.name });
    case "arity":
      return m.query_fault_argument_count({
        name: fault.callee.name,
        signature: callSignature(fault.callee),
      });
    case "argument-type":
      return argumentText(fault);
    case "operand-type":
      return operandText(fault);
    case "unreadable":
      return fault.name === `${customPrefix}custom`
        ? customNameText(customPrefix)
        : m.query_fault_unreadable_field({ name: fault.name });
    case "custom-key":
      return customNameText(customPrefix);
    case "formula-cycle":
      return m.query_fault_formula_cycle({ chain: fault.chain.join(" → ") });
    case "reads-faulted-formula":
      return m.query_fault_formula_faulted({ name: fault.name });
    case "formula-name":
      return sentences(
        m.query_fault_formula_name({ name: fault.name }),
        m.query_view_formula_name_invalid(),
      );
    case "formula-result":
      return formulaResultText(fault);
    case "plain":
      return reasonText(fault.reason);
  }
}

function syntaxText({ found, expected, opened }: FaultOf<"syntax">["fault"]) {
  const forms = syntaxForms(expected);
  if (found !== null) return m.query_fault_syntax({ found, expected: forms });
  return opened
    ? m.query_fault_syntax_unclosed({ closer: opened.closer })
    : m.query_fault_syntax_end({ expected: forms });
}

const customNameText = (prefix: string) =>
  m.query_fault_custom_name({ example: `${prefix}custom["review.status"]` });

function unknownText(fault: FaultOf<"unknown">, customPrefix: string): string {
  const { role, name, receiver } = fault;
  if (isMisplacedColumn(fault)) return m.query_fault_column_only({ name });
  const usage = usageOf(fault);
  if (usage !== undefined)
    return sentences(
      m.query_fault_usage({ name, usage }),
      role === "field" && customFormText(name, `${customPrefix}custom.${name}`),
    );
  switch (role) {
    case "field":
    case "projection-path":
      return m.query_fault_unknown_field({ name });
    case "sortable-field":
      return m.query_fault_unsortable_field({ name });
    case "custom-field":
      return fault.dotted === true
        ? m.query_fault_custom_brackets({
            name,
            form: `${customPrefix}custom[${JSON.stringify(name)}]`,
          })
        : m.query_fault_unknown_custom_field({ name });
    case "formula":
      return name === ""
        ? m.query_fault_formula_without_name({ example: "formula.year" })
        : m.query_fault_unknown_formula({ name });
    case "global":
      return m.query_fault_unknown_function({ name });
    case "method":
    case "property": {
      const type = receiver?.type ?? "unknown";
      if (type === "unknown")
        return role === "method"
          ? m.query_fault_unknown_function({ name })
          : m.query_fault_unknown_field({ name });
      const names = memberNames(role, type);
      return sentences(
        m.query_fault_wrong_receiver({ name, type: typeText(type) }),
        names.length > 0 && m.query_fault_members({ names: names.join(", ") }),
      );
    }
  }
}

function memberNames(role: "method" | "property", type: StaticType) {
  const entries = role === "method" ? METHOD_ENTRIES : PROPERTY_ENTRIES;
  return [
    ...new Set(
      entries.filter(([owner]) => owner === type).map(([, name]) => name),
    ),
  ];
}

function argumentText({ callee, index, problem }: FaultOf<"argument-type">) {
  const place = { index: index + 1, name: callee.name };
  switch (problem.kind) {
    case "type":
      return m.query_fault_argument_type({
        ...place,
        expected: problem.takes.map(typeText).join(" / "),
        found: typeText(problem.found),
      });
    case "value":
      return m.query_fault_argument_value({
        ...place,
        values: problem.values.map((value) => JSON.stringify(value)).join(", "),
      });
    case "length":
      return m.query_fault_argument_length({
        name: callee.name,
        limit: problem.limit,
      });
  }
}

function operandText({ operator, operands }: FaultOf<"operand-type">) {
  const [left, right] = operands.map(({ type }) => typeText(type));
  return sentences(
    right === undefined
      ? m.query_fault_operand({ operator, type: left! })
      : m.query_fault_operands({ operator, left: left!, right }),
    operands.some(({ type }) => type === "string") &&
      m.query_fault_convert_text(),
  );
}

function formulaResultText({ name, found }: FaultOf<"formula-result">) {
  if (found === "duration")
    return m.query_fault_formula_gives_duration({ name });
  if (found === "record") return m.query_fault_formula_gives_record({ name });
  return m.query_fault_formula_gives_regexp({
    name,
    example: "/^the /i.matches(title)",
  });
}

const customFormText = (name: string, form: string) =>
  m.query_fault_custom_form({ name, form });

const matchText = (text: string, custom: string | null) =>
  sentences(text, custom !== null && customFormText("match", custom));

function reasonText(reason: Reason): string {
  switch (reason[0]) {
    case "search":
    case "search-kinds":
    case "conditions":
      return m.query_fault_search();
    case "depth":
      return m.query_fault_depth();
    case "invalid-regexp":
      return sentences(
        m.query_fault_regexp_invalid({ pattern: reason[1] }),
        regexpCause(reason[2]),
      );
    case "unsupported-regexp": {
      const [, pattern, { unsupported }] = reason;
      const [, part] = unsupported;
      return typeof part === "string"
        ? m.query_fault_regexp_unsupported_part({ pattern, part })
        : m.query_fault_regexp_unsupported({ pattern });
    }
    case "context":
    case "context-member":
      return m.query_fault_this_members();
    case "unbound":
      return m.query_fault_this_unbound({ name: `this.${reason[1]}` });
    case "context-field":
      return m.query_fault_this_field({
        name: reason[1],
        example: "item == this.item",
      });
    case "context-key":
      return m.query_fault_this_key({ key: reason[2] });
    case "call":
      return m.query_fault_call({ example: "title.lower()" });
    case "short-form": {
      const [, name] = reason;
      const value = name === "hasTag" ? "to-read" : "red";
      return quotesText(`${name}(${JSON.stringify(value)})`);
    }
    case "names":
      return quotesText(`${reason[1]}("Posner")`);
    case "match-value":
      return quotesText(reason[1]);
    case "formula-path":
      return m.query_fault_formula_path({
        example: `formula.${reason[2] ?? "year"}`,
      });
    case "formula-order":
      return reason[2] === "group"
        ? m.query_fault_formula_group()
        : m.query_fault_formula_sort();
    case "projection":
      return m.query_fault_field_form({
        name: reason[1],
        example: "date.year",
      });
    case "literal":
      return m.query_fault_literal();
    case "match-search":
      return matchText(
        m.query_fault_needs_search({ name: "match" }),
        reason[1],
      );
    case "match-place":
      return matchText(
        m.query_fault_match_part({
          example: 'match.colorName == "red" && date.year > 2015',
        }),
        reason[1],
      );
    case "match-shape":
      return matchText(
        m.query_fault_match_form({ forms: FORMS.join(", ") }),
        reason[1],
      );
    case "search-field":
      return m.query_fault_needs_search({ name: reason[1] });
    case "relevance":
      return m.query_fault_needs_search({ name: "relevance" });
    case "limit":
      return m.query_fault_limit();
    case "duplicate-library":
      return m.query_fault_duplicate_library();
  }
}

const quotesText = (example: string) => m.query_fault_quotes({ example });

function regexpCause([cause]: Extract<
  Reason,
  readonly ["invalid-regexp", ...unknown[]]
>[2]): string | undefined {
  switch (cause) {
    case "duplicate-flag":
    case "flags":
      return m.query_fault_regexp_flags();
    case "unterminated-group":
    case "unmatched-close":
      return m.query_fault_regexp_group();
    case "unterminated-class":
      return m.query_fault_regexp_class();
    case "nothing-to-repeat":
      return m.query_fault_regexp_repeat();
    case "reversed-range":
    case "reversed-bounds":
      return m.query_fault_regexp_order();
    case "duplicate-name":
    case "invalid-name":
    case "unknown-reference":
    case "invalid-reference":
      return m.query_fault_regexp_group_name();
    case "invalid-property":
    case "invalid-escape":
    case "invalid-unicode-escape":
      return m.query_fault_regexp_escape();
    case "syntax":
    case "host":
      return undefined;
  }
}

/** The text of a comparison that gives the same answer for each row. */
export function comparisonText({
  left,
  right,
  fault,
  selectsAll,
}: Comparison): string {
  const input = {
    left,
    right,
    leftType: typeText(fault.left.type),
    rightType: typeText(fault.right.type),
    operator: fault.operator,
  };
  return sentences(
    fault.value
      ? m.query_fault_always_true(input)
      : m.query_fault_never_true(input),
    selectsAll && m.query_fault_selects_all(),
  );
}
