import assert from "node:assert";

export interface Case {
  readonly name: string;
  readonly run: (() => unknown) | undefined;
}

const cases: Case[] = [];
const scopes: string[] = [];

export function describe(name: string, body: () => void): void {
  scopes.push(name);
  try {
    body();
  } finally {
    scopes.pop();
  }
}

const register = (name: string, run: (() => unknown) | undefined) => {
  cases.push({ name: [...scopes, name].join(" > "), run });
};

export const it = Object.assign(
  (name: string, run: () => unknown) => register(name, run),
  {
    skipIf:
      (skip: boolean) =>
      (name: string, run: () => unknown) =>
        register(name, skip ? undefined : run),
  },
);

export function expect(actual: unknown) {
  return {
    toEqual: (expected: unknown) => assert.deepStrictEqual(actual, expected),
    toBeInstanceOf: (type: abstract new (...args: never[]) => unknown) =>
      assert.ok(actual instanceof type, `${String(actual)} is not a ${type.name}`),
    toContain: (part: string) =>
      assert.ok(String(actual).includes(part), `${String(actual)} lacks ${part}`),
    toHaveLength: (length: number) =>
      assert.strictEqual((actual as { length: number }).length, length),
    toBeDefined: () => assert.notStrictEqual(actual, undefined),
  };
}

export function takeCases(): Case[] {
  return cases.splice(0);
}
