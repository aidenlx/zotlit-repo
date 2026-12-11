import type { PostFloorApi } from "#scripts/__fixtures__/floor-worker.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { resolveObjectURL } from "node:buffer";
import { runInThisContext } from "node:vm";
import { beforeAll, vi } from "vitest";

import { missingFloorApis } from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { fillWindow } from "@zotlit/plugin-shell/obsidian/floor.ts";

import { mobileHostBase } from "./__fixtures__/host-base.ts";

import {
  builtModule,
  exported,
  POST_FLOOR_APIS,
  ROOTS,
} from "#scripts/__fixtures__/floor-worker.ts";

let piece = "";

beforeAll(async () => {
  const root = ROOTS.find(({ id }) => id === "virtual:floor-piece");
  if (!root) throw new Error("No floor piece root");
  piece = exported(await builtModule(root));
}, 120_000);

const ITERATOR_PROTOTYPE: object = Reflect.getPrototypeOf(
  Reflect.getPrototypeOf([].values())!,
)!;

const keyOf = (name: string): PropertyKey =>
  name.startsWith("Symbol.")
    ? (Reflect.get(Symbol, name.slice(7)) as symbol)
    : name;

function ownerOf(api: PostFloorApi): readonly [object, PropertyKey] {
  if ("global" in api) return [globalThis, api.global];
  if ("static" in api)
    return [Reflect.get(globalThis, api.of) as object, api.static];
  if ("method" in api)
    return [
      Reflect.get(
        Reflect.get(globalThis, api.of) as object,
        "prototype",
      ) as object,
      keyOf(api.method),
    ];
  return [ITERATOR_PROTOTYPE, keyOf(api.iteratorHelper)];
}

function removePostFloorApis(apis: readonly PostFloorApi[]): () => void {
  const removed = apis.map(ownerOf);
  const owners = new Set<object>([Symbol, ...removed.map(([owner]) => owner)]);
  owners.delete(globalThis);
  const descriptors = [...owners].map(
    (owner) => [owner, Object.getOwnPropertyDescriptors(owner)] as const,
  );
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  for (const [owner, name] of removed) Reflect.deleteProperty(owner, name);
  return () => {
    for (const [owner, own] of [
      [globalThis, globals] as const,
      ...descriptors,
    ]) {
      for (const key of Reflect.ownKeys(owner))
        if (!Object.hasOwn(own, key)) Reflect.deleteProperty(owner, key);
      Object.defineProperties(owner, own);
    }
  };
}

const scriptElement = () =>
  Object.assign(new EventTarget(), { src: "", remove: () => {} });

const scriptHost = {
  createElement: scriptElement,
  head: {
    append: (script: ReturnType<typeof scriptElement>) =>
      void resolveObjectURL(script.src)
        ?.text()
        .then((source) => {
          runInThisContext(source);
          script.dispatchEvent(new Event("load"));
        })
        .catch(() => script.dispatchEvent(new Event("error"))),
  },
};

it.effect(
  "builds a Node-free host on the APIs of Android System WebView 133 and iOS 18.6 once the window fill has run",
  () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => removePostFloorApis(POST_FLOOR_APIS)),
        (restore) => Effect.sync(restore),
      );
      expect(missingFloorApis(globalThis, ZOTLIT_FLOOR)).toContain("Temporal");
      const filled = yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          vi.stubGlobal("window", globalThis);
          vi.stubGlobal("document", scriptHost);
        }),
        () =>
          Effect.promise(() =>
            fillWindow(ZOTLIT_FLOOR, () => Promise.resolve(piece)),
          ),
        () => Effect.sync(() => vi.unstubAllGlobals()),
      );
      expect(filled).toBe(true);
      const [
        { mobileFeatures },
        { AnnotationRepository },
        { CitationIndex },
        { Template },
      ] = yield* Effect.promise(() =>
        Promise.all([
          import("./features.ts"),
          import("@zotlit/annotations/obsidian/annotation-repository/service.ts"),
          import("@zotlit/citations/obsidian/citation-index/service.ts"),
          import("@zotlit/notes/obsidian/template/service.ts"),
        ]),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => vi.stubGlobal("localStorage", {})),
        () => Effect.sync(() => vi.unstubAllGlobals()),
      );
      const context = yield* Layer.build(
        featureServices(mobileFeatures, mobileHostBase(mobileFeatures)),
      );
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
      expect(context.mapUnsafe.has(CitationIndex.key)).toBe(true);
      expect(context.mapUnsafe.has(Template.key)).toBe(true);
    }).pipe(Effect.scoped),
);
