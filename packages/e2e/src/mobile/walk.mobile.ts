import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { androidWalk } from "./android-walk.ts";
import { inObsidian, webViewPort } from "./android.ts";
import type { OnlineLibrary } from "./online-library.ts";
import {
  HELD,
  noticeShows,
  openPdfFromCard,
  prepareOnlineLibraryVault,
  showLibraryRow,
  signInFromSignedOutNotice,
  startOnlineLibrary,
} from "./online-library.ts";
import { AndroidRecording } from "./walk-recording.ts";

import { e2eResultsDir } from "#results-dir.ts";
import { WalkSession, serve } from "#walk/session.ts";
import { buildFiles, worktreeCopyDigest } from "#walk/source.ts";
import { RUN_FLAGS, WALK_ENV } from "#walk/walk-mode.ts";
import { useCdpPort } from "#walk/walk.ts";

const root = await getWorkspaceRoot(import.meta.dirname);

describe.skipIf(!process.env[WALK_ENV])("Walk on Android", () => {
  let online: OnlineLibrary;

  beforeAll(async () => {
    online = await startOnlineLibrary();
  });

  afterAll(async () => {
    await online?.close();
  });

  it(
    "prepares the vault and serves the walk session",
    async () => {
      const restore = await prepareOnlineLibraryVault(online);
      try {
        await showLibraryRow(HELD.item);
        await openPdfFromCard(HELD.item);
        await noticeShows(
          m.notice_open_mobile_signed_out(),
          "the signed-out notice before the walk signs in",
        );
        await signInFromSignedOutNotice(online.cloud);
        await showLibraryRow(HELD.item);
        await inObsidian(({ app }) => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-library"))
            leaf.detach();
        }, undefined);
        const vaultId = await inObsidian(
          ({ app }) => (typeof app.appId === "string" ? app.appId : ""),
          undefined,
        );
        if (vaultId === "")
          throw new Error("Obsidian did not give the vault an appId");
        const results = e2eResultsDir();
        const out = join(results, "walk");
        const source = {
          commit: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: root,
            encoding: "utf8",
          }).trim(),
          copy: worktreeCopyDigest(root),
          build: buildFiles(root),
          flags: Object.fromEntries(
            RUN_FLAGS.flatMap((name) => {
              const value = process.env[name];
              return value === undefined || value === "" ? [] : [[name, value]];
            }),
          ),
        };
        useCdpPort(webViewPort);
        try {
          const session = new WalkSession({
            vaultId,
            out,
            hostOut: out,
            messagesFile: join(root, "messages", "en.json"),
            record: true,
            source,
            driver: {
              ...androidWalk,
              recording: (dir, startMs) => new AndroidRecording(dir, startMs),
            },
          });
          await serve(session, async () => {});
        } finally {
          useCdpPort(undefined);
        }
      } finally {
        await restore().catch((error: unknown) =>
          console.error(`Restoring the walk vault failed: ${String(error)}`),
        );
      }
    },
    Number.POSITIVE_INFINITY,
  );
});
