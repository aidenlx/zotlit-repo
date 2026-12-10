import { regex } from "@zotlit/config/regex";

import type { Expression, LanguagePack, Message } from "./language-pack.ts";
import { parseNumericLiteral } from "./language-pack.ts";
import type { StructuredLogger } from "./logger.ts";
import { noopLogger } from "./logger.ts";

type Variables = Record<string, unknown>;

type RenderMessageOptions = {
  locale: string;
  inputs: Record<string, unknown>;
};

export type TargetLocaleMessages = Readonly<
  Record<string, Readonly<Record<string, Message>>>
>;

export type LanguagePackRuntime = {
  install(pack: LanguagePack): void;
  reset(): void;
  getLocale(): string;
  setLogger(logger: StructuredLogger): void;
  setTargetLocale(locale: string): void;
  translate(messageId: string, inputs?: Record<string, unknown>): string;
  translateTarget(messageId: string, inputs?: Record<string, unknown>): string;
};

export type CreateLanguagePackRuntimeOptions = {
  targetLocaleMessages?: TargetLocaleMessages;
};

export type DatetimeInput =
  | string
  | number
  | Temporal.Instant
  | Temporal.PlainDate;

export function createLanguagePackRuntime(
  basePack: LanguagePack,
  { targetLocaleMessages = {} }: CreateLanguagePackRuntimeOptions = {},
): LanguagePackRuntime {
  let logger: StructuredLogger = noopLogger;
  let activePack = basePack;
  let target:
    | { locale: string; messages: Readonly<Record<string, Message>> }
    | undefined;
  const reportedFallbacks = new Set<string>();

  const reportFallback = (
    messageId: string,
    reason: string,
    error?: unknown,
  ): void => {
    if (reportedFallbacks.has(messageId)) return;
    reportedFallbacks.add(messageId);
    logger.debug("Falling back to the base locale for {messageId}: {reason}", {
      messageId,
      reason,
      error,
    });
  };

  const renderFrom = (
    {
      messages,
      locale,
      source,
    }: {
      messages: Readonly<Record<string, Message>>;
      locale: string;
      source?: string;
    },
    messageId: string,
    inputs: Record<string, unknown>,
  ): string | undefined => {
    const message = messages[messageId];
    if (message === undefined) {
      if (source !== undefined) {
        reportFallback(messageId, `the ${source} does not translate it`);
      }
      return undefined;
    }
    try {
      const rendered = renderMessage(message, { locale, inputs });
      if (rendered !== undefined) return rendered;
      if (source !== undefined) {
        reportFallback(messageId, `no variant matched in the ${source}`);
      }
    } catch (error) {
      if (source !== undefined) {
        reportFallback(
          messageId,
          `the ${source} message failed to render`,
          error,
        );
      }
    }
    return undefined;
  };

  const renderFromBase = (
    messageId: string,
    inputs: Record<string, unknown>,
  ): string => {
    const baseMessage = basePack.messages[messageId];
    if (baseMessage === undefined) {
      logger.warn("No base-pack message for {messageId}", { messageId });
      return messageId;
    }
    try {
      const rendered = renderMessage(baseMessage, {
        locale: basePack.locale,
        inputs,
      });
      if (rendered !== undefined) return rendered;
      logger.warn("Base-pack message {messageId} matched no variant", {
        messageId,
        inputs,
      });
    } catch (error) {
      logger.warn("Base-pack message {messageId} failed to render", {
        messageId,
        inputs,
        error,
      });
    }
    return messageId;
  };

  const translate = (
    messageId: string,
    inputs: Record<string, unknown> = {},
  ): string =>
    renderFrom(
      {
        messages: activePack.messages,
        locale: activePack.locale,
        source: activePack === basePack ? undefined : "active pack",
      },
      messageId,
      inputs,
    ) ?? renderFromBase(messageId, inputs);

  const translateTarget = (
    messageId: string,
    inputs: Record<string, unknown> = {},
  ): string =>
    (target === undefined
      ? undefined
      : renderFrom(
          { ...target, source: "target-locale subset" },
          messageId,
          inputs,
        )) ?? renderFromBase(messageId, inputs);

  return {
    install(pack) {
      activePack = pack;
      reportedFallbacks.clear();
      logger.info(
        "Active Language Pack is {locale} with {messageCount} messages",
        {
          locale: pack.locale,
          messageCount: Object.keys(pack.messages).length,
        },
      );
    },
    getLocale() {
      return activePack.locale;
    },
    reset() {
      activePack = basePack;
      target = undefined;
      reportedFallbacks.clear();
    },
    setLogger(nextLogger) {
      logger = nextLogger;
    },
    setTargetLocale(locale) {
      const messages = targetLocaleMessages[locale];
      target = messages === undefined ? undefined : { locale, messages };
      reportedFallbacks.clear();
    },
    translate,
    translateTarget,
  };
}

function renderMessage(
  message: Message,
  { locale, inputs }: RenderMessageOptions,
): string | undefined {
  if (typeof message === "string") return message;

  const variables: Variables = {};
  const inputNames = new Set(
    message.declarations
      .filter((declaration) => declaration.type === "input")
      .map((declaration) => declaration.name),
  );
  for (const name of inputNames) {
    variables[name] = inputs[name];
  }
  for (const declaration of message.declarations) {
    if (declaration.type === "local") {
      variables[declaration.name] = resolveExpression(
        declaration.value,
        locale,
        variables,
      );
    }
  }

  const variant = message.variants.find((candidate) =>
    candidate.matches.every(
      (match) =>
        match.type === "catchall" ||
        matchesLiteral(
          variables[match.key],
          match.value,
          inputNames.has(match.key),
        ),
    ),
  );
  return variant?.pattern
    .map((expression) =>
      String(resolveExpression(expression, locale, variables)),
    )
    .join("");
}

function matchesLiteral(
  value: unknown,
  literal: string,
  isInput: boolean,
): boolean {
  if (value === literal) return true;
  if (!isInput) return false;
  const numericLiteral = parseNumericLiteral(literal);
  return numericLiteral !== undefined && value === numericLiteral;
}

function resolveExpression(
  expression: Expression,
  locale: string,
  variables: Variables,
): unknown {
  switch (expression.type) {
    case "text":
    case "literal":
      return expression.value;
    case "variable":
      return variables[expression.name];
    case "formatter": {
      const argument = resolveExpression(
        expression.argument,
        locale,
        variables,
      );
      const options = Object.fromEntries(
        Object.entries(expression.options).map(([name, value]) => [
          name,
          resolveExpression(value, locale, variables),
        ]),
      );
      const formatterName = expression.name;
      switch (formatterName) {
        case "plural":
          return new Intl.PluralRules(locale, options).select(Number(argument));
        case "number":
          return new Intl.NumberFormat(locale, options).format(
            Number(argument),
          );
        case "datetime":
          return new Intl.DateTimeFormat(locale, options).format(
            toEpochMilliseconds(argument),
          );
        default:
          formatterName satisfies never;
          return undefined;
      }
    }
  }
}

// The extended ISO 8601 form that Temporal.Instant and Temporal.PlainDate
// print: a date, then an optional time with an optional UTC offset.
const ISO_DATE_TIME = regex(
  `^(?<year>[+-]\\d{6}|\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})(?:[T ](?<hour>\\d{2})(?::(?<minute>\\d{2})(?::(?<second>\\d{2})(?:[.,](?<fraction>\\d{1,9}))?)?)?(?<offset>Z|(?<sign>[+-])(?<offsetHour>\\d{2})(?::(?<offsetMinute>\\d{2}))?)?)?$`,
  "i",
);

const MAX_EPOCH_MILLISECONDS = 8.64e15;

// Days from 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's
// days_from_civil).
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear =
    Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  return (
    era * 146_097 +
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear -
    719_468
  );
}

const daysInMonth = (year: number, month: number) =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : 30 + ((month + (month > 7 ? 1 : 0)) % 2);

const notIso = (text: string) =>
  new RangeError(`Not an ISO 8601 date or instant: ${text}`);

// Reads text as Temporal.Instant.from does, else as Temporal.PlainDate.from
// at UTC midnight. iOS 18.6 has no Temporal.
function toEpochMilliseconds(argument: unknown): number {
  if (typeof argument === "number") return argument;
  const text = String(argument);
  const parts = ISO_DATE_TIME.exec(text)?.groups;
  if (parts === undefined || parts.year === "-000000") throw notIso(text);
  const read = (part: string | undefined) => Number(part ?? 0);
  const [year, month, day] = [
    read(parts.year),
    read(parts.month),
    read(parts.day),
  ];
  const [hour, minute, second] = [
    read(parts.hour),
    read(parts.minute),
    read(parts.second),
  ];
  const offsetMinutes =
    (parts.sign === "-" ? -1 : 1) *
    (read(parts.offsetHour) * 60 + read(parts.offsetMinute));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 60 ||
    Math.abs(offsetMinutes) >= 24 * 60 ||
    read(parts.offsetMinute) > 59
  )
    throw notIso(text);
  const epoch =
    daysFromCivil(year, month, day) * 86_400_000 +
    (parts.offset === undefined
      ? 0
      : (hour * 60 + minute - offsetMinutes) * 60_000 +
        // Temporal reads a leap second as :59.
        Math.min(second, 59) * 1000 +
        read((parts.fraction ?? "").padEnd(3, "0").slice(0, 3)));
  if (Math.abs(epoch) > MAX_EPOCH_MILLISECONDS) throw notIso(text);
  return epoch;
}
