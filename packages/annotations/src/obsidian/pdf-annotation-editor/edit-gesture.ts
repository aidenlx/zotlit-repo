const EDIT_GESTURE_KEYS = new Set([
  "h",
  "u",
  "c",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
]);

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">;

export function isEditKey({
  key,
  ctrlKey,
  metaKey,
  altKey,
}: KeyPress): boolean {
  if (ctrlKey || metaKey || altKey) return false;
  return EDIT_GESTURE_KEYS.has(key.toLowerCase());
}

export function isEditGesture(event: KeyboardEvent): boolean {
  return isEditKey(event) && !inTextEntry(event.target);
}

export function inTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}
