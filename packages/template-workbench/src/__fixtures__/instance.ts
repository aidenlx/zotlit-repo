function hasPrototype<T extends object>(
  value: unknown,
  prototype: T,
): value is T {
  return Object.getPrototypeOf(value) === prototype;
}

export function instanceFrom<T extends object>(prototype: T): T {
  const instance: unknown = Object.create(prototype);
  if (!hasPrototype(instance, prototype))
    throw new Error("Object.create did not use the given prototype");
  return instance;
}
