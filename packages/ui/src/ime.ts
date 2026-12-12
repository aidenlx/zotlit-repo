export function composing(
  event: KeyboardEvent | { readonly nativeEvent: KeyboardEvent },
): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return native.isComposing || native.keyCode === 229;
}

export function unlessComposing<
  E extends KeyboardEvent | { readonly nativeEvent: KeyboardEvent },
>(handler: (event: E) => void): (event: E) => void {
  return (event) => {
    if (!composing(event)) handler(event);
  };
}
