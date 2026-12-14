// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { ShopifyPanel } from './ShopifyPanel';

/**
 * THE PANEL, AND THE SENTENCE THAT MATTERS MORE THAN THE BUTTON.
 *
 * This sync is one-way: an order placed on Shopify never reaches the app, so
 * the next inventory write puts the sold unit back on sale. Nothing in the
 * code can prevent that — only the owner not publishing the drafts can. So
 * the warning saying so is a feature of this screen, and it is tested like
 * one.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return {
    host,
    text: () => host.textContent || '',
    button: (label: string) => Array.from(host.querySelectorAll('button'))
      .find(b => (b.textContent || '').includes(label)) as HTMLButtonElement | undefined,
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}
const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such element');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('the oversell warning', () => {
  it('SAYS DO NOT PUBLISH, and says why', () => {
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    const text = v.text();
    expect(text).toContain('Don’t publish these products yet');
    expect(text).toContain('one-way');
    expect(text).toContain('sold twice');
    expect(text).toContain('drafts');
    v.unmount();
  });

  it('is above the button, not below it', () => {
    // Somebody who reads to the first control and presses it must have met
    // the warning already.
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    const text = v.text();
    expect(text.indexOf('Don’t publish')).toBeLessThan(text.indexOf('Sync all to Shopify'));
    v.unmount();
  });

  it('and says the switch is off until it is turned on', () => {
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    expect(v.text()).toContain('SHOPIFY_SYNC');
    v.unmount();
  });
});

describe('the sync button', () => {
  it('reports what it did', async () => {
    const onSyncAll = vi.fn().mockResolvedValue({ products: 12, synced: 11, failed: 1 });
    const v = mount(<ShopifyPanel onSyncAll={onSyncAll} />);
    click(v.button('Sync all to Shopify'));
    await settle();
    expect(onSyncAll).toHaveBeenCalledTimes(1);
    expect(v.text()).toContain('11 of 12 products synced');
    expect(v.text()).toContain('1 failed');
    v.unmount();
  });

  it('SHOWS THE SERVER’S OWN WORDS when it refuses', async () => {
    // "Shopify sync is turned off" and "only the owner can sync" are both
    // answers somebody can act on; a generic failure hides which one it was.
    const v = mount(<ShopifyPanel onSyncAll={async () => { throw new Error('Shopify sync is turned off (SHOPIFY_SYNC).'); }} />);
    click(v.button('Sync all to Shopify'));
    await settle();
    expect(v.text()).toContain('Shopify sync is turned off');
    v.unmount();
  });

  it('cannot be pressed twice while it runs', async () => {
    let resolve: (v: unknown) => void = () => {};
    const onSyncAll = vi.fn().mockImplementation(() => new Promise(r => { resolve = r; }));
    const v = mount(<ShopifyPanel onSyncAll={onSyncAll as never} />);
    click(v.button('Sync all to Shopify'));
    await settle();
    expect(v.button('Syncing…')?.disabled).toBe(true);
    act(() => { resolve({ products: 1, synced: 1, failed: 0 }); });
    await settle();
    expect(onSyncAll).toHaveBeenCalledTimes(1);
    v.unmount();
  });
});

describe('the status it shows', () => {
  it('says never before the first run', () => {
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    expect(v.text()).toContain('never');
    v.unmount();
  });

  it('SURFACES THE TRIGGER’S LAST ERROR, which has nowhere else to go', () => {
    // The trigger runs where nobody is watching. Without this line its
    // failures are only in the logs.
    const v = mount(
      <ShopifyPanel
        meta={{
          lastSyncAt: Date.parse('2026-12-14T10:00:00Z'),
          lastSyncProducts: 8,
          lastError: 'productSet refused: Handle is invalid',
          lastErrorAt: Date.parse('2026-12-14T11:00:00Z'),
          lastErrorKey: 'apple|iphone 13',
        }}
        onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })}
      />,
    );
    expect(v.text()).toContain('productSet refused: Handle is invalid');
    expect(v.text()).toContain('apple|iphone 13');
    expect(v.text()).toContain('8');
    v.unmount();
  });

  it('and shows no error block when there is none', () => {
    const v = mount(
      <ShopifyPanel
        meta={{ lastSyncAt: 1, lastSyncProducts: 3, lastError: null }}
        onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })}
      />,
    );
    expect(v.text()).not.toContain('Last error');
    v.unmount();
  });
});

describe('what it tells the owner is NOT synced', () => {
  it('names the two exclusions, so a missing phone is explained', () => {
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    expect(v.text()).toContain('Laptops and desktop');
    expect(v.text()).toMatch(/storage, colour or condition/);
    v.unmount();
  });
});
