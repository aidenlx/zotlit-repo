import type { ErrorCode } from "@zotlit/cloud-contract";
import { linePricingUrl } from "@zotlit/device-grant/cloud.ts";

import type { AccountApiError, AccountApiFailed } from "./api.ts";
import { Warning } from "./state.ts";

interface ReadFailure {
  readonly warning: Warning;
  readonly category: string;
  readonly status?: number;
  readonly code?: string;
  readonly requestId?: string;
}

type Problem = Pick<
  AccountApiFailed,
  "status" | "requestId" | "minimumVersion" | "pricingUrl"
>;

const serverFailed = ({ requestId }: Problem) =>
  Warning.ServerFailed({ requestId });
const planRequired = ({ pricingUrl }: Problem) =>
  Warning.PlanRequired({ pricingUrl: pricingUrl ?? linePricingUrl() });
const other = () => Warning.Other();

type RefusalCode =
  | "rate_limited"
  | "service_unavailable"
  | "zotero_unavailable";

export const CODE_WARNINGS: Record<
  Exclude<ErrorCode, RefusalCode>,
  (problem: Problem) => Warning
> = {
  invalid_request: other,
  unauthorized: other,
  plan_required: planRequired,
  insufficient_scope: () => Warning.Refused(),
  resource_missing: other,
  route_missing: other,
  file_not_readable: other,
  zotero_not_connected: other,
  library_too_large: other,
  zotero_key_refused: other,
  library_busy: other,
  not_in_library_copy: other,
  pdf_text_off: other,
  pdf_text_version_refused: other,
  pdf_text_too_large: other,
  client_update_required: () => Warning.UpdateRequired(),
  internal_error: serverFailed,
};

function statusWarning(problem: Problem): Warning {
  const { status = 0 } = problem;
  if (status >= 500) return serverFailed(problem);
  switch (status) {
    case 402:
      return planRequired(problem);
    case 403:
      return Warning.Refused();
    case 426:
      return Warning.UpdateRequired();
    default:
      return other();
  }
}

const isWarnedCode = (
  code: string | undefined,
): code is Exclude<ErrorCode, RefusalCode> =>
  code !== undefined && Object.hasOwn(CODE_WARNINGS, code);

export function failedRead(error: AccountApiError): ReadFailure {
  switch (error._tag) {
    case "AccountApiFailed": {
      const { category, status, code, requestId } = error;
      return {
        warning:
          category === "transport"
            ? Warning.Connection()
            : category === "malformed"
              ? Warning.Other()
              : isWarnedCode(code)
                ? CODE_WARNINGS[code](error)
                : statusWarning(error),
        category,
        ...(status === undefined ? {} : { status }),
        ...(code === undefined ? {} : { code }),
        ...(requestId === undefined ? {} : { requestId }),
      };
    }
    case "AccountRefreshUnsettled":
      return {
        warning:
          error.reason === "transport" ? Warning.Connection() : Warning.Other(),
        category: "refresh",
      };
    case "AccountRefused": {
      const { kind, code, retryAt, requestId } = error.refusal;
      return {
        warning:
          kind === "limit"
            ? Warning.TooMany({ retryAt, wait: "running" })
            : Warning.Unavailable({ retryAt, wait: "running" }),
        category: kind,
        code,
        ...(requestId === undefined ? {} : { requestId }),
      };
    }
    case "AccountSignedOut":
      return { warning: Warning.Other(), category: "signed-out" };
    case "Unauthorized":
      return { warning: Warning.Other(), category: "refused" };
  }
}
