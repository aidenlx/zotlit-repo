export async function withCleanup(
  what: string,
  verify: (cleanup: AsyncDisposableStack) => Promise<void>,
): Promise<void> {
  try {
    await using cleanup = new AsyncDisposableStack();
    await verify(cleanup);
  } catch (error) {
    if (!(error instanceof SuppressedError)) throw error;
    throw new AggregateError(cleanupFailures(error), what);
  }
}

function cleanupFailures(error: unknown): unknown[] {
  return error instanceof SuppressedError
    ? [...cleanupFailures(error.suppressed), ...cleanupFailures(error.error)]
    : [error];
}
