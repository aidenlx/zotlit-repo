import { REPORTED_FAULT } from "@zotlit/item-query";
import type { Diagnostic } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { joinSentences, queryFaultText } from "./query-fault-text.ts";

export type ReaderDiagnosticSource = Pick<Diagnostic, "message" | "hint"> &
  Partial<
    Pick<Diagnostic, "excerpt" | "suggestions" | typeof REPORTED_FAULT>
  > & {
    code: string;
  };

export interface ReaderDiagnostic {
  sentence: string;
  corrections: readonly string[];
  excerpt?: { line: string; from: number; length: number };
}

export function readerDiagnostic(
  source: ReaderDiagnosticSource,
): ReaderDiagnostic {
  const { message, hint, excerpt, suggestions: corrections = [] } = source;
  const fault = source[REPORTED_FAULT];
  const sentence = fault ? queryFaultText(fault) : joinSentences(message, hint);
  if (!excerpt) return { sentence, corrections };
  const head = excerpt.before.slice(excerpt.before.lastIndexOf("\n") + 1);
  const [at = ""] = excerpt.at.split("\n");
  const tail = excerpt.at.includes("\n")
    ? ""
    : (excerpt.after.split("\n")[0] ?? "");
  return {
    sentence,
    corrections,
    excerpt: {
      line: head + at + tail,
      // oxlint-disable-next-line typescript/no-misused-spread -- offsets count code points, not grapheme clusters
      from: [...head].length,
      // oxlint-disable-next-line typescript/no-misused-spread -- offsets count code points, not grapheme clusters
      length: Math.max(1, [...at].length),
    },
  };
}

export function readerText(source: ReaderDiagnosticSource): string {
  const { sentence, corrections } = readerDiagnostic(source);
  return joinSentences(sentence, correctionsText(corrections));
}

export function correctionsText(corrections: readonly string[]): string {
  if (corrections.length === 0) return "";
  return m.query_view_diagnostic_corrections({
    suggestions: corrections.join(", "),
  });
}
