import { describe, expect, it } from "vitest";

import { signedPut, zipUpload } from "./direct-upload.ts";

const STORAGE = "https://storage-beta.zotlit.com";
const ZIP = `${STORAGE}/zotero/ABCD2345.zip`;
const BUCKET =
  "https://59e07522f32f1f75ab9c2b26c3fbcb57.r2.cloudflarestorage.com/zotlit-storage-beta";
const zipFile = { size: 123_456 };
const SIGNATURE = "X-Amz-Signature=5ec2e7";
const SIGNED = `${BUCKET}/stage/acct1/ABCD2345?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-SignedHeaders=content-length%3Bhost&${SIGNATURE}`;
describe("which call of Zotero.HTTP.request is a ZIP upload to ZotLit Cloud", () => {
  const zip = { body: zipFile };
  const other = (path: string) => `${STORAGE}${path}`;
  it.each([
    ["the ZIP of the storage origin", ["PUT", ZIP, zip], true],
    ["an nsIURI of that ZIP", ["PUT", { spec: ZIP }, zip], true],
    [
      "another WebDAV host",
      ["PUT", "https://dav.example.org/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage host over http",
      ["PUT", "http://storage-beta.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage host on another port",
      ["PUT", "https://storage-beta.zotlit.com:8443/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage origin of another line",
      ["PUT", "https://storage.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
    ["a .prop", ["PUT", other("/zotero/ABCD2345.prop"), zip], false],
    ["a GET of the ZIP", ["GET", ZIP, zip], false],
    ["a POST to the ZIP", ["POST", ZIP, zip], false],
    ["a DELETE of the ZIP", ["DELETE", ZIP, zip], false],
    ["a key with an O", ["PUT", other("/zotero/ABCDO345.zip"), zip], false],
    ["a key in lower case", ["PUT", other("/zotero/abcd2345.zip"), zip], false],
    [
      "a key of nine letters",
      ["PUT", other("/zotero/ABCD23456.zip"), zip],
      false,
    ],
    ["a path below the ZIP", ["PUT", `${ZIP}/x`, zip], false],
    ["a ZIP outside /zotero/", ["PUT", other("/ABCD2345.zip"), zip], false],
    ["a body with no size", ["PUT", ZIP, { body: "zip" }], false],
    ["no options", ["PUT", ZIP], false],
    [
      "text that is no address",
      ["PUT", "storage-beta.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
  ] as const)("%s", (_, call, matches) => {
    expect(zipUpload(STORAGE, call) !== undefined).toBe(matches);
  });
});

describe("the signed address", () => {
  it.each([
    ["in the bucket of the line", SIGNED, true],
    [
      "in the bucket of another line",
      SIGNED.replace("zotlit-storage-beta", "zotlit-storage"),
      false,
    ],
    [
      "in a bucket whose name starts with the line's",
      SIGNED.replace("zotlit-storage-beta/", "zotlit-storage-beta-x/"),
      false,
    ],
    [
      "in another Cloudflare account",
      SIGNED.replace(
        "59e07522f32f1f75ab9c2b26c3fbcb57",
        "0123456789abcdef0123456789abcdef",
      ),
      false,
    ],
    [
      "on a host that ends with the R2 host",
      SIGNED.replace(
        ".r2.cloudflarestorage.com",
        ".r2.cloudflarestorage.com.evil.example",
      ),
      false,
    ],
    ["over http", SIGNED.replace("https:", "http:"), false],
    ["with user info", SIGNED.replace("https://", "https://someone@"), false],
    ["out of the bucket by ..", `${BUCKET}/../zotlit-storage/stage/x`, false],
    ["on the storage origin", `${STORAGE}/stage/acct1/ABCD2345`, false],
  ])("%s: %s", (_, url, accepted) => {
    expect(signedPut("beta", { url }) !== undefined).toBe(accepted);
  });

  it("is refused when the answer has no address", () => {
    expect(signedPut("beta", null)).toBeUndefined();
    expect(signedPut("beta", { url: 5 })).toBeUndefined();
    expect(signedPut("beta", "text")).toBeUndefined();
  });
});
