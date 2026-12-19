import type { FilterValue, FilterValueType } from "./filter-values.ts";
import type { WorkMeter } from "./work-budget.ts";

export type EvaluationFault =
  | {
      readonly code: "wrong-operand-type";
      readonly operator: string;
      readonly found: readonly FilterValueType[];
    }
  | {
      readonly code: "wrong-argument-type";
      readonly callee: string;
      readonly index: number;
      readonly found: FilterValueType;
      readonly expected: readonly string[];
    }
  | {
      readonly code: "wrong-subject-type";
      readonly callee: string;
      readonly found: FilterValueType;
    }
  | {
      readonly code: "not-finite";
      readonly operation: string;
    }
  | {
      readonly code: "unparseable-text";
      readonly callee: "number" | "date" | "duration";
      readonly text: string;
    }
  | {
      readonly code: "argument-out-of-range";
      readonly callee: string;
      readonly index: number;
      readonly found: string;
    }
  | {
      readonly code: "invalid-index";
      readonly found: string;
    }
  | {
      readonly code: "date-out-of-range";
      readonly operator: string;
    };

export type EvaluationErrorCode = EvaluationFault["code"];

const evaluationErrorCodes = {
  "wrong-operand-type": true,
  "wrong-argument-type": true,
  "wrong-subject-type": true,
  "not-finite": true,
  "unparseable-text": true,
  "argument-out-of-range": true,
  "invalid-index": true,
  "date-out-of-range": true,
} as const satisfies Record<EvaluationErrorCode, true>;

export const EVALUATION_ERROR_CODES = Object.keys(evaluationErrorCodes);

export interface ErrorValue {
  readonly type: "error";
  readonly fault: EvaluationFault;
}

export function errorValue(fault: EvaluationFault): ErrorValue {
  return { type: "error", fault };
}

export function isError(value: FilterValue | undefined): value is ErrorValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { type: string }).type === "error"
  );
}

export function firstError(
  args: readonly FilterValue[],
): ErrorValue | undefined {
  return args.find((value) => isError(value));
}

export function typeNoun(type: string): string {
  return `${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;
}

export function operandMessage(
  operator: string,
  found: readonly string[],
  work?: WorkMeter,
): string {
  work?.charge(found.length * 16);
  return `The operator ${operator} cannot use ${found.map(typeNoun).join(" and ")}.`;
}

/** A JSON string has two quotes and at most six characters per UTF-16 unit. */
export function quotedText(text: string, work?: WorkMeter): string {
  work?.charge(2 + 6 * text.length);
  work?.memory?.charge("text", 2 + 6 * text.length);
  return JSON.stringify(text);
}

export function renderEvaluationFault(
  fault: EvaluationFault,
  work?: WorkMeter,
): string {
  work?.memory?.charge(
    "text",
    128 +
      ("found" in fault && typeof fault.found === "string"
        ? fault.found.length
        : 0),
  );
  switch (fault.code) {
    case "wrong-operand-type":
      return operandMessage(fault.operator, fault.found, work);
    case "wrong-argument-type":
      work?.charge(fault.expected.length * 16);
      return `Argument ${fault.index + 1} of ${fault.callee} is ${typeNoun(fault.found)}; ${fault.callee} takes ${fault.expected.join(" or ")} there.`;
    case "wrong-subject-type":
      return `${fault.callee} does not apply to ${typeNoun(fault.found)}.`;
    case "not-finite":
      return `The result of ${fault.operation} is not a finite number.`;
    case "unparseable-text":
      return `${fault.callee}() cannot read ${quotedText(fault.text, work)} as ${typeNoun(fault.callee)}.`;
    case "argument-out-of-range":
      return `Argument ${fault.index + 1} of ${fault.callee} is ${fault.found}, outside the values that ${fault.callee} takes.`;
    case "invalid-index":
      return `The index ${fault.found} is not an integer.`;
    case "date-out-of-range":
      return `The date arithmetic of ${fault.operator} gives a date outside the range of dates.`;
  }
}
