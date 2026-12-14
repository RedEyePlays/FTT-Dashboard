import React, { useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, ShoppingBag } from 'lucide-react';
import { ShopifySyncAllResult, shopifySyncAll } from '../services/shopifyFunctions';

/**
 * SHOPIFY — ONE-WAY INVENTORY SYNC, AND THE WARNING THAT GOES WITH IT.
 *
 * Owner-only; SettingsView does not even put this section in the nav for
 * anyone else, and the callable re-checks the role server-side.
 *
 * THE BANNER IS THE POINT OF THIS CARD, not the button. Stock goes out and
 * orders do not come back yet: a sale on the website is invisible here, and
 * the next inventory write recomputes an absolute count that puts the sold
 * unit back on the shelf. That is an oversell, and the only thing standing
 * between the shop and it is that products are created as drafts and nobody
 * has published one. Somebody opening this screen months from now needs to
 * be told that before they press anything.
 */

export interface ShopifyMeta {
  lastSyncAt?: number;
  lastSyncProducts?: number;
  lastSyncFailed?: number;
  lastError?: string | null;
  lastErrorAt?: number;
  lastErrorKey?: string;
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
}> = ({ meta, onSyncAll = shopifySyncAll }) => {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ShopifySyncAllResult | null>(null);
  const [error, setError] = useState<string | null>(null);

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

      {/* THE WARNING, ABOVE THE BUTTON AND NOT BELOW IT. */}
      <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          <b>Don’t publish these products yet.</b> This sync is one-way: an order placed on
          Shopify does not reach this app, so the unit stays on sale here and can be sold
          twice. New products are created as <b>drafts</b> for that reason. Publish them once
          order import is in place.
        </span>
      </div>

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
            {result.synced} of {result.products} product{result.products === 1 ? '' : 's'} synced
            {result.failed ? `, ${result.failed} failed` : ''}.
          </span>
        )}
        {error && <span className="text-sm text-rose-600 dark:text-rose-400">{error}</span>}
      </div>

      <p className="text-xs text-slate-400">
        Turned off until <code>SHOPIFY_SYNC</code> is set to <code>on</code>. Laptops and desktop
        PCs are not synced, and a unit with no storage, colour or condition recorded is left off
        the website until it has them.
      </p>
    </div>
  );
};
