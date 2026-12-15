import { describe, it, expect } from 'vitest';
import { InventoryItem } from '../types';
import { brandModelOf, inferBrandModel } from './deviceName';
import fixtures from './deviceName.fixtures.json';

/**
 * READING A BRAND AND A MODEL OUT OF A NAME SOMEBODY TYPED AT A COUNTER.
 *
 * The cases live in deviceName.fixtures.json rather than here, because
 * functions/src/deviceName.test.ts reads the same file. The rules exist
 * twice — `functions/` cannot import from `domain/` — and one shared fixture
 * set is the only thing that keeps two copies honest.
 */

interface Case { name: string; expect: { brand: string; model: string } | null }
const cases = (fixtures as { cases: Case[] }).cases;
const groups = (fixtures as { groups: string[][] }).groups;

describe('inferBrandModel', () => {
  it.each(cases.map(c => [c.name, c.expect] as const))(
    'reads %j as %j',
    (name, want) => {
      expect(inferBrandModel(name)).toEqual(want);
    },
  );

  it('covers every brand the shop sells, and refuses the ones it does not', () => {
    // A guard on the fixture file itself: if somebody deletes the Samsung
    // cases, this fails rather than the suite quietly getting weaker.
    const brands = new Set(cases.map(c => c.expect?.brand).filter(Boolean));
    expect(brands).toEqual(new Set(['Apple', 'Samsung', 'Google']));
    expect(cases.filter(c => c.expect === null).length).toBeGreaterThanOrEqual(5);
  });
});

describe('names that must land on ONE product', () => {
  // THE FAILURE THAT MATTERS MOST. A shelf of identical handsets split into
  // a product each is the ungrouped listing the owner decided against — and
  // it is what you get if storage or colour survives into the model.
  it.each(groups.map(g => [g[0], g] as const))(
    '%s and its variants are one key',
    (_first, names) => {
      const keys = names.map(n => JSON.stringify(inferBrandModel(n)));
      expect(new Set(keys).size).toBe(1);
      expect(keys[0]).not.toBe('null');
    },
  );
});

describe('an unreadable name is null, never a guess', () => {
  it('does not invent a manufacturer', () => {
    // "Moto G" is a real phone the shop may well have. Inventing "Motorola"
    // would put a product on a public website under a manufacturer's name on
    // the strength of a regex.
    expect(inferBrandModel('Moto G')).toBeNull();
    expect(inferBrandModel('Xiaomi 13')).toBeNull();
  });

  it('and says nothing for a name that is only storage, colour or grade', () => {
    expect(inferBrandModel('128GB Blue')).toBeNull();
    expect(inferBrandModel('Good')).toBeNull();
    expect(inferBrandModel('Like New Black 256GB')).toBeNull();
  });

  it('or for something that is not a string at all', () => {
    for (const v of [undefined, null, 7, {}, []]) expect(inferBrandModel(v)).toBeNull();
  });
});

describe('brandModelOf — the stored fields always win', () => {
  const unit = (p: Partial<InventoryItem>) => p as InventoryItem;

  it('uses what somebody typed in, over what the name implies', () => {
    // Overriding them would be the code telling a member of staff they were
    // wrong about a phone they were holding.
    expect(brandModelOf(unit({ item: 'iPhone 15 Pro', brand: 'Apple', model: 'iPhone 15 Pro Max' })))
      .toEqual({ brand: 'Apple', model: 'iPhone 15 Pro Max' });
  });

  it('falls back to the name when BOTH fields are blank', () => {
    expect(brandModelOf(unit({ item: 'iPhone 15 Pro', brand: '', model: '' })))
      .toEqual({ brand: 'Apple', model: 'iPhone 15 Pro' });
  });

  it('and when only ONE is filled in — half a record is not an identity', () => {
    // A brand with no model is no more listable than neither, and pairing
    // one stored field with one guessed one produces keys that match nothing.
    expect(brandModelOf(unit({ item: 'Galaxy S24', brand: 'Samsung', model: '' })))
      .toEqual({ brand: 'Samsung', model: 'Galaxy S24' });
    expect(brandModelOf(unit({ item: 'Galaxy S24', brand: '', model: 'Galaxy S24' })))
      .toEqual({ brand: 'Samsung', model: 'Galaxy S24' });
  });

  it('is null when neither the fields nor the name say anything', () => {
    expect(brandModelOf(unit({ item: 'Moto G', brand: '', model: '' }))).toBeNull();
  });

  it('NEVER WRITES BACK — the caller gets a value, the record is untouched', () => {
    const record = unit({ item: 'iPhone 13', brand: '', model: '' });
    const before = JSON.stringify(record);
    brandModelOf(record);
    expect(JSON.stringify(record)).toBe(before);
  });
});
