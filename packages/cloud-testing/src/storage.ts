import { ZOTLIT_DAV_NAMESPACE } from "@zotlit/cloud-contract/lines";

const DIRECTORY = "/zotero/";
/** Zotero's Verify Server writes, reads and deletes this file. */
const TEST_FILE = `${DIRECTORY}zotero-test-file.prop`;
const QUOTA_BYTES = 25_000_000_000;

const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });

const directoryProperties = () =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?><multistatus xmlns="DAV:" xmlns:Z="${ZOTLIT_DAV_NAMESPACE}"><response><href>${DIRECTORY}</href><propstat><prop><resourcetype><collection/></resourcetype><quota-used-bytes>0</quota-used-bytes><quota-available-bytes>${QUOTA_BYTES}</quota-available-bytes><Z:quota-bytes>${QUOTA_BYTES}</Z:quota-bytes></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
    {
      status: 207,
      headers: { "content-type": "application/xml; charset=utf-8" },
    },
  );

const ANSWERS: Record<string, () => Response> = {
  [`PROPFIND ${DIRECTORY}`]: directoryProperties,
  [`PUT ${TEST_FILE}`]: () => empty(201),
  [`GET ${TEST_FILE}`]: () => new Response(" "),
  [`DELETE ${TEST_FILE}`]: () => empty(204),
};

export function emptyStorageHandler(
  passwordOf: (username: string) => string | undefined,
) {
  const signedIn = (header: string | null) => {
    const login = header?.startsWith("Basic ") ? atob(header.slice(6)) : "";
    const at = login.indexOf(":");
    return at > 0 && passwordOf(login.slice(0, at)) === login.slice(at + 1);
  };
  return (request: Request): Promise<Response> => {
    if (!signedIn(request.headers.get("authorization")))
      return Promise.resolve(
        empty(401, { "www-authenticate": 'Basic realm="ZotLit Cloud"' }),
      );
    if (request.method === "OPTIONS")
      return Promise.resolve(empty(200, { dav: "1" }));
    const { pathname } = new URL(request.url);
    const answer = ANSWERS[`${request.method} ${pathname}`];
    return Promise.resolve(answer?.() ?? empty(404));
  };
}
