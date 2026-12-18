// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The signed-in user's bootstrap, shared with every page. */
import { createContext, useContext } from "react";
import type { Bootstrap } from "../shared/api";

/** The bootstrap and a way to load it again after a change. */
export interface BootstrapContextValue {
  bootstrap: Bootstrap;
  reloadBootstrap: () => void;
}

/** Set by the signed-in shell. */
export const BootstrapContext = createContext<BootstrapContextValue | null>(null);

/** The bootstrap; only inside the signed-in shell. */
export function useBootstrap(): BootstrapContextValue {
  const value = useContext(BootstrapContext);
  if (!value) throw new Error("useBootstrap is used outside the signed-in shell");
  return value;
}
