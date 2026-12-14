import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails, assertSucceeds, initializeTestEnvironment, RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { Role } from '../types';

/**
 * SHOPIFY ORDER IMPORT — three collections, three different answers.
 *
 *  1. `shopifyOrderAlerts` — a website order with nothing left on the shelf.
 *     EVERY active member reads it, because the person who can actually
 *     substitute a unit is whoever is standing in the shop; an alert only
 *     the owner can see is an alert nobody acts on before the customer
 *     emails. The one client write is marking it resolved, so update is open
 *     to staff while CREATE and DELETE are closed to everybody: the alert is
 *     a statement of fact made by a verified webhook, and nobody at a till
 *     gets to invent one or make one disappear.
 *
 *  2. `shopifyVariants` — Shopify's own ids. Written by the Admin SDK, which
 *     bypasses rules; nothing in the app reads it.
 *
 *  3. `shopifyWebhooks` — the delivery ledger that stops an order being
 *     processed twice. THE ONE WORTH BEING STRICT ABOUT: a client that could
 *     delete a ledger entry could make Shopify's next retry reserve a second
 *     handset for an order that already has one.
 *
 * Run with `npm run test:rules` (needs the Firestore emulator).
 */

const PROJECT_ID = 'ftt-dashboard-shopify-orders-rules-test';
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

const ALERT = {
  id: 'shopify-unfulfillable-5550001-991',
  orderId: '5550001', orderName: '#1042', description: 'iPhone 13',
  sku: 'FTT-APPLE-IPHONE-13-128GB-MIDNIGHT-GOOD',
  shortBy: 1, quantity: 1, createdAt: 1,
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
    await setDoc(doc(db, 'user_data', WS, 'shopifyOrderAlerts', ALERT.id), ALERT);
    await setDoc(doc(db, 'user_data', WS, 'shopifyVariants', '44551122'), {
      variantId: '44551122', groupKey: 'apple|iphone 13|128gb|midnight|good',
    });
    await setDoc(doc(db, 'user_data', WS, 'shopifyWebhooks', 'delivery-1'), {
      id: 'delivery-1', topic: 'orders/create', orderId: '5550001', outcome: 'ok',
    });
  });
});

const as = (uid: string) => testEnv.authenticatedContext(uid).firestore();
const anon = () => testEnv.unauthenticatedContext().firestore();
const alertDoc = (uid: string, id = ALERT.id) =>
  doc(as(uid), 'user_data', WS, 'shopifyOrderAlerts', id);

/* ======================================================================== *
 * ALERTS — read wide, write narrow
 * ======================================================================== */

describe('reading an unfulfillable-order alert', () => {
  for (const uid of [WS, 'manager-uid', 'employee-uid', 'tech-uid']) {
    it(`${uid} may read it — whoever is in the shop can act on it`, async () => {
      await assertSucceeds(getDoc(alertDoc(uid)));
    });
  }

  it('the KIOSK device may not — it reads nothing but the punch roster', async () => {
    await assertFails(getDoc(alertDoc('kiosk-uid')));
  });

  it('another workspace may not, and nor may an anonymous caller', async () => {
    await assertFails(getDoc(alertDoc('other-owner')));
    await assertFails(getDoc(doc(anon(), 'user_data', WS, 'shopifyOrderAlerts', ALERT.id)));
  });
});

describe('clearing an alert', () => {
  it('an owner, a manager and an employee may mark one resolved', async () => {
    for (const uid of [WS, 'manager-uid', 'employee-uid']) {
      await assertSucceeds(updateDoc(alertDoc(uid), { resolvedAt: Date.now() }));
    }
  });

  it('a technician may not — they read the shop, they do not run the sales floor', async () => {
    await assertFails(updateDoc(alertDoc('tech-uid'), { resolvedAt: Date.now() }));
  });

  it('NOBODY may invent an alert, not even the owner', async () => {
    // It is a statement of fact made by a signature-verified webhook. A
    // client-writable one would be a channel for anybody at a till to claim
    // an order could not be filled.
    await assertFails(setDoc(alertDoc(WS, 'made-up'), { ...ALERT, id: 'made-up' }));
  });

  it('and NOBODY may delete one — resolving is the only way it goes quiet', async () => {
    await assertFails(deleteDoc(alertDoc(WS)));
    await assertFails(deleteDoc(alertDoc('manager-uid')));
  });
});

/* ======================================================================== *
 * THE SERVER-ONLY COLLECTIONS
 * ======================================================================== */

describe('the variant lookup is server-only', () => {
  it('no role reads it and no role writes it, owner included', async () => {
    for (const uid of [WS, 'manager-uid', 'employee-uid', 'tech-uid']) {
      const ref = doc(as(uid), 'user_data', WS, 'shopifyVariants', '44551122');
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { groupKey: 'anything' }));
    }
  });
});

describe('the webhook delivery ledger is server-only, and that is load-bearing', () => {
  it('no role may read, write or DELETE a ledger entry', async () => {
    // A deletable ledger entry means Shopify's next retry reserves a SECOND
    // handset for an order that already has one. The idempotency guarantee
    // is only as strong as this rule.
    for (const uid of [WS, 'manager-uid', 'employee-uid', 'tech-uid']) {
      const ref = doc(as(uid), 'user_data', WS, 'shopifyWebhooks', 'delivery-1');
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { outcome: 'tampered' }));
      await assertFails(deleteDoc(ref));
    }
  });
});

/* ======================================================================== *
 * THE UNITS THEMSELVES
 * ======================================================================== */

describe('the order fields on an inventory document', () => {
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'user_data', WS, 'inventory', 'd1'), {
        id: 'd1', kind: 'device', item: 'iPhone 13', deviceStatus: 'reserved',
        shopifyOrderId: '5550001', shopifyOrderName: '#1042',
      });
    });
  });

  it('staff can still edit a reserved unit — the allocation is a filter, not a lock', async () => {
    // Deliberate: if the webhook holds the wrong handset, somebody in the
    // shop has to be able to put it right without a deploy.
    await assertSucceeds(updateDoc(doc(as('employee-uid'), 'user_data', WS, 'inventory', 'd1'),
      { shopifyOrderId: '', shopifyOrderName: '', deviceStatus: 'ready' }));
  });

  it('a technician still cannot touch inventory at all', async () => {
    await assertFails(updateDoc(doc(as('tech-uid'), 'user_data', WS, 'inventory', 'd1'),
      { shopifyOrderId: '' }));
  });
});
