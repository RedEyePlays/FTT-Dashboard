import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails, assertSucceeds, initializeTestEnvironment, RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { setDoc, doc, deleteDoc } from 'firebase/firestore';

/**
 * Regression test for the timeEntries ownership hole: the old rule granted
 * create/update to `isStaffOf(ws)` (owner/manager/EMPLOYEE, no ownership
 * check at all) OR a technician writing their own entry. An employee could
 * write ANY coworker's timeEntry directly — backdate/extend their own hours,
 * or alter someone else's — backwards from every other trust boundary in
 * this file, where technician is the MORE restricted role.
 *
 * Run with `npm run test:rules` (spins up the Firestore emulator via
 * `firebase emulators:exec` — not part of the default `npm test`, see
 * rules-tests/vitest.config.ts).
 */

const PROJECT_ID = 'ftt-dashboard-timeentries-rules-test';
const WORKSPACE = 'owner-uid';

let testEnv: RulesTestEnvironment;
// Fixed per-run timestamps, reused for both seeding and later update payloads
// — self-service updates spread `...open` in the real app (App.tsx), so
// clockIn/createdAt never actually change value on a legitimate clock-out/
// break update. Calling Date.now() again at update time would drift by a
// few ms and spuriously trip the "only clockOut/breaks/userEmail changed"
// check below — a test artifact, not a rules bug.
let employeeClockIn = 0;
let employeeCreatedAt = 0;
// Same reason, for the missed-clock-out fixture: a manager correction spreads
// the entry in the real app (App.tsx's correctClockOut), so `clockIn` never
// changes value. Calling Date.now() again at update time would drift by a few
// ms and now trips the owner-only `clockIn` condition in firestore.rules —
// a test artifact, not a rules bug.
let employeeMissedClockIn = 0;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', WORKSPACE), { id: WORKSPACE, email: 'owner@shop.test', role: 'owner', workspaceId: WORKSPACE, disabled: false });
    await setDoc(doc(db, 'users', 'manager-uid'), { id: 'manager-uid', email: 'manager@shop.test', role: 'manager', workspaceId: WORKSPACE, disabled: false });
    await setDoc(doc(db, 'users', 'employee-uid'), { id: 'employee-uid', email: 'employee@shop.test', role: 'employee', workspaceId: WORKSPACE, disabled: false });
    await setDoc(doc(db, 'users', 'coworker-uid'), { id: 'coworker-uid', email: 'coworker@shop.test', role: 'employee', workspaceId: WORKSPACE, disabled: false });
    await setDoc(doc(db, 'users', 'tech-uid'), { id: 'tech-uid', email: 'tech@shop.test', role: 'technician', workspaceId: WORKSPACE, disabled: false });

    // A pre-existing open shift for the coworker, and one for the employee
    // themselves, used by the update-path tests below.
    await setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'coworker-open'),
      { id: 'coworker-open', userId: 'coworker-uid', userEmail: 'coworker@shop.test', clockIn: Date.now() - 3600_000, breaks: [], createdAt: Date.now() - 3600_000 });
    employeeClockIn = Date.now() - 3600_000;
    employeeCreatedAt = employeeClockIn;
    await setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
      { id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt });
    // An employee entry with a missed clock-out, for the manager-correction test.
    employeeMissedClockIn = Date.now() - 26 * 3600_000;
    await setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-missed'),
      { id: 'employee-missed', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeMissedClockIn, breaks: [], createdAt: employeeMissedClockIn });
  });
});

const asManager = () => testEnv.authenticatedContext('manager-uid').firestore();
const asOwner = () => testEnv.authenticatedContext(WORKSPACE).firestore();
const asEmployee = () => testEnv.authenticatedContext('employee-uid').firestore();
const asTech = () => testEnv.authenticatedContext('tech-uid').firestore();

describe('timeEntries — ownership + skew enforcement', () => {
  it('employee creating an entry with another user\'s userId is DENIED', async () => {
    const db = asEmployee();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'forged'),
      { id: 'forged', userId: 'coworker-uid', userEmail: 'x', clockIn: Date.now(), breaks: [], createdAt: Date.now() }));
  });

  it('employee updating a coworker\'s entry is DENIED', async () => {
    const db = asEmployee();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'coworker-open'),
      { id: 'coworker-open', userId: 'coworker-uid', userEmail: 'coworker@shop.test', clockIn: Date.now() - 3600_000, breaks: [], createdAt: Date.now() - 3600_000, clockOut: Date.now() }));
  });

  it('employee back-dating a self clock-in well before request.time is DENIED', async () => {
    const db = asEmployee();
    const wayBack = Date.now() - 8 * 3600_000; // 8 hours ago — far outside the skew allowance
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'backdated'),
      { id: 'backdated', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: wayBack, breaks: [], createdAt: Date.now() }));
  });

  it('employee normal clock-in (create, self, clockIn close to now) is ALLOWED', async () => {
    const db = asEmployee();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'clockin-ok'),
      { id: 'clockin-ok', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: Date.now(), breaks: [], createdAt: Date.now() }));
  });

  it('employee creating an entry with clockIn close to now but a far-future clockOut is DENIED', async () => {
    // Regression: the create rule originally skew-checked only clockIn, not
    // clockOut — a single create with a valid clockIn and an inflated
    // clockOut would slip straight past it (the same inflation the update
    // path already blocked, just via the create path instead).
    const db = asEmployee();
    const farFuture = Date.now() + 8 * 3600_000;
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'inflated-create'),
      { id: 'inflated-create', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: Date.now(), breaks: [], createdAt: Date.now(), clockOut: farFuture }));
  });

  it('employee normal clock-out on their own open entry is ALLOWED', async () => {
    const db = asEmployee();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
      { id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt, clockOut: Date.now() }));
  });

  it('employee starting/ending a break on their own open entry is ALLOWED', async () => {
    const db = asEmployee();
    const withBreak = { id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, createdAt: employeeCreatedAt, breaks: [{ id: 'b1', start: Date.now(), reason: 'lunch' }] };
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'), withBreak));
  });

  it('employee setting a self clock-out far in the future to inflate hours is DENIED', async () => {
    const db = asEmployee();
    const farFuture = Date.now() + 8 * 3600_000;
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
      { id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt, clockOut: farFuture }));
  });

  it('employee trying to move their own entry\'s userId to someone else is DENIED', async () => {
    const db = asEmployee();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
      { id: 'employee-open', userId: 'coworker-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt }));
  });

  it('employee writing a corrections field into their own entry is DENIED', async () => {
    const db = asEmployee();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
      { id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt, clockOut: Date.now(),
        corrections: [{ correctedBy: 'employee-uid', correctedAt: Date.now(), toClockOut: Date.now() }] }));
  });

  /**
   * CORRECTING A MISSED CLOCK-OUT IS NOW THE OWNER'S, ALONE.
   *
   * These two used to assert the opposite — they were the reason the
   * any-entry branch existed. payroll.manage came out of the manager role
   * (services/rbac.ts), so the branch went with it, and the assertion flips.
   */
  it('MANAGER correcting an employee\'s missed clock-out is DENIED', async () => {
    const db = asManager();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-missed'),
      { id: 'employee-missed', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeMissedClockIn, breaks: [], createdAt: employeeMissedClockIn,
        clockOut: Date.now() - 25 * 3600_000, corrections: [{ correctedBy: 'manager-uid', correctedAt: Date.now(), toClockOut: Date.now() - 25 * 3600_000 }] }));
  });

  it('OWNER correcting an employee\'s missed clock-out is ALLOWED — the flow moved, it did not go', async () => {
    const db = asOwner();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-missed'),
      { id: 'employee-missed', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: employeeMissedClockIn, breaks: [], createdAt: employeeMissedClockIn,
        clockOut: Date.now() - 25 * 3600_000, corrections: [{ correctedBy: WORKSPACE, correctedAt: Date.now(), toClockOut: Date.now() - 25 * 3600_000 }] }));
  });

  it('MANAGER creating/backdating an entry for another user is DENIED', async () => {
    const db = asManager();
    const wayBack = Date.now() - 8 * 3600_000;
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'manager-created'),
      { id: 'manager-created', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: wayBack, breaks: [], createdAt: Date.now() }));
  });

  it('OWNER creating/backdating an entry for another user is ALLOWED (no skew restriction — the correction flow needs it)', async () => {
    const db = asOwner();
    const wayBack = Date.now() - 8 * 3600_000;
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'owner-created'),
      { id: 'owner-created', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: wayBack, breaks: [], createdAt: Date.now() }));
  });

  it('A MANAGER STILL PUNCHES THEIR OWN SHIFT — they run the floor', async () => {
    // They drop to the self-service tier, the same one an employee is on.
    const db = asManager();
    const now = Date.now();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'mgr-in'),
      { id: 'mgr-in', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now, breaks: [], createdAt: now }));
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'mgr-in'),
      { id: 'mgr-in', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now, breaks: [], createdAt: now, clockOut: Date.now() }));
  });

  it('…and still takes their own break, but cannot backdate their own clock-in', async () => {
    const db = asManager();
    const now = Date.now();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'mgr-brk'),
      { id: 'mgr-brk', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now, breaks: [], createdAt: now }));
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'mgr-brk'),
      { id: 'mgr-brk', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now, createdAt: now,
        breaks: [{ id: 'b1', start: Date.now(), reason: 'lunch' }] }));
    // The self-service tier cannot move a clock-in at all.
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'mgr-brk'),
      { id: 'mgr-brk', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now - 3600_000, breaks: [], createdAt: now }));
  });

  it('technician clock-in/out on their own entry is ALLOWED', async () => {
    const db = asTech();
    await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'tech-own'),
      { id: 'tech-own', userId: 'tech-uid', userEmail: 'tech@shop.test', clockIn: Date.now(), breaks: [], createdAt: Date.now() }));
  });

  it('technician writing another user\'s entry is DENIED', async () => {
    const db = asTech();
    await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'coworker-open'),
      { id: 'coworker-open', userId: 'coworker-uid', userEmail: 'coworker@shop.test', clockIn: Date.now() - 3600_000, breaks: [], createdAt: Date.now() - 3600_000, clockOut: Date.now() }));
  });

  it('only the owner may delete a timeEntry — manager is DENIED', async () => {
    const db = asManager();
    await assertFails(deleteDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open')));
  });

  /**
   * CLOCK-IN AND BREAKS ARE THE OWNER'S ('payroll.editShifts').
   *
   * The rule used to be `allow update: if isManagerUp(ws) || …` with no
   * condition on WHICH fields changed, so a manager could move anybody's
   * clock-in or rewrite their breaks directly. These tests are the boundary,
   * not the UI gate: the pencil not rendering for a manager is a convenience.
   */
  describe('owner-only shift editing', () => {
    const base = () => ({
      id: 'employee-open', userId: 'employee-uid', userEmail: 'employee@shop.test',
      clockIn: employeeClockIn, breaks: [], createdAt: employeeCreatedAt,
    });
    const lunch = [{ id: 'b1', start: employeeClockIn + 600_000, end: employeeClockIn + 2_400_000, reason: 'lunch' }];
    const edited = (patch: Record<string, unknown>) => ({ ...base(), ...patch });
    const correction = (note: string) => [{ correctedBy: WORKSPACE, correctedAt: Date.now(), note, changes: [{ field: 'clockIn' }] }];

    it('OWNER may move a clock-in', async () => {
      const db = asOwner();
      await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockIn: employeeClockIn + 420_000, corrections: correction('kiosk was early') })));
    });

    it('OWNER may edit another person\'s breaks', async () => {
      const db = asOwner();
      await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ breaks: lunch, corrections: correction('forgot to punch lunch') })));
    });

    it('MANAGER may NOT move a clock-in', async () => {
      const db = asManager();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockIn: employeeClockIn + 420_000 })));
    });

    it('MANAGER may NOT edit another person\'s breaks', async () => {
      const db = asManager();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ breaks: lunch })));
    });

    it('MANAGER MAY NO LONGER correct a clock-out — that was the last thing the branch was for', async () => {
      const db = asManager();
      const out = Date.now();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockOut: out, corrections: [{ correctedBy: 'manager-uid', correctedAt: out, toClockOut: out }] })));
    });

    it('OWNER still does, exactly as before', async () => {
      const db = asOwner();
      const out = Date.now();
      await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockOut: out, corrections: [{ correctedBy: WORKSPACE, correctedAt: out, toClockOut: out }] })));
    });

    it('MANAGER MAY still punch their OWN breaks (now on the self-service branch)', async () => {
      // They used to be checked by the manager branch, which is gone; they are
      // on the same tier as an employee now. Either way, a manager taking a
      // lunch must keep working.
      const now = Date.now();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'user_data', WORKSPACE, 'timeEntries', 'manager-open'),
          { id: 'manager-open', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now - 3600_000, breaks: [], createdAt: now - 3600_000 });
      });
      const db = asManager();
      await assertSucceeds(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'manager-open'),
        { id: 'manager-open', userId: 'manager-uid', userEmail: 'manager@shop.test', clockIn: now - 3600_000, createdAt: now - 3600_000,
          breaks: [{ id: 'b1', start: now, reason: 'lunch' }] }));
    });

    it('STAFF may NOT edit their own PAST shift\'s clock-in', async () => {
      const db = asEmployee();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockIn: employeeClockIn + 420_000 })));
    });

    it('STAFF may NOT write a shift-edit correction onto their own entry', async () => {
      const db = asEmployee();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'employee-open'),
        edited({ clockOut: Date.now(), corrections: correction('nice try') })));
    });

    it('TECHNICIAN may NOT move a clock-in on anybody\'s entry, their own included', async () => {
      const now = Date.now();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'user_data', WORKSPACE, 'timeEntries', 'tech-open'),
          { id: 'tech-open', userId: 'tech-uid', userEmail: 'tech@shop.test', clockIn: now - 3600_000, breaks: [], createdAt: now - 3600_000 });
      });
      const db = asTech();
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'tech-open'),
        { id: 'tech-open', userId: 'tech-uid', userEmail: 'tech@shop.test', clockIn: now - 7200_000, breaks: [], createdAt: now - 3600_000 }));
    });

    it('KIOSK may NOT move a clock-in or shrink a break', async () => {
      const now = Date.now();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', 'kiosk-uid'), { id: 'kiosk-uid', email: 'kiosk@shop.test', role: 'kiosk', workspaceId: WORKSPACE, disabled: false });
        await setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'kiosk-open'),
          { id: 'kiosk-open', userId: 'employee-uid', userEmail: 'employee@shop.test', clockIn: now - 3600_000, source: 'kiosk',
            breaks: [{ id: 'b1', start: now - 1800_000, end: now - 900_000, reason: 'lunch' }], createdAt: now - 3600_000 });
      });
      const db = testEnv.authenticatedContext('kiosk-uid').firestore();
      const asIs = { id: 'kiosk-open', userId: 'employee-uid', userEmail: 'employee@shop.test', source: 'kiosk', createdAt: now - 3600_000 };
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'kiosk-open'),
        { ...asIs, clockIn: now - 7200_000, breaks: [{ id: 'b1', start: now - 1800_000, end: now - 900_000, reason: 'lunch' }] }));
      await assertFails(setDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'kiosk-open'),
        { ...asIs, clockIn: now - 3600_000, breaks: [] }));
    });
  });

  it('every active member may read all timeEntries (deliberate — see firestore.rules comment)', async () => {
    const db = asEmployee();
    await assertSucceeds((await import('firebase/firestore')).getDoc(doc(db, 'user_data', WORKSPACE, 'timeEntries', 'coworker-open')));
  });
});
