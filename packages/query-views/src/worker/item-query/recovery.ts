import { Effect, Result } from "effect";

import {
  checkQuery,
  correctedName,
  decodeCorrection,
  shellArgument,
  indexAdvice,
} from "@zotlit/item-query";
import type { ItemQueryError, ItemQueryRequest } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import type { Diagnostic } from "./contract.ts";
import { rejectionDiagnostic } from "./contract.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { queryDecoder } from "./decode.ts";
import type { WordSearch } from "./search-help.ts";
import { SEARCH_HELP } from "./search-help.ts";

type Request = Omit<ItemQueryRequest, "libraries">;

function advice(error: ItemQueryError, mode: WordSearch) {
  if (error.location.argument === "formulas" && indexAdvice(error.fault)) {
    const message = `Formula ${error.location.path} cannot read a search match.`;
    const hint = "Change the formula to read a field from the dataset.";
    return {
      ...error.diagnostic,
      message,
      hint,
      report: [message, hint],
      suggestions: [],
    };
  }
  return SEARCH_HELP[mode].recover(error);
}

function withSuggestions(
  diagnostic: Diagnostic,
  suggestions: string[],
  fallback: string,
): Diagnostic {
  const hint = suggestions.length > 0 ? `Try: ${suggestions[0]}` : fallback;
  return {
    ...diagnostic,
    hint,
    suggestions,
    report: [...diagnostic.report.slice(0, -1), hint],
  };
}

export function recoverQuery(
  query: DecodedQuery,
  mode: WordSearch,
  source: ItemQueryError | Diagnostic,
): Diagnostic {
  const initial = "_tag" in source ? source : undefined;
  const first = "_tag" in source ? advice(source, mode) : source;
  const { dataset } = CLI_DATASETS[query.from];
  const indexed = mode === "index";
  let request: Request = query;
  let error = initial ?? checkQuery(dataset, request, indexed);
  const faults: string[] = initial ? [] : [first.message];
  const removed = { fields: 0, sort: 0 };
  const changes = new Set<"fields" | "sort">();
  if (!initial && first.location?.argument === "sort") changes.add("sort");
  let complete = initial !== undefined || changes.size > 0;
  while (error) {
    const { argument, index, path } = error.location;
    const current = advice(error, mode);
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
        `${path ?? argument} — ${current.message} ${current.suggestions.length === 0 ? current.hint : ""}`.trimEnd(),
      );
      complete = false;
      if (argument === "formulas" && path !== undefined) {
        const formulas = { ...request.formulas };
        if (!Object.hasOwn(formulas, path)) break;
        if (error.code === "invalid-formula-name") delete formulas[path];
        else formulas[path] = "null";
        request = { ...request, formulas };
      } else if (
        argument === "search" ||
        argument === "filter" ||
        argument === "group"
      ) {
        request = { ...request, [argument]: undefined };
      } else break;
    }
    error = checkQuery(dataset, request, indexed);
  }
  if (faults.length === 1) {
    if (!initial || first.suggestions.length === 0) return first;
    if (!complete) return expressionAdvice(initial, query, indexed);
  }
  if (complete) {
    const suggestion = [...changes]
      .map((key) => shellArgument(key, JSON.stringify(request[key])))
      .join(" ");
    return withSuggestions(
      faults.length === 1
        ? first
        : { ...first, report: [...faults, first.hint] },
      [suggestion],
      first.hint,
    );
  }
  const hint = "Correct each listed argument and run the query again.";
  return {
    ...first,
    hint,
    suggestions: [],
    report: [...faults, hint],
  };
}

function expressionAdvice(
  error: ItemQueryError,
  query: DecodedQuery,
  indexed: boolean,
) {
  const { dataset, diagnostic: first } = error;
  const argument = first.location?.argument;
  if (argument === "group") {
    const name = correctedName(error.fault, dataset, argument);
    const names =
      first.code === "invalid-group" ? first.expected : name ? [name] : [];
    const valid = names.filter(
      (group) => !checkQuery(dataset, { ...query, group }, indexed),
    );
    return withSuggestions(
      first,
      valid.map((group) => shellArgument("group", group)),
      "Choose a scalar field for group.",
    );
  }
  const { fault } = error;
  const text = error.argumentText ?? "";
  const suggestions = first.suggestions.flatMap((value) => {
    const expression =
      fault.kind === "unknown"
        ? text.slice(0, fault.at.from) + value + text.slice(fault.at.to)
        : value;
    if (
      argument === "filter" &&
      !checkQuery(dataset, { ...query, filter: expression }, indexed)
    )
      return [expression];
    if (argument === "formulas" && error.location.path !== undefined) {
      const formulas = { ...query.formulas, [error.location.path]: expression };
      if (!checkQuery(dataset, { ...query, formulas }, indexed))
        return [shellArgument("formulas", JSON.stringify(formulas))];
    }
    return [];
  });
  return withSuggestions(
    first,
    suggestions,
    "Check the expression against the dataset schema.",
  );
}

export const queryRejection = Effect.fnUntraced(function* (
  rejection: CliRejection,
  mode: WordSearch,
  decode: ReturnType<typeof queryDecoder>,
) {
  const diagnostic = rejectionDiagnostic(rejection);
  const args = Object.fromEntries(
    (rejection.received ?? []).filter(
      ([key]) => !rejection.shellSplit || rejection.accepted?.includes(key),
    ),
  );
  const messages = [diagnostic.message];
  let correction = decodeCorrection(rejection);
  if (!correction) return diagnostic;
  while (correction && args[correction.parameter] !== correction.value) {
    args[correction.parameter] = correction.value;
    const decoded = yield* Effect.result(decode(cliInput(args)));
    if (Result.isSuccess(decoded)) {
      if (messages.length === 1)
        return recoverQuery(decoded.success, mode, diagnostic);
      const suggestion = shellArgument(correction.parameter, correction.value);
      const hint = `Try: ${suggestion}`;
      return recoverQuery(decoded.success, mode, {
        ...diagnostic,
        message: messages.join(" "),
        hint,
        report: [...messages, hint],
        suggestions: [suggestion],
      });
    }
    const problem = decoded.failure;
    messages.push(rejectionDiagnostic(problem).message);
    if (problem.parameter !== "sort" || rejection.parameter !== "sort") break;
    correction = decodeCorrection(problem);
  }
  const hint = "Correct the invalid arguments and run the query again.";
  return { ...diagnostic, hint, report: [...messages, hint], suggestions: [] };
});
