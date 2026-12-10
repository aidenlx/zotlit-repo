import { Schema } from "effect";

import { problem } from "./problems.ts";

export class Unauthorized extends problem<Unauthorized>()("Unauthorized", {
  code: "unauthorized",
  title: "The access token is not valid.",
}) {}

export class PlanRequired extends problem<PlanRequired>()(
  "PlanRequired",
  { code: "plan_required", title: "This feature needs the ZotLit plan." },
  { pricing_url: Schema.String },
) {}

export class ClientUpdateRequired extends problem<ClientUpdateRequired>()(
  "ClientUpdateRequired",
  {
    code: "client_update_required",
    title: "This version of ZotLit is too old for ZotLit Cloud.",
  },
  { minimum_version: Schema.String },
) {}

export class ServiceUnavailable extends problem<ServiceUnavailable>()(
  "ServiceUnavailable",
  {
    code: "service_unavailable",
    title: "A service that ZotLit Cloud needs is not available.",
  },
) {}

export class InsufficientScope extends problem<InsufficientScope>()(
  "InsufficientScope",
  {
    code: "insufficient_scope",
    title: "The access token does not allow this request.",
  },
) {}

export class RateLimited extends problem<RateLimited>()("RateLimited", {
  code: "rate_limited",
  title: "Too many requests.",
}) {}

export class FileNotReadable extends problem<FileNotReadable>()(
  "FileNotReadable",
  {
    code: "file_not_readable",
    title:
      "ZotLit Cloud keeps this attachment as several files, not as one PDF. Open it in Zotero.",
  },
) {}

export class ResourceMissing extends problem<ResourceMissing>()(
  "ResourceMissing",
  { code: "resource_missing", title: "The object does not exist." },
) {}
