export function keepsLastQuerySurface(
  hasNextFocus: boolean,
  nextFocusIsModal: boolean,
): boolean {
  return !hasNextFocus || nextFocusIsModal;
}
