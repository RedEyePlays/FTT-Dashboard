import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails, assertSucceeds, initializeTestEnvironment, RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { Role } from '../types';

/**
 * CASH CARRIED FROM ONE STORE TO THE OTHER (domain/interStore.ts).
 *
 * The POSITION between the shops is derived from the settlements every time
 * it is read, so there is nothing to protect there. THIS record is the one
 * thing that cannot be derived: somebody physically took notes out of one
 * drawer and put them in another.
 *
 * Which is why it is written more narrowly than almost anything else in these
 * rules — owner only, where a settlement is any staff member:
 *
 *  1. A TRANSFER THAT MATCHES NO POSITION IS INDISTINGUISHABLE FROM CASH
 *     GOING MISSING. The amount is not checked by a POS flow or a receipt;
 *     the record simply asserts that money moved. The person who carries it
 *     between the shops is the owner.
 *
 *  2. DELETE IS REFUSED OUTRIGHT, which nothing else in this file does.
 *     Correcting a handover means recording the opposite one, so the trail
 *     keeps both halves — a deleted transfer makes a settled position look
 *     unsettled for ever, with nothing saying why.
 *
 * Run with `npm run test:rules` (needs the Firestore emulator).
 */

const PROJECT_ID = 'ftt-dashboard-interstore-rules-test';
const WS = 'owner-uid';

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(async () => { await testEnv?.cleanup(); });

const ROLES: [string, Role][] = [
  [WS, 'owner'], ['manager-uid', 'manager'], ['employee-uid', 'employee'],
  ['tech-uid', 'technician'], ['kiosk-uid', 'kiosk'],
];

const TRANSFER = {
  id: 't1', date: '2026-12-18', fromLocationId: 'loc-bram', toLocationId: 'loc-missy',
  amount: 350, note: 'carried over Friday', recordedBy: WS, recordedAt: 1,
};

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [uid, role] of ROLES) {
      await setDoc(doc(db, 'users', uid), {
        id: uid, email: `${role}@shop.test`, role, workspaceId: WS, disabled: false,
      });
    }
    await setDoc(doc(db, 'users', 'other-owner'), {
      id: 'other-owner', email: 'other@shop.test', role: 'owner', workspaceId: 'other-ws', disabled: false,
    });
    await setDoc(doc(db, 'users', 'ex-owner'), {
      id: 'ex-owner', email: 'ex@shop.test', role: 'owner', workspaceId: WS, disabled: true,
    });
    await setDoc(doc(db, 'user_data', WS, 'interStoreTransfers', 't1'), TRANSFER);
  });
});

const as = (uid: string) => testEnv.authenticatedContext(uid).firestore();
const anon = () => testEnv.unauthenticatedContext().firestore();
const tDoc = (uid: string, id = 't1') => doc(as(uid), 'user_data', WS, 'interStoreTransfers', id);

describe('reading a handover', () => {
  for (const uid of [WS, 'manager-uid', 'employee-uid', 'tech-uid']) {
    it(`${uid} may read it — a till's float is everyone's problem`, async () => {
      await assertSucceeds(getDoc(tDoc(uid)));
    });
  }

  it('the KIOSK device may not — it reads nothing but the punch roster', async () => {
    await assertFails(getDoc(tDoc('kiosk-uid')));
  });

  it('another workspace may not, and nor may an anonymous caller', async () => {
    await assertFails(getDoc(tDoc('other-owner')));
    await assertFails(getDoc(doc(anon(), 'user_data', WS, 'interStoreTransfers', 't1')));
  });

  it('a disabled owner may not', async () => {
    await assertFails(getDoc(tDoc('ex-owner')));
  });
});

describe('recording one', () => {
  it('THE OWNER MAY — the owner is who carries the cash', async () => {
    await assertSucceeds(setDoc(tDoc(WS, 't2'), { ...TRANSFER, id: 't2' }));
  });

  it('A MANAGER MAY NOT, though a manager may record a settlement', async () => {
    // Deliberately stricter than settlements: this record asserts that money
    // moved between two tills with no POS flow behind it.
    await assertFails(setDoc(tDoc('manager-uid', 't2'), { ...TRANSFER, id: 't2' }));
  });

  for (const uid of ['employee-uid', 'tech-uid', 'kiosk-uid']) {
    it(`nor may ${uid}`, async () => {
      await assertFails(setDoc(tDoc(uid, 't2'), { ...TRANSFER, id: 't2' }));
    });
  }

  it('nor may another workspace, or an anonymous caller', async () => {
    await assertFails(setDoc(tDoc('other-owner', 't2'), { ...TRANSFER, id: 't2' }));
    await assertFails(setDoc(doc(anon(), 'user_data', WS, 'interStoreTransfers', 't2'), TRANSFER));
  });

  it('nor may a disabled owner', async () => {
    await assertFails(setDoc(tDoc('ex-owner', 't2'), { ...TRANSFER, id: 't2' }));
  });
});

describe('changing one', () => {
  it('the owner may correct a note', async () => {
    await assertSucceeds(updateDoc(tDoc(WS), { note: 'carried Saturday, not Friday' }));
  });

  it('a manager may not', async () => {
    await assertFails(updateDoc(tDoc('manager-uid'), { amount: 10 }));
  });
});

describe('deleting one', () => {
  it('NOBODY MAY, THE OWNER INCLUDED', async () => {
    // The correction for a handover is the opposite handover, so the trail
    // keeps both halves. A deleted one makes a settled position look
    // unsettled for ever, with nothing on the record saying why.
    await assertFails(deleteDoc(tDoc(WS)));
    await assertFails(deleteDoc(tDoc('manager-uid')));
  });

  it('and the record is still there afterwards', async () => {
    await assertFails(deleteDoc(tDoc(WS)));
    const snap = await getDoc(tDoc(WS));
    expect(snap.exists()).toBe(true);
    expect(snap.data()?.amount).toBe(350);
  });
});
