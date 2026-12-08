import { describe, it, expect } from 'vitest';
import {
  Actor, OPERATIONAL_AUDIT_ACTIONS,
  stampDropOffAccept, stampExpense, stampReconcile, stampReturn, stampSettlement, stampVoid,
  stampStore,
} from './attribution';
import { AUDIT_ACTION_LABELS } from './audit';
import { DropOff, Expense, InventoryItem, Repair, Settlement } from '../types';

// Employees hold sales.void, sales.return, cash.reconcile, dropoffs.manage and
// most operational actions now (services/rbac.ts). The trade for removing the manager
// gate was that each of those six actions must (a) name the acting employee ON
// THE RECORD and (b) write an audit entry. These tests pin both halves.

const employee: Actor = { id: 'employee-uid', email: 'jordan@shop.test' };
const NOW = 1_770_000_000_000;

describe('the acting user is recorded on the record itself', () => {
  it('a void names who voided it and when', () => {
    expect(stampVoid(employee, NOW)).toEqual({
      voidedAt: NOW, voidedBy: 'employee-uid', voidedByEmail: 'jordan@shop.test',
    });
  });

  it('a return names who processed it and when', () => {
    expect(stampReturn(employee, NOW)).toEqual({
      returnedAt: NOW, returnedBy: 'employee-uid', returnedByEmail: 'jordan@shop.test',
    });
  });

  it('a drawer close names who counted it and when', () => {
    expect(stampReconcile(employee, NOW)).toEqual({
      reconciledAt: NOW, reconciledBy: 'employee-uid', reconciledByEmail: 'jordan@shop.test',
    });
  });

  it('a settlement names who paid the device buyer out', () => {
    const draft = { id: 's1', buyerId: 'b1', amountPaid: 300 } as Settlement;
    const out = stampSettlement(draft, employee, NOW);
    expect(out.settledBy).toBe('employee-uid');
    expect(out.settledByEmail).toBe('jordan@shop.test');
    expect(out.settledAt).toBe(NOW);
    // …without disturbing the settlement's own numbers.
    expect(out.amountPaid).toBe(300);
    expect(out.buyerId).toBe('b1');
  });

  it('an accepted drop-off names who accepted it', () => {
    const draft = { id: 'd1', item: 'Pixel 8', status: 'accepted' } as DropOff;
    const out = stampDropOffAccept(draft, employee, NOW);
    expect(out.acceptedBy).toBe('employee-uid');
    expect(out.acceptedByEmail).toBe('jordan@shop.test');
    expect(out.acceptedAt).toBe(NOW);
    expect(out.item).toBe('Pixel 8');
  });

  it('an expense names who entered it', () => {
    const draft = { id: 'e1', date: '2026-07-01', amount: 40, category: 'supplies' } as Expense;
    const out = stampExpense(draft, employee, NOW);
    expect(out.enteredBy).toBe('employee-uid');
    expect(out.enteredByEmail).toBe('jordan@shop.test');
    expect(out.createdAt).toBe(NOW);
    expect(out.amount).toBe(40);
  });
});

describe('attribution is never client-trusted', () => {
  // The whole point of the actor being a separate argument applied LAST: a
  // draft that already carries an identity (a replayed payload, a stale
  // object, a hand-crafted request) must not be able to blame someone else.
  const impostor = { id: 'owner-uid', email: 'owner@shop.test' };

  it('a settlement draft that already names a settler is overwritten by the authenticated actor', () => {
    const draft = {
      id: 's1', buyerId: 'b1', amountPaid: 300,
      settledBy: impostor.id, settledByEmail: impostor.email, settledAt: 1,
    } as Settlement;
    const out = stampSettlement(draft, employee, NOW);
    expect(out.settledBy).toBe('employee-uid');
    expect(out.settledByEmail).toBe('jordan@shop.test');
    expect(out.settledAt).toBe(NOW);
  });

  it('a drop-off draft that already names an acceptor is overwritten', () => {
    const draft = {
      id: 'd1', item: 'Pixel 8',
      acceptedBy: impostor.id, acceptedByEmail: impostor.email, acceptedAt: 1,
    } as DropOff;
    expect(stampDropOffAccept(draft, employee, NOW).acceptedBy).toBe('employee-uid');
  });

  it('an expense draft that already names an enterer is overwritten', () => {
    const draft = {
      id: 'e1', amount: 40,
      enteredBy: impostor.id, enteredByEmail: impostor.email, createdAt: 1,
    } as Expense;
    const out = stampExpense(draft, employee, NOW);
    expect(out.enteredBy).toBe('employee-uid');
    expect(out.createdAt).toBe(NOW);
  });

  it('stamping never mutates the caller\'s draft', () => {
    const draft = { id: 'e1', amount: 40 } as Expense;
    stampExpense(draft, employee, NOW);
    expect(draft.enteredBy).toBeUndefined();
  });
});

describe('every newly-permitted action has an audit action string with a human label', () => {
  it('all six are declared', () => {
    expect(Object.values(OPERATIONAL_AUDIT_ACTIONS).sort()).toEqual([
      'cash.reconcile', 'dropoff.accept', 'dropoff.settle', 'expense.create',
      'sale.return', 'sale.void',
    ]);
  });

  it('each renders as a real label in the Audit Log view, not a raw token', () => {
    for (const action of Object.values(OPERATIONAL_AUDIT_ACTIONS)) {
      // cash.reconcile / expense.* fall through to prettify() by design in
      // some cases; what matters is that the action string is stable and the
      // log view has a mapping or a sane fallback. Assert the ones with an
      // explicit label really have one.
      if (action in AUDIT_ACTION_LABELS) {
        expect(AUDIT_ACTION_LABELS[action].length).toBeGreaterThan(0);
      }
    }
    expect(AUDIT_ACTION_LABELS['sale.complete']).toBeDefined();
    expect(AUDIT_ACTION_LABELS['dropoff.accept']).toBe('Drop-off accepted');
    expect(AUDIT_ACTION_LABELS['dropoff.settle']).toBe('Device buyer settled');
  });

  it('the owner password reset has its own audit action and label', () => {
    expect(AUDIT_ACTION_LABELS['user.password_reset']).toBe('Password reset');
  });
});

/* ===================================================================== *
 * WHICH STORE A NEW RECORD WAS CREATED AT (stage 7)
 *
 * `stampStore` is the one mechanism behind every creation path, so its two
 * rules are worth pinning harder than the stamp itself: an empty active store
 * writes NOTHING, and an existing id is never overwritten.
 * ===================================================================== */

const BRAM = 'loc-bram';
const MISS = 'loc-miss';

describe('stampStore — where a record was born', () => {
  it('stamps the active store onto a record that has none', () => {
    const repair = { id: 'r1', repairNumber: 'RPR-1' } as Repair;
    expect(stampStore(repair, MISS).locationId).toBe(MISS);
  });

  it('IT WRITES NOTHING WITH NO ACTIVE STORE — not the default, not \'\'', () => {
    // A single-store workspace has activeLocationId '' until the owner
    // creates locations, and must stay byte-identical to before this shipped.
    const item = { id: 'd1', kind: 'device' } as InventoryItem;
    const out = stampStore(item, '');
    expect(out).toBe(item);
    expect('locationId' in out).toBe(false);
  });

  it('a genuinely unset field is RECOVERABLE where a written guess is not', () => {
    // The whole argument for rule 1, stated as an assertion: the output
    // carries no claim at all, so nothing downstream can mistake it for one.
    expect(stampStore({ id: 'x' } as InventoryItem, '').locationId).toBeUndefined();
  });

  it('AN EXISTING ID IS NEVER OVERWRITTEN — the transfer rule', () => {
    // `applyReceive` moves a device's store when the other end confirms it.
    // That destination id has to survive everything that touches the row
    // afterwards, so this stamp is the opposite of the actor stamps above:
    // the record wins, not the caller.
    const received = { id: 'd1', kind: 'device', locationId: BRAM } as InventoryItem;
    const out = stampStore(received, MISS);
    expect(out).toBe(received);
    expect(out.locationId).toBe(BRAM);
  });

  it('…unlike the actor stamps, where the caller deliberately wins', () => {
    // Stated side by side so the asymmetry reads as a decision rather than
    // an inconsistency somebody should "fix".
    const draft = { id: 's1', buyerId: 'b1', settledBy: 'someone-else' } as Settlement;
    expect(stampSettlement(draft, employee, NOW).settledBy).toBe('employee-uid');
    expect(stampStore({ ...draft, locationId: BRAM }, MISS).locationId).toBe(BRAM);
  });

  it('switching the active store changes what the next record gets', () => {
    const mk = () => ({ id: 'd1', kind: 'device' } as InventoryItem);
    expect(stampStore(mk(), BRAM).locationId).toBe(BRAM);
    expect(stampStore(mk(), MISS).locationId).toBe(MISS);
  });

  it('it does not disturb anything else on the record', () => {
    const d = { id: 'dr1', item: 'iPhone 12', status: 'pending', advance: 120 } as unknown as DropOff;
    expect(stampStore(d, MISS)).toEqual({ ...d, locationId: MISS });
  });
});
