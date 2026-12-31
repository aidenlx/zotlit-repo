import { useSyncExternalStore } from "react";

import { Platform } from "./platform.ts";

export interface PhoneStore {
  readonly isPhone: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export function makePhoneStore(
  platform: { readonly isPhone: boolean },
  watch: (mayHaveChanged: () => void) => () => void,
): PhoneStore {
  const isPhone = () => platform.isPhone;
  return {
    isPhone,
    subscribe(listener) {
      let last = isPhone();
      return watch(() => {
        const now = isPhone();
        if (now === last) return;
        last = now;
        listener();
      });
    },
  };
}

/** Obsidian turns a phone into a tablet, and back, as its window or its fold changes. It gives plugins no event for it, and changes the classes of the body. */
export const phoneStore = makePhoneStore(Platform, (mayHaveChanged) => {
  if (!Platform.isMobile) return () => {};
  const classes = new MutationObserver(mayHaveChanged);
  classes.observe(document.body, { attributeFilter: ["class"] });
  return () => classes.disconnect();
});

export function useIsPhone(): boolean {
  return useSyncExternalStore(phoneStore.subscribe, phoneStore.isPhone);
}
