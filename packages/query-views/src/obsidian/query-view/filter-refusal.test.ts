import { it, expect } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { scopedViewRegistry } from "@zotlit/obsidian-kit/__fixtures__/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ReadRefusalNotice } from "@zotlit/plugin-services/obsidian/library-source/read-feedback.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import type { ResolvedLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { ReadTooLarge } from "@zotlit/zotero-reads/contract/rpc.ts";

import { valuesForFilter } from "./atoms.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";

it.effect(
  "reads tags with refusal feedback only when the filter opens and recovers to an empty result",
  () =>
    Effect.gen(function* () {
      const feedback: boolean[] = [];
      const reads = stubService<ZoteroReadsApi>("Reads", {
        TagNames: (() =>
          Effect.gen(function* () {
            const readRefusalNotice = yield* ReadRefusalNotice;
            feedback.push(readRefusalNotice);
            return yield* ReadTooLarge.make({ reason: "queue" });
          })) as ZoteroReadsApi["TagNames"],
      });
      const services = Layer.mergeAll(
        layerUnreadViewServices,
        layerHost(),
        Layer.mock(LibraryScope, {
          current: Effect.succeed<ResolvedLibraryScope>({
            mode: "selected",
            invalid: false,
            available: [
              { libraryID: 1, name: null, selector: { type: "personal" } },
            ],
            unavailable: [],
          }),
        }),
        Layer.mock(ZoteroReads, { reads, snapshot: Effect.succeed(reads) }),
      );
      const context = yield* Layer.build(services);
      const registry = yield* scopedViewRegistry(context);
      const values = (open: boolean) =>
        AtomRegistry.getResult(registry, valuesForFilter(open), {
          suspendOnWaiting: true,
        });
      const valuesResult = yield* values(false);
      expect(valuesResult).toEqual({
        tags: [],
        collections: [],
        libraries: [],
      });
      expect(feedback).toEqual([]);
      const valuesResult2 = yield* values(true);
      expect(valuesResult2).toEqual({
        tags: [],
        collections: [],
        libraries: [],
      });
      expect(feedback).toEqual([true]);
    }),
);
