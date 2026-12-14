import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import { assertOnline } from './functionsGuard';

/**
 * "Sync all to Shopify" — the first upload, and the way back from anything.
 *
 * The permission check is SERVER-SIDE (functions/src/shopifySync.ts reads the
 * caller's role from Firestore by uid). This wrapper exists so the component
 * holds no Firebase imports and so the one `assertOnline` convention every
 * other callable here follows applies to this one too.
 */
const call = httpsCallable<unknown, ShopifySyncAllResult>(functions, 'shopifySyncAll');

export interface ShopifySyncAllResult {
  /** How many brand+model products the shelf resolved to. */
  products: number;
  /** How many were pushed (or zeroed). */
  synced: number;
  /** How many refused. Non-zero means the panel shows the last error. */
  failed: number;
}

export const shopifySyncAll = async (): Promise<ShopifySyncAllResult> => {
  // `async` rather than a Promise chain, so assertOnline's synchronous throw
  // becomes a rejection the caller can .catch() — the same reasoning as
  // services/repairFunctions.ts.
  assertOnline();
  const res = await call({});
  return res.data;
};
