import { regex } from "@zotlit/config/regex";
import { MAX_SYNTAX_TREE_DEPTH } from "@zotlit/filter-expression";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";

import type { QueryDataset } from "./dataset.ts";
import { GLOBAL_FUNCTION_NAMES } from "./filter-functions.ts";
import type { RegExpProblem, UnsupportedRegExp } from "./linear-regexp.ts";
import { regexpRule } from "./linear-regexp.ts";
import { LITERAL_BYTES } from "./literal-limit.ts";
import { FORMS, MATCH } from "./match-condition.ts";
import type { SearchProblem } from "./search-conditions.ts";
import type { SearchColumn } from "./search-matches.ts";
import { SEARCH_COLUMN_PREDICATES } from "./search-matches.ts";

const HINTS = {
  regexp:
    "Write a regular expression as /pattern/flags with JavaScript syntax, such as /^the /i, and the flags d, g, i, m, s, u, and y at most once each.",
  depth:
    'Remove parentheses around one value, and test many values with one list, such as ["ABCD2345", "EFGH6789"].contains(key).',
  unsupportedRegexp:
    "Write the pattern without that part, or test the text with contains, startsWith, or endsWith.",
} as const;

const forCustomField = (custom: string | null) =>
  custom === null
    ? ""
    : ` For a custom field with the name ${MATCH}, write ${custom}.`;

export const SEARCH_FORMS: Readonly<
  Record<
    UnsupportedSearchForm,
    { readonly says: string; readonly action: string }
  >
> = {
  "word-or-condition": {
    says: "joins a word and a condition with OR",
    action:
      "Join only words, such as memory OR attention, or only conditions of one key, such as tag:a OR tag:b. For a word or a condition, do one search for the word and one search for the condition.",
  },
  "two-keys": {
    says: "joins conditions of two keys with OR",
    action:
      "Join conditions of one key, such as tag:a OR tag:b. Write an or of two keys in the filter.",
  },
  "excluded-in-or": {
    says: "has a - in an OR",
    action:
      "Remove the -, or exclude the term apart from the OR, such as memory OR attention -survey.",
  },
  "more-in-parentheses": {
    says: "has parentheses with an OR, and the parentheses hold more than the terms of that OR",
    action:
      "Put in parentheses only the words or the conditions that OR joins, such as (memory OR attention) author:Posner.",
  },
  "nested-parentheses": {
    says: "has parentheses with an OR in other parentheses with an OR",
    action: "Write one level of parentheses, such as (a OR b OR c).",
  },
  "excluded-parentheses": {
    says: "has a - before a parenthesis",
    action:
      "Put a - before each word to exclude, such as -memory -attention. The search then removes each match that has one of these words.",
  },
};

const KEY_BEFORE_PARENTHESES = regex(
  '^(?<key>(?<minus>[-－]?)[^\\s:：()（）]+[:：])[(（](?<inside>[^-－\\s()（）"][^\\s()（）"]*(?:\\s+OR\\s+[^-－\\s()（）"][^\\s()（）"]*)+)[)）]',
  "u",
);
const OR_BETWEEN = /\s+OR\s+/u;

export function keyBeforeEach(rest: string): string | undefined {
  const { key, minus, inside } =
    KEY_BEFORE_PARENTHESES.exec(rest)?.groups ?? {};
  if (key === undefined || inside === undefined) return undefined;
  const join = minus === "" ? " OR " : " ";
  return inside
    .split(OR_BETWEEN)
    .map((value) => key + value)
    .join(join);
}

function searchProblem(text: string, found: SearchProblem) {
  const fault = (message: string, hint: string) => ({ message, hint });
  const quoted = JSON.stringify(text);
  switch (found.problem) {
    case "no-word": {
      const findOne =
        "Give a word, such as climate, or a condition, such as author:Posner, or omit the search.";
      if (text.trim() === "") return fault("The search is empty.", findOne);
      if (found.excluded && found.conditions)
        return fault(
          `The search ${quoted} has a - before each word. A word to exclude needs a word to find, and the conditions alone do not count.`,
          'Give a word to find, such as climate -model, or exclude the word in a filter, such as !title.icontains("model").',
        );
      return found.excluded
        ? fault(
            `The search ${quoted} has a - before each word, so it only excludes words.`,
            "Give at least one word without - before it, such as climate -model, or omit the search.",
          )
        : fault(
            `The search ${quoted} has no word with a letter or a number, and no condition.`,
            findOne,
          );
    }
    case "year":
      return {
        message: `year:${found.value} is not a year or a span of years.`,
        hint: "Write the year as 2019, 2015..2019, 2015.. or ..1990.",
      };
    case "form": {
      const { kind, text: part, from } = found.part;
      const { says, action } = SEARCH_FORMS[kind];
      const written =
        kind === "word-or-condition"
          ? keyBeforeEach(text.slice(from))
          : undefined;
      return {
        message: `The part ${JSON.stringify(part)} of the search ${says}.`,
        hint: written
          ? `Write ${written}, with the key before each value.`
          : action,
      };
    }
  }
}

function searchKindsProblem([, dataset, read, index, kind]: Extract<
  PlainReason,
  readonly ["search-kinds", ...unknown[]]
>) {
  const fault = (message: string, hint: string) => ({ message, hint });
  const known = dataset.searchKinds;
  const listed = (joint: "and" | "or") =>
    known.length === 1
      ? known[0]!
      : `${known.slice(0, -1).join(", ")} ${joint} ${known.at(-1)}`;
  if (index === null)
    return fault(
      `search-in names the kinds of units that the words of a search match, and ${read ? "the search has only conditions" : "the request has no search"}.`,
      read
        ? "Give a word in the search, or omit search-in."
        : "Give a search with a word, or omit search-in.",
    );
  if (index === -1)
    return fault(
      "search-in is empty, so the search reads no unit.",
      `Name ${listed("or")} in search-in, or omit search-in to read each kind.`,
    );
  return fault(
    `${dataset.family} searches ${listed("and")} units, and search-in[${index}] is ${JSON.stringify(kind)}.`,
    `Name only ${listed("or")} in search-in, or omit search-in.`,
  );
}

function regexpCause(problem: RegExpProblem) {
  switch (problem[0]) {
    case "duplicate-flag":
      return `repeats the ${problem[1]} flag`;
    case "flags":
      return "has invalid flags";
    case "unterminated-group":
      return "has an unterminated group";
    case "unterminated-class":
      return "has an unterminated character class";
    case "unmatched-close":
      return "has an unmatched closing parenthesis";
    case "nothing-to-repeat":
      return "has a quantifier with nothing to repeat";
    case "reversed-range":
      return "has a character range in reverse order";
    case "reversed-bounds":
      return "has a minimum repetition count greater than its maximum";
    case "duplicate-name":
      return "uses the same capture group name twice";
    case "invalid-name":
      return "has an invalid capture group name";
    case "unknown-reference":
      return "refers to a capture group name that does not exist";
    case "invalid-reference":
      return "has an invalid named capture reference";
    case "invalid-property":
      return "has an invalid Unicode property";
    case "invalid-escape":
      return "has an invalid escape sequence";
    case "invalid-unicode-escape":
      return "has an invalid Unicode escape sequence";
    case "syntax":
      return `has a syntax error at character ${problem[1] + 1}`;
    case "host":
      return "is invalid on this host";
  }
}

export type PlainReason =
  | readonly ["search", string, SearchProblem]
  | readonly [
      "search-kinds",
      Pick<QueryDataset, "searchKinds" | "family">,
      boolean,
      number | null,
      string | null,
    ]
  | readonly ["depth"]
  | readonly ["invalid-regexp", pattern: string, problem: RegExpProblem]
  | readonly ["unsupported-regexp", pattern: string, linear: UnsupportedRegExp]
  | readonly ["context", bound: boolean]
  | readonly ["context-member", member: string]
  | readonly ["unbound", member: string]
  | readonly ["context-field", name: string]
  | readonly ["call"]
  | readonly ["short-form", name: string]
  | readonly ["names", called: string]
  | readonly ["formula-path", text: string, name: string | null]
  | readonly ["formula-order", text: string, verb: "group" | "sort"]
  | readonly ["projection", text: string]
  | readonly ["literal", argument: string]
  | readonly ["match-search", custom: string | null]
  | readonly ["match-place", custom: string | null]
  | readonly ["match-shape", custom: string | null]
  | readonly ["match-value", example: string]
  | readonly ["context-key", member: string, key: string]
  | readonly ["search-field", text: SearchColumn, read: boolean]
  | readonly ["relevance", read: boolean]
  | readonly ["limit", limit: number]
  | readonly ["conditions"]
  | readonly ["duplicate-library", groupID: number | null];
export function plainDiagnostic(reason: PlainReason) {
  switch (reason[0]) {
    case "search":
      return searchProblem(reason[1], reason[2]);
    case "search-kinds":
      return searchKindsProblem(reason);
    case "depth": {
      return {
        message: `The expression nests deeper than ${MAX_SYNTAX_TREE_DEPTH} levels.`,
        hint: HINTS.depth,
      };
    }
    case "invalid-regexp": {
      return {
        message: `The regular expression ${reason[1]} ${regexpCause(reason[2])}.`,
        hint: HINTS.regexp,
      };
    }
    case "unsupported-regexp": {
      const [, pattern, linear] = reason;
      return {
        message: `ZotLit Query does not run the regular expression ${JSON.stringify(pattern)}: ${regexpRule(linear)}.`,
        hint: HINTS.unsupportedRegexp,
      };
    }
    case "context": {
      const [, bound] = reason;
      return {
        message: bound
          ? "this is the Query Context; a filter reads one of its records."
          : "The filter reads this, but the query binds no Query Context.",
        hint: "Read this.item or this.attachment.",
      };
    }
    case "context-member": {
      const [, member] = reason;
      return {
        message: `this has no ${JSON.stringify(member)}; the Query Context has item and attachment.`,
        hint: "Read this.item or this.attachment.",
      };
    }
    case "unbound": {
      const [, member] = reason;
      const noun = member === "item" ? "Item" : "Attachment";
      return {
        message: `The filter reads this.${member}, but the query binds no ${noun} to this.`,
        hint: `Bind this.${member} to an ${noun} when you run the query, such as this-${member}=<Indexed Key> in zotlit:query, or name the ${noun} by its Indexed Key.`,
      };
    }
    case "context-field": {
      const [, name] = reason;
      return {
        message: `A Query Context record gives indexedKey and key; a filter cannot read ${JSON.stringify(name)} on it.`,
        hint: "Compare the record itself, such as item == this.item, or read this.item.indexedKey.",
      };
    }
    case "call": {
      return {
        message: "A call needs the name of a function before its arguments.",
        hint: `Use a global function: ${GLOBAL_FUNCTION_NAMES.join(", ")}. Call a method on a value, such as title.lower().`,
      };
    }
    case "short-form": {
      const [, name] = reason;
      return {
        message: `${name} takes one or more values in quotes.`,
        hint: `Write each value as text in quotes, such as ${name}(${JSON.stringify(name === "hasTag" ? "to-read" : "red")}).`,
      };
    }
    case "names": {
      const [, called] = reason;
      return {
        message: `${called} takes one or more names.`,
        hint: `Write each name in quotes, such as ${called}("Posner").`,
      };
    }
    case "formula-path": {
      const [, text, name] = reason;
      return {
        message: `${JSON.stringify(text)} is not a Formula path: fields reads a Formula as formula.<name>, and a Query Row holds its value under that key.`,
        hint:
          name !== null
            ? `Read the Formula as formula.${name}.`
            : `Read a Formula as formula.<name>.`,
      };
    }
    case "formula-order": {
      const [, text, verb] = reason;
      return {
        message: `A query cannot ${verb} by ${text} yet: it ${verb}s by a field, not by a Formula.`,
        hint: `${verb === "group" ? "Group" : "Sort"} by a field of the Query Dataset.`,
      };
    }
    case "projection": {
      const [, text] = reason;
      return {
        message: `${JSON.stringify(text)} is not a valid Projection Path.`,
        hint: 'Write the path in the template accessor grammar, such as date.year or custom["review.status"].',
      };
    }
    case "literal": {
      const [, argument] = reason;
      return {
        message: `The literal for ${argument} exceeds the limit of ${LITERAL_BYTES} UTF-8 bytes.`,
        hint: "Shorten the text, pattern or list, or split the query.",
      };
    }
    case "match-search": {
      const [, custom] = reason;
      return {
        message:
          "match is the unit that the search matched, and this query has no search with a word.",
        hint: `Add a word to the search, or remove the condition on match from the filter.${forCustomField(custom)}`,
      };
    }
    case "match-place": {
      const [, custom] = reason;
      return {
        message:
          "match stands only as a part of the top-level && of the filter of a query with a search, not in an || or a ! around other parts, a list method or a Formula.",
        hint: `Write the condition on match as its own part, such as match.colorName == "red" && date.year > 2015.${forCustomField(custom)}`,
      };
    }
    case "match-shape": {
      const [, custom] = reason;
      return {
        message: "The search cannot test this condition on match.",
        hint: `Write one of ${FORMS.slice(0, -1).join(", ")} or ${FORMS.at(-1)}; one part can join tests of match.colorName or match.color with ||.${forCustomField(custom)}`,
      };
    }
    case "match-value": {
      const [, example] = reason;
      return {
        message: "A condition on match needs a value in quotes.",
        hint: `Write the value in quotes, such as ${example}.`,
      };
    }
    case "context-key": {
      const [, member, key] = reason;
      return {
        message: `this.${member} names ${JSON.stringify(key)}, which is not an Indexed Key.`,
        hint: 'Bind an Indexed Key: a Zotero Key such as "ABCD2345", with g<groupID> after it for a group Library.',
      };
    }
    case "search-field": {
      const [, text, read] = reason;
      return {
        message: read
          ? `${text} ${SEARCH_COLUMN_PREDICATES[text]}, and the search has only conditions.`
          : `${text} ${SEARCH_COLUMN_PREDICATES[text]}, and the request has no search.`,
        hint: read
          ? `Give a word in the search, or remove ${text} from the fields.`
          : `Give a search, or remove ${text} from the fields.`,
      };
    }
    case "relevance": {
      const [, read] = reason;
      return {
        message: read
          ? "relevance puts the rows in the order of how well they match the words of the search, and the search has only conditions."
          : "relevance puts the rows in the order of how well they match the search, and the request has no search.",
        hint: read
          ? "Give a word in the search, or sort by another field, such as dateModified."
          : "Give a search, or sort by another field, such as dateModified.",
      };
    }
    case "limit": {
      const [, limit] = reason;
      return {
        message: `The limit ${limit} is not a positive integer.`,
        hint: "Use a positive integer, or omit the limit to get every match.",
      };
    }
    case "conditions": {
      return {
        message: "The search has invalid terms or operators.",
        hint: "Use conditions or a filter.",
      };
    }
    case "duplicate-library": {
      const [, groupID] = reason;
      return {
        message: `The request names the Library ${groupID === null ? "personal" : `group:${groupID}`} twice.`,
        hint: "Name each Target Library once.",
      };
    }
  }
}
