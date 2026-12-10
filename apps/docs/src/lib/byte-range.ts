import { regex } from "@zotlit/config/regex";

// arkregex types (\d*) as `${number}`, which leaves out the empty string.
const singleRange = regex.as<string, { captures: [string, string] }>(
  "^bytes=(\\d*)-(\\d*)$",
);

/**
 * Answers a Range request from a whole asset. The Cloudflare asset layer sends
 * the full file with 200, and Safari plays a video only from a 206 answer.
 */
export async function withByteRange(
  request: Request,
  asset: Response,
): Promise<Response> {
  if (asset.status !== 200) return asset;
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  const whole = () => new Response(asset.body, { status: 200, headers });

  const match = singleRange.exec(request.headers.get("range") ?? "");
  const ifRange = request.headers.get("if-range");
  if (
    request.method !== "GET" ||
    !match ||
    (match[1] === "" && match[2] === "") ||
    (ifRange !== null && ifRange !== headers.get("etag"))
  )
    return whole();

  const bytes = await asset.arrayBuffer();
  const size = bytes.byteLength;
  const [, first, last] = match;
  const start = first === "" ? Math.max(0, size - Number(last)) : Number(first);
  const end =
    first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
  headers.delete("content-length");
  if (start > end) {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
