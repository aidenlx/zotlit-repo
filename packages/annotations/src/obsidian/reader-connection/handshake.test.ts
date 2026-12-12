import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ConnectHandlers, ReaderApi } from "@zotlit/reader-api";
import { connectReader, READER_API } from "@zotlit/reader-api";

import { readerHandshake } from "./handshake.ts";

import { answeringReader } from "#__fixtures__/reader-answer.ts";

const readerOf = (minor: number) =>
  stubService<ReaderApi>("ReaderApi", {
    api: { major: READER_API.major, minor },
    readerVersion: `1.${minor.toString()}.0`,
  });

const answers = (connect: (handlers: ConnectHandlers) => () => void) => {
  const heard: string[] = [];
  connect({
    onAccept: ({ api }) => heard.push(`accept 1.${api.minor.toString()}`),
    onRefuse: () => heard.push("refuse"),
    onAbsent: () => heard.push("absent"),
  });
  return heard;
};

it("connects ZotLit to a Reader one minor behind, since the plugin and the Reader are released apart", () => {
  const workspace = answeringReader(readerOf(READER_API.minor - 1));

  expect(answers(readerHandshake({ workspace }, "zotlit"))).toEqual([
    `accept 1.${(READER_API.minor - 1).toString()}`,
  ]);
});

it("connects the ZotLit of the release before, which asks for 1.8, to a Reader of this release", () => {
  const workspace = answeringReader(readerOf(READER_API.minor));

  expect(
    answers((handlers) =>
      connectReader(
        workspace,
        { client: "zotlit", major: 1, minor: 8 },
        handlers,
      ),
    ),
  ).toEqual([`accept 1.${READER_API.minor.toString()}`]);
});
