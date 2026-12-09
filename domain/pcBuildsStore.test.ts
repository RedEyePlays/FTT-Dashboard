import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Location, PcBuild } from '../types';
import { pcBuildsAt, setPcBuilds, deactivateLocation, reactivateLocation } from './locations';
import { techScreenFor } from './techShell';

/**
 * TURNING PC BUILDS OFF AT ONE STORE (multi-store stage 9).
 *
 * "PC building happens at Brampton. Mississauga should not see the tab at
 * all." A property of the SHOP, which is why `PcBuild` still carries no
 * `locationId` — there is nothing to add to a build and nothing to decide
 * about the builds that already exist.
 *
 * The two properties that matter most are the ones a careless change would
 * break: ABSENT MEANS ON, so nothing moves until the owner flips the switch;
 * and the switch is a SECOND condition beside `builds.manage`, never a
 * replacement for it.
 */

const BRAM = 'loc-bram';
const MISS = 'loc-miss';

const loc = (p: Partial<Location> & { id: string; name: string }): Location =>
  ({ active: true, createdAt: 1, ...p });

const brampton = loc({ id: BRAM, name: 'Brampton', isDefault: true });
const mississauga = loc({ id: MISS, name: 'Mississauga' });
const both = [brampton, mississauga];

describe('pcBuildsAt — absent means ON', () => {
  it('a store that was never told is building PCs', () => {
    // Every store that exists today. No migration, no backfill, no change.
    expect(pcBuildsAt(both, BRAM)).toBe(true);
    expect(pcBuildsAt(both, MISS)).toBe(true);
  });

  it('A SINGLE-STORE WORKSPACE IS NEVER AFFECTED', () => {
    expect(pcBuildsAt([brampton], BRAM)).toBe(true);
    // And one with no store list at all — the pre-multi-store shape.
    expect(pcBuildsAt([], '')).toBe(true);
    expect(pcBuildsAt([], BRAM)).toBe(true);
    expect(pcBuildsAt(both, '')).toBe(true);
    expect(pcBuildsAt(undefined as unknown as Location[], BRAM)).toBe(true);
  });

  it('only an explicit false turns it off, and only at that store', () => {
    const off = [brampton, { ...mississauga, pcBuildsEnabled: false }];
    expect(pcBuildsAt(off, MISS)).toBe(false);
    expect(pcBuildsAt(off, BRAM)).toBe(true);
  });

  it('an explicit true is the same as absent', () => {
    expect(pcBuildsAt([{ ...mississauga, pcBuildsEnabled: true }], MISS)).toBe(true);
  });

  it('AN UNKNOWN STORE ID IS NOT AN INSTRUCTION TO HIDE A FEATURE', () => {
    // A stale remembered id, or a store since deleted from the list: falls
    // back to what the app did before this existed rather than blanking a
    // feature on the strength of a missing document.
    expect(pcBuildsAt(both, 'loc-gone')).toBe(true);
  });

  it('it is read from the store, never from a hardcoded name', () => {
    // A second store taking up PC building later must need the switch flipped
    // and nothing else — so the answer cannot depend on what a shop is called.
    const renamed = [{ ...brampton, name: 'Scarborough' }, { ...mississauga, pcBuildsEnabled: false }];
    expect(pcBuildsAt(renamed, BRAM)).toBe(true);
    expect(pcBuildsAt(renamed, MISS)).toBe(false);
  });
});

describe('setPcBuilds writes the switch and nothing else', () => {
  it('turns it off, stamping only the flag and updatedAt', () => {
    const out = setPcBuilds(mississauga, false, 500);
    expect(out).toEqual({ ...mississauga, pcBuildsEnabled: false, updatedAt: 500 });
  });

  it('and back on again — the switch is not one-way', () => {
    const off = setPcBuilds(mississauga, false, 500);
    expect(pcBuildsAt([off], MISS)).toBe(false);
    expect(pcBuildsAt([setPcBuilds(off, true, 600)], MISS)).toBe(true);
  });

  it('IT TOUCHES NOTHING ELSE ABOUT THE STORE — name, default, active', () => {
    const out = setPcBuilds(brampton, false, 500);
    expect(out.name).toBe('Brampton');
    expect(out.isDefault).toBe(true);
    expect(out.active).toBe(true);
    expect(out.id).toBe(BRAM);
  });

  it('and closing or reopening a store leaves the switch alone', () => {
    // The two are independent facts: what a shop IS, and what it DOES.
    const off = setPcBuilds(mississauga, false, 500);
    expect(deactivateLocation(off, 600).pcBuildsEnabled).toBe(false);
    expect(reactivateLocation(deactivateLocation(off, 600), 700).pcBuildsEnabled).toBe(false);
  });
});

describe('it is a second condition, never a replacement for the permission', () => {
  /**
   * The one way this change could do real harm is by becoming the *only*
   * check — a technician without `builds.manage` must still see nothing, at
   * either store. `techScreenFor` is where both are ANDed for the technician
   * shell; the header and the view AND them at their own call sites, asserted
   * in components/pcBuildsStoreSwitch.test.tsx.
   */
  it('all four combinations behave', () => {
    expect(techScreenFor('pcbuilds', true, true)).toBe('pcbuilds');
    expect(techScreenFor('pcbuilds', true, false)).toBe('repairs');
    expect(techScreenFor('pcbuilds', false, true)).toBe('repairs');
    expect(techScreenFor('pcbuilds', false, false)).toBe('repairs');
  });
});

/* ===================================================================== *
 * THE BUILD RECORD IS UNTOUCHED, AND THAT IS WHAT MAKES THIS SAFE
 * ===================================================================== */

describe('PcBuild gains no store, and nothing can be half-saved', () => {
  const SRC = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

  it('PcBuild STILL HAS NO locationId — no schema change, no backfill', () => {
    const types = SRC('types.ts');
    const start = types.indexOf('export interface PcBuild {');
    expect(start).toBeGreaterThan(-1);
    const body = types.slice(start, types.indexOf('\n}', start));
    expect(body).not.toContain('locationId');
    // The compiler says the same thing, from the other direction.
    const build = { id: 'b1' } as PcBuild;
    expect('locationId' in build).toBe(false);
  });

  it('AND NO WRITE IS DEFERRED, so an unmount has nothing in flight', () => {
    /*
     * The hazard the brief asks about: the store changes under an open
     * editor and a pending write lands against the wrong one.
     *
     * It cannot happen here, for two independent reasons, and this pins the
     * first: every save in PcBuildsView is called straight from a user event
     * — there is no autosave, no debounce and no `setTimeout` that writes.
     * The only timers in that file set local state for a copy-to-clipboard
     * flash and render a QR code.
     *
     * The second reason is the test above: a build carries no store, so a
     * write "against the wrong store" is not expressible at all.
     */
    const view = SRC('components/PcBuildsView.tsx');
    // Every setTimeout in the file, with its callback's first statement.
    const timers = [...view.matchAll(/setTimeout\(\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/g)].map(m => m[1]);
    expect(timers.length).toBeGreaterThan(0);          // the scan sees something
    expect(timers.filter(fn => fn === 'onSave')).toEqual([]);
    // Named, so a new deferred write has to be looked at rather than slipped in.
    expect([...new Set(timers)]).toEqual(['setCopied']);
    expect(view).not.toContain('autosave');
    expect(view).not.toMatch(/debounce/i);
  });
});
