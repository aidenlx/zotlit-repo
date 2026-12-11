import { Context } from "effect";
import { HttpApi } from "effect/http-api";
import { describe, expect, it } from "vitest";

import {
  Source,
  StreamCloseReasons,
  StreamMessages,
  supportedVersions,
  ZoteroLocalApi,
  ZoteroWebApi,
} from "./index.ts";

const CITATION =
  /^(?:zotero|zotero-dataserver|zotero-better-bibtex|zotero-stream-server)@[^:]+:[^:]+:[1-9]\d*$/;

const endpoints: {
  readonly name: string;
  readonly group: keyof typeof supportedVersions;
  readonly citations: ReadonlyArray<string>;
}[] = [];
const collect = {
  onGroup() {},
  onEndpoint({
    group,
    endpoint,
    mergedAnnotations,
  }: {
    readonly group: { readonly identifier: string };
    readonly endpoint: { readonly identifier: string };
    readonly mergedAnnotations: Context.Context<never>;
  }) {
    endpoints.push({
      name: `${group.identifier}.${endpoint.identifier}`,
      group: group.identifier as keyof typeof supportedVersions,
      citations: Context.get(mergedAnnotations, Source),
    });
  },
};
HttpApi.reflect(ZoteroWebApi, collect);
HttpApi.reflect(ZoteroLocalApi, collect);
for (const [name, { source }] of [
  ...Object.entries(StreamMessages),
  ...Object.entries(StreamCloseReasons),
])
  endpoints.push({
    name: `stream.${name}`,
    group: "stream",
    citations: source,
  });

describe.each(endpoints)("$name", ({ group, citations }) => {
  const { repo, minimum, latest } = supportedVersions[group];
  const versions = citations.map((citation) => citation.split(":")[0]);

  it("cites its source as <repo>@<tag|sha>:<path>:<line>", () => {
    expect(citations.length).toBeGreaterThan(0);
    expect(citations.filter((citation) => !CITATION.test(citation))).toEqual(
      [],
    );
  });

  it(`cites ${repo}@${minimum}, the minimum it supports`, () => {
    expect(versions).toContain(`${repo}@${minimum}`);
  });

  it(`cites ${repo}@${latest}, the latest release reviewed`, () => {
    expect(versions).toContain(`${repo}@${latest}`);
  });
});
