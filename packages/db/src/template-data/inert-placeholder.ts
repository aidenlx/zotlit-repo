const INERT_PLACEHOLDER = Symbol("zotlit-inert-placeholder");

export function markInertPlaceholder<T extends (...args: never[]) => unknown>(
  fn: T,
  reason: string,
): T {
  Object.defineProperty(fn, INERT_PLACEHOLDER, {
    value: reason,
    enumerable: false,
  });
  return fn;
}

export function inertPlaceholderReason(value: unknown): string | undefined {
  if (typeof value !== "function") return undefined;
  const reason: unknown = Reflect.get(value, INERT_PLACEHOLDER);
  return typeof reason === "string" ? reason : undefined;
}
