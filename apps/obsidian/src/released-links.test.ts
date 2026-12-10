import { describe, expect, it } from "vitest";

import { publicLinks } from "@zotlit/protocol";

import { features } from "./features.ts";
import releasedLinks from "./released-links.json" with { type: "json" };

// Public link actions that no release has made yet. Move an action out of
// this list when its first release adds a link to released-links.json.
const newSinceLastRelease: readonly string[] = [];

const handlers = new Map(
  features.flatMap((feature) =>
    feature.protocol.map((handler) => [handler.action, handler] as const),
  ),
);

const actionOf = (link: string) => {
  const url = new URL(link);
  return `${url.host}${url.pathname}`;
};

describe("a link in released-links.json", () => {
  it.each(releasedLinks)("still opens: $madeBy $link", ({ madeBy, link }) => {
    const action = actionOf(link);
    const rule = `A link that ${madeBy} made must still open: keep its action id, its handler and its required query fields, add a field only as an optional one, and make a breaking change under a new action id.`;
    const handler = handlers.get(action);

    expect(handler, `No feature handles ${action}. ${rule}`).toBeDefined();
    expect(
      handler?.query,
      `The handler of ${action} declares no query. Declare it with linkHandler and its entry of publicLinks.`,
    ).toBeTypeOf("function");
    expect(
      () => handler?.query?.(Object.fromEntries(new URL(link).searchParams)),
      `The query of ${link} no longer decodes. ${rule}`,
    ).not.toThrow();
  });
});

describe("each public link action", () => {
  it.each(Object.values(publicLinks).map(({ action }) => action))(
    "has a released link, or is new since the last release: %s",
    (action) => {
      const released = releasedLinks.some(
        ({ link }) => actionOf(link) === action,
      );
      expect(
        released || newSinceLastRelease.includes(action),
        `${action} has no link in released-links.json. Add the link that its release made, or list it in newSinceLastRelease until it ships.`,
      ).toBe(true);
    },
  );
});
