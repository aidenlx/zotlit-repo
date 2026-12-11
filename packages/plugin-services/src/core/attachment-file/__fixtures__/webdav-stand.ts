import type { RequestUrlParam, RequestUrlResponse } from "obsidian";

import { regex } from "@zotlit/config/regex";

const RANGE = regex("^bytes=(\\d+)-(\\d+)$", "u");

/** One request that the stand-in got, as a test reads it. */
export interface DavRequest {
  readonly method: string;
  readonly path: string;
  readonly range: string | null;
  /** The Authorization header was the stand's own Basic credentials. */
  readonly signedIn: boolean;
  /** The bytes of the answer's body. */
  readonly bytes: number;
}

export interface DavStandOptions {
  /** The folder that Zotero writes to, under the stand's origin. */
  readonly root?: string;
  /** Answers a `Range` with 206; otherwise with 200 and the whole file. */
  readonly ranges?: boolean;
  /** Says `Accept-Ranges: bytes` on a HEAD. */
  readonly acceptRanges?: boolean;
  readonly user?: string;
  readonly password?: string;
  /** The challenge of a 401. */
  readonly challenge?: string;
  /** Answers each request with this status and no body. */
  readonly status?: number;
  /** Throws as requestUrl does with no network. */
  readonly offline?: boolean;
  /** Leaves out the Content-Length of a HEAD. */
  readonly noLength?: boolean;
  /** Throws as requestUrl does with no network from the request of this index on. */
  readonly offlineFrom?: number;
  /**
   * Answers a ranged GET with this Content-Range and body in place of the
   * honest 206, or `null` to answer it honestly. `start` and `end` are
   * the bytes that the Range header names, `end` included.
   */
  readonly partial?: (asked: {
    readonly path: string;
    readonly file: Uint8Array;
    readonly start: number;
    readonly end: number;
  }) => { readonly contentRange: string; readonly body: Uint8Array } | null;
}

export const DAV_ORIGIN = "https://dav.example.org";

/**
 * A WebDAV server as Zotero leaves it, `<KEY>.prop` and `<KEY>.zip` in its
 * `zotero/` folder, behind Obsidian's requestUrl: `send` takes a request as
 * requestUrl does and answers as it does, with the whole body in memory.
 */
export function davStand(options: DavStandOptions = {}) {
  const root = options.root ?? `${DAV_ORIGIN}/dav/zotero/`;
  const files = new Map<string, Uint8Array>();
  const requests: DavRequest[] = [];
  const listeners: ((request: DavRequest) => void)[] = [];
  const basic = `Basic ${btoa(`${options.user ?? "reader"}:${options.password ?? "s3cret pass"}`)}`;
  const record = (request: DavRequest) => {
    requests.push(request);
    for (const listen of listeners) listen(request);
  };
  const answer = (
    status: number,
    headers: Record<string, string>,
    body: Uint8Array = new Uint8Array(0),
  ): RequestUrlResponse => ({
    status,
    headers,
    arrayBuffer: body.slice().buffer,
    json: undefined,
    text: "",
  });

  const send = async ({
    url,
    method = "GET",
    headers = {},
  }: RequestUrlParam): Promise<RequestUrlResponse> => {
    const lower = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const range = lower["range"] ?? null;
    const signedIn = lower["authorization"] === basic;
    const path = url.startsWith(root) ? url.slice(root.length) : url;
    const done = (response: RequestUrlResponse) => {
      record({ method, path, range, signedIn, bytes: response.arrayBuffer.byteLength });
      return response;
    };
    if (
      options.offline ||
      (options.offlineFrom !== undefined &&
        requests.length >= options.offlineFrom)
    ) {
      record({ method, path, range, signedIn, bytes: 0 });
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    }
    if (options.status !== undefined) return done(answer(options.status, {}));
    if (!signedIn)
      return done(
        answer(401, {
          "www-authenticate": options.challenge ?? 'Basic realm="WebDAV"',
        }),
      );
    const file = url.startsWith(root) ? files.get(path) : undefined;
    if (file === undefined) return done(answer(404, {}));
    if (method === "HEAD")
      return done(
        answer(200, {
          ...(options.noLength ? {} : { "content-length": String(file.length) }),
          ...(options.acceptRanges ? { "accept-ranges": "bytes" } : {}),
        }),
      );
    const asked = RANGE.exec(range ?? "");
    if (asked !== null && (options.ranges ?? true)) {
      const start = Number(asked[1]);
      const end = Math.min(Number(asked[2]), file.length - 1);
      if (start >= file.length) return done(answer(416, {}));
      const told = options.partial?.({ path, file, start, end }) ?? null;
      if (told !== null)
        return done(
          answer(206, { "content-range": told.contentRange }, told.body),
        );
      return done(
        answer(
          206,
          { "content-range": `bytes ${start}-${end}/${file.length}` },
          file.subarray(start, end + 1),
        ),
      );
    }
    return done(answer(200, {}, file));
  };
  return {
    root,
    files,
    requests,
    send,
    /** Calls `listen` with each request as it is answered. */
    onRequest: (listen: (request: DavRequest) => void) => listeners.push(listen),
  };
}

/** The `.prop` that Zotero writes for a file. */
export const propXml = (md5: string, mtime = 1_765_400_000_000) =>
  new TextEncoder().encode(
    `<properties version="1"><mtime>${mtime}</mtime><hash>${md5}</hash></properties>`,
  );
