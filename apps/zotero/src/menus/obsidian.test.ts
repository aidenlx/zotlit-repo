import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SOURCE_MISMATCH_STATUS } from "@zotlit/protocol";

const itemIDs = Array.from({ length: 300 }, (_, i) => 1_000_000 + i);
const items = itemIDs.map((id) => ({ id }) as Zotero.Item);
const changeHeadline = vi.fn();
const addDescription = vi.fn();
const closeNotice = vi.fn();
const fetch = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal(
    "Localization",
    class {
      async formatValue(id: string) {
        return id;
      }
    },
  );
  vi.stubGlobal("Zotero", {
    Prefs: {
      get(key: string) {
        if (key === "extensions.zotlit.notify-url") return "http://localhost";
      },
    },
    File: { pathToFileURI: (path: string) => `file://${path}` },
    getMainWindow: vi.fn(),
    ProgressWindow: class {
      changeHeadline = changeHeadline;
      addDescription = addDescription;
      show() {}
      startCloseTimer() {}
      close = closeNotice;
    },
  });
  await import("#prefs/index.ts");
});

afterEach(() => vi.unstubAllGlobals());

async function obsidianLinks() {
  const { Effect, Layer } = await import("effect");
  const { layerObsidianLinks, ObsidianLinks } = await import("./obsidian.ts");
  const { layerMenuKit } = await import("./__fixtures__/menu-kit.ts");
  const layer = layerObsidianLinks.pipe(Layer.provide(layerMenuKit));
  const links = await Effect.runPromise(
    Effect.provide(Effect.service(ObsidianLinks), layer),
  );
  return {
    startUpdate: (items: Zotero.Item[]) =>
      Effect.runFork(links.updateMany(items)),
    updateManyInObsidian: (items: Zotero.Item[]) =>
      Effect.runPromise(links.updateMany(items)),
    importManyInObsidian: (
      itemIDs: number[],
      mode: Parameters<typeof links.importNotes>[1],
    ) => Effect.runPromise(links.importNotes(itemIDs, mode)),
  };
}

it("shows the source mismatch when Obsidian discards a batch update", async () => {
  const { updateManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(
    new Response(null, { status: SOURCE_MISMATCH_STATUS }),
  );

  await updateManyInObsidian(items);

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-source-mismatch-title",
  );
  expect(addDescription).toHaveBeenCalledWith("zotlit-source-mismatch-message");
  expect(changeHeadline).not.toHaveBeenCalledWith(
    "zotlit-batch-update-sent-title",
  );
});

it("shows the source mismatch when Obsidian discards a batch import", async () => {
  const { importManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(
    new Response(null, { status: SOURCE_MISMATCH_STATUS }),
  );

  await importManyInObsidian(itemIDs, "note");

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-source-mismatch-title",
  );
  expect(addDescription).toHaveBeenCalledWith("zotlit-source-mismatch-message");
  expect(changeHeadline).not.toHaveBeenCalledWith(
    "zotlit-batch-import-sent-title",
  );
});

it.each([
  {
    action: "update",
    send: async () => {
      const { updateManyInObsidian } = await obsidianLinks();
      await updateManyInObsidian(items);
    },
  },
  {
    action: "import",
    send: async () => {
      const { importManyInObsidian } = await obsidianLinks();
      await importManyInObsidian(itemIDs, "note");
    },
  },
])(
  "names the online library when Obsidian reads it and discards a batch $action",
  async ({ send }) => {
    fetch.mockResolvedValueOnce(
      Response.json(
        { reason: "online-library" },
        { status: SOURCE_MISMATCH_STATUS },
      ),
    );

    await send();

    expect(changeHeadline).toHaveBeenLastCalledWith(
      "zotlit-source-mismatch-online-title",
    );
    expect(addDescription).toHaveBeenCalledWith(
      "zotlit-source-mismatch-online-message",
    );
  },
);

it("shows the source mismatch when Obsidian names a different database", async () => {
  const { updateManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(
    Response.json(
      { reason: "other-database" },
      { status: SOURCE_MISMATCH_STATUS },
    ),
  );

  await updateManyInObsidian(items);

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-source-mismatch-title",
  );
  expect(addDescription).toHaveBeenCalledWith("zotlit-source-mismatch-message");
});

it("shows the handoff when Obsidian accepts a batch update", async () => {
  const { updateManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));

  await updateManyInObsidian(items);

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-batch-update-sent-title",
  );
  expect(addDescription).toHaveBeenCalledWith(
    "zotlit-batch-update-sent-message",
  );
});

it("closes the notice when the Companion stops before Obsidian answers a batch update", async () => {
  const { Effect, Fiber } = await import("effect");
  const { startUpdate } = await obsidianLinks();
  const sent = Promise.withResolvers<void>();
  fetch.mockImplementationOnce(() => {
    sent.resolve();
    return new Promise(() => {});
  });
  const update = startUpdate(items);
  await sent.promise;

  await Effect.runPromise(Fiber.interrupt(update));

  expect(closeNotice).toHaveBeenCalledTimes(1);
});
