import React, { useState, useEffect, useMemo } from 'react';
import {
  Clock, LogIn, LogOut, Coffee, Play, Check, DollarSign, CalendarDays, Undo2, X, AlertTriangle, Wrench, History,
  ClipboardCheck, Printer, Download, ChevronDown, ChevronRight, Store, UserCheck, Pencil,
} from 'lucide-react';
import { AppUser, TimeEntry, PayPeriodPaid, PayPeriodApproval, BreakReason, StaffBonus, BonusPaidFrom, Location } from '../types';
import {
  periodPayTotals, bonusesForPeriod, bonusesForUser, canSaveBonus,
  BONUS_PAID_FROM_LABEL, BONUS_PAID_FROM_OPTIONS,
  bonusPeriodLabel, bonusPeriodMismatches, mismatchLabel, resolveBonusPeriod,
} from '../domain/bonuses';
import {
  BREAK_REASONS, breakReasonLabel, openEntryFor, isOnBreak, workedHours, isClockedIn,
  shiftHours, totalShiftHours, shiftHoursLabel, isPaidBreak, isPayrollStaff, PaidBreakRule,
  hoursInRange, dayRange, weekRange, recentPayPeriods, periodPayFor, paidKey,
  toISODate, periodEndInclusive, entriesOnDate, PayPeriod, PayCycle, PAY_CYCLE_DAYS,
  isMissedClockOut, missedClockOuts, isValidClockOutCorrection, isCorrectedEntry, payrollFlagsFor,
  isLongShift, DEFAULT_LONG_SHIFT_HOURS, breakSplit, breakPayLabel, paidBreakRuleNote, paidBreakCapOf, capLabel,
  ShiftEdit, validateShiftEdit, shiftEditChanges, shiftEditPreview, correctionHistoryLines,
} from '../domain/timeclock';
import { newId } from '../domain/ids';
import {
  isoDateInZone, toZonedInput, fromZonedInput, safeZone, shopTimeNote, zoneCity,
  deviceDiffersFromShop,
} from '../domain/shopTime';
import { paidBreakSettingNote } from '../domain/paidBreakChange';
import {
  shiftsAtStore, shiftLocationId, isSelfSelectedLocation,
  visibleStoresFor, clockInStoreChoices, periodPayByStore, storeTotalsFor,
} from '../domain/shiftLocation';
import { locationName } from '../domain/locations';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { toCSV, triggerDownload } from '../services/backup';
import { printPayrollSummary, printPayStub } from '../services/payrollPrint';
import { getStoreProfile } from './SettingsModal';
import { rateAtFor, segmentsLabel } from '../domain/payRates';
import {
  UserPayPeriod, payPeriodsForUser, userPeriodKey, staffOnPeriod, userPeriodLabel,
  payGroupsApply, periodKindNote,
} from '../domain/payGroups';

interface Props {
  me: AppUser;
  users: AppUser[];              // full roster (owner/manager) or just [me]
  entries: TimeEntry[];
  payPeriods: PayPeriodPaid[];
  payPeriodApprovals: PayPeriodApproval[];
  payCycle: PayCycle;
  payAnchorISO: string;
  /** OWNER ONLY — the pay-period summary, rates, gross, approve and mark paid. */
  canManagePayroll: boolean;
  /**
   * THE FLOOR ROSTER: Daily Hours — who is in, who is on break, whose shift is
   * still open, and the clock-in/clock-out times behind those.
   *
   * SEPARATE FROM canManagePayroll, which is the whole point. payroll.manage
   * is owner-only now, and gating this on it as well would have taken a
   * manager's floor view away to hide figures it does not show. It carries no
   * rate, no gross and no correction tool; the hours on it are the arithmetic
   * of two punches a manager must be able to see to run a shift.
   */
  canViewShiftRoster?: boolean;
  canMarkPaid: boolean;          // owner only — sign a period off as paid
  /**
   * `locationId` is the store the person PICKED (multi-store stage 3). The
   * picker has no default: an app punch has no device to vouch for where
   * somebody is, so they are asked, and a defaulted answer is a wrong answer
   * waiting to be tapped past. Omitted only in a workspace with no stores.
   */
  onClockIn: (locationId?: string) => void;
  onClockOut: () => void;
  onStartBreak: (reason: BreakReason, note?: string) => void;
  onEndBreak: () => void;
  onApprovePeriod: (userId: string, period: UserPayPeriod) => void;
  onApproveAllPeriod: (period: UserPayPeriod) => void;
  onMarkPaid: (userId: string, period: UserPayPeriod) => void;
  onUnmarkPaid: (userId: string, period: UserPayPeriod) => void;
  /**
   * OWNER ONLY: fix a shift someone forgot to clock out of.
   *
   * It was owner + manager, under payroll.manage. Absent for anyone else, and
   * absence is how the control disappears — the wrench is not rendered and the
   * roster around it still works, rather than the screen erroring on a prop
   * that is no longer passed.
   */
  onCorrectClockOut?: (entryId: string, newClockOut: number) => void;
  /**
   * OWNER ONLY ('payroll.editShifts' — see services/rbac.ts and types.ts): fix
   * a shift's clock-in, clock-out and breaks from the row where the mistake is
   * noticed. A manager has neither this flag nor the handler, so the pencil
   * never renders for them and they keep exactly the clock-out-only fixer they
   * have today. firestore.rules enforces the same boundary server-side.
   */
  canEditShifts?: boolean;
  onEditShift?: (entryId: string, edit: ShiftEdit, note: string) => void;
  // Jump to Users, so the payroll screen's "no rate set" warning links straight
  // to where the rate is actually set.
  onOpenUsers?: () => void;
  // settings.operations.paidBreakRule — break kinds the shop pays through.
  // Empty (the default) means every break is deducted, exactly as before.
  paidBreakRule?: PaidBreakRule;
  // settings.general.timeZone — THE SHOP'S zone, not the reader's device.
  //
  // Every time and date on this screen is rendered in it and labelled with it.
  // Without that, the screen silently follows whichever device is held: the
  // owner read it from Dubai and saw a 1:22 PM shift as 9:22 PM, a correction
  // box asking for Sep 30 on a Sep 29 shift, and a heading that said Sep 29 —
  // all three correct, none of them reconcilable from what was on screen.
  shopTimeZone?: string;
  // settings.operations.longShiftHours — a shift longer than this is flagged
  // for a human. Informational only; it never blocks anything.
  longShiftHours?: number;
  // When that setting last changed, used only to DATE the note on a period
  // approved under the previous one.
  paidBreakRuleUpdatedAt?: number;
  // Staff bonuses (domain/bonuses.ts) — one-off payments on top of hours.
  // `staffBonuses` is pre-filtered by the caller to what this viewer may see;
  // `canAddBonus` is owner-only.
  staffBonuses?: StaffBonus[];
  canAddBonus?: boolean;
  onSaveBonus?: (b: Omit<StaffBonus, 'id' | 'createdBy' | 'createdByEmail' | 'createdAt'>) => void;
  onDeleteBonus?: (bonusId: string) => void;
  /**
   * The shop's stores (multi-store stage 3). Drives the clock-in picker, the
   * per-store filter on the hours tables, and the per-store wage breakdown.
   * Empty in a workspace that has not been split, where every one of those
   * degrades to exactly the single-shop screen it was.
   */
  locations?: Location[];
}

const fmtHours = (h: number): string => `${h.toFixed(2)} h`;
const fmtMoney = (n: number): string => `$${n.toFixed(2)}`;
const nameOf = (u: AppUser): string => u.email.split('@')[0];

// Live-updating elapsed clock, so the current shift/break time ticks up.
const useNow = (ms = 1000): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
};

const fmtElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
};

export const TimeClockView: React.FC<Props> = ({
  me, users, entries, payPeriods, payPeriodApprovals, payCycle, payAnchorISO, canManagePayroll, canViewShiftRoster = false, canMarkPaid,
  onClockIn, onClockOut, onStartBreak, onEndBreak, onApprovePeriod, onApproveAllPeriod, onMarkPaid, onUnmarkPaid, onCorrectClockOut, onOpenUsers,
  canEditShifts = false, onEditShift,
  staffBonuses = [], canAddBonus = false, onSaveBonus, onDeleteBonus, paidBreakRule = [],
  paidBreakRuleUpdatedAt, shopTimeZone, longShiftHours = DEFAULT_LONG_SHIFT_HOURS,
  locations = [],
}) => {
  const now = useNow();
  const [showBreakPicker, setShowBreakPicker] = useState(false);
  // THE APP PUNCH ASKS WHERE YOU ARE. No default, and a person with exactly
  // one store is still asked — the consistency is worth more than the saved
  // tap, and it is what keeps "self-selected" meaning "they chose it" rather
  // than "they have two stores".
  const [showStorePicker, setShowStorePicker] = useState(false);
  const clockInStores = useMemo(() => clockInStoreChoices(me, locations), [me, locations]);
  // The stores whose HOURS this viewer may look at: the owner sees every
  // store, everyone else the stores they work at. Visibility only — it never
  // decides where anybody's hours land.
  const visibleStores = useMemo(() => visibleStoresFor(me, locations), [me, locations]);
  const [storeFilter, setStoreFilter] = useState('');
  const defaultLocationId = useMemo(
    () => (locations.find(l => l.isDefault && l.active) || locations.find(l => l.isDefault) || visibleStores[0])?.id || '',
    [locations, visibleStores],
  );
  // One store or both. '' is both — which for a non-owner means "every store
  // they may see", never every store in the business.
  const scopedEntries = useMemo(
    () => (storeFilter
      ? shiftsAtStore(entries, storeFilter, defaultLocationId)
      : (visibleStores.length > 1 || visibleStores.length === 0
          ? entries
          : shiftsAtStore(entries, visibleStores[0].id, defaultLocationId))),
    [entries, storeFilter, defaultLocationId, visibleStores],
  );
  const [bonusFor, setBonusFor] = useState<{ user: AppUser; periodStart: string } | null>(null);

  const myOpen = openEntryFor(entries, me.id);
  const onBreak = myOpen ? isOnBreak(myOpen) : false;
  const openBreak = myOpen?.breaks?.find(b => b.end == null);

  const day = dayRange(now);
  const week = weekRange(now);
  const todayHours = hoursInRange(entries, me.id, day.start, day.end, now);
  const weekHours = hoursInRange(entries, me.id, week.start, week.end, now);

  return (
    <div className="flex flex-col gap-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <Clock className="w-6 h-6 text-indigo-500" /> Time Clock
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Clock in and out of your shifts. Breaks don’t count toward paid hours.
        </p>
      </div>

      {/* --- Clock card --------------------------------------------------- */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-6">
        <div className="flex flex-col items-center text-center gap-4">
          <StatusBadge clockedIn={!!myOpen} onBreak={onBreak} reason={openBreak?.reason} />

          {myOpen ? (
            <>
              <div className="text-5xl font-mono font-bold tracking-tight text-slate-800 dark:text-slate-100 tabular-nums">
                {fmtElapsed((myOpen.clockOut ?? now) - myOpen.clockIn)}
              </div>
              <p className="text-xs text-slate-400">
                Clocked in at {new Date(myOpen.clockIn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                {' · '}worked {fmtHours(workedHours(myOpen, now, paidBreakRule))} this shift
              </p>
              {/* WHERE THIS SHIFT IS BEING RECORDED. Fixed at clock-in for the
                  life of the shift: clocking out from another device does not
                  re-ask and does not change it. */}
              {myOpen.locationId && locations.length > 0 && (
                <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <Store className="w-3.5 h-3.5" /> Recording at {locationName(locations, myOpen.locationId)}
                  {isSelfSelectedLocation(myOpen) && <span className="font-normal text-slate-400">· you chose this</span>}
                </p>
              )}

              {onBreak ? (
                <BigButton onClick={onEndBreak} tone="amber" icon={<Play className="w-6 h-6" />}>
                  End Break{openBreak ? ` (${breakReasonLabel(openBreak.reason)})` : ''}
                </BigButton>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-md">
                  <BigButton onClick={() => setShowBreakPicker(true)} tone="amber" icon={<Coffee className="w-6 h-6" />}>
                    Start Break
                  </BigButton>
                  <BigButton onClick={onClockOut} tone="rose" icon={<LogOut className="w-6 h-6" />}>
                    Clock Out
                  </BigButton>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="text-5xl font-mono font-bold tracking-tight text-slate-300 dark:text-slate-600 tabular-nums">
                {fmtElapsed(0)}
              </div>
              <p className="text-xs text-slate-400">You’re not clocked in.</p>
              <BigButton
                onClick={() => (clockInStores.length > 0 ? setShowStorePicker(true) : onClockIn())}
                tone="emerald" icon={<LogIn className="w-6 h-6" />}>
                Clock In
              </BigButton>
            </>
          )}
        </div>
      </div>

      {/* --- My hours ----------------------------------------------------- */}
      <div className="grid grid-cols-2 gap-4">
        <StatCard label="Today" value={fmtHours(todayHours)} />
        <StatCard label="This week" value={fmtHours(weekHours)} />
      </div>

      {/* --- Daily hours (owner/manager) ---------------------------------- */}
      {/* One store or both, for everything below (multi-store stage 3). */}
      {(canManagePayroll || canViewShiftRoster) && visibleStores.length > 1 && (
        <StoreScope stores={visibleStores} value={storeFilter} onChange={setStoreFilter} />
      )}

      {/* THE FLOOR ROSTER STAYS FOR A MANAGER. Its correction controls do
          not: `onCorrectClockOut` and `onEditShift` are both undefined for
          anyone but the owner (App.tsx), so the wrench and the pencil simply
          do not render — the screen shows less rather than erroring. */}
      {(canManagePayroll || canViewShiftRoster) && <DailyHours users={users} entries={scopedEntries} allEntries={entries} now={now} onCorrectClockOut={onCorrectClockOut} canEditShifts={canEditShifts} onEditShift={onEditShift} paidBreakRule={paidBreakRule} zone={shopTimeZone} longShiftHours={longShiftHours} />}

      {/* --- Payroll summary (owner/manager) ------------------------------ */}
      {canManagePayroll && (
        <PayrollSummary
          zone={shopTimeZone}
          longShiftHours={longShiftHours}
          users={users}
          // `entries` is the FULL list, deliberately — never the
          // store-filtered one. Payroll is per PERSON: one employee, one
          // approval, one pay stub covering every store they worked. Handing
          // it the filtered list would put one store's hours beside an
          // "Approve" button whose approval covers the whole period. The
          // per-store breakdown inside is a breakdown OF these numbers.
          entries={entries}
          locations={locations}
          visibleStores={visibleStores}
          storeFilter={storeFilter}
          defaultLocationId={defaultLocationId}
          payPeriods={payPeriods}
          payPeriodApprovals={payPeriodApprovals}
          payCycle={payCycle}
          payAnchorISO={payAnchorISO}
          now={now}
          canApprove={canManagePayroll}
          canMarkPaid={canMarkPaid}
          canEditShifts={canEditShifts}
          onEditShift={onEditShift}
          onApprovePeriod={onApprovePeriod}
          onApproveAllPeriod={onApproveAllPeriod}
          onMarkPaid={onMarkPaid}
          onUnmarkPaid={onUnmarkPaid}
          staffBonuses={staffBonuses}
          canAddBonus={canAddBonus}
          onAddBonus={(u, periodStart) => setBonusFor({ user: u, periodStart })}
          onDeleteBonus={onDeleteBonus}
          paidBreakRule={paidBreakRule}
          paidBreakRuleUpdatedAt={paidBreakRuleUpdatedAt}
          onOpenUsers={onOpenUsers}
        />
      )}

      {bonusFor && onSaveBonus && (
        <AddBonusModal
          user={bonusFor.user}
          periodStart={bonusFor.periodStart}
          payCycle={payCycle}
          payAnchorISO={payAnchorISO}
          onClose={() => setBonusFor(null)}
          onSave={b => { onSaveBonus(b); setBonusFor(null); }}
        />
      )}

      {showStorePicker && (
        <ClockInStoreModal
          stores={clockInStores}
          onClose={() => setShowStorePicker(false)}
          onPick={id => { setShowStorePicker(false); onClockIn(id); }}
        />
      )}

      {showBreakPicker && (
        <BreakPickerModal
          onClose={() => setShowBreakPicker(false)}
          onPick={(reason, note) => { onStartBreak(reason, note); setShowBreakPicker(false); }}
        />
      )}
    </div>
  );
};

// --- Pieces ------------------------------------------------------------------

const StatusBadge: React.FC<{ clockedIn: boolean; onBreak: boolean; reason?: BreakReason }> = ({ clockedIn, onBreak, reason }) => {
  const cls = onBreak
    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
    : clockedIn
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400';
  const label = onBreak ? `On break${reason ? ` · ${breakReasonLabel(reason)}` : ''}` : clockedIn ? 'On the clock' : 'Clocked out';
  return (
    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${cls}`}>
      <span className={`w-2 h-2 rounded-full ${onBreak ? 'bg-amber-500' : clockedIn ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
      {label}
    </span>
  );
};

const toneCls: Record<string, string> = {
  emerald: 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-500/20',
  rose: 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-500/20',
  amber: 'bg-amber-500 hover:bg-amber-600 text-white shadow-amber-500/20',
  slate: 'bg-slate-700 hover:bg-slate-800 text-white shadow-slate-500/20',
};

const BigButton: React.FC<{ onClick: () => void; tone: keyof typeof toneCls | string; icon?: React.ReactNode; children: React.ReactNode }> = ({ onClick, tone, icon, children }) => (
  <button
    onClick={onClick}
    className={`flex items-center justify-center gap-2.5 w-full min-h-[64px] px-6 rounded-2xl text-lg font-bold shadow-lg transition-colors tap-target ${toneCls[tone] || toneCls.slate}`}
  >
    {icon}{children}
  </button>
);

const StatCard: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4">
    <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">{label}</p>
    <p className="text-2xl font-bold text-slate-800 dark:text-slate-100 mt-1 tabular-nums">{value}</p>
  </div>
);

/**
 * WHERE ARE YOU? — the app punch's store picker (multi-store stage 3).
 *
 * The kiosk is not the only way in: an employee can clock in from a laptop or
 * a phone, where there is no device to vouch for where they are standing. The
 * owner's decision is to ask them.
 *
 * THERE IS NO DEFAULT AND NOTHING IS PRE-SELECTED. A defaulted picker is a
 * wrong answer waiting to be tapped past, and this is pay. Only the stores on
 * this person's own list are offered, so somebody who works Brampton alone
 * cannot file hours to Mississauga.
 *
 * A PERSON WITH ONE STORE IS STILL ASKED. The saved tap is worth less than the
 * consistency, and it is what keeps the self-selected flag meaningful: if
 * one-store staff were stamped automatically, the flag would mean "has two
 * stores" rather than "chose it themselves".
 *
 * It says plainly that the answer is recorded as their own — this is the
 * weaker of the two punch paths, and the person making the claim should know
 * it is a claim.
 */
const ClockInStoreModal: React.FC<{
  stores: Location[];
  onClose: () => void;
  onPick: (locationId: string) => void;
}> = ({ stores, onClose, onPick }) => {
  useEscapeKey(onClose);
  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full max-w-sm bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 p-5">
        <div className="flex items-center justify-between mb-1">
          <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Store className="w-4 h-4 text-indigo-500" /> Which store are you at?
          </h3>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
          Your hours are recorded against the store you pick, and it can&apos;t be changed
          afterwards — a shift belongs to where it started. Punching at the shop&apos;s iPad
          instead fills this in for you.
        </p>
        <div className="flex flex-col gap-2">
          {stores.map(l => (
            <button key={l.id} onClick={() => onPick(l.id)}
              className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold text-slate-800 dark:text-slate-100">
              {l.name}
            </button>
          ))}
        </div>
        <button onClick={onClose} className="mt-3 w-full text-xs text-slate-400 py-2">Cancel</button>
      </div>
    </div>
  );
};

/**
 * ONE STORE OR BOTH, for the hours tables below.
 *
 * The owner sees every store; everyone else sees the stores they work at. This
 * is a VIEW filter and nothing more — it never decides where hours land, and
 * it is deliberately not applied to the payroll rows, which are per person
 * across every store they worked.
 */
const StoreScope: React.FC<{ stores: Location[]; value: string; onChange: (id: string) => void }> = ({ stores, value, onChange }) => (
  <div className="flex items-center gap-2 flex-wrap">
    <span className="text-xs font-semibold uppercase tracking-wide text-slate-400 flex items-center gap-1.5">
      <Store className="w-3.5 h-3.5" /> Hours at
    </span>
    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-xs">
      <button onClick={() => onChange('')}
        className={`px-3 py-1.5 font-medium ${!value ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
        All stores
      </button>
      {stores.map(l => (
        <button key={l.id} onClick={() => onChange(l.id)}
          className={`px-3 py-1.5 font-medium border-l border-slate-200 dark:border-slate-700 ${value === l.id ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
          {l.name}
        </button>
      ))}
    </div>
  </div>
);

const BreakPickerModal: React.FC<{ onClose: () => void; onPick: (r: BreakReason, note?: string) => void }> = ({ onClose, onPick }) => {
  const [otherNote, setOtherNote] = useState('');
  const [showOther, setShowOther] = useState(false);

  useEscapeKey(onClose);

  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md p-6 safe-b">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Coffee className="w-5 h-5 text-amber-500" /> Break reason
          </h3>
          <button onClick={onClose} aria-label="Cancel" className="tap-target flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-5 h-5" />
          </button>
        </div>

        {!showOther ? (
          <div className="grid grid-cols-2 gap-3">
            {BREAK_REASONS.map(r => (
              <button
                key={r.id}
                onClick={() => (r.id === 'other' ? setShowOther(true) : onPick(r.id))}
                className="min-h-[80px] rounded-2xl border-2 border-slate-200 dark:border-slate-700 hover:border-amber-400 hover:bg-amber-50 dark:hover:bg-amber-900/20 text-slate-700 dark:text-slate-200 text-lg font-bold tap-target transition-colors"
              >
                {r.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="text-sm font-medium text-slate-500 dark:text-slate-400">Optional note (leave blank if you like)</label>
            <input
              autoFocus
              value={otherNote}
              onChange={e => setOtherNote(e.target.value)}
              placeholder="e.g. Doctor’s appointment"
              className="w-full px-3 py-3 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-base"
            />
            <div className="grid grid-cols-2 gap-3">
              <BigButton tone="slate" onClick={() => setShowOther(false)}>Back</BigButton>
              <BigButton tone="amber" onClick={() => onPick('other', otherNote.trim() || undefined)}>Start Break</BigButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// --- Daily hours (owner/manager) --------------------------------------------
// Per-employee hours for a chosen day (or date range), from the existing
// timeEntries — clock-in, clock-out and worked total per shift, plus a per-person
// total. Bucketed by clock-in day (same rule as the payroll math). Owner/manager
// only (rendered behind canManagePayroll).
// EVERY TIME AND DATE BELOW IS THE SHOP'S, NOT THE DEVICE'S.
//
// These took no zone and used bare toLocaleTimeString/local date fields, so
// the whole screen followed whichever device was being held. See
// domain/shopTime.ts for the incident and the conversion.
const fmtTime = (ms: number, zone?: string): string =>
  new Date(ms).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', ...(safeZone(zone) ? { timeZone: safeZone(zone) } : {}),
  });

const fmtDate = (ms: number, zone?: string): string => isoDateInZone(ms, zone);

const fmtDateTime = (ms: number, zone?: string): string =>
  `${fmtDate(ms, zone)} ${fmtTime(ms, zone)}`;

// <input type="datetime-local"> carries a bare wall-clock value with no zone
// attached. THE VALUE IN THIS SCREEN'S BOXES IS SHOP WALL-CLOCK TIME — what a
// clock on the shop wall read — so it agrees with every other time shown
// beside it. domain/shopTime.ts converts both ways; the input's own label
// spells this out, because the owner typing into it may be on another
// continent and the box itself cannot say what it means.
const toShopInput = (ms: number, zone?: string): string => toZonedInput(ms, zone);
const fromShopInput = (v: string, zone?: string): number => fromZonedInput(v, zone);

// Inline editor for correcting one shift's clock-out (missed or otherwise
// wrong). Owner/manager only — rendered behind the same gate as Daily Hours.
/**
 * THE BOX TAKES SHOP WALL-CLOCK TIME. That decision is made here and said out
 * loud on screen, because half-converting it is worse than not converting it:
 * the owner would type a value tonight believing one interpretation while the
 * input meant the other, and nothing would ever reveal the difference.
 *
 * Shop time, rather than device time with a preview, because every other
 * number on this screen is now shop time — a correction box that alone meant
 * something else would reintroduce exactly the contradiction being fixed.
 *
 * When the device's clock disagrees with the shop's, the box also shows what
 * the typed value is on THIS device. That is the reassurance a traveller
 * needs: not a second thing to interpret, just confirmation that the shop time
 * they typed is the local time they remember.
 */
const ClockOutFixer: React.FC<{
  entry: TimeEntry; now: number; zone?: string;
  onCancel: () => void; onSave: (newClockOut: number) => void;
}> = ({ entry, now, zone, onCancel, onSave }) => {
  const [value, setValue] = useState(() => toShopInput(entry.clockOut ?? now, zone));
  const parsed = fromShopInput(value, zone);
  const valid = isFinite(parsed) && isValidClockOutCorrection(entry, parsed, now);
  const offset = deviceDiffersFromShop(now, zone);
  const wasClosed = !isClockedIn(entry);

  useEscapeKey(onCancel);

  return (
    <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Set actual clock-out for {fmtDate(entry.clockIn, zone)}
          <span className="font-semibold"> in {safeZone(zone) ? `${zoneCity(zone)} (shop) time` : 'this device\'s time'}</span>:
        </span>
        <input type="datetime-local" value={value} max={toShopInput(now, zone)} onChange={e => setValue(e.target.value)}
          className="px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-sm text-slate-900 dark:text-slate-100 dark:[color-scheme:dark]" />
        <button onClick={() => valid && onSave(parsed)} disabled={!valid} className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-md text-xs font-medium">Save</button>
        <button onClick={onCancel} className="px-3 py-1 text-xs text-slate-500 hover:text-slate-700">Cancel</button>
      </div>
      {/* Only when the two actually differ — on the shop's own terminal this
          line would be noise repeating what the box already says. */}
      {valid && offset && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          That is <span className="font-semibold">{new Date(parsed).toLocaleString()}</span> on this device.
        </p>
      )}
      {/* Changing a shift that already has a clock-out is the case this screen
          refused to offer at all. Saying so is not a warning against doing it —
          it is what stops somebody correcting the wrong row. */}
      {wasClosed && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          This shift already has a clock-out of {fmtTime(entry.clockOut!, zone)}. The original is kept in the correction history.
        </p>
      )}
      {!valid && <p className="text-xs text-rose-500">Must be after clock-in ({fmtTime(entry.clockIn, zone)}) and not in the future.</p>}
    </div>
  );
};

/* ---------------- The full shift editor (owner only) ---------------- */
/**
 * A WRONG SHIFT, FIXED FROM THE ROW WHERE IT IS NOTICED.
 *
 * `ClockOutFixer` above can only move a clock-out. A clock-in typed by the
 * kiosk a quarter of an hour early, a lunch nobody punched, a bank run punched
 * twice — none of those could be corrected from the app at all, and payroll is
 * where every one of them is spotted.
 *
 * THE SAME TIME INTERPRETATION AS EVERY OTHER BOX ON THIS SCREEN: every
 * datetime-local here is SHOP wall-clock time, converted by the same
 * toShopInput/fromShopInput pair, labelled with the shop's city, and showing
 * what the typed clock-in means on this device when the two differ. A second
 * interpretation living in one editor is the bug domain/shopTime.ts exists to
 * have ended.
 *
 * VALIDATION IS NOT WRITTEN HERE. It is domain/timeclock.ts's
 * `validateShiftEdit`, the same function App.tsx re-runs before it writes, so
 * the reasons on screen and the reasons for a refusal cannot drift apart. The
 * preview hours come from the same `workedHours` the table and the pay stub
 * use, so the shop's paid-break rules apply to the preview exactly as they
 * will to the saved shift.
 *
 * LOCATION IS NOT EDITABLE AND IS NOT TOUCHED. A shift belongs to the store it
 * started at, for its whole life (see TimeEntry in types.ts) — moving the
 * clock-in time does not move the shop.
 */
interface BreakDraft { id: string; start: string; end: string; reason: BreakReason; note: string }

const ShiftEditor: React.FC<{
  entry: TimeEntry;
  /** Every entry that could collide — the overlap check filters it itself. */
  others: TimeEntry[];
  now: number;
  zone?: string;
  paidBreakRule?: PaidBreakRule;
  onCancel: () => void;
  onSave: (edit: ShiftEdit, note: string) => void;
}> = ({ entry, others, now, zone, paidBreakRule = [], onCancel, onSave }) => {
  const [clockIn, setClockIn] = useState(() => toShopInput(entry.clockIn, zone));
  const [clockOut, setClockOut] = useState(() => (entry.clockOut != null ? toShopInput(entry.clockOut, zone) : ''));
  const [breaks, setBreaks] = useState<BreakDraft[]>(() => (entry.breaks || []).map(b => ({
    id: b.id,
    start: toShopInput(b.start, zone),
    end: b.end != null ? toShopInput(b.end, zone) : '',
    reason: b.reason,
    note: b.note || '',
  })));
  const [note, setNote] = useState('');

  useEscapeKey(onCancel);

  const edit: ShiftEdit = useMemo(() => ({
    clockIn: fromShopInput(clockIn, zone),
    ...(clockOut ? { clockOut: fromShopInput(clockOut, zone) } : {}),
    breaks: breaks.map(b => ({
      id: b.id,
      start: fromShopInput(b.start, zone),
      ...(b.end ? { end: fromShopInput(b.end, zone) } : {}),
      reason: b.reason,
      // A note is only ever offered for 'other', matching the kiosk's break
      // picker — so switching a break's reason away from 'other' drops it.
      ...(b.reason === 'other' && b.note.trim() ? { note: b.note.trim() } : {}),
    })),
  }), [clockIn, clockOut, breaks, zone]);

  const problems = validateShiftEdit(entry, edit, now, others);
  const changes = shiftEditChanges(entry, edit);
  const beforeHours = workedHours(entry, now, paidBreakRule);
  // Only previewed once the edit is sound: hours computed from an invalid
  // shift are a number nobody should be reading off the screen.
  const afterHours = problems.length === 0 ? workedHours(shiftEditPreview(entry, edit), now, paidBreakRule) : null;
  const offset = deviceDiffersFromShop(now, zone);
  const canSave = problems.length === 0 && changes.length > 0 && note.trim().length > 0;
  const maxNow = toShopInput(now, zone);
  const stillOpen = entry.clockOut == null;

  const setBreak = (id: string, patch: Partial<BreakDraft>) =>
    setBreaks(bs => bs.map(b => (b.id === id ? { ...b, ...patch } : b)));

  const timeInput = 'px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-xs text-slate-900 dark:text-slate-100 dark:[color-scheme:dark]';

  return (
    <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2.5 space-y-2.5 text-left">
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Edit this shift
        <span className="font-semibold"> in {safeZone(zone) ? `${zoneCity(zone)} (shop) time` : 'this device\'s time'}</span>.
        {' '}The original punch is kept in the correction history.
      </p>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          Clock in
          <input type="datetime-local" aria-label="Clock in" value={clockIn} max={maxNow}
            onChange={e => setClockIn(e.target.value)} className={timeInput} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          Clock out
          <input type="datetime-local" aria-label="Clock out" value={clockOut} max={maxNow}
            onChange={e => setClockOut(e.target.value)} className={timeInput} />
        </label>
        {/* An open shift may be edited and LEFT OPEN — someone still on the
            clock whose clock-in was wrong should not have to be clocked out to
            fix it. Entering a clock-out closes it. */}
        {stillOpen && !clockOut && (
          <span className="text-[11px] text-emerald-600 dark:text-emerald-400">Still on the clock — leave blank to keep the shift open.</span>
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-[10px] uppercase tracking-wider text-slate-400">Breaks</p>
        {breaks.length === 0 && <p className="text-xs text-slate-400">No breaks on this shift.</p>}
        {breaks.map(b => (
          <div key={b.id} className="flex flex-wrap items-center gap-2">
            <input type="datetime-local" aria-label="Break start" value={b.start} max={maxNow}
              onChange={e => setBreak(b.id, { start: e.target.value })} className={timeInput} />
            <span className="text-xs text-slate-400">to</span>
            <input type="datetime-local" aria-label="Break end" value={b.end} max={maxNow}
              onChange={e => setBreak(b.id, { end: e.target.value })} className={timeInput} />
            <select aria-label="Break reason" value={b.reason}
              onChange={e => setBreak(b.id, { reason: e.target.value as BreakReason })}
              className={timeInput}>
              {BREAK_REASONS.map(r => (
                // Which reasons the shop pays through is asked of the same
                // domain predicate the hours use, rather than re-derived from
                // the settings array here — so the label beside a reason and
                // the figure in the preview can never disagree.
                <option key={r.id} value={r.id}>
                  {r.label}{isPaidBreak({ id: 'x', start: 0, reason: r.id }, paidBreakRule) ? ' (paid)' : ''}
                </option>
              ))}
            </select>
            {b.reason === 'other' && (
              <input type="text" aria-label="Break note" placeholder="What for?" value={b.note}
                onChange={e => setBreak(b.id, { note: e.target.value })} className={`${timeInput} w-36`} />
            )}
            <button onClick={() => setBreaks(bs => bs.filter(x => x.id !== b.id))}
              title="Remove this break" aria-label="Remove this break"
              className="p-0.5 text-slate-400 hover:text-rose-500"><X className="w-3.5 h-3.5" /></button>
          </div>
        ))}
        <button onClick={() => setBreaks(bs => [...bs, {
          // Pre-filled at the clock-in so the row starts inside the shift —
          // an empty box reads as an error the moment it appears.
          id: newId(), start: clockIn, end: '', reason: 'lunch', note: '',
        }])}
          className="text-[11px] text-indigo-600 hover:text-indigo-700 dark:text-indigo-400">+ Add a break</button>
      </div>

      <label className="block text-xs text-slate-600 dark:text-slate-300">
        Why this change <span className="text-rose-500">*</span>
        <input type="text" aria-label="Why this change" value={note} onChange={e => setNote(e.target.value)}
          placeholder="e.g. kiosk clock-in was 15 min early"
          className="mt-1 w-full px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-xs text-slate-900 dark:text-slate-100" />
      </label>

      {/* THE NEW NUMBER BESIDE THE OLD ONE, from the same workedHours the
          period total and the pay stub use — so the shop's paid-break rules
          are already applied to what is previewed here. */}
      <p className="text-xs text-slate-600 dark:text-slate-300">
        Hours: <span className="tabular-nums font-semibold">{beforeHours.toFixed(2)}</span>
        {afterHours != null && (
          <>
            {' → '}
            <span className={`tabular-nums font-semibold ${afterHours === beforeHours ? '' : afterHours < beforeHours ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
              {afterHours.toFixed(2)}
            </span>
          </>
        )}
      </p>

      {problems.length > 0 && (
        <ul className="text-xs text-rose-500 space-y-0.5">
          {/* De-duplicated: three breaks in the future is one thing to fix. */}
          {[...new Set(problems.map(p => p.message))].map(m => <li key={m}>{m}</li>)}
        </ul>
      )}
      {problems.length === 0 && changes.length === 0 && (
        <p className="text-xs text-slate-400">Nothing changed yet.</p>
      )}
      {problems.length === 0 && offset && isFinite(edit.clockIn) && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          That clock-in is <span className="font-semibold">{new Date(edit.clockIn).toLocaleString()}</span> on this device.
        </p>
      )}

      <div className="flex items-center gap-2">
        <button onClick={() => canSave && onSave(edit, note.trim())} disabled={!canSave}
          aria-label="Save shift changes"
          className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-md text-xs font-medium">Save</button>
        <button onClick={onCancel} className="px-3 py-1 text-xs text-slate-500 hover:text-slate-700">Cancel</button>
        {!note.trim() && problems.length === 0 && changes.length > 0 && (
          <span className="text-[11px] text-slate-400">A reason is required.</span>
        )}
      </div>
    </div>
  );
};

/* ---------------- The "corrected" marker ---------------- */
// Shown on any shift with a correction history, in Daily Hours and in the
// payroll breakdown, with every correction listed in its tooltip. The lines
// come from domain/timeclock.ts, which is the one place that knows a
// correction has two shapes — a legacy clock-out-only one and a shift edit.
const CorrectedMarker: React.FC<{ entry: TimeEntry; zone?: string }> = ({ entry, zone }) => (
  <span
    title={correctionHistoryLines(entry, ms => fmtTime(ms, zone), ms => fmtDateTime(ms, zone)).join('\n')}
    className="inline-flex items-center gap-0.5 ml-1.5 text-[10px] text-slate-400 cursor-help"
  >
    <History className="w-3 h-3" /> corrected
  </span>
);

const DailyHours: React.FC<{ users: AppUser[]; entries: TimeEntry[]; allEntries: TimeEntry[]; now: number; onCorrectClockOut?: (entryId: string, newClockOut: number) => void; canEditShifts?: boolean; onEditShift?: (entryId: string, edit: ShiftEdit, note: string) => void; paidBreakRule?: PaidBreakRule; zone?: string; longShiftHours?: number }> = ({ users, entries, allEntries, now, onCorrectClockOut, canEditShifts = false, onEditShift, paidBreakRule = [], zone, longShiftHours = DEFAULT_LONG_SHIFT_HOURS }) => {
  // The date pickers and the range filter work in SHOP dates, so a row
  // cannot appear under a date outside the range the reader selected — which
  // is what happens the moment display and filtering use different zones.
  const today = fmtDate(now, zone);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [fixing, setFixing] = useState<string | null>(null); // entry id being corrected
  // The full editor's own open row. One at a time: opening either closes the
  // other, so two editors can never be typing into the same shift at once.
  const [editing, setEditing] = useState<string | null>(null);
  // Normalize an inverted range so From ≤ To either way it's typed.
  const [lo, hi] = from <= to ? [from, to] : [to, from];

  const nameById = useMemo(() => new Map(users.map(u => [u.id, nameOf(u)])), [users]);

  // Missed clock-outs are surfaced regardless of the selected date range —
  // they need attention whether or not today's range happens to include them.
  const missed = useMemo(() => missedClockOuts(entries, now, zone), [entries, now, zone]);
  // Shifts too long to be plausible — the gap that let a 20.94 h shift through.
  // Surfaced on THIS screen as well as the pay-period review, because the
  // owner was looking at a different day when it mattered and a flag only on
  // the review would not have caught it either.
  const longOnes = useMemo(
    () => entries.filter(e => isLongShift(e, now, longShiftHours, paidBreakRule)).sort((a, b) => a.clockIn - b.clockIn),
    [entries, now, longShiftHours, paidBreakRule],
  );
  const jumpToMissed = (e: TimeEntry) => { const d = fmtDate(e.clockIn, zone); setFrom(d); setTo(d); setFixing(e.id); };

  // Shifts whose clock-in day falls in [lo, hi], grouped by employee, each with
  // its own day total; sorted by employee name.
  const groups = useMemo(() => {
    const inRange = entries.filter(e => e.clockIn != null && fmtDate(e.clockIn, zone) >= lo && fmtDate(e.clockIn, zone) <= hi);
    const byUser = new Map<string, TimeEntry[]>();
    for (const e of inRange) { const list = byUser.get(e.userId) || []; list.push(e); byUser.set(e.userId, list); }
    return [...byUser.entries()]
      .map(([userId, list]) => ({
        userId,
        name: nameById.get(userId) || userId,
        shifts: [...list].sort((a, b) => a.clockIn - b.clockIn),
        totalHours: list.reduce((s, e) => s + workedHours(e, now, paidBreakRule), 0),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [entries, lo, hi, nameById, now, zone, paidBreakRule]);

  const grandTotal = groups.reduce((s, g) => s + g.totalHours, 0);
  const singleDay = lo === hi;

  const dInput = 'px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:[color-scheme:dark]';

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2"><CalendarDays className="w-4 h-4 text-indigo-500" /> Daily hours</h3>
          {/* ALWAYS shown, not only when the device disagrees — a label that
              appears only when something is wrong is one nobody learns to
              look for, and the owner in the shop should read the same words
              as the owner abroad. */}
          <p className="text-[11px] text-slate-400 mt-0.5">{shopTimeNote(zone)}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={() => { setFrom(today); setTo(today); }} className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border ${singleDay && lo === today ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>Today</button>
          <label className="text-xs text-slate-400 flex items-center gap-1">From <input type="date" max={today} value={from} onChange={e => setFrom(e.target.value)} className={dInput} /></label>
          <label className="text-xs text-slate-400 flex items-center gap-1">To <input type="date" max={today} value={to} onChange={e => setTo(e.target.value)} className={dInput} /></label>
        </div>
      </div>

      {missed.length > 0 && (
        <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 flex flex-wrap items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-sm text-amber-800 dark:text-amber-300 font-medium">
            {missed.length} missed clock-out{missed.length !== 1 ? 's' : ''} —
          </span>
          {missed.map(e => (
            <button key={e.id} onClick={() => jumpToMissed(e)}
              className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-800/60">
              {nameById.get(e.userId) || e.userId} · {fmtDate(e.clockIn, zone)}
            </button>
          ))}
        </div>
      )}

      {longOnes.length > 0 && (
        <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 flex flex-wrap items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-sm text-amber-800 dark:text-amber-300 font-medium">
            {longOnes.length} shift{longOnes.length !== 1 ? 's' : ''} over {longShiftHours} h — check before payout:
          </span>
          {longOnes.map(e => (
            <button key={e.id} onClick={() => { const d = fmtDate(e.clockIn, zone); setFrom(d); setTo(d); setFixing(e.id); }}
              className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-800/60">
              {nameById.get(e.userId) || e.userId} · {fmtDate(e.clockIn, zone)} · {fmtHours(workedHours(e, now, paidBreakRule))}
            </button>
          ))}
        </div>
      )}

      {groups.length === 0 ? (
        <p className="text-sm text-slate-400 py-8 text-center">No shifts {singleDay ? 'on this day' : 'in this range'}.</p>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {groups.map(g => (
            <div key={g.userId} className="px-4 py-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-semibold text-slate-800 dark:text-slate-100 capitalize">{g.name}</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">{fmtHours(g.totalHours)}</span>
              </div>
              <div className="overflow-x-auto"><table className="w-full text-sm whitespace-nowrap">
                <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
                  {!singleDay && <th className="text-left py-1 pr-4">Date</th>}
                  <th className="text-left py-1 pr-4">Clock in</th><th className="text-left py-1 pr-4">Clock out</th><th className="text-right py-1">Hours</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-50 dark:divide-slate-800/60">
                  {g.shifts.map(e => {
                    const stale = isMissedClockOut(e, now, zone);
                    const hasCorrections = isCorrectedEntry(e);
                    const tooLong = isLongShift(e, now, longShiftHours, paidBreakRule);
                    return (
                      <React.Fragment key={e.id}>
                        <tr>
                          {!singleDay && <td className="py-1 pr-4 text-slate-500 dark:text-slate-400">{fmtDate(e.clockIn, zone)}</td>}
                          <td className="py-1 pr-4 text-slate-600 dark:text-slate-300 tabular-nums">{fmtTime(e.clockIn, zone)}</td>
                          <td className="py-1 pr-4 text-slate-600 dark:text-slate-300 tabular-nums">
                            {isClockedIn(e) ? (
                              <span className={`inline-flex items-center gap-1 ${stale ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                {stale && <AlertTriangle className="w-3.5 h-3.5" />}
                                {stale ? 'Missed clock-out' : 'On the clock'}
                              </span>
                            ) : fmtTime(e.clockOut!, zone)}
                            {hasCorrections && <CorrectedMarker entry={e} zone={zone} />}
                          </td>
                          <td className="py-1 text-right text-slate-700 dark:text-slate-200 tabular-nums">
                            <span className="inline-flex items-center gap-2 justify-end">
                              {tooLong && (
                                <span title={`Longer than ${longShiftHours} h — check this is right before it is paid.`}
                                  className="inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400 cursor-help">
                                  <AlertTriangle className="w-3 h-3" /> long
                                </span>
                              )}
                              {fmtHours(workedHours(e, now, paidBreakRule))}
                              {/* ON EVERY SHIFT, not only open or missed ones.
                                  This used to be `(stale || isClockedIn(e))`, so a
                                  shift with a clock-out was frozen in the UI
                                  however wrong it was — one overnight outage left a
                                  20.94 h shift closed at the wrong time with no way
                                  to fix it short of editing Firestore by hand.
                                  firestore.rules always allowed the write
                                  (`allow update: if isManagerUp(ws)`, with no
                                  condition on the entry being open); only this
                                  screen refused. Same gate as Daily Hours itself,
                                  no new permission, and the write still goes
                                  through correctClockOut so the original value and
                                  who changed it are kept.

                                  OWNER ONLY NOW. A manager held this under
                                  payroll.manage; corrections are the owner's,
                                  so the handler is simply not passed and the
                                  wrench is not here. firestore.rules refuses
                                  the write either way. */}
                              {onCorrectClockOut && (
                                <button onClick={() => { setEditing(null); setFixing(fixing === e.id ? null : e.id); }}
                                  title={isClockedIn(e) ? 'Fix clock-out' : 'Correct this clock-out'}
                                  className="p-0.5 text-slate-400 hover:text-indigo-600"><Wrench className="w-3.5 h-3.5" /></button>
                              )}
                              {/* THE OWNER ALSO GETS THE FULL EDITOR HERE, beside
                                  the wrench rather than instead of it: the wrench
                                  is the one-field fast path for the common case (a
                                  forgotten clock-out), and it is also exactly what
                                  the owner also had under payroll.manage. Both are
                                  the owner's now; the pencil is the
                                  clock-in/breaks editor (payroll.editShifts). */}
                              {canEditShifts && onEditShift && (
                                <button onClick={() => { setFixing(null); setEditing(editing === e.id ? null : e.id); }}
                                  title="Edit this shift" aria-label="Edit this shift"
                                  className="p-0.5 text-slate-400 hover:text-indigo-600"><Pencil className="w-3.5 h-3.5" /></button>
                              )}
                            </span>
                          </td>
                        </tr>
                        {fixing === e.id && onCorrectClockOut && (
                          <tr>
                            <td colSpan={singleDay ? 3 : 4} className="py-2">
                              <ClockOutFixer entry={e} now={now} zone={zone}
                                onCancel={() => setFixing(null)}
                                onSave={t => { onCorrectClockOut(e.id, t); setFixing(null); }} />
                            </td>
                          </tr>
                        )}
                        {editing === e.id && onEditShift && (
                          <tr>
                            <td colSpan={singleDay ? 3 : 4} className="py-2">
                              {/* `allEntries`, not the store-filtered/date-ranged
                                  list this table renders: an overlap is an overlap
                                  whichever store or day the other shift is on. */}
                              <ShiftEditor entry={e} others={allEntries} now={now} zone={zone}
                                paidBreakRule={paidBreakRule}
                                onCancel={() => setEditing(null)}
                                onSave={(edit, note) => { onEditShift(e.id, edit, note); setEditing(null); }} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table></div>
            </div>
          ))}
          <div className="px-4 py-2.5 flex items-center justify-between bg-slate-50 dark:bg-slate-800/40">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{singleDay ? 'Day total' : 'Range total'}</span>
            <span className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">{fmtHours(grandTotal)}</span>
          </div>
        </div>
      )}
    </div>
  );
};

// --- Payroll summary ---------------------------------------------------------

const PayrollSummary: React.FC<{
  users: AppUser[];
  entries: TimeEntry[];
  payPeriods: PayPeriodPaid[];
  payPeriodApprovals: PayPeriodApproval[];
  payCycle: PayCycle;
  payAnchorISO: string;
  now: number;
  canApprove: boolean;
  canMarkPaid: boolean;
  // Owner-only shift editing — see the Props block at the top of this file.
  canEditShifts?: boolean;
  onEditShift?: (entryId: string, edit: ShiftEdit, note: string) => void;
  onApprovePeriod: (userId: string, period: PayPeriod) => void;
  onApproveAllPeriod: (period: PayPeriod) => void;
  onMarkPaid: (userId: string, period: PayPeriod) => void;
  onUnmarkPaid: (userId: string, period: PayPeriod) => void;
  // Staff bonuses this viewer may see, plus the owner-only add/remove
  // actions. Absent actions simply hide the buttons.
  staffBonuses?: StaffBonus[];
  canAddBonus?: boolean;
  onAddBonus?: (user: AppUser, periodStart: string) => void;
  onDeleteBonus?: (bonusId: string) => void;
  paidBreakRule?: PaidBreakRule;
  paidBreakRuleUpdatedAt?: number;
  // Jump to Users, so the "no rate set" warning is one click from fixing it
  // rather than an instruction to go and find the screen yourself.
  onOpenUsers?: () => void;
  // The shop's zone and the long-shift threshold — see the Props block at the
  // top of this file.
  zone?: string;
  longShiftHours?: number;
  // Multi-store stage 3. `entries` above is the FULL list on purpose — see
  // the call site: payroll is per person across every store they worked.
  locations?: Location[];
  visibleStores?: Location[];
  storeFilter?: string;
  defaultLocationId?: string;
}> = ({ users, entries, payPeriods, payPeriodApprovals, payCycle, payAnchorISO, now, canApprove, canMarkPaid, canEditShifts = false, onEditShift, onApprovePeriod, onApproveAllPeriod, onMarkPaid, onUnmarkPaid, staffBonuses = [], canAddBonus = false, onAddBonus, onDeleteBonus, paidBreakRule = [], paidBreakRuleUpdatedAt, onOpenUsers, zone, longShiftHours = DEFAULT_LONG_SHIFT_HOURS, locations = [], visibleStores = [], storeFilter = '', defaultLocationId = '' }) => {
  const days = PAY_CYCLE_DAYS[payCycle];
  // BOTH GROUPS' periods, newest first. On a bi-weekly cycle the two groups are
  // paid on alternating weeks (domain/payGroups.ts), so the picker interleaves
  // them and each period shows only its own group's people — otherwise "Approve
  // all" on one week would reach across and approve the other.
  const periods = useMemo(() => {
    if (!payGroupsApply(payCycle)) {
      return recentPayPeriods(now, 6, days, payAnchorISO)
        .map(p => ({ ...p, group: 'A' as const, kind: 'regular' as const }));
    }
    const seen = new Set<string>();
    return users
      .filter(isPayrollStaff)
      .flatMap(u => payPeriodsForUser(u, now, payCycle, payAnchorISO, 6))
      .filter(p => {
        const k = `${p.start}:${p.group}:${p.kind}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => b.start - a.start)
      .slice(0, 12);
  }, [users, now, days, payAnchorISO, payCycle]);
  const [periodIdx, setPeriodIdx] = useState(0);
  const period = periods[Math.min(periodIdx, Math.max(0, periods.length - 1))]
    ?? { ...recentPayPeriods(now, 1, days, payAnchorISO)[0], group: 'A' as const, kind: 'regular' as const };
  const [expanded, setExpanded] = useState<string | null>(null);
  // Which shift's inline editor is open, by entry id. One at a time.
  const [editingShift, setEditingShift] = useState<string | null>(null);

  const paidByKey = useMemo(() => {
    const m = new Map<string, PayPeriodPaid>();
    payPeriods.forEach(p => m.set(p.id, p));
    return m;
  }, [payPeriods]);
  const approvedByKey = useMemo(() => {
    const m = new Map<string, PayPeriodApproval>();
    payPeriodApprovals.forEach(a => m.set(a.id, a));
    return m;
  }, [payPeriodApprovals]);

  // Active members, owners last, sorted by name. Everyone who can work a shift.
  const staff = useMemo(
    // isPayrollStaff, not a bare !disabled — the kiosk DEVICE account must
    // never show up here as an employee with zero hours. staffOnPeriod then
    // narrows to the people this period actually belongs to: a group A period
    // never lists group B, and a catch-up period lists only the person who
    // moved.
    // narrows to the people this period actually belongs to: a group A period
    // never lists group B, a catch-up period lists only the person who moved,
    // and a regular period skips anyone whose folded period has absorbed it.
    () => staffOnPeriod(users.filter(isPayrollStaff), period, payCycle, payAnchorISO)
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b))),
    [users, period, payCycle, payAnchorISO],
  );

  // WHICH STORES THIS BREAKDOWN COVERS. With a filter on, just that one —
  // the owner asked "what did Mississauga cost"; with it off, every store the
  // viewer may see.
  const breakdownStores = useMemo(
    () => (storeFilter ? visibleStores.filter(l => l.id === storeFilter) : visibleStores).map(l => l.id),
    [storeFilter, visibleStores],
  );

  const rows = staff.map(u => {
    // paidBreakRule matters here: without it this table showed gross pay
    // computed as if no break were ever paid, contradicting the breakdown
    // line right above it.
    // rateAtFor prices each shift at the rate in force on the day it was
    // clocked in, so a raise inside this period doesn't reprice the hours
    // before it (domain/payRates.ts).
    const pay = periodPayFor(entries, u.id, u.hourlyRate, period, now, paidBreakRule, rateAtFor(u));
    const key = userPeriodKey(u.id, period);
    const paid = paidByKey.get(key);
    const approved = approvedByKey.get(key);
    // PER STORE, from the same entries and the same pricing — a breakdown of
    // `pay` above, never a replacement for it. Someone who worked both stores
    // appears in both, with their own hours; their total stays one number and
    // one approval (domain/shiftLocation.ts).
    const byStore = breakdownStores.length > 1
      ? periodPayByStore(entries, u, period, now, {
          stores: breakdownStores, defaultLocationId, paidBreakRule, rateAt: rateAtFor(u),
        })
      : [];
    return { user: u, pay, paid, approved, byStore };
  });
  const totalHours = rows.reduce((s, r) => s + r.pay.hours, 0);
  const totalGross = rows.reduce((s, r) => s + r.pay.gross, 0);
  const periodStartISO = toISODate(period.start);
  const totalBonus = rows.reduce((s, r) => s + periodPayTotals(r.pay.gross, staffBonuses, r.user.id, periodStartISO).bonus, 0);

  const flags = useMemo(
    () => payrollFlagsFor(entries, users, period, now, paidBreakRule, longShiftHours),
    [entries, users, period, now, paidBreakRule, longShiftHours],
  );

  // WHAT EACH STORE COST TO RUN this period — the question the owner is
  // actually asking. Built from the per-person breakdown above, so every
  // figure here traces back to the people in it.
  const storeTotals = useMemo(
    () => storeTotalsFor(rows.map(r => ({ user: r.user, byStore: r.byStore })), breakdownStores),
    [rows, breakdownStores],
  );

  /**
   * PUNCHES THE PERSON CHOSE THE STORE OF THEMSELVES.
   *
   * A kiosk punch is evidence: the iPad cannot change which store it claims
   * to be. An app punch is a claim — somebody picked a store on their own
   * phone. The owner should be able to tell which is which at payroll, so it
   * sits here beside missed clock-outs and corrections rather than behind a
   * tooltip. It blocks nothing: choosing your own store is the sanctioned way
   * to punch away from the door.
   */
  const selfSelected = useMemo(
    () => entries.filter(e =>
      e.clockIn >= period.start && e.clockIn < period.end && isSelfSelectedLocation(e)),
    [entries, period],
  );

  /**
   * BONUSES ALREADY FILED AGAINST THE WRONG PERIOD.
   *
   * Surfaced beside the payroll flags, NEVER rewritten: changing what a
   * historical period paid out without being asked is worse than the bug,
   * because the owner may already have paid or reconciled from the figure as
   * it stands. Deleting and re-adding is the remedy and it is theirs to make.
   *
   * Computed here rather than inside payrollFlagsFor because resolving a
   * period needs domain/payGroups.ts, and domain/timeclock.ts (where that
   * function lives) is what payGroups imports — putting it there would make an
   * import cycle.
   *
   * Workspace-wide rather than per-period on purpose: a bonus filed against
   * the WRONG period is, by definition, not in the period it should be in, so
   * filtering by the selected period is how it stays invisible.
   */
  const bonusMismatches = useMemo(
    () => bonusPeriodMismatches(staffBonuses, users, payCycle, payAnchorISO),
    [staffBonuses, users, payCycle, payAnchorISO],
  );

  const periodLabel = (p: UserPayPeriod) => userPeriodLabel(p, payGroupsApply(payCycle));

  const nameById = useMemo(() => new Map(users.map(u => [u.id, nameOf(u)])), [users]);

  const handlePrintSummary = () => {
    printPayrollSummary(
      rows.map(r => ({ name: nameOf(r.user), hours: r.pay.hours, rate: r.pay.rate, gross: r.pay.gross, bonus: periodPayTotals(r.pay.gross, staffBonuses, r.user.id, periodStartISO).bonus })),
      { label: periodLabel(period) },
      { storeName: getStoreProfile().storeName },
    );
  };
  const handlePrintStub = (userId: string) => {
    const r = rows.find(x => x.user.id === userId);
    if (!r) return;
    const shifts = entries
      .filter(e => e.userId === userId && e.clockIn >= period.start && e.clockIn < period.end)
      .sort((a, b) => a.clockIn - b.clockIn)
      .map(e => {
        // THE SAME THREE FIGURES THE SCREEN USES, from the same function —
        // never recomputed for print. `in − out − unpaidBreak = hours` holds
        // on the page because `shiftHours` derives all of them together.
        const h = shiftHours(e, now, paidBreakRule);
        return {
          date: toISODate(e.clockIn), in: fmtTime(e.clockIn), out: e.clockOut ? fmtTime(e.clockOut) : '—',
          hours: h.worked.toFixed(2),
          unpaidBreak: h.unpaidBreak >= 0.005 ? h.unpaidBreak.toFixed(2) : '',
          // THE PAID PART TOO, so the Break column can show the time TAKEN
          // rather than only the time docked. A fully-paid lunch used to
          // print "—", which read as "no break", and `h.paidBreak` was
          // already sitting here being thrown away.
          paidBreak: h.paidBreak >= 0.005 ? h.paidBreak.toFixed(2) : '',
        };
      });
    const periodShifts = entries.filter(e => e.userId === userId && e.clockIn >= period.start && e.clockIn < period.end);
    const breaks = totalShiftHours(periodShifts, now, paidBreakRule);
    printPayStub(nameOf(r.user), { name: nameOf(r.user), hours: r.pay.hours, rate: r.pay.rate, gross: r.pay.gross, bonus: periodPayTotals(r.pay.gross, staffBonuses, r.user.id, periodStartISO).bonus }, { label: periodLabel(period) }, shifts, {
      storeName: getStoreProfile().storeName,
      breaks: { paidHours: breaks.paidBreak, unpaidHours: breaks.unpaidBreak, note: paidBreakRuleNote(paidBreakRule) },
    });
  };
  const handleExportCsv = () => {
    const csvRows = rows.map(r => ({
      employee: nameOf(r.user), hours: r.pay.hours.toFixed(2), rate: r.pay.rate.toFixed(2), gross: r.pay.gross.toFixed(2),
      // THE SAME BREAK FIGURES AS THE STUB. The export had hours, rate and
      // gross and nothing about breaks, so "why is this 6.92 and not 8.15"
      // was unanswerable from the file too.
      ...(() => {
        const h = totalShiftHours(
          entries.filter(e => e.userId === r.user.id && e.clockIn >= period.start && e.clockIn < period.end),
          now, paidBreakRule,
        );
        return { paidBreakHours: h.paidBreak.toFixed(2), unpaidBreakHours: h.unpaidBreak.toFixed(2) };
      })(),
      bonus: periodPayTotals(r.pay.gross, staffBonuses, r.user.id, periodStartISO).bonus.toFixed(2),
      total: periodPayTotals(r.pay.gross, staffBonuses, r.user.id, periodStartISO).total.toFixed(2),
      approved: r.approved ? 'yes' : 'no', paid: r.paid ? 'yes' : 'no',
      periodStart: toISODate(period.start), periodEnd: toISODate(period.end - 1),
    }));
    triggerDownload(`payroll-${toISODate(period.start)}.csv`, toCSV(csvRows), 'text/csv;charset=utf-8;');
  };

  // "8.00 hrs (incl. 0.50 hrs paid lunch, 0.75 hrs unpaid)" for the whole
  // period, so the payroll figure is explainable to staff rather than
  // asserted. Says nothing extra when no break time is involved.
  const periodBreakdown = totalShiftHours(
    entries.filter(e => e.clockIn >= period.start && e.clockIn < period.end), now, paidBreakRule,
  );
  const allApproved = rows.length > 0 && rows.every(r => r.approved || r.pay.hours <= 0);

  // Was any figure on this period approved under a DIFFERENT paid-break
  // setting than the one now in force? If so the numbers on screen are not the
  // numbers that were signed off, and saying so is the difference between a
  // reviewable change and a silent one. Approvals written before the setting
  // was captured say nothing — unknown is not the same as different.
  const settingChangedNote = rows
    .map(r => paidBreakSettingNote(r.approved?.paidBreakReasons, paidBreakRule, paidBreakRuleUpdatedAt, r.approved?.paidBreakCapMinutes))
    .find(Boolean) || null;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
          <DollarSign className="w-4 h-4 text-emerald-500" /> Pay period summary
        </h3>
        <div className="flex items-center gap-2 flex-wrap">
          <CalendarDays className="w-4 h-4 text-slate-400" />
          <select
            value={periodIdx}
            onChange={e => setPeriodIdx(Number(e.target.value))}
            className="p-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm"
          >
            {periods.map((p, i) => (
              <option key={`${p.start}-${p.group}-${p.kind}`} value={i}>{periodLabel(p)}{i === 0 ? ' (current)' : ''}</option>
            ))}
          </select>
          {canApprove && !allApproved && (
            <button onClick={() => onApproveAllPeriod(period)} className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/30 dark:text-indigo-300 inline-flex items-center gap-1">
              <ClipboardCheck className="w-3.5 h-3.5" /> Approve all
            </button>
          )}
          <button onClick={handlePrintSummary} title="Print summary" className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"><Printer className="w-4 h-4" /></button>
          <button onClick={handleExportCsv} title="Export CSV" className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"><Download className="w-4 h-4" /></button>
        </div>
      </div>

      {/* WHY THIS PERIOD IS NOT THE USUAL LENGTH. A catch-up period is
          shorter than 14 days and a folded one is 21, and both look like a
          bug beside everyone else's. The note names which it is and says the
          hours are paid once; the wording comes from domain/payGroups.ts so
          the screen, the period dropdown and a pay stub agree. */}
      {periodKindNote(period.kind) && (
        <p className="px-4 pt-3 text-xs text-indigo-600 dark:text-indigo-400">{periodKindNote(period.kind)}</p>
      )}
      <p className="px-4 pt-3 text-xs text-slate-400">
        Gross pay is hours × rate for review only — this records no payment and moves no money. Approve, then pay employees outside this app, then mark the period paid.
      </p>
      {(periodBreakdown.paidBreak >= 0.005 || periodBreakdown.unpaidBreak >= 0.005) && (
        <p className="px-4 pt-1 text-xs text-slate-500 dark:text-slate-400">
          This period: {shiftHoursLabel(periodBreakdown, paidBreakRule)}. Staff punch every break either way — only the pay treatment differs.
          {' '}{paidBreakRuleNote(paidBreakRule)}
        </p>
      )}

      {settingChangedNote && (
        <p className="px-4 pt-1 text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 shrink-0" /> {settingChangedNote}
        </p>
      )}

      {(flags.missedClockOuts.length > 0 || flags.correctedEntries.length > 0 || flags.noRateUsers.length > 0 || flags.longShifts.length > 0 || bonusMismatches.length > 0 || selfSelected.length > 0) && (
        <div className="mx-4 mt-3 px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg flex flex-col gap-1">
          {/* A CLAIM RATHER THAN EVIDENCE — see selfSelected above. */}
          {selfSelected.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5 shrink-0" />
              {selfSelected.length} shift{selfSelected.length !== 1 ? 's' : ''} where the person picked their own store
              ({[...new Set(selfSelected.map(e => nameById.get(e.userId) || e.userId))].join(', ')}) — punched in the app, not at a shop iPad.
            </p>
          )}
          {flags.missedClockOuts.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {flags.missedClockOuts.length} missed clock-out{flags.missedClockOuts.length !== 1 ? 's' : ''} in this period.</p>
          )}
          {flags.correctedEntries.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5"><History className="w-3.5 h-3.5 shrink-0" /> {flags.correctedEntries.length} manager-corrected shift{flags.correctedEntries.length !== 1 ? 's' : ''} in this period.</p>
          )}
          {/* INFORMATIONAL — it sits beside the others and blocks nothing.
              Somebody may genuinely have worked a long day, and a flag that
              stopped payroll would be worked around within a week. */}
          {flags.longShifts.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {flags.longShifts.length} shift{flags.longShifts.length !== 1 ? 's' : ''} over {longShiftHours} h in this period — check before paying.</p>
          )}
          {flags.noRateUsers.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> No hourly rate set for: {flags.noRateUsers.map(nameOf).join(', ')} — gross pay would compute as $0.</p>
          )}
          {/* INFORMATIONAL, like the rest of this strip. It blocks nothing and
              corrects nothing — the owner decides, and deleting and re-adding
              is the remedy. */}
          {bonusMismatches.length > 0 && (
            <div className="text-xs text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
              <History className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {bonusMismatches.length} bonus{bonusMismatches.length !== 1 ? 'es' : ''} counted in a period its date does not fall in:
                <ul className="list-disc ml-4 mt-0.5">
                  {bonusMismatches.slice(0, 5).map(m => <li key={m.bonus.id}>{mismatchLabel(m)}</li>)}
                </ul>
                {bonusMismatches.length > 5 && <span className="block mt-0.5">+{bonusMismatches.length - 5} more.</span>}
                <span className="block mt-0.5 text-amber-700/90 dark:text-amber-400/90">
                  Nothing has been changed. To move one, delete it and add it again — the date now decides the period.
                </span>
              </span>
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto p-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <th className="py-2 pr-3 font-medium"></th>
              <th className="py-2 pr-3 font-medium">Employee</th>
              <th className="py-2 px-2 font-medium text-right">Hours</th>
              <th className="py-2 px-2 font-medium text-right">Rate</th>
              <th className="py-2 px-2 font-medium text-right">Hours pay</th>
              <th className="py-2 px-2 font-medium text-right">Bonus</th>
              <th className="py-2 px-2 font-medium text-right">Total</th>
              <th className="py-2 pl-2 font-medium text-right">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ user, pay, paid, approved, byStore }) => {
              const isOpen = expanded === user.id;
              // "Hours pay + Bonus = Total". Only bonuses ATTACHED to this
              // period count here — a standalone one was paid on the side and
              // folding it in would misstate the period (domain/bonuses.ts).
              const totals = periodPayTotals(pay.gross, staffBonuses, user.id, periodStartISO);
              const periodBonuses = bonusesForPeriod(staffBonuses, user.id, periodStartISO);
              const otherBonuses = bonusesForUser(staffBonuses, user.id).filter(b => b.payPeriodStart !== periodStartISO);
              const shifts = entries
                .filter(e => e.userId === user.id && e.clockIn >= period.start && e.clockIn < period.end)
                .sort((a, b) => a.clockIn - b.clockIn);
              return (
                <React.Fragment key={user.id}>
                  <tr className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2.5 pl-1">
                      <button onClick={() => setExpanded(isOpen ? null : user.id)}
                        aria-label={`${isOpen ? 'Hide' : 'Show'} ${nameOf(user)}'s shifts`}
                        className="p-0.5 text-slate-400 hover:text-indigo-600">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </button>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-200">
                      {nameOf(user)}
                      {/* WHERE THEIR HOURS WERE WORKED. Somebody who worked
                          both stores shows both, with their own hours in
                          each — and the row's total beside it is still ONE
                          number for ONE person. Only shown when more than
                          one store is in view; a single-store period would
                          just be restating the total. */}
                      {byStore.length > 0 && (
                        <span className="block text-[11px] text-slate-400 mt-0.5">
                          {byStore.map(b => `${locationName(locations, b.locationId)} ${b.pay.hours.toFixed(2)} h`).join(' · ')}
                        </span>
                      )}
                      {!user.hourlyRate && (
                        onOpenUsers
                          ? <button onClick={onOpenUsers} className="ml-1 text-[11px] text-amber-500 underline hover:text-amber-600"
                              title="Set this person's hourly rate in Users">no rate set</button>
                          : <span className="ml-1 text-[11px] text-amber-500">no rate set</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums">{pay.hours.toFixed(2)}</td>
                    {/* A period that straddles a raise has no single rate, so it
                        shows both lines rather than one number that is wrong for
                        half the hours (domain/payRates.ts). */}
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-500">
                      {pay.rateSplit && pay.segments
                        ? <span className="text-[11px] leading-tight" title="A rate change falls inside this period">{segmentsLabel(pay.segments)}</span>
                        : fmtMoney(pay.rate)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{fmtMoney(totals.hoursPay)}</td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{totals.bonus > 0 ? fmtMoney(totals.bonus) : <span className="text-slate-400">—</span>}</td>
                    <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-100">{fmtMoney(totals.total)}</td>
                    <td className="py-2.5 pl-2 text-right">
                      <span className="inline-flex items-center gap-2 justify-end flex-wrap">
                        {canAddBonus && (
                          <button onClick={() => onAddBonus?.(user, periodStartISO)} title="Add a bonus for this employee"
                            className="px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-300">
                            + Bonus
                          </button>
                        )}
                        {pay.hours > 0 && (
                          <button onClick={() => handlePrintStub(user.id)} title="Print pay stub" className="text-slate-400 hover:text-indigo-600"><Printer className="w-3.5 h-3.5" /></button>
                        )}
                        {paid ? (
                          <>
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400" title={`Marked paid ${new Date(paid.markedAt).toLocaleDateString()}`}>
                              <Check className="w-3.5 h-3.5" /> Paid
                            </span>
                            {canMarkPaid && (
                              <button onClick={() => onUnmarkPaid(user.id, period)} title="Undo paid" className="text-slate-400 hover:text-rose-500">
                                <Undo2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        ) : approved ? (
                          canMarkPaid ? (
                            <button
                              onClick={() => onMarkPaid(user.id, period)}
                              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300"
                            >
                              Mark paid
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400"><ClipboardCheck className="w-3.5 h-3.5" /> Approved</span>
                          )
                        ) : canApprove && pay.hours > 0 ? (
                          <button
                            onClick={() => onApprovePeriod(user.id, period)}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/30 dark:text-indigo-300"
                          >
                            Approve
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </span>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={8} className="py-2 px-4 bg-slate-50 dark:bg-slate-800/40">
                        {/* Bonuses for this employee. Period-attached ones
                            first (they make up the Bonus column above), then
                            any standalone "on the side" ones, which are shown
                            for completeness but are deliberately NOT in this
                            period's total. */}
                        {(periodBonuses.length > 0 || otherBonuses.length > 0) && (
                          <div className="mb-3">
                            <p className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">Bonuses</p>
                            <ul className="space-y-1">
                              {periodBonuses.map(b => (
                                <li key={b.id} className="flex items-center gap-2 text-xs">
                                  <span className="tabular-nums font-semibold text-slate-700 dark:text-slate-200">{fmtMoney(b.amount)}</span>
                                  <span className="text-slate-500 dark:text-slate-400 truncate">{b.date} · {b.reason} · {BONUS_PAID_FROM_LABEL[b.paidFrom]}</span>
                                  {canAddBonus && onDeleteBonus && (
                                    <button onClick={() => { if (window.confirm(`Remove this ${fmtMoney(b.amount)} bonus? Any cash already paid out of the drawer is NOT credited back — log that separately if the money was returned.`)) onDeleteBonus(b.id); }}
                                      title="Remove bonus" className="ml-auto text-slate-400 hover:text-rose-500"><X className="w-3 h-3" /></button>
                                  )}
                                </li>
                              ))}
                              {otherBonuses.map(b => (
                                <li key={b.id} className="flex items-center gap-2 text-xs opacity-70">
                                  <span className="tabular-nums text-slate-600 dark:text-slate-300">{fmtMoney(b.amount)}</span>
                                  <span className="text-slate-400 truncate">{b.date} · {b.reason} · on the side (not in this period)</span>
                                  {canAddBonus && onDeleteBonus && (
                                    <button onClick={() => { if (window.confirm(`Remove this ${fmtMoney(b.amount)} bonus? Any cash already paid out of the drawer is NOT credited back — log that separately if the money was returned.`)) onDeleteBonus(b.id); }}
                                      title="Remove bonus" className="ml-auto text-slate-400 hover:text-rose-500"><X className="w-3 h-3" /></button>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {shifts.length === 0 ? (
                          <p className="text-xs text-slate-400 py-2">No shifts in this period.</p>
                        ) : (
                          <table className="w-full text-xs">
                            <thead className="text-[10px] uppercase tracking-wider text-slate-400"><tr>
                              <th className="text-left py-1 pr-4">Date</th><th className="text-left py-1 pr-4">In</th><th className="text-left py-1 pr-4">Out</th><th className="text-left py-1 pr-4">Breaks</th><th className="text-right py-1">Hours</th>
                              {/* The edit column. Only there for an owner, so
                                  nothing on a manager's screen moves. */}
                              {canEditShifts && onEditShift && <th className="py-1 pl-2" />}
                            </tr></thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {shifts.map(e => (
                                <React.Fragment key={e.id}>
                                <tr>
                                  <td className="py-1 pr-4 text-slate-500 dark:text-slate-400">{fmtDate(e.clockIn, zone)}</td>
                                  <td className="py-1 pr-4 tabular-nums">{fmtTime(e.clockIn, zone)}</td>
                                  <td className="py-1 pr-4 tabular-nums">
                                    {e.clockOut ? fmtTime(e.clockOut, zone) : '—'}
                                    {/* An edited shift says so, with every
                                        correction in the tooltip — the same
                                        marker Daily Hours has always shown. */}
                                    {isCorrectedEntry(e) && <CorrectedMarker entry={e} zone={zone} />}
                                  </td>
                                  {/* Named, so a paid lunch and an unpaid bank
                                      run on the same shift are told apart —
                                      and, with a cap set, so a lunch that was
                                      only PARTLY paid does not read as fully
                                      paid. A 90-minute lunch tagged plainly
                                      "(paid)" with 60 of it deducted is the
                                      screen that starts an argument on
                                      payday. The split and the wording both
                                      come from domain/timeclock.ts, so the
                                      label cannot contradict the hours beside
                                      it. */}
                                  <td className="py-1 pr-4">
                                    {(e.breaks || []).length === 0 ? '—' : breakSplit(e, now, paidBreakRule).map(s => {
                                      const lab = breakPayLabel(s, paidBreakRule);
                                      return (
                                        <span key={s.id} title={lab.title || undefined}
                                          className={`inline-block mr-1.5 ${lab.tone === 'paid' ? 'text-emerald-600 dark:text-emerald-400' : lab.tone === 'part' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>
                                          {s.reason ? breakReasonLabel(s.reason) : 'Break'}{lab.suffix}
                                        </span>
                                      );
                                    })}
                                  </td>
                                  <td className="py-1 text-right tabular-nums" title={shiftHoursLabel(shiftHours(e, now, paidBreakRule), paidBreakRule)}>{workedHours(e, now, paidBreakRule).toFixed(2)}</td>
                                  {/* THE PENCIL, AFTER HOURS. This table was
                                      read-only: the shift whose clock-in is
                                      wrong is noticed HERE, and the only fix
                                      in the app was a clock-out-only wrench in
                                      a different section. Owner only. */}
                                  {canEditShifts && onEditShift && (
                                    <td className="py-1 pl-2 text-right">
                                      <button onClick={() => setEditingShift(editingShift === e.id ? null : e.id)}
                                        title="Edit this shift" aria-label="Edit this shift"
                                        className="p-0.5 text-slate-400 hover:text-indigo-600"><Pencil className="w-3.5 h-3.5" /></button>
                                    </td>
                                  )}
                                </tr>
                                {canEditShifts && onEditShift && editingShift === e.id && (
                                  <tr>
                                    <td colSpan={6} className="py-2">
                                      {/* `entries` is the FULL list (see the
                                          call site) — an overlap is an overlap
                                          whichever store or period it is on. */}
                                      <ShiftEditor entry={e} others={entries} now={now} zone={zone}
                                        paidBreakRule={paidBreakRule}
                                        onCancel={() => setEditingShift(null)}
                                        onSave={(edit, note) => { onEditShift(e.id, edit, note); setEditingShift(null); }} />
                                    </td>
                                  </tr>
                                )}
                                </React.Fragment>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={8} className="py-6 text-center text-slate-400">No staff to show.</td></tr>
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="font-semibold text-slate-700 dark:text-slate-200">
                <td className="py-2.5" />
                <td className="py-2.5 pr-3">Total</td>
                <td className="py-2.5 px-2 text-right tabular-nums">{totalHours.toFixed(2)}</td>
                <td className="py-2.5 px-2" />
                <td className="py-2.5 px-2 text-right tabular-nums">{fmtMoney(totalGross)}</td>
                <td className="py-2.5 px-2 text-right tabular-nums">{totalBonus > 0 ? fmtMoney(totalBonus) : '—'}</td>
                <td className="py-2.5 px-2 text-right tabular-nums">{fmtMoney(totalGross + totalBonus)}</td>
                <td className="py-2.5 pl-2" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* --- WHAT EACH STORE COST TO RUN ---------------------------------
          The owner's actual question. These add up to the period total above:
          a person who worked both stores is counted in both, with the hours
          they worked at each, and once in each store's headcount. It does NOT
          split anybody's pay — approval and payment stay per person, one stub
          each, however many stores they worked. */}
      {storeTotals.length > 0 && (
        <div className="px-4 pb-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2 flex items-center gap-1.5">
            <Store className="w-3.5 h-3.5" /> Wage cost by store
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {storeTotals.map(t => (
              <div key={t.locationId} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">{locationName(locations, t.locationId)}</span>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {t.hours.toFixed(2)} h · {fmtMoney(t.gross)} · {t.people} {t.people === 1 ? 'person' : 'people'}
                </span>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-400 mt-2">
            Hours only — bonuses are paid per person, not per store. Somebody who worked both
            stores appears in both and is still paid once.
          </p>
        </div>
      )}
    </div>
  );
};

/* ---------------- Add bonus (owner only) ---------------- */
//
// A bonus can be attached to the pay period it was earned in, or stand alone
// ("on the side") — which is how these are usually paid. Forcing one into a
// period it wasn't part of would misstate that period's payout, so the choice
// is explicit rather than implied by where the button was clicked.
/**
 * THE PERIOD COMES FROM THE DATE, NOT FROM THE DROPDOWN.
 *
 * It used to read `payPeriodStart: attach ? periodStart : undefined`, where
 * `periodStart` was the SELECTED period from the Pay period summary above. The
 * `date` field the owner filled in never influenced it. So: period ended
 * yesterday, today is a new period, owner types yesterday's date — the bonus
 * filed against the new period, the old period's payout never moved, and
 * nothing on screen said so.
 *
 * The date is what the owner actually stated. The dropdown's period is passed
 * in only to date the FORM (it is still where the owner was standing), and
 * making the dropdown drive the date instead would be the same bug pointed the
 * other way.
 */
const AddBonusModal: React.FC<{
  user: AppUser;
  /**
   * The period the summary was showing. Used ONLY to seed the date field, so
   * adding a bonus from a past period's row starts on a day inside it instead
   * of on today. It no longer decides where the money lands.
   */
  periodStart: string;
  payCycle: PayCycle;
  payAnchorISO: string;
  onClose: () => void;
  onSave: (b: Omit<StaffBonus, 'id' | 'createdBy' | 'createdByEmail' | 'createdAt'>) => void;
}> = ({ user, periodStart, payCycle, payAnchorISO, onClose, onSave }) => {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  /**
   * Seeded with today when today is INSIDE the period being viewed, and with
   * that period's start otherwise.
   *
   * This is the one thing the dropdown's period is still good for. Clicking
   * "+ Bonus" on a past period's row means "a bonus for that period", so
   * offering today's date — which now resolves to the CURRENT period — would
   * make the obvious action do the surprising thing. Seeding inside the row
   * clicked makes it work with no typing.
   *
   * It is only a DEFAULT. Whatever the owner changes it to is what decides the
   * period, and the line below always states where that is.
   */
  const [date, setDate] = useState(() => {
    const today = toISODate(Date.now());
    if (!periodStart) return today;
    const todaysPeriod = resolveBonusPeriod(user, today, payCycle, payAnchorISO).periodStart;
    return todaysPeriod === periodStart ? today : periodStart;
  });
  const [paidFrom, setPaidFrom] = useState<BonusPaidFrom>('store_cash');
  const [attach, setAttach] = useState(true);
  useEscapeKey(onClose);

  // Recomputed on every keystroke in the date field, for the user the bonus is
  // FOR — a person who changed pay groups has different boundaries.
  const resolved = useMemo(
    () => resolveBonusPeriod(user, date, payCycle, payAnchorISO),
    [user, date, payCycle, payAnchorISO],
  );

  const draft = {
    userId: user.id, userEmail: user.email,
    amount: parseFloat(amount) || 0, date, reason: reason.trim(), paidFrom,
    // Derived from the DATE. Standalone when the owner unticks attach, and
    // standalone too when the date falls in no period for this person — never
    // snapped to the nearest one.
    payPeriodStart: attach ? resolved.periodStart : undefined,
  };
  const valid = canSaveBonus(draft);

  const field = 'w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100';
  const label = 'block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-amber-500" /> Bonus for {user.email.split('@')[0]}
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Amount ($)</label>
              <input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} autoFocus className={field} />
            </div>
            <div>
              <label className={label}>Date paid</label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} />
            </div>
          </div>
          <div>
            <label className={label}>Reason</label>
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. busy Saturday, hit the repair target" className={field} />
          </div>
          <div>
            <label className={label}>Paid from</label>
            <select value={paidFrom} onChange={e => setPaidFrom(e.target.value as BonusPaidFrom)} className={field}>
              {BONUS_PAID_FROM_OPTIONS.map(v => <option key={v} value={v}>{BONUS_PAID_FROM_LABEL[v]}</option>)}
            </select>
            <p className="text-[11px] text-slate-400 mt-1">
              {paidFrom === 'store_cash'
                ? `Logs a cash-out against the drawer for ${date}.`
                : "Doesn't touch the cash drawer."}
            </p>
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" className="mt-0.5" checked={attach} onChange={e => setAttach(e.target.checked)} />
            <span>Count this in the pay period the date above falls in. Untick for a bonus paid on the side — it still counts in profit, just not in any period's total.</span>
          </label>
          {/* THE RESOLVED PERIOD, STATED BEFORE SAVING, and updated as soon as
              the date changes. Not a warning after the fact: the owner should
              never have to work out which period a date belongs to. */}
          {attach && (
            <p className={`text-[11px] rounded-lg px-2.5 py-2 ${resolved.period
              ? 'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/20'
              : 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20'}`}>
              {bonusPeriodLabel(resolved)}
              {/* Said out loud when the date lands somewhere other than the
                  period the owner was looking at — the exact case that used to
                  pass silently. */}
              {resolved.periodStart && periodStart && resolved.periodStart !== periodStart && (
                <span className="block mt-1 font-semibold">
                  Note: that is not the period you were viewing ({periodStart}). The date decides.
                </span>
              )}
            </p>
          )}
          <p className="text-[11px] text-slate-400">
            Recorded as a bonus, not a Wages expense — the Wages category is informational and never reduces net profit. This does.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Cancel</button>
            <button onClick={() => valid && onSave(draft)} disabled={!valid}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-600 disabled:opacity-40 text-white">
              Add bonus
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
