import type { DocumentSource } from "#/core/index.ts";
import type {
  ReadStall,
  SavedSource,
  SourcePhase,
} from "#/obsidian/source-state.ts";
import { describe, expect, it } from "vitest";

import {
  NAME_LIMIT,
  askResolver,
  parseSavedSource,
  parseSource,
  sourceStatus,
} from "#/obsidian/source-state.ts";

const SAVED: SavedSource = {
  owner: "cloud",
  ownerName: "Cloud",
  key: "K1",
  name: "paper.pdf",
};
const { ownerName: _, ...UNNAMED } = SAVED;

const SOURCE: DocumentSource = {
  kind: "ranged",
  key: "K1",
  name: "paper.pdf",
  owner: "cloud",
  size: 8,
  read: async (_offset, length) => new Uint8Array(length),
};

const STALLS: readonly ReadStall[] = ["failed", "gone", "refused", "changed"];

/** One or more phases of each kind: a new kind fails to compile here. */
const PHASES: {
  readonly [K in SourcePhase["kind"]]: readonly Extract<
    SourcePhase,
    { readonly kind: K }
  >[];
} = {
  waiting: [
    { kind: "waiting", saved: SAVED },
    { kind: "waiting", saved: UNNAMED },
  ],
  resolving: [
    { kind: "resolving", saved: SAVED },
    { kind: "resolving", saved: UNNAMED },
  ],
  refused: [
    { kind: "refused", saved: SAVED, message: "Sign in to open this PDF." },
    { kind: "refused", saved: SAVED, message: null },
  ],
  unreadable: [{ kind: "unreadable" }],
  shown: STALLS.map((stall) => ({ kind: "shown", source: SOURCE, stall })),
};

describe("sourceStatus", () => {
  it("shows a status in every phase but a shown source whose reads do not wait", () => {
    const silent = Object.values(PHASES)
      .flat()
      .filter((phase) => sourceStatus(phase) === null);
    expect(silent).toEqual([]);
    expect(
      sourceStatus({ kind: "shown", source: SOURCE, stall: null }),
    ).toBeNull();
  });

  it("names the owner while the tab waits for it or asks it, and says what to do when it has no name", () => {
    expect(
      [...PHASES.waiting, ...PHASES.resolving].map(
        (phase) => sourceStatus(phase)?.text,
      ),
    ).toEqual([
      { key: "pdf_reader_source_waiting_named", vars: { plugin: "Cloud" } },
      { key: "pdf_reader_source_waiting" },
      { key: "pdf_reader_source_resolving_named", vars: { plugin: "Cloud" } },
      { key: "pdf_reader_source_resolving" },
    ]);
  });

  it("offers Try again on a changed source only when an owner can give it again", () => {
    const { owner: _owner, ...unowned } = SOURCE;
    expect(
      [SOURCE, unowned].map(
        (source) =>
          sourceStatus({ kind: "shown", source, stall: "changed" })?.retry,
      ),
    ).toEqual([true, false]);
  });
});

describe("parseSource", () => {
  it("reads no source from a value that is not one", () => {
    expect(
      [
        null,
        undefined,
        "paper.pdf",
        {},
        { key: "K1" },
        { key: "K1", name: "a.pdf" },
        { kind: "ranged", key: "K1", name: "a.pdf", read: () => {} },
        { kind: "ranged", key: "K1", name: "a.pdf", size: -1, read: () => {} },
        { kind: "other", key: "K1", name: "a.pdf", read: () => {} },
      ].map((value) => parseSource(value, "cloud")),
    ).toEqual(Array(9).fill(null));
  });

  it("gives the resolver's owner to its answer, cuts a long name, and reads through the answer", async () => {
    const answer = {
      kind: "whole",
      key: "K1",
      name: "x".repeat(10_000),
      ownerName: "Cloud",
      bytes: new Uint8Array([1, 2]),
      read(this: { readonly bytes: Uint8Array }) {
        return Promise.resolve(this.bytes);
      },
    };
    const source = parseSource(answer, "cloud");
    expect(source).toMatchObject({
      kind: "whole",
      key: "K1",
      owner: "cloud",
      ownerName: "Cloud",
    });
    expect(Array.from(source?.name ?? "")).toHaveLength(NAME_LIMIT);
    expect(
      source?.kind === "whole"
        ? await source.read(new AbortController().signal)
        : null,
    ).toEqual(new Uint8Array([1, 2]));
  });
});

describe("parseSavedSource", () => {
  it("reads owner, its name, key and name, and cuts a long name", () => {
    expect(parseSavedSource({ source: SAVED })).toEqual(SAVED);
    expect(parseSavedSource({ source: { owner: 1, key: "K1" } })).toBeNull();
    const long = parseSavedSource({
      source: { ...UNNAMED, name: "y".repeat(1_000) },
    });
    expect(long?.name).toHaveLength(NAME_LIMIT);
    expect(long).not.toHaveProperty("ownerName");
  });
});

describe("askResolver", () => {
  const ask = (resolve: (key: string) => unknown) =>
    askResolver(
      { owner: "cloud", resolve: resolve as never },
      SAVED,
      new AbortController().signal,
    );

  it("reads a throw, a rejection and an answer that is no source as a refusal", async () => {
    expect(
      await Promise.all([
        ask(() => {
          throw new Error("boom");
        }),
        ask(() => Promise.reject(new Error("TypeError: Failed to fetch"))),
        ask(() =>
          Promise.reject(
            Object.assign(new Error("x"), {
              reason: "signed-out",
              message: "Sign in to open this PDF.",
            }),
          ),
        ),
        ask(async () => null),
        ask(() => undefined),
      ]),
    ).toEqual([
      { kind: "refused", message: null },
      { kind: "refused", message: null },
      { kind: "refused", message: "Sign in to open this PDF." },
      { kind: "refused", message: null },
      { kind: "refused", message: null },
    ]);
  });

  it("gives the source of an answer that is one", async () => {
    const answer = await ask(async () => SOURCE);
    expect(answer.kind === "source" && answer.source).toMatchObject({
      kind: "ranged",
      key: "K1",
      owner: "cloud",
      size: 8,
    });
  });
});
