import { describe, it, expect } from 'vitest';
import { ViewState } from '../types';
import { TECH_SCREENS, TechScreen, techScreenFor } from './techShell';
import { can } from '../services/rbac';

/**
 * A TECHNICIAN CAN REACH PC BUILDS, AND NOTHING ELSE.
 *
 * PR #211 granted technicians 'builds.manage'. It changed nothing in practice:
 * the technician shell is a separate app, hard-wired to the repairs view with
 * no navigation of any kind, so the permission was unreachable.
 *
 * This is the clamp that replaced the hard-wiring. It is a whitelist, which is
 * the property worth testing: a view added next year is unreachable here
 * without somebody choosing to add it.
 */

/**
 * Every view in the app, so "no other route" is asserted exhaustively.
 *
 * Built from a Record keyed by ViewState so the COMPILER enforces it stays
 * complete: adding a view to the union without adding it here fails the
 * typecheck, rather than silently shrinking what this file covers.
 */
const ALL_VIEWS = Object.keys({
  dashboard: 1, analytics: 1, reports: 1, entry: 1, edit: 1, grid: 1, notes: 1,
  ai: 1, pos: 1, quickpurchase: 1, dropoff: 1, repairs: 1, customers: 1,
  users: 1, audit: 1, settings: 1, timeclock: 1, closeout: 1, layaways: 1,
  pcbuilds: 1, receipts: 1, offers: 1,
} satisfies Record<ViewState, 1>) as ViewState[];

describe('the technician shell has exactly two screens', () => {
  it('is a whitelist of two, and that is the whole list', () => {
    expect(TECH_SCREENS).toEqual(['repairs', 'pcbuilds']);
  });

  it('repairs is the default, unchanged', () => {
    expect(techScreenFor(undefined, true, true)).toBe('repairs');
    expect(techScreenFor('repairs', true, true)).toBe('repairs');
  });

  it('PC BUILDS IS REACHABLE — the whole point of the change', () => {
    expect(techScreenFor('pcbuilds', true, true)).toBe('pcbuilds');
  });

  it('NO OTHER VIEW IS REACHABLE, by any route', () => {
    // Inventory, Reports, Customers, Settings and everything else — including
    // anything a URL could carry, since this is the only way in.
    const reachable = ALL_VIEWS.filter(v => techScreenFor(v, true, true) === v);
    expect(reachable).toEqual(['repairs', 'pcbuilds']);

    // Named explicitly, because these are the ones the owner asked about.
    // 'receipts' among them: a technician holds no expense permission at all,
    // and a receipt is a financial record (domain/receipt.ts's canUseReceipts).
    for (const v of ['grid', 'reports', 'customers', 'settings', 'analytics', 'pos', 'users', 'audit', 'receipts'] as ViewState[]) {
      expect({ v, lands: techScreenFor(v, true, true) }).toEqual({ v, lands: 'repairs' });
    }
  });

  it('a view added next year is unreachable until somebody adds it here', () => {
    expect(techScreenFor('some-future-view' as ViewState, true, true)).toBe('repairs');
    expect(techScreenFor('' as ViewState, true, true)).toBe('repairs');
  });
});

describe('the builds screen needs the permission', () => {
  it('without builds.manage it cannot be resolved to at all', () => {
    // Not merely hidden: there is no state in which it renders.
    expect(techScreenFor('pcbuilds', false, true)).toBe('repairs');
    for (const v of ALL_VIEWS) {
      expect({ v, lands: techScreenFor(v, false, true) }).toEqual({ v, lands: 'repairs' });
    }
  });

  it('so revoking it while that screen is open falls back on the next render', () => {
    const open: TechScreen = 'pcbuilds';
    expect(techScreenFor(open, true, true)).toBe('pcbuilds');
    expect(techScreenFor(open, false, true)).toBe('repairs');
  });

  it('and a technician is the role that holds it', () => {
    expect(can('technician', 'builds.manage')).toBe(true);
    expect(can('kiosk', 'builds.manage')).toBe(false);
  });
});

describe('the builds screen also needs the STORE to build PCs', () => {
  /**
   * Stage 9. "PC building happens at Brampton. Mississauga should not see the
   * tab at all." A SECOND, INDEPENDENT condition — the two are ANDed, so
   * neither one alone is enough and neither replaces the other.
   */
  it('with the permission but not at this store, it cannot be resolved to', () => {
    expect(techScreenFor('pcbuilds', true, false)).toBe('repairs');
    for (const v of ALL_VIEWS) {
      expect({ v, lands: techScreenFor(v, true, false) }).toEqual({ v, lands: 'repairs' });
    }
  });

  it('BOTH conditions are required, and neither substitutes for the other', () => {
    expect(techScreenFor('pcbuilds', true, true)).toBe('pcbuilds');
    expect(techScreenFor('pcbuilds', true, false)).toBe('repairs');
    expect(techScreenFor('pcbuilds', false, true)).toBe('repairs');
    expect(techScreenFor('pcbuilds', false, false)).toBe('repairs');
  });

  it('SWITCHING TO A STORE THAT DOES NOT BUILD falls back on the next render', () => {
    // The case the owner will actually hit: on the builds screen at Brampton,
    // picks Mississauga. This runs on every render, so the screen changes
    // under them rather than erroring — and a technician's shell has no other
    // screen to offer and no room to explain, so falling back IS the answer.
    const open: TechScreen = 'pcbuilds';
    expect(techScreenFor(open, true, true)).toBe('pcbuilds');
    expect(techScreenFor(open, true, false)).toBe('repairs');
  });
});
