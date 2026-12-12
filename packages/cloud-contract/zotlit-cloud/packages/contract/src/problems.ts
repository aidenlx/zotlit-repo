import { Schema } from "effect";
import { HttpApiError, HttpApiMiddleware } from "effect/http-api";

export type ProblemStatus =
  | 400
  | 401
  | 402
  | 403
  | 404
  | 409
  | 426
  | 429
  | 500
  | 503;

export const ERROR_CODES = {
  invalid_request: 400,
  unauthorized: 401,
  plan_required: 402,
  insufficient_scope: 403,
  resource_missing: 404,
  route_missing: 404,
  file_not_readable: 409,
  zotero_not_connected: 409,
  library_too_large: 409,
  zotero_key_refused: 409,
  client_update_required: 426,
  rate_limited: 429,
  internal_error: 500,
  service_unavailable: 503,
  zotero_unavailable: 503,
} as const satisfies Record<string, ProblemStatus>;
export type ErrorCode = keyof typeof ERROR_CODES;

export const PROBLEM_TYPE_BASE = "https://zotlit.com/problems/";
export const problemType = <const Code extends ErrorCode>(code: Code) =>
  `${PROBLEM_TYPE_BASE}${code}` as const;

export type ProblemFields = HttpApiError.ProblemExtensionFields & {
  readonly code?: never;
  readonly request_id?: never;
};

export interface ProblemDeclaration<Code extends ErrorCode> {
  readonly code: Code;
  readonly title: string;
}

export const problem =
  <Self = never>() =>
  <
    const Tag extends string,
    const Code extends ErrorCode,
    const Fields extends ProblemFields = Record<never, never>,
  >(
    tag: Tag,
    { code, title }: ProblemDeclaration<Code>,
    fields?: Fields,
  ) =>
    HttpApiError.Problem<Self>()(
      tag,
      { type: problemType(code), status: ERROR_CODES[code], title },
      {
        ...(fields ?? ({} as Fields)),
        code: Schema.tag(code),
        request_id: Schema.optionalKey(Schema.String),
      },
    );

export class InvalidRequest extends problem<InvalidRequest>()(
  "InvalidRequest",
  {
    code: "invalid_request",
    title: "The request does not match the api contract.",
  },
  { errors: Schema.optionalKey(Schema.Array(HttpApiError.ProblemIssue)) },
) {}

export class RouteMissing extends problem<RouteMissing>()("RouteMissing", {
  code: "route_missing",
  title: "The api has no route for this method and path.",
}) {}

export class InternalError extends problem<InternalError>()("InternalError", {
  code: "internal_error",
  title: "The server failed. The result of the request is not known.",
}) {}

export class RequestProblems extends HttpApiMiddleware.Service<RequestProblems>()(
  "zotlit/contract/RequestProblems",
  { error: [InvalidRequest, InternalError] },
) {}
