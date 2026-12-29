import type { CorsRule } from "./cors.ts";

const RAW_PATH = "/raw/:account/:key/:md5";

export const FILES_CORS: CorsRule = {
  routes: [
    { method: "GET", path: RAW_PATH },
    { method: "HEAD", path: RAW_PATH },
  ],
  allowedHeaders: ["range"],
  exposedHeaders: ["Content-Range", "Content-Length", "ETag", "Accept-Ranges"],
  statusesWithoutCors: [403],
};

export interface FileReadRefusal {
  readonly status: 403 | 404 | 500;
}

export interface FilesSettings {
  readonly bytesOf: (
    accountId: string,
    key: string,
    md5: string,
  ) => Uint8Array | undefined;
  readonly takeRefusal: () => FileReadRefusal | undefined;
  readonly addressNowMillis: () => number;
}

const DIGITS = /^\d*$/u;

function rangeOf(header: string, size: number) {
  if (!header.startsWith("bytes=")) return undefined;
  const [first = "", last = "", ...more] = header.slice(6).split("-");
  if (more.length > 0 || !DIGITS.test(first) || !DIGITS.test(last))
    return undefined;
  if (first === "" && last === "") return undefined;
  if (first === "")
    return { start: Math.max(0, size - Number(last)), end: size - 1 };
  const start = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return start <= end ? { start, end } : undefined;
}

export function filesHandler({
  bytesOf,
  takeRefusal,
  addressNowMillis,
}: FilesSettings) {
  return (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const [, raw, accountId = "", key = "", md5 = "", ...rest] =
      url.pathname.split("/");
    if (raw !== "raw" || rest.length > 0)
      return Promise.resolve(new Response(null, { status: 404 }));
    if (request.headers.has("authorization"))
      return Promise.resolve(new Response(null, { status: 400 }));
    const expires = Number(url.searchParams.get("expires"));
    if (request.method !== "GET" || !(expires * 1000 > addressNowMillis()))
      return Promise.resolve(new Response(null, { status: 403 }));
    const refusal = takeRefusal();
    if (refusal) return Promise.resolve(new Response(null, refusal));
    const bytes = bytesOf(accountId, key, md5);
    if (!bytes) return Promise.resolve(new Response(null, { status: 404 }));
    const headers = { "accept-ranges": "bytes", etag: `"${md5}"` };
    const header = request.headers.get("range");
    if (header === null)
      return Promise.resolve(new Response(bytes.slice(), { headers }));
    const range = rangeOf(header, bytes.byteLength);
    if (!range)
      return Promise.resolve(
        new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${bytes.byteLength}` },
        }),
      );
    return Promise.resolve(
      new Response(bytes.slice(range.start, range.end + 1), {
        status: 206,
        headers: {
          ...headers,
          "content-range": `bytes ${range.start}-${range.end}/${bytes.byteLength}`,
        },
      }),
    );
  };
}
