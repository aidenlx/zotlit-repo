import { Effect, Result } from "effect";

import {
  checkQuery,
  correctedName,
  decodeCorrection,
  shellArgument,
  indexAdvice,
} from "@zotlit/item-query";
import type { ItemQueryError, QuerySummary } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import type { Correction, Request } from "./advice.ts";
import { checkedAdvice, HOST } from "./advice.ts";
import type { Diagnostic } from "./contract.ts";
import { rejectionDiagnostic } from "./contract.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { queryDecoder } from "./decode.ts";
import type { WordSearch } from "./search-help.ts";
import { SEARCH_HELP } from "./search-help.ts";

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

type Warning = QuerySummary["warnings"][number];

export function recoverWarnings(
  query: DecodedQuery,
  mode: WordSearch,
  warnings: readonly Warning[],
) {
  const byCode = Object.groupBy(warnings, (warning) => warning.code);
  return warnings.map((warning) => {
    if (warning.suggestions.length === 0)
      return checkedAdvice(mode, warning, { fallback: warning.hint });
    const { argument, path, span } = warning.location!;
    const formula = argument === "formulas" ? path : undefined;
    const text =
      formula === undefined ? query.filter : query.formulas?.[formula];
    const collection = warning.code === "unknown-collection";
    const fallback = collection
      ? warning.hint
      : warning.code === "key-outside-target-libraries"
        ? "Check the Indexed Key and select a library that is available on this source."
        : "Compare values of the same type.";
    const suggestions =
      byCode[warning.code]!.length === 1 ? warning.suggestions : [];
    return checkedAdvice(mode, warning, {
      fallback,
      query,
      candidates: suggestions.flatMap((suggestion): Correction[] => {
        if (suggestion.startsWith("library="))
          return [{ request: query, suggestion, hint: warning.hint }];
        if (!text) return [];
        const expression =
          collection && span
            ? text.slice(0, span.from) +
              JSON.stringify(suggestion) +
              text.slice(span.to)
            : suggestion;
        const request =
          formula === undefined
            ? { ...query, filter: expression }
            : {
                ...query,
                formulas: { ...query.formulas, [formula]: expression },
              };
        return [{ request, suggestion, hint: warning.hint }];
      }),
    });
  });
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
  const names =
    initial?.fault.kind === "unknown" ? initial.fault.customFields : undefined;
  const check = (request: Request) =>
    checkQuery(dataset, { ...request, customFields: names }, indexed);
  let request: Request = query;
  let error = initial ?? check(request);
  const faults: string[] = initial ? [] : [first.message];
  const removed = { fields: 0, sort: 0 };
  const changes = new Set<"fields" | "sort">();
  if (!initial && first.location?.argument === "sort") changes.add("sort");
  let complete = initial !== undefined || changes.size > 0;
  while (error) {
    const { argument, index, path } = error.location;
    const current = advice(error, mode);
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
    error = check(request);
  }
  if (faults.length === 1) {
    if (!initial)
      return checkedAdvice(mode, first, {
        fallback: "Check the arguments and run the query again.",
        query,
        candidates: first.suggestions.map((suggestion) => ({
          request: query,
          suggestion,
        })),
      });
    if (
      first.code === "unknown-formula" &&
      first.found &&
      first.expected.length === 0
    ) {
      const formulas = {
        ...query.formulas,
        [first.found]: `${dataset.customPrefix}date.year`,
      };
      return checkedAdvice(mode, first, {
        fallback: first.hint,
        query,
        candidates: [
          {
            request: { ...query, formulas },
            suggestion: shellArgument("formulas", JSON.stringify(formulas)),
          },
        ],
      });
    }
    if (first.suggestions.length === 0)
      return checkedAdvice(mode, first, { fallback: first.hint });
    if (!complete) return expressionAdvice(initial, query, mode);
  }
  if (complete) {
    const suggestion = [...changes]
      .map((key) => shellArgument(key, JSON.stringify(request[key])))
      .join(" ");
    return checkedAdvice(
      mode,
      faults.length === 1
        ? first
        : { ...first, report: [...faults, first.hint] },
      {
        fallback: "Check the fields and sort against the dataset schema.",
        query,
        candidates: [{ request, suggestion }],
        customFields: names,
      },
    );
  }
  const hint = "Correct each listed argument and run the query again.";
  return checkedAdvice(
    mode,
    { ...first, report: [...faults, hint] },
    { fallback: hint },
  );
}

function expressionAdvice(
  error: ItemQueryError,
  query: DecodedQuery,
  mode: WordSearch,
) {
  const { dataset, diagnostic: first } = error;
  const argument = first.location?.argument;
  if (argument === "group") {
    const name = correctedName(error.fault, dataset, argument);
    const names =
      first.code === "invalid-group" ? first.expected : name ? [name] : [];
    return checkedAdvice(mode, first, {
      fallback: "Choose a scalar field for group.",
      query,
      candidates: names.map((group) => ({
        request: { ...query, group },
        suggestion: shellArgument("group", group),
      })),
      customFields:
        error.fault.kind === "unknown" ? error.fault.customFields : undefined,
    });
  }
  const { fault } = error;
  const text = error.argumentText ?? "";
  const suggestions = first.suggestions.flatMap((value): Correction[] => {
    const expression =
      fault.kind === "unknown"
        ? text.slice(0, fault.at.from) + value + text.slice(fault.at.to)
        : value;
    if (argument === "filter")
      return [
        { request: { ...query, filter: expression }, suggestion: expression },
      ];
    if (argument === "formulas" && error.location.path !== undefined) {
      const formulas = { ...query.formulas, [error.location.path]: expression };
      return [
        {
          request: { ...query, formulas },
          suggestion: shellArgument("formulas", JSON.stringify(formulas)),
        },
      ];
    }
    return [];
  });
  return checkedAdvice(mode, first, {
    fallback: "Check the expression against the dataset schema.",
    query,
    candidates: suggestions,
    customFields: fault.kind === "unknown" ? fault.customFields : undefined,
  });
}

export const queryRejection = Effect.fnUntraced(function* (
  rejection: CliRejection,
  mode: WordSearch,
  decode: ReturnType<typeof queryDecoder>,
) {
  const diagnostic = rejectionDiagnostic(rejection);
  if (
    !HOST[mode].fileExport &&
    (rejection.parameter === "output" || rejection.parameter === "format")
  ) {
    const message = "This host returns JSON inline.";
    return checkedAdvice(
      mode,
      { ...diagnostic, message, report: [message, diagnostic.hint] },
      { fallback: "Omit the file options and run the query again." },
    );
  }
  const args = Object.fromEntries(
    (rejection.received ?? []).filter(
      ([key]) => !rejection.shellSplit || rejection.accepted?.includes(key),
    ),
  );
  const messages = [diagnostic.message];
  let correction = decodeCorrection(rejection);
  if (!correction)
    return checkedAdvice(mode, diagnostic, { fallback: diagnostic.hint });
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
  return checkedAdvice(
    mode,
    { ...diagnostic, report: [...messages, hint] },
    { fallback: hint },
  );
});
