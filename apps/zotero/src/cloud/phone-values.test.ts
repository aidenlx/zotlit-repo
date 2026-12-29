import { expect, it, vi } from "vitest";

import { storageOrigins } from "@zotlit/cloud-contract/lines";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { storageAddress } from "./file-sync.ts";
import { phoneValues } from "./phone-values.ts";

/** A copy of `WebDavController._createUrl` of Zotero for iOS and Android. */
function addressOnPhone(scheme: string, field: string): string {
  const [first = "", ...path] = field.split("/");
  const [host = "", port] = first.split(":");
  const folder = path.filter((part) => part !== "").map((part) => `/${part}`);
  return `${scheme}${host}${port ? `:${port}` : ""}${folder.join("")}/zotero/`;
}

it.each(Object.entries(storageOrigins))(
  "gives the phone a URL that reaches ZotLit Cloud (%s)",
  (_line, origin) => {
    const [url] = phoneValues({
      address: storageAddress(origin),
      username: "wd_ours",
      password: undefined,
    });
    expect(addressOnPhone(url!.before!, url!.value!)).toBe(`${origin}/zotero/`);
    expect(`${url!.before}${url!.value}${url!.after}`).toBe(
      `${origin}/zotero/`,
    );
  },
);
