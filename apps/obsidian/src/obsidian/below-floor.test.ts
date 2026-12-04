import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const json = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Record<
    string,
    unknown
  >;

it("names the Mobile floor of the package in the below-floor notice", () => {
  const { androidWebView, ios } = (
    json("../../package.json").obsidian as {
      mobileFloor: { androidWebView: string; ios: string };
    }
  ).mobileFloor;
  const en = json("../../../../messages/en.json");
  expect(en.notice_below_floor_android).toContain(`WebView ${androidWebView} `);
  expect(en.notice_below_floor_ios).toContain(`iOS ${ios} `);
});
