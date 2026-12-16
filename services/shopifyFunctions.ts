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
  /**
   * How many had nothing to do.
   *
   * REPORTED BECAUSE ITS ABSENCE HID A BUG. A run where every product was
   * skipped read as "0 of 150 synced" with no failures — indistinguishable
   * from a shelf with nothing on it.
   */
  skipped?: number;
  /** How many units the SERVER considers listable, for the same reason. */
  eligible?: number;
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

/**
 * "Register the Shopify webhooks" — tell Shopify where to post orders.
 *
 * ONE PRESS, not a config file and not a CLI. Shopify offers two ways to
 * subscribe (an app's TOML, deployed by the Shopify CLI, or the
 * `webhookSubscriptionCreate` mutation); the first is for an app distributed
 * to many shops and needs a toolchain this deploy does not have, so the
 * server takes the second — see functions/src/shopifyOrders.ts.
 *
 * Idempotent server-side: pressing it twice does not double-deliver.
 */
export interface ShopifyRegisterResult {
  /** Topics newly subscribed on this press. */
  registered: string[];
  /** Topics that already pointed at this endpoint and were left alone. */
  skipped: string[];
  /** Where Shopify will post. Shown so the owner can check it is the live one. */
  callbackUrl: string;
  store: string;
  sync: string;
}

const callRegister = httpsCallable<unknown, ShopifyRegisterResult>(functions, 'shopifyRegisterWebhooks');

export const shopifyRegisterWebhooks = async (): Promise<ShopifyRegisterResult> => {
  assertOnline();
  const res = await callRegister({});
  return res.data;
};


/**
 * "Find stock photos for the products that have none."
 *
 * Owner-only, server-side. One Wikimedia lookup PER PRODUCT rather than per
 * unit — eight hundred handsets are about a hundred and fifty models — and
 * it never overwrites a photo that already exists.
 */
export interface BackfillPhotosResult {
  /** Products with no image at all. */
  products: number;
  /** How many of them this press looked at (there is a per-press ceiling). */
  considered: number;
  found: number;
  /** Units the photo was attached to. */
  attached: number;
  /** Units whose weak Wikimedia photo was swapped for a press render. */
  replaced: number;
  /** Products re-pushed to Shopify so the image actually appears. */
  resynced: number;
  failed: number;
}

const callBackfill = httpsCallable<{ limit?: number; replaceStock?: boolean }, BackfillPhotosResult>(
  functions, 'backfillStockPhotos',
);

export const backfillStockPhotos = async (
  limit?: number,
  replaceStock?: boolean,
): Promise<BackfillPhotosResult> => {
  assertOnline();
  const res = await callBackfill({
    ...(limit ? { limit } : {}),
    ...(replaceStock ? { replaceStock: true } : {}),
  });
  return res.data;
};
