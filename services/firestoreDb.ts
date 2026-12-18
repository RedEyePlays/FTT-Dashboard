import {
  collection, doc, onSnapshot, setDoc, deleteDoc, getDoc, getDocs, writeBatch, query, where, orderBy, limit, startAfter, runTransaction, increment, arrayUnion, deleteField,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  InventoryItem, InventoryTransfer, DeviceBuyer, DropOff, Settlement, Customer, SalesTransaction, ActivityEntry, Note, Task,
  AppUser, WorkspaceInvite, AuditEntry, TimeEntry, PayPeriodPaid, PayPeriodApproval, CashReconciliation, StaffNote, ListingPlatform, Repair,
  Expense, RecurringExpense, RefundPaidFrom, RefundSplit, StaffBonus, KioskStaff, Receipt, Location,
} from '../types';
import { collectionFor } from '../domain/inventory';
import {
  mergeDrawerRecord, drawerStateChange, buildDrawerMergeWrite, DrawerAppends, DrawerCarryOver, DrawerStateChange,
} from '../domain/reports';
import { AppSettings } from '../domain/settings';
import { allocateSkuInTxn } from './sku';
import { modelKeyOf, withModelKey } from '../domain/modelKey';
import { LocationTaggedCollection } from '../domain/locations';
import { assertOnline, OFFLINE_SKU_MESSAGE, OFFLINE_IMEI_INDEX_MESSAGE } from './functionsGuard';

// Shared shop data lives under user_data/{workspaceId}/<collection>, where
// workspaceId is the owning account's uid. The `wsId` arg below is that id.
// NOTE on 'runners': this collection stores DEVICE BUYERS. The concept was
// renamed from "runner" to "device buyer" throughout the UI and code, but the
// stored collection name was deliberately left as `runners` — renaming a live
// Firestore collection means copying every document, updating security rules
// and handling in-flight writes, for zero functional gain. Keeping the legacy
// name is zero-migration-risk; the mismatch is intentional, not an oversight.
// The same legacy name appears in functions/src/backups.ts's COLLECTIONS, the
// AppData.runners backup field (types.ts / domain/restore.ts) and
// firestore.rules' `match /runners/{id}`.
//
// MUST be kept in sync with COLLECTIONS in functions/src/backups.ts — see the
// warning comment there.
export const COLLECTIONS = [
  'inventory', 'accessories', 'salesTransactions', 'customers',
  'dropOffs', 'runners', 'settlements', 'activityLog', 'auditLogs',
  'repairs', 'repairBatches', 'timeEntries', 'payPeriods', 'payPeriodApprovals', 'staffBonuses', 'cashReconciliations', 'staffNotes',
  'expenses', 'recurringExpenses',
  // STORES (domain/locations.ts). Multi-store stage 1: records point at one
  // of these, so a renamed store does not orphan its history.
  'locations',
  // PHOTOGRAPHED RECEIPTS (domain/receipt.ts). Its own collection because a
  // receipt outlives — and usually never has — an expense.
  'receipts',
  // Custom PC builds (domain/pcBuild.ts).
  'pcBuilds',
  // CASH CARRIED FROM ONE STORE TO THE OTHER (domain/interStore.ts).
  // Multi-store stage 10. Its own collection because the POSITION between the
  // shops is derived from the settlements every time it is read, and this is
  // the one thing about it that cannot be: somebody physically moved notes,
  // which is an event. Never written automatically.
  'interStoreTransfers',
  // STOCK MOVING BETWEEN STORES (domain/transfers.ts). Multi-store stage 4.
  // Its own collection because a device in transit is a real state with real
  // money in it: "it's at the other store now" is not good enough when a
  // phone goes missing in a car, and the record is what makes a never-arrived
  // device chaseable.
  'transfers',
  // WHOLESALE OFFERS (domain/offers.ts): a saved batch quoted to a buyer.
  // Its own collection because an offer is a record with a lifecycle, not a
  // view of stock — and because it must be readable to flag a device that is
  // out on a quote from any till, which a transient selection could not do.
  // It holds NO money: no price, no revenue, no sold flag. See domain/offers.ts.
  'offers',
  // WEBSITE ORDERS WITH NOTHING LEFT TO FILL THEM (domain/alerts.ts). The
  // only STORED alert in the app: every other one is recomputed from live
  // data, but this one records that a unit was NOT found — and a unit that
  // is not there leaves nothing behind to recompute from. Written only by
  // functions/src/shopifyOrders.ts; the client's single write is marking one
  // resolved.
  'shopifyOrderAlerts',
  // The kiosk punch roster. Deliberately NOT in functions/src/backups.ts's
  // COLLECTIONS: it is a derived mirror of users/{uid} (rebuilt by the
  // syncKioskStaff trigger), and it holds PIN hashes, which have no business
  // sitting in a downloadable backup file.
  'kioskStaff',
] as const;
export type CollName = typeof COLLECTIONS[number];

const colRef = (wsId: string, name: CollName) => collection(db, 'user_data', wsId, name);
const docRef = (wsId: string, name: CollName, id: string) => doc(db, 'user_data', wsId, name, id);
const metaRef = (wsId: string) => doc(db, 'user_data', wsId, 'meta', 'app');

// Firestore rejects `undefined` — deep-strip before writing.
const clean = (v: any): any => {
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') {
    const out: any = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = clean(v[k]);
    return out;
  }
  return v;
};

export function subscribeCollection<T extends { id: string }>(
  uid: string, name: CollName, cb: (rows: T[]) => void, onError: (e: Error) => void,
  // Optional server-side bound: only fetch the most recent `limitTo` docs ordered
  // by `orderByField` (desc). Used for the unbounded logs (activity/audit) so load
  // time and memory don't scale with the shop's entire history.
  //
  // `since` adds a `where(field, '>=', value)` floor. The kiosk uses it to read
  // only the last ~4 days of timeEntries; firestore.rules REQUIRES that bound
  // for a kiosk list, so this is not merely an optimization — an unbounded
  // kiosk query is denied outright (see KIOSK_TIME_ENTRY_WINDOW_MS below).
  opts?: { orderByField: string; limitTo: number; since?: { field: string; value: number } },
) {
  const ref = opts
    ? (opts.since
        ? query(colRef(uid, name), where(opts.since.field, '>=', opts.since.value), orderBy(opts.since.field, 'desc'), limit(opts.limitTo))
        : query(colRef(uid, name), orderBy(opts.orderByField, 'desc'), limit(opts.limitTo)))
    : colRef(uid, name);
  return onSnapshot(ref,
    snap => cb(snap.docs.map(d => ({ ...(d.data() as any), id: d.id })) as T[]),
    onError);
}

export interface AppMeta { notes?: Note[]; tasks?: Task[]; skuCounters?: Record<string, number>; lastBackup?: number; settings?: Partial<AppSettings>; }
export function subscribeMeta(uid: string, cb: (m: AppMeta) => void, onError: (e: Error) => void) {
  return onSnapshot(metaRef(uid), snap => cb((snap.data() as AppMeta) || {}), onError);
}

/**
 * The Shopify integration's own meta document — last sync, last error.
 *
 * Its OWN document rather than a field on meta/app: it is written by a Cloud
 * Function on a trigger, and the app writes meta/app from the client. Two
 * writers on one document is how a last-error line ends up clobbering a
 * setting somebody just saved.
 *
 * Subscribed only by the owner's Settings panel, so an absent document (the
 * ordinary state until the first sync) is an empty object, not an error.
 */
export function subscribeShopifyMeta(
  uid: string,
  cb: (m: Record<string, unknown>) => void,
  onError: (e: Error) => void,
) {
  return onSnapshot(
    doc(db, 'user_data', uid, 'meta', 'shopify'),
    snap => cb((snap.data() as Record<string, unknown>) || {}),
    onError,
  );
}
export const saveMeta = (uid: string, meta: Partial<AppMeta>) => setDoc(metaRef(uid), clean(meta), { merge: true });

/**
 * Atomically allocate the next SKU / repair number / batch number for a prefix.
 *
 * The counter lives in `skuCounters` on the workspace meta doc. A Firestore
 * transaction makes the read-increment-write atomic: if two clients allocate for
 * the same prefix at once, the transaction retries on conflict so each caller
 * gets a distinct number — no Cloud Function required. `existing` is an optional
 * belt-and-suspenders list of items whose SKUs must be skipped (e.g. after a
 * restore that outpaced the counter). Returns the new SKU and the persisted
 * counters (so callers can refresh their local mirror immediately).
 */
export function allocateSku(uid: string, prefix: string, existing: { sku?: string }[] = []) {
  // OFFLINE: refuse, clearly. A Firestore transaction needs a live server and
  // is NOT queued by the offline cache (the same finding as PR #197's drawer
  // writes), so with the wifi down this used to reject with a raw Firebase
  // error and a device intake simply failed while selling one still worked.
  //
  // SKU ALLOCATION CANNOT BE MADE SAFE OFFLINE. The counter is the only thing
  // that stops two devices taking the same number, and two disconnected
  // clients cannot agree on it. Inventing a provisional SKU to reconcile later
  // would trade one clear failure for a silent duplicate that somebody has to
  // find, so this says so instead — the caller shows the sentence.
  assertOnline(OFFLINE_SKU_MESSAGE);
  return runTransaction(db, tx => allocateSkuInTxn({
    read: async () => ((await tx.get(metaRef(uid))).data() as AppMeta | undefined)?.skuCounters || {},
    write: counters => { tx.set(metaRef(uid), { skuCounters: counters }, { merge: true }); },
  }, prefix, existing as InventoryItem[]));
}

// Owner-configurable business settings, stored on the workspace meta doc. Written
// whole (not merged field-by-field) so removing a list entry actually deletes it.
export const saveSettings = (uid: string, settings: AppSettings) => setDoc(metaRef(uid), clean({ settings }), { merge: true });

/**
 * Auto-inventory create-or-attach (domain/autoInventory.ts's 'create'/'attach'
 * outcomes), committed atomically so two concurrent tickets for the same
 * device never create two inventory records.
 *
 * Firestore has no server-side unique-column constraint, so the identity
 * index doubles for it: `inventoryImeiIndex/{normalized}` holds the winning
 * record's id. The transaction reads that doc first — if it already exists,
 * someone else's create (or an earlier ticket) already claimed this identity,
 * so we attach to it instead (falling through to Case B) rather than erroring.
 * If it doesn't exist, we create both the inventory record and the index doc
 * in the same transaction. Two clients racing to create the same identity
 * both read the index as missing, but only one write wins — Firestore
 * transparently retries the loser's transaction, which then re-reads the now-
 * existing index and falls through to attach. This is what makes concurrent
 * duplicate creates (spec test case 8) resolve to exactly one record.
 */
export async function commitAutoInventory(uid: string, payload: {
  normalized: string;
  candidate: InventoryItem; // pre-built record (id/SKU already allocated) to use if creating
}): Promise<{ action: 'create' | 'attach'; item: InventoryItem }> {
  // OFFLINE: refuse, clearly — same reasoning as allocateSku above. The IMEI
  // index is what makes "one device, one record" true; without a server there
  // is nothing to check it against, and writing the record anyway would create
  // exactly the duplicate this transaction exists to prevent. The caller shows
  // the sentence rather than a raw Firebase error.
  assertOnline(OFFLINE_IMEI_INDEX_MESSAGE);
  const indexRef = doc(db, 'user_data', uid, 'inventoryImeiIndex', payload.normalized);
  return runTransaction(db, async tx => {
    const indexSnap = await tx.get(indexRef);
    if (indexSnap.exists()) {
      const inventoryId = (indexSnap.data() as { inventoryId: string }).inventoryId;
      const itemSnap = await tx.get(docRef(uid, 'inventory', inventoryId));
      if (itemSnap.exists()) {
        return { action: 'attach' as const, item: { ...(itemSnap.data() as any), id: itemSnap.id } as InventoryItem };
      }
      // Index points at a record that's gone (inventory records are never
      // hard-deleted, but be defensive) — reclaim the slot below instead of
      // getting stuck unable to ever create under this identity again.
    }
    tx.set(docRef(uid, 'inventory', payload.candidate.id), inventoryDoc(payload.candidate));
    tx.set(indexRef, { inventoryId: payload.candidate.id });
    return { action: 'create' as const, item: payload.candidate };
  });
}

/**
 * AN INVENTORY DOCUMENT, WITH ITS COUNTABLE MODEL KEY STAMPED ON.
 *
 * `modelKey` (domain/modelKey.ts) is what lets the AI assistant answer "how
 * many 15 Pro Max in stock" with a Firestore `count()` instead of a capped
 * sample. A row saved without it is invisible to that count, so it is applied
 * HERE, at every inventory write, rather than at each caller — the auto-
 * inventory transaction, the checkout batch, the drop-off batches and the
 * ordinary form save all go through this one function.
 *
 * Re-derived on every save, so correcting a typo in `model` fixes the count
 * too. Used for inventory only: `accessories`, customers and the rest have no
 * model to key.
 */
const inventoryDoc = (item: Record<string, any>): any => clean(withModelKey(item as any));

export const saveItem = (uid: string, name: CollName, item: { id: string } & Record<string, any>) =>
  setDoc(docRef(uid, name, item.id), name === 'inventory' ? inventoryDoc(item) : clean(item));

/**
 * A WRITE THE CALLER CAN HONESTLY WAIT FOR.
 *
 * `saveItem` returns setDoc's promise, which while offline only settles on
 * reconnect — so awaiting it directly hangs the counter for the length of the
 * outage, and NOT awaiting it means the screen says "Saved" for a write that
 * may never have happened. A reported Quick Purchase vanished exactly that
 * way: the view said Saved, cleared the form, and the device was never
 * written.
 *
 * This resolves as soon as the write is durable ENOUGH to promise:
 *  - 'committed' — the server acknowledged it;
 *  - 'queued'    — the offline cache took it and will sync on reconnect.
 *
 * Anything else (permissions, a rules rejection, a real bug) REJECTS, so the
 * caller can keep the form filled and say what actually went wrong instead of
 * reporting success. Same contract as the drawer's DrawerWriteResult.outcome.
 */
export async function saveItemSettled(
  uid: string, name: CollName, item: { id: string } & Record<string, any>,
): Promise<'committed' | 'queued'> {
  const ref = docRef(uid, name, item.id);
  const payload = clean(item);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    // The cache has already accepted it; awaiting would block until reconnect.
    setDoc(ref, payload).catch(e => console.error(`[${name}] queued write failed on sync`, item.id, e));
    return 'queued';
  }
  try {
    await setDoc(ref, payload);
    return 'committed';
  } catch (e) {
    if (!isConnectivityError(e)) throw e;
    return 'queued';
  }
}
export const deleteItem = (uid: string, name: CollName, id: string) =>
  deleteDoc(docRef(uid, name, id));

/**
 * DELETE A STOCK ROW AND EVERYTHING KEYED TO IT.
 *
 * `deleteItem` removes one document. An inventory row is not one document:
 * a device with an IMEI also owns `inventoryImeiIndex/{normalized}`, which is
 * what makes that identity unique (see commitAutoInventory above).
 *
 * THE PHANTOM: delete the device and leave the index, and the index now points
 * at a record that does not exist. It is survivable — commitAutoInventory
 * reclaims a slot whose record is gone — but only through the auto-inventory
 * transaction, and only later. Until then the workspace carries a claim on an
 * IMEI that nothing owns, which is exactly the kind of state nobody thinks to
 * look for when re-adding a phone goes wrong.
 *
 * ORDER MATTERS. The index goes FIRST: if that write is refused or fails, the
 * device is still there and the pair is still consistent. Deleting the device
 * first and failing on the index is the phantom, created deliberately.
 *
 * The index delete is best-effort in one specific sense — a document that is
 * ALREADY gone is success, because the goal is that it is not there.
 */
export async function deleteInventoryItem(
  uid: string,
  name: CollName,
  item: { id: string; imeiNormalized?: string; imei?: string },
): Promise<void> {
  const normalized = (item.imeiNormalized || '').trim();
  if (normalized) {
    await deleteDoc(doc(db, 'user_data', uid, 'inventoryImeiIndex', normalized));
  }
  await deleteDoc(docRef(uid, name, item.id));
}

// Sync a whole array against a previous array: upsert changed, delete removed.
export async function syncArray<T extends { id: string }>(uid: string, name: CollName, next: T[], prev: T[]) {
  const batch = writeBatch(db);
  const nextIds = new Set(next.map(i => i.id));
  next.forEach(i => batch.set(docRef(uid, name, i.id), clean(i)));
  prev.forEach(i => { if (!nextIds.has(i.id)) batch.delete(docRef(uid, name, i.id)); });
  await batch.commit();
}

export const logActivityDoc = (uid: string, entry: ActivityEntry) =>
  setDoc(docRef(uid, 'activityLog', entry.id), clean(entry));

// One transaction commit: mark devices sold, decrement accessories, write the
// sales transaction + customer, and log activity — all atomically.
export async function commitSale(uid: string, payload: {
  soldRows: InventoryItem[];
  // A signed quantity delta per accessory (negative = units sold). Applied with
  // Firestore's atomic increment() so concurrent sales of the same accessory sum
  // correctly regardless of write order — no lost update from writing absolute
  // quantities computed off a stale local snapshot.
  accessoryUpdates: { id: string; delta: number }[];
  transaction: SalesTransaction;
  customer?: Customer;
  activity: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  payload.soldRows.forEach(d => batch.set(docRef(uid, 'inventory', d.id), inventoryDoc(d)));
  payload.accessoryUpdates.forEach(a => batch.set(docRef(uid, 'accessories', a.id), { quantity: increment(a.delta) }, { merge: true } as any));
  batch.set(docRef(uid, 'salesTransactions', payload.transaction.id), clean(payload.transaction));
  if (payload.customer) batch.set(docRef(uid, 'customers', payload.customer.id), clean(payload.customer), { merge: true } as any);
  payload.activity.forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

// Collect a payment against a layaway's remaining balance — one atomic commit
// for everything that changes together: the updated transaction (balance
// reduced or cleared, see domain/layaway.ts's applyBalancePayment), the
// reserved device(s) if the balance just cleared (deviceStatus: 'sold' with a
// real soldDate — never touched on a partial payment, which keeps them
// reserved), and the linked repair completing/warrantying if this sale was a
// repair checkout that had been deferred pending the layaway (see App.tsx's
// handleSellCart, which skips repair completion specifically when isLayaway).
export async function collectLayawayBalance(uid: string, payload: {
  transaction: SalesTransaction;
  devices?: InventoryItem[];
  repair?: Repair;
  activity: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  batch.set(docRef(uid, 'salesTransactions', payload.transaction.id), clean(payload.transaction));
  (payload.devices || []).forEach(d => batch.set(docRef(uid, 'inventory', d.id), inventoryDoc(d)));
  if (payload.repair) batch.set(docRef(uid, 'repairs', payload.repair.id), clean(payload.repair));
  payload.activity.forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

// Reverse a completed sale in one atomic commit: return sold devices to unsold,
// increment accessory stock back (via the same atomic increment() as commitSale —
// never a raw absolute write), and flag the transaction as voided (kept for
// audit history, not deleted). Activity is logged in the same batch.
export async function voidSale(uid: string, payload: {
  transactionId: string;
  // Device inventory rows to return to unsold, each carrying the
  // listedPlatforms snapshot (SalesLine.listedPlatforms) taken at sale time so
  // it can be restored — never silently dropped — if the device was flagged
  // listed elsewhere when it sold.
  devices: { id: string; listedPlatforms?: ListingPlatform[] }[];
  accessoryUpdates: { id: string; delta: number }[]; // positive deltas to restock
  // Plus where the refund money came from (domain/pos.ts's refund sources).
  // Optional on the type so nothing forces a source onto a reversal that has
  // none to record — a $0 refund needs no source.
  voided: { voidedAt: number; voidedBy: string; voidedByEmail?: string; refundPaidFrom?: RefundPaidFrom; refundSplits?: RefundSplit[] };
  activity: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  // FIELD MERGES, deliberately NOT routed through inventoryDoc: they touch only
  // the sale fields and never item/model/brand, so the stored modelKey is
  // already correct. Re-keying here would derive a key from this partial
  // object and wipe the real one.
  payload.devices.forEach(d => batch.set(docRef(uid, 'inventory', d.id),
    { soldDate: '', soldTo: '', salePrice: 0, deviceStatus: 'ready', transactionId: '', listedPlatforms: d.listedPlatforms || [] }, { merge: true } as any));
  payload.accessoryUpdates.forEach(a => batch.set(docRef(uid, 'accessories', a.id),
    { quantity: increment(a.delta) }, { merge: true } as any));
  // THROUGH clean(), like the activity write below.
  //
  // `voided` carries four OPTIONAL fields (voidedByEmail, refundPaidFrom,
  // refundSplits) and Firestore rejects `undefined` outright — the whole
  // commit fails with "Unsupported field value: undefined". It is not
  // hypothetical: singleRefundSource (domain/pos.ts) returns undefined
  // whenever a refund is split across two sources or is $0, and a $0 refund
  // needing no source is exactly what the payload type documents.
  batch.set(docRef(uid, 'salesTransactions', payload.transactionId),
    clean({ status: 'voided', ...payload.voided }), { merge: true } as any);
  payload.activity.forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

// Process a return in one atomic commit (the after-the-void-window counterpart
// to voidSale): restock accessories via the same atomic increment(), set each
// returned device to its chosen disposition — resellable ('ready') or
// not-for-resale ('returned') — clearing its sale fields either way, and flag the
// transaction 'returned' with the refund + restocking fee (kept for history).
export async function returnSale(uid: string, payload: {
  transactionId: string;
  // Devices going back to sellable stock / pulled from sale, each carrying the
  // listedPlatforms snapshot taken at sale time (see voidSale) so it's restored
  // rather than silently dropped either way.
  resellDevices: { id: string; listedPlatforms?: ListingPlatform[] }[];
  defectiveDevices: { id: string; listedPlatforms?: ListingPlatform[] }[];
  accessoryUpdates: { id: string; delta: number }[]; // positive deltas to restock
  returned: { returnedAt: number; returnedBy: string; returnedByEmail?: string; restockingFee?: number; refundAmount: number; refundPaidFrom?: RefundPaidFrom; refundSplits?: RefundSplit[] };
  activity: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  // Field merges, like voidSale above — see the note there on why these are not
  // re-keyed.
  payload.resellDevices.forEach(d => batch.set(docRef(uid, 'inventory', d.id),
    { soldDate: '', soldTo: '', salePrice: 0, deviceStatus: 'ready', transactionId: '', listedPlatforms: d.listedPlatforms || [] }, { merge: true } as any));
  payload.defectiveDevices.forEach(d => batch.set(docRef(uid, 'inventory', d.id),
    { soldDate: '', soldTo: '', salePrice: 0, deviceStatus: 'returned', transactionId: '', listedPlatforms: d.listedPlatforms || [] }, { merge: true } as any));
  payload.accessoryUpdates.forEach(a => batch.set(docRef(uid, 'accessories', a.id),
    { quantity: increment(a.delta) }, { merge: true } as any));
  // THROUGH clean(), for the same reason as voidSale above.
  //
  // THE BUG THIS FIXES: leave the restocking fee blank and `restockingFee`
  // arrives as undefined, Firestore refuses the whole batch, and the owner
  // sees "The return could NOT be saved" — which had nothing to do with their
  // connection. Any value including 0 worked; only blank failed.
  // returnedByEmail, refundPaidFrom and refundSplits are optional on the same
  // payload and fail identically.
  batch.set(docRef(uid, 'salesTransactions', payload.transactionId),
    clean({ status: 'returned', ...payload.returned }), { merge: true } as any);
  payload.activity.forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

// Record a device buyer settlement in one atomic commit: save the settlement record
// AND flag every drop-off it covers 'settled', in the same batch — never as a
// separate, untracked follow-up write. Without this, settleableDropOffs
// (domain/dropoffs.ts) never sees these drop-offs leave 'accepted'/'paidout',
// so the exact same batch of devices stays eligible for a second settlement
// and the device buyer risks getting paid twice for it.
export async function settleDeviceBuyer(uid: string, payload: { settlement: Settlement; dropOffIds: string[] }) {
  const batch = writeBatch(db);
  batch.set(docRef(uid, 'settlements', payload.settlement.id), clean(payload.settlement));
  payload.dropOffIds.forEach(id => batch.set(docRef(uid, 'dropOffs', id),
    { status: 'settled', settlementId: payload.settlement.id }, { merge: true } as any));
  await batch.commit();
}

// Seed sample devices/accessories into Firestore (demo option, not auto-loaded).
export async function seedSampleData(uid: string, items: InventoryItem[]) {
  const batch = writeBatch(db);
  items.forEach(i => {
    batch.set(docRef(uid, collectionFor(i), i.id), clean(i));
  });
  await batch.commit();
}

// One-time migration from the legacy single encrypted blob into collections.
export async function migrateLegacyIfNeeded(uid: string, legacy: {
  // `runners` (not `deviceBuyers`): the legacy blob's stored field name, kept
  // verbatim — see the COLLECTIONS note above. The concept is "device buyer".
  inventory?: InventoryItem[]; runners?: DeviceBuyer[]; dropOffs?: DropOff[];
  settlements?: Settlement[]; notes?: Note[]; tasks?: Task[]; skuCounters?: Record<string, number>;
}): Promise<boolean> {
  const existing = await getDocs(colRef(uid, 'inventory'));
  const existingAcc = await getDocs(colRef(uid, 'accessories'));
  if (!existing.empty || !existingAcc.empty) return false; // already migrated
  const inv = legacy.inventory || [];
  if (inv.length === 0 && !(legacy.runners?.length)) return false;
  const batch = writeBatch(db);
  inv.forEach(i => {
    batch.set(docRef(uid, collectionFor(i), i.id), clean(i));
  });
  (legacy.runners || []).forEach(r => batch.set(docRef(uid, 'runners', r.id), clean(r)));
  (legacy.dropOffs || []).forEach(d => batch.set(docRef(uid, 'dropOffs', d.id), clean(d)));
  (legacy.settlements || []).forEach(s => batch.set(docRef(uid, 'settlements', s.id), clean(s)));
  batch.set(metaRef(uid), clean({ notes: legacy.notes || [], tasks: legacy.tasks || [], skuCounters: legacy.skuCounters || {} }), { merge: true });
  await batch.commit();
  return true;
}

/* ------------------------------- Time clock ------------------------------- */

// Shifts and pay-period sign-offs live under the workspace like any other shop
// data (generic saveItem/deleteItem). Thin named wrappers keep the App handlers
// readable and the collection names in one place.
// Owner-only staff shoutout/notes log (see domain/staffNotes.ts + services/rbac.ts's
// staffNotes.manage). Same generic saveItem/deleteItem path as every other
// collection — access is enforced by firestore.rules, not by this file.
export const saveStaffNote = (uid: string, n: StaffNote) => saveItem(uid, 'staffNotes', n);
export const deleteStaffNote = (uid: string, id: string) => deleteItem(uid, 'staffNotes', id);

// Expense ledger (domain/expenses.ts) — general business expenses, any
// payment method. Access gated to payroll.manage tier by firestore.rules,
// same as payPeriods.
export const saveExpense = (uid: string, e: Expense) => saveItem(uid, 'expenses', e);
export const deleteExpense = (uid: string, id: string) => deleteItem(uid, 'expenses', id);
export const saveRecurringExpense = (uid: string, r: RecurringExpense) => saveItem(uid, 'recurringExpenses', r);

/**
 * A RECEIPT DOCUMENT. The archive, which exists with no expense attached.
 *
 * Nothing here writes an expense. Creating one from a receipt goes through the
 * existing saveExpense above, from the review screen, after an explicit tap —
 * there is deliberately no combined "file and post" write.
 */
export const saveReceipt = (uid: string, r: Receipt) => saveItem(uid, 'receipts', r);
/** Owner-only, and the caller removes the stored objects too (receiptUpload.ts). */
export const deleteReceipt = (uid: string, id: string) => deleteItem(uid, 'receipts', id);
export const deleteRecurringExpense = (uid: string, id: string) => deleteItem(uid, 'recurringExpenses', id);

export const saveTimeEntry = (uid: string, e: TimeEntry) => saveItem(uid, 'timeEntries', e);
// The punch roster the kiosk reads. Read-only from the client — the ONLY
// writer is the syncKioskStaff Admin-SDK trigger (functions/src/kioskStaff.ts),
// and firestore.rules denies every client write to it.
/**
 * How far back the door iPad may read timeEntries.
 *
 * THE PROBLEM THIS FIXES: the kiosk could read the WHOLE timeEntries
 * collection, so a tablet sitting unattended by the front door cached months
 * of everyone's hours. The punch screen only needs to know who is currently on
 * shift or on a break.
 *
 * FOUR DAYS, NOT TWO — AND THAT SPAN IS THE POINT. It has to cover a shift
 * left open on Friday by somebody who does not come back until Monday. At 48
 * hours that shift fell outside the window, so the punch screen could not see
 * it, offered "Clock in", and the person ended up with two open entries —
 * exactly the tangle the missed-clock-out handling exists to prevent. Four
 * days covers a weekend and a long weekend (Friday morning to Tuesday morning
 * is 96 hours) while keeping the read bounded to days rather than months.
 *
 * A shift left open longer than this is still invisible here. That is
 * accepted: by then it is a payroll correction the owner makes on a real
 * screen, not something the door iPad should be reasoning about.
 *
 * Kept slightly narrower than the rules' window so a clock-skewed device
 * doesn't sit exactly on the boundary and get its whole query denied.
 */
export const KIOSK_TIME_ENTRY_WINDOW_MS = 96 * 60 * 60 * 1000;
/** Matching page cap — firestore.rules requires a kiosk list to carry one. */
export const KIOSK_TIME_ENTRY_LIMIT = 200;

/** The bounded timeEntries read a kiosk is allowed to make. */
export const subscribeKioskTimeEntries = (
  uid: string, now: number, cb: (rows: TimeEntry[]) => void, onError: (e: Error) => void,
) => subscribeCollection<TimeEntry>(uid, 'timeEntries', cb, onError, {
  orderByField: 'clockIn',
  limitTo: KIOSK_TIME_ENTRY_LIMIT,
  since: { field: 'clockIn', value: now - KIOSK_TIME_ENTRY_WINDOW_MS },
});

export const subscribeKioskStaff = (
  uid: string, cb: (rows: KioskStaff[]) => void, onError: (e: Error) => void,
) => subscribeCollection<KioskStaff>(uid, 'kioskStaff', cb, onError);
export const deleteTimeEntry = (uid: string, id: string) => deleteItem(uid, 'timeEntries', id);
export const savePayPeriodPaid = (uid: string, p: PayPeriodPaid) => saveItem(uid, 'payPeriods', p);
export const savePayPeriodApproval = (uid: string, a: PayPeriodApproval) => saveItem(uid, 'payPeriodApprovals', a);
// Staff bonuses (domain/bonuses.ts). Owner-only write, payroll-tier-or-your-own
// read — enforced in firestore.rules' staffBonuses block, not just in the UI.
export const saveStaffBonus = (uid: string, b: StaffBonus) => saveItem(uid, 'staffBonuses', b);
export const deleteStaffBonus = (uid: string, id: string) => deleteItem(uid, 'staffBonuses', id);
export const deletePayPeriodApproval = (uid: string, id: string) => deleteItem(uid, 'payPeriodApprovals', id);
/**
 * The ONE write path for a day's cash drawer, run as a Firestore transaction.
 *
 * WHAT THIS REPLACES, AND WHY. The drawer was written with `saveItem` →
 * `setDoc` with NO merge, from a whole document that App.tsx assembled out of
 * its local `cashReconciliations` React state. Every write was therefore a
 * full-document overwrite from a possibly-stale snapshot. Two terminals (the
 * POS tablet and the back-office desktop), or a single one flushing writes it
 * had queued while offline, would each rebuild the document from a snapshot
 * taken before the other's change — and the later write simply won. The
 * other's cash entries, count and `openedAt` were gone, which is what a
 * drawer "randomly closing" looks like from the counter.
 *
 * Reading the current document INSIDE the transaction and merging onto that
 * (domain/reports.ts's mergeDrawerRecord) makes the write a merge in fact and
 * not just in name. On contention Firestore re-runs this whole callback
 * against the newer document, so the merge is recomputed rather than replayed.
 *
 * `appends` carries movement entries to ADD; they are appended to the
 * SERVER's arrays. Passing `patch.cashOut = [...localCopy, entry]` would
 * re-assert the whole list from a snapshot and silently drop whatever another
 * terminal appended in between — the same lost update, one level down.
 *
 * The write is still a full `set` (not a field merge) so that explicitly
 * clearing a field — openDrawerPatch setting reconciledAt/countedCash to
 * undefined to reopen a day — keeps working. It is safe here precisely
 * because the document being written was just built from the server's own
 * current copy.
 *
 * Returns the stored record plus what the write did to the day's open/closed
 * state, so the caller can audit it (see domain/reports.ts's drawerStateChange).
 */
export async function commitCashReconciliation(uid: string, input: {
  date: string;
  /**
   * The document id — `{date}__{locationId}`, resolved by the caller through
   * domain/drawerKey.ts's drawerIdFor. ONE DRAWER PER STORE PER DAY: keying
   * this on the bare date is what let two stores overwrite each other's till
   * on the same day, and it is why the id is now passed in rather than built
   * from `date` here.
   */
  id: string;
  /** The store this drawer belongs to; '' with no store list configured. */
  locationId?: string;
  patch?: Partial<CashReconciliation>;
  appends?: DrawerAppends;
  cashSales: number;
  carry: DrawerCarryOver | null;
  actor: { id: string; email: string };
}): Promise<DrawerWriteResult> {
  const ref = docRef(uid, 'cashReconciliations', input.id);

  // Offline is known up front — don't start a transaction that is certain to
  // reject, just queue the merge write the offline cache can actually hold.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return queueDrawerMergeWrite(ref, input, 'offline');
  }

  try {
    return await runDrawerTransaction(ref, input);
  } catch (e) {
    // A transaction that failed because the connection went away mid-flight
    // gets the same treatment as being offline from the start. Anything else
    // (permissions, a rules rejection, a genuine bug) is a real failure and
    // must reach the caller so the user is told.
    if (!isConnectivityError(e)) throw e;
    return queueDrawerMergeWrite(ref, input, 'reconnect-pending');
  }
}

/** Firestore error codes that mean "no server right now", not "no". */
const isConnectivityError = (e: unknown): boolean => {
  const code = (e as { code?: string } | undefined)?.code || '';
  return code === 'unavailable' || code === 'failed-precondition' || code === 'deadline-exceeded';
};

export interface DrawerWriteResult {
  record: CashReconciliation;
  change: DrawerStateChange;
  existed: boolean;
  /**
   * 'committed' — written and confirmed by the server.
   * 'queued'    — accepted by the offline cache; it will sync on reconnect.
   *
   * Callers use this to say "saved" vs "saved — will sync when you're back
   * online", and never to claim a write landed when it only queued.
   */
  outcome: 'committed' | 'queued';
}

/**
 * The offline path: a FIELD MERGE the persistent cache will queue, built by
 * the pure domain/reports.ts's buildDrawerMergeWrite.
 *
 * The returned `record` is this client's best local merge — it is what the
 * document will look like once the queued write lands, not something the
 * server has confirmed. `outcome: 'queued'` says so.
 *
 * NOTE the deliberate asymmetry with the transaction: this write does not
 * store expectedCash/variance, because it cannot see the merged result. Reads
 * derive those (recomputedExpectedCash) and the next online transaction
 * rewrites them.
 *
 * IT CANNOT LAND ON ANOTHER STORE'S DRAWER. `ref` is built from the
 * store-specific document id above, before the queue is involved, so the
 * document a queued write targets is fixed at the moment it is made and does
 * not depend on anything about the device when it finally syncs — a terminal
 * that queues a cash-out in Brampton and reconnects in Mississauga still
 * writes Brampton's day. The `locationId` field rides along in the same merge
 * payload, so the queued write is attributable the moment it lands.
 */
async function queueDrawerMergeWrite(
  ref: ReturnType<typeof docRef>,
  input: Parameters<typeof commitCashReconciliation>[1],
  reason: 'offline' | 'reconnect-pending',
): Promise<DrawerWriteResult> {
  const write = buildDrawerMergeWrite(input);
  const payload: Record<string, unknown> = { ...clean(write.set) };
  for (const key of write.clear) payload[key] = deleteField();
  for (const [key, entries] of Object.entries(write.union)) {
    if (entries?.length) payload[key] = arrayUnion(...entries.map(clean));
  }
  // Not awaited for completion — while offline this promise only settles on
  // reconnect, and the cache has already accepted the write. Awaiting it
  // would hang the caller for the length of the outage.
  setDoc(ref, payload, { merge: true })
    .catch(e => console.error('[drawer] queued merge write failed on sync', input.id, e));
  console.warn('[drawer] queued a merge write instead of a transaction', { drawer: input.id, reason });
  return {
    record: mergeDrawerRecord({ ...input, existing: undefined }),
    change: { openedSet: false, openedCleared: false, reconciledSet: false, reconciledCleared: false, losesOpenedAt: false },
    existed: false,
    outcome: 'queued',
  };
}

function runDrawerTransaction(
  ref: ReturnType<typeof docRef>,
  input: Parameters<typeof commitCashReconciliation>[1],
): Promise<DrawerWriteResult> {
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const existing = snap.exists()
      ? ({ ...(snap.data() as any), id: snap.id } as CashReconciliation)
      : undefined;
    const record = mergeDrawerRecord({ ...input, existing });
    const change = drawerStateChange(existing, record);
    // Loud, and on purpose: this is the exact shape of the bug above. If a
    // write ever removes an `openedAt` that was there, the console says which
    // day and what was sent, so the next "the drawer closed by itself" report
    // can be traced instead of guessed at.
    if (change.losesOpenedAt) {
      console.warn('[drawer] write removes openedAt', {
        drawer: input.id, date: input.date, hadOpenedAt: existing?.openedAt,
        patchKeys: Object.keys(input.patch || {}), by: input.actor.email,
      });
    }
    tx.set(ref, clean(record));
    return { record, change, existed: !!existing, outcome: 'committed' as const };
  });
}
/* ---------------- Moving stock between stores (multi-store stage 4) -------- */

/**
 * ONE BATCH PER ACT, and that is the whole point of these three functions.
 *
 * A device marked in transit without the record that says where it is going is
 * a device nobody can chase; a record saying "in transit" with the devices
 * still on the shelf is a phantom. Each act writes the transfer and every
 * device it touches in a SINGLE atomic commit, so the two can never disagree.
 *
 * NOT TRANSACTIONS, deliberately — a batch is queued by the offline cache and
 * a transaction is not (the PR #197 reasoning that the drawer writes rest on).
 * A transfer sent with the wifi down still lands on reconnect.
 *
 * NO MONEY MOVES HERE. There is no transaction, no expense and no drawer
 * entry in any of these, and nothing touches salePrice, soldDate, purchaseCost
 * or repairCost. A transfer is not a sale and not a purchase.
 */
export async function commitTransferSend(uid: string, payload: {
  transfer: InventoryTransfer;
  /** The devices, already patched by domain/transfers.ts's applySend. */
  items: InventoryItem[];
  activity?: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  batch.set(docRef(uid, 'transfers', payload.transfer.id), clean(payload.transfer));
  payload.items.forEach(i => batch.set(docRef(uid, 'inventory', i.id), inventoryDoc(i)));
  (payload.activity || []).forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

/**
 * RECEIVING. The devices' `locationId` moves here and nowhere else — this is
 * the moment the destination store starts owning the eventual profit, with the
 * purchase cost that travelled with the device untouched.
 */
export async function commitTransferReceive(uid: string, payload: {
  transfer: InventoryTransfer;
  /** Already patched by applyReceive — new locationId, no transit pointer. */
  items: InventoryItem[];
  activity?: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  batch.set(docRef(uid, 'transfers', payload.transfer.id), clean(payload.transfer));
  payload.items.forEach(i => batch.set(docRef(uid, 'inventory', i.id), inventoryDoc(i)));
  (payload.activity || []).forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

/**
 * CANCELLING. The devices are exactly as they were — `locationId` never moved
 * on dispatch, so there is nothing to put back beyond clearing the pointer.
 *
 * The transfer record is KEPT, not deleted: a cancel five days after a send is
 * something somebody should be able to see.
 */
export async function commitTransferCancel(uid: string, payload: {
  transfer: InventoryTransfer;
  /** Already patched by applyCancel. */
  items: InventoryItem[];
  activity?: ActivityEntry[];
}) {
  const batch = writeBatch(db);
  batch.set(docRef(uid, 'transfers', payload.transfer.id), clean(payload.transfer));
  payload.items.forEach(i => batch.set(docRef(uid, 'inventory', i.id), inventoryDoc(i)));
  (payload.activity || []).forEach(a => batch.set(docRef(uid, 'activityLog', a.id), clean(a)));
  await batch.commit();
}

export const deletePayPeriodPaid = (uid: string, id: string) => deleteItem(uid, 'payPeriods', id);

/* ------------------------- Users / roles (top-level) ------------------------- */

const userRef = (uid: string) => doc(db, 'users', uid);
const inviteRef = (email: string) => doc(db, 'workspaceInvites', email.toLowerCase());

export const getUserDoc = async (uid: string): Promise<AppUser | null> => {
  const s = await getDoc(userRef(uid));
  return s.exists() ? ({ ...(s.data() as any), id: s.id }) : null;
};
export const setUserDoc = (u: AppUser) => setDoc(userRef(u.id), clean(u));
export const updateUserDoc = (uid: string, patch: Partial<AppUser>) => setDoc(userRef(uid), clean(patch), { merge: true });

export function subscribeWorkspaceUsers(wsId: string, cb: (u: AppUser[]) => void, onError: (e: Error) => void) {
  return onSnapshot(query(collection(db, 'users'), where('workspaceId', '==', wsId)),
    snap => cb(snap.docs.map(d => ({ ...(d.data() as any), id: d.id })) as AppUser[]), onError);
}

export const getInvite = async (email: string): Promise<WorkspaceInvite | null> => {
  const s = await getDoc(inviteRef(email));
  return s.exists() ? ({ ...(s.data() as any), id: s.id }) : null;
};
export const setInvite = (inv: WorkspaceInvite) => setDoc(inviteRef(inv.email), clean(inv));
export const deleteInvite = (email: string) => deleteDoc(inviteRef(email));
export function subscribeInvites(wsId: string, cb: (i: WorkspaceInvite[]) => void, onError: (e: Error) => void) {
  return onSnapshot(query(collection(db, 'workspaceInvites'), where('workspaceId', '==', wsId)),
    snap => cb(snap.docs.map(d => ({ ...(d.data() as any), id: d.id })) as WorkspaceInvite[]), onError);
}

/* --------------------------------- Audit ---------------------------------- */

export const logAudit = (wsId: string, entry: AuditEntry) =>
  setDoc(docRef(wsId, 'auditLogs', entry.id), clean(entry));

/* -------------------------------- Backups --------------------------------- */

// Read every collection for a workspace into one object (for JSON/CSV export).
export async function exportWorkspaceData(wsId: string): Promise<Record<string, any[]>> {
  const out: Record<string, any[]> = {};
  for (const name of COLLECTIONS) {
    const snap = await getDocs(colRef(wsId, name));
    out[name] = snap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
  }
  const usersSnap = await getDocs(query(collection(db, 'users'), where('workspaceId', '==', wsId)));
  out['users'] = usersSnap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
  const metaSnap = await getDoc(metaRef(wsId));
  out['meta'] = metaSnap.exists() ? [{ id: 'app', ...(metaSnap.data() as any) }] : [];
  return out;
}

export const recordBackup = (wsId: string, ts: number) => setDoc(metaRef(wsId), clean({ lastBackup: ts }), { merge: true });

/**
 * RE-INDEX EXISTING STOCK FOR COUNTING.
 *
 * `modelKey` is stamped on every save from now on, but rows written before it
 * existed have none — and a count that matches on the key omits them SILENTLY.
 * An undercount presented as a total is worse than a refusal, because the owner
 * would restock on it, so two things cover the gap: the assistant reports how
 * many devices are unkeyed every time it gives a count
 * (functions/src/ai/context.ts's coverageFor), and this closes it.
 *
 * IT CANNOT SILENTLY SKIP A ROW:
 *
 *   • It walks EVERY device document, ordered by id, in pages — not a query
 *     filtered on the field being added, which would be circular.
 *   • It is RESUMABLE and idempotent: `after` carries the last id written, and
 *     re-running stamps the same keys to the same values.
 *   • It returns `scanned`, `written` and `unkeyable` separately. A row that
 *     genuinely has nothing to key on (no model, no item) is counted as
 *     UNKEYABLE and reported, never quietly treated as done.
 *   • It stops at `maxDocs` and hands back a cursor rather than running until
 *     a timeout and leaving the caller unsure how far it got.
 *
 * Writes through the same `inventoryDoc` as every other inventory save, so a
 * backfilled key and a freshly-saved one cannot differ.
 */
export interface ReindexProgress {
  scanned: number;
  written: number;
  /** Devices with nothing to build a key from. Reported, not hidden. */
  unkeyable: number;
  /** Pass back as `after` to continue; absent when the walk is complete. */
  nextAfter?: string;
  done: boolean;
}

export async function reindexModelKeys(
  uid: string,
  opts: { after?: string; maxDocs?: number } = {},
): Promise<ReindexProgress> {
  const pageSize = 300;
  const maxDocs = Math.max(1, opts.maxDocs ?? 1200);
  let scanned = 0;
  let written = 0;
  let unkeyable = 0;
  let cursor = opts.after;

  while (scanned < maxDocs) {
    const parts: any[] = [orderBy('__name__'), limit(Math.min(pageSize, maxDocs - scanned))];
    if (cursor) parts.push(startAfter(cursor));
    const snap = await getDocs(query(colRef(uid, 'inventory'), ...parts));
    if (snap.empty) return { scanned, written, unkeyable, done: true };

    const batch = writeBatch(db);
    let inBatch = 0;
    for (const d of snap.docs) {
      scanned++;
      cursor = d.id;
      const row: Record<string, any> = { id: d.id, ...(d.data() as Record<string, any>) };
      const key = modelKeyOf(row as any);
      if (!key) { unkeyable++; continue; }
      if (row.modelKey === key) continue;      // already correct — no write
      batch.set(docRef(uid, 'inventory', d.id), { modelKey: key }, { merge: true } as any);
      inBatch++;
      written++;
    }
    if (inBatch > 0) await batch.commit();
    // A short page means the collection ended.
    if (snap.docs.length < Math.min(pageSize, maxDocs)) {
      return { scanned, written, unkeyable, done: true };
    }
  }
  return { scanned, written, unkeyable, nextAfter: cursor, done: false };
}

/* ---------------- Locations (multi-store, stage 1) ---------------- */

export const saveLocation = (uid: string, l: Location) => saveItem(uid, 'locations', l);
/**
 * There is deliberately NO deleteLocation.
 *
 * A deleted location orphans every device, sale, repair and shift pointing at
 * it, with no way left to say where any of it happened. Deactivating
 * (domain/locations.ts's deactivateLocation) hides it from pickers and leaves
 * all of that intact and readable — and firestore.rules refuses a delete on
 * this collection outright, so the absence of a function here is not the only
 * thing enforcing it.
 */

/**
 * ASSIGN EXISTING RECORDS TO A LOCATION. ONE COLLECTION PER CALL.
 *
 * The largest single data change this app has made: every device, sale,
 * repair, drop-off, settlement, shift and drawer record in the workspace. It
 * follows `reindexModelKeys` above rather than inventing a second migration
 * style — paged on `orderBy('__name__')` with `startAfter`, a cursor handed
 * back as `nextAfter`, resumable, and counts reported separately.
 *
 * FOUR PROPERTIES, each load-bearing:
 *
 *   IT NEVER GUESSES. Only a row with NO `locationId` is touched. A row that
 *   already has one is counted as `skipped` and left alone — always, including
 *   on a resumed run. Stage 4's transfers will set this field deliberately,
 *   and a migration that overwrote their work would move stock between stores
 *   in the books.
 *
 *   IT IS IDEMPOTENT. A second run writes nothing, because by then every row
 *   has a location and every row is skipped. Same discipline as
 *   reindexModelKeys skipping a row whose modelKey already matches.
 *
 *   IT IS RESUMABLE. It will not finish in one call across every collection,
 *   so it stops at `maxDocs` and hands back the cursor rather than running to
 *   a timeout and leaving the caller unsure how far it got.
 *
 *   IT REPORTS, PER COLLECTION, what it scanned, wrote and skipped — so the
 *   owner can see it actually finished instead of trusting a spinner.
 *
 * ONE COLLECTION PER CALL because a single cursor cannot span collections:
 * document ids are only ordered within one. The caller loops.
 */
export interface LocationBackfillProgress {
  collection: LocationTaggedCollection;
  scanned: number;
  written: number;
  /** Already had a location. Never overwritten. */
  skipped: number;
  /** Pass back as `after` to continue; absent when the collection is done. */
  nextAfter?: string;
  done: boolean;
}

export async function backfillLocationIds(
  uid: string,
  locationId: string,
  opts: { collection: LocationTaggedCollection; after?: string; maxDocs?: number },
): Promise<LocationBackfillProgress> {
  const collection = opts.collection;
  if (!locationId) throw new Error('A location is required to backfill to.');
  const pageSize = 300;
  const maxDocs = Math.max(1, opts.maxDocs ?? 1200);
  let scanned = 0;
  let written = 0;
  let skipped = 0;
  let cursor = opts.after;

  while (scanned < maxDocs) {
    const take = Math.min(pageSize, maxDocs - scanned);
    const parts: any[] = [orderBy('__name__'), limit(take)];
    if (cursor) parts.push(startAfter(cursor));
    const snap = await getDocs(query(colRef(uid, collection as CollName), ...parts));
    if (snap.empty) return { collection, scanned, written, skipped, done: true };

    const batch = writeBatch(db);
    let inBatch = 0;
    for (const d of snap.docs) {
      scanned++;
      cursor = d.id;
      const row = d.data() as Record<string, unknown>;
      // THE ONE CONDITION. A row that already carries a location — set by a
      // previous run, by stage 4's transfers, or by hand — is never touched.
      if (typeof row.locationId === 'string' && row.locationId) { skipped++; continue; }
      // A field merge, so nothing else on the record can be disturbed by a
      // migration whose only job is to add one field.
      batch.set(docRef(uid, collection as CollName, d.id), { locationId }, { merge: true } as any);
      inBatch++;
      written++;
    }
    if (inBatch > 0) await batch.commit();
    // A short page means the collection ended.
    if (snap.docs.length < take) {
      return { collection, scanned, written, skipped, done: true };
    }
  }
  return { collection, scanned, written, skipped, nextAfter: cursor, done: false };
}
