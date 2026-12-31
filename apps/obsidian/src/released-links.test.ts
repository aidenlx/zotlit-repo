import type { Schema } from "effect";
import { SchemaAST } from "effect";
import { describe, expect, it } from "vitest";

import { publicLinks } from "@zotlit/protocol";

import { features } from "./features.ts";
import releasedLinks from "./released-links.json" with { type: "json" };

// An action (field ""), a field, or one value of a field, of publicLinks that
// no release has made. Remove its line when a release makes it and released-links.json
// gets its link.
const newSinceLastRelease: readonly {
  readonly action: string;
  readonly field: string;
  readonly value?: string;
  readonly reason: string;
}[] = [
  {
    action: "zotlit/open",
    field: "scope",
    reason:
      "open and update share one query; no release made scope on an open link",
  },
  {
    action: "zotlit/open-in-reader",
    field: "",
    reason: "no release made the reader link of a template",
  },
  {
    action: "zotlit/open-in-reader",
    field: "attachment-key",
    reason: "no release made the reader link of a template",
  },
];

const handlers = new Map(
  features.flatMap((feature) =>
    feature.protocol.map((handler) => [handler.action, handler] as const),
  ),
);

const actionOf = (link: string) => {
  const url = new URL(link);
  return `${url.host}${url.pathname}`;
};
const queryOf = (link: string) =>
  Object.fromEntries(new URL(link).searchParams);

const literalsOf = (ast: SchemaAST.AST): string[] =>
  SchemaAST.isLiteral(ast)
    ? [String(ast.literal)]
    : SchemaAST.isUnion(ast)
      ? ast.types.flatMap(literalsOf)
      : [];

const fieldsOf = (schema: Schema.Top) => {
  const encoded = SchemaAST.toEncoded(schema.ast);
  if (!SchemaAST.isObjects(encoded))
    throw new Error("A public link query is an object");
  return encoded.propertySignatures.map(({ name, type }) => ({
    name: String(name),
    values: literalsOf(type),
  }));
};

const linksOf = (action: string) =>
  releasedLinks.filter(({ link }) => actionOf(link) === action);

const listed = (action: string, field: string, value?: string) =>
  newSinceLastRelease.some(
    (entry) =>
      entry.action === action &&
      entry.field === field &&
      (entry.value === undefined || entry.value === value),
  );

describe("a link in released-links.json", () => {
  it.each(releasedLinks)("still opens: $madeBy $link", ({ madeBy, link }) => {
    const action = actionOf(link);
    const rule = `A link that the ${madeBy} made must still open: keep its action id, its handler and its query fields, add a field only as an optional one, and make a breaking change under a new action id.`;
    const handler = handlers.get(action);

    expect(handler, `No feature handles ${action}. ${rule}`).toBeDefined();
    expect(
      handler?.query,
      `The handler of ${action} declares no query. Declare it with linkHandler and its entry of publicLinks.`,
    ).toBeTypeOf("function");
    const link_ = Object.values(publicLinks).find((l) => l.action === action);
    const fields = new Set(fieldsOf(link_!.schema).map(({ name }) => name));
    for (const key of Object.keys(queryOf(link)))
      expect(
        fields.has(key),
        `The query of ${action} has no field ${key} any more, so the link drops it. ${rule}`,
      ).toBe(true);
    expect(
      () => handler?.query?.(queryOf(link)),
      `The query of ${link} no longer decodes. ${rule}`,
    ).not.toThrow();
  });
});

describe("each publicLinks action", () => {
  it.each(Object.values(publicLinks).map(({ action }) => action))(
    "has a released link, or is new since the last release: %s",
    (action) => {
      expect(
        linksOf(action).length > 0 ||
          newSinceLastRelease.some(
            (entry) => entry.action === action && entry.field === "",
          ),
        `No link in released-links.json opens ${action}. Add the link that a release made, or name the action in newSinceLastRelease with field "" until a release makes it.`,
      ).toBe(true);
    },
  );
});

describe("each field of each publicLinks query", () => {
  const cases = Object.values(publicLinks).flatMap(({ action, schema }) =>
    fieldsOf(schema).flatMap(({ name, values }) => [
      {
        action,
        field: name,
        value: undefined as string | undefined,
        shown: "",
      },
      ...values.map((value) => ({ action, field: name, value, shown: value })),
    ]),
  );

  it.each(cases)(
    "has a released link, or is new since the last release: $action $field $shown",
    ({ action, field, value }) => {
      const made = linksOf(action).some(({ link }) => {
        const query = queryOf(link);
        return value === undefined ? field in query : query[field] === value;
      });
      expect(
        made || listed(action, field, value),
        `No link in released-links.json gives ${action} the field ${field}${value === undefined ? "" : `=${value}`}. Add the link that a release made with it, or name it in newSinceLastRelease until a release makes it.`,
      ).toBe(true);
    },
  );
});
