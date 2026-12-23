import { useSyncExternalStore } from "react";

const WIDE = "(min-width: 1024px)";

/** Wide enough for an entry beside the page; below this it opens as a drawer. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", notify);
      return () => {
        query.removeEventListener("change", notify);
      };
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}
