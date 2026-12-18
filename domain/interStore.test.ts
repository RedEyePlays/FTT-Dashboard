import { describe, it, expect } from 'vitest';
import { DropOff, Settlement } from '../types';
import {
  settlementFeeByStore, settlementFeeIncome, settlementFeeIncomeByStore, settlementFeeIncomeFor,
  settledLineFee,
} from './dropoffs';
import {
  interStorePositionLabel, interStorePositions, interStoreTransferProblem,
  settlementInterStoreMoves,
} from './interStore';

/**
 * TWO SHOPS, ONE DEVICE BUYER, AND HE ALWAYS SETTLES AT BRAMPTON.
 *
 * Two things went wrong at once, and they are opposite halves of the same
 * fact: a settlement is collected at ONE till for devices that were dropped
 * at BOTH.
 *
 *   • the fee — income — was booked entirely to the collecting store, so
 *     Mississauga earned nothing on devices it took in and financed;
 *   • the principal — cash — went back into the collecting till, so
 *     Mississauga is permanently short what it advanced.
 *
 * The first is fixed by splitting per device. The second cannot be fixed by
 * arithmetic at all: the money really is in the other drawer, so all the code
 * can do is say so and let somebody carry it.
 */

const BRAMPTON = 'loc-brampton';
const MISSISSAUGA = 'loc-mississauga';

const dropOff = (p: Partial<DropOff> & { id: string }): DropOff => ({
  id: p.id, buyerId: 'buyer-1', item: 'iPhone 13', imei: '', sellerName: '', sellerContact: '', purchasePrice: 200,
  paidBy: 'store', dropOffFee: 20, dateDropped: '2026-12-01', status: 'accepted',
  notes: '', ...p,
} as DropOff);

const settlement = (p: Partial<Settlement> & { id: string }): Settlement => ({
  id: p.id, buyerId: 'buyer-1', date: '2026-12-13', dropOffIds: [], model: 'financing',
  totalFees: 0, notes: '', locationId: BRAMPTON, ...p,
} as Settlement);

const index = (ds: DropOff[]) => new Map(ds.map(d => [d.id, d]));

/* ===================================================================== *
 * THE FEE FOLLOWS THE DEVICE
 * ===================================================================== */

describe('fees are earned where the device was taken in', () => {
  const ds = [
    dropOff({ id: 'a', locationId: BRAMPTON, dropOffFee: 20 }),
    dropOff({ id: 'b', locationId: BRAMPTON, dropOffFee: 15 }),
    dropOff({ id: 'c', locationId: MISSISSAUGA, dropOffFee: 25 }),
  ];
  const s = settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a', 'b', 'c'], totalFees: 60 });

  it('SPLITS PER DEVICE, not by the till that collected', () => {
    // The whole bug: settled at Brampton, so Brampton used to book all $60
    // including the $25 Mississauga earned.
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(35);
    expect(split.get(MISSISSAUGA)).toBe(25);
  });

  it('AND THE COMPANY TOTAL IS UNCHANGED — this redistributes, it does not create', () => {
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    const sum = [...split.values()].reduce((a, b) => a + b, 0);
    expect(sum).toBe(s.totalFees);
    expect(sum).toBe(settlementFeeIncome([s]));
  });

  it('a store-scoped figure is that store and nothing else', () => {
    expect(settlementFeeIncomeFor([s], { storeId: MISSISSAUGA, defaultLocationId: BRAMPTON }, index(ds))).toBe(25);
    expect(settlementFeeIncomeFor([s], { storeId: BRAMPTON, defaultLocationId: BRAMPTON }, index(ds))).toBe(35);
  });

  it('WITH NO STORE IT IS THE OLD FUNCTION, exactly', () => {
    // The combined books must run the arithmetic they always ran.
    expect(settlementFeeIncomeFor([s], undefined, index(ds))).toBe(settlementFeeIncome([s]));
    expect(settlementFeeIncomeFor([s], undefined, new Map())).toBe(60);
  });
});

describe('the fee that was actually charged, not the one on the drop-off', () => {
  const ds = [
    dropOff({ id: 'a', locationId: BRAMPTON, dropOffFee: 20 }),
    dropOff({ id: 'b', locationId: MISSISSAUGA, dropOffFee: 25 }),
  ];

  it('USES THE ADJUSTED LINE FEE and still sums to totalFees', () => {
    // The review screen knocked Mississauga's $25 down to $18.50.
    const s = settlement({
      id: 's2', dropOffIds: ['a', 'b'], totalFees: 38.5,
      lineAdjustments: [{ dropOffId: 'b', originalFee: 25, adjustedFee: 18.5 }],
    });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(20);
    expect(split.get(MISSISSAUGA)).toBe(18.5);
    expect([...split.values()].reduce((a, b) => a + b, 0)).toBe(38.5);
  });

  it('A FEE ADJUSTED TO ZERO IS ZERO, not a rounding crumb', () => {
    const s = settlement({
      id: 's3', dropOffIds: ['a', 'b'], totalFees: 20,
      lineAdjustments: [{ dropOffId: 'b', originalFee: 25, adjustedFee: 0 }],
    });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(20);
    // Not 0, not 0.01 — absent, because nothing was earned there.
    expect(split.get(MISSISSAUGA)).toBeUndefined();
    expect(settlementFeeIncomeFor([s], { storeId: MISSISSAUGA, defaultLocationId: BRAMPTON }, index(ds))).toBe(0);
  });

  it('reads one line fee the same way everywhere', () => {
    const s = settlement({
      id: 's4', dropOffIds: ['a'], totalFees: 7.25,
      lineAdjustments: [{ dropOffId: 'a', originalFee: 20, adjustedFee: 7.25 }],
    });
    expect(settledLineFee(s, 'a', ds[0])).toBe(7.25);
    expect(settledLineFee(s, 'b', ds[1])).toBe(25);          // untouched line
    expect(settledLineFee(s, 'gone', undefined)).toBe(0);
  });
});

describe('the parts always sum to the whole', () => {
  const ds = [
    dropOff({ id: 'a', locationId: BRAMPTON, dropOffFee: 33.33 }),
    dropOff({ id: 'b', locationId: MISSISSAUGA, dropOffFee: 33.33 }),
    dropOff({ id: 'c', locationId: MISSISSAUGA, dropOffFee: 33.34 }),
  ];

  it('to the cent, on figures that do not divide', () => {
    const s = settlement({ id: 's5', dropOffIds: ['a', 'b', 'c'], totalFees: 100 });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(33.33);
    expect(split.get(MISSISSAUGA)).toBe(66.67);
    expect([...split.values()].reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('EVEN WHEN A REFERENCED DROP-OFF IS NOT LOADED', () => {
    // Its share cannot be attributed, so it stays where all of it used to go:
    // the collecting store. Nothing goes missing, which is the failure mode
    // that actually matters in a P&L.
    const s = settlement({ id: 's6', dropOffIds: ['a', 'gone'], totalFees: 53.33 });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(53.33);
    expect([...split.values()].reduce((a, b) => a + b, 0)).toBe(53.33);
  });

  it('and when a legacy total does not match its lines', () => {
    // Pre-rework records were not written from these lines at all.
    const s = settlement({ id: 's7', model: undefined, dropOffIds: ['b'], totalFees: 40 });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(MISSISSAUGA)).toBe(33.33);
    expect(split.get(BRAMPTON)).toBe(6.67);                  // the residual
    expect([...split.values()].reduce((a, b) => a + b, 0)).toBe(40);
  });
});

describe('a drop-off with no location', () => {
  it('READS AS THE DEFAULT STORE, the same convention as everywhere else', () => {
    const ds = [dropOff({ id: 'a' }), dropOff({ id: 'b', locationId: MISSISSAUGA })];
    const s = settlement({ id: 's8', dropOffIds: ['a', 'b'], totalFees: 40 });
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect(split.get(BRAMPTON)).toBe(20);
    expect(split.get(MISSISSAUGA)).toBe(20);
  });
});

describe('a shop that never split into two', () => {
  const ds = [dropOff({ id: 'a' }), dropOff({ id: 'b' }), dropOff({ id: 'c' })];
  const s = settlement({ id: 's9', locationId: undefined, dropOffIds: ['a', 'b', 'c'], totalFees: 60 });

  it('BEHAVES EXACTLY AS IT DID — one store, everything on it', () => {
    const split = settlementFeeByStore(s, index(ds), BRAMPTON);
    expect([...split.entries()]).toEqual([[BRAMPTON, 60]]);
    expect(settlementFeeIncomeFor([s], { storeId: BRAMPTON, defaultLocationId: BRAMPTON }, index(ds)))
      .toBe(settlementFeeIncome([s]));
  });

  it('and creates no position between stores that do not exist', () => {
    expect(settlementInterStoreMoves(s, index(ds), BRAMPTON)).toEqual([]);
    expect(interStorePositions([s], index(ds), BRAMPTON)).toEqual([]);
  });
});

describe('fee income across many settlements', () => {
  it('sums per store, and the stores sum to the company', () => {
    const ds = [
      dropOff({ id: 'a', locationId: BRAMPTON, dropOffFee: 20 }),
      dropOff({ id: 'b', locationId: MISSISSAUGA, dropOffFee: 25 }),
      dropOff({ id: 'c', locationId: MISSISSAUGA, dropOffFee: 10 }),
    ];
    const list = [
      settlement({ id: 's1', dropOffIds: ['a', 'b'], totalFees: 45 }),
      settlement({ id: 's2', dropOffIds: ['c'], totalFees: 10, locationId: MISSISSAUGA }),
    ];
    const by = settlementFeeIncomeByStore(list, index(ds), BRAMPTON);
    expect(by.get(BRAMPTON)).toBe(20);
    expect(by.get(MISSISSAUGA)).toBe(35);
    expect([...by.values()].reduce((a, b) => a + b, 0)).toBe(settlementFeeIncome(list));
  });
});

/* ===================================================================== *
 * THE CASH IS IN THE WRONG DRAWER
 * ===================================================================== */

describe('what a mixed settlement does to the two tills', () => {
  const ds = [
    dropOff({ id: 'a', locationId: BRAMPTON, purchasePrice: 300, paidBy: 'store' }),
    dropOff({ id: 'b', locationId: MISSISSAUGA, purchasePrice: 200, paidBy: 'store' }),
    dropOff({ id: 'c', locationId: MISSISSAUGA, purchasePrice: 150, paidBy: 'store' }),
  ];
  const s = settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a', 'b', 'c'], totalFees: 60 });

  it('BRAMPTON NOW HOLDS WHAT MISSISSAUGA ADVANCED', () => {
    // Mississauga's till paid out 200 + 150 and Brampton's took it all back.
    expect(settlementInterStoreMoves(s, index(ds), BRAMPTON))
      .toEqual([{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 350 }]);
  });

  it('the principal only — the fee is income and is attributed separately', () => {
    const moved = settlementInterStoreMoves(s, index(ds), BRAMPTON)[0].amount;
    expect(moved).toBe(350);
    expect(moved).not.toBe(350 + 25);
  });

  it('A DEVICE THE STORE DID NOT FUND CREATES NO POSITION', () => {
    // 'runner' is the buyer's own money and 'personal' is the owner's; neither
    // emptied a till at acceptance, so neither shop is out of pocket.
    const unfunded = [
      dropOff({ id: 'x', locationId: MISSISSAUGA, purchasePrice: 400, paidBy: 'runner' }),
      dropOff({ id: 'y', locationId: MISSISSAUGA, purchasePrice: 400, paidBy: 'personal' }),
    ];
    const mixed = settlement({ id: 's2', locationId: BRAMPTON, dropOffIds: ['x', 'y'], totalFees: 40 });
    expect(settlementInterStoreMoves(mixed, index(unfunded), BRAMPTON)).toEqual([]);
  });

  it('nor does a device dropped and settled at the same store', () => {
    const home = settlement({ id: 's3', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 20 });
    expect(settlementInterStoreMoves(home, index(ds), BRAMPTON)).toEqual([]);
  });

  it('and an untagged drop-off is the default store, so it matches it', () => {
    const legacy = [dropOff({ id: 'z', purchasePrice: 100, paidBy: 'store' })];
    const atDefault = settlement({ id: 's4', locationId: BRAMPTON, dropOffIds: ['z'], totalFees: 10 });
    expect(settlementInterStoreMoves(atDefault, index(legacy), BRAMPTON)).toEqual([]);
  });
});

describe('the position across a whole history', () => {
  const ds = [
    dropOff({ id: 'a', locationId: MISSISSAUGA, purchasePrice: 500, paidBy: 'store' }),
    dropOff({ id: 'b', locationId: BRAMPTON, purchasePrice: 200, paidBy: 'store' }),
  ];

  it('NETS THE TWO DIRECTIONS — one number, one journey', () => {
    const list = [
      settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 50 }),
      settlement({ id: 's2', locationId: MISSISSAUGA, dropOffIds: ['b'], totalFees: 20 }),
    ];
    expect(interStorePositions(list, index(ds), BRAMPTON))
      .toEqual([{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 300 }]);
  });

  it('and says nothing when they cancel exactly', () => {
    const even = [
      dropOff({ id: 'a', locationId: MISSISSAUGA, purchasePrice: 200, paidBy: 'store' }),
      dropOff({ id: 'b', locationId: BRAMPTON, purchasePrice: 200, paidBy: 'store' }),
    ];
    const list = [
      settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 0 }),
      settlement({ id: 's2', locationId: MISSISSAUGA, dropOffIds: ['b'], totalFees: 0 }),
    ];
    expect(interStorePositions(list, index(even), BRAMPTON)).toEqual([]);
  });

  it('A HANDOVER REDUCES IT, and settling it fully clears it', () => {
    const list = [settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 50 })];
    expect(interStorePositions(list, index(ds), BRAMPTON, [
      { fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 200 },
    ])).toEqual([{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 300 }]);

    expect(interStorePositions(list, index(ds), BRAMPTON, [
      { fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 500 },
    ])).toEqual([]);
  });

  it('a handover the wrong way round increases it, rather than silently helping', () => {
    const list = [settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 50 })];
    expect(interStorePositions(list, index(ds), BRAMPTON, [
      { fromLocationId: MISSISSAUGA, toLocationId: BRAMPTON, amount: 100 },
    ])).toEqual([{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 600 }]);
  });

  it('says it in the owner\\u2019s own words', () => {
    const list = [settlement({ id: 's1', locationId: BRAMPTON, dropOffIds: ['a'], totalFees: 50 })];
    const [p] = interStorePositions(list, index(ds), BRAMPTON);
    const name = (id: string) => (id === BRAMPTON ? 'Brampton' : 'Mississauga');
    expect(interStorePositionLabel(p, name, n => `$${n.toFixed(2)}`))
      .toBe('Brampton holds $500.00 belonging to Mississauga');
  });
});

describe('recording a handover is guarded', () => {
  const outstanding = [{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 350 }];

  it('ACCEPTS WHAT THE RECORDS SUPPORT', () => {
    expect(interStoreTransferProblem(
      { fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 350 }, outstanding)).toBeNull();
    expect(interStoreTransferProblem(
      { fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 100 }, outstanding)).toBeNull();
  });

  it('REFUSES MORE THAN IS OWED — cash that matches no position is cash missing', () => {
    expect(interStoreTransferProblem(
      { fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 351 }, outstanding))
      .toMatch(/more than is owed/);
  });

  it('refuses a direction nothing is owed in', () => {
    expect(interStoreTransferProblem(
      { fromLocationId: MISSISSAUGA, toLocationId: BRAMPTON, amount: 10 }, outstanding))
      .toMatch(/Nothing is owed/);
  });

  it('refuses the nonsense cases', () => {
    expect(interStoreTransferProblem({ fromLocationId: BRAMPTON, toLocationId: BRAMPTON, amount: 10 }, outstanding))
      .toMatch(/itself/);
    expect(interStoreTransferProblem({ fromLocationId: BRAMPTON, toLocationId: MISSISSAUGA, amount: 0 }, outstanding))
      .toMatch(/Enter an amount/);
    expect(interStoreTransferProblem({ fromLocationId: '', toLocationId: MISSISSAUGA, amount: 10 }, outstanding))
      .toMatch(/both stores/);
  });
});
