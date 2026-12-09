// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppHeader } from './AppHeader';
import { LocationsPanel } from './LocationsPanel';
import { Location, Permission, Role, ViewState } from '../types';
import { can } from '../services/rbac';
import { pcBuildsAt } from '../domain/locations';

/**
 * PC BUILDS, TURNED OFF AT ONE STORE (multi-store stage 9).
 *
 * The owner: "PC building happens at Brampton. Mississauga should not see the
 * tab at all." The rule itself is domain/pcBuildsStore.test.ts; this file is
 * what somebody meets:
 *
 *   • the tab gone from BOTH nav paths — there are two, and gating one would
 *     leave it reachable from the other;
 *   • the permission still required at either store, so this never becomes
 *     the only check;
 *   • Brampton untouched, and a single-store workspace untouched;
 *   • the switch in the Stores panel, in the voice of the one beside it.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    render: (next: React.ReactElement) => { act(() => root.render(next)); },
    text: () => host.textContent || '',
    buttons: () => [...host.querySelectorAll('button')].map(b => (b.textContent || '').trim()),
    button: (re: RegExp) => [...host.querySelectorAll('button')].find(b => re.test(b.textContent || '')),
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}
const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};

const BRAM = 'loc-bram';
const MISS = 'loc-miss';
const brampton: Location = { id: BRAM, name: 'Brampton', active: true, isDefault: true, createdAt: 1 };
const mississauga: Location = { id: MISS, name: 'Mississauga', active: true, createdAt: 2 };
/** Mississauga does not build PCs; Brampton was never told anything. */
const STORES: Location[] = [brampton, { ...mississauga, pcBuildsEnabled: false }];

/* ===================================================================== *
 * 1. THE MAIN NAV
 * ===================================================================== */

const fullHeader = (extra: Partial<React.ComponentProps<typeof AppHeader>> = {}, role: Role = 'owner') => (
  <AppHeader
    view="dashboard" onNavigate={() => {}}
    allow={(p: Permission) => can(role, p)}
    userEmail="owner@shop.test" userRole={role} darkMode={false}
    onToggleTheme={() => {}} onToggleAiSidebar={() => {}} onOpenFinder={() => {}}
    onOpenSettings={() => {}} onOpenBulk={() => {}} onStartAdd={() => {}}
    onLock={() => {}} onManualLock={() => {}}
    {...extra}
  />
);

describe('the main nav drops the tab where the shop does not build', () => {
  it('ON BY DEFAULT — a caller that passes nothing behaves exactly as today', () => {
    const m = mount(fullHeader());
    expect(m.text()).toContain('PC Builds');
    m.unmount();
  });

  it('and with the switch on explicitly', () => {
    const m = mount(fullHeader({ pcBuildsEnabled: pcBuildsAt(STORES, BRAM) }));
    expect(m.text()).toContain('PC Builds');
    m.unmount();
  });

  it('GONE at the store that does not build', () => {
    const m = mount(fullHeader({ pcBuildsEnabled: pcBuildsAt(STORES, MISS) }));
    expect(m.text()).not.toContain('PC Builds');
    // And nothing else went with it.
    for (const label of ['Inventory', 'Repairs', 'Quick Sale', 'Customers']) {
      expect({ label, present: m.text().includes(label) }).toEqual({ label, present: true });
    }
    m.unmount();
  });

  it('SWITCHING STORES WITH THE HEADER UP removes it on the next render', () => {
    // The owner picks Mississauga from the store picker. No remount.
    const m = mount(fullHeader({ pcBuildsEnabled: true }));
    expect(m.text()).toContain('PC Builds');
    m.render(fullHeader({ pcBuildsEnabled: false }));
    expect(m.text()).not.toContain('PC Builds');
    // And back again.
    m.render(fullHeader({ pcBuildsEnabled: true }));
    expect(m.text()).toContain('PC Builds');
    m.unmount();
  });

  it('A MANAGER WITHOUT builds.manage STILL SEES NOTHING, at either store', () => {
    for (const enabled of [true, false]) {
      const m = mount(
        <AppHeader
          view="dashboard" onNavigate={() => {}}
          pcBuildsEnabled={enabled}
          allow={(p: Permission) => p !== 'builds.manage' && can('owner', p)}
          userEmail="o@shop.test" userRole="owner" darkMode={false}
          onToggleTheme={() => {}} onToggleAiSidebar={() => {}} onOpenFinder={() => {}}
          onOpenSettings={() => {}} onOpenBulk={() => {}} onStartAdd={() => {}}
          onLock={() => {}} onManualLock={() => {}}
        />,
      );
      expect({ enabled, shown: m.text().includes('PC Builds') }).toEqual({ enabled, shown: false });
      m.unmount();
    }
  });
});

/* ===================================================================== *
 * 2. THE SECOND NAV PATH — the technician shell's one button
 * ===================================================================== */

const techHeader = (view: ViewState, enabled: boolean | undefined, onNavigate = () => {}) => (
  <AppHeader
    isTech view={view} onNavigate={onNavigate}
    {...(enabled === undefined ? {} : { pcBuildsEnabled: enabled })}
    allow={(p: Permission) => can('technician', p)}
    userEmail="tech@shop.test" userRole="technician" darkMode={false}
    onToggleTheme={() => {}} onToggleAiSidebar={() => {}} onOpenFinder={() => {}}
    onOpenSettings={() => {}} onOpenBulk={() => {}} onStartAdd={() => {}}
    onLock={() => {}} onManualLock={() => {}}
  />
);

describe('the technician button is the OTHER path, and needs the same pair', () => {
  it('offered by default and where the shop builds', () => {
    for (const enabled of [undefined, true]) {
      const m = mount(techHeader('repairs', enabled));
      expect({ enabled, shown: m.text().includes('PC Builds') }).toEqual({ enabled, shown: true });
      m.unmount();
    }
  });

  it('GONE where the shop does not build — the header this role had before', () => {
    const m = mount(techHeader('repairs', false));
    expect(m.text()).not.toContain('PC Builds');
    expect(m.text()).toContain('Repairs');
    m.unmount();
  });

  it('…INCLUDING FROM THE BUILDS SCREEN, so there is no way back and forth', () => {
    // Were this gated only on the repairs side, a technician left on the
    // builds screen would keep a button pair that walks straight back in.
    const m = mount(techHeader('pcbuilds', false));
    expect(m.text()).not.toContain('PC Builds');
    expect(m.text()).not.toContain('My Repairs');
    expect(m.text()).toContain('Repairs');
    m.unmount();
  });

  it('and a technician without the permission still sees nothing either way', () => {
    for (const enabled of [true, false]) {
      const m = mount(
        <AppHeader
          isTech view="repairs" onNavigate={() => {}} pcBuildsEnabled={enabled}
          allow={(p: Permission) => p !== 'builds.manage' && can('technician', p)}
          userEmail="t@shop.test" userRole="technician" darkMode={false}
          onToggleTheme={() => {}} onToggleAiSidebar={() => {}} onOpenFinder={() => {}}
          onOpenSettings={() => {}} onOpenBulk={() => {}} onStartAdd={() => {}}
          onLock={() => {}} onManualLock={() => {}}
        />,
      );
      expect({ enabled, shown: m.text().includes('PC Builds') }).toEqual({ enabled, shown: false });
      m.unmount();
    }
  });
});

/* ===================================================================== *
 * 3. THE SWITCH IN THE STORES PANEL
 * ===================================================================== */

describe('the Stores panel offers the switch', () => {
  const panel = (locations: Location[]) => (
    <LocationsPanel locations={locations} general={{ storeName: 'FlipThatTech' }} workspaceId="ws" currentUserId="o1" />
  );

  it('one control per store, saying which way it is set', () => {
    const m = mount(panel(STORES));
    const toggles = [...m.host.querySelectorAll('button[aria-label^="PC builds at"]')];
    expect(toggles.map(t => t.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['PC builds at Brampton', 'PC builds at Mississauga']),
    );
    // aria-pressed is the state, so the control is readable without colour.
    const byName = (n: string) => toggles.find(t => t.getAttribute('aria-label') === `PC builds at ${n}`)!;
    expect(byName('Brampton').getAttribute('aria-pressed')).toBe('true');
    expect(byName('Mississauga').getAttribute('aria-pressed')).toBe('false');
    m.unmount();
  });

  it('its wording says a feature is hidden, not that work is deleted', () => {
    const m = mount(panel(STORES));
    const on = m.host.querySelector('button[aria-label="PC builds at Brampton"]')!;
    expect(on.getAttribute('title')).toContain('click to hide the tab here');
    const off = m.host.querySelector('button[aria-label="PC builds at Mississauga"]')!;
    expect(off.getAttribute('title')).toContain('click to show the tab here');
    m.unmount();
  });

  it('TURNING IT OFF ASKS FIRST, in the voice of closing a store', () => {
    const confirm = vi.fn().mockReturnValue(false);
    (window as any).confirm = confirm;
    const m = mount(panel(STORES));
    click(m.host.querySelector('button[aria-label="PC builds at Brampton"]')!);
    expect(confirm).toHaveBeenCalledTimes(1);
    const asked = confirm.mock.calls[0][0] as string;
    expect(asked).toContain('Turn PC builds off at Brampton?');
    expect(asked).toContain('Nothing is deleted');
    expect(asked).toContain('stays visible at a store that does build');
    m.unmount();
  });

  it('turning it back ON asks nothing — restoring needs no guard', () => {
    const confirm = vi.fn().mockReturnValue(false);
    (window as any).confirm = confirm;
    const m = mount(panel(STORES));
    click(m.host.querySelector('button[aria-label="PC builds at Mississauga"]')!);
    expect(confirm).not.toHaveBeenCalled();
    m.unmount();
  });

  it('A SINGLE-STORE WORKSPACE IS NOT OFFERED IT AT ALL', () => {
    // With one shop there is nothing to turn off, and a switch implying
    // otherwise is a question nobody asked.
    const m = mount(panel([brampton]));
    expect(m.host.querySelectorAll('button[aria-label^="PC builds at"]').length).toBe(0);
    // The controls that were always there are still there.
    expect(m.text()).toContain('Brampton');
    m.unmount();
  });
});

/* ===================================================================== *
 * 4. THE VIEW REFUSES, AND THE THIRD ROUTE IS CLOSED
 * ===================================================================== */

describe('App gates the view and every route into it', () => {
  /**
   * These read App.tsx. The render tree there needs the whole app mounted,
   * and what matters is which conditions guard which branch — a thing the
   * source states exactly and a DOM test would restate loosely.
   */
  const APP = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8');

  it('the switch is read from the ACTIVE STORE, not a hardcoded id or name', () => {
    expect(APP).toMatch(/const storeBuildsPcs = useMemo\(\s*\n\s*\(\) => pcBuildsAt\(locations, activeLocationId\)/);
    // "Brampton" is data. A second store building PCs later must only need
    // the switch flipped.
    const near = APP.slice(APP.indexOf('const storeBuildsPcs'), APP.indexOf('const storeBuildsPcs') + 400);
    expect(near).not.toMatch(/'Brampton'|"Brampton"|'Mississauga'|"Mississauga"/);
  });

  it('THE VIEW REFUSES WITH A MESSAGE rather than rendering blank', () => {
    expect(APP).toMatch(/view === 'pcbuilds' && allow\('builds\.manage'\) && !storeBuildsPcs/);
    expect(APP).toContain("PC builds aren't enabled at {storeLabel || 'this store'}");
  });

  it('…and the view itself needs BOTH conditions', () => {
    expect(APP).toMatch(/view === 'pcbuilds' && allow\('builds\.manage'\) && storeBuildsPcs && \(\s*\n\s*<PcBuildsView/);
  });

  it('THE THIRD ROUTE — global search’s page list — is gated too', () => {
    // Gating the two navs and leaving this would keep the tab one ⌘K away.
    expect(APP).toMatch(/allow\('builds\.manage'\) && storeBuildsPcs\) p\.push\(\{ id: 'pcbuilds'/);
  });

  it('both headers are told, and the technician shell clamps on it', () => {
    expect([...APP.matchAll(/pcBuildsEnabled=\{storeBuildsPcs\}/g)]).toHaveLength(2);
    expect([...APP.matchAll(/techScreenFor\([^)]*storeBuildsPcs\)/g)]).toHaveLength(2);
  });

  it('THE WARRANTY LOOKUP IS LEFT COMPANY-WIDE, with the reason in place', () => {
    // A Brampton-built PC carried into Mississauga must still answer "is this
    // covered?". Left unscoped deliberately — #249's convention is that such
    // a decision is recorded at its call site, not only in a PR.
    expect(APP).toContain('THE WARRANTY LOOKUP, AND IT STAYS COMPANY-WIDE');
    expect(APP).toMatch(/builds=\{pcBuilds\}\s*\n\s*canViewCost=/);
  });
});
