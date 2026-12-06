import { AppUser, BreakReason, TimeEntry, PayPeriodApproval, PayPeriodPaid } from '../types';
import {
  PayPeriod, PaidBreakReasons, PaidBreakRule, payPeriodFor, periodPayFor, paidKey, isPayrollStaff,
  PAY_PERIOD_DAYS, PAY_PERIOD_ANCHOR, toISODate, paidBreakPolicyOf, capLabel,
} from './timeclock';
import { rateAtFor } from './payRates';

/**
 * What ticking a paid-break reason in Settings actually does to people's pay.
 *
 * Periods that are already PAID are safe: PayPeriodPaid and PayPeriodApproval
 * snapshot hours, gross and rate at sign-off, so nothing recomputes them. But
 * every period that is still open — and every period approved but not yet paid
 * — recalculates the moment the setting changes, silently. This module works
 * out exactly which ones, so the owner is told the real number before the
 * change lands instead of finding out on payday.
 *
 * Pure: no Firestore, no DOM. The confirm dialog and the tests use the same
 * counts.
 */

export type PeriodState = 'open' | 'approved_unpaid' | 'paid';

export interface PeriodImpact {
  userId: string;
  periodStart: string;   // YYYY-MM-DD
  state: PeriodState;
  hoursBefore: number;
  hoursAfter: number;
  grossBefore: number;
  grossAfter: number;
}

export interface PaidBreakImpact {
  /** Periods still open whose figures change. */
  open: PeriodImpact[];
  /** Periods approved but not yet paid whose figures change. */
  approvedUnpaid: PeriodImpact[];
  /** Already-paid periods that WOULD have changed — reported, never altered. */
  paidUnaffected: PeriodImpact[];
}

export interface ImpactInput {
  entries: TimeEntry[];
  users: AppUser[];
  approvals: PayPeriodApproval[];
  paid: PayPeriodPaid[];
  /**
   * The WHOLE paid-break policy either side of the change — the reason list and
   * the per-shift cap. Both halves retroactively change what every unapproved
   * shift is worth, so both come through here; a bare reason list still works
   * and means no cap, exactly as it always did.
   */
  before: PaidBreakRule;
  after: PaidBreakRule;
  now: number;
  days?: number;
  anchorISO?: string;
  /** How far back to look. Six periods matches the payroll picker. */
  periodsBack?: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Are two reason sets the same, order-insensitively? */
export const sameReasons = (a: PaidBreakReasons = [], b: PaidBreakReasons = []): boolean => {
  if (a.length !== b.length) return false;
  const sorted = (xs: PaidBreakReasons) => [...xs].sort();
  const [x, y] = [sorted(a), sorted(b)];
  return x.every((v, i) => v === y[i]);
};

/**
 * Are two paid-break policies the same — reasons AND cap?
 *
 * THE HOLE THIS CLOSES. `sameReasons` gates every warning, note and audit
 * entry in this module. A cap change with an unchanged reason list would have
 * slipped straight through it: no confirm, no audit, and no "figures
 * recalculated" note on a period approved under the old cap. Every gate in
 * here uses this instead.
 */
export const samePaidBreakRule = (a: PaidBreakRule = [], b: PaidBreakRule = []): boolean => {
  const x = paidBreakPolicyOf(a);
  const y = paidBreakPolicyOf(b);
  return x.capMinutes === y.capMinutes && sameReasons(x.reasons, y.reasons);
};

/**
 * Every (person, period) pair whose hours or gross MOVE under the new setting.
 *
 * A pair whose figures are identical either way is not listed — the confirm
 * message must say what really changes, not how many periods exist.
 */
export const paidBreakChangeImpact = (input: ImpactInput): PaidBreakImpact => {
  const {
    entries, users, approvals, paid, before, after, now,
    days = PAY_PERIOD_DAYS, anchorISO = PAY_PERIOD_ANCHOR, periodsBack = 6,
  } = input;

  if (samePaidBreakRule(before, after)) return { open: [], approvedUnpaid: [], paidUnaffected: [] };

  const paidIds = new Set(paid.map(p => p.id));
  const approvedIds = new Set(approvals.map(a => a.id));
  const staff = users.filter(isPayrollStaff);

  // Only periods that actually contain shifts are worth walking. Bounded by
  // periodsBack so an old workspace doesn't scan years of history.
  const current = payPeriodFor(now, days, anchorISO);
  const oldest = current.index - (periodsBack - 1);
  const periods = new Map<number, PayPeriod>();
  for (const e of entries) {
    const p = payPeriodFor(e.clockIn, days, anchorISO);
    if (p.index >= oldest && p.index <= current.index) periods.set(p.index, p);
  }

  const out: PaidBreakImpact = { open: [], approvedUnpaid: [], paidUnaffected: [] };

  for (const period of periods.values()) {
    const periodStart = toISODate(period.start);
    for (const u of staff) {
      // Priced per shift at the rate in force on its clock-in date, so this
      // preview shows the same gross the payroll screen does.
      const rateAt = rateAtFor(u);
      const was = periodPayFor(entries, u.id, u.hourlyRate, period, now, before, rateAt);
      const will = periodPayFor(entries, u.id, u.hourlyRate, period, now, after, rateAt);
      if (was.hours === will.hours && was.gross === will.gross) continue;

      const key = paidKey(u.id, periodStart);
      const state: PeriodState = paidIds.has(key) ? 'paid'
        : approvedIds.has(key) ? 'approved_unpaid' : 'open';

      const impact: PeriodImpact = {
        userId: u.id, periodStart, state,
        hoursBefore: was.hours, hoursAfter: will.hours,
        grossBefore: round2(was.gross), grossAfter: round2(will.gross),
      };
      if (state === 'paid') out.paidUnaffected.push(impact);
      else if (state === 'approved_unpaid') out.approvedUnpaid.push(impact);
      else out.open.push(impact);
    }
  }
  return out;
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The confirm shown before the setting is saved, in the owner's words rather
 * than the app's. The counts are computed, never asserted — a message claiming
 * an impact that isn't real is worse than no message.
 */
export const paidBreakChangeMessage = (
  impact: PaidBreakImpact,
  /**
   * The policy either side, so the message can SAY what moved. Optional: the
   * counts alone were the whole message before the cap existed, and a caller
   * that has only the impact still gets a true sentence.
   */
  change?: { before: PaidBreakRule; after: PaidBreakRule },
): string => {
  const head: string[] = [];
  if (change) {
    const b = paidBreakPolicyOf(change.before);
    const a = paidBreakPolicyOf(change.after);
    if (b.capMinutes !== a.capMinutes) {
      head.push(a.capMinutes === 0
        ? `Paid break time per shift: capped at ${capLabel(b.capMinutes)} → no cap.`
        : `Paid break time per shift: ${b.capMinutes === 0 ? 'no cap' : capLabel(b.capMinutes)} → ${capLabel(a.capMinutes)}.`);
    }
  }
  const n = impact.open.length + impact.approvedUnpaid.length;
  const tail = n === 0
    ? ['This changes how breaks are paid from now on. No period that is still open or awaiting payment changes as a result.']
    : [
      'This changes hours for every period not yet paid.',
      `${plural(impact.open.length, 'open period')} and ${plural(impact.approvedUnpaid.length, 'approved-but-unpaid period')} will recalculate.`,
      'Periods already paid are unchanged.',
    ];
  return [...head, tail.join(' ')].join('\n\n');
};

/**
 * The audit payload for the change itself — the old policy, the new policy and
 * how many periods recalculated. The CAP is in it for the same reason the
 * reasons are: it decides what people are paid, and a change to it that left
 * no trace would be undiscoverable afterwards.
 */
export const paidBreakChangeAudit = (
  before: PaidBreakRule, after: PaidBreakRule, impact: PaidBreakImpact,
): Record<string, unknown> => {
  const b = paidBreakPolicyOf(before);
  const a = paidBreakPolicyOf(after);
  return {
    before: [...b.reasons].sort(),
    after: [...a.reasons].sort(),
    capMinutesBefore: b.capMinutes,
    capMinutesAfter: a.capMinutes,
    openPeriodsAffected: impact.open.length,
    approvedUnpaidPeriodsAffected: impact.approvedUnpaid.length,
    paidPeriodsUnchanged: impact.paidUnaffected.length,
  };
};

/**
 * The note on a pay period whose figures were computed under a DIFFERENT
 * setting than the one now in force.
 *
 * Returns null when there is nothing to say — including for an approval
 * recorded before the setting was captured at all. That is unknown, not
 * different, and guessing would put a false claim on a payroll screen.
 */
export const paidBreakSettingNote = (
  approvalReasons: BreakReason[] | undefined,
  current: PaidBreakRule,
  changedAt?: number,
  /**
   * The cap the approval was computed under, in minutes. Absent reads as NO
   * cap, which is the truth for every approval written before the cap existed.
   * Taken separately from `approvalReasons` because that is how the approval
   * record stores them, and reconstructing a policy object at each of the two
   * call sites is how the two would come to disagree.
   */
  approvalCapMinutes?: number,
): string | null => {
  if (!approvalReasons) return null;
  if (samePaidBreakRule({ reasons: approvalReasons, capMinutes: approvalCapMinutes }, current)) return null;
  const when = changedAt
    ? new Date(changedAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
    : null;
  return when
    ? `Paid-break setting changed on ${when} — figures recalculated.`
    : 'Paid-break setting changed since approval — figures recalculated.';
};
