import React, { useMemo, useState } from 'react';
import { Wallet, Receipt, Download, Save, AlertTriangle, CheckCircle2, Plus, Trash2, Scale, FileArchive, Truck, DoorOpen, History, LockOpen, Banknote, Pencil, Repeat, SkipForward, ClipboardList, Search } from 'lucide-react';
import { SalesTransaction, CashReconciliation, CashDrawerEntry, DropOff, InterStoreTransfer, InventoryItem, PayPeriodPaid, Settlement, DeviceBuyer, Repair, Customer, AuditEntry, ActivityEntry, TimeEntry, AppUser, Expense, RecurringExpense, ExpensePaymentMethod, RecurringFrequency, RecurringAmountMode, StaffBonus, Location, COMPANY_LOCATION_ID } from '../types';
import {
  ExpenseCategory, duePeriodsFor, DuePeriod, isVariableRecurring, lastAmountsForRecurring,
  visibleExpensesFor, canMutateExpense,
} from '../domain/expenses';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { InterStoreCashPanel } from './InterStoreCashPanel';
import { interStorePositions } from '../domain/interStore';
import {
  expectedCashForDate, expectedEndingCash, sumDrawerEntries, reconcileCash, recomputedVariance, taxRemittance, taxReportCsvRows, TaxGrouping,
  profitAndLoss, profitLossCsvRows, settlementHistory, yearEndSummary, yearEndCsvRows, ProfitLossInput, ReconciliationInput,
  cashSalesAfterClose,
  cashDrawerSummary,
  drawerCarryOver,
} from '../domain/reports';
import { computeAnalytics, presetRange } from '../domain/analytics';
import { belowFloorSales, belowFloorCountLabel, trimBelowFloorRows } from '../domain/priceFloor';
import {
  salesLedger, trimLedger, salesLedgerCsvRows, ledgerSellers, LedgerLineKind, LedgerFilter,
} from '../domain/salesLedger';
import { entriesOnDate, workedHours, PaidBreakRule } from '../domain/timeclock';
import {
  buildDayLedger, cashOnly, shortfallWalk, rowsForWalkLine, dayLedgerFacts,
  trimForViewer, ledgerCsvRows, WalkLine,
} from '../domain/dayLedger';
import { warrantyCostRows, WARRANTY_COST_PL_NOTE } from '../domain/warranty';
import { toCSV, triggerDownload } from '../services/backup';
import { newId } from '../domain/ids';
import { toISODate, todayISO, clampToBooksStart } from '../domain/dates';
import { StoreTag, StoreBanner } from './StoreTag';
import { ScopeBadge, ScopeNote, StoreScopePicker } from './StoreScopePicker';
import {
  ALL_STORES_SCOPE, StoreScope, EXPENSE_STORE_REQUIRED, defaultStoreId, expenseNeedsStore,
  expenseScopeOptions, isAllStores, scopeHeading, scopeLabel, scopeProfitLossInput,
  untaggedExpenses,
} from '../domain/storeScope';
import { locationName } from '../domain/locations';

type SaveReconciliation = (r: ReconciliationInput) => void;

interface Props {
  salesTransactions: SalesTransaction[];
  cashReconciliations: CashReconciliation[];
  /**
   * THIS STORE'S drawer records (multi-store stage 2, domain/drawerKey.ts).
   *
   * The cash tab and Day History read these; the P&L keeps reading the full
   * `cashReconciliations` above, because the books are one set across both
   * stores and filtering them is stage 5's job, not this screen's.
   *
   * Defaults to the whole list, which is what a single-store workspace has.
   */
  storeDrawers?: CashReconciliation[];
  /** The store named on every cash figure here — components/StoreTag.tsx. */
  storeLabel?: string;
  /**
   * That date's cash takings FOR THIS STORE. Injected rather than computed
   * here, so one place decides how an untagged historical sale is attributed
   * (domain/reports.ts's expectedCashForDateAt).
   */
  cashSalesFor?: (date: string) => number;
  inventory: InventoryItem[];
  payPeriods: PayPeriodPaid[];
  // Staff bonuses — their own P&L line, never folded into payroll. The
  // parent passes only what this viewer may see (domain/bonuses.ts).
  staffBonuses?: StaffBonus[];
  // settings.operations.booksStartDate — every total on every tab starts here
  // when set, and each tab says so when a chosen range reaches further back.
  booksStartDate?: string;
  // settings.operations.paidBreakRule — break kinds that still count as
  // paid hours in the Day History figures.
  paidBreakRule?: PaidBreakRule;
  settlements: Settlement[];
  /**
   * The drop-offs those settlements reference.
   *
   * Only ever used to say WHERE EACH FEE WAS EARNED — a fee belongs to the
   * store that took the device in and fronted the cash, not to the till the
   * buyer happened to settle at (domain/dropoffs.ts's settlementFeeByStore).
   * Optional: without them a store's fee income falls back to the collecting
   * store, which is what it was before.
   */
  dropOffs?: DropOff[];
  /** Cash already carried between the stores (domain/interStore.ts). */
  interStoreTransfers?: InterStoreTransfer[];
  /** Owner only — see firestore.rules' interStoreTransfers block. */
  onRecordInterStoreTransfer?: (t: Omit<InterStoreTransfer, 'id'>) => Promise<void> | void;
  deviceBuyers: DeviceBuyer[];
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  recurringExpenses: RecurringExpense[];
  // The expense ledger's two permissions (services/rbac.ts):
  //   canAddExpense      (expenses.add, owner + manager) — may enter an
  //     expense, and see/edit/delete ONLY the ones they entered themselves.
  //   canViewAllExpenses (expenses.viewAll, owner only) — the full ledger,
  //     its totals and per-category breakdown, plus recurring-template config.
  // An employee/technician holds neither and never sees the tab at all.
  canAddExpense: boolean;
  canViewAllExpenses: boolean;
  currentUserId: string;
  onSaveExpense: (e: Expense, isNew: boolean) => void;
  onDeleteExpense: (e: Expense) => void;
  onSaveRecurringExpense: (r: RecurringExpense, isNew: boolean) => void;
  onDeleteRecurringExpense: (id: string) => void;
  // `enteredAmount` is required for a VARIABLE template and optional for a
  // fixed one — see domain/expenses.ts's buildRecurringExpense.
  onGenerateRecurringExpense: (r: RecurringExpense, period: DuePeriod, enteredAmount?: number) => void;
  onSkipRecurringPeriod: (r: RecurringExpense, periodKey: string) => void;
  onSaveReconciliation: SaveReconciliation;
  defaultOpeningFloat?: number;
  // Profit visibility (reports.profit.summary) and reconcile access
  // (cash.reconcile) are DIFFERENT permissions that happen to both reach this
  // view — an employee commonly has the second without the first. Each tab
  // that reveals revenue/cost/margin/profit is gated on canViewProfit
  // directly, INSIDE this component, rather than trusting that whoever
  // rendered <ReportsView> already restricted what's visible (that
  // ancestor-only gate — cash.reconcile guarding the entire section — is
  // exactly the bug this was added to fix).
  canReconcile: boolean;
  canViewProfit: boolean;
  // reports.profit.detailed — owner by default. A manager may explain a
  // shortfall on the Money Trail without being shown cost or margin per unit,
  // so this gates those two columns and nothing else.
  canViewDetailedProfit?: boolean;
  // Daily History tab — everything that happened on a given day, reusing the
  // same underlying data every other view already reads (no parallel state).
  repairs: Repair[];
  customers: Customer[];
  auditLogs: AuditEntry[];
  activity: ActivityEntry[];
  timeEntries: TimeEntry[];
  users: AppUser[];
  /* ---------------- Multi-store stage 5: whose numbers ---------------- */
  /**
   * The store list, for naming a scope. Empty in a single-store workspace,
   * where the picker renders nothing and every figure is the combined one —
   * i.e. exactly what it is today.
   */
  locations?: Location[];
  /**
   * The SHARED reporting scope (hooks/useReportScope.ts), not this terminal's
   * active store. Deliberately lifted out of this component so the Dashboard,
   * Owner Analytics and these tabs cannot disagree about whose numbers are on
   * screen. Absent/'' means the combined books.
   */
  reportScope?: StoreScope;
  scopeChoices?: StoreScope[];
  onChangeScope?: (s: StoreScope) => void;
  /** An expense's store tag, written by the ledger's picker. */
  onRetagExpense?: (e: Expense, locationId: string) => void;
}

type TabId = 'history' | 'cash' | 'ledger' | 'tax' | 'pnl' | 'expenses' | 'yearend' | 'settlements' | 'belowmin';
const TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
  { id: 'history', label: 'Daily History', icon: <History className="w-4 h-4" /> },
  { id: 'cash', label: 'Cash Reconciliation', icon: <Wallet className="w-4 h-4" /> },
  { id: 'ledger', label: 'Sales Ledger', icon: <ClipboardList className="w-4 h-4" /> },
  { id: 'tax', label: 'Sales Tax', icon: <Receipt className="w-4 h-4" /> },
  { id: 'pnl', label: 'Profit & Loss', icon: <Scale className="w-4 h-4" /> },
  { id: 'expenses', label: 'Expenses', icon: <Banknote className="w-4 h-4" /> },
  { id: 'settlements', label: 'Device Buyer Settlements', icon: <Truck className="w-4 h-4" /> },
  { id: 'belowmin', label: 'Sold Below Minimum', icon: <AlertTriangle className="w-4 h-4" /> },
  { id: 'yearend', label: 'Year-End Export', icon: <FileArchive className="w-4 h-4" /> },
];

const money = (n: number) => `$${(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthStartISO = () => { const d = new Date(); return toISODate(new Date(d.getFullYear(), d.getMonth(), 1)); };

const card = 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl';
const input = 'px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';
const label = 'block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1';

// Which permission each tab actually requires. 'cash' needs cash.reconcile;
// 'expenses' needs EITHER half of the expense split — expenses.add (a manager,
// who gets a "my submitted expenses" view) or expenses.viewAll (the owner, who
// gets the whole ledger). Either is independent of profit visibility, since
// logging spend isn't the same as seeing margin; every other tab (history, tax, pnl, settlements, yearend)
// surfaces revenue/cost/margin/profit and needs canViewProfit
// (reports.profit.summary). Daily History's Sales/Revenue/Gross-Profit block
// and the settlement tab's fee-income totals are why those two are in this
// group, not just the obviously financial pnl/yearend tabs.
const tabAllowed = (id: TabId, perms: { canReconcile: boolean; canViewProfit: boolean; canAddExpense: boolean; canViewAllExpenses: boolean }): boolean => {
  if (id === 'cash') return perms.canReconcile;
  if (id === 'expenses') return perms.canAddExpense || perms.canViewAllExpenses;
  // 'belowmin' is gated on canViewProfit like the rest: a MANAGER holds
  // reports.profit.summary and so sees who is discounting, while the cost,
  // the floor and the gap are stripped from the rows themselves. Employees
  // and technicians hold neither and never see the tab.
  return perms.canViewProfit;
};

export const ReportsView: React.FC<Props> = ({
  salesTransactions, cashReconciliations, storeDrawers, storeLabel, cashSalesFor, inventory, payPeriods, staffBonuses = [], booksStartDate, paidBreakRule = [], settlements, dropOffs, interStoreTransfers = [], onRecordInterStoreTransfer, deviceBuyers, onSaveReconciliation,
  repairs, customers, auditLogs, activity, timeEntries, users, expenses, expenseCategories,
  recurringExpenses, canAddExpense, canViewAllExpenses, currentUserId, canReconcile, canViewProfit,
  canViewDetailedProfit = false,
  onSaveExpense, onDeleteExpense,
  onSaveRecurringExpense, onDeleteRecurringExpense, onGenerateRecurringExpense, onSkipRecurringPeriod,
  locations = [], reportScope = ALL_STORES_SCOPE, scopeChoices = [], onChangeScope, onRetagExpense,
}) => {
  const perms = { canReconcile, canViewProfit, canAddExpense, canViewAllExpenses };
  // A single-store workspace passes neither, and behaves exactly as before.
  const drawers = storeDrawers || cashReconciliations;
  const cashSalesOn = cashSalesFor || ((d: string) => expectedCashForDate(salesTransactions, d));
  const tabs = TABS.filter(t => tabAllowed(t.id, perms));
  // Default to the first tab this role can actually see — never a fixed
  // 'history', which a cash.reconcile-only employee (canViewProfit: false)
  // isn't permitted to view at all.
  const [tab, setTab] = useState<TabId>(() => tabs[0]?.id ?? 'cash');
  // Shared input set for the P&L / settlement / year-end reports.
  //
  // NOTE (deliberate, load-bearing): `expenses` here is the FULL workspace
  // array, never the per-viewer filtered one. The expenses.viewAll split
  // changes who may BROWSE the ledger, not what the accounting includes — net
  // profit must keep subtracting every workspace expense. The own-entries
  // filter lives exclusively in ExpensesTab (via visibleExpensesFor); it must
  // never be applied to ProfitLossInput.
  const fullPlInput: ProfitLossInput = { transactions: salesTransactions, inventory, payPeriods, cashReconciliations, settlements, expenses, expenseCategories, bonuses: staffBonuses, booksStartDate };
  /* ---------------- Multi-store stage 5: whose numbers ----------------
   *
   * ONE place where the scope is applied, and it applies by FILTERING THE
   * INPUT ARRAYS (domain/storeScope.ts) — never by teaching `profitAndLoss`
   * or `salesLedger` what a store is. For the combined books the scoping
   * functions return the very arrays passed in, so there is no second code
   * path that could drift from today's figures.
   *
   * WHICH TABS ARE SCOPED, and the two deliberate exceptions:
   *
   *   Profit & Loss, Year-End, Expenses, Sales Ledger, Sold Below Minimum,
   *   Device Buyer Settlements — scoped. These are the "how did this shop
   *   do" questions the owner asked for.
   *
   *   Sales Tax — NOT scoped, deliberately. One corporation files one HST
   *     return; a per-store remittance figure is not a thing anybody files,
   *     and showing one would invite it being filed.
   *   Cash Reconciliation and Daily History — NOT scoped by this control.
   *     They are ALREADY per store, through stage 2's drawer (`storeDrawers`
   *     / `storeLabel`), which follows the TERMINAL's till rather than the
   *     report scope. Counting a till is a physical act at one shop, and it
   *     must not change because somebody is reading the other shop's P&L.
   */
  const defaultLocationId = useMemo(() => defaultStoreId(locations), [locations]);
  const scopeCtx = useMemo(
    () => ({ locations, timeEntries, paidBreakRule, dropOffs }),
    [locations, timeEntries, paidBreakRule, dropOffs],
  );
  /**
   * ONE SHOP HOLDING THE OTHER'S CASH — derived, never stored.
   *
   * UNSCOPED ON PURPOSE, like the unreconciled-cash flag: a position is a
   * fact about BOTH shops, and the one person who can act on it is looking at
   * whichever store they happen to have selected. Hiding the other half of it
   * behind a filter is how it stays unnoticed.
   */
  const interStorePositionList = useMemo(
    () => interStorePositions(settlements, new Map((dropOffs || []).map(d => [d.id, d])),
      defaultLocationId, interStoreTransfers),
    [settlements, dropOffs, defaultLocationId, interStoreTransfers],
  );
  const plInput = useMemo(
    () => scopeProfitLossInput(fullPlInput, reportScope, scopeCtx),
    // Deps are the pieces of `fullPlInput`, which is rebuilt every render.
    [salesTransactions, inventory, payPeriods, cashReconciliations, settlements, expenses, expenseCategories, staffBonuses, booksStartDate, reportScope, scopeCtx],
  );
  // The sales-side tabs read the same scoped transaction set the P&L does, so
  // a store's ledger can always be added up to its P&L revenue.
  const scopedSales = plInput.transactions;
  const scopedSettlements = plInput.settlements;
  const scopedExpenses = plInput.expenses;
  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {scopeChoices.length > 1 && onChangeScope && (
        <StoreScopePicker
          scope={reportScope} choices={scopeChoices} locations={locations}
          onChange={onChangeScope}
          // Every scoped tab shows the caveat beside its own figures, where it
          // is read; one more copy at the top of the page is noise.
          showNote={false}
          className={`${card} p-4`}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium ${tab === t.id ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'}`}>
            {t.icon} {t.label}
          </button>
        ))}
      </div>
      {/* Every block below re-checks tabAllowed itself — belt and suspenders
          on top of the tabs[] filter above, so this component never renders a
          money figure whose access it hasn't verified directly. */}
      {tab === 'history' && tabAllowed('history', perms) && (
        <DailyHistoryTab
          salesTransactions={salesTransactions} cashReconciliations={drawers}
          storeLabel={storeLabel} cashSalesFor={cashSalesOn}
          repairs={repairs} inventory={inventory} customers={customers} auditLogs={auditLogs} activity={activity}
          timeEntries={timeEntries} users={users} settlements={settlements} booksStartDate={booksStartDate} paidBreakRule={paidBreakRule}
          expenses={expenses} staffBonuses={staffBonuses} canViewDetailedProfit={canViewDetailedProfit}
        />
      )}
      {tab === 'cash' && tabAllowed('cash', perms) && (
        <div className="space-y-4">
          <InterStoreCashPanel positions={interStorePositionList} locations={locations}
            canRecord={!!onRecordInterStoreTransfer} onRecordTransfer={onRecordInterStoreTransfer} />
          <CashReconTab salesTransactions={salesTransactions} cashReconciliations={drawers} storeLabel={storeLabel} cashSalesFor={cashSalesOn} onSave={onSaveReconciliation} />
        </div>
      )}
      {tab === 'tax' && tabAllowed('tax', perms) && <TaxReportTab salesTransactions={salesTransactions} booksStartDate={booksStartDate} />}
      {tab === 'pnl' && tabAllowed('pnl', perms) && <ProfitLossTab plInput={plInput} repairs={repairs} showExpenseCategories={canViewAllExpenses} scope={reportScope} locations={locations} />}
      {tab === 'expenses' && tabAllowed('expenses', perms) && (
        <ExpensesTab
          expenses={scopedExpenses} allExpenses={expenses} categories={expenseCategories} recurringExpenses={recurringExpenses}
          canViewAll={canViewAllExpenses} currentUserId={currentUserId}
          onSaveExpense={onSaveExpense} onDeleteExpense={onDeleteExpense}
          onSaveRecurringExpense={onSaveRecurringExpense} onDeleteRecurringExpense={onDeleteRecurringExpense}
          onGenerateRecurringExpense={onGenerateRecurringExpense} onSkipRecurringPeriod={onSkipRecurringPeriod}
          booksStartDate={booksStartDate}
          scope={reportScope} locations={locations} onRetagExpense={onRetagExpense}
        />
      )}
      {tab === 'settlements' && tabAllowed('settlements', perms) && <SettlementsTab settlements={scopedSettlements} deviceBuyers={deviceBuyers} booksStartDate={booksStartDate} scope={reportScope} locations={locations} />}
      {tab === 'ledger' && tabAllowed('ledger', perms) && (
        <SalesLedgerTab salesTransactions={scopedSales} inventory={inventory}
          canViewCost={canViewDetailedProfit} booksStartDate={booksStartDate}
          scope={reportScope} locations={locations} />
      )}
      {tab === 'belowmin' && tabAllowed('belowmin', perms) && <BelowMinimumTab salesTransactions={scopedSales} canViewCost={canViewDetailedProfit} booksStartDate={booksStartDate} scope={reportScope} locations={locations} />}
      {tab === 'yearend' && tabAllowed('yearend', perms) && <YearEndTab plInput={plInput} showExpenseCategories={canViewAllExpenses} scope={reportScope} locations={locations} />}
    </div>
  );
};

/* ---------------- Daily History ---------------- */
// Gated on canViewProfit (reports.profit.summary), not cash.reconcile — it
// shows Revenue and Gross Profit alongside the day's cash/hours/flags, so it
// needs the profit permission even though an employee can otherwise reach
// this whole view via cash.reconcile alone. Pulls together everything that
// happened on one picked date — the Close Out screen's summary, but for any
// past date, not just today. Every figure is read from the same domain
// functions the other tabs/screens already use (computeAnalytics,
// cashDrawerSummary, entriesOnDate/workedHours) — nothing here is a second
// calculation.
const DailyHistoryTab: React.FC<{
  salesTransactions: SalesTransaction[];
  cashReconciliations: CashReconciliation[];
  repairs: Repair[];
  inventory: InventoryItem[];
  customers: Customer[];
  auditLogs: AuditEntry[];
  activity: ActivityEntry[];
  timeEntries: TimeEntry[];
  users: AppUser[];
  // Device-buyer settlements — fee income only (see domain/analytics.ts), so a
  // day's history reconciles with the P&L tab for the same date.
  settlements: Settlement[];
  booksStartDate?: string;
  paidBreakRule?: PaidBreakRule;
  // The Money Trail's other sources. `expenses` is the FULL workspace array,
  // not the per-viewer filtered one: a manager must be able to account for
  // every dollar that left the till on a short day, and an expense paid in
  // cash is one of the ways it leaves. `staffBonuses` is already filtered by
  // the caller to what this viewer may see (the payroll-visibility rule).
  expenses?: Expense[];
  staffBonuses?: StaffBonus[];
  canViewDetailedProfit?: boolean;
  // Multi-store stage 2: `cashReconciliations` above is already scoped to one
  // store by the caller, and these two say which and supply its takings.
  storeLabel?: string;
  cashSalesFor?: (date: string) => number;
}> = ({ salesTransactions, cashReconciliations, repairs, inventory, customers, auditLogs, activity, timeEntries, users, settlements, booksStartDate, paidBreakRule = [], expenses = [], staffBonuses = [], canViewDetailedProfit = false, storeLabel, cashSalesFor }) => {
  const [date, setDate] = useState(todayISO());
  const now = Date.now();

  // Same sales/profit/repairs-completed math Owner Analytics and Close Out
  // both use — a single-day custom range around the picked date.
  const range = useMemo(() => presetRange('custom', now, { start: date, end: date }), [date, now]);
  const a = useMemo(
    () => computeAnalytics(range, { salesTransactions, repairs, inventory, customers, auditLogs, activity, settlements, booksStartDate }, now),
    [range, salesTransactions, repairs, inventory, customers, auditLogs, activity, settlements, booksStartDate, now],
  );
  const eod = a.eod;

  // Same cash-reconciliation figures the Cash Reconciliation tab / Close Out
  // read for a day — the saved record (if any) plus that day's cash sales.
  const cashSalesOn = cashSalesFor || ((d: string) => expectedCashForDate(salesTransactions, d));
  const cashSales = useMemo(() => cashSalesOn(date), [cashSalesOn, date]);
  const recon = cashReconciliations.find(r => r.date === date);
  // Same carry-over the POS/Close Out read: a day with no record of its
  // own inherits the previous day's till, and stays open if that day was
  // never closed. Without this, viewing a day the shop simply hadn't
  // opened yet showed a $0 drawer that had never been counted.
  const carry = useMemo(() => drawerCarryOver(cashReconciliations, date, cashSalesOn), [cashReconciliations, cashSalesOn, date]);
  const drawer = useMemo(() => cashDrawerSummary(recon, cashSales, carry), [recon, cashSales, carry]);
  const reconciled = !!recon?.reconciledAt;
  // Derived, never read off the record: an offline merge write cannot
  // recompute the day's totals, so the stored variance can lag until the next
  // online write (domain/reports.ts's recomputedVariance).
  const variance = recomputedVariance(recon, cashSales);
  const varianceOk = Math.abs(variance) < 0.005;

  // Same per-shift data the Time Clock's Daily Hours view reads — just scoped
  // to entries whose clock-in falls on this one date instead of a range.
  const nameById = useMemo(() => new Map(users.map(u => [u.id, u.email.split('@')[0]])), [users]);
  const dayEntries = useMemo(() => entriesOnDate(timeEntries, date), [timeEntries, date]);
  const hoursByUser = useMemo(() => {
    const byUser = new Map<string, number>();
    for (const e of dayEntries) byUser.set(e.userId, (byUser.get(e.userId) || 0) + workedHours(e, now, paidBreakRule));
    return [...byUser.entries()]
      .map(([userId, hours]) => ({ userId, name: nameById.get(userId) || userId, hours }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }, [dayEntries, nameById, now]);

  // A shift that started this day and still has no clock-out — same
  // isMissedClockOut concept the Time Clock view flags, scoped to this date
  // rather than "still open as of right now."
  const missedThatDay = useMemo(() => dayEntries.filter(e => !e.clockOut), [dayEntries]);

  const isToday = date === todayISO();

  // Sales that went out under the device's minimum on this date. Trimmed for
  // anyone without cost access: the seller, device and price stay, the floor,
  // cost and gap are REMOVED from the row rather than hidden by the markup.
  const belowFloorRows = useMemo(
    () => trimBelowFloorRows(belowFloorSales(salesTransactions, { start: date, end: date }), canViewDetailedProfit),
    [salesTransactions, date, canViewDetailedProfit],
  );
  const belowFloorLabel = belowFloorCountLabel(belowFloorRows.length);

  /* --- The Money Trail ------------------------------------------------- */
  // ONE time-ordered list of every money movement on the picked date, built
  // by domain/dayLedger.ts. The walk above it uses the SAME expectedEndingCash
  // the drawer screen uses, off the parts — never the stored expectedCash,
  // which an offline merge write leaves stale.
  const [cashOnlyView, setCashOnlyView] = useState(true);
  const [walkFilter, setWalkFilter] = useState<WalkLine | null>(null);

  const allRows = useMemo(() => trimForViewer(buildDayLedger({
    date, sales: salesTransactions, recon, expenses, settlements, bonuses: staffBonuses, booksStartDate,
  }), { canSeeCost: canViewDetailedProfit }),
  [date, salesTransactions, recon, expenses, settlements, staffBonuses, booksStartDate, canViewDetailedProfit]);

  const walk = useMemo(() => shortfallWalk(recon, cashSales, drawer.openingFloat), [recon, cashSales, drawer.openingFloat]);
  const facts = useMemo(() => dayLedgerFacts(allRows, recon, carry), [allRows, recon, carry]);

  const shownRows = useMemo(() => {
    const scoped = walkFilter ? rowsForWalkLine(allRows, walkFilter) : allRows;
    return cashOnlyView ? cashOnly(scoped) : scoped;
  }, [allRows, walkFilter, cashOnlyView]);

  const handleExportTrail = () => {
    // The SAME rows the screen shows, already permission-trimmed — the export
    // cannot reveal a column the viewer isn't allowed to see.
    triggerDownload(`day-money-trail-${date}.csv`, toCSV(ledgerCsvRows(shownRows)), 'text/csv;charset=utf-8;');
  };

  return (
    <div className="space-y-6">
      {/* Which store's cash this day's drawer figures below belong to. The
          sales/profit/hours figures on this screen are still shop-wide. */}
      <StoreBanner storeLabel={storeLabel} what="cash drawer, money trail and variance below are this store's" />
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <label className={label}>Date</label>
            <input type="date" max={todayISO()} value={date} onChange={e => setDate(e.target.value)} className={input} />
          </div>
          {!isToday && (
            <button onClick={() => setDate(todayISO())} className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">Jump to today</button>
          )}
        </div>
      </div>

      {/* --- Sales & repairs -------------------------------------------------- */}
      <div className={`${card} p-5`}>
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">Sales & Repairs</h3>
        {/* BELOW-MINIMUM SALES, where the owner already looks each day rather
            than on a screen of their own. Managers see the count and the
            seller; only cost-visible viewers see the floor, the cost and the
            gap (domain/priceFloor.ts's trimBelowFloorRows). */}
        {belowFloorLabel && (
          <div className="mb-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-900/20 px-3 py-2">
            <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">{belowFloorLabel}</p>
            <ul className="mt-1 space-y-0.5">
              {belowFloorRows.map(r => (
                <li key={`${r.transactionId}:${r.lineIndex}`} className="text-[11px] text-rose-700/80 dark:text-rose-300/80">
                  {r.device} · {money(r.salePrice)}{r.seller ? ` · ${r.seller.split('@')[0]}` : ' · unattributed'}
                  {r.gap != null && <span className="font-medium"> · {money(r.gap)} under minimum</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Stat label="Sales" value={String(eod.sales)} />
          <Stat label="Revenue" value={money(eod.revenue)} />
          <Stat label="Gross Profit" value={money(eod.grossProfit)} tone={eod.grossProfit >= 0 ? 'good' : 'bad'} />
          <Stat label="Repairs Completed" value={String(eod.repairsCompleted)} />
        </div>
      </div>

      {/* --- Cash reconciliation ------------------------------------------------ */}
      <div className={`${card} p-5`}>
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3 flex items-center gap-2">Cash Drawer <StoreTag storeLabel={storeLabel} /></h3>
        {!drawer.opened ? (
          <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" /> Drawer was never opened this day.
          </div>
        ) : reconciled ? (
          <div className="flex flex-wrap items-center gap-4">
            <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${varianceOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
              {varianceOk ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              Reconciled{varianceOk ? ' — balanced' : ` — ${variance > 0 ? 'over' : 'short'} ${money(Math.abs(variance))}`}
            </span>
            <span className="text-xs text-slate-400">
              Opening {money(drawer.openingFloat)} · Cash in {money(drawer.cashIn)} · Cash out {money(drawer.cashOut)} · Expected {money(drawer.expected)} · Counted {money(recon?.countedCash || 0)}
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-amber-600 dark:text-amber-400">
            <LockOpen className="w-4 h-4" /> Not reconciled — opening {money(drawer.openingFloat)}, expected {money(drawer.expected)}
          </div>
        )}
      </div>

      {/* --- Money Trail ------------------------------------------------------ */}
      {/* Why this exists: a short drawer used to be a dead end — this tab
          showed totals and nothing else. One list, one walk, one day. */}
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Money Trail</h3>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-xs font-medium">
              <button onClick={() => setCashOnlyView(true)} className={`px-3 py-1.5 ${cashOnlyView ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>Cash only</button>
              <button onClick={() => setCashOnlyView(false)} className={`px-3 py-1.5 ${!cashOnlyView ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>All money</button>
            </div>
            <button onClick={handleExportTrail} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
              <Download className="w-3.5 h-3.5" /> Export day (CSV)
            </button>
          </div>
        </div>

        {/* The walk, top to bottom. Every line filters the list below it. */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800 mb-4">
          {walk.steps.map(step => (
            <button
              key={step.key}
              onClick={() => setWalkFilter(walkFilter === step.key ? null : step.key)}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm text-left ${walkFilter === step.key ? 'bg-indigo-50 dark:bg-indigo-900/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>
              <span className={`${step.op === '=' ? 'font-semibold text-slate-700 dark:text-slate-200' : 'text-slate-600 dark:text-slate-300'}`}>
                {step.op !== '=' && <span className="text-slate-400 mr-1.5">{step.op}</span>}{step.label}
              </span>
              <span className={`tabular-nums font-semibold ${step.key === 'variance' ? (step.amount < 0 ? 'text-rose-600 dark:text-rose-400' : step.amount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400') : 'text-slate-900 dark:text-white'}`}>
                {step.amount < 0 ? `−${money(Math.abs(step.amount))}` : money(step.amount)}
              </span>
            </button>
          ))}
        </div>

        {/* Facts to CHECK. Never an accusation — nothing here names a suspect
            or implies one; each line is something a person can go and look at. */}
        {walk.counted_ && Math.abs(walk.variance) >= 0.005 && (
          <div className="mb-4 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 space-y-1">
            <p className="font-semibold">Worth checking</p>
            {facts.unattributedCount > 0 && (
              <p>{facts.unattributedCount} drawer {facts.unattributedCount === 1 ? 'entry has' : 'entries have'} nobody recorded against {facts.unattributedCount === 1 ? 'it' : 'them'} — {money(facts.unattributedTotal)} in total.</p>
            )}
            {facts.noNoteCount > 0 && <p>{facts.noNoteCount} drawer {facts.noNoteCount === 1 ? 'entry has' : 'entries have'} no note.</p>}
            {facts.afterReconcile.length > 0 && (
              <p>{facts.afterReconcile.length} {facts.afterReconcile.length === 1 ? 'movement was' : 'movements were'} logged after the drawer was counted.</p>
            )}
            {facts.previousDayNeverClosed && <p>The drawer was never closed on {facts.previousDayDate}, so this day started from a till nobody counted.</p>}
            {facts.unattributedCount === 0 && facts.noNoteCount === 0 && facts.afterReconcile.length === 0 && !facts.previousDayNeverClosed && (
              <p>Nothing unusual in the record — every movement has a person, a time and a note.</p>
            )}
          </div>
        )}

        {walkFilter && (
          <button onClick={() => setWalkFilter(null)} className="mb-2 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
            Showing {walk.steps.find(x => x.key === walkFilter)?.label} only — show everything
          </button>
        )}

        {shownRows.length === 0 ? (
          <p className="text-sm text-slate-400">No money moved on this day{cashOnlyView ? ' in cash' : ''}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-slate-400 text-left">
                  <th className="py-1.5 pr-3 font-medium">Time</th>
                  <th className="py-1.5 pr-3 font-medium">What</th>
                  <th className="py-1.5 pr-3 font-medium">Who</th>
                  <th className="py-1.5 pr-3 font-medium">Method</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Amount</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Cash effect</th>
                  {canViewDetailedProfit && <th className="py-1.5 font-medium text-right">Margin</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {shownRows.map(r => (
                  <tr key={r.id} className="align-top">
                    <td className="py-1.5 pr-3 text-slate-500 tabular-nums whitespace-nowrap">
                      {r.at == null ? '—' : new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-700 dark:text-slate-200">
                      {r.label}
                      {r.voided && <span className="ml-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">voided</span>}
                      {r.returned && <span className="ml-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">returned</span>}
                      {r.note && <span className="block text-[11px] text-slate-400">{r.note}</span>}
                      {r.link && <span className="block text-[11px] text-slate-400">{r.link.type} · {r.link.id.slice(0, 12)}</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-500">
                      {/* Unattributed is stated, never guessed at. */}
                      {r.who || <span className="italic text-slate-400">unattributed</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-500">{r.method === 'none' ? '—' : r.method}</td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${r.amount < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>
                      {r.amount === 0 ? '—' : r.amount < 0 ? `−${money(Math.abs(r.amount))}` : money(r.amount)}
                    </td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${r.cashAmount < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-slate-300'}`}>
                      {r.cashAmount === 0 ? '—' : r.cashAmount < 0 ? `−${money(Math.abs(r.cashAmount))}` : money(r.cashAmount)}
                    </td>
                    {canViewDetailedProfit && (
                      <td className="py-1.5 text-right tabular-nums text-slate-500">{r.margin == null ? '—' : money(r.margin)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* --- Hours worked --------------------------------------------------- */}
      <div className={`${card} p-5`}>
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">Hours Worked</h3>
        {hoursByUser.length === 0 ? (
          <p className="text-sm text-slate-400">No shifts recorded this day.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {hoursByUser.map(h => (
              <div key={h.userId} className="flex items-center justify-between py-1.5 text-sm">
                <span className="text-slate-700 dark:text-slate-200 capitalize">{h.name}</span>
                <span className="font-semibold text-slate-900 dark:text-white tabular-nums">{h.hours.toFixed(2)} hrs</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* --- Flags ------------------------------------------------------------ */}
      <div className={`${card} p-5`}>
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">Flags</h3>
        {missedThatDay.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="w-4 h-4" /> Nothing flagged for this day.</div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {missedThatDay.map(e => (
              <li key={e.id} className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {nameById.get(e.userId) || e.userId} never clocked out this day.
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string; tone?: 'good' | 'bad' }> = ({ label: l, value, tone }) => (
  <div>
    <p className="text-[11px] uppercase tracking-wide text-slate-400">{l}</p>
    <p className={`text-xl font-bold tabular-nums ${tone === 'good' ? 'text-emerald-600 dark:text-emerald-400' : tone === 'bad' ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>{value}</p>
  </div>
);

/* ---------------- Cash reconciliation ---------------- */
const num = (v: string) => parseFloat(v) || 0;

const BreakdownRow: React.FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
    <span>{label}</span><span>{value < 0 ? `−${money(Math.abs(value))}` : money(value)}</span>
  </div>
);

// Editable list of cash-drawer entries (amount + note). Its date + who-logged-it
// come from the parent reconciliation record, so each row is just money leaving.
const EntryList: React.FC<{ title: string; entries: CashDrawerEntry[]; onChange: (e: CashDrawerEntry[]) => void; notePlaceholder: string }> = ({ title, entries, onChange, notePlaceholder }) => {
  const set = (id: string, patch: Partial<CashDrawerEntry>) => onChange(entries.map(e => e.id === id ? { ...e, ...patch } : e));
  const total = sumDrawerEntries(entries);
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{title}</span>
        <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{money(total)}</span>
      </div>
      {entries.map(e => (
        <div key={e.id} className="flex items-center gap-2">
          <input type="number" step="0.01" min="0" value={e.amount || ''} onChange={ev => set(e.id, { amount: num(ev.target.value) })} placeholder="0.00" className={`${input} w-24`} />
          <input value={e.note || ''} onChange={ev => set(e.id, { note: ev.target.value })} placeholder={notePlaceholder} className={`${input} flex-1 min-w-0`} />
          <button onClick={() => onChange(entries.filter(x => x.id !== e.id))} className="p-1.5 text-slate-400 hover:text-rose-500" aria-label="Remove entry"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      <button onClick={() => onChange([...entries, { id: newId(), amount: 0 }])} className="flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
        <Plus className="w-3.5 h-3.5" /> Add entry
      </button>
    </div>
  );
};

const CashReconTab: React.FC<{
  salesTransactions: SalesTransaction[];
  cashReconciliations: CashReconciliation[];
  onSave: SaveReconciliation;
  // Multi-store stage 2: one store's records, named, with its own takings.
  storeLabel?: string;
  cashSalesFor?: (date: string) => number;
}> = ({ salesTransactions, cashReconciliations, onSave, storeLabel, cashSalesFor }) => {
  const [date, setDate] = useState(todayISO());
  const cashSalesOn = cashSalesFor || ((d: string) => expectedCashForDate(salesTransactions, d));
  const cashSales = useMemo(() => cashSalesOn(date), [cashSalesOn, date]);
  const saved = cashReconciliations.find(r => r.date === date);
  // Cash taken in after this day was counted. The sale still counts as that
  // day's revenue and profit — this is only about the money not having been in
  // the drawer at count time, which is otherwise an unexplainable variance.
  const afterClose = useMemo(
    () => cashSalesAfterClose(salesTransactions, date, saved?.reconciledAt),
    [salesTransactions, date, saved?.reconciledAt],
  );
  // The drawer must have been explicitly opened for this day; otherwise we flag
  // it rather than silently assuming a starting float.
  const wasOpened = !!saved?.openedAt;

  const [openingFloat, setOpeningFloat] = useState('');
  const [cashIn, setCashIn] = useState<CashDrawerEntry[]>([]);
  const [cashOut, setCashOut] = useState<CashDrawerEntry[]>([]);
  const [withdrawals, setWithdrawals] = useState<CashDrawerEntry[]>([]);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  // Reload the editable fields whenever the selected day (or its saved record) changes.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (loadedFor !== date) {
    setLoadedFor(date);
    // Only prefill the float from a real open/save — never a silent default.
    setOpeningFloat(saved?.openingFloat != null ? String(saved.openingFloat) : '');
    setCashIn(saved?.cashIn ? saved.cashIn.map(e => ({ ...e })) : []);
    setCashOut(saved?.cashOut ? saved.cashOut.map(e => ({ ...e })) : []);
    setWithdrawals(saved?.withdrawals ? saved.withdrawals.map(e => ({ ...e })) : []);
    // A day may already have cash movements logged but not yet been counted —
    // leave the count blank in that case so it still reads as un-reconciled.
    setCounted(saved && saved.countedCash != null ? String(saved.countedCash) : '');
    setNote(saved?.note || '');
  }

  const openingNum = num(openingFloat);
  const cashInTotal = sumDrawerEntries(cashIn);
  const cashOutTotal = sumDrawerEntries(cashOut);
  const withdrawalTotal = sumDrawerEntries(withdrawals);
  const expected = expectedEndingCash({ openingFloat: openingNum, cashSales, cashIn: cashInTotal, cashOut: cashOutTotal, withdrawals: withdrawalTotal });
  const countedNum = num(counted);
  const { variance, direction } = reconcileCash(countedNum, expected);
  const hasCount = counted.trim() !== '';
  // A discrepancy (over/short) must be explained before it can be saved.
  const needsNote = hasCount && direction !== 'balanced' && !note.trim();
  const canSave = hasCount && !needsNote;
  // Is this about to CLOSE a drawer that is currently open for today?
  // Counting a past day, or re-counting an already-closed one, is routine —
  // this is only the case that ends the live shift.
  const closesLiveDrawer = hasCount && date === todayISO() && !!saved?.openedAt && !saved?.reconciledAt;

  const cleanEntries = (list: CashDrawerEntry[]) => list.filter(e => (e.amount || 0) > 0).map(e => ({ id: e.id, amount: e.amount, note: e.note?.trim() || undefined }));

  const base = () => ({
    date,
    openingFloat: openingNum,
    cashIn: cleanEntries(cashIn), cashOut: cleanEntries(cashOut), withdrawals: cleanEntries(withdrawals),
    note: note.trim() || undefined,
  });

  // Save corrections WITHOUT counting — so fixing a float, a cash entry or the
  // variance note on today never closes the live drawer. Omitting countedCash
  // is what tells App.tsx not to stamp reconciledAt.
  const saveEdits = () => onSave(base());

  const save = () => {
    if (!canSave) return;
    if (closesLiveDrawer && !window.confirm(
      `This will CLOSE today's drawer.\n\nSaving a count reconciles the day: the register stops reading as open and the till is recorded as counted at ${money(countedNum)}. Only do this at the end of the shift.\n\nTo just save a correction to the float, an entry or the note, use "Save changes" instead — it leaves the drawer open.`,
    )) return;
    onSave({ ...base(), countedCash: countedNum });
  };

  return (
    <div className="space-y-6">
      <div className={`${card} p-5 space-y-4`}>
        {afterClose > 0 && (
          <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-indigo-50 dark:bg-indigo-900/20 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/40">
            <Banknote className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>{money(afterClose)} in cash sales came in after this day was counted.</strong>{' '}
              Those sales still count toward the day's revenue and profit — but that cash wasn't in the drawer when you
              counted it, so expect the till to run over by this amount. Re-count and save again to fold it in.
            </span>
          </div>
        )}
        {!wasOpened && (
          <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/40">
            <DoorOpen className="w-4 h-4 shrink-0 mt-0.5" />
            <span>The drawer wasn't opened for this day, so no starting float was recorded. Enter the float you started with below before reconciling — don't leave it assumed.</span>
          </div>
        )}
        <StoreBanner storeLabel={storeLabel} what="this store's drawer. Counting here closes THIS store's day." />
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className={label}>Date</label>
            <input type="date" max={todayISO()} value={date} onChange={e => setDate(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Opening float{wasOpened ? '' : ' (not opened)'}</label>
            <input type="number" step="0.01" min="0" value={openingFloat} onChange={e => setOpeningFloat(e.target.value)} placeholder="0.00" className={input} />
          </div>
          <div>
            <label className={label}>Counted cash in till</label>
            <input type="number" step="0.01" min="0" value={counted} onChange={e => setCounted(e.target.value)} placeholder="0.00" className={input} />
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-4">
          <EntryList title="Cash in (top-ups / tips)" entries={cashIn} onChange={setCashIn} notePlaceholder="Reason, e.g. change top-up" />
          <EntryList title="Cash paid out (expenses)" entries={cashOut} onChange={setCashOut} notePlaceholder="Reason, e.g. courier COD" />
          <EntryList title="Withdrawals to owner (pulls / deposits)" entries={withdrawals} onChange={setWithdrawals} notePlaceholder="Note, e.g. bank deposit" />
        </div>

        {/* Expected-ending breakdown */}
        <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-4 py-3 text-sm space-y-1">
          <BreakdownRow label="Opening float" value={openingNum} />
          <BreakdownRow label="+ Cash sales" value={cashSales} />
          {cashInTotal > 0 && <BreakdownRow label="+ Cash in (manual)" value={cashInTotal} />}
          <BreakdownRow label="− Cash paid out" value={-cashOutTotal} />
          <BreakdownRow label="− Withdrawals to owner" value={-withdrawalTotal} />
          <div className="flex items-center justify-between pt-1 border-t border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100">
            <span>Expected ending cash</span><span>{money(expected)}</span>
          </div>
        </div>

        {hasCount && (
          <div className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${
            direction === 'balanced' ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300'
            : 'bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300'}`}>
            {direction === 'balanced'
              ? <><CheckCircle2 className="w-4 h-4" /> Balanced — till matches expected cash.</>
              : <><AlertTriangle className="w-4 h-4" /> {direction === 'over' ? 'Over' : 'Short'} by {money(Math.abs(variance))} (counted {money(countedNum)} vs expected {money(expected)}).</>}
          </div>
        )}

        <div>
          <label className={label}>Note {hasCount && direction !== 'balanced' ? '(required — explain the variance)' : '(optional)'}</label>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="e.g. $5 float miscount; card tip paid out in cash"
            className={`${input} w-full resize-y ${needsNote ? 'ring-2 ring-amber-400 border-amber-400' : ''}`} />
          {needsNote && <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">A note is required to save an over/short count.</p>}
        </div>

        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-400">
            {saved?.reconciledAt
              ? `Reconciled by ${saved.reconciledByEmail || saved.reconciledBy} · ${new Date(saved.reconciledAt).toLocaleString()}`
              : saved
                ? 'Open — cash movements logged, not yet reconciled.'
                : 'Not yet reconciled for this day.'}
          </p>
          <div className="flex items-center gap-2">
            {/* Saving an edit is separate from counting, on purpose: the two
                used to be the same button, so correcting a note on today also
                closed the live drawer. */}
            <button onClick={saveEdits} title="Save the float, entries and note without counting — leaves the drawer open"
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400">
              <Save className="w-4 h-4" /> Save changes
            </button>
            <button onClick={save} disabled={!canSave} title={needsNote ? 'Add a note explaining the variance first' : !hasCount ? 'Enter the counted cash to close this day' : undefined} className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
              <Save className="w-4 h-4" /> {saved?.reconciledAt ? 'Update' : closesLiveDrawer ? 'Count & close drawer' : 'Save'} reconciliation
            </button>
          </div>
        </div>
      </div>

      <CashHistory cashReconciliations={cashReconciliations} salesTransactions={salesTransactions} cashSalesFor={cashSalesOn} onPick={setDate} />
    </div>
  );
};

// Cash history — lives on the Cash Reconciliation tab (gated by
// cash.reconcile, which an employee legitimately holds). Full audit trail per
// day: opening float, cash in / out / withdrawals, closing count, variance
// and the variance note — no revenue/cost/margin figure, so no extra
// profit gate is needed here. Defaults to the last 30 days with a control to
// widen the window (90 / 365 / all).
const RANGES: { days: number; label: string }[] = [
  { days: 30, label: '30 days' }, { days: 90, label: '90 days' }, { days: 365, label: '1 year' }, { days: 0, label: 'All' },
];
const CashHistory: React.FC<{ cashReconciliations: CashReconciliation[]; salesTransactions: SalesTransaction[]; cashSalesFor?: (date: string) => number; onPick: (date: string) => void }> = ({ cashReconciliations, salesTransactions, cashSalesFor, onPick }) => {
  const cashSalesOn = cashSalesFor || ((d: string) => expectedCashForDate(salesTransactions, d));
  const [days, setDays] = useState(30);
  const cutoff = useMemo(() => {
    if (!days) return '';
    const d = new Date(); d.setDate(d.getDate() - (days - 1));
    return toISODate(d);
  }, [days]);
  const rows = useMemo(
    () => [...cashReconciliations].filter(r => !cutoff || r.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date)),
    [cashReconciliations, cutoff],
  );
  return (
    <div className={`${card} p-5`}>
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Cash history</h3>
        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-xs">
          {RANGES.map(r => (
            <button key={r.days} onClick={() => setDays(r.days)}
              className={`px-2.5 py-1 font-medium ${days === r.days ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>{r.label}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-400 py-4 text-center">No cash records in this range.</p>
      ) : (
        <div className="overflow-x-auto"><table className="w-full text-sm whitespace-nowrap">
          <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
            <th className="text-left py-2">Date</th><th className="text-right py-2">Opening</th><th className="text-right py-2">Cash in</th><th className="text-right py-2">Cash out</th><th className="text-right py-2">Withdrawn</th><th className="text-right py-2">Counted</th><th className="text-right py-2">Variance</th><th className="text-left py-2 pl-4">Note</th><th className="text-left py-2">Status</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map(r => {
              const reconciled = !!r.reconciledAt;
              // Derived per row rather than read off the record — an offline
              // merge write leaves the stored variance stale until the next
              // online write rewrites it.
              const variance = recomputedVariance(r, cashSalesOn(r.date));
              return (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40" onClick={() => onPick(r.date)}>
                  <td className="py-2 font-medium text-slate-700 dark:text-slate-200">{r.date}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{r.openedAt || r.openingFloat != null ? money(r.openingFloat || 0) : <span className="text-amber-500" title="Drawer not opened">—</span>}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(sumDrawerEntries(r.cashIn))}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(sumDrawerEntries(r.cashOut))}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(sumDrawerEntries(r.withdrawals))}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{reconciled && r.countedCash != null ? money(r.countedCash) : <span className="text-slate-400">—</span>}</td>
                  {reconciled && r.countedCash != null
                    ? <td className={`py-2 text-right font-semibold ${Math.abs(variance) < 0.005 ? 'text-emerald-600' : 'text-amber-600 dark:text-amber-400'}`}>{variance > 0 ? '+' : ''}{money(variance)}</td>
                    : <td className="py-2 text-right text-slate-400">—</td>}
                  <td className="py-2 pl-4 text-slate-500 dark:text-slate-400 truncate max-w-[220px]">{r.note || '—'}</td>
                  <td className="py-2">
                    {reconciled
                      ? <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Reconciled</span>
                      : <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">Open</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}
    </div>
  );
};

/* ---------------- Sales tax remittance ---------------- */
const TaxReportTab: React.FC<{ salesTransactions: SalesTransaction[]; booksStartDate?: string }> = ({ salesTransactions, booksStartDate }) => {
  const [start, setStart] = useState(monthStartISO());
  const [end, setEnd] = useState(todayISO());
  const [grouping, setGrouping] = useState<TaxGrouping>('month');
  const report = useMemo(() => taxRemittance(salesTransactions, start, end, grouping, booksStartDate), [salesTransactions, start, end, grouping, booksStartDate]);

  const exportCsv = () => {
    const csv = toCSV(taxReportCsvRows(report));
    triggerDownload(`tax-remittance_${report.start}_to_${report.end}.csv`, csv, 'text/csv;charset=utf-8;');
  };

  return (
    <div className="space-y-6">
      <div className={`${card} p-5 space-y-4`}>
        <div className="flex flex-wrap items-end gap-4">
          <div><label className={label}>From</label><input type="date" value={start} onChange={e => setStart(e.target.value)} className={input} /></div>
          <div><label className={label}>To</label><input type="date" value={end} onChange={e => setEnd(e.target.value)} className={input} /></div>
          <div>
            <label className={label}>Group by</label>
            <div className="flex gap-1">
              {(['month', 'quarter'] as TaxGrouping[]).map(g => (
                <button key={g} onClick={() => setGrouping(g)} className={`px-3 py-2 rounded-lg text-sm font-medium capitalize ${grouping === g ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>{g}</button>
              ))}
            </div>
          </div>
          <button onClick={exportCsv} disabled={report.rows.length === 0} className="ml-auto flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white">
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </div>
        {report.clampedToBooksStart && <BooksStartNote from={report.start} />}
        <p className="text-xs text-slate-400">
          Tax collected on recognized sales only — voided, returned and not-yet-settled layaway sales are excluded. Repairs don't collect sales tax separately, so all remittable tax comes from sales.
        </p>
      </div>

      <div className={`${card} p-5`}>
        <div className="flex items-baseline justify-between mb-4">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Tax collected · {report.start} → {report.end}</h3>
          <div className="text-right">
            <p className="text-xs text-slate-400">Total tax collected</p>
            <p className="text-2xl font-bold text-slate-900 dark:text-white">{money(report.totalTaxCollected)}</p>
          </div>
        </div>
        {report.rows.length === 0 ? (
          <p className="text-sm text-slate-400 py-6 text-center">No sales with tax in this range.</p>
        ) : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
              <th className="text-left py-2">Period</th><th className="text-right py-2">Taxable sales</th><th className="text-right py-2">Tax collected</th><th className="text-right py-2">Sales</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {report.rows.map(r => (
                <tr key={r.key}>
                  <td className="py-2 font-medium text-slate-700 dark:text-slate-200">{r.label}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(r.taxableSales)}</td>
                  <td className="py-2 text-right font-semibold text-slate-800 dark:text-slate-100">{money(r.taxCollected)}</td>
                  <td className="py-2 text-right text-slate-400">{r.salesCount}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t-2 border-slate-200 dark:border-slate-700 font-bold">
              <td className="py-2 text-slate-800 dark:text-slate-100">Total</td>
              <td className="py-2 text-right text-slate-800 dark:text-slate-100">{money(report.totalTaxableSales)}</td>
              <td className="py-2 text-right text-slate-800 dark:text-slate-100">{money(report.totalTaxCollected)}</td>
              <td className="py-2 text-right text-slate-500 dark:text-slate-400">{report.totalSalesCount}</td>
            </tr></tfoot>
          </table></div>
        )}
      </div>
    </div>
  );
};

/* ---------------- Date-range picker (shared) ---------------- */
const RangeControls: React.FC<{ start: string; end: string; setStart: (v: string) => void; setEnd: (v: string) => void; children?: React.ReactNode }> = ({ start, end, setStart, setEnd, children }) => (
  <div className="flex flex-wrap items-end gap-4">
    <div><label className={label}>From</label><input type="date" value={start} onChange={e => setStart(e.target.value)} className={input} /></div>
    <div><label className={label}>To</label><input type="date" value={end} onChange={e => setEnd(e.target.value)} className={input} /></div>
    {children}
  </div>
);

// `negative` = a cost (shown in parentheses, red). `income` = money coming IN
// on a line that sits among costs (shown plain, green) — used for the store's
// drop-off service fees, which the device buyer owes the STORE and which
// therefore raise net profit rather than reduce it.
const PLRow: React.FC<{ label: string; value: number; negative?: boolean; income?: boolean; bold?: boolean; total?: boolean }> = ({ label, value, negative, income, bold, total }) => (
  <div className={`flex items-center justify-between py-1.5 ${total ? 'border-t-2 border-slate-200 dark:border-slate-700 mt-1 pt-2' : ''}`}>
    <span className={`${bold || total ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'}`}>{label}</span>
    <span className={`tabular-nums ${bold || total ? 'font-bold' : ''} ${negative ? 'text-rose-600 dark:text-rose-400' : income ? 'text-emerald-600 dark:text-emerald-400' : total && value < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-800 dark:text-slate-100'}`}>
      {negative ? `(${money(value)})` : money(value)}
    </span>
  </div>
);

/* ---------------- Profit & Loss ---------------- */
// showExpenseCategories === the viewer holds expenses.viewAll. When false (a
// manager) the per-category expense rows collapse into one "Expenses" line —
// the ARITHMETIC is unchanged: pl.expenses is still the full workspace expense
// total and pl.netProfit still subtracts it. The split governs who may browse
// the ledger, not what the accounting includes.

// Shown whenever a chosen range reaches back before the books start date and
// was pulled forward. Saying it out loud is the point: a total that silently
// covers fewer days than its own date controls claim is exactly the kind of
// figure an owner would act on without noticing.
const BooksStartNote: React.FC<{ from: string }> = ({ from }) => (
  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-2">
    Figures start {from} (books start date) — earlier records are excluded from totals, but are still there and searchable.
  </p>
);

const ProfitLossTab: React.FC<{
  plInput: ProfitLossInput; repairs: Repair[]; showExpenseCategories: boolean;
  scope: StoreScope; locations: Location[];
}> = ({ plInput, repairs, showExpenseCategories, scope, locations }) => {
  const [start, setStart] = useState(monthStartISO());
  const [end, setEnd] = useState(todayISO());
  const pl = useMemo(() => profitAndLoss(plInput, start, end), [plInput, start, end]);
  // WARRANTY COST — reporting only, and deliberately NOT part of the maths
  // above. A warranty repair's parts and labour already reach the P&L through
  // the repairs path; the repairs path is AUTHORITATIVE for the money, and
  // this row exists so the owner can see how much of it was warranty work,
  // dated by the day the repair was COMPLETED rather than the day the device
  // was sold. Subtracting it here would count the same dollars twice.
  const warranty = useMemo(() => warrantyCostRows(repairs, pl.start, pl.end), [repairs, pl.start, pl.end]);
  const warrantyTotal = useMemo(() => Math.round(warranty.reduce((n, r) => n + r.cost, 0) * 100) / 100, [warranty]);
  // THE SCOPE GOES IN THE FILE, AS THE FIRST ROW AND IN THE FILENAME. A P&L
  // CSV gets emailed to an accountant detached from the screen it was exported
  // from; one that does not say it is a single store, before company overhead,
  // reads as the whole company's books.
  const exportCsv = () => triggerDownload(
    `profit-loss_${isAllStores(scope) ? 'all-stores' : scopeLabel(scope, locations).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${pl.start}_to_${pl.end}.csv`,
    toCSV([
      { Line: 'Scope', Amount: scopeHeading(scope, locations) },
      ...profitLossCsvRows(pl, showExpenseCategories),
      // NOTE: this row used `label`/`value` while every other row uses
      // `Line`/`Amount`. `toCSV` unions the keys it is given, so the export
      // carried two extra empty columns and put the warranty figure in its
      // own. Corrected here while adding the scope row above.
      { Line: 'Warranty work (informational — already in cost of goods via repairs)', Amount: warrantyTotal.toFixed(2) },
    ]),
    'text/csv;charset=utf-8;',
  );

  return (
    <div className="space-y-6">
      <div className={`${card} p-5`}>
        <RangeControls start={start} end={end} setStart={setStart} setEnd={setEnd}>
          <button onClick={exportCsv} className="ml-auto flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white">
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </RangeControls>
      </div>
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Profit &amp; Loss · {pl.start} → {pl.end}</h3>
          {/* On the report itself, not only on the picker above it: this is
              the block that gets screenshotted and forwarded. */}
          <ScopeBadge scope={scope} locations={locations} />
        </div>
        {pl.clampedToBooksStart && <BooksStartNote from={pl.start} />}
        <div className="mb-3"><ScopeNote scope={scope} /></div>
        <div className="text-sm">
          <PLRow label="Revenue" value={pl.revenue} />
          <PLRow label="Cost of goods sold" value={pl.costOfGoods} negative />
          <PLRow label="Gross profit" value={pl.grossProfit} bold />
          {/* Under a store scope this is the share of each paid period that
              the person's STAMPED shifts (stage 3) put at this store. The
              paid total is never re-priced — the shares are shares of it. */}
          <PLRow label={isAllStores(scope) ? 'Payroll' : 'Payroll (this store\'s stamped shifts)'} value={pl.payroll} negative />
          {/* Separate from Payroll (hours × rate, which the accountant
              reconciles against timesheets) and from Expenses (whose Wages
              category is excluded from the P&L by design).
              A BONUS CARRIES NO STORE and is treated as a company cost, so
              under a store scope this line is always zero and says why rather
              than looking like a month with no bonuses paid. */}
          <PLRow label={isAllStores(scope) ? 'Staff bonuses' : 'Staff bonuses (company — see All stores)'} value={pl.bonuses} negative />
          {showExpenseCategories
            ? pl.expensesByCategory.map(c => (
                <PLRow key={c.category} label={`Expense: ${c.label}${c.excludedFromPL ? ' (informational)' : ''}`} value={c.total} negative={!c.excludedFromPL} />
              ))
            : <PLRow label="Expenses" value={pl.expenses} negative />}
          {/* The two online-selling costs, each on its OWN line — shipping
              is never rolled into the platform fee, which is what makes
              "what does selling on Best Buy actually cost" answerable. */}
          <PLRow label="Platform fees" value={pl.platformFees} negative />
          <PLRow label="Shipping" value={pl.shipping} negative />
          <PLRow label="Device buyer service fees (income)" value={pl.deviceBuyerFeeIncome} income />
          <PLRow label="Net profit" value={pl.netProfit} total />
        </div>
        {/* Below the total on purpose: it is not a deduction, it is a view of
            money already counted. */}
        {warranty.length > 0 && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-sm">
            <PLRow label={`Warranty work (${warranty.length}) — informational`} value={warrantyTotal} />
            <p className="text-xs text-slate-400 mt-1">{WARRANTY_COST_PL_NOTE}</p>
          </div>
        )}
        <p className="mt-3 text-xs text-slate-400">
          Recognized sales only (voided, returned and not-yet-settled layaway sales excluded). The store finances the device buyer: only the service fee it charges is income. The principal the buyer repays is a receivable being settled — never revenue, never profit — and financed devices are the buyer's, so they are not store inventory or cost of goods.
        </p>
      </div>
    </div>
  );
};

/* ---------------- Device buyer settlement history ---------------- */
const SettlementsTab: React.FC<{
  settlements: Settlement[]; deviceBuyers: DeviceBuyer[]; booksStartDate?: string;
  scope: StoreScope; locations: Location[];
}> = ({ settlements, deviceBuyers, booksStartDate, scope, locations }) => {
  const [start, setStart] = useState(monthStartISO());
  const [end, setEnd] = useState(todayISO());
  const h = useMemo(() => settlementHistory(settlements, deviceBuyers, start, end, booksStartDate), [settlements, deviceBuyers, start, end, booksStartDate]);
  const exportCsv = () => {
    const rows = h.lines.map(l => ({
      Date: l.date, DeviceBuyer: l.buyerName,
      'Service fee (income)': l.totalFees.toFixed(2),
      'Principal repaid': l.totalPrincipal.toFixed(2),
      'Settlement total': l.totalAmount.toFixed(2),
      Model: l.legacy ? 'Prior model (as recorded)' : 'Buyer owes store',
    }));
    rows.push({
      Date: 'Total', DeviceBuyer: '',
      'Service fee (income)': h.totalFees.toFixed(2),
      'Principal repaid': h.totalPrincipal.toFixed(2),
      'Settlement total': h.totalAmount.toFixed(2),
      Model: '',
    });
    rows.unshift({
      Date: 'Scope', DeviceBuyer: scopeHeading(scope, locations),
      'Service fee (income)': '', 'Principal repaid': '', 'Settlement total': '', Model: '',
    });
    triggerDownload(`device buyer-settlements_${h.start}_to_${h.end}.csv`, toCSV(rows), 'text/csv;charset=utf-8;');
  };

  return (
    <div className="space-y-6">
      <div className={`${card} p-5`}>
        <RangeControls start={start} end={end} setStart={setStart} setEnd={setEnd}>
          <button onClick={exportCsv} disabled={h.count === 0} className="ml-auto flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white">
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </RangeControls>
      </div>

      <div className={`${card} p-5`}>
        <div className="flex items-baseline justify-between mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Device buyer settlements · {h.start} → {h.end}</h3>
            <ScopeBadge scope={scope} locations={locations} />
          </div>
          <div className="text-right"><p className="text-xs text-slate-400">Service fees (income)</p><p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{money(h.totalFees)}</p></div>
        </div>
        {h.perBuyer.length === 0 ? <p className="text-sm text-slate-400 py-6 text-center">No settlements in this range.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
              <th className="text-left py-2">Device buyer</th><th className="text-right py-2">Settlements</th><th className="text-right py-2">Service fee</th><th className="text-right py-2">Principal</th><th className="text-right py-2">Total</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {h.perBuyer.map(r => (
                <tr key={r.buyerId}>
                  <td className="py-2 font-medium text-slate-700 dark:text-slate-200">{r.buyerName}</td>
                  <td className="py-2 text-right text-slate-400">{r.settlementCount}{r.legacyCount > 0 ? ` (${r.legacyCount} prior model)` : ''}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(r.totalFees)}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(r.totalPrincipal)}</td>
                  <td className="py-2 text-right font-semibold text-slate-800 dark:text-slate-100">{money(r.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t-2 border-slate-200 dark:border-slate-700 font-bold">
              <td className="py-2 text-slate-800 dark:text-slate-100">Total</td><td></td>
              <td className="py-2 text-right text-slate-800 dark:text-slate-100">{money(h.totalFees)}</td>
              <td className="py-2 text-right text-slate-800 dark:text-slate-100">{money(h.totalPrincipal)}</td>
              <td className="py-2 text-right text-slate-800 dark:text-slate-100">{money(h.totalAmount)}</td>
            </tr></tfoot>
          </table></div>
        )}
      </div>

      {h.lines.length > 0 && (
        <div className={`${card} p-5`}>
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">Individual settlements</h3>
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
              <th className="text-left py-2">Date</th><th className="text-left py-2">Device buyer</th><th className="text-right py-2">Service fee</th><th className="text-right py-2">Principal</th><th className="text-right py-2">Total</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {h.lines.map(l => (
                <tr key={l.id}>
                  <td className="py-2 text-slate-500 dark:text-slate-400">{l.date}</td>
                  <td className="py-2 text-slate-700 dark:text-slate-200">
                    {l.buyerName}
                    {l.legacy && <span className="ml-2 text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400" title="Recorded under the prior model (store reimbursed the device buyer) — shown exactly as originally recorded.">prior model</span>}
                  </td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(l.totalFees)}</td>
                  <td className="py-2 text-right text-slate-500 dark:text-slate-400">{money(l.totalPrincipal)}</td>
                  <td className="py-2 text-right font-semibold text-slate-800 dark:text-slate-100">{money(l.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      )}
    </div>
  );
};

/* ---------------- Year-end accountant export ---------------- */
const YearEndTab: React.FC<{
  plInput: ProfitLossInput; showExpenseCategories: boolean;
  scope: StoreScope; locations: Location[];
}> = ({ plInput, showExpenseCategories, scope, locations }) => {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const summary = useMemo(() => yearEndSummary(plInput, year), [plInput, year]);
  const years = Array.from({ length: 6 }, (_, i) => thisYear - i);
  // Same reasoning as the P&L export: this file is handed to an accountant,
  // so it states its scope before it states a single figure.
  const exportCsv = () => triggerDownload(
    `year-end-summary_${isAllStores(scope) ? 'all-stores' : scopeLabel(scope, locations).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${year}.csv`,
    toCSV([
      { Metric: 'Scope', Value: scopeHeading(scope, locations) },
      ...yearEndCsvRows(summary, showExpenseCategories),
    ]),
    'text/csv;charset=utf-8;',
  );

  const rows: { label: string; value: number; strong?: boolean }[] = [
    { label: 'Revenue', value: summary.revenue },
    { label: 'Cost of goods sold', value: summary.costOfGoods },
    { label: 'Gross profit', value: summary.grossProfit, strong: true },
    { label: 'Payroll paid', value: summary.payrollPaid },
    { label: 'Staff bonuses paid', value: summary.bonuses },
    ...(showExpenseCategories
      ? summary.expensesByCategory.map(c => ({ label: `Expense: ${c.label}${c.excludedFromPL ? ' (informational)' : ''}`, value: c.total }))
      : [{ label: 'Expenses', value: summary.expenses }]),
    { label: 'Platform fees', value: summary.platformFees },
    { label: 'Shipping', value: summary.shipping },
    { label: 'Device buyer service fees (income)', value: summary.deviceBuyerFeeIncome },
    { label: 'Net profit', value: summary.netProfit, strong: true },
    { label: 'Sales tax collected', value: summary.salesTaxCollected },
  ];

  return (
    <div className="space-y-6">
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className={label}>Year</label>
            <select value={year} onChange={e => setYear(parseInt(e.target.value, 10))} className={input}>
              {years.map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          <button onClick={exportCsv} className="ml-auto flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white">
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </div>
        {summary.clampedToBooksStart && <BooksStartNote from={summary.figuresStart} />}
        <p className="mt-3 text-xs text-slate-400">One consolidated annual summary to hand to your accountant — revenue, profit, payroll, cash expenses, device buyer service fee income and sales tax collected for {year}.</p>
      </div>
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">{year} year-end summary</h3>
          <ScopeBadge scope={scope} locations={locations} />
        </div>
        <div className="mb-3"><ScopeNote scope={scope} /></div>
        <div className="text-sm">
          {rows.map(r => (
            <div key={r.label} className="flex items-center justify-between py-1.5">
              <span className={r.strong ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'}>{r.label}</span>
              <span className={`tabular-nums ${r.strong ? 'font-bold' : ''} text-slate-800 dark:text-slate-100`}>{money(r.value)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ---------------- Expenses ---------------- */
const PAYMENT_METHOD_LABEL: Record<ExpensePaymentMethod, string> = {
  cash: 'Cash', card: 'Card', etransfer: 'E-transfer', debit: 'Debit', other: 'Other',
};
const FREQUENCY_LABEL: Record<RecurringFrequency, string> = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };

/** How a template's amount reads in a list: a real figure for a fixed one,
 * "amount varies" for a variable one (with its estimate marked as a hint, so
 * it can never be mistaken for the figure that will post). */
const recurringAmountLabel = (r: RecurringExpense): string =>
  isVariableRecurring(r)
    ? (r.estimatedAmount ? `amount varies (~${money(r.estimatedAmount)})` : 'amount varies')
    : money(r.amount);

const emptyExpenseDraft = (categories: ExpenseCategory[]): Omit<Expense, 'id' | 'enteredBy' | 'enteredByEmail' | 'createdAt'> => ({
  date: todayISO(), amount: 0, category: categories.find(c => !c.archived)?.key || 'other', paymentMethod: 'cash', payee: '', note: '',
});

/**
 * WHICH STORE A COST BELONGS TO. MULTI-STORE STAGE 5.
 *
 * DELIBERATELY STARTS UNSET, WITH NO PRE-SELECTION. A defaulted tag is how
 * rent ends up on the wrong store, and nothing in a stored expense says
 * whether a $400 parts order was for the Brampton bench or a bulk buy for
 * both. The person entering it is the only one who knows, so they are asked,
 * and Save stays disabled until they answer.
 *
 * Company is an option, not a fallback: it means the cost belongs to NEITHER
 * shop (the app's own running costs, overseas parts orders, the owner's pay)
 * and is why a store's P&L and the combined one differ.
 *
 * Renders nothing in a single-store workspace — there is no question to ask.
 */
const ExpenseStoreField: React.FC<{
  locations: Location[];
  value?: string;
  onChange: (id: string) => void;
}> = ({ locations, value, onChange }) => {
  const options = expenseScopeOptions(locations);
  if (!options.length || options.length === 1) return null;
  return (
    <div className="col-span-2">
      <label className={label}>Which store does this cost belong to?</label>
      <select
        value={value || ''}
        onChange={e => onChange(e.target.value)}
        className={`${input} w-full ${!value ? 'ring-2 ring-amber-400' : ''}`}
      >
        {/* Not a selectable value: it is the "you have not answered" state. */}
        <option value="">— pick one —</option>
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      {!value && <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">{EXPENSE_STORE_REQUIRED}</p>}
      {value === COMPANY_LOCATION_ID && (
        <p className="text-[11px] text-slate-400 mt-1">
          A company cost appears in the combined P&amp;L only, never in one store's.
        </p>
      )}
    </div>
  );
};

const ExpenseModal: React.FC<{
  categories: ExpenseCategory[];
  initial?: Expense;
  locations: Location[];
  onClose: () => void;
  onSave: (e: Expense, isNew: boolean) => void;
}> = ({ categories, initial, locations, onClose, onSave }) => {
  const [draft, setDraft] = useState(initial || { id: newId(), ...emptyExpenseDraft(categories), enteredBy: '', enteredByEmail: '', createdAt: 0 } as Expense);
  useEscapeKey(onClose);
  const activeCategories = categories.filter(c => !c.archived || c.key === draft.category);
  const needsStore = expenseNeedsStore(draft, locations);
  const save = () => { if (draft.amount > 0 && draft.category && !needsStore) { onSave(draft, !initial); onClose(); } };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-3">
        <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">{initial ? 'Edit expense' : 'Add expense'}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={label}>Date</label><input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} className={`${input} w-full`} /></div>
          <div><label className={label}>Amount ($)</label><input type="number" min={0} step={0.01} value={draft.amount || ''} onChange={e => setDraft(d => ({ ...d, amount: parseFloat(e.target.value) || 0 }))} className={`${input} w-full`} /></div>
          <div>
            <label className={label}>Category</label>
            <select value={draft.category} onChange={e => setDraft(d => ({ ...d, category: e.target.value }))} className={`${input} w-full`}>
              {activeCategories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            {/* The Wages category is excludeFromPL — it is informational only,
                so hourly payroll (already subtracted from the pay-period
                records) is not counted twice. A BONUS logged here therefore
                never reduces net profit, which is a silent loss of real
                money. Say so at the point of entry. */}
            {activeCategories.find(c => c.key === draft.category)?.excludeFromPL && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                This category is informational — it does not reduce net profit. For a staff bonus, use Staff → Add bonus instead so it counts in profit.
              </p>
            )}
          </div>
          <div>
            <label className={label}>Payment method</label>
            <select value={draft.paymentMethod} onChange={e => setDraft(d => ({ ...d, paymentMethod: e.target.value as ExpensePaymentMethod }))} className={`${input} w-full`}>
              {Object.entries(PAYMENT_METHOD_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="col-span-2"><label className={label}>Payee / vendor (optional)</label><input value={draft.payee || ''} onChange={e => setDraft(d => ({ ...d, payee: e.target.value }))} className={`${input} w-full`} /></div>
          <div className="col-span-2"><label className={label}>Note (optional)</label><input value={draft.note || ''} onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} className={`${input} w-full`} /></div>
          <ExpenseStoreField locations={locations} value={draft.locationId} onChange={id => setDraft(d => ({ ...d, locationId: id }))} />
        </div>
        {draft.paymentMethod === 'cash' && !initial && (
          <p className="text-xs text-amber-600 dark:text-amber-400">This will also log a cash-out entry against {draft.date}'s drawer.</p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
          <button onClick={save} disabled={!(draft.amount > 0) || needsStore} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">Save</button>
        </div>
      </div>
    </div>
  );
};

const RecurringModal: React.FC<{
  categories: ExpenseCategory[];
  locations: Location[];
  onClose: () => void;
  onSave: (r: RecurringExpense, isNew: boolean) => void;
}> = ({ categories, locations, onClose, onSave }) => {
  const [draft, setDraft] = useState<Omit<RecurringExpense, 'id' | 'createdBy' | 'createdByEmail' | 'createdAt'>>({
    category: categories.find(c => !c.archived)?.key || 'other', amount: 0, amountMode: 'fixed', paymentMethod: 'etransfer',
    payee: '', note: '', frequency: 'monthly', startDate: todayISO(), active: true,
  });
  useEscapeKey(onClose);
  const variable = draft.amountMode === 'variable';
  // A fixed template needs its amount up front; a variable one deliberately
  // has none — its estimate is optional and is only ever a prefill hint.
  // The store tag is required on the same terms as a one-off expense: rent is
  // the canonical recurring cost AND the canonical per-store one, and an
  // untagged template would post an untagged expense every month.
  const valid = (variable || draft.amount > 0) && !expenseNeedsStore(draft, locations);
  const save = () => {
    if (!valid) return;
    // Never carry a stale fixed amount onto a variable template: `amount` is
    // forced to 0 so nothing downstream can mistake it for a real figure.
    const next = variable
      ? { ...draft, amount: 0, estimatedAmount: draft.estimatedAmount && draft.estimatedAmount > 0 ? draft.estimatedAmount : undefined }
      : { ...draft, estimatedAmount: undefined };
    onSave({ id: newId(), createdBy: '', createdByEmail: '', createdAt: 0, ...next }, true);
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-3">
        <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">New recurring expense</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>Amount type</label>
            <select value={draft.amountMode || 'fixed'} onChange={e => setDraft(d => ({ ...d, amountMode: e.target.value as RecurringAmountMode }))} className={`${input} w-full`}>
              <option value="fixed">Fixed — same every period</option>
              <option value="variable">Variable — enter each period</option>
            </select>
          </div>
          {variable ? (
            <div><label className={label}>Typical amount ($, optional)</label><input type="number" min={0} step={0.01} value={draft.estimatedAmount || ''} onChange={e => setDraft(d => ({ ...d, estimatedAmount: parseFloat(e.target.value) || 0 }))} className={`${input} w-full`} /></div>
          ) : (
            <div><label className={label}>Amount ($)</label><input type="number" min={0} step={0.01} value={draft.amount || ''} onChange={e => setDraft(d => ({ ...d, amount: parseFloat(e.target.value) || 0 }))} className={`${input} w-full`} /></div>
          )}
          <div>
            <label className={label}>Frequency</label>
            <select value={draft.frequency} onChange={e => setDraft(d => ({ ...d, frequency: e.target.value as RecurringFrequency }))} className={`${input} w-full`}>
              {Object.entries(FREQUENCY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className={label}>Category</label>
            <select value={draft.category} onChange={e => setDraft(d => ({ ...d, category: e.target.value }))} className={`${input} w-full`}>
              {categories.filter(c => !c.archived).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label className={label}>Payment method</label>
            <select value={draft.paymentMethod} onChange={e => setDraft(d => ({ ...d, paymentMethod: e.target.value as ExpensePaymentMethod }))} className={`${input} w-full`}>
              {Object.entries(PAYMENT_METHOD_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div><label className={label}>Start date</label><input type="date" value={draft.startDate} onChange={e => setDraft(d => ({ ...d, startDate: e.target.value }))} className={`${input} w-full`} /></div>
          <div><label className={label}>Payee / vendor (optional)</label><input value={draft.payee || ''} onChange={e => setDraft(d => ({ ...d, payee: e.target.value }))} className={`${input} w-full`} /></div>
          <ExpenseStoreField locations={locations} value={draft.locationId} onChange={id => setDraft(d => ({ ...d, locationId: id }))} />
        </div>
        <p className="text-xs text-slate-400">
          {variable
            ? `Each ${draft.frequency === 'monthly' ? 'month' : draft.frequency === 'yearly' ? 'year' : 'week'} from ${draft.startDate} this appears in the Expenses tab as "amount needed" — nothing is posted until you enter the real figure. The typical amount is only a prefill hint.`
            : `One expense will be generated per ${draft.frequency === 'monthly' ? 'month' : draft.frequency === 'yearly' ? 'year' : 'week'} starting ${draft.startDate} — you'll approve or skip each period from the Expenses tab.`}
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
          <button onClick={save} disabled={!valid} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">Create</button>
        </div>
      </div>
    </div>
  );
};

/**
 * The "enter the actual amount" step for a VARIABLE recurring bill (utilities,
 * phone, card fees). This modal is the only way such a period becomes a real
 * Expense — nothing auto-posts, so an unentered bill can never land in the P&L
 * at a guessed figure. The last few posted amounts are shown so an unusual
 * bill is obvious at a glance.
 */
const VariableAmountModal: React.FC<{
  recurring: RecurringExpense;
  period: DuePeriod;
  categoryLabel: string;
  recentAmounts: number[];
  onClose: () => void;
  onConfirm: (amount: number) => void;
}> = ({ recurring, period, categoryLabel, recentAmounts, onClose, onConfirm }) => {
  // Prefilled from the template's estimate purely as a convenience — the value
  // still has to be confirmed by a person before anything posts.
  const [amount, setAmount] = useState<number>(recurring.estimatedAmount || 0);
  useEscapeKey(onClose);
  const valid = amount > 0;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-3">
        <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">Enter amount</h3>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {categoryLabel}{recurring.payee ? ` · ${recurring.payee}` : ''} — period {period.key} ({period.date})
        </p>
        <div>
          <label className={label}>Actual amount ($)</label>
          <input autoFocus type="number" min={0} step={0.01} value={amount || ''} onChange={e => setAmount(parseFloat(e.target.value) || 0)} className={`${input} w-full`} />
        </div>
        {recentAmounts.length > 0 && (
          <p className="text-xs text-slate-400">Last {recentAmounts.length}: {recentAmounts.map(a => money(a)).join(', ')}</p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
          <button onClick={() => { if (valid) { onConfirm(amount); onClose(); } }} disabled={!valid} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">Save expense</button>
        </div>
      </div>
    </div>
  );
};

const ExpensesTab: React.FC<{
  expenses: Expense[];
  categories: ExpenseCategory[];
  recurringExpenses: RecurringExpense[];
  /** expenses.viewAll — the owner. False for a manager, whose view is scoped
   * to "my submitted expenses": no workspace total, no category breakdown,
   * no recurring-template configuration. */
  canViewAll: boolean;
  currentUserId: string;
  onSaveExpense: (e: Expense, isNew: boolean) => void;
  onDeleteExpense: (e: Expense) => void;
  onSaveRecurringExpense: (r: RecurringExpense, isNew: boolean) => void;
  onDeleteRecurringExpense: (id: string) => void;
  onGenerateRecurringExpense: (r: RecurringExpense, period: DuePeriod, enteredAmount?: number) => void;
  onSkipRecurringPeriod: (r: RecurringExpense, periodKey: string) => void;
  booksStartDate?: string;
  /* ---------------- Multi-store stage 5 ---------------- */
  /**
   * `expenses` is this tab's SCOPED list (the same filtering the P&L uses), so
   * the ledger a store shows always adds up to that store's P&L expense line.
   * `allExpenses` is the unfiltered workspace array, used ONLY by the "needs a
   * store" panel: untagged rows are precisely the ones a scoped list cannot
   * show, and hiding them behind the filter is how they stay untagged forever.
   */
  allExpenses?: Expense[];
  scope?: StoreScope;
  locations?: Location[];
  onRetagExpense?: (e: Expense, locationId: string) => void;
}> = ({ expenses, categories, recurringExpenses, canViewAll, currentUserId, onSaveExpense, onDeleteExpense, onSaveRecurringExpense, onDeleteRecurringExpense, onGenerateRecurringExpense, onSkipRecurringPeriod, booksStartDate, allExpenses, scope = ALL_STORES_SCOPE, locations = [], onRetagExpense }) => {
  const [start, setStart] = useState(monthStartISO());
  const [end, setEnd] = useState(todayISO());
  const [editing, setEditing] = useState<Expense | null | 'new'>(null);
  const [addingRecurring, setAddingRecurring] = useState(false);
  const [enteringVariable, setEnteringVariable] = useState<{ r: RecurringExpense; p: DuePeriod } | null>(null);

  const viewer = { id: currentUserId, canViewAll };
  // The browse scope: everything for an owner, own entries only for a manager
  // (keyed on the server-stamped enteredBy). NOTE this filter is confined to
  // this list — the P&L input upstream keeps the full array.
  const visible = useMemo(() => visibleExpensesFor(expenses, viewer), [expenses, currentUserId, canViewAll]);
  const inRange = useMemo(() => visible.filter(e => e.date >= start && e.date <= end).sort((a, b) => b.date.localeCompare(a.date)), [visible, start, end]);
  const total = inRange.reduce((s, e) => s + e.amount, 0);
  const categoryLabel = (key: string) => categories.find(c => c.key === key)?.label || key;

  const storeOf = (e: Expense) => (e.locationId
    ? locationName(locations, e.locationId)
    : (locations.length ? 'Not set' : ''));
  const exportCsv = () => {
    const rows = inRange.map(e => ({ Date: e.date, Category: categoryLabel(e.category), Amount: e.amount.toFixed(2), 'Payment method': PAYMENT_METHOD_LABEL[e.paymentMethod], Payee: e.payee || '', Note: e.note || '', ...(locations.length ? { Store: storeOf(e) } : {}) }));
    triggerDownload(`expenses_${start}_to_${end}.csv`, toCSV(
      locations.length ? [{ Date: 'Scope', Category: scopeHeading(scope, locations) }, ...rows] : rows,
    ), 'text/csv;charset=utf-8;');
  };

  /**
   * EXPENSES THAT HAVE NOT BEEN TOLD WHERE THEY BELONG.
   *
   * These read as the DEFAULT store in a per-store P&L (domain/storeScope.ts),
   * so no figure is missing — but any of them that are really company costs
   * are sitting on Brampton's bottom line, and the owner is the only person
   * who can say which. So they get their own panel with a one-tap retag,
   * drawn from the UNSCOPED array and shown whatever scope is selected: a row
   * that needs attention must not be hidden by the filter that makes it
   * matter. Owner-only, like the rest of the full ledger.
   */
  const needsStore = useMemo(
    () => (canViewAll && locations.length
      ? untaggedExpenses(allExpenses || expenses).sort((a, b) => b.date.localeCompare(a.date))
      : []),
    [allExpenses, expenses, canViewAll, locations.length],
  );

  const now = Date.now();
  // Recurring templates are owner-only configuration, so a manager never sees
  // the due list or the template list at all.
  const dueByRecurring = useMemo(
    () => canViewAll
      ? recurringExpenses.filter(r => r.active).map(r => ({ r, due: duePeriodsFor(r, now, booksStartDate) })).filter(x => x.due.length > 0)
      : [],
    [recurringExpenses, now, canViewAll],
  );

  return (
    <div className="space-y-6">
      <div className={`${card} p-5`}>
        <RangeControls start={start} end={end} setStart={setStart} setEnd={setEnd}>
          <button onClick={() => setEditing('new')} className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white"><Plus className="w-4 h-4" /> Add expense</button>
          <button onClick={exportCsv} disabled={inRange.length === 0} className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white"><Download className="w-4 h-4" /> Export CSV</button>
        </RangeControls>
      </div>

      {dueByRecurring.length > 0 && (
        <div className={`${card} p-5`}>
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3 flex items-center gap-2"><Repeat className="w-4 h-4 text-indigo-500" /> Recurring expenses due</h3>
          <div className="space-y-2">
            {dueByRecurring.map(({ r, due }) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0">
                <span className="text-sm text-slate-700 dark:text-slate-200">
                  {categoryLabel(r.category)}{r.payee ? ` · ${r.payee}` : ''} — {recurringAmountLabel(r)}/{FREQUENCY_LABEL[r.frequency].toLowerCase()}
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  {due.map(p => (
                    <span key={p.key} className={`inline-flex items-center gap-1 text-xs rounded-full pl-2 pr-1 py-0.5 ${isVariableRecurring(r) ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200' : 'bg-slate-100 dark:bg-slate-800'}`}>
                      {p.key}
                      {isVariableRecurring(r) ? (
                        // Variable: reads as "amount needed", never a one-click
                        // generate. Nothing posts until a figure is typed.
                        <button onClick={() => setEnteringVariable({ r, p })} className="ml-1 px-1.5 py-0.5 rounded-full font-medium text-amber-800 dark:text-amber-100 hover:underline">Amount needed</button>
                      ) : (
                        <button onClick={() => onGenerateRecurringExpense(r, p)} title="Generate this period" className="p-1 text-emerald-600 hover:text-emerald-700"><CheckCircle2 className="w-3.5 h-3.5" /></button>
                      )}
                      {/* Skipping is one shared path for both modes. */}
                      <button onClick={() => onSkipRecurringPeriod(r, p.key)} title="Skip this period" className="p-1 text-slate-400 hover:text-rose-500"><SkipForward className="w-3.5 h-3.5" /></button>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {needsStore.length > 0 && onRetagExpense && (
        <div className={`${card} p-5 border-amber-300 dark:border-amber-700`}>
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-1 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-500" /> {needsStore.length} expense{needsStore.length === 1 ? '' : 's'} with no store
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
            These are counted in the combined P&amp;L and, because they have no tag, in {locationName(locations, defaultStoreId(locations)) || 'the default store'}'s.
            Anything that really belongs to neither shop should be tagged Company, which takes it out of both stores and leaves it in the combined figures.
          </p>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {needsStore.map(e => (
              <div key={e.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="text-xs text-slate-400 tabular-nums w-20 shrink-0">{e.date}</span>
                <span className="text-sm text-slate-700 dark:text-slate-200 min-w-0 truncate flex-1">
                  {categoryLabel(e.category)}{e.payee ? ` · ${e.payee}` : ''}
                </span>
                <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{money(e.amount)}</span>
                <select
                  defaultValue=""
                  onChange={ev => { if (ev.target.value) onRetagExpense(e, ev.target.value); }}
                  className={`${input} py-1 text-xs`}
                  aria-label={`Tag the ${e.date} expense`}
                >
                  <option value="">Tag as…</option>
                  {expenseScopeOptions(locations).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className={`${card} p-5`}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">{canViewAll ? 'Expenses' : 'My submitted expenses'} · {start} → {end}</h3>
            {locations.length > 0 && <ScopeBadge scope={scope} locations={locations} />}
          </div>
          {/* The workspace expense total is part of expenses.viewAll — a
              manager sees their own rows but no aggregate spend figure. */}
          {canViewAll && <span className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">{money(total)}</span>}
        </div>
        {inRange.length === 0 ? (
          <p className="text-sm text-slate-400 py-6 text-center">{canViewAll ? 'No expenses in this range.' : 'You have not submitted any expenses in this range.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 pr-3 font-medium">Date</th><th className="py-2 pr-3 font-medium">Category</th>
                <th className="py-2 pr-3 font-medium">Payee</th><th className="py-2 pr-3 font-medium">Method</th>
                {locations.length > 0 && <th className="py-2 pr-3 font-medium">Store</th>}
                <th className="py-2 px-2 font-medium text-right">Amount</th><th className="py-2 pl-2 font-medium text-right">Actions</th>
              </tr></thead>
              <tbody>
                {inRange.map(e => (
                  <tr key={e.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 pr-3 text-slate-600 dark:text-slate-300 tabular-nums">{e.date}</td>
                    <td className="py-2 pr-3 text-slate-700 dark:text-slate-200">{categoryLabel(e.category)}{e.recurringId && <Repeat className="w-3 h-3 inline ml-1 text-indigo-400" aria-label="recurring" />}</td>
                    <td className="py-2 pr-3 text-slate-500 dark:text-slate-400">{e.payee || '—'}</td>
                    <td className="py-2 pr-3 text-slate-500 dark:text-slate-400">{PAYMENT_METHOD_LABEL[e.paymentMethod]}</td>
                    {locations.length > 0 && (
                      <td className={`py-2 pr-3 ${e.locationId ? 'text-slate-500 dark:text-slate-400' : 'text-amber-600 dark:text-amber-400 font-medium'}`}>{storeOf(e)}</td>
                    )}
                    <td className="py-2 px-2 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-100">{money(e.amount)}</td>
                    <td className="py-2 pl-2 text-right">
                      {/* Redundant with the list filter above (a manager only
                          ever sees their own rows) but stated explicitly so the
                          UI can never offer an action the rules would reject. */}
                      {canMutateExpense(e, viewer) && (<>
                        <button onClick={() => setEditing(e)} className="p-1 text-slate-400 hover:text-indigo-600"><Pencil className="w-3.5 h-3.5" /></button>
                        <button onClick={() => onDeleteExpense(e)} className="p-1 text-slate-400 hover:text-rose-500"><Trash2 className="w-3.5 h-3.5" /></button>
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canViewAll && <div className={`${card} p-5`}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2"><Repeat className="w-4 h-4 text-indigo-500" /> Recurring templates</h3>
          <button onClick={() => setAddingRecurring(true)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-indigo-600"><Plus className="w-3.5 h-3.5" /> New</button>
        </div>
        {recurringExpenses.length === 0 ? (
          <p className="text-sm text-slate-400 py-2">No recurring expenses set up — rent, subscriptions, etc. can auto-generate here each period.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recurringExpenses.map(r => (
              <div key={r.id} className="flex items-center justify-between py-2 gap-2">
                <span className={`text-sm ${r.active ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 line-through'}`}>
                  {categoryLabel(r.category)}{r.payee ? ` · ${r.payee}` : ''} — {recurringAmountLabel(r)}/{FREQUENCY_LABEL[r.frequency].toLowerCase()}
                  {/* Named on the template, because this is what every future
                      month it posts will be tagged with. */}
                  {locations.length > 0 && (
                    <span className={r.locationId ? 'text-slate-400' : 'text-amber-600 dark:text-amber-400'}>
                      {' · '}{r.locationId ? locationName(locations, r.locationId) : 'no store set'}
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  <button onClick={() => onSaveRecurringExpense({ ...r, active: !r.active }, false)} className="text-xs text-slate-500 hover:text-indigo-600">{r.active ? 'Pause' : 'Resume'}</button>
                  <button onClick={() => onDeleteRecurringExpense(r.id)} className="p-1 text-slate-400 hover:text-rose-500"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>}

      {editing && (
        <ExpenseModal
          categories={categories}
          initial={editing === 'new' ? undefined : editing}
          locations={locations}
          onClose={() => setEditing(null)}
          onSave={onSaveExpense}
        />
      )}
      {addingRecurring && (
        <RecurringModal categories={categories} locations={locations} onClose={() => setAddingRecurring(false)} onSave={onSaveRecurringExpense} />
      )}
      {enteringVariable && (
        <VariableAmountModal
          recurring={enteringVariable.r} period={enteringVariable.p}
          categoryLabel={categoryLabel(enteringVariable.r.category)}
          recentAmounts={lastAmountsForRecurring(expenses, enteringVariable.r.id)}
          onClose={() => setEnteringVariable(null)}
          onConfirm={amount => onGenerateRecurringExpense(enteringVariable.r, enteringVariable.p, amount)}
        />
      )}
    </div>
  );
};


/* ---------------- Sold below minimum ---------------- */

/**
 * Every sale that went out under the device's minimum price, over a range./* ---------------- Sales Ledger ---------------- */

/**
 * EVERY SALE, LINE BY LINE — what the accountant asks for and what nothing
 * here produced. Tax and P&L are totals; this is the detail behind them.
 *
 * THE FIGURES COME FROM domain/salesLedger.ts, which walks exactly the
 * populations the P&L walks and reads tax exactly as recorded, so this tab, the
 * P&L tab and the Sales Tax tab cannot drift apart. A test pins that.
 *
 * WHO SEES WHAT. A manager (reports.profit.summary) gets the dates, items,
 * customers, sellers, prices, tax and the payment split — everything needed to
 * explain a day's takings. Cost and profit are REMOVED FROM THE ROWS by
 * trimLedger, not hidden by this markup, so the CSV cannot leak what the screen
 * withholds. Only reports.profit.detailed sees them. Employees and technicians
 * never see the tab at all (tabAllowed gates it on canViewProfit).
 */
const KIND_FILTERS: { id: LedgerLineKind; label: string }[] = [
  { id: 'device', label: 'Devices' },
  { id: 'accessory', label: 'Accessories' },
  { id: 'service', label: 'Repairs / services' },
];
const PAYMENT_FILTERS: { id: string; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'card', label: 'Card' },
  { id: 'mixed', label: 'Mixed' },
  { id: 'etransfer', label: 'E-Transfer' },
];

const monthOf = (iso: string) => iso.slice(0, 7);
const monthBounds = (ym: string): { start: string; end: string } => {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${ym}-01`, end: `${ym}-${String(last).padStart(2, '0')}` };
};

const SalesLedgerTab: React.FC<{
  salesTransactions: SalesTransaction[];
  inventory: InventoryItem[];
  canViewCost: boolean;
  booksStartDate?: string;
  scope: StoreScope;
  locations: Location[];
}> = ({ salesTransactions, inventory, canViewCost, booksStartDate, scope, locations }) => {
  // Defaults to THIS MONTH, which is what somebody opening the tab wants nine
  // times out of ten; the custom range is right there for the tenth.
  const thisMonth = monthOf(todayISO());
  const [month, setMonth] = useState(thisMonth);
  const [custom, setCustom] = useState(false);
  const bounds = monthBounds(month);
  const [start, setStart] = useState(bounds.start);
  const [end, setEnd] = useState(bounds.end);
  const range = custom ? { start, end } : monthBounds(month);

  const [kinds, setKinds] = useState<LedgerLineKind[]>([]);
  const [methods, setMethods] = useState<string[]>([]);
  const [soldBy, setSoldBy] = useState('');
  const [query, setQuery] = useState('');

  const sellers = useMemo(
    () => ledgerSellers(salesTransactions, range.start, range.end),
    [salesTransactions, range.start, range.end],
  );

  const filter: LedgerFilter = {
    ...(kinds.length ? { kinds } : {}),
    ...(methods.length ? { paymentMethods: methods } : {}),
    ...(soldBy ? { soldBy } : {}),
    ...(query ? { query } : {}),
  };

  // TRIMMED AT THE DATA LAYER. Everything below — the table and the export —
  // reads this one already-stripped object.
  const ledger = useMemo(
    () => trimLedger(
      salesLedger({ transactions: salesTransactions, inventory, booksStartDate }, range.start, range.end, filter),
      canViewCost,
    ),
    [salesTransactions, inventory, booksStartDate, range.start, range.end, canViewCost, kinds, methods, soldBy, query],
  );

  const toggle = <T,>(list: T[], v: T, set: (n: T[]) => void) =>
    set(list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

  // The ledger is the line-by-line backing for the P&L's revenue, so it is
  // scoped by the same filter and says which scope it was exported under.
  const exportCsv = () => triggerDownload(
    `sales-ledger_${ledger.start}_${ledger.end}.csv`,
    toCSV([{ Date: 'Scope', Item: scopeHeading(scope, locations) }, ...salesLedgerCsvRows(ledger, canViewCost)]),
    'text/csv;charset=utf-8;',
  );

  const pill = (active: boolean) =>
    `px-2.5 py-1 rounded-full text-xs font-medium border ${active
      ? 'bg-indigo-600 text-white border-indigo-600'
      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`;

  return (
    <div className="space-y-6">
      <div className={`${card} p-5 space-y-4`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Sales ledger</h3>
          <ScopeBadge scope={scope} locations={locations} />
        </div>
        <ScopeNote scope={scope} />
        <div className="flex flex-wrap items-end gap-4">
          {!custom ? (
            <div>
              <label className={label}>Month</label>
              <input type="month" value={month} onChange={e => setMonth(e.target.value)} className={input} />
            </div>
          ) : (
            <>
              <div><label className={label}>From</label><input type="date" value={start} onChange={e => setStart(e.target.value)} className={input} /></div>
              <div><label className={label}>To</label><input type="date" value={end} onChange={e => setEnd(e.target.value)} className={input} /></div>
            </>
          )}
          <button onClick={() => { if (!custom) { setStart(bounds.start); setEnd(bounds.end); } setCustom(c => !c); }}
            className="px-3 py-2 rounded-lg text-sm bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
            {custom ? 'Use a month' : 'Custom range'}
          </button>
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={query} onChange={e => setQuery(e.target.value)}
              placeholder="Search item, SKU, IMEI, customer, seller…"
              className={`${input} w-full pl-9`} />
          </div>
          <button onClick={exportCsv} className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700">
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {KIND_FILTERS.map(k => (
            <button key={k.id} onClick={() => toggle(kinds, k.id, setKinds)} className={pill(kinds.includes(k.id))}>{k.label}</button>
          ))}
          <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
          {PAYMENT_FILTERS.map(m => (
            <button key={m.id} onClick={() => toggle(methods, m.id, setMethods)} className={pill(methods.includes(m.id))}>{m.label}</button>
          ))}
          {sellers.length > 0 && (
            <select value={soldBy} onChange={e => setSoldBy(e.target.value)} className={`${input} ml-1 py-1 text-xs`}>
              <option value="">Any seller</option>
              {sellers.map(s => <option key={s.id} value={s.id}>{s.email}</option>)}
            </select>
          )}
          {(kinds.length || methods.length || soldBy || query) ? (
            <button onClick={() => { setKinds([]); setMethods([]); setSoldBy(''); setQuery(''); }}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline ml-1">Clear filters</button>
          ) : null}
        </div>

        {ledger.clampedToBooksStart && (
          <p className="text-xs text-amber-700 dark:text-amber-400">Figures start {ledger.start} — the books start date.</p>
        )}
      </div>

      {/* Totals */}
      <div className={`${card} p-5 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 text-center`}>
        {[
          ['Units', String(ledger.totals.units)],
          ['Revenue', money(ledger.totals.revenue)],
          ...(canViewCost ? [['Cost', money(ledger.totals.cost ?? 0)], ['Profit', money(ledger.totals.profit ?? 0)]] as [string, string][] : []),
          ['Tax collected', money(ledger.totals.tax)],
          ['Cash', money(ledger.totals.cash)],
          ['Card', money(ledger.totals.card)],
          ['E-Transfer', money(ledger.totals.etransfer)],
        ].map(([k, v]) => (
          <div key={k}>
            <p className="text-[11px] uppercase tracking-wide text-slate-400">{k}</p>
            <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">{v}</p>
          </div>
        ))}
      </div>

      {/* Rows */}
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 dark:bg-slate-800/50 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <tr>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Sale</th>
              <th className="text-left px-3 py-2">Item</th>
              <th className="text-left px-3 py-2">SKU / IMEI</th>
              <th className="text-left px-3 py-2">Customer</th>
              <th className="text-left px-3 py-2">Sold by</th>
              <th className="text-right px-3 py-2">Qty</th>
              <th className="text-right px-3 py-2">Price</th>
              {canViewCost && <th className="text-right px-3 py-2">Cost</th>}
              {canViewCost && <th className="text-right px-3 py-2">Profit</th>}
              <th className="text-right px-3 py-2">Tax</th>
              <th className="text-right px-3 py-2">Paid</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {ledger.rows.length === 0 && (
              <tr><td colSpan={12} className="text-center text-slate-400 py-10">No sales in this range.</td></tr>
            )}
            {ledger.rows.map(r => (
              <tr key={r.key} className={r.firstOfSale ? '' : 'bg-slate-50/40 dark:bg-slate-800/20'}>
                <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{r.firstOfSale ? r.date : ''}</td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-400">{r.firstOfSale ? r.saleId.slice(0, 8) : ''}</td>
                <td className="px-3 py-2 text-slate-800 dark:text-slate-100">{r.name}</td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-400">{[r.sku, r.imei].filter(Boolean).join(' · ') || '—'}</td>
                <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{r.firstOfSale ? (r.customerName || '—') : ''}</td>
                <td className="px-3 py-2 text-slate-500 dark:text-slate-400 text-[11px]">{r.firstOfSale ? (r.soldByEmail || '—') : ''}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.quantity}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(r.revenue)}</td>
                {canViewCost && <td className="px-3 py-2 text-right tabular-nums text-slate-500">{money(r.totalCost ?? 0)}</td>}
                {canViewCost && <td className="px-3 py-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">{money(r.profit ?? 0)}</td>}
                {/* Sale-level columns render on the sale's FIRST line — the
                    tax and the payment split belong to the sale, not to each
                    line of it, and repeating them would read as double. */}
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{r.firstOfSale ? money(r.sale.tax) : ''}</td>
                <td className="px-3 py-2 text-right text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {r.firstOfSale ? (
                    <>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">{money(r.sale.totalPaid)}</span>
                      <span className="block">{[
                        r.sale.cash >= 0.005 ? `cash ${money(r.sale.cash)}` : null,
                        r.sale.card >= 0.005 ? `card ${money(r.sale.card)}` : null,
                        r.sale.etransfer >= 0.005 ? `e-tfr ${money(r.sale.etransfer)}` : null,
                        r.sale.storeCredit >= 0.005 ? `credit ${money(r.sale.storeCredit)}` : null,
                      ].filter(Boolean).join(' · ') || r.sale.paymentMethod}</span>
                      {r.sale.paymentNote && <span className="block italic truncate max-w-[160px]">{r.sale.paymentNote}</span>}
                    </>
                  ) : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Voids and returns, in the month they HAPPENED. Their own section, so
          they can never be mistaken for revenue. */}
      {ledger.reversalRows.length > 0 && (
        <div className={`${card} p-5`}>
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-500" /> Voids &amp; returns in this range — {money(ledger.totals.refunds)} refunded
          </h3>
          <div className="space-y-1.5">
            {ledger.reversalRows.map(r => (
              <div key={r.key} className="flex items-center justify-between gap-3 text-sm border-b border-slate-50 dark:border-slate-800/60 last:border-0 py-1.5">
                <div className="min-w-0">
                  <p className="text-slate-700 dark:text-slate-200 truncate">{r.name}</p>
                  <p className="text-[11px] text-slate-400 truncate">{r.reversal?.label}</p>
                </div>
                <span className="font-semibold text-rose-600 dark:text-rose-400 tabular-nums shrink-0">{money(r.revenue)}</span>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-400 mt-2">Refunds are listed apart from revenue and never netted off it — the original sale stays in its own month.</p>
        </div>
      )}
    </div>
  );
};


/* ---------------- Sold below minimum ---------------- */

/**
 * Every sale that went out under the device's minimum price, over a range.
 *
 * WHO SEES WHAT. A manager holds reports.profit.summary and sees the date, the
 * seller, the device and the price — enough to know who is discounting —
 * while the floor, the cost and the gap are REMOVED from the rows by
 * trimBelowFloorRows rather than hidden by this markup, so the export cannot
 * leak what the screen withholds. Only reports.profit.detailed sees those.
 */
const BelowMinimumTab: React.FC<{
  salesTransactions: SalesTransaction[];
  canViewCost: boolean;
  booksStartDate?: string;
  scope: StoreScope;
  locations: Location[];
}> = ({ salesTransactions, canViewCost, booksStartDate, scope, locations }) => {
  const [start, setStart] = useState(monthStartISO());
  const [end, setEnd] = useState(todayISO());

  const rows = useMemo(
    () => trimBelowFloorRows(
      belowFloorSales(salesTransactions, { start: clampToBooksStart(start, booksStartDate), end }),
      canViewCost,
    ),
    [salesTransactions, start, end, canViewCost, booksStartDate],
  );

  const exportCsv = () => {
    // The SAME rows the screen shows, already trimmed.
    triggerDownload(`below-minimum_${start}_${end}.csv`, toCSV(rows.map(r => ({
      date: r.date, seller: r.seller || 'unattributed', device: r.device,
      salePrice: r.salePrice.toFixed(2),
      ...(r.floorAtSale != null ? { minimum: r.floorAtSale.toFixed(2) } : {}),
      ...(r.gap != null ? { under: r.gap.toFixed(2) } : {}),
    }))), 'text/csv;charset=utf-8;');
  };

  return (
    <div className="space-y-6">
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className={label}>From</label>
            <input type="date" value={start} onChange={e => setStart(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>To</label>
            <input type="date" max={todayISO()} value={end} onChange={e => setEnd(e.target.value)} className={input} />
          </div>
          {rows.length > 0 && (
            <button onClick={exportCsv} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          )}
        </div>
      </div>

      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">
            {belowFloorCountLabel(rows.length) || 'No sales below minimum'}
          </h3>
          <ScopeBadge scope={scope} locations={locations} />
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-400">Nothing went out under its minimum price in this range.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-slate-400 text-left">
                  <th className="py-1.5 pr-3 font-medium">Date</th>
                  <th className="py-1.5 pr-3 font-medium">Seller</th>
                  <th className="py-1.5 pr-3 font-medium">Device</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Sold for</th>
                  {canViewCost && <th className="py-1.5 pr-3 font-medium text-right">Minimum</th>}
                  {canViewCost && <th className="py-1.5 font-medium text-right">Under by</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map(r => (
                  <tr key={`${r.transactionId}:${r.lineIndex}`}>
                    <td className="py-1.5 pr-3 text-slate-500 tabular-nums whitespace-nowrap">{r.date}</td>
                    {/* The seller is shown to managers as well — knowing WHO is
                        discounting needs no access to what the shop pays. */}
                    <td className="py-1.5 pr-3 text-slate-700 dark:text-slate-200">
                      {r.seller ? r.seller.split('@')[0] : <span className="italic text-slate-400">unattributed</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-700 dark:text-slate-200">{r.device}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-slate-900 dark:text-white">{money(r.salePrice)}</td>
                    {canViewCost && <td className="py-1.5 pr-3 text-right tabular-nums text-slate-500">{r.floorAtSale != null ? money(r.floorAtSale) : '—'}</td>}
                    {canViewCost && <td className="py-1.5 text-right tabular-nums text-rose-600 dark:text-rose-400">{r.gap != null ? money(r.gap) : '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
