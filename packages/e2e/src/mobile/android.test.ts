import { expect, it } from "vitest";

import { adbLink } from "./android.ts";

it("makes the reverses and the forward again after an adb reconnect removed them", async () => {
  const calls: string[] = [];
  const ports = ["41001\n", "41002\n"];
  const states = ["offline\n", "device\n"];
  const live = new Set<string>();
  const link = adbLink(
    async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "get-state") return states.shift()!;
      if (args[0] !== "forward") return "";
      const port = ports.shift()!;
      live.add(port.trim());
      return port;
    },
    async (url) => {
      const { port } = new URL(url);
      if (!live.has(port)) throw new TypeError("fetch failed");
      return Response.json([{ type: "page", url: `http://localhost/${port}` }]);
    },
  );

  await link.reverse("8897");
  await link.targets("chrome_devtools_remote");
  live.clear();
  const after = await link.targets("chrome_devtools_remote");

  expect(after).toEqual([{ type: "page", url: "http://localhost/41002" }]);
  expect(calls).toEqual([
    "reverse tcp:8897 tcp:8897",
    "forward tcp:0 localabstract:chrome_devtools_remote",
    "get-state",
    "get-state",
    "reverse tcp:8897 tcp:8897",
    "forward tcp:0 localabstract:chrome_devtools_remote",
  ]);
});

it("gives the current forward port and makes a new one after a reconnect", async () => {
  const ports = ["41001\n", "41002\n"];
  const states = ["offline\n", "device\n"];
  const live = new Set<string>();
  const link = adbLink(
    async (args) => {
      if (args[0] === "get-state") return states.shift()!;
      if (args[0] !== "forward") return "";
      const port = ports.shift()!;
      live.add(port.trim());
      return port;
    },
    async (url) => {
      const { port } = new URL(url);
      if (!live.has(port)) throw new TypeError("fetch failed");
      return Response.json([{ type: "page", url: `http://localhost/${port}` }]);
    },
  );

  expect(await link.port("webview_devtools_remote_1")).toBe(41001);
  live.clear();
  expect(await link.port("webview_devtools_remote_1")).toBe(41002);
});
