import { useEffect, useState } from "react";

import { isTenantSession } from "./session";
import { readSharedSessionState } from "./shared-session";
import { useOwnerOrAdmin } from "./use-owner-or-admin";

export function useIsTenantUser(): boolean {
  const admin = useOwnerOrAdmin();
  const [portalTenant, setPortalTenant] = useState(false);
  useEffect(() => {
    let alive = true;
    void readSharedSessionState().then((state) => {
      if (alive) setPortalTenant(isTenantSession(state));
    }, () => {});
    return () => { alive = false; };
  }, []);
  return admin === false || portalTenant;
}
