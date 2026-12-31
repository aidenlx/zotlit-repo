import { parseExpressionAst } from "@zotlit/filter-expression";
import type { ExpressionNode } from "@zotlit/filter-expression";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";

import type { QueryDataset } from "./dataset.ts";
import type { ItemQueryErrorCode, ItemQueryErrorLocation } from "./error.ts";
import type {
  ArgumentProblem,
  Callee,
  Fault,
  ItemQueryFault,
  PlainFault,
  Receiver,
  ReportedFault,
  Role,
  Span,
  SyntaxFault,
} from "./fault.ts";
import type { ValueShape } from "./fields.ts";
import { isError, operandMessage, typeNoun } from "./filter-error.ts";
import type { FunctionDefinition } from "./filter-functions.ts";
import {
  GLOBAL_FUNCTION_NAMES,
  GLOBAL_FUNCTIONS,
  IF_FUNCTION,
  METHOD_ENTRIES,
  methodOf,
  METHOD_NAMES,
  PROPERTY_ENTRIES,
  PROPERTY_NAMES,
  propertyOf,
  takesType,
} from "./filter-functions.ts";
import type { StaticType } from "./filter-plan.ts";
import { hasBareForm } from "./filter-plan.ts";
import { methodsNamed, propertiesNamed } from "./filter-signatures.ts";
import type { FilterValue } from "./filter-values.ts";
import { nearMatches } from "./near-match.ts";
import { plainDiagnostic } from "./plain-diagnostic.ts";
import { planPath } from "./projection.ts";
import type { QueryClock } from "./query-clock.ts";
import type { QueryContext } from "./request.ts";
import type { SearchColumn } from "./search-matches.ts";
import { isSearchColumn, SEARCH_COLUMN_PREDICATES } from "./search-matches.ts";
import { NO_RESCAN_CHARGE } from "./work-budget.ts";

interface DiagnosisContext extends ItemQueryErrorLocation {
  readonly dataset: QueryDataset;
  readonly context?: QueryContext | undefined;
}
import type { CollectionWarning } from "./collection-warnings.ts";
import type { KeyLibraryWarning } from "./indexed-key-selection.ts";

interface WarningContext {
  readonly clock: QueryClock;
  readonly dataset: QueryDataset;
  readonly context?: QueryContext | undefined;
}

export interface DiagnosticLocation {
  readonly argument?: string;
  readonly index?: number;
  readonly span?: Span;
  readonly path?: string;
}
export const COMPARISON = Symbol("comparison");

export interface Comparison {
  readonly left: string;
  readonly right: string;
  readonly fault: Extract<Fault, { kind: "constant" }>;
  readonly selectsAll: boolean;
  readonly noun: string;
}

export function comparisonMessage({
  left,
  right,
  fault,
  selectsAll,
  noun,
}: Comparison) {
  return `${JSON.stringify(left)} is a ${fault.left.type} and ${JSON.stringify(right)} is a ${fault.right.type}: ${fault.operator} between them is ${fault.value ? "always" : "never"} true.${selectsAll ? ` The filter selects every ${noun}.` : ""}`;
}

export const REPORTED_FAULT = Symbol("reportedFault");

export interface Diagnostic<Code extends string = string> {
  readonly [REPORTED_FAULT]?: ReportedFault;
  readonly [COMPARISON]?: Comparison;
  readonly code: Code;
  readonly form?: UnsupportedSearchForm;
  readonly message: string;
  readonly hint: string;
  readonly severity: "error" | "warning";
  readonly report: readonly string[];
  readonly location?: DiagnosticLocation;
  readonly excerpt?: {
    readonly before: string;
    readonly at: string;
    readonly after: string;
  };
  readonly found: string;
  readonly expected: readonly string[];
  readonly suggestions: readonly string[];
}

export type FaultDiagnostic = Diagnostic<ItemQueryErrorCode> & {
  readonly [REPORTED_FAULT]: ReportedFault;
};

export function diagnose(
  fault: ItemQueryFault,
  text: string,
  context: DiagnosisContext,
): FaultDiagnostic {
  const { customPrefix } = context.dataset;
  const diagnostic = {
    ...diagnoseFault(fault, text, context),
    [REPORTED_FAULT]: { fault, customPrefix },
  };
  if (
    context.argument !== "formulas" ||
    context.path === undefined ||
    fault.kind === "formula-name" ||
    fault.kind === "formula-result" ||
    fault.kind === "formula-cycle" ||
    fault.kind === "reads-faulted-formula"
  )
    return diagnostic;
  return {
    ...inFormula(diagnostic, context.path),
    [REPORTED_FAULT]: { fault, customPrefix, formula: context.path },
  };
}

type MessageFault =
  | Exclude<
      ItemQueryFault,
      {
        kind:
          | "plain"
          | "reads-faulted-formula"
          | "formula-cycle"
          | "formula-name"
          | "formula-result";
      }
    >
  | Pick<PlainFault, "kind" | "reason">;

export function faultMessage(
  fault: MessageFault,
  dataset: Pick<QueryDataset, "family" | "customPrefix">,
): string {
  switch (fault.kind) {
    case "plain":
      return plainDiagnostic(fault.reason).message;
    case "unknown":
      return unknownMessage(fault, dataset);
    case "syntax":
      return syntaxMessage(fault.fault);
    case "group": {
      const name = JSON.stringify(fault.name);
      if (fault.problem === "each")
        return `The group path ${name} has ${fault.name.split("[]").length - 1} []; group takes a path with one [].`;
      return fault.problem === "list"
        ? `The group path ${name} is a list. Each group needs a scalar value.`
        : `The group path ${name} must resolve to a scalar value.`;
    }
    case "arity":
      return `${fault.callee.name} takes ${describeCount(definitionOf(fault.callee))}, not ${fault.given}.`;
    case "argument-type": {
      const { found, expected } = argumentWords(fault.problem);
      return `Argument ${fault.index + 1} of ${fault.callee.name} is ${found}; ${fault.callee.name} takes ${expected} there.`;
    }
    case "operand-type":
      return operandMessage(
        fault.operator,
        fault.operands.map((o) => o.type),
      );
    case "unreadable":
      return fault.name === `${dataset.customPrefix}custom`
        ? "custom is the set of all custom fields; a filter reads one of them."
        : `A filter cannot read ${JSON.stringify(fault.name)}.`;
    case "custom-key":
      return "custom takes the name of one custom field as a quoted string.";
  }
}

function diagnoseFault(
  fault: ItemQueryFault,
  text: string,
  { dataset, context, ...location }: DiagnosisContext,
): Diagnostic<ItemQueryErrorCode> {
  const at = "at" in fault ? fault.at : undefined;
  const faultLocation = { ...location, ...(at ? { span: at } : {}) };
  switch (fault.kind) {
    case "group":
      return diagnoseGroup(fault, text, { dataset, ...faultLocation });
    case "syntax":
      return diagnoseSyntax(fault.fault, text, location);
    case "arity":
      return renderDiagnostic(
        {
          code: "wrong-argument-count",
          message: faultMessage(fault, dataset),
          hint: `Call ${callSignature(fault.callee)}.`,
          location: faultLocation,
        },
        text,
      );
    case "argument-type": {
      const { found, expected } = argumentWords(fault.problem);
      return renderDiagnostic(
        {
          code: "wrong-argument-type",
          message: faultMessage(fault, dataset),
          hint: `Call ${callSignature(fault.callee)}.`,
          location: faultLocation,
        },
        text,
        { found, expected: [expected] },
      );
    }
    case "operand-type": {
      const types = fault.operands.map((operand) => operand.type);
      const found = types.map(typeNoun);
      return renderDiagnostic(
        {
          code: "wrong-operand-type",
          message: operandMessage(fault.operator, types),
          hint: `${fault.operator} takes ${OPERAND_TYPES[fault.operands.length === 1 ? "unary -" : fault.operator]}. Convert a text first with number(), such as number(volume), or with date().`,
          location: faultLocation,
        },
        text,
        { found: found.join(" and ") },
      );
    }
    case "unreadable": {
      const prefix = dataset.customPrefix;
      const custom = fault.name === `${prefix}custom`;
      const expected = custom
        ? ["a custom field name"]
        : dataset.defaultFields.filter(
            (name) => dataset.filterField(name)?.filterable,
          );
      return renderDiagnostic(
        {
          code: "unfilterable-field",
          message: faultMessage(fault, dataset),
          hint: custom
            ? `Name one custom field, such as ${prefix}custom["review.status"].`
            : `Use a field that the ${dataset.family} Schema lists as filterable, such as ${expected.join(", ")}.`,
          location: faultLocation,
        },
        text,
        { found: fault.name, expected },
      );
    }
    case "custom-key":
      return renderDiagnostic(
        {
          code: "invalid-filter",
          message: faultMessage(fault, dataset),
          hint: `Name one custom field, such as ${dataset.customPrefix}custom["review.status"].`,
          location: faultLocation,
        },
        text,
      );
    case "plain": {
      const entry =
        location.argument === "fields"
          ? (projectionEntry(text, location.index) ?? text)
          : text;
      const diagnostic = renderDiagnostic(
        {
          code: fault.code,
          ...plainDiagnostic(fault.reason),
          location: faultLocation,
        },
        entry,
      );
      if (location.argument === "fields") return { ...diagnostic, location };
      if (fault.form !== undefined) return { ...diagnostic, form: fault.form };
      return diagnostic;
    }
    case "unknown":
      return diagnoseUnknown(fault, text, { ...location, dataset, context });
    case "formula-name":
      return renderDiagnostic(
        {
          code: "invalid-formula-name",
          message: `The Formula name ${JSON.stringify(fault.name)} is not an identifier.`,
          hint: "Name a Formula with letters, digits, and _, with a letter or _ first, such as year or first_author.",
          location,
        },
        "",
        { found: fault.name, expected: ["an identifier"] },
      );
    case "formula-cycle": {
      const chain = fault.chain.map((name) => `formula.${name}`).join(" → ");
      return renderDiagnostic(
        {
          code: "formula-cycle",
          message: `The Formulas read each other in a cycle: ${chain}.`,
          hint: "Make one Formula in the cycle read fields only, not another Formula of the cycle.",
          location: faultLocation,
        },
        text,
        {
          found: chain,
          expected: ["a Formula that reads no Formula of the cycle"],
        },
      );
    }
    case "reads-faulted-formula": {
      const root = diagnose(fault.root.fault, fault.root.argumentText, {
        ...fault.root.location,
        dataset,
        context: fault.root.context,
      });
      const reader =
        location.argument === "filter"
          ? "The filter"
          : `formula.${location.path}`;
      const diagnostic = renderDiagnostic(
        {
          code: "reads-faulted-formula",
          message: `${reader} reads formula.${fault.name}, which has a mistake.`,
          hint: `Correct the mistake in formula.${fault.root.location.path}.`,
          location: faultLocation,
        },
        text,
        {
          found: `formula.${fault.name}`,
          expected: ["a Formula without a mistake"],
        },
      );
      return {
        ...diagnostic,
        report: [
          ...diagnostic.report.slice(0, -1),
          root.message,
          diagnostic.hint,
        ],
      };
    }
    case "formula-result":
      return renderDiagnostic(
        {
          code: "invalid-formula-result",
          message: `formula.${fault.name} gives a ${fault.found}; a Formula gives a boolean, a number, a string, a list, or a date.`,
          hint:
            fault.found === "duration"
              ? "Give a number from the duration, such as its days property, or add it to a date."
              : fault.found === "record"
                ? "Give one field of the record, such as its title or indexedKey."
                : "Use the regular expression in a method, such as matches(), and give its result.",
          location: faultLocation,
        },
        text,
        {
          found: fault.found,
          expected: ["boolean", "number", "string", "list", "date"],
        },
      );
  }
}

function argumentWords(problem: ArgumentProblem) {
  switch (problem.kind) {
    case "type":
      return {
        found: `a ${problem.found}`,
        expected: problem.takes.map((type) => `a ${type}`).join(" or "),
      };
    case "value":
      return {
        found: JSON.stringify(problem.found),
        expected: `one of ${problem.values.map((value) => JSON.stringify(value)).join(", ")}`,
      };
    case "length": {
      const after = problem.folded ? " after fold" : "";
      return {
        found: `a text of ${problem.found} UTF-16 code units${after}`,
        expected: `a text of at most ${problem.limit} UTF-16 code units${after}`,
      };
    }
  }
}

function definitionOf(
  callee: Callee,
): Pick<FunctionDefinition, "parameters" | "optional" | "rest"> {
  if (!callee.receiver) {
    const definition =
      callee.name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(callee.name);
    if (definition) return definition;
  } else {
    const definition =
      callee.receiver.type === "unknown" || callee.receiver.type === "null"
        ? methodsNamed(callee.name)[0]?.[1]
        : methodOf(callee.receiver.type, callee.name);
    if (definition) return definition;
  }
  throw new Error(`No registered definition for ${callee.name}.`);
}

/** The call of a function with the names of its parameters, such as title.contains(text). */
export function callSignature(callee: Callee): string {
  return signature(callName(callee), definitionOf(callee));
}

function callName(callee: Callee): string {
  return callee.receiver
    ? `${callee.receiver.field ?? "value"}.${callee.name}`
    : callee.name;
}

function describeCount(
  definition: Pick<FunctionDefinition, "parameters" | "optional" | "rest">,
): string {
  const least = definition.parameters.length;
  const most = least + (definition.optional?.length ?? 0);
  const plural = (count: number) =>
    `${count} argument${count === 1 ? "" : "s"}`;
  if (definition.rest) return `at least ${plural(least)}`;
  return least === most ? plural(least) : `${least} to ${plural(most)}`;
}

export function codeOfFault(
  fault: ItemQueryFault,
  dataset: QueryDataset,
): PlainFault["code"] {
  if (fault.kind === "group") return "invalid-group";
  if (fault.kind === "plain") return fault.code;
  if (fault.kind === "syntax" || fault.kind === "custom-key")
    return "invalid-filter";
  if (fault.kind === "arity") return "wrong-argument-count";
  if (fault.kind === "argument-type") return "wrong-argument-type";
  if (fault.kind === "operand-type") return "wrong-operand-type";
  if (fault.kind === "unreadable") return "unfilterable-field";
  if (fault.kind === "formula-name") return "invalid-formula-name";
  if (fault.kind === "formula-result") return "invalid-formula-result";
  if (fault.kind === "formula-cycle") return "formula-cycle";
  if (fault.kind === "reads-faulted-formula") return "reads-faulted-formula";
  switch (fault.role) {
    case "formula":
      return "unknown-formula";
    case "global":
    case "method":
      return "unknown-function";
    case "property":
      return "unknown-property";
    case "projection-path":
      return dataset.definition(dataset.rootName(fault.name))
        ? "unknown-path"
        : "unknown-field";
    case "sortable-field":
      return dataset.definition(dataset.rootName(fault.name))
        ? "unsortable-field"
        : "unknown-field";
    case "field":
    case "custom-field":
      return "unknown-field";
  }
}

function diagnoseUnknown(
  sourceFault: Extract<Fault, { readonly kind: "unknown" }>,
  text: string,
  { dataset, context, ...location }: DiagnosisContext,
): Diagnostic<PlainFault["code"]> {
  const prefix = dataset.customPrefix;
  const fault =
    prefix && sourceFault.role === "field" && sourceFault.customFields
      ? { ...sourceFault, name: prefix + sourceFault.name }
      : sourceFault;
  if (fault.role === "formula")
    return diagnoseUnknownFormula(fault, text, location);
  if (
    fault.role === "projection-path" ||
    fault.role === "sortable-field" ||
    (fault.role === "custom-field" &&
      (location.argument === "fields" || location.argument === "group"))
  )
    return diagnoseRequestName(fault, text, { ...location, dataset });
  const candidates =
    fault.role === "custom-field"
      ? (fault.customFields ?? [])
      : candidatesFor(fault.role, fault.receiver?.type, dataset);
  const nearby = fault.dotted
    ? [`${prefix}custom[${JSON.stringify(fault.name)}]`]
    : nearMatches(fault.name, candidates);
  const receiverSwap = receiverSwapCorrection(fault, text, {
    dataset,
    context,
  });
  const guidance = crossRoleGuidance(fault, prefix);
  // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a field name is an identifier: a near name that differs in letter case only gets the case correction
  const caseCorrection = nearby[0]?.toLowerCase() === fault.name.toLowerCase();
  const hint = receiverSwap
    ? `Try: ${receiverSwap}`
    : caseCorrection
      ? suggestionAction(
          {
            role: fault.role,
            suggestion:
              fault.role === "custom-field" && !fault.dotted
                ? `${prefix}custom[${JSON.stringify(nearby[0]!)}]`
                : nearby[0]!,
            text,
            at: fault.at,
          },
          nearby.length === 1,
        )
      : guidance
        ? guidance.action
        : nearby.length > 0
          ? suggestionAction(
              {
                role: fault.role,
                suggestion:
                  fault.role === "custom-field" && !fault.dotted
                    ? `${prefix}custom[${JSON.stringify(nearby[0]!)}]`
                    : nearby[0]!,
                text,
                at: fault.at,
              },
              nearby.length === 1,
            )
          : fault.customFields?.length === 0
            ? "The connected Zotero source has no custom fields."
            : recoveryAction(fault.role, candidates, {
                receiverType: fault.receiver?.type,
                dataset,
              });
  const suggestions =
    nearby.length > 0 ? nearby : receiverSwap ? [receiverSwap] : [];
  const message = unknownMessage(fault, dataset);
  const diagnostic = renderDiagnostic(
    {
      code: codeOfFault(fault, dataset),
      message,
      hint,
      location: {
        ...location,
        ...(location.argument === "filter" || location.argument === "formulas"
          ? { span: fault.at }
          : {}),
      },
    },
    text,
    { found: fault.name, expected: candidates },
  );
  const notes = [
    ...receiverNotes(fault.receiver, dataset),
    ...roleNotes(fault, guidance),
    ...(fault.role === "field" && fault.customFields?.some(hasBareForm)
      ? [
          `Custom fields with a bare form: ${fault.customFields
            .filter(hasBareForm)
            .map((name) => JSON.stringify(name))
            .join(", ")}.`,
        ]
      : []),
    ...(nearby.length > 1
      ? [
          `Similar ${rolePlural(fault.role)}: ${nearby.map((name) => (fault.role === "custom-field" ? JSON.stringify(name) : name)).join(", ")}.`,
        ]
      : []),
  ];
  return {
    ...diagnostic,
    report: [...diagnostic.report.slice(0, -1), ...notes, hint],
    suggestions,
  };
}

function diagnoseUnknownFormula(
  fault: Extract<Fault, { readonly kind: "unknown" }>,
  text: string,
  location: ItemQueryErrorLocation,
): Diagnostic<"unknown-formula"> {
  const defined = fault.formulas ?? [];
  const hint =
    defined.length === 0
      ? "No correction. The request defines no formulas."
      : `No correction. Defined formulas: ${defined.join(", ")}.`;
  if (location.argument === "filter" || location.argument === "formulas") {
    return renderDiagnostic(
      {
        code: "unknown-formula",
        message:
          fault.name === ""
            ? "The formula reference has no name."
            : `formula.${fault.name} reads the Formula ${JSON.stringify(fault.name)}, which the request does not define.`,
        hint,
        location: { ...location, span: fault.at },
      },
      text,
      { found: fault.name, expected: defined },
    );
  }
  const entry =
    projectionEntry(text, location.index) ?? `formula.${fault.name}`;
  const diagnostic = renderDiagnostic(
    {
      code: "unknown-formula",
      message: `${JSON.stringify(entry)} reads the Formula ${JSON.stringify(fault.name)}, which the request does not define.`,
      hint,
      location: { ...location, span: { from: 0, to: entry.length } },
    },
    entry,
    { found: fault.name, expected: defined },
  );
  return {
    ...diagnostic,
    location: {
      argument: location.argument,
      index: location.index,
      path: location.path,
    },
  };
}

export function diagnoseUnusedFormula(
  name: string,
): Diagnostic<"unused-formula"> {
  return {
    ...renderDiagnostic(
      {
        code: "unused-formula",
        message: `The request defines formula.${name} and reads it nowhere, so the query does not compute it.`,
        hint: `Add formula.${name} to fields to get its value, or remove it from formulas.`,
        location: { argument: "formulas", path: name },
      },
      "",
      { found: name, expected: ["formula.<name> in fields"] },
    ),
    severity: "warning",
  };
}

function projectionCandidates(dataset: QueryDataset): readonly string[] {
  const paths = (path: string, shape: ValueShape): string[] => [
    path,
    ...(shape.kind === "object"
      ? Object.entries(shape.keys).flatMap(([key, child]) =>
          paths(`${path}.${key}`, child),
        )
      : shape.kind === "list"
        ? paths(`${path}[0]`, shape.element)
        : []),
  ];
  return unique(
    dataset.names.flatMap((name) => {
      const definition = dataset.definition(name);
      return definition ? paths(name, definition.shape) : [];
    }),
  );
}

function diagnoseGroup(
  fault: Extract<Fault, { readonly kind: "group" }>,
  text: string,
  { dataset, ...location }: DiagnosisContext,
): Diagnostic<"invalid-group"> {
  if (fault.problem === "each") {
    const count = fault.name.split("[]").length - 1;
    return renderDiagnostic(
      {
        code: "invalid-group",
        message: faultMessage(fault, dataset),
        hint: "Keep one [], after the Relation List whose element values form the groups.",
        location,
      },
      text,
      { found: `${count} []`, expected: ["one []"] },
    );
  }
  const path = planPath(fault.name, dataset.resolvePath);
  const shape = "kind" in path ? undefined : path.shape;
  const each =
    shape?.kind === "list" && !("kind" in path) && path.each === 0
      ? { prefix: `${fault.name}[]`, element: shape.element }
      : shape && !("kind" in path) && path.each === 1
        ? { prefix: fault.name, element: shape }
        : undefined;
  const fields = each && scalarFields(each.element);
  const elementPaths = each
    ? each.element.kind === "scalar"
      ? [each.prefix]
      : (fields ?? []).map((field) => `${each.prefix}.${field}`)
    : [];
  const suggestions = elementPaths.map((element) =>
    shellArgument("group", element),
  );
  const hint =
    each?.element.kind === "scalar"
      ? `Try: ${suggestions[0]}`
      : (fields?.length ?? 0) > 0
        ? `Group by one field of each element, as in ${shellArgument("group", `${each!.prefix}.<field>`)}.`
        : "Use one scalar Projection Path, such as library, date.year, or item.citationKey, or a path with one [] whose element is scalar.";
  const diagnostic = renderDiagnostic(
    {
      code: "invalid-group",
      message: faultMessage(fault, dataset),
      hint,
      location,
    },
    text,
    {
      found: fault.name,
      expected:
        elementPaths.length > 0
          ? elementPaths
          : [
              "one scalar Projection Path, or one [] path with a scalar element",
            ],
    },
  );
  const notes =
    fields !== undefined && fields.length > 0
      ? [`${each!.prefix} has these fields: ${fields.join(", ")}.`]
      : [];
  return {
    ...diagnostic,
    report: [...diagnostic.report.slice(0, -1), ...notes, hint],
    suggestions,
  };
}

function scalarFields(shape: ValueShape): readonly string[] | undefined {
  if (shape.kind === "object")
    return Object.entries(shape.keys)
      .filter(([, child]) => child.kind === "scalar")
      .map(([key]) => key);
  if (shape.kind === "record") {
    const vocabulary = shape.vocabulary();
    return vocabulary.projectionFields.filter(
      (field) => vocabulary.field(field)?.shape.kind === "scalar",
    );
  }
  return undefined;
}

function requestNames(
  fault: Extract<Fault, { kind: "unknown" }>,
  dataset: QueryDataset,
  argument: ItemQueryErrorLocation["argument"],
) {
  const sort = fault.role === "sortable-field";
  const group = argument === "group";
  const custom = fault.role === "custom-field";
  const candidates = sort
    ? dataset.sortableFields
    : custom
      ? (fault.customFields ?? [])
      : projectionCandidates(dataset).filter((name) => {
          if (!group) return true;
          const path = planPath(name, dataset.resolvePath);
          return !("kind" in path) && path.scalar;
        });
  const root = dataset.rootName(fault.name);
  const exact = candidates.filter(
    // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a field name is an identifier: a candidate that differs in letter case only is the name that the query meant
    (name) => name.toLowerCase() === fault.name.toLowerCase(),
  );
  const elementPath =
    !group && fault.pathResolution?.expected === "list-element"
      ? `${fault.name.slice(0, fault.pathResolution.offset)}[]${fault.name.slice(fault.pathResolution.offset)}`
      : undefined;
  const nearby =
    elementPath && !("kind" in planPath(elementPath, dataset.resolvePath))
      ? [elementPath]
      : sort && root !== fault.name && candidates.includes(root)
        ? [root]
        : exact.length > 0
          ? exact
          : nearMatches(fault.name, candidates);
  return { sort, group, custom, candidates, root, nearby };
}

export function correctedName(
  fault: ItemQueryFault,
  dataset: QueryDataset,
  argument: ItemQueryErrorLocation["argument"],
) {
  if (fault.kind !== "unknown" || fault.role === "formula") return;
  const { nearby, custom, candidates } = requestNames(fault, dataset, argument);
  if (
    nearby.length === 0 &&
    !custom &&
    dataset.customPrefix &&
    !fault.name.includes(".")
  ) {
    const parent = candidates.filter((name) =>
      name.startsWith(dataset.customPrefix),
    );
    const matches = nearMatches(
      fault.name,
      parent.map((name) => name.slice(dataset.customPrefix.length)),
    );
    if (matches.length === 1) return dataset.customPrefix + matches[0];
  }
  if (nearby.length !== 1) return;
  return custom
    ? `${dataset.customPrefix}custom[${JSON.stringify(nearby[0])}]`
    : nearby[0];
}

function diagnoseRequestName(
  fault: Extract<Fault, { kind: "unknown" }>,
  text: string,
  { dataset, ...location }: DiagnosisContext,
): Diagnostic<ItemQueryErrorCode> {
  const { sort, group, custom, candidates, root, nearby } = requestNames(
    fault,
    dataset,
    location.argument,
  );
  const keys =
    location.index === undefined
      ? []
      : sort
        ? [location.index, "field"]
        : [location.index];
  const argument = group ? "group" : sort ? "sort" : "fields";
  const corrected =
    nearby.length === 1
      ? group
        ? custom
          ? `${dataset.customPrefix}custom[${JSON.stringify(nearby[0])}]`
          : nearby[0]!
        : replaceJsonValue(
            text,
            keys,
            custom
              ? `${dataset.customPrefix}custom[${JSON.stringify(nearby[0])}]`
              : nearby[0]!,
          )
      : undefined;
  const entry = group
    ? text
    : custom
      ? (projectionEntry(text, location.index) ?? fault.name)
      : fault.name;
  const suggestions =
    corrected === undefined ? nearby : [shellArgument(argument, corrected)];
  const column = searchColumnOf(fault);
  const below = searchColumnBelow(fault);
  const hint = column
    ? searchColumnAction(column)
    : below
      ? searchColumnAction(below, fault.name)
      : corrected !== undefined
        ? `Try: ${suggestions[0]}`
        : nearby.length > 0
          ? `Similar ${sort ? "Sortable Fields" : "Projection Paths"}: ${nearby.map((name) => (fault.role === "custom-field" ? JSON.stringify(name) : name)).join(", ")}.`
          : recoveryAction(fault.role, candidates, { dataset });
  const diagnostic = renderDiagnostic(
    {
      code: codeOfFault(fault, dataset),
      message: unknownMessage(fault, dataset),
      hint,
      location: {
        ...location,
        path:
          location.path ??
          (group
            ? "group"
            : `${argument}[${location.index ?? 0}]${sort ? ".field" : ""}`),
        span: { from: 0, to: entry.length },
      },
    },
    entry,
    {
      found: fault.pathResolution?.found ?? fault.name,
      expected: fault.pathResolution
        ? [fault.pathResolution.expected]
        : candidates,
    },
  );
  const notes = sort
    ? [
        "A Sortable Field is a top-level field with one value.",
        `Sortable Fields include ${dataset.defaultFields.filter((name) => candidates.includes(name)).join(", ")}.`,
      ]
    : [];
  const definition = dataset.definition(root);
  if (!sort && definition) {
    const shape =
      definition.shape.kind === "list"
        ? definition.shape.element
        : definition.shape;
    if (shape.kind === "object")
      notes.push(
        `${root}${definition.shape.kind === "list" ? " entries have" : " has"} these Projection Paths: ${Object.keys(shape.keys).join(", ")}.`,
      );
  }
  return {
    ...diagnostic,
    location: group
      ? diagnostic.location
      : {
          argument,
          index: location.index,
          path: diagnostic.location!.path,
        },
    suggestions,
    report: [...diagnostic.report.slice(0, -1), ...notes, hint],
  };
}

function projectionEntry(text: string, index?: number): string | undefined {
  try {
    const fields: unknown = JSON.parse(text);
    if (!Array.isArray(fields)) return undefined;
    const entry: unknown = fields[index ?? 0];
    return typeof entry === "string" ? entry : undefined;
  } catch {
    return undefined;
  }
}

function receiverSwapCorrection(
  fault: Extract<Fault, { readonly kind: "unknown" }>,
  text: string,
  { dataset, context }: Pick<DiagnosisContext, "dataset" | "context">,
): string | undefined {
  if (fault.role !== "method" || !fault.receiver) return undefined;
  const receiver = fault.receiver;
  const receiverType = receiver.type;
  if (receiverType === "unknown") return undefined;
  const root = parseExpressionAst(text).ast;
  if (!root) return undefined;
  const call = findMethodCall(root, fault);
  if (!call || call.args.length !== 1) return undefined;
  const argument = call.args[0]!;
  const argumentText = text.slice(argument.from, argument.to);
  const argumentPlan = dataset.planFilter(argumentText, context);
  if ("kind" in argumentPlan || argumentPlan.root.valueType === "unknown")
    return undefined;
  const methods = methodsNamed(fault.name).filter(([owner, definition]) => {
    const parameter = definition.parameters[0];
    return (
      owner === argumentPlan.root.valueType &&
      definition.parameters.length === 1 &&
      (definition.optional?.length ?? 0) === 0 &&
      !definition.rest &&
      parameter !== undefined &&
      takesType(parameter, receiverType)
    );
  });
  if (methods.length !== 1) return undefined;
  const receiverText = text.slice(receiver.at.from, receiver.at.to);
  const replacement = `${argumentText}.${fault.name}(${receiverText})`;
  const corrected =
    text.slice(0, call.from) + replacement + text.slice(call.to);
  return "kind" in dataset.planFilter(corrected, context)
    ? undefined
    : corrected;
}

function findMethodCall(
  node: ExpressionNode,
  fault: Extract<Fault, { readonly kind: "unknown" }>,
): Extract<ExpressionNode, { readonly type: "call" }> | undefined {
  if (
    node.type === "call" &&
    node.callee.type === "object-access" &&
    node.callee.property === fault.name &&
    node.callee.to - fault.name.length === fault.at.from &&
    node.callee.to === fault.at.to
  )
    return node;
  const children: readonly ExpressionNode[] = (() => {
    switch (node.type) {
      case "binary":
        return [node.left, node.right];
      case "unary":
        return [node.operand];
      case "call":
        return [node.callee, ...node.args];
      case "array-access":
        return [node.object, node.index];
      case "object-access":
        return [node.object];
      case "array":
        return node.elements;
      case "group":
        return [node.expression];
      default:
        return [];
    }
  })();
  for (const child of children) {
    const found = findMethodCall(child, fault);
    if (found) return found;
  }
  return undefined;
}

function candidatesFor(
  role: Role,
  receiverType: StaticType | undefined,
  dataset: QueryDataset,
): readonly string[] {
  switch (role) {
    case "field":
      return fieldCandidates(dataset);
    case "global":
      return GLOBAL_FUNCTION_NAMES;
    case "method":
      return receiverType !== undefined && receiverType !== "unknown"
        ? unique(
            METHOD_ENTRIES.filter(
              ([type]) => type === "any" || type === receiverType,
            ).map(([, name]) => name),
          )
        : METHOD_NAMES;
    case "property":
      return receiverType !== undefined && receiverType !== "unknown"
        ? unique(
            PROPERTY_ENTRIES.filter(([type]) => type === receiverType).map(
              ([, name]) => name,
            ),
          )
        : PROPERTY_NAMES;
    case "custom-field":
    case "projection-path":
    case "sortable-field":
    case "formula":
      return [];
  }
}

function fieldCandidates(dataset: QueryDataset): readonly string[] {
  return dataset.names.flatMap((name) => {
    const filter = dataset.filterField(name);
    if (!filter?.filterable) return [];
    const definition = dataset.definition(name);
    if (!definition) return [name];
    const { shape } = definition;
    if (shape.kind === "list") return [name, `${name}[0]`];
    if (shape.kind !== "object") return [name];
    return [
      name,
      ...Object.keys(shape.keys)
        .filter((key) => propertyOf(filter.value.type, key) !== undefined)
        .map((key) => `${name}.${key}`),
    ];
  });
}

const unique = (names: readonly string[]): readonly string[] => [
  ...new Set(names),
];

const searchColumnOf = ({
  role,
  name,
}: Extract<Fault, { readonly kind: "unknown" }>): SearchColumn | null =>
  isSearchColumn(name) &&
  (role === "field" || role === "sortable-field" || role === "projection-path")
    ? name
    : null;

const searchColumnBelow = ({
  role,
  name,
}: Extract<Fault, { readonly kind: "unknown" }>): SearchColumn | null => {
  const root = /^[^.[]+/u.exec(name)?.[0];
  return role === "projection-path" &&
    root !== undefined &&
    root !== name &&
    isSearchColumn(root)
    ? root
    : null;
};

export function indexAdvice(fault: ItemQueryFault): PlainFault["indexAdvice"] {
  if (fault.kind === "plain") return fault.indexAdvice;
  if (
    fault.kind === "unknown" &&
    (searchColumnOf(fault) || searchColumnBelow(fault))
  )
    return "fields";
  return undefined;
}

const searchColumnAction = (name: SearchColumn, at: string = name) =>
  `Remove ${at} here. ${name} ${SEARCH_COLUMN_PREDICATES[name]}: give ${name} in fields.`;

function unknownMessage(
  fault: Extract<Fault, { readonly kind: "unknown" }>,
  dataset: Pick<QueryDataset, "family">,
): string {
  const family = dataset.family;
  const { role, name, receiver } = fault;
  const quoted = JSON.stringify(name);
  if (searchColumnOf(fault))
    return `${quoted} is valid only in fields, with a search.`;
  const below = searchColumnBelow(fault);
  if (below)
    return `${quoted} is a path below the search field ${below}: fields take ${below} only as a whole.`;
  switch (role) {
    case "field": {
      if (name === "if" || GLOBAL_FUNCTIONS.has(name))
        return `${quoted} is a function, not a field.`;
      return `${quoted} is not a field of ${family}.`;
    }
    case "global":
      return `${quoted} is not a global function of ${family}.`;
    case "method":
      return receiver && receiver.type !== "unknown"
        ? `A ${receiver.type} has no method ${quoted}.`
        : `${quoted} is not a method of ${family}.`;
    case "property":
      return receiver && receiver.type !== "unknown"
        ? `A ${receiver.type} has no property ${quoted}.`
        : `${quoted} is not a property of a value.`;
    case "custom-field":
      return fault.dotted
        ? `${quoted} is a custom field that requires bracket access.`
        : `The Zotero source has no custom field named ${quoted}.`;
    case "projection-path":
      if (fault.pathResolution?.expected === "list")
        return `${JSON.stringify(name.slice(0, fault.pathResolution.offset))} is not a list; [] requires a list.`;
      return `${quoted} is not a Projection Path of ${family}.`;
    case "sortable-field":
      return `${quoted} is not a Sortable Field of ${family}.`;
    case "formula":
      return `${quoted} is not a Formula of the request.`;
  }
}

function recoveryAction(
  role: Role,
  candidates: readonly string[],
  {
    receiverType,
    dataset,
  }: { receiverType?: StaticType; dataset: QueryDataset },
): string {
  const family = dataset.family;
  const joined = candidates.join(", ");
  switch (role) {
    case "field":
      return `Use a field from the ${family} Schema; field names are case-sensitive.`;
    case "global":
      return `Use a global function: ${joined}.`;
    case "method":
      return candidates.length === 0
        ? `${sentenceSubject(receiverType)} has no methods.`
        : `Use a method of ${typeSubject(receiverType)}: ${joined}.`;
    case "property":
      return candidates.length === 0
        ? `${sentenceSubject(receiverType)} has no properties.`
        : `Use a property of ${typeSubject(receiverType)}: ${joined}.`;
    case "custom-field":
      return candidates.length > 0
        ? `Use the exact name of a custom field: ${candidates.map((name) => JSON.stringify(name)).join(", ")}.`
        : "Use the exact name of a custom field from the source.";
    case "projection-path":
      return `Use a Projection Path from the ${family} Schema.`;
    case "sortable-field":
      return `Use a Sortable Field from the ${family} Schema.`;
    case "formula":
      return "Define the Formula in formulas.";
  }
}

function typeSubject(type?: StaticType): string {
  return type === undefined || type === "unknown" ? "a value" : `a ${type}`;
}

function sentenceSubject(type?: StaticType): string {
  const subject = typeSubject(type);
  return subject[0]!.toUpperCase() + subject.slice(1);
}

function suggestionAction(
  action: {
    readonly role: Role;
    readonly suggestion: string;
    readonly text: string;
    readonly at: Span;
  },
  unique: boolean,
): string {
  const { role, suggestion, text, at } = action;
  if (unique)
    return `Try: ${text.slice(0, at.from)}${suggestion}${text.slice(at.to)}`;
  switch (role) {
    case "global":
      return `Choose a matching function, such as ${globalSignature(suggestion)}.`;
    case "method":
      return `Choose a matching method, such as value.${suggestion}(...).`;
    case "property":
      return `Choose a matching property, such as value.${suggestion}.`;
    case "field":
    case "custom-field":
    case "projection-path":
    case "sortable-field":
    case "formula":
      return `Choose a matching field, such as ${suggestion}.`;
  }
}

function receiverNotes(
  receiver: Receiver | undefined,
  dataset: QueryDataset,
): readonly string[] {
  if (!receiver) return [];
  if (receiver.type === "unknown" && !receiver.field)
    return ["The receiver's type depends on the Item."];
  const subject = receiver.field ? `\`${receiver.field}\`` : "The receiver";
  const type =
    receiver.type === "list" && receiver.field
      ? dataset.definition(receiver.field)?.relation
        ? "a list of records"
        : "a list of text"
      : `a ${receiver.type}`;
  const notes = [`${subject} is ${type} in a filter.`];
  if (!receiver.field) return notes;
  const shape = dataset.definition(receiver.field)?.shape;
  if (!shape) return notes;
  const paths = structuredPaths(receiver.field, shape);
  if (paths.length === 0) return notes;
  const listed = paths.map((path) => `\`${path}\``).join(", ");
  return [
    ...notes,
    shape.kind === "list"
      ? `In a Query Row, each \`${receiver.field}\` entry has these Projection Paths: ${listed}.`
      : `In a Query Row, \`${receiver.field}\` has these Projection Paths: ${listed}.`,
  ];
}

function structuredPaths(path: string, shape: ValueShape): readonly string[] {
  switch (shape.kind) {
    case "scalar":
    case "json":
    case "record":
    case "custom-fields":
      return [];
    case "object":
      return Object.keys(shape.keys).map((key) => `${path}.${key}`);
    case "list":
      return shape.element.kind === "object"
        ? Object.keys(shape.element.keys).map((key) => `${path}[0].${key}`)
        : [];
  }
}

interface RoleGuidance {
  readonly note: string;
  readonly action: string;
  readonly usage?: string;
}

/** The form that a name has where it is valid, such as max(...values) for a method max. */
export const usageOf = (
  fault: Extract<Fault, { readonly kind: "unknown" }>,
): string | undefined => crossRoleGuidance(fault, "")?.usage;

/** True for a value of a search result that stands where only a field can. */
export const isMisplacedColumn = (
  fault: Extract<Fault, { readonly kind: "unknown" }>,
): boolean => (searchColumnOf(fault) ?? searchColumnBelow(fault)) !== null;

function crossRoleGuidance(
  fault: Extract<Fault, { readonly kind: "unknown" }>,
  customPrefix: string,
): RoleGuidance | undefined {
  const { name, role } = fault;
  if (role === "field" && isSearchColumn(name))
    return {
      note: `${name} is a value of each row of a search, not a field of a record.`,
      action: searchColumnAction(name),
    };
  if (role === "field") {
    const global = name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(name);
    if (!global) return undefined;
    const usage = signature(name, global);
    return {
      usage,
      note: `\`${name}\` is a function.`,
      action: `Call it as \`${usage}\`. For a custom field with the name ${name}, write \`${customPrefix}custom.${name}\`.`,
    };
  }
  if (role === "global" && methodsNamed(name).length > 0) {
    const usage = `value.${name}(...)`;
    return {
      usage,
      note: `\`${name}\` is a method.`,
      action: `Call it on a value as \`${usage}\`.`,
    };
  }
  if (role === "method") {
    const global = name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(name);
    if (global) {
      const usage = signature(name, global);
      return {
        usage,
        note: `\`${name}\` is a global function.`,
        action: `Call it as \`${usage}\`.`,
      };
    }
    if (propertiesNamed(name).length > 0)
      return {
        usage: `value.${name}`,
        note: `\`${name}\` is a property.`,
        action: `Read it as \`value.${name}\`.`,
      };
  }
  if (role === "property") {
    if (methodsNamed(name).length > 0)
      return {
        usage: `value.${name}(...)`,
        note: `\`${name}\` is a method.`,
        action: `Call it as \`value.${name}(...)\`.`,
      };
  }
  return undefined;
}

function roleNotes(
  fault: Extract<Fault, { readonly kind: "unknown" }>,
  guidance?: RoleGuidance,
): readonly string[] {
  if (guidance) return [guidance.note];
  const { name, role } = fault;
  if (role === "method") {
    const owners = methodsNamed(name).map(([owner]) => owner);
    if (owners.length > 0)
      return [
        `\`${name}\` is a method of ${owners.map((owner) => `a ${owner}`).join(" or ")}.`,
      ];
  }
  if (role === "property") {
    const owners = propertiesNamed(name).map(([owner]) => owner);
    if (owners.length > 0)
      return [
        `\`${name}\` is a property of ${owners.map((owner) => `a ${owner}`).join(" or ")}.`,
      ];
  }
  return [];
}

function rolePlural(role: Role): string {
  return role === "property" ? "properties" : `${role}s`;
}

function globalSignature(name: string): string {
  const definition = name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(name);
  return definition ? signature(name, definition) : `${name}(...)`;
}

function signature(
  name: string,
  definition: Pick<FunctionDefinition, "parameters" | "optional" | "rest">,
): string {
  const parts = [
    ...definition.parameters.map((parameter) => parameter.name),
    ...(definition.optional ?? []).map((parameter) => `${parameter.name}?`),
    ...(definition.rest ? [`...${definition.rest.name}`] : []),
  ];
  return `${name}(${parts.join(", ")})`;
}

const OPERAND_TYPES: Readonly<Record<string, string>> = {
  "+": "two numbers, two lists, a string and any value, or a date and a duration",
  "-": "two numbers, or a date and a duration",
  "*": "two numbers",
  "/": "two numbers",
  "%": "two numbers",
  "unary -": "a number",
};

export function renderDiagnostic<Code extends string>(
  base: {
    readonly code: Code;
    readonly message: string;
    readonly hint: string;
    readonly location?: DiagnosticLocation;
  },
  text = "",
  data: {
    readonly found?: string | undefined;
    readonly expected?: readonly string[];
  } = {},
): Diagnostic<Code> {
  const span = base.location?.span;
  const excerpt = span
    ? {
        before: text.slice(Math.max(0, span.from - 40), span.from),
        at: text.slice(span.from, span.to),
        after: text.slice(span.to, span.to + 40),
      }
    : undefined;
  const report = [base.message];
  if (excerpt) {
    const escapedLength = (value: string) => JSON.stringify(value).length - 2;
    report.push(
      excerpt.before + excerpt.at + excerpt.after,
      " ".repeat(escapedLength(excerpt.before)) +
        "^".repeat(Math.max(1, escapedLength(excerpt.at))),
    );
  }
  report.push(base.hint);
  return {
    ...base,
    severity: "error",
    report,
    ...(excerpt ? { excerpt } : {}),
    found: data.found ?? "",
    expected: data.expected ?? [],
    suggestions: [],
  };
}

const SPOKEN_OPERATORS: Readonly<Record<string, string>> = {
  "&&": "AND",
  "||": "OR",
  "!": "NOT",
};

function syntaxMessage({ found, expected }: SyntaxFault) {
  return `Found ${found === null ? "end of filter" : JSON.stringify(found)} where the filter takes ${expected.join(", ")}.`;
}

function diagnoseSyntax(
  fault: SyntaxFault,
  text: string,
  location: ItemQueryErrorLocation,
): Diagnostic<"invalid-filter"> {
  const matches = fault.expected.filter(
    (form) =>
      fault.found !== null &&
      text.slice(fault.from, fault.to) === fault.found &&
      SPOKEN_OPERATORS[form] === fault.found.toUpperCase(),
  );
  const suggestions =
    matches.length === 1
      ? [text.slice(0, fault.from) + matches[0] + text.slice(fault.to)]
      : [];
  const expected = fault.expected.join(", ");
  const diagnostic = renderDiagnostic(
    {
      code: "invalid-filter",
      message: syntaxMessage(fault),
      hint:
        suggestions.length > 0 ? `Try: ${suggestions[0]}` : `Use ${expected}.`,
      location: { ...location, span: { from: fault.from, to: fault.to } },
    },
    text,
    { found: fault.found ?? "end of filter", expected: fault.expected },
  );
  const report = [...diagnostic.report];
  if (fault.opened) {
    const start = Math.max(0, fault.from - 40);
    const opener = fault.opened;
    const markerStart =
      opener.from < start ? Math.max(0, opener.from - 40) : start;
    const notes: string[] = [];
    if (opener.from < start)
      notes.push(text.slice(markerStart, opener.to + 40));
    notes.push(
      `${" ".repeat(
        JSON.stringify(text.slice(markerStart, opener.from)).length - 2,
      )}^ Opened here. Missing ${JSON.stringify(opener.closer)}.`,
    );
    report.splice(report.length - 1, 0, ...notes);
  }
  return { ...diagnostic, suggestions, report };
}

function inFormula<D extends Diagnostic<string>>(
  diagnostic: D,
  name: string,
): D {
  const message = `In formula.${name}: ${diagnostic.message}`;
  return {
    ...diagnostic,
    message,
    report: [message, ...diagnostic.report.slice(1)],
  };
}

export interface WarningSource {
  readonly text: string;
  readonly formula?: string;
}

export type ExpressionWarning =
  | Diagnostic<"key-outside-target-libraries" | "unknown-collection">
  | (Diagnostic<"always-true" | "never-true"> & {
      readonly [COMPARISON]: Comparison;
    });

export function diagnoseWarning(
  fault:
    | Extract<Fault, { kind: "constant" }>
    | KeyLibraryWarning
    | CollectionWarning,
  source: WarningSource,
  context: WarningContext,
): ExpressionWarning {
  const diagnostic = diagnoseExpressionWarning(fault, source, context);
  const { formula } = source;
  if (formula === undefined) return diagnostic;
  return inFormula(
    {
      ...diagnostic,
      location: { ...diagnostic.location, argument: "formulas", path: formula },
    },
    formula,
  );
}

function diagnoseExpressionWarning(
  fault:
    | Extract<Fault, { kind: "constant" }>
    | KeyLibraryWarning
    | CollectionWarning,
  { text, formula }: WarningSource,
  { clock, dataset, context }: WarningContext,
): ExpressionWarning {
  if (fault.kind === "unknown-collection") {
    return {
      ...renderDiagnostic(
        {
          code: "unknown-collection",
          message: `Collection path ${JSON.stringify(fault.path)} was not found in the selected Libraries.`,
          hint: "Collection paths are case-sensitive. Each selected Library has its own paths.",
          location: { argument: "filter", span: fault.at },
        },
        text,
        {
          found: fault.path,
          expected: ["a Collection path in the selected Libraries"],
        },
      ),
      severity: "warning",
      suggestions: fault.suggestions,
    };
  }
  if (fault.kind === "key-library") {
    const suggestion = fault.include && `library=${fault.include}`;
    return {
      ...renderDiagnostic(
        {
          code: "key-outside-target-libraries",
          message: `Indexed Key "${fault.key}" names ${fault.library}, which is outside the Target Libraries.`,
          hint: suggestion
            ? `Use ${suggestion} to include ${fault.library}.`
            : "Check the Indexed Key. This source does not have the specified library.",
          location: { argument: "filter", span: fault.at },
        },
        text,
        { found: fault.key, expected: [fault.library] },
      ),
      severity: "warning",
      suggestions: suggestion ? [suggestion] : [],
    };
  }
  const left = text.slice(fault.left.at.from, fault.left.at.to);
  const right = text.slice(fault.right.at.from, fault.right.at.to);
  const suggestion = constantCorrection(fault, text, {
    clock,
    dataset,
    context,
  });
  const whole = parseExpressionAst(text).ast;
  const ungroup = (node: ExpressionNode): ExpressionNode =>
    node.type === "group" ? ungroup(node.expression) : node;
  const root = whole && ungroup(whole);
  const selectsAll =
    formula === undefined &&
    fault.value &&
    root?.from === fault.at.from &&
    root.to === fault.at.to;
  const comparison = { left, right, fault, selectsAll, noun: dataset.noun };
  const diagnostic = renderDiagnostic<"always-true" | "never-true">(
    {
      code: fault.value ? "always-true" : "never-true",
      message: comparisonMessage(comparison),
      hint: suggestion
        ? `Try: ${suggestion}`
        : "Compare values of the same type.",
      location: { argument: "filter", span: fault.at },
    },
    text,
    {
      found: `${fault.left.type} ${fault.operator} ${fault.right.type}`,
      expected: ["operands of the same type"],
    },
  );
  const start = Math.max(0, fault.at.from - 40);
  const length = (from: number, to: number) =>
    JSON.stringify(text.slice(from, to)).length - 2;
  const report = [...diagnostic.report];
  report[2] =
    " ".repeat(length(start, fault.left.at.from)) +
    "-".repeat(length(fault.left.at.from, fault.left.at.to)) +
    " ".repeat(length(fault.left.at.to, fault.right.at.from)) +
    "^".repeat(length(fault.right.at.from, fault.right.at.to));
  return {
    ...diagnostic,
    severity: "warning",
    [COMPARISON]: comparison,
    report,
    suggestions: suggestion ? [suggestion] : [],
  };
}

function converts(value: FilterValue): boolean {
  return value !== null && !isError(value);
}

function constantCorrection(
  fault: Extract<Fault, { kind: "constant" }>,
  text: string,
  { clock, dataset, context }: WarningContext,
): string | undefined {
  const left = text.slice(fault.left.at.from, fault.left.at.to);
  const right = text.slice(fault.right.at.from, fault.right.at.to);
  const rightAst = parseExpressionAst(right).ast;
  const eligible = (definition: FunctionDefinition) => {
    const parameter = definition.parameters[0];
    return (
      definition.parameters.length === 1 &&
      !definition.scope &&
      !definition.rest &&
      parameter &&
      fault.right.type !== "unknown" &&
      takesType(parameter, fault.right.type) &&
      (!parameter.values ||
        (rightAst?.type === "string" &&
          parameter.values.includes(rightAst.value)))
    );
  };
  let replacement: string | undefined;
  if (fault.operator === "==" || fault.operator === "!=") {
    const members = METHOD_ENTRIES.filter(
      ([owner, , definition]) =>
        owner === fault.left.type &&
        definition.diagnosticCorrection === "membership" &&
        definition.returns === "boolean" &&
        eligible(definition),
    );
    if (members.length === 1) {
      const leftAst = parseExpressionAst(left).ast;
      const receiver =
        leftAst?.type === "binary" || leftAst?.type === "unary"
          ? `(${left})`
          : left;
      replacement = `${fault.operator === "!=" ? "!" : ""}${receiver}.${members[0]![1]}(${right})`;
    }
  }
  if (!replacement && rightAst?.type === "string") {
    const literal = parseExpressionAst(rightAst.value).ast;
    if (
      literal &&
      (literal.type === "number" ||
        literal.type === "boolean" ||
        literal.type === "string" ||
        (literal.type === "unary" &&
          literal.operator === "-" &&
          literal.operand.type === "number"))
    ) {
      const type = literal.type === "unary" ? "number" : literal.type;
      if (type === fault.left.type)
        replacement = `${left} ${fault.operator} ${rightAst.value.trim()}`;
    }
    if (!replacement) {
      const conversions = [...GLOBAL_FUNCTIONS].filter(
        ([, definition]) =>
          definition.diagnosticCorrection === "conversion" &&
          definition.returns === fault.left.type &&
          eligible(definition) &&
          converts(
            definition.call(null, [rightAst.value], {
              clock,
              chargeRescan: NO_RESCAN_CHARGE,
            }),
          ),
      );
      if (conversions.length === 1)
        replacement = `${left} ${fault.operator} ${conversions[0]![0]}(${right})`;
    }
  }
  if (!replacement) return undefined;
  const corrected =
    text.slice(0, fault.at.from) + replacement + text.slice(fault.at.to);
  return "kind" in dataset.planFilter(corrected, context)
    ? undefined
    : corrected;
}

export interface DecodeFault {
  readonly parameter: string;
  readonly message: string;
  readonly hint?: string;
  readonly issue?: {
    readonly path: string;
    readonly span?: { readonly from: number; readonly to: number };
    readonly expected: string;
    readonly received: string;
    readonly keys?: readonly (string | number)[];
    readonly input?: unknown;
    readonly allowed?: readonly string[];
  };
  readonly received?: readonly (readonly [string, string])[];
  readonly shellSplit?: boolean;
  readonly accepted?: readonly string[];
}

export function decodeCorrection(fault: DecodeFault) {
  const issue = fault.issue;
  const raw =
    fault.received?.find(([key]) => key === fault.parameter)?.[1] ?? "";
  if (issue?.allowed && typeof issue.input === "string") {
    const input = issue.input;
    const prefixes = issue.allowed.filter((value) => input.startsWith(value));
    const matches =
      prefixes.length > 0 ? prefixes : nearMatches(input, issue.allowed);
    if (matches.length === 1) {
      const corrected = replaceJsonValue(raw, issue.keys ?? [], matches[0]!);
      if (corrected !== undefined)
        return { parameter: fault.parameter, value: corrected };
    }
  }
  if (fault.shellSplit && fault.received) {
    const index = fault.received.findIndex(([key]) => key === fault.parameter);
    const previous = fault.received[index - 1];
    if (previous) {
      const rest = fault.received.slice(index);
      const next = rest.findIndex(([key]) => fault.accepted?.includes(key));
      const tokens = rest
        .slice(0, next === -1 ? undefined : next)
        .map(([key, value]) => (value === "true" ? key : `${key}=${value}`));
      return {
        parameter: previous[0],
        value: [previous[1], ...tokens].join(" "),
      };
    }
  }
}

export function diagnoseDecode(
  fault: DecodeFault,
  action: string,
): Diagnostic<"invalid-argument"> {
  const issue = fault.issue;
  const expected = issue?.allowed ?? (issue ? [issue.expected] : []);
  const raw =
    fault.received?.find(([key]) => key === fault.parameter)?.[1] ?? "";
  const correction = decodeCorrection(fault);
  const suggestions = correction
    ? [shellArgument(correction.parameter, correction.value)]
    : [];
  const jsonIssue =
    issue && (fault.parameter === "fields" || fault.parameter === "sort");
  const found =
    issue?.input !== null && typeof issue?.input === "object"
      ? JSON.stringify(issue.input)
      : issue?.received;
  const message =
    jsonIssue && !issue.span
      ? `${issue.path} received ${found}; expected ${expected.map((value) => (issue.allowed ? JSON.stringify(value) : value)).join(" or ")}.`
      : fault.message;
  const hint =
    suggestions.length > 0 ? `Try: ${suggestions[0]}` : (fault.hint ?? action);
  const entry = issue?.span
    ? raw
    : typeof issue?.input === "string"
      ? issue.input
      : (found ?? "");
  const diagnostic = renderDiagnostic(
    {
      code: "invalid-argument",
      message,
      hint,
      location: {
        argument: fault.parameter,
        ...(issue?.span
          ? { span: issue.span }
          : jsonIssue
            ? { span: { from: 0, to: entry.length } }
            : {}),
        ...(issue
          ? {
              path: issue.path,
              ...(typeof issue.keys?.[0] === "number"
                ? { index: issue.keys[0] }
                : {}),
            }
          : {}),
      },
    },
    entry,
    { found, expected },
  );
  const result = {
    ...diagnostic,
    location: {
      argument: fault.parameter,
      ...(issue?.span ? { span: issue.span } : {}),
      ...(issue
        ? {
            path: issue.path,
            ...(typeof issue.keys?.[0] === "number"
              ? { index: issue.keys[0] }
              : {}),
          }
        : {}),
    },
    suggestions,
    ...(fault.shellSplit && fault.received
      ? {
          report: [
            ...diagnostic.report.slice(0, -1),
            `Received arguments: ${JSON.stringify(fault.received)}.`,
            hint,
          ],
        }
      : {}),
  };
  return result;
}

export function shellArgument(name: string, value: string): string {
  return `${name}='${value.replaceAll("'", "'\"'\"'")}'`;
}

function replaceJsonValue(
  text: string,
  keys: readonly (string | number)[],
  value: string,
): string | undefined {
  try {
    const root: unknown = JSON.parse(text);
    if (keys.length === 0) return JSON.stringify(value);
    let parent: unknown = root;
    for (const key of keys.slice(0, -1)) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key))
        return undefined;
      parent = (parent as Record<string | number, unknown>)[key];
    }
    const key = keys.at(-1)!;
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key))
      return undefined;
    (parent as Record<string | number, unknown>)[key] = value;
    return JSON.stringify(root);
  } catch {
    return undefined;
  }
}
