import { describe, it, expect } from 'vitest';
import { taxAppliesForSale, taxableControlState, taxSummaryLabel } from './pos';

/**
 * THE TAXABLE CHECKBOX THAT LOOKED ACTIVE AND DID NOTHING.
 *
 * The owner added a device to a cash sale, saw Taxable ticked on the line, and
 * assumed tax was being charged. It was not: a cash sale with
 * `cashTaxStatus: 'none'` — the default, on the default payment method —
 * collects nothing whatever the lines say. They asked twice, which is the tell.
 *
 * THESE TESTS ARE ABOUT WHAT THE SCREEN SAYS, nothing else. `taxable` still
 * means "this item can be taxed", `taxAppliesForSale` is untouched, and the
 * first test below pins that: the same inputs still decide tax the same way.
 */

const cash = { paymentMethod: 'cash' as const, cashTaxStatus: 'none' as const, etransferTaxStatus: 'none' as const };

describe('nothing about WHETHER tax applies has changed', () => {
  it('taxAppliesForSale answers exactly as before', () => {
    expect(taxAppliesForSale('cash', 'none', 'none')).toBe(false);
    expect(taxAppliesForSale('cash', 'separate', 'none')).toBe(true);
    expect(taxAppliesForSale('cash', 'included', 'none')).toBe(true);
    expect(taxAppliesForSale('card', 'none', 'none')).toBe(true);
    expect(taxAppliesForSale('mixed', 'none', 'none')).toBe(true);
    expect(taxAppliesForSale('etransfer', 'none', 'none')).toBe(false);
    expect(taxAppliesForSale('etransfer', 'none', 'separate')).toBe(true);
    expect(taxAppliesForSale(undefined, 'none', 'none')).toBe(true);
  });
});

describe('the control says when it is inert', () => {
  it('ON A CASH SALE — the most common sale in the shop — it is marked', () => {
    const s = taxableControlState(cash);
    expect(s.applies).toBe(false);
    expect(s.suffix).toBe('no tax on this cash sale');
    expect(s.reason).toContain('collect no tax');
    // AND IT SAYS THE FLAG IS KEPT. Hiding a control does not discard its
    // value, and the owner needs to know that before they switch to card.
    expect(s.reason).toContain('still saved');
    expect(s.reason).toContain('switch to card');
  });

  it('on an e-transfer sale set to collect nothing, naming e-transfer not cash', () => {
    const s = taxableControlState({ paymentMethod: 'etransfer', cashTaxStatus: 'none', etransferTaxStatus: 'none' });
    expect(s.applies).toBe(false);
    expect(s.suffix).toBe('no tax on this e-transfer sale');
    expect(s.reason).toContain('e-transfer');
  });

  it('ON A CARD SALE it applies, and says nothing', () => {
    const s = taxableControlState({ paymentMethod: 'card', cashTaxStatus: 'none', etransferTaxStatus: 'none' });
    expect(s).toEqual({ applies: true, suffix: '', reason: '' });
  });

  it('on a cash sale that DOES charge tax it applies', () => {
    expect(taxableControlState({ ...cash, cashTaxStatus: 'separate' }).applies).toBe(true);
    expect(taxableControlState({ ...cash, cashTaxStatus: 'included' }).applies).toBe(true);
  });

  it('on an e-transfer sale that charges tax it applies', () => {
    expect(taxableControlState({ paymentMethod: 'etransfer', cashTaxStatus: 'none', etransferTaxStatus: 'separate' }).applies).toBe(true);
  });

  /**
   * MIXED IS THE AWKWARD ONE, and it agrees with the explainer text the mixed
   * branch already shows: with an untaxed cash half, the cash is a tax-free
   * payment toward the goods and whatever it does not cover IS taxed — so the
   * per-line flags decide the taxable base and the box genuinely matters.
   */
  it('on a MIXED sale the box matters, even with the cash half untaxed', () => {
    expect(taxableControlState({ paymentMethod: 'mixed', cashTaxStatus: 'none', etransferTaxStatus: 'none' }).applies).toBe(true);
    expect(taxableControlState({ paymentMethod: 'mixed', cashTaxStatus: 'separate', etransferTaxStatus: 'none' }).applies).toBe(true);
  });

  it('EXCEPT with a hand-typed Tax Collected, which wins outright', () => {
    const s = taxableControlState({ paymentMethod: 'mixed', cashTaxStatus: 'none', etransferTaxStatus: 'none', mixedTaxOverride: true });
    expect(s.applies).toBe(false);
    expect(s.suffix).toBe('not used — tax typed in');
    expect(s.reason).toContain('Clear that box');
  });

  it('an override on a non-mixed sale is irrelevant — only mixed reads that box', () => {
    expect(taxableControlState({ ...cash, mixedTaxOverride: true }).suffix).toBe('no tax on this cash sale');
    expect(taxableControlState({ paymentMethod: 'card', cashTaxStatus: 'none', etransferTaxStatus: 'none', mixedTaxOverride: true }).applies).toBe(true);
  });

  it('the suffix and the reason are always empty when it applies, and never when it does not', () => {
    const cases = [
      cash,
      { paymentMethod: 'card' as const, cashTaxStatus: 'none' as const, etransferTaxStatus: 'none' as const },
      { paymentMethod: 'mixed' as const, cashTaxStatus: 'none' as const, etransferTaxStatus: 'none' as const },
      { paymentMethod: 'mixed' as const, cashTaxStatus: 'none' as const, etransferTaxStatus: 'none' as const, mixedTaxOverride: true },
      { paymentMethod: 'etransfer' as const, cashTaxStatus: 'none' as const, etransferTaxStatus: 'none' as const },
    ];
    for (const c of cases) {
      const s = taxableControlState(c);
      expect({ c, empty: s.suffix === '' && s.reason === '' }).toEqual({ c, empty: s.applies });
    }
  });
});

describe('the summary line says WHY tax is zero', () => {
  it('"(none)" used to mean two different things — now it says which', () => {
    // A cash sale that charges no tax…
    expect(taxSummaryLabel({ ...cash, taxRate: 13, taxableBase: 400 }))
      .toBe('Tax (none — no tax on this cash sale)');
    // …is a different situation from a taxed sale with nothing taxable in it.
    expect(taxSummaryLabel({ paymentMethod: 'card', cashTaxStatus: 'none', etransferTaxStatus: 'none', taxRate: 13, taxableBase: 0 }))
      .toBe('Tax (none — nothing in the cart is taxable)');
  });

  it('names e-transfer where that is the reason', () => {
    expect(taxSummaryLabel({ paymentMethod: 'etransfer', cashTaxStatus: 'none', etransferTaxStatus: 'none', taxRate: 13, taxableBase: 400 }))
      .toBe('Tax (none — no tax on this e-transfer sale)');
  });

  it('an ordinary taxed sale reads exactly as it always did', () => {
    expect(taxSummaryLabel({ paymentMethod: 'card', cashTaxStatus: 'none', etransferTaxStatus: 'none', taxRate: 13, taxableBase: 400 }))
      .toBe('Tax (13%)');
  });

  it('the payment-method reason OUTRANKS the empty-cart one', () => {
    // On a cash sale with nothing taxable, the sale being untaxed is the fact
    // that would still be true once something taxable went in the cart.
    expect(taxSummaryLabel({ ...cash, taxRate: 13, taxableBase: 0 }))
      .toBe('Tax (none — no tax on this cash sale)');
  });
});
