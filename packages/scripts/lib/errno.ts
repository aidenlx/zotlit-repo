export function isErrnoException<Code extends string>(
  error: unknown,
  code: Code,
): error is NodeJS.ErrnoException & { code: Code } {
  return Error.isError(error) && "code" in error && error.code === code;
}
