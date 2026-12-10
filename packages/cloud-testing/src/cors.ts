export const OBSIDIAN_ORIGINS = [
  "app://obsidian.md",
  "capacitor://localhost",
  "http://localhost",
] as const;

const PREFLIGHT_SECONDS = 7200;

export interface CorsRule {
  readonly routes: readonly {
    readonly method: string;
    readonly path: string;
  }[];
  readonly allowedHeaders: readonly string[];
  readonly exposedHeaders?: readonly string[];
  readonly rejectCookies?: boolean;
}

type Handler = (request: Request) => Promise<Response>;

export function withCors(
  origins: readonly string[],
  {
    routes,
    allowedHeaders,
    exposedHeaders = [],
    rejectCookies = false,
  }: CorsRule,
  handler: Handler,
): Handler {
  const methodsOf = (pathname: string) => {
    const parts = pathname.split("/");
    const methods = routes
      .filter(({ path }) => {
        const pattern = path.split("/");
        return (
          pattern.length === parts.length &&
          pattern.every((part, index) =>
            part.startsWith(":") ? parts[index] !== "" : part === parts[index],
          )
        );
      })
      .map((route) => route.method);
    return methods.length === 0 ? undefined : methods;
  };
  const varied = (response: Response) => {
    const headers = new Headers(response.headers);
    const members = headers
      .get("vary")
      ?.split(",")
      .map((name) => name.trim().toLowerCase());
    if (!members?.includes("*") && !members?.includes("origin"))
      headers.append("vary", "Origin");
    return headers;
  };
  const answered = (origin: string, response: Response) => {
    const headers = varied(response);
    headers.set("access-control-allow-origin", origin);
    if (exposedHeaders.length > 0)
      headers.set("access-control-expose-headers", exposedHeaders.join(","));
    return { status: response.status, headers };
  };
  return async (request) => {
    const methods = methodsOf(new URL(request.url).pathname);
    const preflight = request.method === "OPTIONS";
    if (!methods || (!preflight && !methods.includes(request.method)))
      return handler(request);
    const origin = request.headers.get("origin");
    if (origin === null || !origins.includes(origin)) {
      if (preflight)
        return new Response(null, { status: 403, headers: { vary: "Origin" } });
      const response = await handler(request);
      return new Response(response.body, {
        status: response.status,
        headers: varied(response),
      });
    }
    if (preflight) {
      const { headers } = answered(origin, new Response(null));
      headers.set("access-control-allow-methods", methods.join(", "));
      headers.set("access-control-allow-headers", allowedHeaders.join(","));
      headers.set("access-control-max-age", String(PREFLIGHT_SECONDS));
      return new Response(null, { status: 204, headers });
    }
    if (rejectCookies && request.headers.has("cookie"))
      return new Response(
        null,
        answered(origin, new Response(null, { status: 403 })),
      );
    const response = await handler(request);
    return new Response(response.body, answered(origin, response));
  };
}
