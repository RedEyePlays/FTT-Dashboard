import { useEffect, useState } from 'react';
import { subscribeShopifyMeta } from '../services/firestoreDb';
import type { ShopifyMeta } from '../components/ShopifyPanel';

/**
 * The Shopify integration's last sync and last error.
 *
 * ITS OWN HOOK, NOT PART OF useWorkspaceData, for two reasons: nobody but
 * the owner opening Settings ever needs it, and the sync's trigger runs
 * where no one is watching — so this document is the only place its failures
 * surface at all. Subscribing it for every signed-in device would be a
 * listener per till for a panel almost nobody opens.
 *
 * `enabled` is the owner check at the call site. Off means no listener is
 * attached, rather than one that attaches and is refused.
 */
export const useShopifyMeta = (workspaceId: string | undefined, enabled: boolean): ShopifyMeta => {
  const [meta, setMeta] = useState<ShopifyMeta>({});
  useEffect(() => {
    if (!workspaceId || !enabled) { setMeta({}); return; }
    const stop = subscribeShopifyMeta(
      workspaceId,
      m => setMeta(m as ShopifyMeta),
      // A panel that cannot read its own status is not an app-level error:
      // it shows "never" and the button still works.
      () => setMeta({}),
    );
    return stop;
  }, [workspaceId, enabled]);
  return meta;
};
