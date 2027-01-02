import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
        if (key === "extensions.zotero.zotlit.localToken") return "test-token";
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

const problem = (status: number, body: Record<string, unknown>) =>
  Response.json(body, {
    status,
    headers: { "content-type": "application/problem+json" },
  });

const UNAUTHORIZED = problem(401, {
  type: "https://zotlit.com/problems/unauthorized",
  status: 401,
  title: "The access token is not valid.",
  code: "unauthorized",
});

const ONLINE_LIBRARY = problem(409, {
  type: "https://zotlit.com/problems/online_library",
  status: 409,
  title: "ZotLit on this computer uses the online library.",
  code: "online_library",
});

const UPDATE_REQUIRED = problem(426, {
  type: "https://zotlit.com/problems/client_update_required",
  status: 426,
  title: "This version of ZotLit is too old.",
  code: "client_update_required",
  minimum_version: "2.3.0",
});

async function obsidianLinks() {
  const { Effect, Layer } = await import("effect");
  const { layerObsidianLinks, ObsidianLinks } = await import("./obsidian.ts");
  const { layerMenuKit } = await import("./__fixtures__/menu-kit.ts");
  const layer = layerObsidianLinks("2.3.0").pipe(Layer.provide(layerMenuKit));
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

it("shows the source mismatch when Obsidian rejects the bearer token on a batch update", async () => {
  const { updateManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(UNAUTHORIZED.clone());

  await updateManyInObsidian(items);

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-source-mismatch-title",
  );
  expect(addDescription).toHaveBeenCalledWith("zotlit-source-mismatch-message");
  expect(changeHeadline).not.toHaveBeenCalledWith(
    "zotlit-batch-update-sent-title",
  );
});

it("shows the source mismatch when Obsidian rejects the bearer token on a batch import", async () => {
  const { importManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(UNAUTHORIZED.clone());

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
    fetch.mockResolvedValueOnce(ONLINE_LIBRARY.clone());

    await send();

    expect(changeHeadline).toHaveBeenLastCalledWith(
      "zotlit-source-mismatch-online-title",
    );
    expect(addDescription).toHaveBeenCalledWith(
      "zotlit-source-mismatch-online-message",
    );
  },
);

it("shows the protocol mismatch when Obsidian needs a newer Companion", async () => {
  const { updateManyInObsidian } = await obsidianLinks();
  fetch.mockResolvedValueOnce(UPDATE_REQUIRED.clone());

  await updateManyInObsidian(items);

  expect(changeHeadline).toHaveBeenLastCalledWith(
    "zotlit-protocol-incompatible-title",
  );
  expect(addDescription).toHaveBeenCalledWith(
    "zotlit-protocol-incompatible-message",
  );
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
  const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
  expect(String(url)).toBe("http://localhost/zotlit/v1/literature-notes");
  const headers = new Headers(init.headers);
  expect(headers.get("x-zotlit-client-version")).toBe("2.3.0");
  expect(headers.get("authorization")).toBe("Bearer test-token");
  await expect(new Response(init.body).json()).resolves.toEqual({
    items: itemIDs,
    scope: "full",
  });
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
