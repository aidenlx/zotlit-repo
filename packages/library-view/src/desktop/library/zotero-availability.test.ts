import { it } from "@effect/vitest";
import { Context, Effect, Stream } from "effect";
import { expect } from "vitest";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  zoteroReadyAtom,
  zoteroStateAtom,
  zoteroTreeUnavailableAtom,
  zoteroUnavailableAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";

const degraded: ZoteroReadsState = {
  state: "degraded",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
};

function viewOf(state: ZoteroReadsState) {
  const reads = stubService<ZoteroReads["Service"]>("ZoteroReads", {
    changes: Stream.make(state),
  });
  return makeViewRegistry(
    Context.make(ZoteroReads, reads) as Context.Context<ViewServices>,
  );
}

async function settled(state: ZoteroReadsState) {
  const registry = viewOf(state);
  const release = registry.subscribe(zoteroStateAtom, () => {}, {
    immediate: true,
  });
  await Effect.runPromise(
    Effect.repeat(Effect.sleep(1), {
      until: () => registry.get(zoteroStateAtom).state !== "loading",
    }),
  );
  return {
    ready: registry.get(zoteroReadyAtom),
    unavailable: registry.get(zoteroUnavailableAtom),
    tree: registry.get(zoteroTreeUnavailableAtom),
    release,
  };
}

it.effect("shows a degraded source with no client as unavailable", () =>
  Effect.promise(async () => {
    const view = await settled(degraded);
    expect(view).toMatchObject({ ready: false, unavailable: true, tree: true });
    view.release();
  }),
);

it.effect("shows a degraded source that serves a client as readable", () =>
  Effect.promise(async () => {
    const view = await settled({ ...degraded, served: true });
    expect(view).toMatchObject({
      ready: true,
      unavailable: false,
      tree: false,
    });
    view.release();
  }),
);
