import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buildFixture,
  discardFixture,
  getFixtureLayout,
} from "@zotlit/scripts/fixture";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { prepareRunWindow } from "./background-throttling.ts";
import { cli, cliCommand, waitFor } from "./obsidian-cli.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import {
  clearVault,
  e2eVaultDir,
  isObsidianReachable,
  vaultScript,
} from "./vault-script.ts";
import { disableZotlitAndAwaitRelease } from "./zotlit-restart.ts";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const fixture = getFixtureLayout(
  join(workspaceRoot, ".scratch", "e2e-query-cancel-fixture"),
);
const vaultPath = e2eVaultDir(workspaceRoot, "query-cancel-vault");
const pluginBundleDir = join(workspaceRoot, "apps", "obsidian", "dist-dev");
const runVaultScript = vaultScript(workspaceRoot, fixture.root);
const reachable = await isObsidianReachable(workspaceRoot);

const STRESS_ITEMS = 100_000;
const EXPORT_FIELDS = [
  "title",
  "creators",
  "tags",
  "collections",
  "date",
  "dateAdded",
  "dateModified",
  "attachments",
].join(",");
const EXPORT_TIMEOUT_MS = 120_000;

interface QueryAnswer {
  command: string;
  ok: boolean;
  returnedCount?: number;
  file?: { path: string };
  diagnostic?: { code: string; details?: { parameter: string } };
}

interface CancelAnswer {
  contractVersion: number;
  command: string;
  ok: boolean;
  id: string;
  cancelRequested: boolean;
}

describe.skipIf(!reachable)("ZotLit Query cancel", () => {
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, { leftovers: false });

  const query = (args: Record<string, string>) =>
    cliCommand(vaultId, "zotlit:query", {
      args: { library: "personal", fields: EXPORT_FIELDS, ...args },
      timeoutMs: EXPORT_TIMEOUT_MS,
    });
  const cancel = async (id: string) =>
    JSON.parse(
      await cliCommand(vaultId, "zotlit:query-cancel", { args: { id } }),
    ) as CancelAnswer;

  beforeAll(async () => {
    await clearVault(runVaultScript, vaultPath);
    const pluginDir = join(vaultPath, ".obsidian", "plugins", "zotlit");
    await mkdir(pluginDir, { recursive: true });
    await cp(pluginBundleDir, pluginDir, { recursive: true });
    const created = await runVaultScript([
      "create",
      vaultPath,
      "--plugins=zotlit",
    ]);
    vaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);

    await disableZotlitAndAwaitRelease(vaultId);
    await buildFixture(fixture, {
      stressLibraryItemCount: STRESS_ITEMS,
      plugins: [{ id: "zotlit", bundleDir: pluginBundleDir }],
      linkedAttachmentVaultDir: vaultPath,
    });
    await cli([`vault=${vaultId}`, "plugin:enable", "id=zotlit"]);
    const ready = await waitFor(async () => {
      const answer = await query({ limit: "1", fields: "[]" }).catch(() => "");
      try {
        return (JSON.parse(answer) as QueryAnswer).ok;
      } catch {
        return false;
      }
    }, 240);
    expect(ready).toBe(true);
  }, 600_000);

  afterAll(async () => {
    await runVaultScript(["remove", vaultPath, "--purge"]);
    await discardFixture(fixture);
  }, 120_000);

  it("stops one named export from a second CLI call while another export continues", async () => {
    const exportsDir = join(fixture.root, "query-cancel-exports");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(exportsDir, { recursive: true, force: true }));
    const cancelledDir = join(exportsDir, "cancelled");
    const keptDir = join(exportsDir, "kept");
    await mkdir(cancelledDir, { recursive: true });
    await mkdir(keptDir, { recursive: true });
    const keptPath = join(keptDir, "items.json");

    const cancelled = query({
      id: "export-a",
      limit: "all",
      output: join(cancelledDir, "items.json"),
    }).then(
      (output) => ({ output }),
      (error: unknown) => ({ error }),
    );
    let keptSettled = false;
    const kept = query({ id: "export-b", limit: "all", output: keptPath });
    void kept.finally(() => (keptSettled = true));

    const writing = await waitFor(
      async () =>
        (await readdir(cancelledDir)).some((name) =>
          name.endsWith(".zotlit-partial"),
        ),
      400,
    );
    expect(writing).toBe(true);

    const duplicate = JSON.parse(
      await query({ id: "export-a", limit: "1", fields: "[]" }),
    ) as QueryAnswer;
    expect(duplicate).toMatchObject({
      ok: false,
      diagnostic: { code: "query-id-in-use", details: { parameter: "id" } },
    });

    const annotationDir = join(exportsDir, "annotations");
    await mkdir(annotationDir);
    const annotation = cliCommand(vaultId, "zotlit:query", {
      args: {
        from: "annotations",
        id: "annotation-export",
        library: "personal",
        limit: "all",
        output: join(annotationDir, "annotations.json"),
      },
      timeoutMs: EXPORT_TIMEOUT_MS,
    });
    expect(
      await waitFor(
        async () => (await cancel("annotation-export")).cancelRequested,
        100,
      ),
    ).toBe(true);
    expect(await annotation).toBe(
      "Error: The query 'annotation-export' was cancelled by zotlit:query-cancel.",
    );
    expect(await readdir(annotationDir)).toEqual([]);

    expect(await cancel("export-a")).toEqual({
      contractVersion: 4,
      command: "zotlit:query-cancel",
      ok: true,
      id: "export-a",
      cancelRequested: true,
    });
    expect(keptSettled).toBe(false);

    const stopped = await cancelled;
    expect(stopped).not.toHaveProperty("error");
    expect("output" in stopped && stopped.output).toBe(
      "Error: The query 'export-a' was cancelled by zotlit:query-cancel.",
    );
    expect(await readdir(cancelledDir)).toEqual([]);

    expect(JSON.parse(await kept)).toMatchObject({
      ok: true,
      returnedCount: STRESS_ITEMS,
      file: { path: keptPath },
    });

    expect(await cancel("export-a")).toMatchObject({
      ok: true,
      cancelRequested: false,
    });
    expect(await cancel("export-b")).toMatchObject({
      ok: true,
      cancelRequested: false,
    });
    expect(
      JSON.parse(await query({ id: "export-a", limit: "1", fields: "[]" })),
    ).toMatchObject({ ok: true, returnedCount: 1 });
  });
});
