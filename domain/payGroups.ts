import { AppUser, PayGroup, PayGroupChange, CatchUpTreatment } from '../types';
import { PayCycle, PAY_CYCLE_DAYS, PayPeriod, payPeriodFor, recentPayPeriods, toISODate, periodEndInclusive } from './timeclock';

/**
 * NOT EVERYONE GETS PAID THE SAME WEEK.
 *
 * settings.payroll was ONE workspace-wide { cycle, anchorISO }, so every
 * employee shared the same periods and every payday was one big drain on a till
 * the owner pays cash out of. Splitting the staff across alternating weeks
 * halves that without changing anyone's pay.
 *
 * The model is deliberately the smallest thing that works: group B's periods
 * are group A's, shifted by exactly 7 days. Nothing else differs — same cycle,
 * same length, same maths. On a WEEKLY cycle a 7-day shift lands back on the
 * same boundaries, so groups mean nothing there and the setting is hidden
 * rather than left on screen doing nothing.
 *
 * `payGroup` unset means 'A', so an untouched workspace behaves exactly as it
 * did and every existing PayPeriodPaid / PayPeriodApproval record is a group A
 * record without being rewritten.
 *
 * THE DANGEROUS PART IS MOVING SOMEBODY. Their old group's periods and their
 * new group's periods do not meet: there is a 7-day gap between the last old
 * period's end and the first new period's start. Those hours are real and
 * somebody worked them. They become ONE short CATCH-UP period, shown as such —
 * see `payPeriodsForUser`. The invariant that matters, and that the tests pin,
 * is that every shift falls in exactly one period: never both, never neither.
 *
 * Pure: no DOM, no Firestore.
 */

export const PAY_GROUPS: PayGroup[] = ['A', 'B'];
export const PAY_GROUP_LABEL: Record<PayGroup, string> = { A: 'Group A', B: 'Group B' };

/** Group B is offset by exactly one week from the workspace anchor. */
export const GROUP_OFFSET_DAYS: Record<PayGroup, number> = { A: 0, B: 7 };

/** Do pay groups mean anything on this cycle? Only bi-weekly. */
export const payGroupsApply = (cycle: PayCycle): boolean => cycle === 'biweekly';

export const WEEKLY_GROUPS_NOTE =
  'Pay groups only do something on a bi-weekly cycle — on a weekly cycle both groups are paid the same week.';

const addDaysISO = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toISODate(d.getTime());
};

/** The anchor date group `g` computes its periods from. */
export const anchorForGroup = (anchorISO: string, g: PayGroup, cycle: PayCycle): string =>
  payGroupsApply(cycle) ? addDaysISO(anchorISO, GROUP_OFFSET_DAYS[g]) : anchorISO;

/* ---------------- Which group is somebody in, and when ---------------- */

/** The whole group timeline, oldest first — same shape as rateHistory. */
export const groupTimeline = (u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>): PayGroupChange[] => {
  const history = (u.payGroupHistory || []).filter(Boolean);
  if (history.length === 0) {
    return [{ group: u.payGroup || 'A', effectiveFrom: '', setBy: '', setAt: 0 }];
  }
  return [...history].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.setAt - b.setAt);
};

/** This person's group right now (unset = A). */
export const payGroupOf = (u: Pick<AppUser, 'payGroup'>): PayGroup => u.payGroup || 'A';

/**
 * Group history newest first, for the owner's view of a person — deliberately
 * the same shape and the same `from <date>` wording as the rate history beside
 * it (domain/payRates.ts's rateHistoryForDisplay / effectiveFromLabel), so one
 * idea is not described two ways on one row.
 */
export const payGroupHistoryForDisplay = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
): PayGroupChange[] => [...groupTimeline(u)].reverse();

/** The group in force on a local calendar date. */
export const groupOnDate = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  dateISO: string,
): PayGroup => {
  let found: PayGroup = 'A';
  for (const g of groupTimeline(u)) {
    if (g.effectiveFrom <= dateISO) found = g.group;
    else break;
  }
  return found;
};

/* ---------------- The periods one person is actually paid on ---------------- */

/**
 *   'regular' — a normal period of the person's group.
 *   'catchup' — the short period bridging a group move (the default).
 *   'folded'  — that bridge paid as part of the first new-group period instead,
 *               so ONE period runs 21 days rather than 14 + 7.
 *
 * 'folded' is never produced unless the move itself says so
 * (PayGroupChange.catchUp === 'folded'), which is why a workspace that never
 * asks for it is byte-identical to before.
 */
export type UserPeriodKind = 'regular' | 'catchup' | 'folded';

export interface UserPayPeriod extends PayPeriod {
  group: PayGroup;
  kind: UserPeriodKind;
}

const regular = (p: PayPeriod, group: PayGroup): UserPayPeriod => ({ ...p, group, kind: 'regular' });

/** The catch-up treatment a move records (absent = today's behaviour). */
export const catchUpOf = (g: Pick<PayGroupChange, 'catchUp'>): CatchUpTreatment => g.catchUp || 'separate';

export const DEFAULT_CATCH_UP: CatchUpTreatment = 'separate';

/**
 * The periods THIS person is paid on, newest first — their current group's
 * periods, plus the catch-up period a group move leaves behind.
 *
 * A move is recorded with an effectiveFrom on a boundary (see `moveAllowed`),
 * and the gap it opens is [last old period end, first new period start): on a
 * bi-weekly cycle always exactly 7 days. Shifts in that window belong to
 * neither group's regular periods, so without this they would be paid twice or
 * not at all depending on which group's list you happened to be looking at.
 */
export const payPeriodsForUser = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  now: number,
  cycle: PayCycle,
  anchorISO: string,
  count: number,
): UserPayPeriod[] => {
  const days = PAY_CYCLE_DAYS[cycle];
  if (!payGroupsApply(cycle)) {
    return recentPayPeriods(now, count, days, anchorISO).map(p => regular(p, 'A'));
  }

  const timeline = groupTimeline(u);
  const boundaryMs = (iso: string): number =>
    iso ? Date.parse(`${iso}T00:00:00`) : -Infinity;

  // One SEGMENT per timeline entry: the window during which this person was in
  // that group. Each segment contributes only the regular periods that fall
  // wholly inside it, so the old group's periods stop at the move and the new
  // group's start after the catch-up — which is what keeps every shift in
  // exactly one period.
  const segmentPeriods = (group: PayGroup, lo: number, hi: number): UserPayPeriod[] => {
    const anchor = anchorForGroup(anchorISO, group, cycle);
    const out: UserPayPeriod[] = [];
    const from = Math.min(hi - 1, now);
    if (from < lo) return out;
    let p = payPeriodFor(from, days, anchor);
    while (p.start >= lo && out.length < count) {
      if (p.start <= now) out.push(regular(p, group));
      p = payPeriodFor(p.start - 1, days, anchor);
    }
    return out;
  };

  const out: UserPayPeriod[] = [];
  for (let i = timeline.length - 1; i >= 0 && out.length < count; i--) {
    const group = timeline[i].group;
    const previous = i > 0 ? timeline[i - 1].group : group;
    const upper = i + 1 < timeline.length ? boundaryMs(timeline[i + 1].effectiveFrom) : Infinity;

    // A move opens this segment with the catch-up period that bridges the gap
    // between the two groups' schedules.
    const gap = previous !== group
      ? catchUpPeriod(timeline[i].effectiveFrom, previous, group, cycle, anchorISO)
      : null;

    /**
     * THE FOLD IS A DECISION ABOUT WHICH PERIOD THE GAP'S DAYS BELONG TO, and
     * nothing else. `catchUpPeriod`'s maths is untouched: the folded period is
     * exactly the union of that gap and the first new-group period, so the
     * days covered are identical either way — which is what keeps every shift
     * paid exactly once under both options.
     *
     * REFUSED WHEN A LATER MOVE LANDS INSIDE THE FOLDED SPAN (`upper`). The
     * fold would then reach past the end of this segment and overlap the next
     * one, and an overlap is the one thing that could pay a shift twice. It
     * degrades to the separate catch-up rather than being honoured unsafely.
     */
    const folding = gap && catchUpOf(timeline[i]) === 'folded' ? foldedPeriod(gap, cycle, anchorISO) : null;
    const folded = folding && folding.end <= upper ? folding : null;

    const lower = folded ? folded.end : gap ? gap.end : boundaryMs(timeline[i].effectiveFrom);

    out.push(...segmentPeriods(group, lower, upper));
    // The bridge, in whichever shape this move chose. Both begin on the move
    // date, so both become visible at the same moment.
    if (folded) { if (folded.start <= now) out.push(folded); }
    else if (gap && gap.start <= now) out.push(gap);
  }

  // Periods that have not begun yet are not pay periods anybody can look at.
  return out
    .filter(p => p.start <= now)
    .sort((a, b) => b.start - a.start)
    .slice(0, count);
};

/**
 * The short period bridging a group move, or null when the two groups' periods
 * already meet (they never do on a bi-weekly cycle, but a weekly workspace or a
 * move dated exactly on both boundaries would).
 */
export const catchUpPeriod = (
  effectiveFrom: string,
  from: PayGroup,
  to: PayGroup,
  cycle: PayCycle,
  anchorISO: string,
): UserPayPeriod | null => {
  if (!payGroupsApply(cycle) || from === to) return null;
  const days = PAY_CYCLE_DAYS[cycle];
  const moveMs = Date.parse(`${effectiveFrom}T00:00:00`);
  if (!isFinite(moveMs)) return null;

  // The OLD group's period that the move date closes, and the NEW group's
  // period that opens after it. The move is required to sit on an old-group
  // boundary (moveAllowed), so `oldEnd` is exactly the move date.
  const oldPeriod = payPeriodFor(moveMs - 1, days, anchorForGroup(anchorISO, from, cycle));
  const start = oldPeriod.end;

  // The NEW group's period containing that instant. Its own start is strictly
  // before it (the two groups' boundaries are 7 days apart and so never
  // coincide), and its end is the first new-group start on or after the move —
  // which is where this person's new group's periods begin. Everything between
  // is the gap.
  const newPeriod = payPeriodFor(start, days, anchorForGroup(anchorISO, to, cycle));
  if (newPeriod.start >= start) return null; // boundaries coincide — no gap to bridge
  return { index: oldPeriod.index, start, end: newPeriod.end, group: to, kind: 'catchup' };
};

/**
 * THE SAME BRIDGE, PAID AS PART OF THE FIRST NEW-GROUP PERIOD.
 *
 * Built FROM the catch-up period rather than from the boundaries again, so
 * there is one place that knows where the gap falls. It starts where the gap
 * starts (the move date) and ends where the first new-group period ends —
 * 7 + 14 = 21 days on a bi-weekly cycle, once.
 *
 * `gap.end` is itself a new-group boundary (that is what `catchUpPeriod`
 * computes it as), so `payPeriodFor(gap.end, …)` is exactly the period that
 * the gap runs into: the one being absorbed.
 */
export const foldedPeriod = (
  gap: UserPayPeriod,
  cycle: PayCycle,
  anchorISO: string,
): UserPayPeriod => {
  const first = payPeriodFor(gap.end, PAY_CYCLE_DAYS[cycle], anchorForGroup(anchorISO, gap.group, cycle));
  return { index: first.index, start: gap.start, end: first.end, group: gap.group, kind: 'folded' };
};

/**
 * Every folded period in this person's history.
 *
 * Needed by `staffOnPeriod` as well as by `payPeriodsForUser`: when somebody
 * folds, the regular new-group period their fold ABSORBS still exists for
 * everyone else in that group, and the moved person must not be listed on it
 * as well as on their folded one. That would be the same shift on two
 * approvals — the one failure this whole module is built to prevent.
 */
export const foldedPeriodsFor = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  cycle: PayCycle,
  anchorISO: string,
): UserPayPeriod[] => {
  if (!payGroupsApply(cycle)) return [];
  const timeline = groupTimeline(u);
  const out: UserPayPeriod[] = [];
  for (let i = 1; i < timeline.length; i++) {
    if (catchUpOf(timeline[i]) !== 'folded' || timeline[i].group === timeline[i - 1].group) continue;
    const gap = catchUpPeriod(timeline[i].effectiveFrom, timeline[i - 1].group, timeline[i].group, cycle, anchorISO);
    if (!gap) continue;
    const folded = foldedPeriod(gap, cycle, anchorISO);
    // The same `upper` guard payPeriodsForUser applies: a later move inside
    // the folded span means the fold was not honoured, so it does not exist.
    const upper = i + 1 < timeline.length
      ? Date.parse(`${timeline[i + 1].effectiveFrom}T00:00:00`)
      : Infinity;
    if (folded.end <= upper) out.push(folded);
  }
  return out;
};

/* ---------------- Moving somebody between groups ---------------- */

export type MoveRefusal =
  | { ok: true; effectiveFrom: string }
  | { ok: false; reason: 'inside_paid_period'; periodStart: string }
  | { ok: false; reason: 'same_group' };

/**
 * The next boundary a move may take effect on — the end of the person's current
 * period. A move mid-period would cut a period in half on one side and leave a
 * stub on the other; taking effect at a boundary is what makes the catch-up
 * period a clean single window.
 */
export const nextMoveDate = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  now: number,
  cycle: PayCycle,
  anchorISO: string,
): string => {
  const days = PAY_CYCLE_DAYS[cycle];
  const current = payPeriodFor(now, days, anchorForGroup(anchorISO, payGroupOf(u), cycle));
  return toISODate(current.end);
};

/**
 * May this person move to this group on this date?
 *
 * Refused when the date reaches into a period already PAID — the same hard line
 * rate changes draw (domain/payRates.ts). Reshuffling which period a paid shift
 * belongs to would make the signed-off snapshot disagree with the screen, with
 * nothing to say which one was real.
 */
export interface SignedOffPeriod { userId: string; periodStart: string; periodEnd: string }

/**
 * The signed-off record covering a date for this person, if any.
 *
 * Extracted so the fold guard below can draw EXACTLY the line `moveAllowed`
 * already draws, rather than a second one that could drift from it.
 */
export const signedOffCovering = (
  records: SignedOffPeriod[],
  userId: string,
  dateISO: string,
): SignedOffPeriod | undefined =>
  records.find(p => p.userId === userId && dateISO >= p.periodStart && dateISO <= p.periodEnd);

export const moveAllowed = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  to: PayGroup,
  effectiveFrom: string,
  paidPeriods: SignedOffPeriod[],
  userId: string,
): MoveRefusal => {
  if (payGroupOf(u) === to) return { ok: false, reason: 'same_group' };
  const hit = signedOffCovering(paidPeriods, userId, effectiveFrom);
  if (hit) return { ok: false, reason: 'inside_paid_period', periodStart: hit.periodStart };
  return { ok: true, effectiveFrom };
};

export const MOVE_IN_PAID_PERIOD_MESSAGE =
  'That date reaches into a pay period that has already been paid out. Move them from a later boundary instead.';

export const MOVE_SAME_GROUP_MESSAGE =
  'They are already in that pay group, so there is nothing to move.';

/**
 * A MESSAGE FOR EVERY REFUSAL, BY CONSTRUCTION.
 *
 * The handler used to alert only for 'inside_paid_period' and return silently
 * for anything else. 'same_group' was unreachable from the UI, so it was a
 * dead end rather than a bug — but the next reason added to `MoveRefusal`
 * would have become a real one. The exhaustive switch makes adding a reason
 * without a message a COMPILE error, not a silent screen.
 */
export const moveRefusalMessage = (r: Extract<MoveRefusal, { ok: false }>): string => {
  switch (r.reason) {
    case 'inside_paid_period': return MOVE_IN_PAID_PERIOD_MESSAGE;
    case 'same_group': return MOVE_SAME_GROUP_MESSAGE;
    default: {
      // If this stops compiling, a reason was added to MoveRefusal without a
      // message. Add one above rather than widening this type.
      const unhandled: never = r;
      return `That move could not be made (${(unhandled as { reason: string }).reason}).`;
    }
  }
};

/* ---------------- A move that has not landed yet ---------------- */

/**
 * THE MOVE THE OWNER HAS CONFIRMED BUT THAT HAS NOT TAKEN EFFECT.
 *
 * THE BUG THIS EXISTS FOR. A move always takes effect at the next period
 * boundary, so on the day it is made `payGroup` — "which group are they in
 * TODAY" — is still the old one. The dropdown read `payGroupOf(user)` and
 * snapped straight back to the old group, with nothing anywhere saying a move
 * was recorded. The data was right; the screen said the confirmed move had not
 * happened.
 *
 * `from` is the group in force immediately before the pending entry, so a
 * redundant entry that does not actually change anybody's group (A → A at a
 * boundary, which is what cancelling by re-picking leaves behind) is correctly
 * NOT pending.
 */
export interface PendingMove {
  from: PayGroup;
  group: PayGroup;
  effectiveFrom: string;
  catchUp: CatchUpTreatment;
}

export const pendingMoveFor = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  todayISO: string,
): PendingMove | null => {
  const timeline = groupTimeline(u);
  // The EARLIEST future change that actually changes the group: that is what
  // happens next, and what the owner has just been asked to confirm.
  for (let i = 0; i < timeline.length; i++) {
    const g = timeline[i];
    if (!g.effectiveFrom || g.effectiveFrom <= todayISO) continue;
    const from = i > 0 ? timeline[i - 1].group : payGroupOf(u);
    if (from === g.group) continue;
    return { from, group: g.group, effectiveFrom: g.effectiveFrom, catchUp: catchUpOf(g) };
  }
  return null;
};

/**
 * Drop a move that has not taken effect yet.
 *
 * REMOVAL, not a second entry pointing back the other way. `applyGroupChange`
 * would also handle the re-pick (it replaces any entry on the same date), but
 * that leaves a no-op "moved to the group they were already in" entry in the
 * history for good, which reads as something having happened when nothing did.
 *
 * Only ever used on a FUTURE date: a landed move is history and history is not
 * edited here.
 */
export const cancelPendingMove = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  effectiveFrom: string,
  todayISO: string,
): { payGroup: PayGroup; payGroupHistory: PayGroupChange[] } => {
  const seeded = groupTimeline(u);
  const payGroupHistory = effectiveFrom > todayISO
    ? seeded.filter(g => g.effectiveFrom !== effectiveFrom)
    : seeded;
  return { payGroup: groupOnDate({ payGroupHistory }, todayISO), payGroupHistory };
};

/**
 * Change a recorded move's catch-up treatment, leaving everything else about
 * it alone. One entry in, one entry out — the move itself does not move.
 */
export const setCatchUpTreatment = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  effectiveFrom: string,
  catchUp: CatchUpTreatment,
  todayISO: string,
): { payGroup: PayGroup; payGroupHistory: PayGroupChange[] } => {
  const payGroupHistory = groupTimeline(u).map(g => (g.effectiveFrom === effectiveFrom ? { ...g, catchUp } : g));
  return { payGroup: groupOnDate({ payGroupHistory }, todayISO), payGroupHistory };
};

export type FoldRefusal =
  | { ok: true }
  | { ok: false; reason: 'no_such_move' }
  | { ok: false; reason: 'period_signed_off'; periodStart: string };

/**
 * May this move's catch-up treatment still be changed?
 *
 * Only while NOTHING covering the gap has been approved or paid. Folding
 * rewrites which period the gap's days belong to, and an approval or a payment
 * is a frozen snapshot of a period that no longer exists in that shape — the
 * screen and the signed-off record would disagree with nothing to say which
 * was real. Exactly the line `moveAllowed` draws, through the same
 * `signedOffCovering` predicate rather than a second guard.
 *
 * Both ends are checked: the gap's own start (the separate catch-up period)
 * and the start of the first new-group period (the one a fold absorbs), since
 * either may already carry a record.
 */
export const foldAllowed = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  effectiveFrom: string,
  signedOff: SignedOffPeriod[],
  userId: string,
  cycle: PayCycle,
  anchorISO: string,
): FoldRefusal => {
  const timeline = groupTimeline(u);
  const i = timeline.findIndex(g => g.effectiveFrom === effectiveFrom);
  if (i <= 0) return { ok: false, reason: 'no_such_move' };
  const gap = catchUpPeriod(effectiveFrom, timeline[i - 1].group, timeline[i].group, cycle, anchorISO);
  if (!gap) return { ok: false, reason: 'no_such_move' };
  for (const dateISO of [toISODate(gap.start), toISODate(gap.end)]) {
    const hit = signedOffCovering(signedOff, userId, dateISO);
    if (hit) return { ok: false, reason: 'period_signed_off', periodStart: hit.periodStart };
  }
  return { ok: true };
};

export const FOLD_SIGNED_OFF_MESSAGE =
  'That catch-up period has already been approved or paid, so how it is paid can no longer be changed. Approvals and payments are never rewritten.';

/** Record the move on the user, keeping payGroup and payGroupHistory in step. */
export const applyGroupChange = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  change: PayGroupChange,
  todayISO: string,
): { payGroup: PayGroup; payGroupHistory: PayGroupChange[] } => {
  const seeded = groupTimeline(u);
  const payGroupHistory = [...seeded.filter(g => g.effectiveFrom !== change.effectiveFrom), change]
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.setAt - b.setAt);
  return { payGroup: groupOnDate({ payGroupHistory }, todayISO), payGroupHistory };
};

/* ---------------- Keys ---------------- */

/**
 * The id of a per-user, per-period paid/approval record.
 *
 * Group A keeps the LEGACY `${userId}__${startISO}` form verbatim, so every
 * record already in Firestore resolves untouched. Anything else gets a suffix,
 * because a catch-up period starts on an old-group boundary — which is also the
 * start of a regular period of that group — and the two would otherwise collide
 * on the same id and overwrite each other.
 *
 * A FOLDED PERIOD IS NEITHER OF THE OTHER TWO, and is keyed as itself. It
 * starts on the same date the catch-up period it replaces would have, so
 * sharing the 'catchup' suffix would let an approval made BEFORE the fold be
 * read as one made after it — a snapshot of 7 days answering for 21. The
 * distinct suffix is what makes that impossible rather than merely unlikely.
 */
export const periodRecordKey = (
  userId: string,
  periodStartISO: string,
  group: PayGroup = 'A',
  kind: UserPeriodKind = 'regular',
): string => {
  if (group === 'A' && kind === 'regular') return `${userId}__${periodStartISO}`;
  if (kind === 'catchup' || kind === 'folded') return `${userId}__${periodStartISO}__${kind}`;
  return `${userId}__${periodStartISO}__${group}`;
};

/** The key for a period this person is actually paid on. */
export const userPeriodKey = (userId: string, p: UserPayPeriod): string =>
  periodRecordKey(userId, toISODate(p.start), p.group, p.kind);

/* ---------------- Labels ---------------- */

const short = (ms: number): string =>
  new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });

/**
 * "Group A · Sep 21 – Oct 4", "Catch-up · Oct 5 – Oct 11" for a move, or
 * "Group B + catch-up · Oct 5 – Oct 25" where the gap was folded in.
 *
 * The folded one NAMES the catch-up rather than just showing a longer range.
 * 21 days where every other period is 14 looks like a bug otherwise, and the
 * place that answers "why is this one bigger" has to be the label itself —
 * on the payroll screen, in the period dropdown and on a printed pay stub.
 */
export const userPeriodLabel = (p: UserPayPeriod, withGroup = true): string => {
  const range = `${short(p.start)} – ${short(periodEndInclusive(p))}`;
  if (p.kind === 'catchup') return `Catch-up · ${range}`;
  if (p.kind === 'folded') {
    return withGroup ? `${PAY_GROUP_LABEL[p.group]} + catch-up · ${range}` : `${range} (incl. catch-up)`;
  }
  return withGroup ? `${PAY_GROUP_LABEL[p.group]} · ${range}` : range;
};

export const CATCHUP_NOTE =
  'A short catch-up period, covering the hours between this person’s old pay group and their new one. It is paid once, like any other period.';

export const FOLDED_NOTE =
  'This period is three weeks long, once: it covers the week between this person’s old pay group and their new one, folded in at the owner’s request instead of being paid as a separate catch-up period. Those hours are paid here, and only here.';

/** The note for whichever kind of period this is — '' for an ordinary one. */
export const periodKindNote = (kind: UserPeriodKind): string => {
  if (kind === 'catchup') return CATCHUP_NOTE;
  if (kind === 'folded') return FOLDED_NOTE;
  return '';
};

/**
 * How a period's kind is named INSIDE a sentence, e.g. when attributing a
 * bonus. One vocabulary, so the bonus dialog and the payroll screen cannot
 * end up calling the same period two different things.
 */
export const periodKindSuffix = (kind: UserPeriodKind): string => {
  if (kind === 'catchup') return ' (catch-up period)';
  if (kind === 'folded') return ' (includes the catch-up week)';
  return '';
};

/** Everyone shown on a period: the people whose group that period belongs to. */
export const staffOnPeriod = <T extends Pick<AppUser, 'id' | 'payGroup' | 'payGroupHistory'>>(
  staff: T[],
  p: UserPayPeriod,
  cycle: PayCycle,
  /**
   * The workspace anchor, needed only to work out whose folded period absorbs
   * which regular one. REQUIRED rather than defaulted, so the compiler finds
   * every call site instead of one of them silently losing the exclusion
   * below — which is the exclusion that stops a shift being approved twice.
   */
  anchorISO: string,
): T[] => {
  if (!payGroupsApply(cycle)) return staff;
  const onISO = toISODate(p.start);
  // A catch-up period — and a folded one — belongs to exactly the person who
  // moved, so it is matched on the group they moved TO combined with actually
  // having a move recorded on that date.
  if (p.kind === 'catchup' || p.kind === 'folded') {
    return staff.filter(u => (u.payGroupHistory || []).some(g => g.effectiveFrom === onISO && g.group === p.group));
  }
  /**
   * A REGULAR PERIOD SKIPS ANYONE WHOSE FOLD HAS ALREADY SWALLOWED IT.
   *
   * The regular new-group period that a fold absorbs still exists for everyone
   * else in that group, so it still appears in Payroll — contributed by their
   * period lists. Without this the moved person would be listed on it as well
   * as on their own folded period, and the same week's shifts would sit under
   * two approvals. `payPeriodsForUser` already leaves it out of THEIR list;
   * this is the same fact, asked from the other direction.
   */
  return staff.filter(u =>
    groupOnDate(u, onISO) === p.group
    && !foldedPeriodsFor(u, cycle, anchorISO).some(f => p.start >= f.start && p.start < f.end));
};

/**
 * THE PERIOD A GIVEN DATE FALLS IN, for one person.
 *
 * THE BUG THIS EXISTS FOR. The bonus dialog filed a bonus against whatever
 * period the Pay period summary dropdown happened to be showing, never against
 * the date the owner typed. Period ends yesterday, today is a new period, owner
 * opens the box and types yesterday's date: the money landed on the new period,
 * the old period's payout did not move, and nothing on screen said so. Quiet,
 * and money.
 *
 * It is derived HERE, from payPeriodsForUser, rather than by a second
 * boundary calculation. Pay periods depend on the person's pay group and on
 * the HISTORY of that group, so a parallel implementation would drift from the
 * one that computes the payout — and the two disagreeing is the same class of
 * bug again, one layer down.
 *
 * STRICT CONTAINMENT, never nearest. A date that falls in no period this person
 * has — before their first recorded group, say — returns null, and the caller
 * leaves the bonus standalone. Snapping it to the closest period would be
 * inventing a fact about when somebody was paid.
 */
export const periodForDate = (
  u: Pick<AppUser, 'payGroup' | 'payGroupHistory'>,
  dateISO: string,
  cycle: PayCycle,
  anchorISO: string,
): UserPayPeriod | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO || '')) return null;
  const ms = Date.parse(`${dateISO}T00:00:00`);
  if (!Number.isFinite(ms)) return null;
  // The shape is not enough: Date.parse rolls "2026-02-31" forward to 3 March
  // rather than rejecting it, which would file a bonus in a period the owner
  // never named — this bug's own failure mode, one layer down. Round-tripping
  // catches it.
  if (toISODate(ms) !== dateISO) return null;

  // Asked for the periods as they stood ON that date, so a group move after it
  // cannot retro-fit the date into the new group's schedule. A handful is
  // plenty: the containing period is the newest one at that moment, and the
  // extras only cover a catch-up period sitting beside it.
  const periods = payPeriodsForUser(u, ms, cycle, anchorISO, 6);
  // `end` is exclusive, matching PayPeriod everywhere else — a date on a
  // boundary belongs to the period starting that day, not the one ending.
  return periods.find(p => ms >= p.start && ms < p.end) || null;
};
