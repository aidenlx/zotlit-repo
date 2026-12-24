import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";

export function pinOf(pins: PackPins, name: string): PackEntryPin {
  const pin = pins[name];
  if (!pin) throw new Error(`package.json has no pin for "${name}"`);
  return pin;
}
