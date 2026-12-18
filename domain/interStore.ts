import { DropOff, InterStoreTransfer, Settlement } from '../types';
import { principalFunder } from './dropoffs';

const round2 = (n: number): number => Math.round((n || 0) * 100) / 100;

/**
 * ONE SHOP HOLDING THE OTHER SHOP'S CASH.
 *
 * THE HOLE THIS FILLS. Accepting a store-funded drop-off takes cash OUT of
 * the accepting store's till (dropOffAcceptDrawerEffect). Settling puts cash
 * IN at the store that collected (settlementDrawerEffect). Those are two
 * different tills whenever a device dropped at Mississauga is settled at
 * Brampton — which is nearly always, because the buyer settles at Brampton.
 * Mississauga is then permanently short the principal it advanced and
 * Brampton is permanently over, and both drawers count correctly every single
 * day while the books drift apart.
 *
 * WHAT THIS MODULE IS NOT. It does not move money and it does not touch a
 * drawer. The physical cash still moves exactly as it does today; this names
 * the position that movement creates, so somebody can see it and settle it
 * deliberately. A drawer silently adjusted by a derivation is how a cash count
 * stops being evidence of anything.
 *
 * DERIVED, NEVER STORED. The amount is computed from the settlements and
 * their drop-offs every time it is read, so it cannot drift from the records
 * it describes. The only thing stored is the opposite: an explicit record that
 * cash was physically handed over (`InterStoreTransfer`), which is an event
 * and could not be derived from anything.
 */

/** One store holding cash that belongs to another. Always a positive amount. */
export interface InterStorePosition {
  /** The store whose till has the money. */
  holderId: string;
  /** The store whose till advanced it. */
  owedToId: string;
  amount: number;
}

/**
 * What each settlement moved between stores.
 *
 * ONLY STORE-FUNDED DEVICES COUNT. A buyer-funded one never touched a till,
 * and a personal-funded one was the owner's own cash, which by design leaves
 * no trace on the store's books (see settlementReviewTotals). Neither creates
 * a position between the shops, because neither shop is out of pocket.
 *
 * The FEE is deliberately not here. The fee is income, and income is
 * attributed by settlementFeeByStore; this is the PRINCIPAL, which is a
 * store's own cash coming back to the wrong till.
 */
export function settlementInterStoreMoves(
  s: Pick<Settlement, 'dropOffIds' | 'locationId'>,
  dropOffsById: Map<string, Pick<DropOff, 'locationId' | 'paidBy' | 'purchasePrice'>>,
  defaultLocationId: string,
): InterStorePosition[] {
  const collecting = s.locationId || defaultLocationId;
  const owed = new Map<string, number>();
  for (const id of s.dropOffIds || []) {
    const d = dropOffsById.get(id);
    if (!d) continue;
    if (principalFunder(d) !== 'store') continue;        // no till was emptied
    const funding = d.locationId || defaultLocationId;
    if (funding === collecting) continue;                // same till both ways
    owed.set(funding, round2((owed.get(funding) || 0) + (d.purchasePrice || 0)));
  }
  return [...owed.entries()]
    .filter(([, amount]) => Math.abs(amount) >= 0.005)
    .map(([owedToId, amount]) => ({ holderId: collecting, owedToId, amount }));
}

/**
 * Every position across many settlements, netted per pair of stores.
 *
 * NETTED, AND IN ONE DIRECTION ONLY. If Brampton holds $500 of Mississauga's
 * and Mississauga holds $200 of Brampton's, the fact worth acting on is that
 * $300 needs to travel, not two numbers that have to be subtracted by the
 * person reading them. A pair that nets to zero is not a position and is not
 * listed.
 *
 * `transfers` are the handovers that have actually happened; each one reduces
 * what its sender holds. Passing none gives the gross position — everything
 * ever created, settled or not.
 */
export function interStorePositions(
  settlements: Pick<Settlement, 'dropOffIds' | 'locationId' | 'date'>[],
  dropOffsById: Map<string, Pick<DropOff, 'locationId' | 'paidBy' | 'purchasePrice'>>,
  defaultLocationId: string,
  transfers: Pick<InterStoreTransfer, 'fromLocationId' | 'toLocationId' | 'amount'>[] = [],
): InterStorePosition[] {
  // Keyed on the UNORDERED pair, signed towards the alphabetically first id,
  // so the two directions cancel instead of being listed as two debts.
  const net = new Map<string, number>();
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const sign = (holder: string, owedTo: string) => (holder < owedTo ? 1 : -1);
  const add = (holder: string, owedTo: string, amount: number) => {
    if (holder === owedTo) return;
    const k = key(holder, owedTo);
    net.set(k, round2((net.get(k) || 0) + amount * sign(holder, owedTo)));
  };

  for (const s of settlements || []) {
    for (const p of settlementInterStoreMoves(s, dropOffsById, defaultLocationId)) {
      add(p.holderId, p.owedToId, p.amount);
    }
  }
  // A handover is the holder giving the money back, so it reduces the
  // position in exactly the direction the position was created.
  for (const t of transfers || []) {
    add(t.fromLocationId, t.toLocationId, -round2(t.amount || 0));
  }

  const out: InterStorePosition[] = [];
  for (const [k, signed] of net) {
    if (Math.abs(signed) < 0.005) continue;
    const [first, second] = k.split('|');
    out.push(signed > 0
      ? { holderId: first, owedToId: second, amount: round2(signed) }
      : { holderId: second, owedToId: first, amount: round2(-signed) });
  }
  return out.sort((a, b) => b.amount - a.amount || a.holderId.localeCompare(b.holderId));
}

/**
 * The position in the owner's own words, for the cash screen.
 *
 * Said as a plain sentence rather than a signed number in a report, because
 * the person reading it is standing at a till with the drawer open and needs
 * to know whether the float in front of them is theirs.
 */
export function interStorePositionLabel(
  p: InterStorePosition,
  nameOf: (locationId: string) => string,
  money: (n: number) => string,
): string {
  return `${nameOf(p.holderId)} holds ${money(p.amount)} belonging to ${nameOf(p.owedToId)}`;
}

/**
 * Is this handover one the records actually support?
 *
 * Guards the audited action: moving more than is owed, or in a direction
 * nothing is owed, means somebody has mistyped — and an inter-store transfer
 * that does not correspond to a position is indistinguishable from cash going
 * missing. Returns the reason it cannot be recorded, or null.
 */
export function interStoreTransferProblem(
  t: Pick<InterStoreTransfer, 'fromLocationId' | 'toLocationId' | 'amount'>,
  outstanding: InterStorePosition[],
): string | null {
  const amount = round2(t.amount || 0);
  if (!t.fromLocationId || !t.toLocationId) return 'Choose both stores.';
  if (t.fromLocationId === t.toLocationId) return 'A store cannot hand cash to itself.';
  if (amount < 0.005) return 'Enter an amount.';
  const position = outstanding.find(p => p.holderId === t.fromLocationId && p.owedToId === t.toLocationId);
  if (!position) return 'Nothing is owed in that direction.';
  if (amount - position.amount > 0.005) {
    return `That is more than is owed (${position.amount.toFixed(2)}).`;
  }
  return null;
}
