// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MobileCheckout } from './MobileCheckout';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The "Scan / Add" button is the main, thumb-sized CTA on the mobile
// checkout screen. A phone has no wedge-scanner gun, so the field it reads
// is normally empty — handleScan('') was a silent no-op, which from a phone
// in hand reads as "the button does nothing" / "doesn't open the camera"
// (only the small camera icon inside the input did that). This locks in the
// fix: tapping the big button with nothing typed now opens the camera
// directly, same as the icon.

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(ui); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

// MobileCheckout lazy-loads QRScanner (React.lazy + dynamic import) so most
// sessions never pay for the camera code. Pre-warm that import once so the
// per-test act() flush below only has to wait on React's own Suspense
// re-render, not a cold module load racing the assertion.
beforeAll(async () => { await import('./QRScanner'); });

beforeEach(() => {
  (globalThis as any).navigator.mediaDevices = {
    getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
  };
  // happy-dom's real srcObject setter rejects anything that isn't a real
  // MediaStream instance — same workaround ImeiScanner.test.tsx uses so
  // QRScanner's startCamera()/stopCamera() can run without a real camera.
  let srcObjectStash: unknown = null;
  Object.defineProperty(HTMLVideoElement.prototype, 'srcObject', {
    configurable: true,
    get() { return srcObjectStash; },
    set(v) { srcObjectStash = v; },
  });
});

const scanButton = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Scan / Add')) as HTMLButtonElement;

describe('MobileCheckout — "Scan / Add" button', () => {
  it('opens the camera when tapped with an empty scan field (the normal phone-in-hand case)', async () => {
    const { host, unmount } = mount(<MobileCheckout inventory={[]} onComplete={() => {}} />);
    act(() => { scanButton(host).click(); });
    // QRScanner is lazy-loaded via Suspense — flush the dynamic import. The
    // very first import in the whole run takes longer than a couple of
    // microtasks to settle, so wait on a real macrotask rather than just
    // chained promises.
    await act(async () => { await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); });
    expect(host.textContent).toContain('Scan QR / Barcode');
    unmount();
  });

  it('does NOT open the camera when the field already has a value — adds/searches instead', async () => {
    const { host, unmount } = mount(<MobileCheckout inventory={[]} onComplete={() => {}} />);
    const input = host.querySelector('input[inputmode="search"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '123456789012345');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { scanButton(host).click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).not.toContain('Scan QR / Barcode');
    unmount();
  });

  it('the dedicated camera icon still opens the camera directly, unaffected by this change', async () => {
    const { host, unmount } = mount(<MobileCheckout inventory={[]} onComplete={() => {}} />);
    const cameraBtn = host.querySelector('button[aria-label="Scan with camera"]') as HTMLButtonElement;
    act(() => { cameraBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain('Scan QR / Barcode');
    unmount();
  });
});

/**
 * THE PICKER'S SEARCH BOX LOST FOCUS ON EVERY CHARACTER.
 *
 * This dialog is the clearest real instance of the ResponsiveDialog focus bug
 * (see components/responsive.focus.test.tsx): the field carries `autoFocus`,
 * so the caret lands in it — and then every keystroke sets `cx.search`,
 * re-renders this component, gives `onClose` a new identity, re-ran the
 * dialog's focus effect and pulled the caret onto the dialog card. Searching
 * the POS picker from a phone was one character at a time.
 */
describe('MobileCheckout — typing in the Add device picker', () => {
  const openPicker = (host: HTMLElement) => {
    const btn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Device'));
    act(() => { (btn as HTMLButtonElement).click(); });
  };

  it('keeps focus in the search field the whole way through a word', () => {
    const { host, unmount } = mount(<MobileCheckout inventory={[]} onComplete={() => {}} />);
    openPicker(host);
    const field = Array.from(host.querySelectorAll('input'))
      .find(i => i.getAttribute('placeholder') === 'Search or scan…') as HTMLInputElement;
    expect(field).toBeTruthy();
    act(() => { field.focus(); });
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    const word = 'iPhone';
    for (let k = 1; k <= word.length; k++) {
      act(() => {
        setter.call(field, word.slice(0, k));
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(document.activeElement, `after "${word.slice(0, k)}"`).toBe(field);
    }
    expect(field.value).toBe(word);
    unmount();
  });
});

/**
 * THE TAXABLE BOX ON MOBILE MATCHES DESKTOP.
 *
 * Mobile has only the custom-item form's Taxable box — there is no per-line
 * one here — and it reads the SAME computed state (useCheckout's
 * `taxableControl`), so the two screens cannot end up saying different things
 * about the same sale.
 */
describe('MobileCheckout taxable control', () => {
  const openCustom = (host: HTMLElement) => {
    const add = Array.from(host.querySelectorAll('button')).find(b => (b.textContent || '').includes('Custom'));
    expect(add).toBeTruthy();
    act(() => { (add as HTMLButtonElement).click(); });
  };
  const taxLabel = (host: HTMLElement) =>
    Array.from(host.querySelectorAll('label')).find(l => (l.textContent || '').includes('Taxable'));

  it('marks the box as not applying on a cash sale, and keeps it clickable', () => {
    const m = mount(<MobileCheckout inventory={[]} onComplete={() => {}} />);
    openCustom(m.host);
    const label = taxLabel(m.host);
    expect(label).toBeTruthy();
    expect(label!.textContent).toContain('no tax on this cash sale');
    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.checked).toBe(true);
    act(() => { box.click(); });
    expect((taxLabel(m.host)!.querySelector('input') as HTMLInputElement).checked).toBe(false);
    m.unmount();
  });

  /**
   * The summary ROW's wording is asserted on desktop
   * (components/CartSaleView.test.tsx) and at source in
   * domain/taxableControl.test.ts. What is worth pinning here is that mobile
   * reads the same two values rather than printing its own bare "Tax" —
   * which is what it did before, with no reason given at all.
   */
  it('reads the SAME computed values as desktop, not its own wording', () => {
    const src = readFileSync(join(__dirname, 'MobileCheckout.tsx'), 'utf8');
    expect(src).toContain('cx.taxSummary');
    expect(src).toContain('cx.taxableControl');
    // And no hand-rolled label left behind.
    expect(src).not.toMatch(/>Tax<\/span>/);
  });
});
