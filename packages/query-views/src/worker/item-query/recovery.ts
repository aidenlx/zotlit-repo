import { Effect, Result, Schema } from "effect";

import {
  checkQuery,
  correctedName,
  decodeCorrection,
  nameDictionary,
  indexAdvice,
} from "@zotlit/item-query";
import type { ItemQueryError, QuerySummary } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  selectorKeySchema,
  compareSelectors,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { LibrarySelector } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { QUERY_DATASETS } from "@zotlit/zotero-reads/contract/query-codec.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import type { Advice, Correction, Edit, Replay } from "./advice.ts";
import { advice, checkedAdvice, HOST, supportsArgument } from "./advice.ts";
import type { Diagnostic } from "./contract.ts";
import { rejectionDiagnostic } from "./contract.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { queryDecoder } from "./decode.ts";
import type { WordSearch } from "./search-help.ts";
import { SEARCH_HELP } from "./search-help.ts";

function describe(error: ItemQueryError, mode: WordSearch) {
  if (error.location.argument === "formulas" && indexAdvice(error.fault)) {
    const message = `Formula ${error.location.path} cannot read a search match.`;
    return {
      ...error.diagnostic,
      message,
      report: [message, ""],
      suggestions: [],
    };
  }
  return SEARCH_HELP[mode].recover(error);
}

type Warning = QuerySummary["warnings"][number];

function expressionEdit(
  query: DecodedQuery,
  formula: string | undefined,
  expression: string,
): Correction {
  if (formula === undefined)
    return { request: { ...query, filter: expression }, changes: ["filter"] };
  const formulas = nameDictionary(
    Object.entries({ ...query.formulas, [formula]: expression }),
  );
  return { request: { ...query, formulas }, changes: ["formulas"] };
}

const readSelector = Schema.decodeUnknownResult(
  selectorKeySchema(() => "Invalid library selector"),
);

export function recoverWarning(
  query: DecodedQuery,
  warning: Warning,
  selected: readonly LibrarySelector[],
): Advice<Warning> {
  if (warning.code === "key-outside-target-libraries") {
    const selector = readSelector(warning.expected[0]);
    if (Result.isFailure(selector) || warning.suggestions.length === 0)
      return advice(warning);
    const libraries = [...selected, selector.success].toSorted(
      compareSelectors,
    );
    return advice(warning, [
      {
        request: {
          ...query,
          libraries: {
            scope: { mode: "selected", libraries },
            parameter: "library",
          },
        },
        changes: ["libraries"],
      },
    ]);
  }
  const { argument, path, span } = warning.location ?? {};
  const formula = argument === "formulas" ? path : undefined;
  const text = formula === undefined ? query.filter : query.formulas?.[formula];
  if (!text || warning.code === "unused-formula") return advice(warning);
  return advice(
    warning,
    warning.suggestions.map((value) => {
      const expression =
        warning.code === "unknown-collection" && span
          ? text.slice(0, span.from) +
            JSON.stringify(value) +
            text.slice(span.to)
          : value;
      return expressionEdit(query, formula, expression);
    }),
  );
}

export function recoverQuery(
  query: DecodedQuery,
  mode: WordSearch,
  source: ItemQueryError | { diagnostic: Diagnostic; edits: readonly Edit[] },
): Advice<Diagnostic> {
  const initial = "_tag" in source ? source : undefined;
  const first = "_tag" in source ? describe(source, mode) : source.diagnostic;
  const edits = "_tag" in source ? [] : source.edits;
  const { dataset } = CLI_DATASETS[query.from];
  const indexed = mode === "index";
  const names =
    initial?.fault.kind === "unknown" ? initial.fault.customFields : undefined;
  const check = (request: DecodedQuery) =>
    checkQuery(dataset, { ...request, customFields: names }, indexed);
  let request: DecodedQuery = query;
  let error = initial ?? check(request);
  const faults: string[] = initial ? [] : [first.message];
  const removed = { fields: 0, sort: 0 };
  const changes = new Set<Edit>(edits);
  let complete = initial !== undefined || changes.size > 0;
  while (error) {
    const { argument, index, path } = error.location;
    const current = describe(error, mode);
    if (
      names === undefined &&
      error.fault.kind === "unknown" &&
      error.fault.customFields !== undefined
    ) {
      faults.push(
        `${path ?? argument} — Check the field name against the source schema.`,
      );
      complete = false;
      break;
    }
    if ((argument === "fields" || argument === "sort") && index !== undefined) {
      const position = index + removed[argument];
      faults.push(`${argument}[${position}] — ${current.message}`);
      const name = correctedName(error.fault, dataset, argument);
      if (argument === "fields") {
        const fields = [...(request.fields ?? dataset.defaultFields)];
        fields.splice(index, 1, ...(name ? [name] : []));
        request = { ...request, fields };
      } else {
        const sort = [...(request.sort ?? dataset.defaultSort)];
        sort.splice(
          index,
          1,
          ...(name ? [{ ...sort[index]!, field: name }] : []),
        );
        request = { ...request, sort };
      }
      if (!name) removed[argument]++;
      changes.add(argument);
    } else {
      faults.push(
        `${argument === "formulas" ? `formula.${path}` : (path ?? argument)} — ${current.message}`,
      );
      complete = false;
      if (argument === "formulas" && path !== undefined) {
        const formulas = { ...request.formulas };
        if (!Object.hasOwn(formulas, path)) break;
        if (error.code === "invalid-formula-name") delete formulas[path];
        else formulas[path] = "null";
        request = {
          ...request,
          formulas: nameDictionary(Object.entries(formulas)),
        };
      } else if (
        argument === "search" ||
        argument === "filter" ||
        argument === "group"
      ) {
        request = { ...request, [argument]: undefined };
      } else break;
    }
    error = check(request);
  }
  if (faults.length === 1) {
    if (!initial) return advice(first, [{ request: query, changes: edits }]);
    if (
      first.code === "unknown-formula" &&
      first.found &&
      first.expected.length === 0
    ) {
      return advice(first, [
        expressionEdit(query, first.found, `${dataset.customPrefix}date.year`),
      ]);
    }
    if (!complete)
      return first.suggestions.length > 0
        ? expressionAdvice(initial, query)
        : advice(first);
  }
  return advice(
    faults.length === 1 ? first : { ...first, report: [...faults, ""] },
    complete ? [{ request, changes: [...changes], customFields: names }] : [],
  );
}

function expressionAdvice(
  error: ItemQueryError,
  query: DecodedQuery,
): Advice<Diagnostic> {
  const { dataset, diagnostic: first, fault } = error;
  const argument = first.location?.argument;
  if (argument === "group") {
    const name = correctedName(fault, dataset, argument);
    const names =
      first.code === "invalid-group" ? first.expected : name ? [name] : [];
    return advice(
      first,
      names.map((group) => ({
        request: { ...query, group },
        changes: ["group"],
      })),
    );
  }
  if (argument !== "filter" && argument !== "formulas") return advice(first);
  const text = error.argumentText ?? "";
  return advice(
    first,
    first.suggestions.map((value) => {
      const expression =
        fault.kind === "unknown"
          ? text.slice(0, fault.at.from) + value + text.slice(fault.at.to)
          : value;
      return expressionEdit(
        query,
        argument === "formulas" ? error.location.path : undefined,
        expression,
      );
    }),
  );
}

function decodeProblem(rejection: CliRejection, mode: WordSearch): Diagnostic {
  const problem = rejectionDiagnostic(rejection);
  if (
    !HOST[mode].plugin &&
    (rejection.shellSplit ||
      !rejection.issue ||
      !supportsArgument(mode, rejection.parameter))
  ) {
    const message = "The cloud query accepts only the arguments in the guide.";
    return { ...problem, message, expected: [], report: [message, ""] };
  }
  return { ...problem, report: [problem.message, ""] };
}

function yearFormula(from: string | undefined) {
  const id = QUERY_DATASETS.find((id) => id === from) ?? "items";
  return JSON.stringify({
    year: `${CLI_DATASETS[id].dataset.customPrefix}date.year`,
  });
}

export const queryRejection = Effect.fnUntraced(function* (
  rejection: CliRejection,
  mode: WordSearch,
  {
    decodeQuery,
    replay,
  }: { decodeQuery: ReturnType<typeof queryDecoder>; replay: Replay<never> },
) {
  const first = decodeProblem(rejection, mode);
  const args = Object.fromEntries(rejection.received ?? []);
  const messages = [first.message];
  const edits = new Set<Edit>();
  let problem = rejection;
  while (!problem.shellSplit) {
    const key = problem.parameter;
    if (key !== "sort" && key !== "formulas" && key !== "from") break;
    const value =
      key === "formulas"
        ? yearFormula(args.from)
        : decodeCorrection(problem)?.value;
    if (value === undefined || args[key] === value) break;
    edits.add(key);
    args[key] = value;
    const decoded = yield* Effect.result(decodeQuery(cliInput(args)));
    if (Result.isSuccess(decoded)) {
      const diagnostic = {
        ...first,
        message: messages.join(" "),
        report: [...messages, ""],
      };
      return yield* checkedAdvice(
        mode,
        recoverQuery(decoded.success, mode, { diagnostic, edits: [...edits] }),
        replay,
      );
    }
    problem = decoded.failure;
    messages.push(decodeProblem(problem, mode).message);
  }
  return yield* checkedAdvice(
    mode,
    advice({ ...first, report: [...messages, ""] }),
    replay,
  );
});

export function replayInline<E>(
  run: (query: DecodedQuery) => Effect.Effect<string, E>,
): Replay<never> {
  return (query) =>
    run(query).pipe(
      Effect.match({
        onFailure: () => false,
        onSuccess: (text) => {
          const answer = JSON.parse(text) as {
            ok: boolean;
            warnings?: unknown[];
          };
          return answer.ok && answer.warnings?.length === 0;
        },
      }),
    );
}
