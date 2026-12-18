import React, { useMemo } from 'react';
import { InventoryItem, SalesTransaction, ActivityEntry, DropOff, Repair, RepairBatch, CashReconciliation, Settlement, InventoryTransfer, Location } from '../types';
import { staleTransfers, TRANSFER_STALE_DAYS } from '../domain/transfers';
import { unreconciledDays, isRecognizedSale } from '../domain/reports';
import { dashboardPeriods, settlementsIncluded } from '../domain/dashboardPeriods';
import { PayrollDue } from '../domain/timeclock';
import { layawayTotals } from '../domain/layaway';
import { isReversed } from '../domain/pos';
import { todayISO } from '../domain/dates';
import { kindOf } from '../domain/inventory';
import { isInProgress } from '../domain/repairs';
import { isSoldDevice } from '../domain/repairVisibility';
import { pendingRepairIssues, PENDING_REPAIR_STALE_DAYS } from '../domain/alerts';
import { printSalesReceipt } from '../services/salesReceipt';
import { getStoreProfile } from './SettingsModal';
import {
  ALL_STORES_SCOPE, StoreScope, allTxnInventoryIds, defaultStoreId, inTransitNote, inTransitValue,
  scopeInventory, scopeRepairs, scopeSettlementFeeShares, scopeTransactions, indexInventory,
} from '../domain/storeScope';
import { ScopeBadge, StoreScopePicker } from './StoreScopePicker';
import {
  DollarSign, TrendingUp, CalendarDays, CalendarRange, Calendar, Smartphone, Package,
  Tag, Wrench, ShoppingCart, AlertTriangle, Clock, Receipt, Activity as ActivityIcon,
  Store, BarChart3, ArrowRight, ClipboardCheck, PackageSearch, PackageCheck, Building2, CheckCircle2, CalendarClock, Printer,
  HandCoins, Truck,
} from 'lucide-react';

interface DashboardProps {
  data: InventoryItem[];              // devices + accessories (inventory)
  salesTransactions: SalesTransaction[];
  activity: ActivityEntry[];
  repairs?: Repair[];
  repairBatches?: RepairBatch[];
  canViewProfit?: boolean;
  onViewAnalytics?: () => void;
  onViewRepairs?: () => void;
  // Unreconciled-cash flag (owner/manager — same tier as cash.reconcile).
  // Omitted for anyone who can't reconcile, so no one sees a warning they
  // have no way to act on.
  cashReconciliations?: CashReconciliation[];
  /**
   * Which store each unreconciled day belongs to (multi-store stage 2).
   *
   * The flag deliberately keeps reading EVERY store's drawers rather than only
   * the terminal's own: an uncounted till at the other shop is exactly what
   * nobody would otherwise notice, and hiding it would make the flag less
   * useful than the single-store one it replaces. With two stores open the
   * same date can appear twice, so each one is named.
   *
   * Absent in a single-store workspace, where there is nothing to name.
   */
  drawerStoreName?: (rec: CashReconciliation) => string;
  /**
   * Stock moving between stores (multi-store stage 4). Only the UNRECEIVED
   * ones matter here: a transfer nobody confirmed is a device nobody is
   * chasing, and the shop already has 44 devices rotting in repair.
   */
  transfers?: InventoryTransfer[];
  onViewInventoryTransfers?: () => void;
  // Payroll-due flag (owner/manager — same tier as payroll.manage). Omitted
  // for anyone who can't act on it, same reasoning as cashReconciliations.
  payrollDue?: PayrollDue | null;
  onViewPayroll?: () => void;
  // Device-buyer settlements, for the fee income in the period cards' PROFIT
  // (never revenue — see domain/dashboardPeriods.ts). Owner/manager tier, the
  // same as cashReconciliations and payrollDue, and gated on the permission
  // that already governs the P&L's fee-income line (reports.profit.summary).
  //
  // OMITTED, not empty, for anyone who can't see it — and also until the
  // deferred subscription has actually delivered. The two cases are the same
  // thing to a reader of these cards: an amount that is silently short by the
  // day's fee income, looking exactly like the bug this prop was added to fix.
  // The cards say so when it's absent, rather than passing an incomplete
  // figure off as a complete one.
  settlements?: Settlement[];
  /**
   * The drop-offs those settlements reference — WHERE EACH FEE WAS EARNED.
   *
   * A fee belongs to the store that took the device in and fronted the cash,
   * not the till the buyer settled at (domain/dropoffs.ts's
   * settlementFeeByStore). Optional, and absent falls back to the collecting
   * store, which is what these cards showed before.
   */
  dropOffs?: DropOff[];
  onViewCash?: () => void;
  // Active-layaways tile (owner/manager tier, same as onViewCash) — omitted
  // hides the tile for anyone who can't reach the list it links to.
  onViewLayaways?: () => void;
  // SCAN A RECEIPT, within a tap of the dashboard.
  //
  // It is here because this is used standing at a counter or sitting in a car,
  // not at a desk: a receipt archive that takes four taps to reach is an
  // archive the paper never makes it into. Omitted for anyone without
  // 'expenses.add' (domain/receipt.ts's canUseReceipts).
  onScanReceipt?: () => void;
  /* ---------------- Multi-store stage 5: whose numbers ----------------
   *
   * The SHARED reporting scope (hooks/useReportScope.ts) — the same one Owner
   * Analytics and the Reports tabs use. It scopes the MONEY and STOCK tiles,
   * the period cards, the repair counts and the recent-sales list, by
   * filtering the arrays handed to the unchanged `dashboardPeriods` and the
   * same inline snapshot as before (domain/storeScope.ts).
   *
   * THE ALERTS ARE DELIBERATELY NOT SCOPED, and each says which store it
   * means: an uncounted till, a stuck repair or an unreceived transfer at the
   * OTHER shop is exactly what nobody would otherwise notice, and a filter
   * that hides it makes the flag worse than useless. Payroll-due is per
   * person and spans both shops by design.
   */
  locations?: Location[];
  scope?: StoreScope;
  scopeChoices?: StoreScope[];
  onChangeScope?: (s: StoreScope) => void;
  // settings.operations.booksStartDate — drawer alerts ignore days before it
  // (the shop wasn't running the till through the app then, so flagging them
  // is a permanent, unactionable warning).
  booksStartDate?: string;
}

// --- date helpers (all comparisons are on local YYYY-MM-DD strings) ---
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const money = (n: number) => `$${Math.round(n || 0).toLocaleString()}`;
const money2 = (n: number) => `$${(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const daysAgo = (dateStr: string) => Math.max(0, Math.floor((Date.now() - new Date(dateStr + 'T00:00:00').getTime()) / 86400000));
const relTime = (ts: number) => {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
const platformLabel = (p?: string) => (p && p !== 'None / In-Store' ? p : 'In-Store');

export const Dashboard: React.FC<DashboardProps> = ({ data: allData, salesTransactions: allSales, activity, repairs: allRepairs = [], repairBatches = [], canViewProfit = true, onViewAnalytics, onViewRepairs, cashReconciliations, drawerStoreName, transfers, onViewInventoryTransfers, onViewCash, onViewLayaways, payrollDue, onViewPayroll, booksStartDate, settlements: allSettlements, dropOffs, onScanReceipt, locations = [], scope = ALL_STORES_SCOPE, scopeChoices = [], onChangeScope }) => {
  const mask = (v: string) => (canViewProfit ? v : '•••');
  /* ---------------- The scoped arrays everything below reads ----------------
   *
   * For the combined books these are the very arrays that were passed in, by
   * reference — so there is no second code path and every tile is the same
   * figure it is today. The unscoped originals stay available under their
   * `all*` names for the alerts, which must keep seeing both shops.
   */
  const defaultLocationId = useMemo(() => defaultStoreId(locations), [locations]);
  const data = useMemo(
    () => scopeInventory(allData, scope, defaultLocationId, allTxnInventoryIds(allSales)),
    [allData, allSales, scope, defaultLocationId],
  );
  const salesTransactions = useMemo(
    () => scopeTransactions(allSales, scope, indexInventory(allData), defaultLocationId),
    [allSales, allData, scope, defaultLocationId],
  );
  const repairs = useMemo(() => scopeRepairs(allRepairs, scope, defaultLocationId), [allRepairs, scope, defaultLocationId]);
  // NOT FILTERED BY THE COLLECTING TILL any more: a run collected at Brampton
  // can carry fees Mississauga earned, so both shops' cards have to see every
  // run. How much of each one is this store's is the share map beside it.
  const settlements = allSettlements;
  const settlementFeeShares = useMemo(
    () => scopeSettlementFeeShares(allSettlements, dropOffs, scope, defaultLocationId),
    [allSettlements, dropOffs, scope, defaultLocationId],
  );
  // Stock on its way to the other shop is still this shop's asset until the
  // other shop accepts it (stage 4 leaves `locationId` at the sender), so it
  // is INSIDE the stock figures below — and named rather than folded in.
  const transitNote = useMemo(
    () => inTransitNote(inTransitValue(data, scope, defaultLocationId)),
    [data, scope, defaultLocationId],
  );
  const staleCash = useMemo(
    () => (cashReconciliations ? unreconciledDays(cashReconciliations, todayISO(), booksStartDate) : []),
    [cashReconciliations, booksStartDate],
  );
  // Devices stuck flagged in-repair: a ticket left open for weeks, or a flag
  // whose ticket no longer exists. Both mean stock silently out of the sellable
  // pool with nobody looking at it — same informational nudge treatment as the
  // unreconciled-cash flag below, never a blocking modal.
  // UNSCOPED on purpose, like the unreconciled-cash flag beside it: stock
  // silently out of the sellable pool at the other shop is precisely what
  // nobody would otherwise look at.
  const repairFlags = useMemo(() => pendingRepairIssues(allData, allRepairs, Date.now()), [allData, allRepairs]);
  // Unreceived for longer than TRANSFER_STALE_DAYS — see domain/transfers.ts
  // for why that threshold is the shortest in the app.
  const lateTransfers = useMemo(
    () => (transfers ? staleTransfers(transfers, Date.now()) : []),
    [transfers],
  );

  const rep = useMemo(() => {
    const todayStr = ymd(new Date());
    const count = (pred: (r: Repair) => boolean) => repairs.filter(pred).length;
    return {
      inProgress: count(isInProgress),
      waitingApproval: count(r => r.status === 'waiting_approval'),
      waitingParts: count(r => r.status === 'waiting_parts'),
      readyPickup: count(r => r.status === 'ready_pickup'),
      batchesActive: repairBatches.filter(b => b.status === 'active').length,
      completedToday: count(r => r.status === 'completed' && !!r.completedAt && ymd(new Date(r.completedAt)) === todayStr),
      dueToday: count(r => r.status !== 'completed' && r.status !== 'cancelled' && r.estimatedCompletion === todayStr),
    };
  }, [repairs, repairBatches]);
  const anyRepairs = repairs.length > 0 || repairBatches.length > 0;

  const m = useMemo(() => {
    const now = new Date();
    const todayStr = ymd(now);

    // The three period cards, including device-buyer settlement fees as PROFIT
    // with no revenue. Derived in domain/dashboardPeriods.ts rather than here:
    // these totals were hand-rolled inline, which is precisely how this became
    // the last profit surface still missing settlement income while the P&L
    // and Owner Analytics both had it.
    const periods = dashboardPeriods({ data, salesTransactions, settlements, settlementFeeShares }, now);

    // Inventory snapshot
    const devices = data.filter(i => kindOf(i) === 'device');
    const accessories = data.filter(i => kindOf(i) === 'accessory');
    const soldDev = (i: InventoryItem) => !!i.soldDate || i.deviceStatus === 'sold';
    const held = devices.filter(i => !soldDev(i) && i.deviceStatus !== 'returned');
    const deviceCost = (i: InventoryItem) => (i.purchaseCost || 0) + (i.repairCost || 0);
    // Expected resale value. When an item has no sale price set yet (incomplete
    // data), fall back to its cost so it nets $0 in Expected Gross Profit rather
    // than counting as a full loss — while Inventory Cost still reflects all the
    // capital tied up, and the tiles stay reconciled (Value − Cost).
    const deviceValue = (i: InventoryItem) => (i.targetSalePrice || 0) > 0 ? i.targetSalePrice! : deviceCost(i);
    const accValue = (i: InventoryItem) => ((i.sellingPrice || 0) > 0 ? i.sellingPrice! : (i.costPerUnit || 0)) * (i.quantity || 0);
    const invCost = held.reduce((a, i) => a + deviceCost(i), 0)
      + accessories.reduce((a, i) => a + (i.costPerUnit || 0) * (i.quantity || 0), 0);
    const invValue = held.reduce((a, i) => a + deviceValue(i), 0)
      + accessories.reduce((a, i) => a + accValue(i), 0);

    // "Devices in repair" counts only devices still in the shop. A sold device
    // is never on the bench, whatever its status field or its ticket says —
    // the same rule the Inventory SKU highlight uses (domain/repairVisibility).
    const pendingRepairsList = devices.filter(i => i.deviceStatus === 'pending_repair' && !isSoldDevice(i));
    const oldestRepair = pendingRepairsList.reduce<string>((min, i) => (i.date && (!min || i.date < min) ? i.date : min), '');
    const lowStockList = accessories.filter(i => (i.quantity ?? 0) <= (i.lowStockThreshold ?? 0))
      .sort((a, b) => (a.quantity ?? 0) - (b.quantity ?? 0));

    // Recent sales (transactions only — they carry customer/platform/profit)
    const recentSales = [...salesTransactions]
      .sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : b.id.localeCompare(a.id)))
      .slice(0, 6);

    // Top-selling accessories + best platforms are money aggregations too, so
    // they get the same recognized-sale filter as the period tiles above —
    // an open layaway's line items/platform shouldn't count toward "top
    // sellers" for money it hasn't actually collected yet.
    const recognizedSales = salesTransactions.filter(isRecognizedSale);

    // Top-selling accessories (from transaction line items)
    const accAgg = new Map<string, { name: string; units: number; revenue: number }>();
    recognizedSales.forEach(t => t.lines?.forEach(l => {
      if (l.kind !== 'accessory') return;
      const key = l.sku || l.name;
      const cur = accAgg.get(key) || { name: l.name, units: 0, revenue: 0 };
      cur.units += l.quantity || 0;
      cur.revenue += (l.quantity || 0) * (l.unitPrice || 0);
      accAgg.set(key, cur);
    }));
    const topAccessories = [...accAgg.values()].sort((a, b) => b.units - a.units).slice(0, 5);

    // Best platforms
    const platAgg = new Map<string, { name: string; count: number; revenue: number; profit: number }>();
    recognizedSales.forEach(t => {
      const name = platformLabel(t.platformName);
      const cur = platAgg.get(name) || { name, count: 0, revenue: 0, profit: 0 };
      cur.count += 1; cur.revenue += t.subtotal || 0; cur.profit += t.netProfit || 0;
      platAgg.set(name, cur);
    });
    const bestPlatforms = [...platAgg.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5);

    const layaways = layawayTotals(salesTransactions);

    return {
      today: periods.today,
      week: periods.week,
      month: periods.month,
      devicesInStock: held.length,
      accessoryUnits: accessories.reduce((a, i) => a + (i.quantity || 0), 0),
      accessorySkus: accessories.length,
      invCost, invValue, expectedGross: invValue - invCost,
      pendingRepairs: pendingRepairsList.length, oldestRepair,
      pendingPurchases: devices.filter(i => i.deviceStatus === 'pending_purchase').length,
      lowStockList,
      recentSales, topAccessories, bestPlatforms, layaways,
      maxPlatRev: Math.max(1, ...bestPlatforms.map(p => p.revenue)),
    };
  }, [data, salesTransactions, settlements]);

  const recentActivity = useMemo(() => [...activity].sort((a, b) => b.ts - a.ts).slice(0, 8), [activity]);

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Dashboard</h2>
            {locations.length > 0 && <ScopeBadge scope={scope} locations={locations} />}
          </div>
          <p className="text-slate-500 dark:text-slate-400 text-sm">Your store at a glance.</p>
        </div>
        {onViewAnalytics && (
          <button onClick={onViewAnalytics} className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors shadow-sm">
            <BarChart3 className="w-4 h-4 text-indigo-500" /> Full Analytics <ArrowRight className="w-4 h-4" />
          </button>
        )}
      </div>

      {scopeChoices.length > 1 && onChangeScope && (
        <StoreScopePicker scope={scope} choices={scopeChoices} locations={locations} onChange={onChangeScope} />
      )}

      {/* Devices left flagged in repair — a long-open ticket, or none at all. */}
      {repairFlags.length > 0 && (
        <button
          onClick={onViewRepairs}
          disabled={!onViewRepairs}
          className={`w-full flex items-center gap-3 text-left rounded-xl border border-orange-200 dark:border-orange-900/50 bg-orange-50 dark:bg-orange-900/20 px-4 py-3 ${onViewRepairs ? 'hover:border-orange-400 cursor-pointer' : 'cursor-default'}`}
        >
          <Wrench className="w-5 h-5 text-orange-600 dark:text-orange-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-orange-800 dark:text-orange-200">
              {repairFlags.length === 1 ? '1 device is stuck in repair' : `${repairFlags.length} devices are stuck in repair`}
            </span>
            <span className="block text-xs text-orange-700/80 dark:text-orange-300/80 truncate">
              {repairFlags.slice(0, 3).map(f => `${f.item.sku || f.item.item || 'Device'} — ${f.kind === 'orphaned' ? 'no open ticket' : `${f.repair!.repairNumber} open ${f.days}d`}`).join(', ')}
              {repairFlags.length > 3 ? ` +${repairFlags.length - 3} more` : ''} · flagged after {PENDING_REPAIR_STALE_DAYS} days
            </span>
          </span>
          {onViewRepairs && <ArrowRight className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />}
        </button>
      )}

      {/* STOCK STILL IN A CAR. In transit is the one state with nobody
          responsible for it: the sender thinks it is gone and the receiver
          does not know it is coming. Unflagged, these rot exactly the way the
          44 unresolved repairs did. */}
      {lateTransfers.length > 0 && (
        <button
          onClick={onViewInventoryTransfers}
          disabled={!onViewInventoryTransfers}
          className={`w-full flex items-center gap-3 text-left rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 ${onViewInventoryTransfers ? 'hover:border-amber-400 cursor-pointer' : 'cursor-default'}`}
        >
          <Truck className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-amber-800 dark:text-amber-200">
              {lateTransfers.length === 1
                ? '1 transfer has not been confirmed as arrived'
                : `${lateTransfers.length} transfers have not been confirmed as arrived`}
            </span>
            <span className="block text-xs text-amber-700/80 dark:text-amber-300/80 truncate">
              {lateTransfers.reduce((n, t) => n + t.itemIds.length, 0)} device(s) still in transit after {TRANSFER_STALE_DAYS}+ days — check they actually got there.
            </span>
          </span>
          {onViewInventoryTransfers && <ArrowRight className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />}
        </button>
      )}

      {/* Days whose drawer was started but never counted. Real cash movement
          nobody reconciled, otherwise invisible once the date rolls over. */}
      {staleCash.length > 0 && (
        <button
          onClick={onViewCash}
          disabled={!onViewCash}
          className={`w-full flex items-center gap-3 text-left rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 ${onViewCash ? 'hover:border-amber-400 cursor-pointer' : 'cursor-default'}`}
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-amber-800 dark:text-amber-200">
              {staleCash.length === 1 ? '1 day has unreconciled cash' : `${staleCash.length} days have unreconciled cash`}
            </span>
            <span className="block text-xs text-amber-700/80 dark:text-amber-300/80 truncate">
              Drawer activity was recorded but never counted — {staleCash.slice(0, 3).map(r => (drawerStoreName ? `${r.date} (${drawerStoreName(r)})` : r.date)).join(', ')}
              {staleCash.length > 3 ? ` +${staleCash.length - 3} more` : ''}
            </span>
          </span>
          {onViewCash && <ArrowRight className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />}
        </button>
      )}

      {/* A pay period has ended and isn't marked paid yet — same spirit as the
          unreconciled-cash flag above. */}
      {payrollDue && (
        <button
          onClick={onViewPayroll}
          disabled={!onViewPayroll}
          className={`w-full flex items-center gap-3 text-left rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 ${onViewPayroll ? 'hover:border-amber-400 cursor-pointer' : 'cursor-default'}`}
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-amber-800 dark:text-amber-200">
              Payroll due: period ending {new Date(payrollDue.period.end - 1).toLocaleDateString()} · {payrollDue.employeeCount} employee{payrollDue.employeeCount !== 1 ? 's' : ''} · ${payrollDue.totalGross.toFixed(2)}
            </span>
            <span className="block text-xs text-amber-700/80 dark:text-amber-300/80 truncate">
              This period has ended and hasn't been marked paid yet.
            </span>
          </span>
          {onViewPayroll && <ArrowRight className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />}
        </button>
      )}

      {/* ONE TAP FROM THE DASHBOARD. First on a phone, above the figures,
          because capturing the paper is the time-critical action — the numbers
          are still there in ten minutes and the receipt may not be. */}
      {onScanReceipt && (
        <button onClick={onScanReceipt}
          className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm">
          <Receipt className="w-4 h-4" /> Scan a receipt
        </button>
      )}

      {/* Period performance */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <PeriodCard icon={<CalendarDays className="w-5 h-5" />} title="Today" revenue={m.today.revenue} profit={m.today.profit} mask={mask} />
        <PeriodCard icon={<CalendarRange className="w-5 h-5" />} title="Last 7 Days" revenue={m.week.revenue} profit={m.week.profit} mask={mask} />
        <PeriodCard icon={<Calendar className="w-5 h-5" />} title="This Month" revenue={m.month.revenue} profit={m.month.profit} mask={mask} />
      </div>
      {/* SAID OUT LOUD rather than left as a quietly short number. Profit here
          includes device-buyer settlement fees; when the settlement data isn't
          available — the first paint before the deferred subscription delivers,
          or a viewer who can see profit but not that collection — these figures
          are missing exactly that, which looks identical to the bug this note
          exists to rule out. Only shown to somebody who can see the profit
          figure in the first place; for anyone else it is masked anyway. */}
      {canViewProfit && !settlementsIncluded(settlements) && (
        <p className="text-xs text-slate-400 -mt-2">
          Profit above doesn't include device-buyer settlement fees yet — they load with the rest of the settlement data.
        </p>
      )}

      {/* Inventory snapshot */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile icon={<Smartphone className="w-5 h-5" />} accent="indigo" label="Devices in Stock" value={String(m.devicesInStock)} />
        <Tile icon={<Package className="w-5 h-5" />} accent="violet" label="Accessories in Stock" value={String(m.accessoryUnits)} sub={`${m.accessorySkus} SKUs`} />
        <Tile icon={<DollarSign className="w-5 h-5" />} accent="slate" label="Inventory Cost" value={money(m.invCost)} />
        <Tile icon={<Tag className="w-5 h-5" />} accent="blue" label="Inventory Value" value={money(m.invValue)} />
      </div>
      {transitNote && <p className="text-xs text-slate-500 dark:text-slate-400 -mt-3">{transitNote}</p>}

      {/* Attention + expected profit */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <Tile icon={<TrendingUp className="w-5 h-5" />} accent="emerald" label="Expected Gross Profit"
          value={mask(money(m.expectedGross))} sub="Value − Cost" valueClass={m.expectedGross >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'} />
        <Tile icon={<Wrench className="w-5 h-5" />} accent="orange" label="Pending Repairs" value={String(m.pendingRepairs)}
          sub={m.oldestRepair ? `oldest ${daysAgo(m.oldestRepair)}d (${m.oldestRepair})` : undefined} />
        <Tile icon={<ShoppingCart className="w-5 h-5" />} accent="amber" label="Pending Purchases" value={String(m.pendingPurchases)} />
        <Tile icon={<AlertTriangle className="w-5 h-5" />} accent="rose" label="Low-Stock Accessories" value={String(m.lowStockList.length)} />
        {onViewLayaways && (
          <Tile icon={<HandCoins className="w-5 h-5" />} accent="blue" label="Active Layaways"
            value={String(m.layaways.count)}
            sub={m.layaways.count > 0 ? `${money(m.layaways.outstanding)} outstanding` : undefined}
            onClick={onViewLayaways} />
        )}
      </div>

      {/* Repairs */}
      {anyRepairs && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2"><Wrench className="w-4 h-4 text-indigo-500" /> Repairs</h3>
            {onViewRepairs && <button onClick={onViewRepairs} className="text-xs text-indigo-600 dark:text-indigo-400 flex items-center gap-1 hover:underline">Open Repairs <ArrowRight className="w-3 h-3" /></button>}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-4">
            <Tile icon={<Wrench className="w-5 h-5" />} accent="blue" label="In Progress" value={String(rep.inProgress)} />
            <Tile icon={<ClipboardCheck className="w-5 h-5" />} accent="amber" label="Waiting Approval" value={String(rep.waitingApproval)} />
            <Tile icon={<PackageSearch className="w-5 h-5" />} accent="orange" label="Waiting on Parts" value={String(rep.waitingParts)} />
            <Tile icon={<PackageCheck className="w-5 h-5" />} accent="emerald" label="Ready for Pickup" value={String(rep.readyPickup)} />
            <Tile icon={<Building2 className="w-5 h-5" />} accent="violet" label="Active Batches" value={String(rep.batchesActive)} />
            <Tile icon={<CalendarClock className="w-5 h-5" />} accent="rose" label="Due Today" value={String(rep.dueToday)} />
            <Tile icon={<CheckCircle2 className="w-5 h-5" />} accent="slate" label="Completed Today" value={String(rep.completedToday)} />
          </div>
        </div>
      )}

      {/* Recent sales + recent activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel icon={<Receipt className="w-4 h-4 text-indigo-500" />} title="Recent Sales">
          {m.recentSales.length === 0 ? <Empty text="No sales yet." /> : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {m.recentSales.map(t => (
                <div key={t.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate flex items-center gap-1.5">
                      {t.customerName || 'Walk-in'}
                      {(t.balanceOwing || 0) > 0 && !isReversed(t) && (
                        <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300">Layaway</span>
                      )}
                    </p>
                    <p className="text-xs text-slate-400 flex items-center gap-1.5">
                      <span>{t.date}</span>·<span className="inline-flex items-center gap-1"><Store className="w-3 h-3" />{platformLabel(t.platformName)}</span>·<span>{t.lines?.length || 0} item{(t.lines?.length || 0) !== 1 ? 's' : ''}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {(t.balanceOwing || 0) > 0 ? `${money2(t.deposit || 0)} of ${money2(t.totalPaid)}` : money2(t.totalPaid)}
                      </p>
                      <p className={`text-xs font-medium ${(t.netProfit || 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{mask(`${(t.netProfit || 0) >= 0 ? '+' : ''}${money2(t.netProfit)}`)}</p>
                    </div>
                    <button onClick={() => printSalesReceipt(t, { storeName: getStoreProfile().storeName })}
                      title="Print receipt" aria-label="Print receipt"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/20"><Printer className="w-4 h-4" /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel icon={<ActivityIcon className="w-4 h-4 text-indigo-500" />} title="Recent Activity">
          {recentActivity.length === 0 ? <Empty text="No activity yet." /> : (
            <ul className="space-y-2">
              {recentActivity.map(a => (
                <li key={a.id} className="flex items-start justify-between gap-3 text-sm">
                  <span className="text-slate-600 dark:text-slate-300 border-l-2 border-indigo-200 dark:border-indigo-800 pl-2">{a.text}</span>
                  <span className="text-xs text-slate-400 shrink-0">{relTime(a.ts)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Top accessories + best platforms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel icon={<Package className="w-4 h-4 text-indigo-500" />} title="Top-Selling Accessories">
          {m.topAccessories.length === 0 ? <Empty text="No accessory sales yet." /> : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {m.topAccessories.map((a, idx) => (
                <div key={idx} className="py-2 flex items-center justify-between gap-3">
                  <span className="text-sm text-slate-700 dark:text-slate-200 truncate">{a.name}</span>
                  <div className="text-right shrink-0">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{a.units}</span>
                    <span className="text-xs text-slate-400"> sold · {money(a.revenue)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel icon={<Store className="w-4 h-4 text-indigo-500" />} title="Best Sales Platforms">
          {m.bestPlatforms.length === 0 ? <Empty text="No sales yet." /> : (
            <div className="space-y-3">
              {m.bestPlatforms.map((p, idx) => (
                <div key={idx}>
                  <div className="flex items-center justify-between text-sm mb-1">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{p.name}</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {money(p.revenue)} · <span className={`${p.profit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{mask(money(p.profit))}</span> · {p.count} sale{p.count !== 1 ? 's' : ''}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${Math.round((p.revenue / m.maxPlatRev) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* Low-stock list (only when there is something to flag) */}
      {m.lowStockList.length > 0 && (
        <Panel icon={<AlertTriangle className="w-4 h-4 text-rose-500" />} title="Low-Stock Accessories">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {m.lowStockList.slice(0, 12).map(i => (
              <div key={i.id} className="py-2 flex items-center justify-between text-sm">
                <span className="text-slate-700 dark:text-slate-200 truncate">{i.item || i.sku}</span>
                <span className="font-semibold text-rose-600 dark:text-rose-400 shrink-0">{i.quantity ?? 0} / {i.lowStockThreshold ?? 0}</span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
};

/* ---------------- small presentational helpers ---------------- */

const ACCENTS: Record<string, string> = {
  indigo: 'bg-indigo-100 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-400',
  violet: 'bg-violet-100 text-violet-600 dark:bg-violet-900/30 dark:text-violet-400',
  blue: 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400',
  emerald: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400',
  orange: 'bg-orange-100 text-orange-600 dark:bg-orange-900/30 dark:text-orange-400',
  amber: 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400',
  rose: 'bg-rose-100 text-rose-600 dark:bg-rose-900/30 dark:text-rose-400',
  slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

const PeriodCard: React.FC<{ icon: React.ReactNode; title: string; revenue: number; profit: number; mask: (v: string) => string }> = ({ icon, title, revenue, profit, mask }) => (
  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4 shadow-sm">
    <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm font-medium">
      <span className="text-indigo-500">{icon}</span>{title}
    </div>
    <div className="mt-2 flex items-end justify-between">
      <div>
        <p className="text-2xl font-bold text-slate-900 dark:text-white leading-tight">{money2(revenue)}</p>
        <p className="text-xs text-slate-400">Revenue</p>
      </div>
      <div className="text-right">
        <p className={`text-lg font-semibold ${profit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{mask(money2(profit))}</p>
        <p className="text-xs text-slate-400">Profit</p>
      </div>
    </div>
  </div>
);

const Tile: React.FC<{ icon: React.ReactNode; accent: string; label: string; value: string; sub?: string; valueClass?: string; onClick?: () => void }> = ({ icon, accent, label, value, sub, valueClass, onClick }) => {
  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper
      onClick={onClick}
      className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4 shadow-sm flex items-center gap-3 w-full text-left ${onClick ? 'hover:border-indigo-400 cursor-pointer transition-colors' : ''}`}
    >
      <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${ACCENTS[accent] || ACCENTS.slate}`}>{icon}</div>
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wide text-slate-400 truncate">{label}</p>
        <p className={`text-lg font-bold leading-tight ${valueClass || 'text-slate-900 dark:text-white'}`}>{value}</p>
        {sub && <p className="text-[11px] text-slate-400 truncate">{sub}</p>}
      </div>
    </Wrapper>
  );
};

const Panel: React.FC<{ icon: React.ReactNode; title: string; children: React.ReactNode }> = ({ icon, title, children }) => (
  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm p-5">
    <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2 mb-3">{icon}{title}</h3>
    {children}
  </div>
);

const Empty: React.FC<{ text: string }> = ({ text }) => <p className="text-sm text-slate-400 py-4 text-center">{text}</p>;
