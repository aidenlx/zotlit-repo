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

export class ZoteroNotConnected extends problem<ZoteroNotConnected>()(
  "ZoteroNotConnected",
  {
    code: "zotero_not_connected",
    title:
      "Connect Zotero to your ZotLit account. If you connected it before, Zotero no longer accepts the key: connect it again.",
  },
) {}

export class LibraryTooLarge extends problem<LibraryTooLarge>()(
  "LibraryTooLarge",
  {
    code: "library_too_large",
    title: "Your Zotero library has more items than ZotLit Cloud can copy.",
  },
  { item_count: Schema.Int, item_limit: Schema.Int },
) {}

export class ZoteroKeyRefused extends problem<ZoteroKeyRefused>()(
  "ZoteroKeyRefused",
  {
    code: "zotero_key_refused",
    title:
      "Zotero no longer accepts the key of your connection. Connect Zotero again on the ZotLit account site.",
  },
) {}

export class ZoteroUnavailable extends problem<ZoteroUnavailable>()(
  "ZoteroUnavailable",
  {
    code: "zotero_unavailable",
    title: "Zotero did not answer. Try again later.",
  },
) {}

export class ResourceMissing extends problem<ResourceMissing>()(
  "ResourceMissing",
  { code: "resource_missing", title: "The object does not exist." },
) {}
