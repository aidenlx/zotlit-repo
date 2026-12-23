import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { discardFixture, getFixtureLayout } from "@zotlit/scripts/fixture";

import { prepareRunWindow } from "./background-throttling.ts";
import { reachable } from "./e2e-run-fixture.ts";
import { workspaceRoot } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand } from "./obsidian-cli.ts";
import { clearVault, e2eVaultDir, vaultScript } from "./vault-script.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  describe("ZotLit Query attachments", () => {
    const queryFixture = getFixtureLayout(
      join(workspaceRoot, ".scratch", "e2e-attachment-query-fixture"),
    );
    const queryVaultPath = e2eVaultDir(workspaceRoot, "attachment-query-vault");
    const queryVaultScript = vaultScript(workspaceRoot, queryFixture.root);
    let queryVaultId: string;
    beforeAll(async () => {
      await clearVault(queryVaultScript, queryVaultPath);
      const created = await queryVaultScript(["create", queryVaultPath]);
      queryVaultId = created.stdout.trim().split("\n")[0]!.trim();
      await prepareRunWindow(queryVaultId);
    });
    afterAll(async () => {
      await queryVaultScript(["remove", queryVaultPath, "--purge"]);
      await discardFixture(queryFixture);
    });
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(queryVaultId, "zotlit:query", {
          args: { from: "attachments", ...args },
        }),
      ) as ItemQueryReport;

    it("finds broken linked files, and lists the file paths of a paper with nulls in their source positions", async () => {
      const answer = await query({
        filter: 'linkMode == "linked_file" && !exists',
        fields: "title,path,exists,tags",
        library: "all",
        limit: "all",
      });
      expect(answer).toMatchObject({
        ok: true,
        returnedCount: 3,
        truncated: false,
        rows: [
          {
            indexedKey: "MISSLNK2",
            values: {
              title: "Missing linked PDF",
              path: join(queryFixture.linkedFilesDir, "missing-linked.pdf"),
              exists: false,
              tags: ["repair-file"],
            },
          },
          { indexedKey: "DMRGRPDF", values: { exists: false } },
          { indexedKey: "DMIANPDF", values: { exists: false } },
        ],
      });
      const paper = await query({
        from: "items",
        library: "personal",
        limit: "all",
        sort: "[]",
        filter: 'key == "SAKIMA22"',
        fields: "attachments[].path",
      });
      expect(paper).toMatchObject({
        ok: true,
        returnedCount: 1,
        rows: [
          {
            indexedKey: "SAKIMA22",
            values: {
              "attachments[].path": [
                null,
                join(
                  queryFixture.dataDir,
                  "storage",
                  "HTMLSNAP",
                  "sakimas-song.html",
                ),
                null,
                join(
                  queryFixture.dataDir,
                  "storage",
                  "MISSNG22",
                  "deliberately-missing.pdf",
                ),
                join(queryFixture.linkedFilesDir, "sakimas-song.pdf"),
                join(
                  queryFixture.dataDir,
                  "storage",
                  "PDFSTR22",
                  "sakimas-song.pdf",
                ),
              ],
            },
          },
        ],
      });
    });
    it("finds papers with no usable PDF on this machine", async () => {
      const answer = await query({
        from: "items",
        library: "personal",
        limit: "all",
        sort: "[]",
        filter: `(["PREPRNT2", "RUGIER24", "SAKIMA22"].contains(key) || ["AAAAAAAA", "DMRGRART"].contains(key)) && attachments.filter(value.contentType == "application/pdf" && value.exists).isEmpty()`,
        fields: "title",
      });
      expect(answer.ok).toBe(true);
      expect(answer.rows!.map((row) => row.indexedKey)).toEqual([
        "AAAAAAAA",
        "DMRGRART",
      ]);
    });
  });
});
