import { createContext, use, useMemo, useState, type ReactNode } from "react";

import { createToastStore, ToastStack, type ToastApi, type ToastOptions, type ToastStore } from "../kit/arc/ToastStack";

export type { ToastApi, ToastOptions };

const DEFAULT_DURATION_MS = 5000;

const StoreContext = createContext<ToastStore | null>(null);

/** The queue of toasts. The newest is in front and older ones tuck behind it (Arc's toast stack). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => createToastStore(DEFAULT_DURATION_MS));
  return <StoreContext value={store}>{children}</StoreContext>;
}

function useStore(): ToastStore {
  const store = use(StoreContext);
  if (!store) throw new Error("useToast needs a ToastProvider");
  return store;
}

/** `show` returns an id for `dismiss`. An error stays until dismissed; anything else leaves after its duration. */
export function useToast(): ToastApi {
  const store = useStore();
  return useMemo(() => ({ show: store.show, dismiss: store.dismiss }), [store]);
}

/** Sits at the bottom centre of whatever positioned element it is placed in. */
export function ToastViewport() {
  return <ToastStack store={useStore()} />;
}
