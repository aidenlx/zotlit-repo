import { getLogger } from "@logtape/logtape";
import { around } from "monkey-around";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { storageOrigins } from "@zotlit/cloud-contract/lines";

import { requireMessage } from "#lib/l10n.ts";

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
  // The address as Zotero gave it: Zotero 9 passes an nsIURI that holds the
  // WebDAV login, which it takes out and hides in its log only from an nsIURI.
  readonly url: RequestArgs[1];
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
    ? { url: url as RequestArgs[1], options, size }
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

function zoteroHeaders(options: RequestOptions): Map<string, string> {
  const headers: unknown = options.headers;
  if (typeof headers !== "object" || headers === null) return new Map();
  return new Map(
    Object.entries(headers).flatMap(([name, value]) =>
      typeof value === "string" ? [[name.toLowerCase(), value] as const] : [],
    ),
  );
}

async function putInBucket(
  call: { readonly next: Request; readonly self: unknown; line: WorkerLine },
  { url, options, size }: ZipUpload,
): Promise<XMLHttpRequest> {
  const headers = zoteroHeaders(options);
  const authorization = headers.get("authorization");
  const contentType = headers.get("content-type");
  // A refusal (507, 413, 401, 400) rejects here with its status, which
  // Zotero reads as the status of its PUT.
  const signed = await call.next.call(call.self, "POST", url, {
    headers: {
      ...(authorization !== undefined && { Authorization: authorization }),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ size }),
    responseType: "json",
    errorDelayIntervals: options.errorDelayIntervals,
    errorDelayMax: options.errorDelayMax,
  });
  const address = signedPut(call.line, signed.response);
  if (address === undefined) {
    throw new Error(
      await requireMessage("zotlit-cloud-upload-address-refused"),
    );
  }
  const observe = options.requestObserver;
  // Zotero logs the address that it is given. It gets the address without
  // the query, and the request opens again with the whole address before it
  // is sent, so the signature reaches R2 and no log. anon: true sends no
  // cookie of the host.
  const put = {
    ...options,
    headers: contentType === undefined ? {} : { "Content-Type": contentType },
    anon: true,
    requestObserver: (xhr: XMLHttpRequest) => {
      xhr.open("PUT", address.href, true);
      observe?.(xhr);
    },
  };
  return call.next.call(
    call.self,
    "PUT",
    `${address.origin}${address.pathname}`,
    put,
  );
}

// Sends each ZIP that Zotero uploads to the storage Worker of the line to a
// signed address in the bucket. Every other call reaches Zotero.HTTP.request
// as it was made. Dispose to take the patch off.
export function registerDirectUpload(line: WorkerLine): Disposable {
  const origin = storageOrigins[line];
  const remove = around(Zotero.HTTP, {
    request: (next) =>
      function (this: unknown, ...args: RequestArgs) {
        let upload: ZipUpload | undefined;
        try {
          upload = zipUpload(origin, args);
        } catch (error) {
          logger.warning(
            "could not read the upload call; passed it to Zotero",
            {
              error,
            },
          );
        }
        if (upload === undefined) return next.apply(this, args);
        logger.debug("sending the ZIP to the bucket", { size: upload.size });
        return putInBucket({ next, self: this, line }, upload);
      },
  });
  logger.info("direct upload to the bucket registered", { line });
  return { [Symbol.dispose]: remove };
}
