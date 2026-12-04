import { describe, it, expect } from 'vitest';
import { InventoryItem, Offer, OfferLine } from '../types';
import {
  OFFER_LINE_STATE_LABEL, canSelectLine, canUndoDecline, undoDeclineLines,
  soldThroughAnotherOffer, offerLineState, offerLineViews, offerCounts, offerProgress,
  patchLine,
} from './offers';
import { batchFlagOf, BATCH_FLAG_NOTE } from './batchSelection';

/**
 * THREE ROUGH EDGES ON THE OFFER SCREEN — the reversibility and display
 * fixes. The no-money invariant, the `sentToSaleAt` derivation and how a sale
 * is routed are untouched, and domain/offers.test.ts still pins all three.
 */

const dev = (p: Partial<InventoryItem> = {}): InventoryItem => ({
  id: 'd1', kind: 'device', sku: 'FTT-000101', date: '2026-01-01', item: 'iPhone 14',
  imei: '', boughtFrom: '', purchaseCost: 300, repairCost: 20, soldDate: '', soldTo: '',
  salePrice: 0, notes: '', deviceType: 'Phone', deviceStatus: 'ready', targetSalePrice: 500, ...p,
});

const line = (itemId: string, p: Partial<OfferLine> = {}): OfferLine => ({ itemId, outcome: 'pending', ...p });

const offer = (p: Partial<Offer> = {}): Offer => ({
  id: 'o1', buyerName: 'Rashid', date: '2026-11-20', status: 'open', lines: [], createdAt: 1000, ...p,
});

const SOLD = { soldDate: '2026-11-21', deviceStatus: 'sold' as const, salePrice: 420 };

/* ======================================================================== *
 * 1. A DECLINE CAN BE TAKEN BACK
 * ======================================================================== */

describe('a mis-clicked decline is not permanent', () => {
  const declined = offer({ lines: [line('d1', { outcome: 'declined', grade: 'B', note: 'small chip, bezel' })] });

  it('THE BUG: a declined line used to lose its checkbox outright', () => {
    // The old rule was exactly 'pending' || 'at-till', so there was no way
    // back — the only escape was removing the row and re-adding the device,
    // which threw away the grade and the note typed against it.
    expect(canSelectLine('declined', false)).toBe(true);
    expect(canSelectLine('pending', false)).toBe(true);
    expect(canSelectLine('at-till', false)).toBe(true);
    // And the states that still cannot be acted on from this screen.
    expect(canSelectLine('sold', false)).toBe(false);
    expect(canSelectLine('sold-elsewhere', false)).toBe(false);
    expect(canSelectLine('gone', false)).toBe(false);
  });

  it('THE GRADE AND THE BUYER NOTE SURVIVE the undo', () => {
    const back = undoDeclineLines(declined, ['d1'], 2000);
    const [l] = back.lines;
    expect(l.outcome).toBe('pending');
    expect(l.grade).toBe('B');
    expect(l.note).toBe('small chip, bezel');
    expect(back.updatedAt).toBe(2000);
  });

  it('an undone line can be ticked and sold again', () => {
    const back = undoDeclineLines(declined, ['d1'], 2000);
    const [v] = offerLineViews(back, [dev()]);
    expect(v.state).toBe('pending');
    expect(canSelectLine(v.state, false)).toBe(true);
    // And the offer reads as open again rather than declined.
    expect(offerProgress(back, [dev()])).toBe('open');
    expect(offerCounts(back, [dev()]).declined).toBe(0);
  });

  it('WHILE THE OFFER IS OPEN, freely — once CLOSED, not at all', () => {
    expect(canUndoDecline('declined', false)).toBe(true);
    expect(canUndoDecline('declined', true)).toBe(false);
    // A closed offer is history, the way a signed-off pay period is.
    const closed = { ...declined, status: 'closed' as const };
    expect(undoDeclineLines(closed, ['d1'], 2000)).toBe(closed);
    expect(canSelectLine('declined', true)).toBe(false);
  });

  it('the rule is enforced in the mutator, not only in the button', () => {
    // A stale screen must not be able to write through the closed-offer rule.
    const closed = { ...declined, status: 'closed' as const };
    expect(undoDeclineLines(closed, ['d1'], 2000).lines[0].outcome).toBe('declined');
  });

  it('touches only the ids given, and only lines that are actually declined', () => {
    const mixed = offer({
      lines: [
        line('d1', { outcome: 'declined' }),
        line('d2', { outcome: 'declined' }),
        line('d3'),
      ],
    });
    const back = undoDeclineLines(mixed, ['d1'], 2000);
    expect(back.lines.map(l => l.outcome)).toEqual(['pending', 'declined', 'pending']);
    // A line that was never declined is not rewritten, and an id that changes
    // nothing returns the SAME object — no spurious write, no updatedAt bump.
    expect(undoDeclineLines(mixed, ['d3'], 2000)).toBe(mixed);
    expect(undoDeclineLines(mixed, [], 2000)).toBe(mixed);
  });

  it('a decline is still STICKY against what later happens to the device', () => {
    // Unchanged, and the reason the undo is an explicit action rather than a
    // consequence: the buyer's answer stays true whatever happens next.
    expect(offerLineState(line('d1', { outcome: 'declined' }), dev(SOLD))).toBe('declined');
  });

  it('declining and undoing round-trips through the same patchLine the screen uses', () => {
    const start = offer({ lines: [line('d1', { grade: 'A', note: 'mint' })] });
    const off = patchLine(start, 'd1', { outcome: 'declined' }, 2000);
    const back = undoDeclineLines(off, ['d1'], 3000);
    expect(back.lines[0]).toMatchObject({ outcome: 'pending', grade: 'A', note: 'mint' });
  });
});

/* ======================================================================== *
 * 2. SOLD — BUT THE LABEL NO LONGER SAYS WHERE
 * ======================================================================== */

describe('a device sold through a different offer is not "sold in-store"', () => {
  it('the label states only what the line knows', () => {
    expect(OFFER_LINE_STATE_LABEL['sold-elsewhere']).toBe('Sold, not through this offer');
    expect(OFFER_LINE_STATE_LABEL['sold-elsewhere']).not.toMatch(/in-store/);
  });

  it('names the other buyer when another offer pushed it to a till', () => {
    const mine = offer({ id: 'o1', lines: [line('d1')] });
    const theirs = offer({ id: 'o2', buyerName: 'Imran', lines: [line('d1', { sentToSaleAt: 5000 })] });
    expect(soldThroughAnotherOffer([mine, theirs], 'd1', 'o1')).toEqual(['Imran']);
  });

  it('says nothing when no other offer sent it anywhere — that is the counter', () => {
    const mine = offer({ id: 'o1', lines: [line('d1')] });
    const quoted = offer({ id: 'o2', buyerName: 'Imran', lines: [line('d1')] });
    expect(soldThroughAnotherOffer([mine, quoted], 'd1', 'o1')).toEqual([]);
  });

  it('never reports the offer being looked at', () => {
    const mine = offer({ id: 'o1', lines: [line('d1', { sentToSaleAt: 5000 })] });
    expect(soldThroughAnotherOffer([mine], 'd1', 'o1')).toEqual([]);
    // Without the exception it would, which is what makes the argument load-bearing.
    expect(soldThroughAnotherOffer([mine], 'd1')).toEqual(['Rashid']);
  });

  it('INCLUDES CLOSED OFFERS — an offer that sold it and was then closed is the case worth naming', () => {
    const mine = offer({ id: 'o1', lines: [line('d1')] });
    const done = offer({ id: 'o2', buyerName: 'Imran', status: 'closed', lines: [line('d1', { sentToSaleAt: 5000 })] });
    expect(soldThroughAnotherOffer([mine, done], 'd1', 'o1')).toEqual(['Imran']);
  });

  it('reports every other offer that pushed it, and an unnamed buyer honestly', () => {
    const mine = offer({ id: 'o1', lines: [line('d1')] });
    const a = offer({ id: 'o2', buyerName: 'Imran', lines: [line('d1', { sentToSaleAt: 1 })] });
    const b = offer({ id: 'o3', buyerName: '', lines: [line('d1', { sentToSaleAt: 2 })] });
    expect(soldThroughAnotherOffer([mine, a, b], 'd1', 'o1')).toEqual(['Imran', 'an unnamed buyer']);
  });

  it('the state itself is unchanged — only the wording and the extra note are new', () => {
    expect(offerLineState(line('d1'), dev(SOLD))).toBe('sold-elsewhere');
    expect(offerLineState(line('d1', { sentToSaleAt: 1 }), dev(SOLD))).toBe('sold');
  });
});

/* ======================================================================== *
 * 3. A TRANSFERRED DEVICE IS DISTINGUISHABLE
 * ======================================================================== */

describe('a quoted device that has left the building', () => {
  const inTransit = dev({ inTransferId: 't1' });

  it('its state is still Quoted — that part is correct', () => {
    // It has not sold and this offer has not pushed it anywhere.
    expect(offerLineState(line('d1'), inTransit)).toBe('pending');
  });

  it('and the transit fact comes from the flag the SELL STEP already uses', () => {
    // No second notion of "in transit", and locationOf is not widened: it
    // returns devices/sold/accessories for four callers, and carrying transit
    // in it would ripple through LOCATION_LABEL, batchLocationLabel and the
    // sold checks in batchSelection and sellBatch.
    expect(batchFlagOf(inTransit)).toBe('in-transit');
    expect(batchFlagOf(dev())).toBeNull();
    expect(BATCH_FLAG_NOTE['in-transit']).toBe('in transit between stores');
  });

  it('a sold device still flags as sold, not as in transit', () => {
    expect(batchFlagOf(dev({ ...SOLD, inTransferId: 't1' }))).toBe('sold');
  });
});
