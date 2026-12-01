import { expect } from "vitest";

export const anything = (): unknown => expect.anything();

export const anyOf = (constructor: unknown): unknown => expect.any(constructor);

export const anyNumber: unknown = expect.any(Number);

export const anyString: unknown = expect.any(String);

export const arrayContaining = (items: readonly unknown[]): unknown =>
  expect.arrayContaining([...items]);

export const objectContaining = (shape: object): unknown =>
  expect.objectContaining(shape);

export const stringContaining = (text: string): unknown =>
  expect.stringContaining(text);

export const stringMatching = (pattern: string | RegExp): unknown =>
  expect.stringMatching(pattern);

export const notStringMatching = (pattern: string | RegExp): unknown =>
  expect.not.stringMatching(pattern);
