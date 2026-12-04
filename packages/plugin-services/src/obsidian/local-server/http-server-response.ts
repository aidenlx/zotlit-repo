export interface HttpServerResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

export interface Options {
  readonly status?: number | undefined;
  readonly contentType?: string | undefined;
}

export const empty = (
  options?: Pick<Options, "status">,
): HttpServerResponse => ({
  status: options?.status ?? 204,
  headers: {},
  body: undefined,
});

export const text = (body: string, options?: Options): HttpServerResponse => ({
  status: options?.status ?? 200,
  headers: {
    "content-type": options?.contentType ?? "text/plain; charset=UTF-8",
  },
  body,
});

export const jsonUnsafe = (
  body: unknown,
  options?: Pick<Options, "status">,
): HttpServerResponse => ({
  status: options?.status ?? 200,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
