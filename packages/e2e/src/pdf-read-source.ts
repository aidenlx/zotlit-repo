import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";

import { obRun } from "./obsidian-cli.ts";
import { waitFor } from "./obsidian-cli.ts";
import { zoteroFetch } from "./paired-zotero.ts";

export async function verifyPdfReadSource(
  vaultId: string,
  {
    vaultPath,
    api,
    cleanup,
    expectedReasons = ["resolved source differs"],
  }: {
    vaultPath: string;
    api: string;
    cleanup: AsyncDisposableStack;
    expectedReasons?: readonly string[];
  },
): Promise<void> {
  const saved = await obRun(
    vaultId,
    async ({ zotlit }) => {
      return {
        dataDir: zotlit.services.bridge.runSync(
          zotlit.services.zoteroPref.current,
        ).dataDir,
        override: zotlit.services.bridge.runSync(
          zotlit.services.zoteroPref.current,
        ).dataDirOverride,
        log: {
          "log.level": zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["log.level"],
          "log.to-file": zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["log.to-file"],
        },
      };
    },
    undefined,
  );
  const oldDir = await mkdtemp(join(vaultPath, "../read-source-"));
  const oldPdf = "old-source.pdf";
  cleanup.defer(async () => {
    await obRun(
      vaultId,
      async ({ app, zotlit, page }, { override, log }) => {
        app.workspace
          .getLeavesOfType(page.reader.viewType)
          .forEach((l) => l.detach());
        zotlit.services.bridge.runSync(
          zotlit.services.zoteroPref.setDataDir(override),
        );
        zotlit.services.bridge.runSync(zotlit.services.settings.update(log));
        await zotlit.services.bridge.runPromise(zotlit.services.settings.flush);
        const file = app.vault.getFileByPath("old-source.pdf")!;
        if (file != null) await app.vault.delete(file);
      },
      { override: saved.override, log: saved.log },
    );
    await rm(oldDir, { recursive: true, force: true });
  });
  {
    await copyFile(
      join(saved.dataDir, "zotero.sqlite"),
      join(oldDir, "zotero.sqlite"),
    );
    await copyFile(
      join(saved.dataDir, "zotero.sqlite-wal"),
      join(oldDir, "zotero.sqlite-wal"),
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    using old = new DatabaseSync(join(oldDir, "zotero.sqlite"));
    old
      .prepare(
        "UPDATE settings SET value=? WHERE setting='localAPI' AND key='serverID'",
      )
      .run("OLDSOURCE123");
    old
      .prepare(
        "UPDATE itemAttachments SET path=? WHERE itemID=(SELECT itemID FROM items WHERE key='RGRPDF24')",
      )
      .run(join(vaultPath, oldPdf));
  }
  await obRun(
    vaultId,
    async ({ app, zotlit, page }, { oldDir }) => {
      app.workspace
        .getLeavesOfType(page.reader.viewType)
        .forEach((l) => l.detach());
      zotlit.services.bridge.runSync(
        zotlit.services.settings.update({
          "log.level": "trace",
          "log.to-file": true,
        }),
      );
      await zotlit.services.bridge.runPromise(zotlit.services.settings.flush);
      const oldServices = zotlit.services;
      await app.plugins.disablePlugin("zotlit");
      const stillOpen = () =>
        !oldServices.bridge.closed() ||
        oldServices.bridge.runSync(oldServices.pdfAnnotationEditor.bindings)
          .length > 0;
      for (let i = 0; i < 200 && stillOpen(); i++)
        await new Promise((r) => setTimeout(r, 25));
      if (stillOpen()) throw new Error("The ZotLit services did not close");
      await app.plugins.enablePlugin("zotlit");
      await app.vault.copy(
        app.vault.getFileByPath("attachments/rougier-2014.pdf")!,
        "old-source.pdf",
      );
      zotlit.services.bridge.runSync(
        zotlit.services.zoteroPref.setDataDir(oldDir),
      );
    },
    { oldDir },
  );
  const read = async () => {
    const reply = await zoteroFetch(api, "users/0/items/RGRPDF24");
    expect(reply.status).toBe(200);
    return (await reply.json()) as {
      version: number;
      data: { lastRead?: number };
    };
  };
  expect(
    await waitFor(
      async () =>
        (await obRun(
          vaultId,
          async ({ zotlit }, { pdfPath }) => {
            return String(
              zotlit.services.bridge.runSync(
                zotlit.services.attachmentResolver.resolve(pdfPath),
              ).kind === "resolved",
            );
          },
          { pdfPath: join(vaultPath, oldPdf) },
        )) === "true",
    ),
  ).toBe(true);
  const before = await read();
  await obRun(
    vaultId,
    async ({ app, zotlit }) => {
      const s = zotlit.services;
      await s.bridge.runPromise(
        s.pdfReader.open(app.vault.getFileByPath("old-source.pdf")!, {
          subpath: "",
          pane: "tab",
        }),
      );
    },
    undefined,
  );
  expect(
    await waitFor(
      async () =>
        (await obRun(
          vaultId,
          async ({ zotlit }) => {
            return String(
              zotlit.services.bridge
                .runSync(zotlit.services.pdfAnnotationEditor.bindings)
                .find((b) => b.filePath === "old-source.pdf")?.session?.target
                ?.attachmentKey === "RGRPDF24",
            );
          },
          undefined,
        )) === "true",
    ),
  ).toBe(true);
  await obRun(
    vaultId,
    async ({ zotlit }, { dataDir }) => {
      zotlit.services.bridge.runSync(
        zotlit.services.zoteroPref.setDataDir(dataDir),
      );
      await zotlit.services.bridge.runPromise(
        zotlit.services.zoteroLocalApi.probe,
      );
    },
    { dataDir: saved.dataDir },
  );
  expect(
    await waitFor(
      async () =>
        (await obRun(
          vaultId,
          async ({ zotlit }, { pdfPath }) => {
            return String(
              zotlit.services.bridge.runSync(
                zotlit.services.attachmentResolver.resolve(pdfPath),
              ).kind === "unresolved",
            );
          },
          { pdfPath: join(vaultPath, oldPdf) },
        )) === "true",
    ),
  ).toBe(true);
  expect(
    await waitFor(
      async () =>
        Math.floor(Temporal.Now.instant().epochMilliseconds / 1000) >
        (before.data.lastRead ?? 0),
    ),
  ).toBe(true);
  await obRun(
    vaultId,
    async ({ app, page }) => {
      app.workspace
        .getLeavesOfType(page.reader.viewType)
        .forEach((l) => l.detach());
    },
    undefined,
  );
  let outcome:
    | { message: string; properties: { reason?: string; outcome?: string } }
    | null
    | undefined;
  expect(
    await waitFor(async () => {
      outcome = await obRun(
        vaultId,
        async ({ app, page }) => {
          const records = (
            await app.vault.adapter.read(
              `${
                (app.plugins.plugins.zotlit as import("obsidian").Plugin)
                  .manifest.dir
              }/zotlit.log.jsonl`,
            )
          )
            .split("\n")
            .filter(Boolean)
            .map((line) =>
              page.json<{
                message: string;
                properties: {
                  event?: string;
                  reason?: string;
                  outcome?: string;
                };
              }>(line),
            );
          const close = records.findLastIndex(
            (record) =>
              record.message === "PDF read accepted" &&
              record.properties.event === "close",
          );
          return close < 0
            ? null
            : (records
                .slice(close + 1)
                .find((record) =>
                  record.message.startsWith("Read write-back"),
                ) ?? null);
        },
        undefined,
      );
      return !!outcome;
    }),
  ).toBe(true);
  expect(outcome?.message).toBe("Read write-back skipped");
  expect(expectedReasons).toContain(outcome?.properties.reason);
  expect((await read()).data.lastRead).toBe(before.data.lastRead);
  expect((await read()).version).toBe(before.version);
}
