import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { beforeEach, vi } from "vitest";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type {
  OutlineMessage,
  OutlineReply,
} from "@zotlit/pdf-outline/worker/protocol.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";

import { layerPdfOutliner } from "./outliner.ts";

const MODEL = {
  "pdf-outline-runtime": new Uint8Array([1]),
  "pdf-outline-net": new Uint8Array([2]),
  "pdf-outline-tree": new Uint8Array([3]),
};
const PARTS = Effect.succeed([new Uint8Array()]);
const NODES = [
  {
    title: "Rivers",
    level: 1,
    target: { kind: "pdf", pageIndex: 2, top: 700 },
  },
];

beforeEach(() => {
  vi.stubGlobal(
    "Worker",
    class {
      postMessage({ request, reply }: OutlineMessage) {
        reply.postMessage({
          ok: true,
          entries:
            request.kind === "outline"
              ? [{ title: "Rivers", level: 1, pageIndex: 2, top: 700 }]
              : [],
          backend: { kind: "cpu" },
        } satisfies OutlineReply);
      }
      terminate() {}
    },
  );
  return () => vi.unstubAllGlobals();
});

const outlinerFixture = Effect.fnUntraced(function* ({
  withPack = true,
}: { readonly withPack?: boolean } = {}) {
  const pack = yield* Effect.promise(() => packFile(MODEL));
  const pins = yield* Effect.promise(() => acceptedPins(MODEL));
  const device = packDevice(withPack ? pack : null, "1.0.0", pins);
  const reads = { entries: 0 };
  const context = yield* Layer.build(
    layerPdfOutliner({ kind: "inline", text: "" }).pipe(
      Layer.provide(
        layerPackDevice({
          required: {
            ...device,
            open: (path) => {
              reads.entries++;
              return device.open(path);
            },
          },
        }),
      ),
    ),
  );
  return {
    outliner: Context.get(context, PdfOutliner),
    reads,
    installPack: Effect.sync(() => {
      device.put(pack, "1.0.1");
      device.announce();
    }),
  };
});

it.effect(
  "reads the model at the first outline, and one time for two outlines",
  Effect.fnUntraced(function* () {
    const { outliner, reads } = yield* outlinerFixture();
    expect(reads.entries).toBe(0);
    const outlines = [
      yield* outliner.generate("rivers", PARTS),
      yield* outliner.generate("lakes", PARTS),
    ];
    expect(outlines).toEqual([NODES, NODES]);
    expect(reads.entries).toBe(Object.keys(MODEL).length);
  }),
);

it.effect(
  "gives null without the pack, and an outline after the pack comes",
  Effect.fnUntraced(function* () {
    const { outliner, installPack } = yield* outlinerFixture({
      withPack: false,
    });
    const without = yield* outliner.generate("rivers", PARTS);
    expect(without).toBeNull();
    yield* installPack;
    const outline = yield* outliner.generate("rivers", PARTS);
    expect(outline).toEqual(NODES);
  }),
);

it.effect(
  "passes the failure of its source through",
  Effect.fnUntraced(function* () {
    const { outliner } = yield* outlinerFixture();
    const failure = yield* Effect.flip(
      outliner.generate("rivers", Effect.fail("unreadable")),
    );
    expect(failure).toBe("unreadable");
  }),
);
