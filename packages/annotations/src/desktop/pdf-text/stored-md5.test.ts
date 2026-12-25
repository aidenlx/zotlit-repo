import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { storedMd5 } from "./stored-md5.ts";

it.effect(
  "asks for the MD5 of the file as it is now, and knows none of a file that is gone",
  () => {
    using cleanup = new DisposableStack();
    const folder = mkdtempSync(join(tmpdir(), "stored-md5-"));
    cleanup.defer(() => rmSync(folder, { recursive: true }));
    const absolutePath = join(folder, "paper.pdf");
    writeFileSync(absolutePath, "paper");
    utimesSync(absolutePath, 7, 7);
    const owned = cleanup.move();
    const asked: unknown[] = [];
    const reads = stubService<ZoteroReadsApi>("ZoteroReadsApi", {
      StoredPdfMd5: (request) => {
        asked.push(request);
        // The result type of the RPC client depends on its `Discard` type parameter, so a plain value needs a cast.
        return Effect.succeed("md5" as never);
      },
    });
    return Effect.gen(function* () {
      const found = yield* storedMd5({
        attachmentKey: "PDF22222",
        absolutePath,
      });
      expect(found).toBe("md5");
      expect(asked).toEqual([
        { attachmentKey: "PDF22222", stamp: { size: 5, modifiedMs: 7000 } },
      ]);
      const gone = yield* storedMd5({
        attachmentKey: "PDF22222",
        absolutePath: join(folder, "gone.pdf"),
      });
      expect(gone).toBeNull();
    }).pipe(
      Effect.provide(Layer.mock(ZoteroReads, { reads })),
      Effect.ensuring(Effect.sync(() => owned.dispose())),
    );
  },
);
