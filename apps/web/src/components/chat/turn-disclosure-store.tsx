"use client";
import { type ReactNode, createContext, useContext, useState } from "react";
export type TurnDisclosure = {
  expanded: boolean;
  autoCollapsedOnce: boolean;
  userLocked: boolean;
  nested: Map<string, boolean>;
};
export type TurnDisclosureStore = Map<string, TurnDisclosure>;
const TraceVisibleContext = createContext(true);
export const TraceVisibleProvider = TraceVisibleContext.Provider;
export const useTraceVisible = () => useContext(TraceVisibleContext);
const NestedContext = createContext<Map<string, boolean> | null>(null);
export function NestedDisclosureProvider({
  store,
  children,
}: { store: Map<string, boolean>; children: ReactNode }) {
  return (
    <NestedContext.Provider value={store}>{children}</NestedContext.Provider>
  );
}
export function useNestedDisclosure(key: string) {
  const store = useContext(NestedContext);
  const [expanded, setLocal] = useState(() => store?.get(key) ?? false);
  const setExpanded = (value: boolean) => {
    store?.set(key, value);
    setLocal(value);
  };
  return [expanded, setExpanded] as const;
}
