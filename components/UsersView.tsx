import React, { useState, useEffect } from 'react';
import { Users, UserPlus, ShieldCheck, Ban, CheckCircle2, Trash2, Mail, Eye, DollarSign, KeyRound, X, Lock, MessageSquarePlus, AlertTriangle, RotateCcw, UserCog, Tablet, Store, CalendarClock } from 'lucide-react';
import { AppUser, WorkspaceInvite, Role, StaffNote, Location, PayGroup, CatchUpTreatment } from '../types';
import { ROLE_LABEL } from '../services/rbac';
import { canAssignPin, isValidPinFormat, PIN_MAX_LENGTH, canHaveKioskPin, isValidKioskPinFormat, KIOSK_PIN_LENGTH } from '../domain/pin';
import { sortStaffNotes, canAddStaffNote } from '../domain/staffNotes';
import { validatePassword, canResetPasswordFor, MIN_PASSWORD_LENGTH } from '../domain/password';
import { useSubmitGuard } from '../hooks/useSubmitGuard';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { selectOnFocus } from '../hooks/selectOnFocus';
import { rateHistoryForDisplay, effectiveFromLabel } from '../domain/payRates';
import {
  PAY_GROUPS, PAY_GROUP_LABEL, payGroupOf, payGroupsApply, WEEKLY_GROUPS_NOTE,
  pendingMoveFor, payGroupHistoryForDisplay, catchUpPeriod, foldedPeriod, DEFAULT_CATCH_UP,
} from '../domain/payGroups';
import { PayCycle, toISODate } from '../domain/timeclock';
import { lastDayInRange } from '../domain/shopTime';
import { activeLocations, permittedLocations, LOCATION_ACCESS_NOT_PAYROLL } from '../domain/locations';
import { kioskStoreIssue, KIOSK_STORE_ISSUE_MESSAGE } from '../domain/kiosk';

interface Props {
  me: AppUser;
  users: AppUser[];
  invites: WorkspaceInvite[];
  canManageAll?: boolean; // owner = manage all roles; false (manager) = technicians only
  onSetRole: (uid: string, role: Role) => void;
  onSetDisabled: (uid: string, disabled: boolean) => void;
  onSetAllowProfit: (uid: string, allow: boolean) => void;
  // Owner only. A rate change carries the date it takes effect: a raise must
  // not reprice hours already worked (domain/payRates.ts).
  onChangeRate?: (uid: string, rate: number, effectiveFrom: string) => void;
  /**
   * Owner only. Which alternating pay week this person is on
   * (domain/payGroups.ts). The move takes effect at a period boundary, and
   * carries the owner's choice for the week between the two schedules: its own
   * short catch-up period (the default) or folded into their first period in
   * the new group.
   */
  onSetPayGroup?: (uid: string, group: PayGroup, effectiveFrom: string, catchUp: CatchUpTreatment) => void;
  /** Call off a move that has not taken effect yet. */
  onCancelPayGroupMove?: (uid: string, effectiveFrom: string) => void;
  /** Change a recorded move's catch-up treatment, while that is still safe. */
  onSetPayGroupCatchUp?: (uid: string, effectiveFrom: string, catchUp: CatchUpTreatment) => void;
  // The workspace pay cycle + the default boundary a change takes effect on,
  // so this screen can offer sensible dates without recomputing the schedule.
  payCycle?: PayCycle;
  nextBoundaryISO?: string;
  // The workspace anchor and today, so the pay-group dialog can state the
  // DATES the catch-up week covers, and the row can tell a pending move from
  // a landed one. Both come from the one place that owns them (App.tsx).
  payAnchorISO?: string;
  todayISO?: string;
  onInvite: (email: string, role: Role) => void;
  onDeleteInvite: (email: string) => void;
  // Create a fully-usable account directly — email, password and an optional
  // PIN, set right now (createStaffUser Cloud Function), instead of a
  // "pending invite" the new hire has to self-claim by signing in with a
  // password only they know. Owner may create manager/employee/technician;
  // a manager (canManageAll false) may create technician only — same role
  // ceiling as onInvite's inviteRoles. Resolves to null on success, or an
  // error message to show in the dialog.
  onCreateUser?: (input: { email: string; password: string; role: Role; pin?: string }) => Promise<string | null>;
  // Auto-lock PIN — a manager/owner may set a PIN for anyone strictly below
  // their role (never a peer or above; see domain/pin.ts canAssignPin).
  onSetPin?: (uid: string, pin: string) => Promise<boolean>;
  // KIOSK PUNCH PIN — a different credential from the unlock PIN above (see
  // types.ts's AppUser). Owner-only, exactly 6 digits, and it only ever
  // identifies someone at the shared door iPad.
  onSetKioskPin?: (uid: string, pin: string) => Promise<boolean>;
  onClearKioskPin?: (uid: string) => Promise<boolean>;
  // Owner-only: create the kiosk DEVICE account (role 'kiosk'), and delete it
  // again in one click if the iPad is lost or retired.
  onCreateKioskDevice?: (input: { email: string; password: string }) => Promise<string | null>;
  onRevokeKioskDevice?: (uid: string) => void;
  // Auto-lock timer — owner + manager (security.manage).
  canManageSecurity?: boolean;
  autoLockMinutes?: number;
  onSetAutoLockMinutes?: (minutes: number) => void;
  // Owner-only staff password reset (setStaffPassword Cloud Function). Absent
  // for a manager viewing the Technicians screen — the callable would refuse a
  // non-owner caller anyway, this just doesn't render the button.
  // Resolves to null on success, or an error message to show in the dialog.
  onResetPassword?: (uid: string, newPassword: string) => Promise<string | null>;
  /**
   * WHICH STORES SOMEBODY MAY WORK AT (multi-store stage 2). Owner-only — the
   * control is not rendered for a manager, and no manager-writable branch in
   * firestore.rules names `locationIds`, so a manager cannot grant themselves
   * another store either way. Absent in a single-store workspace.
   */
  locations?: Location[];
  onSetLocations?: (uid: string, locationIds: string[]) => void;
  /**
   * WHICH STORE A KIOSK DEVICE IS (multi-store stage 3). Owner-only, and a
   * DIFFERENT question from `onSetLocations` above: that one says which till a
   * person may touch, this one says where an iPad's punches are filed. Absent
   * for a manager, and the control is not rendered without stores to pick.
   */
  onSetKioskLocation?: (deviceUid: string, locationId: string) => void;
  // Owner-only internal staff shoutout/notes log (services/rbac.ts's staffNotes.manage).
  staffNotes?: StaffNote[];
  canManageStaffNotes?: boolean;
  onAddStaffNote?: (text: string) => void;
  onDeleteStaffNote?: (id: string) => void;
}

const AUTO_LOCK_OPTIONS = [1, 2, 4, 5, 10, 15, 30];
/**
 * WHICH STORE ONE KIOSK IPAD IS — owner-only (multi-store stage 3).
 *
 * CHANGING IT IS DELIBERATE AND CONFIRMED. An accidental switch mid-period
 * silently misfiles everyone's hours from that moment on, and the hours
 * already recorded keep the store they were punched at (a shift belongs to
 * where it started), so a mistaken switch is not undone by switching back.
 * The confirmation says exactly that.
 *
 * The device's own stored name is checked against the live store list here —
 * the kiosk cannot do it, because it deliberately does not read that list
 * (domain/kiosk.ts) — so the owner is the one who sees a device pointing at a
 * closed or vanished store, or showing a store's old name.
 */
const KioskStoreControl: React.FC<{
  device: AppUser;
  locations: Location[];
  onChange: (locationId: string) => void;
}> = ({ device, locations, onChange }) => {
  const stores = activeLocations(locations);
  const issue = kioskStoreIssue(device, locations);
  const current = stores.find(l => l.id === device.kioskLocationId);

  const pick = (id: string) => {
    if (!id || id === device.kioskLocationId) return;
    const next = stores.find(l => l.id === id);
    if (!next) return;
    if (!current) {
      onChange(id);
      return;
    }
    // Only a CHANGE is confirmed; setting an unconfigured iPad for the first
    // time has nothing to misfile.
    const ok = window.confirm(
      `Change this iPad from ${current.name} to ${next.name}?\n\n`
      + `Every punch made on it from now on will be recorded at ${next.name}. `
      + `Hours already punched stay at ${current.name} — a shift belongs to where it started, so switching back does not undo them.\n\n`
      + 'Only do this if the iPad has physically moved.',
    );
    if (ok) onChange(id);
  };

  return (
    <span className="inline-flex items-center gap-1.5">
      <Store className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
      <select
        aria-label="Kiosk store"
        value={device.kioskLocationId || ''}
        onChange={e => pick(e.target.value)}
        className="text-xs font-medium px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
      >
        <option value="">No store set</option>
        {stores.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
      {issue && (
        <span title={KIOSK_STORE_ISSUE_MESSAGE[issue]}
          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${issue === 'stale-name'
            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
            : 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300'}`}>
          {issue === 'not-set' ? 'Will not record hours' : issue === 'stale-name' ? 'Renamed — re-save' : 'Needs attention'}
        </span>
      )}
    </span>
  );
};


/**
 * WHICH STORES ONE PERSON MAY WORK AT — owner-only (multi-store stage 2).
 *
 * A LIST of checkboxes, not a dropdown: staff cover both shops, and a control
 * that only let you pick one would have been wrong the first week somebody
 * filled in a shift across town.
 *
 * TICKING NOTHING IS NOT A LOCKOUT. An empty list means the default store —
 * which is what every account holds until the owner sets one deliberately —
 * and the control says so on screen rather than leaving somebody to find out
 * by locking a colleague out of the till. The owner themselves always holds
 * every store, so their row shows that instead of offering checkboxes that
 * would do nothing.
 *
 * AND IT IS NOT PAYROLL. Said in the control, because it is the obvious wrong
 * guess about what this does: hours come from whichever kiosk somebody punches
 * in at, and a pay period still spans both stores.
 */
const StoreAccessControl: React.FC<{
  user: AppUser;
  locations: Location[];
  onChange: (locationIds: string[]) => void;
}> = ({ user, locations, onChange }) => {
  const [open, setOpen] = useState(false);
  const stores = activeLocations(locations);
  const held = (user.locationIds || []).filter(id => stores.some(l => l.id === id));
  const isOwner = user.role === 'owner';
  // What this person ACTUALLY gets, resolved by the same function the app
  // reads at runtime — so the summary can never claim something the app does
  // not do.
  const effective = permittedLocations(user, locations);
  const summary = isOwner
    ? 'All stores'
    : held.length
      ? effective.map(l => l.name).join(', ')
      : `${effective.map(l => l.name).join(', ') || 'Default store'} (default)`;

  const toggle = (id: string) => {
    onChange(held.includes(id) ? held.filter(x => x !== id) : [...held, id]);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => !isOwner && setOpen(o => !o)}
        disabled={isOwner}
        title={isOwner ? 'The owner always works every store' : LOCATION_ACCESS_NOT_PAYROLL}
        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-60 disabled:cursor-default"
      >
        <Store className="w-3.5 h-3.5" /> {summary}
      </button>
      {open && !isOwner && (
        <div className="absolute right-0 z-20 mt-1 w-72 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl">
          <p className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">Stores {user.email.split('@')[0]} works at</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-2">{LOCATION_ACCESS_NOT_PAYROLL}</p>
          <div className="space-y-1">
            {stores.map(l => (
              <label key={l.id} className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" className="rounded" checked={held.includes(l.id)} onChange={() => toggle(l.id)} />
                {l.name}
              </label>
            ))}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">
            {held.length === 0
              ? 'None ticked — they work the default store. Nobody is locked out by leaving this empty.'
              : 'They see and act on these stores only.'}
          </p>
          <button type="button" onClick={() => setOpen(false)} className="mt-2 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">Done</button>
        </div>
      )}
    </div>
  );
};


// The roles the per-user dropdown offers. 'kiosk' is deliberately ABSENT: a
// kiosk is a device, created through its own explicit "Add kiosk device"
// action below, and promoting a person to a kiosk (or a kiosk to a person)
// by picking it off a dropdown would be a mistake waiting to happen.
const ROLES: Role[] = ['owner', 'manager', 'employee', 'technician'];

// Owner-only pay-rate control.
//
// It is NOT a plain number input any more, because a rate is not a single
// number: the old input wrote hourlyRate directly, which repriced every unpaid
// hour in the period — including hours worked before the raise. A change now
// carries the date it takes effect (domain/payRates.ts), defaulting to the
// start of the next pay period, and the history is shown underneath so the
// owner can see what somebody has been on.
const RateControl: React.FC<{
  user: AppUser;
  defaultEffectiveFrom: string;
  onChange: (rate: number, effectiveFrom: string) => void;
}> = ({ user, defaultEffectiveFrom, onChange }) => {
  const [open, setOpen] = useState(false);
  const [rate, setRate] = useState('');
  const [from, setFrom] = useState(defaultEffectiveFrom);
  const history = rateHistoryForDisplay(user);
  const current = user.hourlyRate;

  const start = () => {
    setRate(current != null ? String(current) : '');
    // A person with NO rate yet is not getting a raise — they are being given a
    // rate for the first time, which applies to everything they have worked.
    setFrom(current == null ? '' : defaultEffectiveFrom);
    setOpen(true);
  };

  const commit = () => {
    const n = parseFloat(rate);
    if (!Number.isFinite(n) || n < 0) return;
    const next = Math.round(n * 100) / 100;
    if (from && from < defaultEffectiveFrom && !window.confirm(
      `Backdating this rate to ${from} will change what is owed for work ALREADY DONE in every unpaid pay period from that date on.\n\nPeriods that have already been paid out are never changed.\n\nContinue?`,
    )) return;
    onChange(next, from);
    setOpen(false);
  };

  return (
    <div className="relative">
      <button onClick={start}
        title={current == null ? 'No hourly rate set' : 'Change hourly rate'}
        className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium ${current == null ? 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'} hover:bg-slate-200 dark:hover:bg-slate-700`}>
        <DollarSign className="w-3.5 h-3.5" />
        {current == null ? 'Set rate' : `${current.toFixed(2)}/hr`}
      </button>

      {open && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={() => setOpen(false)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700 p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800 dark:text-slate-100">Change rate — {user.email}</h3>
            <div>
              <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">New rate ($/hr)</label>
              <input autoFocus type="number" min={0} step="0.25" inputMode="decimal" value={rate}
                onChange={e => setRate(e.target.value)} onFocus={selectOnFocus}
                className="w-full p-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm" />
            </div>
            <div>
              <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Effective from</label>
              <input type="date" value={from} onChange={e => setFrom(e.target.value)}
                className="w-full p-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm" />
              <p className="text-[11px] text-slate-400 mt-1">
                {from === defaultEffectiveFrom
                  ? 'The start of the next pay period — hours already worked keep the old rate.'
                  : from && from < defaultEffectiveFrom
                    ? 'Backdated: this will reprice unpaid periods from that date. Already-paid periods are never changed.'
                    : 'Hours before this date keep the old rate.'}
              </p>
            </div>

            {history.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Rate history</p>
                <ul className="space-y-0.5 max-h-32 overflow-y-auto">
                  {history.map((r, i) => (
                    <li key={`${r.effectiveFrom}-${i}`} className="text-xs text-slate-600 dark:text-slate-300 flex justify-between gap-2">
                      <span>${r.rate.toFixed(2)}/hr</span>
                      <span className="text-slate-400">{effectiveFromLabel(r)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setOpen(false)} className="px-3 py-1.5 text-sm rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
              <button onClick={commit} disabled={!rate} className="px-3 py-1.5 text-sm rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-medium">Save rate</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * OWNER-ONLY PAY-GROUP PICKER. Hidden on a weekly cycle, where both groups
 * land on the same boundaries and the setting would do nothing.
 *
 * WHAT WAS WRONG WITH IT. A move always takes effect at the next period
 * boundary, so on the day it is made `payGroup` — which means "the group they
 * are in TODAY" — is still the old one. This control read `payGroupOf(user)`,
 * so the dropdown snapped straight back to the old group the moment the owner
 * confirmed, and nothing anywhere said a move had been recorded. The data was
 * right. The screen said the confirmed move had not happened.
 *
 * WHAT THE DROPDOWN SHOWS IS UNCHANGED: today's group. That is what the field
 * means, and it is what the period list, the payroll screen and every paid
 * record agree with — a dropdown showing the pending group would disagree with
 * all of them. The pending move is shown BESIDE it instead, as a chip naming
 * the group and the date, with the group history behind it in the same
 * `from <date>` wording as the rate history on this row.
 *
 * `window.confirm` is gone because the move now carries a CHOICE (what happens
 * to the catch-up week), which a yes/no box cannot ask. The dialog follows
 * `RateControl` above: same shape, same history list, same vocabulary.
 */
const PayGroupControl: React.FC<{
  user: AppUser;
  nextBoundaryISO: string;
  todayISO: string;
  payCycle: PayCycle;
  payAnchorISO: string;
  onChange: (group: PayGroup, effectiveFrom: string, catchUp: CatchUpTreatment) => void;
  onCancelMove: (effectiveFrom: string) => void;
  onSetCatchUp: (effectiveFrom: string, catchUp: CatchUpTreatment) => void;
}> = ({ user, nextBoundaryISO, todayISO, payCycle, payAnchorISO, onChange, onCancelMove, onSetCatchUp }) => {
  const current = payGroupOf(user);
  const pending = pendingMoveFor(user, todayISO);
  const [target, setTarget] = useState<PayGroup | null>(null);
  const history = payGroupHistoryForDisplay(user);

  // The gap this move opens, for the dialog. DATES ONLY — see below.
  const gap = target && target !== current
    ? catchUpPeriod(nextBoundaryISO, current, target, payCycle, payAnchorISO)
    : null;
  const folded = gap ? foldedPeriod(gap, payCycle, payAnchorISO) : null;
  const [catchUp, setCatchUp] = useState<CatchUpTreatment>(DEFAULT_CATCH_UP);

  const openFor = (next: PayGroup) => {
    setCatchUp(pending && pending.group === next ? pending.catchUp : DEFAULT_CATCH_UP);
    setTarget(next);
  };

  const pick = (next: PayGroup) => {
    // SELECTING TODAY'S GROUP WHILE A MOVE IS PENDING MEANS "CALL IT OFF".
    // There are only two groups, so this is the only way the owner can say it,
    // and `moveAllowed` would otherwise refuse it as a no-op move — the data
    // handles one entry per boundary either way, and this makes the UI agree.
    if (next === current) {
      if (!pending) return;
      if (window.confirm(
        `Call off the move of ${user.email} to ${PAY_GROUP_LABEL[pending.group]} on ${pending.effectiveFrom}?\n\nThey stay in ${PAY_GROUP_LABEL[current]} and their pay periods do not change.`,
      )) onCancelMove(pending.effectiveFrom);
      return;
    }
    openFor(next);
  };

  const commit = () => {
    if (!target) return;
    onChange(target, nextBoundaryISO, catchUp);
    setTarget(null);
  };

  const fmt = (ms: number) => toISODate(ms);
  /**
   * The last day a half-open period actually covers — never
   * `fmt(end - 86_400_000)`. A flat 24-hour step is not a calendar day on the
   * two days a year when a day is 23 or 25 hours long, and it printed a
   * 6-day range under a sentence that said seven.
   *
   * NO SHOP ZONE IS PASSED, AND THAT IS DELIBERATE — it is the one thing on
   * this screen that looks like an oversight and is not.
   *
   * These timestamps are not instants that happen to fall on a date; they ARE
   * calendar dates, built as local midnight from an ISO string
   * (`catchUpPeriod`'s `Date.parse(\`${effectiveFrom}T00:00:00\`)`), and read
   * back with `toISODate`, which reads the same device clock. The two cancel:
   * the dialog shows the same dates on a laptop in Toronto, Vancouver or
   * Dubai, and — the part that matters — the SAME dates as the payroll record
   * these periods are keyed by (`userPeriodKey` → `toISODate(p.start)`).
   *
   * Rendering them in the shop's zone instead would break that. On a
   * Vancouver device a Toronto shop's catch-up period would print as ending
   * 2026-03-09 while its own record is keyed `__2026-03-02__catchup` and the
   * period really ends on the 8th. Making this screen genuinely shop-zoned
   * means anchoring the period maths and the record key in the shop's zone
   * together, which is a migration of stored keys, not a formatter change.
   * See the PR description.
   */
  const lastDay = (endMs: number) => lastDayInRange(endMs);
  /**
   * UNCHANGED, AND CHECKED RATHER THAN ASSUMED. Rounding is what makes this
   * survive DST: a 7-day span across the spring-forward day is 6 days and 23
   * hours, which rounds to 7. A test pins it rather than trusting the comment.
   */
  const dayCount = (a: number, b: number) => Math.round((b - a) / 86_400_000);

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <label className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300"
        title={`Which alternating pay week this person is on. A move takes effect on ${nextBoundaryISO}, and the week in between is paid either as one short catch-up period or folded into their first period in the new group.`}>
        <UserCog className="w-3.5 h-3.5 text-slate-400" />
        <select value={current} onChange={e => pick(e.target.value as PayGroup)}
          aria-label={`Pay group for ${user.email}`}
          className="p-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm">
          {PAY_GROUPS.map(g => <option key={g} value={g}>{PAY_GROUP_LABEL[g]}</option>)}
        </select>
      </label>

      {/* THE PENDING MOVE, ON SCREEN. This is the whole first bug: without it
          the dropdown reverting is indistinguishable from the move failing. */}
      {pending && (
        <span data-testid="pending-move"
          title={`Recorded. ${PAY_GROUP_LABEL[pending.from]} until ${pending.effectiveFrom}, then ${PAY_GROUP_LABEL[pending.group]}.`}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">
          <CalendarClock className="w-3 h-3" />
          Moving to {PAY_GROUP_LABEL[pending.group]} on {pending.effectiveFrom}
          <span className="text-indigo-400">
            · {pending.catchUp === 'folded' ? 'catch-up folded in' : 'separate catch-up'}
          </span>
          <button onClick={() => onSetCatchUp(pending.effectiveFrom, pending.catchUp === 'folded' ? 'separate' : 'folded')}
            aria-label="Change how the catch-up week is paid"
            title={pending.catchUp === 'folded'
              ? 'Pay the catch-up week as its own short period instead'
              : 'Fold the catch-up week into their first period in the new group instead'}
            className="underline decoration-dotted hover:text-indigo-900 dark:hover:text-indigo-100">change</button>
          <button onClick={() => pick(current)} aria-label="Call off this pay group move"
            title="Call off this move" className="text-indigo-400 hover:text-rose-500"><X className="w-3 h-3" /></button>
        </span>
      )}

      {target && gap && folded && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={() => setTarget(null)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md border border-slate-200 dark:border-slate-700 p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800 dark:text-slate-100">
              Move to {PAY_GROUP_LABEL[target]} — {user.email}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Takes effect on <span className="font-semibold">{nextBoundaryISO}</span>, the end of their current
              pay period. Until then they stay in {PAY_GROUP_LABEL[current]} and nothing about their pay changes.
            </p>

            <div className="pt-1 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                The {dayCount(gap.start, gap.end)} days between the two schedules
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {fmt(gap.start)} → {lastDay(gap.end)} falls between their last {PAY_GROUP_LABEL[current]} period
                and their first {PAY_GROUP_LABEL[target]} one. Those hours are paid once, whichever option you pick.
              </p>
              {/* NO DOLLAR FIGURE HERE, DELIBERATELY. The gap is in the
                  FUTURE — nobody has worked those hours yet, so any total
                  shown at this moment would be an invention. The hours and
                  what they are worth appear at payroll, when the period is
                  ready, the same way every other period is reviewed. */}
              <p className="text-[11px] text-slate-400">
                No total yet: these days are in the future and nobody has worked them. The hours and
                what they are worth show up in Payroll once the period has begun.
              </p>

              {([
                { mode: 'separate' as const, title: 'Pay it as a short catch-up period', detail: `Its own period, ${fmt(gap.start)} → ${lastDay(gap.end)}. Every period keeps its normal length.` },
                { mode: 'folded' as const, title: `Fold it into their first ${PAY_GROUP_LABEL[target]} period`, detail: `One period of ${dayCount(folded.start, folded.end)} days, ${fmt(folded.start)} → ${lastDay(folded.end)}, instead of a separate short one.` },
              ]).map(o => (
                <label key={o.mode} className={`block p-2 rounded-lg border cursor-pointer ${catchUp === o.mode ? 'border-indigo-400 bg-indigo-50/60 dark:bg-indigo-900/20' : 'border-slate-200 dark:border-slate-700'}`}>
                  <span className="flex items-start gap-2">
                    <input type="radio" name={`catchup-${user.id}`} value={o.mode} checked={catchUp === o.mode}
                      onChange={() => setCatchUp(o.mode)} className="mt-0.5" />
                    <span>
                      <span className="block text-xs font-medium text-slate-700 dark:text-slate-200">
                        {o.title}{o.mode === DEFAULT_CATCH_UP ? ' (default)' : ''}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">{o.detail}</span>
                    </span>
                  </span>
                </label>
              ))}
            </div>

            {history.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Pay group history</p>
                <ul className="space-y-0.5 max-h-32 overflow-y-auto">
                  {history.map((g, i) => (
                    <li key={`${g.effectiveFrom}-${i}`} className="text-xs text-slate-600 dark:text-slate-300 flex justify-between gap-2">
                      <span>{PAY_GROUP_LABEL[g.group]}{g.catchUp === 'folded' ? ' · catch-up folded in' : ''}</span>
                      <span className="text-slate-400">{effectiveFromLabel(g)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setTarget(null)} className="px-3 py-1.5 text-sm rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
              <button onClick={commit} aria-label="Record this pay group move"
                className="px-3 py-1.5 text-sm rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium">
                Move on {nextBoundaryISO}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Set/update a PIN for one user — never displays or reuses the old PIN (it
// isn't stored anywhere retrievable), just collects and confirms a new one.
const PinModal: React.FC<{ email: string; onClose: () => void; onSave: (pin: string) => Promise<boolean> }> = ({ email, onClose, onSave }) => {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);
  const valid = isValidPinFormat(pin);
  const matches = pin.length > 0 && pin === confirmPin;
  const canSave = valid && matches && !busy;

  useEscapeKey(onClose);

  const save = async () => {
    if (!canSave) return;
    setBusy(true); setError(null);
    const ok = await onSave(pin);
    setBusy(false);
    if (ok) onClose(); else setError('Could not save the PIN. Please try again.');
  };

  const pinInput = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm tracking-[0.4em] text-center';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><KeyRound className="w-4 h-4" /> Set PIN — {email}</h2>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-xs text-slate-400">A 4–6 digit code used only to unlock the app after inactivity — not a login. Stored hashed; never shown again once saved.</p>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">New PIN</label>
            <input autoFocus type="password" inputMode="numeric" autoComplete="off" value={pin}
              onChange={e => setPin(digitsOnly(e.target.value))} className={pinInput} placeholder="••••" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Confirm PIN</label>
            <input type="password" inputMode="numeric" autoComplete="off" value={confirmPin}
              onChange={e => setConfirmPin(digitsOnly(e.target.value))} className={pinInput} placeholder="••••" />
          </div>
          {pin && !valid && <p className="text-xs text-amber-600 dark:text-amber-400">PIN must be 4–6 digits.</p>}
          {valid && confirmPin && !matches && <p className="text-xs text-rose-500">PINs don't match.</p>}
          {error && <p className="text-xs text-rose-500">{error}</p>}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
          <button onClick={save} disabled={!canSave} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">{busy ? 'Saving…' : 'Save PIN'}</button>
        </div>
      </div>
    </div>
  );
};


// Owner-only: set a staff member's password directly.
//
// Firebase's own email-based reset is useless for these accounts — staff sign
// in with addresses that often don't receive mail and there's no verification
// step — so this is the ONLY reset path for them. That also means the new
// password has to be handed over in person: nothing is emailed, which the
// dialog says plainly.
//
// The write itself is a Cloud Function call (functions/src/staffPassword.ts);
// no Admin SDK, and no credential of any kind, exists on this side.
const ResetPasswordModal: React.FC<{
  email: string;
  roleLabel: string;
  onClose: () => void;
  onSave: (newPassword: string) => Promise<string | null>;
}> = ({ email, roleLabel, onClose, onSave }) => {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // Double-click guard: onSave kicks off a network round trip, and the button's
  // own `disabled` can't block a same-tick second click (state updates are
  // async). useSubmitGuard flips its flag synchronously — see hooks/useSubmitGuard.ts.
  const { isSubmitting, run } = useSubmitGuard();

  useEscapeKey(onClose);

  const strengthError = password ? validatePassword(password) : null;
  const matches = password.length > 0 && password === confirm;
  const canSave = !strengthError && matches && !isSubmitting && !done;

  const save = () => {
    if (!canSave) return;
    run(() => {
      setError(null);
      onSave(password).then(msg => {
        if (msg) { setError(msg); return; }
        // Clear the fields the moment it lands — the password has no reason to
        // stay in component state (or in a React DevTools tree) afterward.
        setPassword(''); setConfirm(''); setDone(true);
      }).catch(() => setError('Could not reset the password. Please try again.'));
    });
  };

  const field = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()} role="dialog" aria-label="Reset password">
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><RotateCcw className="w-4 h-4" /> Reset password</h2>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-300">{email} <span className="text-slate-400">· {roleLabel}</span></p>
          <div className="flex gap-2 items-start text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg p-3">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span><strong>No email is sent.</strong> Give this password to them directly — in person, or over a channel you trust. They'll be signed out everywhere and will need it to sign back in.</span>
          </div>
          {done ? (
            <p className="text-sm text-emerald-600 dark:text-emerald-400">Password updated. Hand it over now — it can't be shown again.</p>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" htmlFor="new-staff-password">New password</label>
                <input id="new-staff-password" autoFocus type="password" autoComplete="new-password" value={password}
                  onChange={e => { setPassword(e.target.value); setError(null); }} className={field} placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" htmlFor="confirm-staff-password">Confirm password</label>
                <input id="confirm-staff-password" type="password" autoComplete="new-password" value={confirm}
                  onChange={e => setConfirm(e.target.value)} className={field} placeholder="Type it again" />
              </div>
              {strengthError && <p className="text-xs text-amber-600 dark:text-amber-400">{strengthError}</p>}
              {!strengthError && confirm && !matches && <p className="text-xs text-rose-500">Passwords don't match.</p>}
            </>
          )}
          {error && <p className="text-xs text-rose-500">{error}</p>}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">{done ? 'Done' : 'Cancel'}</button>
          {!done && (
            <button onClick={save} disabled={!canSave} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
              {isSubmitting ? 'Saving\u2026' : 'Set password'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// Create a fully-usable staff account in one step — email, password, and an
// optional PIN, set directly by the owner/manager creating it, rather than a
// "pending invite" that sits unclaimed until the new hire signs in on their
// own with a password only they know. This is the direct answer to "why
// can't I just set their password and PIN": now you can.
const CreateUserModal: React.FC<{
  roles: Role[];
  onClose: () => void;
  onSave: (input: { email: string; password: string; role: Role; pin?: string }) => Promise<string | null>;
}> = ({ roles, onClose, onSave }) => {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(roles[0]);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [setPinNow, setSetPinNow] = useState(false);
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { isSubmitting, run } = useSubmitGuard();

  useEscapeKey(onClose);

  const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const strengthError = password ? validatePassword(password) : null;
  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const pinValid = !setPinNow || (isValidPinFormat(pin) && pin === confirmPin);
  const canSave = emailValid && !strengthError && passwordsMatch && pinValid && !isSubmitting;

  const save = () => {
    if (!canSave) return;
    run(() => {
      setError(null);
      onSave({ email: email.trim(), password, role, pin: setPinNow ? pin : undefined })
        .then(msg => { if (msg) setError(msg); else onClose(); })
        .catch(() => setError('Could not create the account. Please try again.'));
    });
  };

  const field = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm';
  const pinInput = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm tracking-[0.4em] text-center';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()} role="dialog" aria-label="Create user">
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><UserCog className="w-4 h-4" /> Create a user</h2>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="flex gap-2 items-start text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg p-3">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span><strong>No email is sent.</strong> Give this password (and PIN, if set) to them directly.</span>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" htmlFor="new-user-email">Email</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input id="new-user-email" autoFocus value={email} onChange={e => { setEmail(e.target.value); setError(null); }}
                placeholder="jordan@yourshop.local" className={`${field} pl-9`} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Role</label>
            <select value={role} onChange={e => setRole(e.target.value as Role)} className={field} disabled={roles.length === 1}>
              {roles.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" htmlFor="new-user-password">Password</label>
            <input id="new-user-password" type="password" autoComplete="new-password" value={password}
              onChange={e => { setPassword(e.target.value); setError(null); }} className={field} placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1" htmlFor="new-user-confirm-password">Confirm password</label>
            <input id="new-user-confirm-password" type="password" autoComplete="new-password" value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)} className={field} placeholder="Type it again" />
          </div>
          {strengthError && <p className="text-xs text-amber-600 dark:text-amber-400">{strengthError}</p>}
          {!strengthError && confirmPassword && !passwordsMatch && <p className="text-xs text-rose-500">Passwords don't match.</p>}

          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300 pt-1">
            <input type="checkbox" checked={setPinNow} onChange={e => setSetPinNow(e.target.checked)} className="rounded" />
            Set a PIN now too <span className="text-xs text-slate-400">(unlocks the app after inactivity — optional, can be added later)</span>
          </label>
          {setPinNow && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">PIN</label>
                <input type="password" inputMode="numeric" autoComplete="off" value={pin}
                  onChange={e => setPin(digitsOnly(e.target.value))} className={pinInput} placeholder="••••" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Confirm PIN</label>
                <input type="password" inputMode="numeric" autoComplete="off" value={confirmPin}
                  onChange={e => setConfirmPin(digitsOnly(e.target.value))} className={pinInput} placeholder="••••" />
              </div>
              {pin && !isValidPinFormat(pin) && <p className="col-span-2 text-xs text-amber-600 dark:text-amber-400">PIN must be 4–6 digits.</p>}
              {isValidPinFormat(pin) && confirmPin && pin !== confirmPin && <p className="col-span-2 text-xs text-rose-500">PINs don't match.</p>}
            </div>
          )}
          {error && <p className="text-xs text-rose-500">{error}</p>}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
          <button onClick={save} disabled={!canSave} className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
            {isSubmitting ? 'Creating…' : 'Create User'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const UsersView: React.FC<Props> = ({
  me, users, invites, canManageAll = true, onSetRole, onSetDisabled, onSetAllowProfit, onChangeRate, onSetPayGroup, onCancelPayGroupMove, onSetPayGroupCatchUp, payCycle = 'biweekly', nextBoundaryISO = '', payAnchorISO = '', todayISO = toISODate(Date.now()), onInvite, onDeleteInvite, onCreateUser,
  onSetPin, onSetKioskPin, onClearKioskPin, onCreateKioskDevice, onRevokeKioskDevice,
  canManageSecurity, autoLockMinutes, onSetAutoLockMinutes, onResetPassword,
  staffNotes = [], canManageStaffNotes = false, onAddStaffNote, onDeleteStaffNote,
  locations = [], onSetLocations, onSetKioskLocation,
}) => {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(canManageAll ? 'employee' : 'technician');
  const [pinTarget, setPinTarget] = useState<AppUser | null>(null);
  const [kioskPinTarget, setKioskPinTarget] = useState<AppUser | null>(null);
  const [showAddKiosk, setShowAddKiosk] = useState(false);
  const [pwTarget, setPwTarget] = useState<AppUser | null>(null);
  const [noteText, setNoteText] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  // The invite panel (self-claimed, no password set here) is now the
  // fallback path — "Create a user" above sets everything up front. Kept
  // available rather than removed: a shop that would rather the new hire
  // pick their own password can still do that.
  const [showInvitePanel, setShowInvitePanel] = useState(false);

  // Managers may only invite/manage technicians; owners manage every role.
  const inviteRoles: Role[] = canManageAll ? ['manager', 'employee', 'technician'] : ['technician'];
  const visibleUsers = canManageAll ? users : users.filter(u => u.role === 'technician');
  const visibleInvites = canManageAll ? invites : invites.filter(i => i.role === 'technician');

  const fmtDate = (ts?: number) => ts ? new Date(ts).toLocaleString() : '—';
  const sel = 'p-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm';

  // Independent of visibleUsers (which mirrors what role-management actions the
  // viewer may take): a manager may PIN employees too, even though they can't
  // otherwise re-role, disable, or set pay for them.
  const pinTargets = users.filter(u => canAssignPin(me.role, u.role));
  // The kiosk DEVICE account(s) — never in the member list's role dropdown.
  const kioskDevices = users.filter(u => u.role === 'kiosk');
  // Everyone who actually works shifts, so can be given a punch PIN. The kiosk
  // device itself is excluded by canHaveKioskPin — a device has no shifts.
  const kioskPinTargets = users.filter(u => canHaveKioskPin(u.role) && !u.disabled);
  const showSecurity = (canManageSecurity && onSetAutoLockMinutes) || (onSetPin && pinTargets.length > 0);

  return (
    <div className="flex flex-col gap-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Users className="w-6 h-6 text-indigo-500" /> {canManageAll ? 'Users & Roles' : 'Technicians'}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{canManageAll ? 'Manage who can access this shop and what they can do.' : 'Invite and manage technician accounts for this shop.'}</p>
      </div>

      {/* Security: auto-lock timer + per-user PIN codes */}
      {showSecurity && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-4">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Lock className="w-4 h-4 text-indigo-500" /> Security</h3>

          {canManageSecurity && onSetAutoLockMinutes && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm text-slate-600 dark:text-slate-300">Auto-lock after</label>
              <select value={autoLockMinutes ?? 4} onChange={e => onSetAutoLockMinutes(parseInt(e.target.value, 10))} className={sel}>
                {AUTO_LOCK_OPTIONS.map(m => <option key={m} value={m}>{m} minute{m !== 1 ? 's' : ''}</option>)}
                <option value={0}>Never (not recommended)</option>
              </select>
              <span className="text-xs text-slate-400">of inactivity, app-wide. Unlocks with a PIN, or your password if none is set.</span>
            </div>
          )}

          {onSetPin && pinTargets.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-slate-500 uppercase mb-2">PIN codes</p>
              <div className="space-y-1">
                {pinTargets.map(u => (
                  <div key={u.id} className="flex items-center justify-between text-sm bg-slate-50 dark:bg-slate-800/50 rounded-md px-3 py-1.5">
                    <span className="text-slate-700 dark:text-slate-200">{u.email} <span className="text-slate-400">· {ROLE_LABEL[u.role]}</span>{u.pinHash && <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">PIN set</span>}</span>
                    <button onClick={() => setPinTarget(u)} className="flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"><KeyRound className="w-3.5 h-3.5" /> {u.pinHash ? 'Update PIN' : 'Set PIN'}</button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* --- Kiosk: the door iPad + who may punch on it ------------------- */}
      {onCreateKioskDevice && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <Tablet className="w-4 h-4 text-indigo-500" /> Clock-in kiosk
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                A shared iPad by the door. It can only record clock-ins and clock-outs — no dashboard, no sales, no customer data — so it's worthless if it walks off.
              </p>
            </div>
            {/* ONE DEVICE ACCOUNT PER IPAD. This used to be offered only
                while there were none, which was right for one shop and wrong
                the moment there are two: each iPad carries its own store
                (multi-store stage 3), so two shops need two devices. Signing
                the same device account into both iPads would make both of
                them claim the same store. */}
            <button onClick={() => setShowAddKiosk(true)} className="shrink-0 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium">
              {kioskDevices.length === 0 ? 'Add kiosk device' : 'Add another kiosk device'}
            </button>
          </div>

          {kioskDevices.length > 0 && (
            <div className="mt-4 space-y-1">
              {kioskDevices.map(k => (
                <div key={k.id} className="flex flex-wrap items-center gap-2 justify-between text-sm bg-slate-50 dark:bg-slate-800/50 rounded-md px-3 py-2">
                  <span className="text-slate-700 dark:text-slate-200">
                    {k.email}
                    <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">Device</span>
                    {k.disabled && <span className="ml-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300">Revoked</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    {/* WHICH SHOP THIS IPAD IS IN. Every punch it takes is
                        filed against this, so it is set here by the owner and
                        nowhere else — a staff member at the door cannot
                        change it. */}
                    {onSetKioskLocation && activeLocations(locations).length > 0 && (
                      <KioskStoreControl device={k} locations={locations}
                        onChange={id => onSetKioskLocation(k.id, id)} />
                    )}
                    {onResetPassword && (
                      <button onClick={() => setPwTarget(k)} className="text-xs font-medium text-slate-500 hover:underline">Reset password</button>
                    )}
                    {onRevokeKioskDevice && !k.disabled && (
                      <button
                        onClick={() => { if (window.confirm(`Revoke ${k.email}? The iPad is signed out of the punch screen immediately and staff can't clock in on it until you add a device again.`)) onRevokeKioskDevice(k.id); }}
                        className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline">Revoke</button>
                    )}
                    {onRevokeKioskDevice && k.disabled && (
                      <button onClick={() => onSetDisabled(k.id, false)} className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline">Re-enable</button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Punch PINs — separate from the unlock PIN on purpose. */}
          {onSetKioskPin && kioskPinTargets.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold text-slate-500 uppercase mb-1">Punch PINs</p>
              <p className="text-xs text-slate-400 mb-2">
                A {KIOSK_PIN_LENGTH}-digit code each person taps at the door. <strong>Different from the app-unlock PIN above</strong> — this one is typed in public, so it never unlocks anyone's dashboard session.
              </p>
              <div className="space-y-1">
                {kioskPinTargets.map(u => (
                  <div key={u.id} className="flex items-center justify-between text-sm bg-slate-50 dark:bg-slate-800/50 rounded-md px-3 py-1.5">
                    <span className="text-slate-700 dark:text-slate-200">
                      {u.email} <span className="text-slate-400">· {ROLE_LABEL[u.role]}</span>
                      {u.kioskPinHash && <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Punch PIN set</span>}
                    </span>
                    <span className="flex items-center gap-2">
                      <button onClick={() => setKioskPinTarget(u)} className="flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
                        <KeyRound className="w-3.5 h-3.5" /> {u.kioskPinHash ? 'Update punch PIN' : 'Set punch PIN'}
                      </button>
                      {u.kioskPinHash && onClearKioskPin && (
                        <button
                          onClick={() => { if (window.confirm(`Remove ${u.email}'s punch PIN? They disappear from the kiosk immediately and can't clock in at the door until you set a new one.`)) void onClearKioskPin(u.id); }}
                          className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline">Remove</button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create a user — sets email, password and an optional PIN directly,
          no self-claimed "pending invite" step. */}
      {onCreateUser && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2"><UserCog className="w-4 h-4 text-indigo-500" /> {canManageAll ? 'Create a user' : 'Create a technician'}</h3>
              <p className="text-xs text-slate-400 mt-1">Set their email, password, and (optionally) their PIN right now — nothing to claim, nothing emailed.</p>
            </div>
            <button onClick={() => setShowCreate(true)} className="shrink-0 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium">Create User</button>
          </div>
          {canManageAll && (
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-3 border-t border-slate-100 dark:border-slate-800 pt-2">
              <strong className="text-slate-600 dark:text-slate-300">Staff addresses don't have to be real mailboxes.</strong>{' '}
              A sign-in address is just an identifier here — nothing is ever verified or emailed, so <code className="text-[11px]">jordan@yourshop.local</code> works fine.
              You're the reset path for it too — use <strong>Reset password</strong> on their row below whenever it needs to change.
            </p>
          )}
          <button onClick={() => setShowInvitePanel(v => !v)} className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline mt-3">
            {showInvitePanel ? 'Hide' : (canManageAll ? 'Or send an invite instead (they set their own password) →' : 'Or send an invite instead →')}
          </button>
        </div>
      )}

      {/* Invite — the fallback path when someone would rather pick their own
          password than have it set for them. Self-claimed the first time
          that email signs in (see hooks/useWorkspaceData.ts). Always shown
          when onCreateUser isn't wired (keeps this view usable either way). */}
      {(!onCreateUser || showInvitePanel) && (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-3 flex items-center gap-2"><UserPlus className="w-4 h-4 text-indigo-500" /> {canManageAll ? 'Invite a user' : 'Invite a technician'}</h3>
        <div className="flex flex-wrap gap-2 items-end">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Email</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={email} onChange={e => setEmail(e.target.value)} placeholder="teammate@example.com"
                className="w-full pl-9 pr-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Role</label>
            <select value={role} onChange={e => setRole(e.target.value as Role)} className={sel} disabled={inviteRoles.length === 1}>
              {inviteRoles.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </div>
          <button onClick={() => { if (email.trim()) { onInvite(email.trim(), role); setEmail(''); } }} disabled={!email.trim()}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium">Send Invite</button>
        </div>
        <p className="text-xs text-slate-400 mt-2">The invite is claimed automatically when that email signs in. (Disabling a user's login and account deletion require the Firebase Admin SDK — see PR notes.)</p>
        {canManageAll && (
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 border-t border-slate-100 dark:border-slate-800 pt-2">
            <strong className="text-slate-600 dark:text-slate-300">Staff addresses don't have to be real mailboxes.</strong>{' '}
            A sign-in address is just an identifier here — nothing is ever verified or emailed, so <code className="text-[11px]">jordan@yourshop.local</code> works fine.
            The trade-off: Firebase's "forgot password" email can't reach them, so <em>you</em> are the reset path — use <strong>Reset password</strong> on their row below and hand the new password over in person.
          </p>
        )}

        {visibleInvites.length > 0 && (
          <div className="mt-4 space-y-1">
            <p className="text-xs font-semibold text-slate-500 uppercase">Pending invites</p>
            {visibleInvites.map(inv => (
              <div key={inv.id} className="flex items-center justify-between text-sm bg-slate-50 dark:bg-slate-800/50 rounded-md px-3 py-1.5">
                <span className="text-slate-700 dark:text-slate-200">{inv.email} · <span className="text-slate-400">{ROLE_LABEL[inv.role]}</span></span>
                <button onClick={() => onDeleteInvite(inv.email)} className="text-slate-400 hover:text-rose-500"><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {/* Users list */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">{canManageAll ? 'Members' : 'Technicians'} ({visibleUsers.length})</h3>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {visibleUsers.map(u => {
            const isMe = u.id === me.id;
            return (
              <div key={u.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${u.disabled ? 'bg-rose-100 text-rose-500 dark:bg-rose-900/30' : 'bg-indigo-100 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-400'}`}>
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-[160px]">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{u.email}{isMe && <span className="text-xs text-slate-400"> (you)</span>}</p>
                  <p className="text-xs text-slate-400">Last login: {fmtDate(u.lastLogin)}{u.disabled ? ' · Disabled' : ''}</p>
                </div>
                {canManageAll ? (
                  <select value={u.role} disabled={isMe} onChange={e => onSetRole(u.id, e.target.value as Role)} className={`${sel} disabled:opacity-50`}>
                    {ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                ) : (
                  <span className="text-xs font-medium px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">{ROLE_LABEL[u.role]}</span>
                )}
                {canManageAll && (u.role === 'employee' || u.role === 'manager') && (
                  <label className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 cursor-pointer" title="Allow this user to see profit, margins & the analytics dashboard">
                    <input type="checkbox" checked={!!u.allowProfit} onChange={e => onSetAllowProfit(u.id, e.target.checked)} className="rounded" /> <Eye className="w-3.5 h-3.5" /> Financials
                  </label>
                )}
                {/* Which stores this person works at. Hidden entirely until
                    there is more than one store to choose between. */}
                {canManageAll && onSetLocations && activeLocations(locations).length > 1 && (
                  <StoreAccessControl user={u} locations={locations}
                    onChange={ids => onSetLocations(u.id, ids)} />
                )}
                {canManageAll && onChangeRate && (
                  <RateControl user={u} defaultEffectiveFrom={nextBoundaryISO}
                    onChange={(rate, from) => onChangeRate(u.id, rate, from)} />
                )}
                {/* Pay groups only do anything on a bi-weekly cycle — on a
                    weekly one both groups land on the same boundaries, so the
                    control is hidden rather than left on screen doing nothing. */}
                {canManageAll && onSetPayGroup && payGroupsApply(payCycle) && (
                  <PayGroupControl user={u} nextBoundaryISO={nextBoundaryISO}
                    todayISO={todayISO} payCycle={payCycle} payAnchorISO={payAnchorISO}
                    onChange={(g, from, catchUp) => onSetPayGroup(u.id, g, from, catchUp)}
                    onCancelMove={from => onCancelPayGroupMove?.(u.id, from)}
                    onSetCatchUp={(from, catchUp) => onSetPayGroupCatchUp?.(u.id, from, catchUp)} />
                )}
                {canManageAll && onSetPayGroup && !payGroupsApply(payCycle) && (
                  <span className="text-[11px] text-slate-400" title={WEEKLY_GROUPS_NOTE}>No pay groups on a weekly cycle</span>
                )}
                {onResetPassword && canResetPasswordFor(me.role, u.role) && (
                  <button onClick={() => setPwTarget(u)}
                    title="Set a new password for this user (nothing is emailed)"
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700">
                    <RotateCcw className="w-3.5 h-3.5" /> Reset password
                  </button>
                )}
                <button onClick={() => onSetDisabled(u.id, !u.disabled)} disabled={isMe}
                  className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40 ${u.disabled ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-rose-50 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300'}`}>
                  {u.disabled ? <><CheckCircle2 className="w-3.5 h-3.5" /> Enable</> : <><Ban className="w-3.5 h-3.5" /> Disable</>}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Staff notes — owner-only internal shoutout/notes log */}
      {canManageStaffNotes && onAddStaffNote && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-1 flex items-center gap-2"><MessageSquarePlus className="w-4 h-4 text-indigo-500" /> Staff Notes</h3>
          <p className="text-xs text-slate-400 mb-3">Internal-only quick notes about staff — visible to owners only. Not a performance review.</p>
          <div className="flex flex-wrap gap-2 items-end mb-4">
            <div className="flex-1 min-w-[240px]">
              <textarea
                value={noteText}
                onChange={e => setNoteText(e.target.value)}
                placeholder="e.g. Jordan handled a tough return well today."
                rows={2}
                className="w-full p-2.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm"
              />
            </div>
            <button
              onClick={() => { if (canAddStaffNote(noteText)) { onAddStaffNote(noteText.trim()); setNoteText(''); } }}
              disabled={!canAddStaffNote(noteText)}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium"
            >
              Add Note
            </button>
          </div>
          <div className="space-y-2">
            {sortStaffNotes(staffNotes).length === 0 && <p className="text-sm text-slate-400">No notes yet.</p>}
            {sortStaffNotes(staffNotes).map(n => (
              <div key={n.id} className="flex items-start justify-between gap-3 text-sm bg-slate-50 dark:bg-slate-800/50 rounded-md px-3 py-2">
                <div>
                  <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{n.text}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{new Date(n.ts).toLocaleString()} · {n.authorEmail}</p>
                </div>
                {onDeleteStaffNote && (
                  <button onClick={() => onDeleteStaffNote(n.id)} className="text-slate-400 hover:text-rose-500 shrink-0"><Trash2 className="w-4 h-4" /></button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {showCreate && onCreateUser && (
        <CreateUserModal roles={inviteRoles} onClose={() => setShowCreate(false)} onSave={onCreateUser} />
      )}

      {kioskPinTarget && onSetKioskPin && (
        <KioskPinModal email={kioskPinTarget.email} onClose={() => setKioskPinTarget(null)} onSave={pin => onSetKioskPin(kioskPinTarget.id, pin)} />
      )}
      {showAddKiosk && onCreateKioskDevice && (
        <AddKioskModal onClose={() => setShowAddKiosk(false)} onCreate={onCreateKioskDevice} />
      )}
      {pinTarget && onSetPin && (
        <PinModal email={pinTarget.email} onClose={() => setPinTarget(null)} onSave={pin => onSetPin(pinTarget.id, pin)} />
      )}

      {pwTarget && onResetPassword && (
        <ResetPasswordModal
          email={pwTarget.email}
          roleLabel={ROLE_LABEL[pwTarget.role]}
          onClose={() => setPwTarget(null)}
          onSave={pw => onResetPassword(pwTarget.id, pw)}
        />
      )}
    </div>
  );
};

/* ---------------- Kiosk: punch PIN + device creation ---------------- */

// The KIOSK PUNCH PIN. Separate modal from PinModal on purpose: different
// length rule (exactly 6), different credential, and different wording, so
// nobody sets one thinking they set the other.
const KioskPinModal: React.FC<{ email: string; onClose: () => void; onSave: (pin: string) => Promise<boolean> }> = ({ email, onClose, onSave }) => {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, KIOSK_PIN_LENGTH);
  const valid = isValidKioskPinFormat(pin);
  const matches = pin.length > 0 && pin === confirmPin;
  const canSave = valid && matches && !busy;

  useEscapeKey(onClose);

  const save = async () => {
    if (!canSave) return;
    setBusy(true); setError(null);
    const ok = await onSave(pin);
    setBusy(false);
    if (ok) onClose(); else setError('Could not save the punch PIN. Please try again.');
  };

  const pinInput = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm tracking-[0.4em] text-center';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Tablet className="w-4 h-4" /> Punch PIN — {email}</h2>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-xs text-slate-400">
            A {KIOSK_PIN_LENGTH}-digit code typed at the shared door iPad to clock in and out. <strong className="text-slate-600 dark:text-slate-300">This is NOT the app-unlock PIN</strong> — it can't open anyone's dashboard, which is why it's safe to type in front of the shop. Stored hashed; never shown again once saved.
          </p>
          <input inputMode="numeric" autoFocus value={pin} onChange={e => setPin(digitsOnly(e.target.value))} placeholder={'•'.repeat(KIOSK_PIN_LENGTH)} className={pinInput} />
          <input inputMode="numeric" value={confirmPin} onChange={e => setConfirmPin(digitsOnly(e.target.value))} placeholder="Confirm" className={pinInput} />
          {pin.length > 0 && !valid && <p className="text-xs text-rose-500">The punch PIN must be exactly {KIOSK_PIN_LENGTH} digits.</p>}
          {confirmPin.length > 0 && !matches && <p className="text-xs text-rose-500">The two codes don't match.</p>}
          {error && <p className="text-xs text-rose-500">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Cancel</button>
            <button onClick={save} disabled={!canSave} className="px-4 py-2 rounded-lg text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
              {busy ? 'Saving…' : 'Save punch PIN'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// Creates the kiosk DEVICE account. A normal Firebase Auth account through the
// same createStaffUser path every other staff account uses — the difference is
// entirely in its role, which is what firestore.rules keys off.
const AddKioskModal: React.FC<{
  onClose: () => void;
  onCreate: (input: { email: string; password: string }) => Promise<string | null>;
}> = ({ onClose, onCreate }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEscapeKey(onClose);

  const canSave = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && password.length >= 8 && !busy;
  const field = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-sm';

  const save = async () => {
    if (!canSave) return;
    setBusy(true); setError(null);
    const err = await onCreate({ email: email.trim(), password });
    setBusy(false);
    if (err) setError(err); else onClose();
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Tablet className="w-4 h-4" /> Add kiosk device</h2>
          <button onClick={onClose} aria-label="Close"><X className="w-5 h-5 text-slate-400" /></button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-xs text-slate-400">
            Sign the iPad in with these once and leave it on the punch screen. The account can only read the punch roster and write clock-ins — no dashboard, no sales, no customer data. Nothing is emailed; write the password down and keep it off the iPad.
          </p>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Email (a login identifier, no mailbox needed)</label>
            <input autoFocus value={email} onChange={e => setEmail(e.target.value)} placeholder="kiosk@yourshop.com" className={field} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Password (at least 8 characters)</label>
            <input type="text" value={password} onChange={e => setPassword(e.target.value)} className={field} />
          </div>
          {error && <p className="text-xs text-rose-500">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Cancel</button>
            <button onClick={save} disabled={!canSave} className="px-4 py-2 rounded-lg text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white">
              {busy ? 'Creating…' : 'Create kiosk device'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
