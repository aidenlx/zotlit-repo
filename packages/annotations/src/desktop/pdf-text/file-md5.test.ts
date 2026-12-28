import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { fileMd5 } from "./file-md5.ts";

const STORED = "a".repeat(32);

it.effect(
  "gives the stored MD5 of the file as it is now, and the MD5 of the bytes when the store has none",
  () => {
    using cleanup = new DisposableStack();
    const folder = mkdtempSync(join(tmpdir(), "file-md5-"));
    cleanup.defer(() => rmSync(folder, { recursive: true }));
    const write = (name: string, seconds: number) => {
      const absolutePath = join(folder, name);
      writeFileSync(absolutePath, "paper");
      utimesSync(absolutePath, seconds, seconds);
      return { attachmentKey: "PDF22222", absolutePath };
    };
    const owned = cleanup.move();
    const reads = stubService<ZoteroReadsApi>("ZoteroReadsApi", {
      StoredPdfMd5: ({ stamp: { size, modifiedMs } }) =>
        // The result type of the RPC client depends on its `Discard` type parameter, so a plain value needs a cast.
        Effect.succeed(
          (size === 5 && modifiedMs === 7000 ? STORED : null) as never,
        ),
    });
    return Effect.gen(function* () {
      const read = yield* fileMd5(write("read.pdf", 7));
      expect(read).toBe(STORED);
      const changed = yield* fileMd5(write("changed.pdf", 8));
      expect(changed).toBe(createHash("md5").update("paper").digest("hex"));
      const gone = yield* fileMd5({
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
