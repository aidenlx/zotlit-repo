import { describe, expect, it } from "vitest";

import { reachable, targetItem } from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { obRun, readUntil } from "./obsidian-cli.ts";
import { pressSettingRowAction } from "./resource-pack.ts";
import { turnZotlitOff } from "./zotlit-restart.ts";

interface ToolAnswer {
  readonly result: {
    readonly isError: boolean;
    readonly content: readonly { readonly text: string }[];
  };
}

interface PdfReadAnswer {
  readonly pages?: readonly {
    readonly pageLabel: string | null;
    readonly blocks: readonly { readonly text: string }[];
  }[];
  readonly diagnostic?: { readonly code: string };
}

describe.skipIf(!reachable)("Local MCP server", () => {
  registerEndToEndRunHooks();

  it("lets an AI program search the library and read a PDF, also after ZotLit restarts", async () => {
    const { vaultId, m } = run;
    const copied = async (rowName: string) => {
      await obRun(vaultId, () => {
        window.__ztMemoryClipboard!.clear();
      });
      await pressSettingRowAction(vaultId, {
        rowName,
        actionLabel: m.settings_mcp_copy(),
      });
      return readUntil(
        () => obRun(vaultId, () => window.navigator.clipboard.readText()),
        (text) => text !== "",
        { what: `the text that ${rowName} copies` },
      );
    };

    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => obRun(vaultId, ({ app }) => app.setting.close()));
    await openProfilesSettings(vaultId, "settings_page_mcp");
    await obRun(
      vaultId,
      ({ page }, { rowName }) => {
        page.press(
          page
            .settingRow(rowName)
            ?.querySelector<HTMLElement>(".checkbox-container"),
          rowName,
        );
      },
      { rowName: m.settings_mcp_enabled_name() },
    );
    const url = await copied(m.settings_mcp_address_name());
    const token = await copied(m.settings_mcp_token_name());

    const call = async (name: string, args: Record<string, string>) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const { result } = (await response.json()) as ToolAnswer;
      return JSON.parse(result.content[0]!.text) as unknown;
    };
    const search = () =>
      call("zotlit_query", {
        filter: `indexedKey == "${targetItem.key}"`,
        fields: "title",
      }) as Promise<ItemQueryReport>;
    const found = { ok: true, rows: [{ values: { title: targetItem.title } }] };
    const searchWhenListening = () =>
      readUntil(
        () => search().catch(() => null),
        (answer) => answer !== null,
        { what: "the answer of the local MCP server" },
      );

    expect(await searchWhenListening()).toMatchObject(found);

    const read = await readUntil(
      () =>
        call("zotlit_read", {
          key: "RUGIER24",
          pages: "7",
        }) as Promise<PdfReadAnswer>,
      ({ diagnostic }) => diagnostic?.code !== "still-reading",
      { what: "the text of the PDF", tries: 120 },
    );
    expect(read.pages?.map(({ pageLabel }) => pageLabel)).toEqual(["7"]);
    const texts = read.pages?.[0]?.blocks.map(({ text }) => text);
    expect(texts?.join("\n")).toContain("networks");

    await turnZotlitOff(vaultId);
    await expect(search()).rejects.toThrow("fetch failed");
    await obRun(vaultId, async ({ app }) => {
      await app.plugins.enablePlugin("zotlit");
    });
    expect(await searchWhenListening()).toMatchObject(found);
  });
});
