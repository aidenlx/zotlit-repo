import { describe, expect, it } from "vitest";

import { FakeZoteroApi } from "./fake-zotero-api.ts";
import type { WorkloadSample } from "./workload-cases.ts";
import {
  parseCaseName,
  WORKLOAD_METRICS,
  WORKLOAD_SCHEMA,
  workloadCaseResult,
  workloadCases,
  workloadController,
  workloadMarkdown,
} from "./workload-cases.ts";
import { startWorkloadServer, WORKLOAD_CONTROL_PREFIX } from "./workload-server.ts";
import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

const served = (name: string) => {
  const api = new FakeZoteroApi({ userID: 42, username: "reader" });
  const control = workloadController(api);
  control.serve(name);
  const changed = control.advance(name).changedObjects;
  const state = [api.user, ...api.groups.values()].map((library) => ({
    version: library.version,
    items: [...library.items].map(([key, stored]) => [
      key,
      stored.version,
      stored.data,
    ]),
    deletions: library.deletions,
  }));
  return { changed, state: JSON.stringify(state) };
};

const generated = (name: string) => {
  const api = new FakeZoteroApi({ userID: 42, username: "reader" });
  const control = workloadController(api);
  control.serve(name);
  const before = new Set(api.user.items.keys());
  return { api, control, before };
};

describe("the Replica Workload cases", () => {
  it("refuses a case whose profile does not have its change set", () => {
    expect(() => parseCaseName("collector@0.02#1/one-group")).toThrow(
      "The collector profile has no change set one-group",
    );
    expect(() => parseCaseName("typical@1.0#1/bulk-tag")).toThrow(
      "Write the case as typical@1#1/bulk-tag",
    );
  });

  it("changes as many objects as the case names", () => {
    const tag = "typical@0.5#1/bulk-tag";
    expect(parseCaseName(tag).size).toBe(2000);
    expect(generated(tag).control.advance(tag).changedObjects).toBe(2000);
    const add = "small@1#1/import";
    const { api, control, before } = generated(add);
    control.advance(add);
    const added = [...api.user.items.values()].filter(
      (stored) =>
        !before.has(stored.data.key) &&
        (stored.data.parentItem === undefined ||
          stored.data.parentItem === false ||
          stored.data.parentItem === "") &&
        !["note", "attachment", "annotation"].includes(stored.data.itemType),
    );
    expect({ named: parseCaseName(add).size, added: added.length }).toEqual({
      named: 300,
      added: 300,
    });
  });

  it("sizes a change from the items outside the trash, and changes as many items as the manifest states", () => {
    const sized = [
      "typical@0.42#1/bulk-tag",
      "small@0.02#1/scattered-edits",
      ...workloadCases({
        scale: 0.02,
        changes: ["scattered-edits", "bulk-tag", "edited-during-download"],
      })
        .filter((workload) => workload.change !== "first-build")
        .map((workload) => workload.name),
    ];
    const outcome = sized.map((name) => {
      const { control } = generated(name);
      return {
        name,
        changed: control.advance(name).changedObjects,
        size: parseCaseName(name).size,
      };
    });
    expect(outcome.filter(({ changed, size }) => changed !== size)).toEqual([]);
    expect(outcome[0]!.size).toBe(2000);
    for (const name of workloadCases({
      scale: 0.02,
      changes: ["bulk-delete", "trash", "one-group"],
    })
      .filter((workload) => workload.change !== "first-build")
      .map((workload) => workload.name))
      expect(() => generated(name).control.advance(name), name).not.toThrow();
  });

  it("refuses a selection whose profiles have none of a requested change set", () => {
    expect(() =>
      workloadCases({ profiles: ["collector"], changes: ["one-group"] }),
    ).toThrow("No chosen profile (collector) has the change set one-group");
    expect(
      workloadCases({ changes: ["one-group"] }).map(({ change }) => change),
    ).toContain("one-group");
  });

  it("ranks the cases of each frequency class by apply time per changed object", () => {
    const sample = (applyMs: number): WorkloadSample => ({
      ...(Object.fromEntries(
        WORKLOAD_METRICS.map((metric) => [metric, 0]),
      ) as Record<(typeof WORKLOAD_METRICS)[number], number>),
      applyMs,
      changedObjects: 100,
    });
    const common = workloadCases({ scale: 0.1, profiles: ["typical"] }).filter(
      ({ frequency, change }) =>
        frequency === "common" && change !== "first-build",
    );
    const occasional = parseCaseName("typical@0.1#1/collection-move");
    const results = [
      ...common.map((workload, index) => [workload, 100 + index] as const),
      [occasional, 10] as const,
    ].map(([workload, applyMs]) =>
      workloadCaseResult("ios", workload, {
        library: {
          libraries: 1,
          regularItems: 0,
          notes: 0,
          attachments: 0,
          annotations: 0,
          collections: 0,
          objects: 0,
        },
        runs: [sample(applyMs)],
        checks: {
          library: "pass",
          rebuild: "pass",
          nextSync: "pass",
          skippedBecause: null,
        },
        differences: [],
      }),
    );
    const { library, runs, checks, differences } = results[0]!;
    for (const host of ["desktop", "node"]) {
      const result = workloadCaseResult(host, common[0]!, {
        library,
        runs,
        checks,
        differences,
      });
      expect(result.frequency).toBe("rare");
    }
    const ranking = workloadMarkdown({
      schema: WORKLOAD_SCHEMA,
      host: { kind: "test", driver: "none", startedAt: "", endedAt: "" },
      parameters: {},
      results,
    })
      .split("## Highest apply time")[1]!
      .split("##")[0]!;
    expect(common.length).toBeGreaterThan(5);
    expect(ranking.match(/^\| common /gm)).toHaveLength(5);
    expect(ranking).toContain(occasional.name);
  });

  it("gives each case the frequency class of its change set, and rare to a first build and to the very-large profile", () => {
    expect(
      [
        "small@1#1/small-import",
        "small@1#1/bulk-tag",
        "small@1#1/bulk-delete",
        "small@1#1/first-build",
        "very-large@1#1/small-import",
      ].map((name) => parseCaseName(name).frequency),
    ).toEqual(["common", "occasional", "rare", "rare", "rare"]);
  });

  it("places EPUB annotations with CFI selectors and PDF annotations with page rectangles", () => {
    const { api } = generated("annotation-heavy@0.1#1/first-build");
    const kinds = new Map<string, Set<string>>();
    for (const stored of api.user.items.values()) {
      const { data } = stored;
      if (data.itemType !== "annotation") continue;
      const format = api.user.items.get(String(data.parentItem))!.data
        .contentType;
      const position = JSON.parse(String(data.annotationPosition)) as {
        type?: string;
        pageIndex?: number;
      };
      const shape =
        position.type === "FragmentSelector"
          ? "cfi"
          : typeof position.pageIndex === "number"
            ? "page"
            : "other";
      kinds.set(
        String(format),
        (kinds.get(String(format)) ?? new Set()).add(shape),
      );
    }
    expect(
      Object.fromEntries(
        [...kinds].map(([format, shapes]) => [format, [...shapes]]),
      ),
    ).toEqual({
      "application/epub+zip": ["cfi"],
      "application/pdf": ["page"],
    });
  });

  it("keeps the read times of group attachments out of a group-only change", () => {
    const name = "group-heavy@0.05#1/one-group";
    const { api, control } = generated(name);
    const read = () =>
      [...api.groups.values()].flatMap((library) =>
        [...library.items.values()].map(
          (stored) => stored.data.lastRead ?? null,
        ),
      );
    const before = read();
    control.advance(name);
    expect(read().filter((value) => value !== null)).toEqual(
      before.filter((value) => value !== null),
    );
  });

  it("serves the same library state for the same case name each time a Node process generates it", () => {
    const name = "group-heavy@0.02#3/one-group";
    const first = served(name);
    expect(first.changed).toBeGreaterThan(0);
    expect(served(name)).toEqual(first);
  });

  it("names every case of the manifest so that the name parses back to the case", () => {
    const cases = workloadCases({ scale: 0.5, seed: 9, optIn: true });
    expect(cases.length).toBeGreaterThan(9);
    for (const workload of cases)
      expect(parseCaseName(workload.name)).toEqual(workload);
  });

  it("serves a case, advances it once over HTTP with CORS, and refuses a second advance", async () => {
    await using server = await startWorkloadServer({ advertisedHost: "localhost" });
    expect(new URL(server.url).hostname).toBe("localhost");
    const post = (route: string) =>
      fetch(
        `${server.url}${WORKLOAD_CONTROL_PREFIX}/${route}?case=${encodeURIComponent("small@0.05#1/bulk-tag")}`,
        { method: "POST" },
      );
    const serve = await post("serve");
    expect(serve.headers.get("access-control-allow-origin")).toBe("*");
    expect(await serve.json()).toMatchObject({
      apiKey: server.apiKey,
      userID: 42,
      baseUrl: server.url,
    });
    const items = await fetch(`${server.url}/users/${server.userID}/items?limit=1`, {
      headers: {
        Origin: "capacitor://localhost",
        "Zotero-API-Key": server.apiKey,
        "Zotero-API-Version": "3",
      },
    });
    expect(items.status).toBe(200);
    expect(items.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(items.headers.get("Access-Control-Expose-Headers")).toContain("Last-Modified-Version");
    expect(items.headers.get("Link")).toContain(server.url);
    expect(await (await post("advance")).json()).toMatchObject({
      changedObjects: anyOf(Number),
    });
    expect((await post("advance")).status).toBe(409);
  });
});
