import { DropOff, Expense, Settlement } from '../types';

// Staff attribution for the six operational actions employees were granted
// (sales.void, sales.return, cash.reconcile, dropoffs.manage's accept +
// settle) — see services/rbac.ts. (The expense grant was later rolled back:
// expenses.add is owner/manager only.)
//
// WHY THIS MODULE EXISTS
// ----------------------
// The owner's decision was to trust employees with these actions rather than
// gate them behind a manager. Oversight then rests entirely on two things:
//
//   1. an audit entry (App.tsx's audit(), which stamps the acting user), and
//   2. the acting user being recorded ON THE RECORD ITSELF, so the void, the
//      drawer close, the payout and the expense each name a person without
//      having to cross-reference the audit log.
//
// Every stamper here takes the `actor` as its own argument, separate from the
// draft record, and applies it LAST. That ordering is the point: a draft that
// already carried a voidedBy/settledBy/enteredBy (a hand-crafted payload, a
// stale object, a replayed request) cannot override the identity the caller
// passes in. Callers must pass the AUTHENTICATED user — App.tsx passes
// `appUser`, which comes from the signed-in Firebase user's registry document,
// never from form state.
//
// Pure and side-effect free so each guarantee is unit-testable without
// Firestore — same convention as domain/pos.ts, domain/reports.ts, etc.

/** The authenticated acting user. Always the signed-in identity, never form input. */
export interface Actor {
  id: string;
  email: string;
}

/** The audit action string each of the six granted actions must emit. */
export const OPERATIONAL_AUDIT_ACTIONS = {
  void: 'sale.void',
  return: 'sale.return',
  reconcile: 'cash.reconcile',
  dropOffAccept: 'dropoff.accept',
  settle: 'dropoff.settle',
  expense: 'expense.create',
} as const;

export interface VoidStamp {
  voidedAt: number;
  voidedBy: string;
  voidedByEmail: string;
}
export const stampVoid = (actor: Actor, now: number): VoidStamp => ({
  voidedAt: now, voidedBy: actor.id, voidedByEmail: actor.email,
});

export interface ReturnStamp {
  returnedAt: number;
  returnedBy: string;
  returnedByEmail: string;
}
export const stampReturn = (actor: Actor, now: number): ReturnStamp => ({
  returnedAt: now, returnedBy: actor.id, returnedByEmail: actor.email,
});

export interface ReconcileStamp {
  reconciledAt: number;
  reconciledBy: string;
  reconciledByEmail: string;
}
export const stampReconcile = (actor: Actor, now: number): ReconcileStamp => ({
  reconciledAt: now, reconciledBy: actor.id, reconciledByEmail: actor.email,
});

/** Stamp the settling user onto a settlement draft (actor wins over the draft). */
export const stampSettlement = (settlement: Settlement, actor: Actor, now: number): Settlement => ({
  ...settlement,
  settledBy: actor.id, settledByEmail: actor.email, settledAt: now,
});

/** Stamp the accepting user onto a drop-off (actor wins over the draft). */
export const stampDropOffAccept = (dropOff: DropOff, actor: Actor, now: number): DropOff => ({
  ...dropOff,
  acceptedBy: actor.id, acceptedByEmail: actor.email, acceptedAt: now,
});

/**
 * WHICH STORE A NEW RECORD WAS CREATED AT (multi-store stage 7).
 *
 * `Repair`, `DropOff` and `InventoryItem` have all carried a `locationId`
 * since stage 1 and nothing wrote it. Only the sale, the drawer and the shift
 * were stamped, so every repair, drop-off and device arrived unset —
 * `recordStore` then falls them back to the DEFAULT store, which means a
 * phone added at Mississauga reads as Brampton's. Stage 6 scoped the
 * Inventory grid on exactly this field, so that device now disappears from
 * the shop that is holding it.
 *
 * TWO RULES, AND BOTH MATTER MORE THAN THE STAMP ITSELF:
 *
 * 1. NO ACTIVE STORE MEANS NO FIELD. Not the default store, not ''. A record
 *    with the field genuinely unset is recoverable — somebody can still
 *    establish where it happened — and `recordStore` already reads it as the
 *    default store, so nothing downstream changes. A WRITTEN guess is not
 *    recoverable: it is indistinguishable from a fact. This is also what
 *    keeps a single-store workspace byte-identical to before, since
 *    `activeLocationId` is '' until the owner creates locations.
 *
 * 2. AN EXISTING ID IS NEVER OVERWRITTEN, which is the opposite of how the
 *    actor stamps above work, and deliberately so. A transfer moves a
 *    device's store on receive (`applyReceive`), and that destination id must
 *    survive everything that touches the row afterwards. An actor stamp
 *    asserts the authenticated truth over a draft; this one asserts only
 *    where a record was BORN, and a record that already has an answer is not
 *    being born.
 *
 * WHY THIS DOES NOT REFUSE, THE WAY CLOCKING IN DOES. `handleClockIn` turns
 * a punch away rather than file hours against a guessed shop, and that is the
 * right bar THERE: hours are money owed to a person, and payroll computed
 * against the wrong store is wrong in a way nobody detects. Here the stakes
 * are not symmetric. A device with no store is a row somebody can fix; a
 * repair the shop cannot take in because the app will not let them is a
 * customer standing at the counter. So this never blocks a create — and,
 * because of rule 1, it never buys that by writing a guess either, which is
 * the third option both the refusal and a default would have hidden.
 *
 * Callers must still apply it only on CREATION. It is not a backfill: running
 * it on an edit of a pre-stage-7 record would write today's shop onto a
 * device that has been on the other shop's shelf for a year, which is exactly
 * the assertion-nobody-verified this change refuses to make.
 */
export const stampStore = <T extends { locationId?: string }>(
  rec: T,
  activeLocationId: string,
): T => ((!activeLocationId || rec.locationId) ? rec : { ...rec, locationId: activeLocationId });

/** Stamp the entering user onto a new expense (actor wins over the draft). */
export const stampExpense = (expense: Expense, actor: Actor, now: number): Expense => ({
  ...expense,
  enteredBy: actor.id, enteredByEmail: actor.email, createdAt: now,
});
