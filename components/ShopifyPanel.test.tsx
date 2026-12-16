// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { ShopifyPanel } from './ShopifyPanel';

/**
 * THE PANEL, AND THE SENTENCE THAT MATTERS MORE THAN THE BUTTON.
 *
 * The sync pushes stock out; the order webhook brings sales back. Until the
 * webhook is REGISTERED only half of that is true, and the half that is
 * missing is the dangerous one: a website sale never reaches the app, so the
 * next inventory write puts the sold unit back on sale. Nothing in the code
 * can prevent that — only the owner not publishing the drafts can.
 *
 * So the banner is a feature of this screen and is tested like one, in both
 * of its states: the warning when orders cannot come back, and the green
 * "you may publish" when they can.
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

const noop = async () => ({ products: 0, synced: 0, failed: 0 });
const noHooks = async () => ({ registered: [], skipped: [], callbackUrl: '', store: '', sync: 'off' });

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
    // ALL THREE OUTCOMES NOW. "11 of 12 synced" hid the difference between
    // a product that was pushed and one that was silently skipped.
    expect(v.text()).toContain('11 synced · 0 skipped · 1 failed');
    expect(v.text()).toContain('of 12 products');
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

describe('order import', () => {
  it('turns the banner GREEN once the webhooks are registered', () => {
    // The owner has done the work; telling them not to publish would now be
    // false, and a warning that is false is a warning nobody reads.
    const v = mount(<ShopifyPanel meta={{ webhooksRegisteredAt: Date.parse('2026-12-14T10:00:00Z') }}
      onSyncAll={noop} onRegisterWebhooks={noHooks} />);
    expect(v.text()).not.toContain('Don’t publish these products yet');
    expect(v.text()).toContain('Order import is on, so you can publish');
    expect(v.text()).toContain('reserves a specific handset');
    v.unmount();
  });

  it('and the warning is still there until they are', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} />);
    expect(v.text()).toContain('Don’t publish these products yet');
    expect(v.text()).toContain('Register the webhooks first');
    v.unmount();
  });

  it('registers the subscriptions and says which', async () => {
    const onRegisterWebhooks = vi.fn().mockResolvedValue({
      registered: ['orders/create', 'orders/paid'], skipped: ['orders/cancelled'],
      callbackUrl: 'https://example.cloudfunctions.net/shopifyOrdersWebhook',
      store: 'flipthattech.myshopify.com', sync: 'on',
    });
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={onRegisterWebhooks} />);
    click(v.button('Register order webhooks'));
    await settle();
    expect(onRegisterWebhooks).toHaveBeenCalledTimes(1);
    expect(v.text()).toContain('orders/create, orders/paid');
    expect(v.text()).toContain('Left alone: orders/cancelled');
    // The URL is shown so the owner can check it is the live one — a webhook
    // registered against the wrong URL fails silently.
    expect(v.text()).toContain('https://example.cloudfunctions.net/shopifyOrdersWebhook');
    v.unmount();
  });

  it('a successful registration flips the banner without waiting for Firestore', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop}
      onRegisterWebhooks={async () => ({ registered: ['orders/create'], skipped: [], callbackUrl: 'https://x/y', store: '', sync: 'on' })} />);
    expect(v.text()).toContain('Don’t publish these products yet');
    click(v.button('Register order webhooks'));
    await settle();
    expect(v.text()).toContain('Order import is on');
    v.unmount();
  });

  it('SHOWS THE SERVER’S OWN WORDS when registration refuses', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop}
      onRegisterWebhooks={async () => { throw new Error('SHOPIFY_WEBHOOK_URL is not set.'); }} />);
    click(v.button('Register order webhooks'));
    await settle();
    expect(v.text()).toContain('SHOPIFY_WEBHOOK_URL is not set.');
    // A failed registration must NOT claim orders are coming back.
    expect(v.text()).toContain('Don’t publish these products yet');
    v.unmount();
  });

  it('surfaces a failed delivery, which has nowhere else to go either', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks}
      meta={{ lastOrderError: 'Firestore unavailable', lastOrderErrorAt: Date.parse('2026-12-14T11:00:00Z') }} />);
    expect(v.text()).toContain('Last order error');
    expect(v.text()).toContain('Firestore unavailable');
    v.unmount();
  });

  it('owns up to the processing fee being 0', () => {
    // Zero is wrong — a Shopify Payments sale is not free to take — but it is
    // wrong in a way the owner can see and correct, rather than an invented
    // percentage that looks like a measurement.
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} />);
    expect(v.text()).toMatch(/processing fee .* \$0/);
    expect(v.text()).toContain('reads slightly high');
    v.unmount();
  });
});

describe('what it tells the owner is NOT synced', () => {
  it('names the two exclusions, so a missing phone is explained', () => {
    const v = mount(<ShopifyPanel onSyncAll={async () => ({ products: 0, synced: 0, failed: 0 })} />);
    expect(v.text()).toContain('Laptops and desktop');
    expect(v.text()).toMatch(/storage, a colour and a/);
    // AND THE GRADE RULES, which are the new reason a phone is missing from
    // the website — and the one an owner is most likely to hit.
    expect(v.text()).toContain('ungraded units');
    expect(v.text()).toContain('For Parts');
    expect(v.text()).toContain('listed as Excellent');
    v.unmount();
  });
});

describe('why the website is short', () => {
  // "0 products synced" is true and useless: it does not say whether the
  // shelf is empty, the rules are wrong, or four hundred phones each failed
  // a different check. This block is the answer.
  const skips = {
    candidates: 10,
    listed: 2,
    sold: 796,
    counts: { not_ready: 2, no_price: 1, no_colour: 1, unknown_brand: 1, ungraded: 2, for_parts: 1 },
  };

  it('says how many WOULD be listed, out of how many could be', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} skips={skips} />);
    expect(v.text()).toContain('2 of 10 phones and tablets would be listed');
    v.unmount();
  });

  it('and names every reason the rest are not', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} skips={skips} />);
    for (const label of ['not ready', 'no price', 'no colour', 'unknown brand', 'ungraded', 'For Parts']) {
      expect(v.text()).toContain(label);
    }
    v.unmount();
  });

  it('leaves out a reason with nothing in it', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} skips={skips} />);
    expect(v.text()).not.toContain('no storage');
    v.unmount();
  });

  it('says so plainly when nothing is being skipped', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks}
      skips={{ candidates: 4, listed: 4, sold: 0, counts: {} }} />);
    expect(v.text()).toContain('Nothing is being skipped');
    v.unmount();
  });

  it('shows no block at all for a workspace with no phones', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks}
      skips={{ candidates: 0, listed: 0, sold: 0, counts: {} }} />);
    expect(v.text()).not.toContain('would be listed');
    v.unmount();
  });

  it('explains that laptops are not in the count, so the figure is not alarming', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} skips={skips} />);
    expect(v.text()).toMatch(/not counted/);
    v.unmount();
  });
});

describe('sold stock is shown but not counted', () => {
  const withSold = {
    candidates: 33, listed: 33, sold: 796, counts: {},
  };

  it('is reported as sold, not folded into the candidates', () => {
    // "33 of 829 phones and tablets would be listed" put 796 long-sold
    // handsets in the denominator and reported them as not ready.
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks} skips={withSold} />);
    expect(v.text()).toContain('33 of 33 phones and tablets would be listed');
    expect(v.text()).toContain('796');
    expect(v.text()).toContain('sold (not counted)');
    v.unmount();
  });

  it('says nothing about sold stock when there is none', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} onRegisterWebhooks={noHooks}
      skips={{ candidates: 4, listed: 4, sold: 0, counts: {} }} />);
    expect(v.text()).not.toContain('not counted)');
    v.unmount();
  });
});

describe('a run that did nothing does not look like a run with nothing to do', () => {
  it('names all three outcomes', async () => {
    const v = mount(<ShopifyPanel onRegisterWebhooks={noHooks}
      onSyncAll={async () => ({ products: 150, synced: 0, skipped: 150, failed: 0 })} />);
    click(v.button('Sync all to Shopify'));
    await settle();
    expect(v.text()).toContain('0 synced · 150 skipped · 0 failed');
    v.unmount();
  });

  it('and an older server that sends no skipped count still renders', async () => {
    const v = mount(<ShopifyPanel onRegisterWebhooks={noHooks}
      onSyncAll={async () => ({ products: 3, synced: 3, failed: 0 })} />);
    click(v.button('Sync all to Shopify'));
    await settle();
    expect(v.text()).toContain('3 synced · 0 skipped · 0 failed');
    v.unmount();
  });
});

describe('products with no picture', () => {
  const noop = async () => ({ products: 0, synced: 0, failed: 0 });
  const result = {
    products: 7, considered: 7, found: 5, attached: 9, replaced: 0, resynced: 5, failed: 0,
  };

  it('SAYS NOTHING WHEN EVERY PRODUCT HAS ONE', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={0} />);
    expect(v.text()).not.toMatch(/without an image/i);
    expect(v.button('Find product photos')).toBeUndefined();
    v.unmount();
  });

  it('counts the products, and offers the fix', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={7} />);
    expect(v.text()).toMatch(/7 products without an image/i);
    expect(v.button('Find product photos for 7 products')).toBeTruthy();
    // And says nothing about replacing, because nothing needs replacing: the
    // two counts are separate facts and only the true ones are shown.
    expect(v.text()).not.toMatch(/Wikimedia photo/i);
    expect(v.button('Replace')).toBeUndefined();
    v.unmount();
  });

  it('one product is one product', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={1} />);
    expect(v.text()).toMatch(/1 product without an image/i);
    expect(v.text()).not.toMatch(/1 products/);
    v.unmount();
  });

  it('THE BUTTON RUNS THE BACKFILL AND REPORTS WHAT IT DID', async () => {
    const onBackfillPhotos = vi.fn(async () => result);
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={7}
      onBackfillPhotos={onBackfillPhotos} />);
    await act(async () => { click(v.button('Find product photos')); });
    expect(onBackfillPhotos).toHaveBeenCalledTimes(1);
    expect(v.text()).toMatch(/Found 5 of 7/);
    expect(v.text()).toMatch(/attached to 9 units/);
    expect(v.text()).toMatch(/5 re-synced/);
    v.unmount();
  });

  it('says how many are left when the press hit its ceiling', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={30}
      onBackfillPhotos={async () => ({ ...result, products: 30, considered: 20, found: 14 })} />);
    await act(async () => { click(v.button('Find product photos')); });
    expect(v.text()).toMatch(/10 left — press again/);
    v.unmount();
  });

  it('a failure is shown, not swallowed', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={7}
      onBackfillPhotos={async () => { throw new Error('Only the owner may do this.'); }} />);
    await act(async () => { click(v.button('Find product photos')); });
    expect(v.text()).toMatch(/Only the owner may do this/);
    v.unmount();
  });
});

describe('replacing a Wikimedia photo with a press render', () => {
  const noop = async () => ({ products: 0, synced: 0, failed: 0 });
  const result = {
    products: 4, considered: 4, found: 4, attached: 0, replaced: 6, resynced: 4, failed: 0,
  };

  it('OFFERS NOTHING WHEN THERE IS NOTHING WEAK TO REPLACE', () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={0} productsWithWeakPhoto={0} />);
    expect(v.text()).not.toMatch(/Wikimedia photo/i);
    expect(v.button('Replace')).toBeUndefined();
    v.unmount();
  });

  it('counts them separately from the ones with no image at all', () => {
    // They HAVE a picture, which is why the other count does not see them.
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={0} productsWithWeakPhoto={4} />);
    expect(v.text()).toMatch(/4 products showing a\s+Wikimedia photo/i);
    expect(v.text()).not.toMatch(/without an image/i);
    expect(v.button('Replace 4 Wikimedia photos')).toBeTruthy();
    v.unmount();
  });

  it('SAYS IT NEVER TOUCHES A PHOTO YOU TOOK', () => {
    // The one mode that writes over an existing picture, so the button says
    // what it will and will not do before it is pressed.
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithWeakPhoto={4} />);
    expect(v.text()).toMatch(/never touches a photo you took/i);
    v.unmount();
  });

  it('THE REPLACE BUTTON ASKS FOR A REPLACE; THE FILL BUTTON DOES NOT', async () => {
    const onBackfillPhotos = vi.fn(async () => result);
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={2}
      productsWithWeakPhoto={4} onBackfillPhotos={onBackfillPhotos} />);

    await act(async () => { click(v.button('Replace 4 Wikimedia photos')); });
    expect(onBackfillPhotos).toHaveBeenLastCalledWith(undefined, true);

    await act(async () => { click(v.button('Find product photos')); });
    expect(onBackfillPhotos).toHaveBeenLastCalledWith(undefined, false);
    v.unmount();
  });

  it('reports how many were replaced', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithWeakPhoto={4}
      onBackfillPhotos={async () => result} />);
    await act(async () => { click(v.button('Replace 4 Wikimedia photos')); });
    expect(v.text()).toMatch(/replaced on 6/);
    v.unmount();
  });

  it('and says nothing about replacing when nothing was', async () => {
    const v = mount(<ShopifyPanel onSyncAll={noop} productsWithoutImage={7}
      onBackfillPhotos={async () => ({ ...result, replaced: 0 })} />);
    await act(async () => { click(v.button('Find product photos')); });
    expect(v.text()).not.toMatch(/replaced on/);
    v.unmount();
  });
});
