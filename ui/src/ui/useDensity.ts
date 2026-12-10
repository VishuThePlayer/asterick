import { useState } from "react";

export type Density = "comfortable" | "compact";

const KEY = "harness.density";

/** Table row height, remembered between visits. */
export function useDensity(): [Density, (density: Density) => void] {
  const [density, setDensity] = useState<Density>(() => (localStorage.getItem(KEY) === "compact" ? "compact" : "comfortable"));
  const change = (next: Density) => {
    localStorage.setItem(KEY, next);
    setDensity(next);
  };
  return [density, change];
}
