import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Image as ImageIcon, Loader2, RefreshCw, ShoppingBag, Webhook } from 'lucide-react';
import {
  BackfillPhotosResult, ShopifyRegisterResult, ShopifySyncAllResult,
  backfillStockPhotos, shopifyRegisterWebhooks, shopifySyncAll,
} from '../services/shopifyFunctions';
import { SKIP_LABEL, SKIP_ORDER, SkipBreakdown } from '../domain/shopifyEligibility';

/**
 * SHOPIFY — STOCK OUT, ORDERS BACK.
 *
 * Owner-only; SettingsView does not even put this section in the nav for
 * anyone else, and both callables re-check the role server-side.
 *
 * THE BANNER IS STILL THE POINT OF THIS CARD, and it now says one of two
 * things rather than one. Stock goes out on a trigger; orders come back on a
 * webhook. If the webhook is not registered, only half of that is true: a
 * website sale stays invisible, the next inventory write recomputes an
 * absolute count, and the sold handset goes back on sale. That is the
 * oversell, and the banner names it until the subscriptions exist.
 *
 * Once they do, the banner turns green and says what is actually guaranteed
 * — a paid order reserves a specific handset — because an owner who has done
 * the work needs to know they may now publish, and an owner who has not
 * needs to know they may not.
 */

export interface ShopifyMeta {
  lastSyncAt?: number;
  lastSyncProducts?: number;
  lastSyncFailed?: number;
  lastError?: string | null;
  lastErrorAt?: number;
  lastErrorKey?: string;
  /** Set by shopifyRegisterWebhooks — when order import was switched on. */
  webhooksRegisteredAt?: number;
  webhookUrl?: string;
  webhookTopics?: string[];
  /** The last webhook delivery that failed, if any. */
  lastOrderError?: string | null;
  lastOrderErrorAt?: number;
}

const when = (ms?: number): string => {
  if (!ms) return 'never';
  const d = new Date(ms);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

export const ShopifyPanel: React.FC<{
  /** user_data/{ws}/meta/shopify, as the subscription hands it over. */
  meta?: ShopifyMeta;
  /** Injected in tests; the real one is services/shopifyFunctions.ts. */
  onSyncAll?: () => Promise<ShopifySyncAllResult>;
  /** Injected in tests; the real one is services/shopifyFunctions.ts. */
  onRegisterWebhooks?: () => Promise<ShopifyRegisterResult>;
  /**
   * How many phones and tablets are sitting ungraded right now.
   *
   * THE NUMBER THAT EXPLAINS A SHORT WEBSITE. An ungraded unit is not
   * listed, which is correct and also completely invisible from here — the
   * owner would see a product count lower than their shelf and have nothing
   * to go on. Passed in rather than computed because this panel has no
   * inventory and should not grow one.
   */
  ungradedCount?: number;
  /** Opens Inventory on the Ungraded filter. Absent hides the link. */
  onReviewUngraded?: () => void;
  /**
   * The shelf, broken down by WHY each phone or tablet is not listed.
   *
   * THE NUMBER THIS CARD EXISTED WITHOUT. "0 products synced" is true and
   * useless — it does not say whether the shelf is empty, the rules are
   * wrong, or four hundred phones each failed a different check, and the
   * owner's only move was to guess. Computed in App, where the inventory
   * already is; this panel should not grow its own copy of the shelf.
   */
  skips?: SkipBreakdown;
  /**
   * Products that would be listed with no picture at all.
   *
   * Every one of the first eighteen drafts had none, and nothing said so.
   * A product with no image is a product nobody clicks.
   */
  productsWithoutImage?: number;
  /**
   * Products showing a Wikimedia photo the press-image library could better.
   *
   * These are not missing an image, which is why the count above does not see
   * them: they have an amateur keyword-search photograph where the
   * manufacturer's own render of that exact phone in that exact colour now
   * exists. Swapping it is a separate press, because it is the only thing
   * here that touches a unit that already has a picture.
   */
  productsWithWeakPhoto?: number;
  /** Injected in tests; the real one is services/shopifyFunctions.ts. */
  onBackfillPhotos?: (limit?: number, replaceStock?: boolean) => Promise<BackfillPhotosResult>;
}> = ({
  meta, onSyncAll = shopifySyncAll, onRegisterWebhooks = shopifyRegisterWebhooks,
  ungradedCount = 0, onReviewUngraded, skips,
  productsWithoutImage = 0, productsWithWeakPhoto = 0,
  onBackfillPhotos = backfillStockPhotos,
}) => {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ShopifySyncAllResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoResult, setPhotoResult] = useState<BackfillPhotosResult | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [hookBusy, setHookBusy] = useState(false);
  const [hookResult, setHookResult] = useState<ShopifyRegisterResult | null>(null);
  const [hookError, setHookError] = useState<string | null>(null);

  // The subscriptions this press created count immediately, so the banner
  // does not keep telling the owner not to publish while the Firestore
  // snapshot catches up.
  const ordersComeBack = !!meta?.webhooksRegisteredAt || !!hookResult;

  const findPhotos = async (replaceStock = false) => {
    setPhotoBusy(true);
    setPhotoError(null);
    setPhotoResult(null);
    try {
      setPhotoResult(await onBackfillPhotos(undefined, replaceStock));
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const register = async () => {
    setHookBusy(true);
    setHookError(null);
    setHookResult(null);
    try {
      setHookResult(await onRegisterWebhooks());
    } catch (e) {
      // The server's own words again: "SHOPIFY_WEBHOOK_URL is not set" and
      // "Only the owner can register" are both acts somebody can take.
      setHookError(e instanceof Error ? e.message : String(e));
    } finally {
      setHookBusy(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await onSyncAll());
    } catch (e) {
      // The server's own words. "Shopify sync is turned off" and "only the
      // owner can sync" are both answers somebody can act on, and a generic
      // "something went wrong" would hide which one it was.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <ShoppingBag className="w-4 h-4 text-indigo-500" /> Shopify
        </h3>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Phones and tablets that are ready for sale are pushed to the website, grouped by
          model, with the count at your Shopify location. Sell one here and the website count
          drops on the next write.
        </p>
      </div>

      {/* THE BANNER, ABOVE THE BUTTONS AND NOT BELOW THEM. */}
      {ordersComeBack ? (
        <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <b>Order import is on, so you can publish.</b> A website order reserves a specific
            handset here — oldest first — and the website count drops on the next sync. If the
            last one sold at the counter first, you get an alert to refund or substitute rather
            than a silent oversell. New products are still created as <b>drafts</b>; publishing
            one is now your call.
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <b>Don’t publish these products yet.</b> Until the webhooks below are registered this
            sync is one-way: an order placed on Shopify does not reach this app, so the unit stays
            on sale here and can be sold twice. New products are created as <b>drafts</b> for that
            reason. Register the webhooks first.
          </span>
        </div>
      )}

      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-400">Last full sync</dt>
          <dd className="text-slate-800 dark:text-slate-100 font-medium">{when(meta?.lastSyncAt)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-400">Products</dt>
          <dd className="text-slate-800 dark:text-slate-100 font-medium">
            {meta?.lastSyncProducts ?? 0}
            {meta?.lastSyncFailed ? ` · ${meta.lastSyncFailed} failed` : ''}
          </dd>
        </div>
      </dl>

      {/* THE LAST ERROR, KEPT UNTIL A RUN CLEARS IT. The trigger runs where
          nobody is watching, so its failures have nowhere else to surface. */}
      {meta?.lastError && (
        <div className="rounded-lg px-3 py-2 text-sm bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
          <p className="font-medium">Last error · {when(meta.lastErrorAt)}</p>
          <p className="text-xs mt-0.5 break-words">{meta.lastError}</p>
          {meta.lastErrorKey && <p className="text-xs mt-0.5 opacity-70">while syncing {meta.lastErrorKey}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => void run()} disabled={busy}
          className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          {busy ? 'Syncing…' : 'Sync all to Shopify'}
        </button>
        {result && (
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {/* ALL THREE OUTCOMES, ALWAYS. "0 of 150 synced" with nothing
                failed was the whole of this bug from here: a run that did
                nothing looked the same as a run with nothing to do. */}
            {result.synced} synced · {result.skipped ?? 0} skipped · {result.failed} failed
            {' '}(of {result.products} product{result.products === 1 ? '' : 's'}).
          </span>
        )}
        {error && <span className="text-sm text-rose-600 dark:text-rose-400">{error}</span>}
      </div>

      {/* ORDER IMPORT — its own block, below the sync it depends on. */}
      <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2">
        <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
          <Webhook className="w-4 h-4 text-indigo-500" /> Order import
        </h4>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Tells Shopify to post orders back here. A new order reserves a specific handset
          (oldest first), paying for it writes a sale, and cancelling releases it.
        </p>

        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-400">Webhooks registered</dt>
            <dd className="text-slate-800 dark:text-slate-100 font-medium">{when(meta?.webhooksRegisteredAt)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-400">Topics</dt>
            <dd className="text-slate-800 dark:text-slate-100 font-medium">
              {meta?.webhookTopics?.length ? meta.webhookTopics.join(', ') : '—'}
            </dd>
          </div>
        </dl>

        {/* A FAILED DELIVERY. The webhook runs where nobody is watching, the
            same as the sync trigger, so this document is the only place its
            failures surface at all. */}
        {meta?.lastOrderError && (
          <div className="rounded-lg px-3 py-2 text-sm bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
            <p className="font-medium">Last order error · {when(meta.lastOrderErrorAt)}</p>
            <p className="text-xs mt-0.5 break-words">{meta.lastOrderError}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => void register()} disabled={hookBusy}
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-800 disabled:opacity-40 text-white">
            {hookBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Webhook className="w-4 h-4" />}
            {hookBusy ? 'Registering…' : 'Register order webhooks'}
          </button>
          {hookResult && (
            <span className="text-sm text-slate-600 dark:text-slate-300">
              {hookResult.registered.length
                ? `Registered ${hookResult.registered.join(', ')}.`
                : 'Already registered.'}
              {hookResult.skipped.length ? ` Left alone: ${hookResult.skipped.join(', ')}.` : ''}
            </span>
          )}
          {hookError && <span className="text-sm text-rose-600 dark:text-rose-400">{hookError}</span>}
        </div>
        {hookResult?.callbackUrl && (
          <p className="text-xs text-slate-400 break-all">Shopify will post to <code>{hookResult.callbackUrl}</code></p>
        )}
      </div>

      {/* WHAT WOULD GO UP, AND WHY THE REST WOULD NOT.
          Listed first because it answers the question somebody opens this
          card with — "it says 0, what is wrong" — and every line of it is
          something they can fix today. */}
      {skips && skips.candidates > 0 && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm">
          <p className="font-medium text-slate-800 dark:text-slate-100">
            {skips.listed} of {skips.candidates} phone{skips.candidates === 1 ? '' : 's'} and tablet{skips.candidates === 1 ? '' : 's'} would be listed
          </p>
          {skips.listed < skips.candidates ? (
            <ul className="mt-1.5 space-y-0.5">
              {SKIP_ORDER.filter(r => (skips.counts[r] ?? 0) > 0).map(r => (
                <li key={r} className="flex items-baseline gap-2 text-slate-600 dark:text-slate-300">
                  <span className="font-mono text-xs tabular-nums w-8 text-right shrink-0">{skips.counts[r]}</span>
                  <span>{SKIP_LABEL[r]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-0.5 text-slate-500 dark:text-slate-400">Nothing is being skipped.</p>
          )}
          {/* SOLD STOCK, SHOWN BUT NOT COUNTED. Taking hundreds of units
              out of a total the owner has seen before, with no explanation,
              is its own small mystery. */}
          {skips.sold > 0 && (
            <p className="mt-1.5 text-slate-500 dark:text-slate-400">
              <span className="font-mono text-xs tabular-nums">{skips.sold}</span> sold (not counted)
            </p>
          )}
          <p className="mt-1.5 text-xs text-slate-400">
            Laptops, desktop PCs, accessories and sold stock are not counted — they are never synced.
          </p>
        </div>
      )}

      {/* NO PICTURE — next to the skip breakdown, because it is the same
          kind of fact: a product that technically goes up and does nothing
          for anybody. */}
      {(productsWithoutImage > 0 || productsWithWeakPhoto > 0) && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm space-y-2">
          {productsWithoutImage > 0 && (
            <p className="text-slate-800 dark:text-slate-100">
              <b>{productsWithoutImage} product{productsWithoutImage === 1 ? '' : 's'} without an image.</b>
              {' '}Product photos come from the manufacturer\u2019s press renders, one per colour,
              falling back to Wikimedia — a real photo you take always wins.
            </p>
          )}
          {productsWithWeakPhoto > 0 && (
            <p className="text-slate-800 dark:text-slate-100">
              <b>{productsWithWeakPhoto} product{productsWithWeakPhoto === 1 ? '' : 's'} showing a
              Wikimedia photo.</b>{' '}A press render of the exact model and colour is better where
              there is one. This replaces the stock photo; it never touches a photo you took.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {productsWithoutImage > 0 && (
            <button onClick={() => void findPhotos()} disabled={photoBusy}
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-800 disabled:opacity-40 text-white">
              {photoBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
              {photoBusy
                ? 'Searching…'
                : `Find product photos for ${productsWithoutImage} product${productsWithoutImage === 1 ? '' : 's'} without one`}
            </button>
            )}
            {productsWithWeakPhoto > 0 && (
              <button onClick={() => void findPhotos(true)} disabled={photoBusy}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40">
                {photoBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                {photoBusy
                  ? 'Searching…'
                  : `Replace ${productsWithWeakPhoto} Wikimedia photo${productsWithWeakPhoto === 1 ? '' : 's'} with press renders`}
              </button>
            )}
            {photoResult && (
              <span className="text-sm text-slate-600 dark:text-slate-300">
                Found {photoResult.found} of {photoResult.considered}, attached to {photoResult.attached} unit
                {photoResult.attached === 1 ? '' : 's'}
                {photoResult.replaced ? `, replaced on ${photoResult.replaced}` : ''}
                {photoResult.resynced ? `, ${photoResult.resynced} re-synced` : ''}.
                {photoResult.products > photoResult.considered
                  ? ` ${photoResult.products - photoResult.considered} left — press again.`
                  : ''}
              </span>
            )}
            {photoError && <span className="text-sm text-rose-600 dark:text-rose-400">{photoError}</span>}
          </div>
        </div>
      )}

      {/* UNGRADED STOCK, ABOVE THE FOOTNOTE because it is the one number
          here the owner can act on today. */}
      {ungradedCount > 0 && (
        <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <b>{ungradedCount} phone{ungradedCount === 1 ? '' : 's'} or tablet{ungradedCount === 1 ? '' : 's'} {ungradedCount === 1 ? 'is' : 'are'} ungraded</b> and
            will not be listed. The old item form filled the grade in by itself, so a saved grade
            is not proof anybody checked the handset — re-check your stock before turning the sync
            on.
            {onReviewUngraded && (
              <> <button type="button" onClick={onReviewUngraded}
                className="underline font-medium hover:text-amber-900 dark:hover:text-amber-200">Review them in Inventory</button>.</>
            )}
          </span>
        </div>
      )}

      <p className="text-xs text-slate-400">
        Turned off until <code>SHOPIFY_SYNC</code> is set to <code>on</code>. Laptops and desktop
        PCs are not synced. A unit is left off the website until it has a storage, a colour and a
        <b> grade</b>: ungraded units and anything marked <b>For Parts</b> are never listed, and
        “Like New” is listed as Excellent. Order import also needs <code>SHOPIFY_WORKSPACE_ID</code>
        {' '}and <code>SHOPIFY_WEBHOOK_URL</code> set, and the processing fee on a Shopify sale is
        recorded as $0 — Shopify does not send it with the order, so net profit on a website sale
        reads slightly high until you fill it in.
      </p>
    </div>
  );
};
