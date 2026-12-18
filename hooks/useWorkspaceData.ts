import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { User, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import {
  InventoryItem, Note, Task, DeviceBuyer, DropOff, Settlement, Customer, SalesTransaction,
  ActivityEntry, AppUser, WorkspaceInvite, AuditEntry, Repair, RepairBatch, PcBuild, TimeEntry, PayPeriodPaid, PayPeriodApproval, CashReconciliation, StaffNote,
  Expense, RecurringExpense, StaffBonus, KioskStaff, Receipt, Location, InventoryTransfer, InterStoreTransfer, Offer,
} from '../types';
import { decryptData } from '../services/security';
import { AppSettings, mergeSettings } from '../domain/settings';
import { auth, db } from '../services/firebase';
import { onAuthChange } from '../services/auth';
import { withResolvedBuyerId } from '../domain/dropoffs';
import { ShopifyOrderAlert } from '../domain/alerts';
import {
  DbError, dbErrorFor, deferredCollectionsFor, failureAction, isCoreCollection,
} from '../domain/subscriptionAccess';
import {
  subscribeCollection, subscribeKioskTimeEntries, subscribeMeta, migrateLegacyIfNeeded,
  getUserDoc, setUserDoc, updateUserDoc, subscribeWorkspaceUsers, getInvite, deleteInvite,
  subscribeInvites,
} from '../services/firestoreDb';

/**
 * The workspace data layer.
 *
 * Owns everything that used to live inline in App.tsx: the Firebase auth
 * listener, first-login role/workspace resolution, the one-time legacy-blob
 * migration, and all real-time Firestore subscriptions for the shared shop
 * data. App.tsx consumes this hook and stays focused on view state, write
 * handlers and rendering.
 *
 * Behavior is intentionally identical to the previous inline implementation —
 * this is a mechanical extraction, not a rewrite.
 */
// Bounded fetch sizes for the unbounded logs (server-side orderBy ts desc + limit).
const ACTIVITY_LIMIT = 100;   // recent activity feed (Notifications menu)
const AUDIT_PAGE = 500;       // audit log initial page; "load older" widens it

export function useWorkspaceData() {
  // --- AUTH STATE ---
  const [user, setUser] = useState<User | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Data State — populated live from Firestore collections
  const [devices, setDevices] = useState<InventoryItem[]>([]);
  const [accessories, setAccessories] = useState<InventoryItem[]>([]);
  const data = useMemo(() => [...devices, ...accessories], [devices, accessories]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [deviceBuyers, setDeviceBuyers] = useState<DeviceBuyer[]>([]);
  const [dropOffs, setDropOffs] = useState<DropOff[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  // HAS the settlements listener actually delivered a snapshot yet?
  //
  // `settlements` starts as [] and stays [] until the deferred subscription
  // arrives, so an empty array on its own cannot tell "the shop has settled
  // nobody" from "we don't know yet". Any surface that folds settlement fees
  // into a profit figure needs that difference: showing a total that is short
  // by the day's fee income, with nothing to say so, is the bug the Dashboard
  // cards had. Refused (a role that may not read it) leaves this false, which
  // is the honest answer there too.
  const [settlementsLoaded, setSettlementsLoaded] = useState(false);
  // The receipt archive (domain/receipt.ts). Owner/manager, like expenses.
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  // The shop's stores (domain/locations.ts). Empty until an owner seeds them,
  // and nothing branches on it in stage 1.
  const [locations, setLocations] = useState<Location[]>([]);
  // Stock moving between stores (multi-store stage 4). Empty in a single-store
  // workspace, and empty until somebody sends something.
  const [transfers, setTransfers] = useState<InventoryTransfer[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [interStoreTransfers, setInterStoreTransfers] = useState<InterStoreTransfer[]>([]);
  // Website orders that arrived with nothing on the shelf to fill them
  // (functions/src/shopifyOrders.ts). Empty in every workspace that has not
  // turned the Shopify integration on, which is all of them until somebody
  // does.
  const [shopifyOrderAlerts, setShopifyOrderAlerts] = useState<ShopifyOrderAlert[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [salesTransactions, setSalesTransactions] = useState<SalesTransaction[]>([]);
  const [repairs, setRepairs] = useState<Repair[]>([]);
  const [repairBatches, setRepairBatches] = useState<RepairBatch[]>([]);
  const [pcBuilds, setPcBuilds] = useState<PcBuild[]>([]);
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [payPeriods, setPayPeriods] = useState<PayPeriodPaid[]>([]);
  const [payPeriodApprovals, setPayPeriodApprovals] = useState<PayPeriodApproval[]>([]);
  // Staff bonuses (domain/bonuses.ts). firestore.rules restricts reads to the
  // payroll tier plus the person a bonus belongs to, so an employee's
  // subscription simply returns their own — the visibility rule is enforced
  // server-side, not only filtered in the view.
  const [staffBonuses, setStaffBonuses] = useState<StaffBonus[]>([]);
  // The kiosk punch roster (name + punch-PIN hash only — see types.ts's
  // KioskStaff). firestore.rules restricts reads to the kiosk device and the
  // payroll tier, so an employee's subscription simply comes back empty.
  const [kioskStaff, setKioskStaff] = useState<KioskStaff[]>([]);
  const [cashReconciliations, setCashReconciliations] = useState<CashReconciliation[]>([]);
  const [staffNotes, setStaffNotes] = useState<StaffNote[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpense[]>([]);
  const [skuCounters, setSkuCounters] = useState<Record<string, number>>({});
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
  const [lastBackup, setLastBackup] = useState<number | undefined>(undefined);
  const [settings, setSettings] = useState<AppSettings>(() => mergeSettings());

  // Users / roles
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [roleLoading, setRoleLoading] = useState(true);
  const [workspaceUsers, setWorkspaceUsers] = useState<AppUser[]>([]);
  const [invites, setInvites] = useState<WorkspaceInvite[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const workspaceId = appUser?.workspaceId;

  // Firestore connection state
  const [dbLoading, setDbLoading] = useState(true);
  const [dbError, setDbError] = useState<DbError | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);
  // Collections whose subscription was REFUSED but which the app can run
  // without. Their sections say so inline instead of the whole app going down.
  const [refusedCollections, setRefusedCollections] = useState<string[]>([]);
  // Deferred collections: time entries, pay periods, drop-offs and settlements
  // are read only by the Time Clock, Reports and Drop-off views (and the write
  // handlers those views invoke) — never by the Dashboard or everyday pages. So
  // they don't subscribe on login; App flips this on the first visit to one of
  // those views, and it stays on afterwards (no tear-down, no re-fetch churn).
  const [extendedEnabled, setExtendedEnabled] = useState(false);
  // Cash reconciliations are separate because the register cash drawer lives on
  // the POS/Quick Sale screen (not just Reports) — the drawer summary and the
  // open/log/reconcile write path all need this live. App enables it for anyone
  // who can handle cash (cash.log) the moment they're on POS, and on Reports.
  // Kept out of the heavier extended bucket so POS doesn't pull payroll data.
  const [cashEnabled, setCashEnabled] = useState(false);
  // Audit log is unbounded over the shop's lifetime, so it's fetched newest-first
  // in bounded pages (server-side limit) with a load-older control, rather than
  // downloaded in full on every session.
  const [auditLimit, setAuditLimit] = useState(AUDIT_PAGE);

  // Refs for latest snapshots (used to diff array-based updates + SKU gen)
  const deviceBuyersRef = useRef<DeviceBuyer[]>([]);
  const dropOffsRef = useRef<DropOff[]>([]);
  const settlementsRef = useRef<Settlement[]>([]);
  const customersRef = useRef<Customer[]>([]);
  const salesTransactionsRef = useRef<SalesTransaction[]>([]);
  const repairsRef = useRef<Repair[]>([]);
  const repairBatchesRef = useRef<RepairBatch[]>([]);
  const skuRef = useRef<Record<string, number>>({});
  const dataRef = useRef<InventoryItem[]>([]);
  useEffect(() => { deviceBuyersRef.current = deviceBuyers; }, [deviceBuyers]);
  useEffect(() => { dropOffsRef.current = dropOffs; }, [dropOffs]);
  useEffect(() => { settlementsRef.current = settlements; }, [settlements]);
  useEffect(() => { customersRef.current = customers; }, [customers]);
  useEffect(() => { salesTransactionsRef.current = salesTransactions; }, [salesTransactions]);
  useEffect(() => { repairsRef.current = repairs; }, [repairs]);
  useEffect(() => { repairBatchesRef.current = repairBatches; }, [repairBatches]);
  useEffect(() => { skuRef.current = skuCounters; }, [skuCounters]);
  useEffect(() => { dataRef.current = data; }, [data]);

  // Firebase Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthChange((u) => {
      setUser(u);
      if (!u) {
        setDevices([]); setAccessories([]); setNotes([]); setTasks([]);
        setDeviceBuyers([]); setDropOffs([]); setSettlements([]); setSettlementsLoaded(false); setCustomers([]);
        setSalesTransactions([]); setRepairs([]); setRepairBatches([]); setTimeEntries([]); setPayPeriods([]); setActivityLog([]); setSkuCounters({});
        setAppUser(null); setWorkspaceUsers([]); setInvites([]); setAuditLogs([]); setStaffNotes([]); setExtendedEnabled(false); setCashEnabled(false);
        setDbLoading(false); setRoleLoading(false);
      }
      setIsLoadingAuth(false);
    });
    return () => unsubscribe();
  }, []);

  // Resolve the signed-in user's role + workspace (create/claim on first login)
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setRoleLoading(true);
    (async () => {
      try {
        let record = await getUserDoc(user.uid);
        if (!record) {
          // First login: claim a pending invite by email, else become owner of a new workspace.
          const invite = user.email ? await getInvite(user.email) : null;
          record = invite
            ? { id: user.uid, email: user.email || '', role: invite.role, workspaceId: invite.workspaceId, disabled: false, lastLogin: Date.now(), createdAt: Date.now() }
            : { id: user.uid, email: user.email || '', role: 'owner', workspaceId: user.uid, disabled: false, lastLogin: Date.now(), createdAt: Date.now() };
          await setUserDoc(record);
          if (invite) await deleteInvite(invite.email).catch(() => {});
        } else {
          updateUserDoc(user.uid, { lastLogin: Date.now() }).catch(() => {});
        }
        if (cancelled) return;
        if (record.disabled) {
          setAuthError('Your account has been disabled. Contact the shop owner.');
          await signOut(auth);
          return;
        }
        setAppUser(record);
      } catch (e: any) {
        if (!cancelled) setDbError(e?.message || 'Failed to load your account');
      } finally {
        if (!cancelled) setRoleLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Firestore real-time subscriptions, keyed on the workspace (shared shop data)
  useEffect(() => {
    if (!user || !appUser || !workspaceId) return;
    const wsId = workspaceId;
    setDbLoading(true); setDbError(null); setRefusedCollections([]);
    // CORE collections — a failure here really does stop the app working, so it
    // is fatal. It is still named for its cause: a permission denial says so
    // rather than sending somebody to check their wifi.
    /**
     * ONE MISSING RULE MUST NOT LOCK THE WHOLE SHOP OUT.
     *
     * Every startup listener used to share a handler that blanked the entire
     * app on any failure. The day PR #209 shipped, every account got "You
     * don't have access to that" until firestore.rules were deployed —
     * because ONE new collection nobody was using yet was refused, and the
     * till, inventory and repairs went with it.
     *
     * Core collections (domain/subscriptionAccess.ts's CORE_COLLECTIONS) are
     * still fatal: without stock or sales there is no app to show. A denial on
     * anything else leaves that section empty, records which one it was so the
     * section can say so itself, and the shop carries on.
     */
    const onErrFor = (coll: string) => (e: Error) => {
      console.error(`Firestore error (${coll}):`, e);
      setDbLoading(false);
      if (failureAction(e, !isCoreCollection(coll)) === 'ignore') {
        setRefusedCollections(prev => (prev.includes(coll) ? prev : [...prev, coll]));
        return;
      }
      setDbError(dbErrorFor(e));
    };
    const onErr = onErrFor('inventory');

    // THE KIOSK SUBSCRIBES TO ALMOST NOTHING, and that is the point.
    //
    // firestore.rules denies a kiosk account read on inventory, sales,
    // customers, repairs, settlements and every other shop collection, so
    // running the normal subscription set below would produce a wall of
    // permission-denied errors and a broken screen — but more importantly,
    // subscribing at all would be asking for data a device by the front door
    // has no business holding. It reads exactly two things: the punch roster
    // and the time entries it needs to know who is already on shift.
    if (appUser.role === 'kiosk') {
      setDbLoading(false);
      const kioskSubs = [
        subscribeCollection<KioskStaff>(wsId, 'kioskStaff', setKioskStaff, onErr),
        // BOUNDED, not the whole collection. The punch screen only needs to
        // know who is currently on shift or on a break, so a tablet left
        // unattended by the door has no business caching months of everyone's
        // hours. firestore.rules requires this bound for a kiosk list, so an
        // unbounded read is denied rather than merely discouraged.
        subscribeKioskTimeEntries(wsId, Date.now(), setTimeEntries, onErr),
      ];
      setWorkspaceUsers([appUser]);
      return () => kioskSubs.forEach(u => u());
    }

    // One-time migration of the legacy encrypted blob (owner's own workspace only).
    if (wsId === user.uid) {
      (async () => {
        try {
          const legacySnap = await getDoc(doc(db, 'user_data', wsId));
          const enc = legacySnap.exists() ? (legacySnap.data() as any).data : null;
          if (enc && user.email) {
            const decrypted = decryptData(enc, user.email);
            await migrateLegacyIfNeeded(wsId, decrypted);
          }
        } catch { /* non-fatal */ }
      })();
    }

    const subs = [
      subscribeCollection<InventoryItem>(wsId, 'inventory', rows => { setDevices(rows); setDbLoading(false); }, onErr),
      subscribeCollection<InventoryItem>(wsId, 'accessories', setAccessories, onErrFor('accessories')),
      subscribeCollection<DeviceBuyer>(wsId, 'runners', setDeviceBuyers, onErrFor('runners')),
      subscribeCollection<Customer>(wsId, 'customers', setCustomers, onErrFor('customers')),
      subscribeCollection<SalesTransaction>(wsId, 'salesTransactions', setSalesTransactions, onErrFor('salesTransactions')),
      subscribeCollection<Repair>(wsId, 'repairs', setRepairs, onErrFor('repairs')),
      subscribeCollection<RepairBatch>(wsId, 'repairBatches', setRepairBatches, onErrFor('repairBatches')),
      subscribeCollection<PcBuild>(wsId, 'pcBuilds', setPcBuilds, onErrFor('pcBuilds')),
      // STORES (domain/locations.ts). Readable by every active member, and
      // OPTIONAL like pcBuilds rather than core: a workspace whose rules have
      // not been deployed yet must not have the till, inventory and repairs
      // blanked over a collection nothing branches on yet. That is the exact
      // mistake PR #209 made (see domain/subscriptionAccess.ts), so this is
      // onErrFor, not onErr.
      subscribeCollection<Location>(wsId, 'locations', setLocations, onErrFor('locations')),
      // STOCK IN TRANSIT between stores (domain/transfers.ts). Core rather
      // than deferred because the inventory screen needs it to say where an
      // in-transit device is going, and OPTIONAL (onErrFor) for the same
      // reason as locations: a workspace whose rules have not been deployed
      // yet must not have its till and inventory blanked over a collection
      // that is empty until somebody moves something.
      subscribeCollection<InventoryTransfer>(wsId, 'transfers', setTransfers, onErrFor('transfers')),
      // WHOLESALE OFFERS (domain/offers.ts). Core rather than deferred because
      // Quick Sale reads them on every cart to flag a device that is out on a
      // quote — the whole point of the record — and OPTIONAL (onErrFor) for
      // the same reason as locations and transfers: a workspace whose rules
      // have not been deployed yet must not have its till and inventory
      // blanked over a collection that is empty until somebody quotes a buyer.
      subscribeCollection<Offer>(wsId, 'offers', setOffers, onErrFor('offers')),
      // CASH CARRIED BETWEEN THE STORES (domain/interStore.ts). Core rather
      // than deferred because it is read beside the drawer count, and the
      // position it settles is wrong by a whole settlement's principal until
      // it arrives. OPTIONAL (onErrFor) like the collections above: a
      // workspace whose rules have not been deployed yet must not have its
      // till blanked over a collection that is empty until the owner carries
      // an envelope between the shops.
      subscribeCollection<InterStoreTransfer>(wsId, 'interStoreTransfers', setInterStoreTransfers,
        onErrFor('interStoreTransfers')),
      // UNFULFILLABLE WEBSITE ORDERS (domain/alerts.ts). Core rather than
      // deferred because it is an alert — the whole point is that somebody
      // standing in the shop sees it within the minute, not that the owner
      // finds it next time they open Settings. OPTIONAL (onErrFor) for the
      // same reason as locations, transfers and offers: a workspace whose
      // rules have not been deployed yet must not have its till and
      // inventory blanked over a collection that is empty unless a sale
      // raced a website order.
      subscribeCollection<ShopifyOrderAlert>(wsId, 'shopifyOrderAlerts', setShopifyOrderAlerts, onErrFor('shopifyOrderAlerts')),
      subscribeCollection<ActivityEntry>(wsId, 'activityLog', rows => setActivityLog(rows.sort((a, b) => b.ts - a.ts)), onErrFor('activityLog'), { orderByField: 'ts', limitTo: ACTIVITY_LIMIT }),
      subscribeMeta(wsId, m => { setNotes(m.notes || []); setTasks(m.tasks || []); setSkuCounters(m.skuCounters || {}); setLastBackup(m.lastBackup); setSettings(mergeSettings(m.settings)); }, onErrFor('meta')),
    ];
    // Owners and managers read the full member roster (managers need it for the
    // payroll summary and technician management); everyone else sees only self.
    if (appUser.role === 'owner' || appUser.role === 'manager') {
      subs.push(subscribeWorkspaceUsers(wsId, setWorkspaceUsers, onErr));
      subs.push(subscribeInvites(wsId, setInvites, onErr));
    } else {
      setWorkspaceUsers([appUser]);
    }
    return () => subs.forEach(u => u());
  }, [user, appUser, workspaceId, reconnectKey]);

  // Deferred subscriptions — only started once App enables them (first visit to
  // Time Clock / Reports / Drop-offs). Kept in their own effect so enabling them
  // doesn't tear down and re-fetch the core collections. Once on they stay on for
  // the session, so navigating back and forth never re-subscribes.
  useEffect(() => {
    if (!user || !appUser || !workspaceId || !extendedEnabled) return;
    // A refusal on ONE of these must never take down the whole app. They are
    // OPTIONAL: the rest works perfectly well without them, and blanking the
    // screen over a missing bonus list is exactly what turned a permission
    // denial into "Couldn't reach the database" for every employee who opened
    // Drop-Offs (see domain/subscriptionAccess.ts).
    const onErr = (coll: string) => (e: Error) => {
      console.error(`Firestore error (extended: ${coll}):`, e);
      if (failureAction(e, true) === 'ignore') return;
      setDbError(dbErrorFor(e));
    };
    // Only attach a listener the rules will actually allow. The gate mirrors
    // firestore.rules through services/rbac.ts rather than role strings
    // sprinkled inline, so the two can be compared.
    const allowed = new Set(deferredCollectionsFor(appUser.role));
    const subs = [
      // Legacy-field normalization boundary. Documents written before the
      // Runner→Device Buyer rename carry `runnerId` instead of `buyerId`, and
      // deliberately were NOT migrated (see types.ts's DropOff.buyerId). This
      // is the ONE place that resolves it: every DropOff/Settlement gets
      // `buyerId` backfilled here, so no component, domain function or write
      // handler downstream ever has to know the legacy name existed.
      allowed.has('dropOffs') && subscribeCollection<DropOff>(workspaceId, 'dropOffs', rows => setDropOffs(rows.map(withResolvedBuyerId<DropOff>)), onErr('dropOffs')),
      allowed.has('settlements') && subscribeCollection<Settlement>(workspaceId, 'settlements', rows => { setSettlements(rows.map(withResolvedBuyerId<Settlement>)); setSettlementsLoaded(true); }, onErr('settlements')),
      allowed.has('timeEntries') && subscribeCollection<TimeEntry>(workspaceId, 'timeEntries', setTimeEntries, onErr('timeEntries')),
      allowed.has('payPeriods') && subscribeCollection<PayPeriodPaid>(workspaceId, 'payPeriods', setPayPeriods, onErr('payPeriods')),
      allowed.has('payPeriodApprovals') && subscribeCollection<PayPeriodApproval>(workspaceId, 'payPeriodApprovals', setPayPeriodApprovals, onErr('payPeriodApprovals')),
      allowed.has('staffBonuses') && subscribeCollection<StaffBonus>(workspaceId, 'staffBonuses', setStaffBonuses, onErr('staffBonuses')),
      allowed.has('kioskStaff') && subscribeCollection<KioskStaff>(workspaceId, 'kioskStaff', setKioskStaff, onErr('kioskStaff')),
    ].filter(Boolean) as (() => void)[];
    return () => subs.forEach(u => u());
  }, [user, appUser, workspaceId, reconnectKey, extendedEnabled]);

  // Cash reconciliations subscription — enabled independently (POS cash drawer +
  // Reports) so the drawer's read-modify-write path always sees the live record.
  useEffect(() => {
    if (!user || !appUser || !workspaceId || !cashEnabled) return;
    // cashReconciliations is readable by every human role, so a denial here is
    // a real problem rather than a role mismatch — reported, but named for what
    // it is rather than as a connection failure.
    const onErr = (e: Error) => { console.error('Firestore error (cash):', e); setDbError(dbErrorFor(e)); };
    return subscribeCollection<CashReconciliation>(workspaceId, 'cashReconciliations', setCashReconciliations, onErr);
  }, [user, appUser, workspaceId, reconnectKey, cashEnabled]);

  // Audit log subscription is separate so "load older" can widen the page limit
  // without tearing down and re-subscribing every other collection.
  useEffect(() => {
    if (!user || !appUser || !workspaceId) return;
    const onErr = (e: Error) => { console.error('Firestore error (audit):', e); };
    return subscribeCollection<AuditEntry>(workspaceId, 'auditLogs',
      rows => setAuditLogs(rows.sort((a, b) => b.ts - a.ts)), onErr,
      { orderByField: 'ts', limitTo: auditLimit });
  }, [user, appUser, workspaceId, reconnectKey, auditLimit]);

  // Staff notes (owner-only shoutout/notes log) — its own effect, gated to
  // owners only, so it never subscribes for roles that can't see it.
  useEffect(() => {
    if (!user || !appUser || !workspaceId || appUser.role !== 'owner') { setStaffNotes([]); return; }
    const onErr = (e: Error) => { console.error('Firestore error (staff notes):', e); };
    return subscribeCollection<StaffNote>(workspaceId, 'staffNotes', setStaffNotes, onErr);
  }, [user, appUser, workspaceId, reconnectKey]);

  // Expense ledger. Role-gated like staffNotes so no role ever attempts a
  // subscription firestore.rules would reject anyway:
  //   • expenses          — owner + manager only (expenses.add /
  //     expenses.viewAll in services/rbac.ts; employees and technicians lost
  //     expense access entirely). The manager subscribes to the FULL
  //     collection deliberately: domain/reports.ts's profitAndLoss must
  //     subtract every workspace expense, and a truncated array would
  //     OVERSTATE their net profit. The "only my own entries" scoping is a
  //     BROWSE filter applied in ReportsView's ExpensesTab
  //     (domain/expenses.ts's visibleExpensesFor) — never here, and never on
  //     the P&L input.
  //   • recurringExpenses — owner only; recurring templates are owner-only
  //     configuration, matching the firestore.rules block.
  //   • receipts          — owner + manager, the SAME tier as expenses and for
  //     the same reason: a receipt photographs the shop's own spending, so it
  //     must never be more visible than the expense it would become
  //     (firestore.rules' receipts block, domain/receipt.ts).
  useEffect(() => {
    if (!user || !appUser || !workspaceId || (appUser.role !== 'owner' && appUser.role !== 'manager')) {
      setExpenses([]); setRecurringExpenses([]); setReceipts([]); return;
    }
    const onErr = (e: Error) => { console.error('Firestore error (expenses):', e); };
    const subs = [
      subscribeCollection<Expense>(workspaceId, 'expenses', setExpenses, onErr),
      subscribeCollection<Receipt>(workspaceId, 'receipts', setReceipts, onErr),
    ];
    if (appUser.role === 'owner') {
      subs.push(subscribeCollection<RecurringExpense>(workspaceId, 'recurringExpenses', setRecurringExpenses, onErr));
    } else {
      setRecurringExpenses([]);
    }
    return () => subs.forEach(u => u());
  }, [user, appUser, workspaceId, reconnectKey]);

  // Retry a failed connection (used by the DB-error screen's Retry button).
  const reconnect = () => { setDbError(null); setRefusedCollections([]); setDbLoading(true); setReconnectKey(k => k + 1); };

  // Stable so App's per-view effect doesn't re-run every render.
  const enableExtendedData = useCallback(() => setExtendedEnabled(true), []);
  const enableCashData = useCallback(() => setCashEnabled(true), []);

  return {
    // auth
    user, isLoadingAuth, authError, setAuthError,
    // role / workspace
    appUser, roleLoading, workspaceId, workspaceUsers, invites, auditLogs,
    // audit paging: widen the fetch on demand; hasMore is true while the page is full
    loadMoreAuditLogs: () => setAuditLimit(n => n + AUDIT_PAGE),
    auditHasMore: auditLogs.length >= auditLimit,
    // collections
    devices, accessories, data, notes, setNotes, tasks, setTasks,
    deviceBuyers, dropOffs, settlements, settlementsLoaded, customers, salesTransactions,
    repairs, repairBatches, pcBuilds, locations, transfers, offers, interStoreTransfers, shopifyOrderAlerts, timeEntries, payPeriods, payPeriodApprovals, staffBonuses, kioskStaff, cashReconciliations, staffNotes,
    expenses, recurringExpenses, receipts,
    skuCounters, setSkuCounters, activityLog, lastBackup, settings,
    // connection status
    dbLoading, dbError, setDbError, reconnect,
    // Which optional collections were refused, so a section can say so itself.
    refusedCollections,
    // Start the deferred subscriptions (time clock / reports / drop-offs data).
    // Idempotent — safe to call on every render of those views.
    enableExtendedData, enableCashData,
    // latest-snapshot refs
    deviceBuyersRef, dropOffsRef, settlementsRef, customersRef, salesTransactionsRef,
    repairsRef, repairBatchesRef, skuRef, dataRef,
  };
}
