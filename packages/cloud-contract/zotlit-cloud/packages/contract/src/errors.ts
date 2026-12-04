import { Schema } from "effect";

export class Unauthorized extends Schema.TaggedError<
  Unauthorized,
  { readonly brand: unique symbol }
>()("Unauthorized", {}, { httpApiStatus: 401 }) {}

export class SubscriptionRequired extends Schema.TaggedError<
  SubscriptionRequired,
  { readonly brand: unique symbol }
>()(
  "SubscriptionRequired",
  { pricingUrl: Schema.String },
  { httpApiStatus: 402 },
) {}

export class UpgradeRequired extends Schema.TaggedError<
  UpgradeRequired,
  { readonly brand: unique symbol }
>()(
  "UpgradeRequired",
  { minimumVersion: Schema.String },
  { httpApiStatus: 426 },
) {}

export class ServiceUnavailable extends Schema.TaggedError<
  ServiceUnavailable,
  { readonly brand: unique symbol }
>()("ServiceUnavailable", {}, { httpApiStatus: 503 }) {}

export class InsufficientScope extends Schema.TaggedError<
  InsufficientScope,
  { readonly brand: unique symbol }
>()("InsufficientScope", {}, { httpApiStatus: 403 }) {}
