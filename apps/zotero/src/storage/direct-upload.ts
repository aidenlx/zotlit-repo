import { getLogger } from "@logtape/logtape";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

const logger = getLogger(["zotlit", "zotero", "storage"]);

// The S3 address of the bucket of each line (filesEndpoint in workers.config.ts
// of ZotLit Cloud). The host names the Cloudflare account of ZotLit Cloud, so a
// bucket of any other account fails the check. Development signs on the
// origin of the local storage Worker.
const BUCKETS: Record<WorkerLine, string> = {
  production:
    "https://59e07522f32f1f75ab9c2b26c3fbcb57.r2.cloudflarestorage.com/zotlit-storage/",
  beta: "https://59e07522f32f1f75ab9c2b26c3fbcb57.r2.cloudflarestorage.com/zotlit-storage-beta/",
  development: "http://127.0.0.1:8896/cdn-cgi/local/r2/s3/zotlit-storage-dev/",
};

// Zotero's WebDAV address of an attachment's ZIP, with a key of Zotero's
// alphabet.
const ZIP_PATH = /^\/zotero\/[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}\.zip$/u;

type Request = _ZoteroTypes.HTTP["request"];
type RequestArgs = Parameters<Request>;
type RequestOptions = NonNullable<RequestArgs[2]>;

// Zotero's PUT of an attachment's ZIP to the storage Worker of the line.
export interface ZipUpload {
  readonly url: string;
  readonly options: RequestOptions;
  readonly size: number;
}

declare const inBucket: unique symbol;

// A PUT address that ZotLit Cloud signed, in the bucket of the line.
export type SignedPut = URL & { readonly [inBucket]: true };

// The ZIP upload that this call of Zotero.HTTP.request is, or undefined for any
// other call. The origin comes first, so a call to another host is decided by
// one compare.
export function zipUpload(
  origin: string,
  [method, url, options]: readonly [unknown, unknown, unknown?],
): ZipUpload | undefined {
  // Zotero passes an nsIURI or a string.
  const spec: unknown =
    typeof url === "string" ? url : (url as { spec?: unknown } | null)?.spec;
  const target = typeof spec === "string" ? URL.parse(spec) : null;
  if (
    target?.origin !== origin ||
    method !== "PUT" ||
    !ZIP_PATH.test(target.pathname) ||
    typeof options !== "object" ||
    options === null
  ) {
    return undefined;
  }
  const body: unknown = "body" in options ? options.body : undefined;
  const size =
    typeof body === "object" && body !== null && "size" in body
      ? body.size
      : undefined;
  return typeof size === "number" && Number.isSafeInteger(size) && size > 0
    ? { url: target.href, options, size }
    : undefined;
}

// The address of ZotLit Cloud's answer, when it lies in the bucket of the line.
export function signedPut(
  line: WorkerLine,
  answer: unknown,
): SignedPut | undefined {
  const text =
    typeof answer === "object" && answer !== null && "url" in answer
      ? answer.url
      : undefined;
  const address = typeof text === "string" ? URL.parse(text) : null;
  const bucket = new URL(BUCKETS[line]);
  if (
    address?.origin === bucket.origin &&
    address.username === "" &&
    address.password === "" &&
    address.pathname.startsWith(bucket.pathname)
  ) {
    return address as SignedPut;
  }
  // The query of a signed address authorizes the PUT: log the host only.
  logger.warning("the upload address is not in the bucket; sent nothing", {
    scheme: address?.protocol,
    host: address?.host,
  });
  return undefined;
}
