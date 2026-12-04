import { useSyncExternalStore } from "react";

export function useMediaQuery(media: string) {
  return useSyncExternalStore(
    (change) => {
      const query = window.matchMedia(media);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
    () => window.matchMedia(media).matches,
    () => false,
  );
}
