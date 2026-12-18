// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { InterStoreCashPanel } from './InterStoreCashPanel';
import { Location } from '../types';

/**
 * THE SENTENCE SOMEBODY READS WITH THE DRAWER OPEN.
 *
 * Both tills count correctly every day while one of them is permanently short
 * the principal it advanced. Nothing in the app said so, and nothing could:
 * the shortfall is not in any drawer record, it is the gap between two of
 * them. This panel is where it gets said, and the only place a person can act
 * on it.
 *
 * The thing these tests are really protecting is that the button RECORDS a
 * movement that already happened and changes no drawer. A panel that quietly
 * adjusted a till would make every cash count after it meaningless.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const BRAMPTON = 'loc-bram';
const MISSISSAUGA = 'loc-missy';
const locations: Location[] = [
  { id: BRAMPTON, name: 'Brampton', active: true, isDefault: true, createdAt: 1 },
  { id: MISSISSAUGA, name: 'Mississauga', active: true, createdAt: 1 },
];

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLDivElement | null = null;

function mount(ui: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(ui); });
  return {
    text: () => host!.textContent || '',
    button: (label: string) => Array.from(host!.querySelectorAll('button'))
      .find(b => (b.textContent || '').includes(label)) as HTMLButtonElement | undefined,
    input: (n: number) => host!.querySelectorAll('input')[n] as HTMLInputElement,
  };
}
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null; host = null;
  vi.restoreAllMocks();
});

const click = (el: Element | undefined) => {
  if (!el) throw new Error('no such button');
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const type = (el: HTMLInputElement, v: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

const owed = [{ holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 350 }];

describe('saying which till the money is in', () => {
  it('SAYS IT IN THE OWNER\u2019S OWN WORDS', () => {
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations} />);
    expect(v.text()).toContain('Brampton holds $350.00 belonging to Mississauga');
  });

  it('and says the drawers are not wrong, because they are not', () => {
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations} />);
    expect(v.text()).toMatch(/Both drawers are correct/i);
    expect(v.text()).toMatch(/does not change either drawer/i);
  });

  it('SAYS NOTHING AT ALL WHEN NOTHING IS OWED', () => {
    // "All square" on every screen every day is a line people stop reading.
    const v = mount(<InterStoreCashPanel positions={[]} locations={locations} />);
    expect(v.text()).toBe('');
  });

  it('lists both directions when both exist', () => {
    const v = mount(<InterStoreCashPanel locations={locations} positions={[
      { holderId: BRAMPTON, owedToId: MISSISSAUGA, amount: 350 },
      { holderId: MISSISSAUGA, owedToId: BRAMPTON, amount: 120 },
    ]} />);
    expect(v.text()).toContain('Brampton holds $350.00 belonging to Mississauga');
    expect(v.text()).toContain('Mississauga holds $120.00 belonging to Brampton');
  });
});

describe('recording that the cash was carried', () => {
  it('IS OFFERED ONLY TO SOMEBODY WHO MAY DO IT', () => {
    // Owner only, matching firestore.rules' interStoreTransfers block.
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations} />);
    expect(v.button('Record cash handed over')).toBeUndefined();
  });

  it('records the handover the records support', async () => {
    const onRecordTransfer = vi.fn(async (_t: Record<string, unknown>) => {});
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations}
      canRecord onRecordTransfer={onRecordTransfer} />);
    click(v.button('Record cash handed over'));
    await act(async () => { click(v.button('Record')); });

    expect(onRecordTransfer).toHaveBeenCalledTimes(1);
    const sent = onRecordTransfer.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.fromLocationId).toBe(BRAMPTON);
    expect(sent.toLocationId).toBe(MISSISSAUGA);
    expect(sent.amount).toBe(350);                 // prefilled with what is owed
    expect(typeof sent.date).toBe('string');
  });

  it('A PART-PAYMENT IS ALLOWED — an envelope is not always the whole sum', () => {
    const onRecordTransfer = vi.fn(async (_t: Record<string, unknown>) => {});
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations}
      canRecord onRecordTransfer={onRecordTransfer} />);
    click(v.button('Record cash handed over'));
    type(v.input(0), '200');
    act(() => { click(v.button('Record')); });
    expect((onRecordTransfer.mock.calls[0][0] as { amount: number }).amount).toBe(200);
  });

  it('REFUSES MORE THAN IS OWED, and writes nothing', () => {
    // Cash that matches no position is indistinguishable from cash going
    // missing, so the form stops it rather than recording it.
    const onRecordTransfer = vi.fn(async (_t: Record<string, unknown>) => {});
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations}
      canRecord onRecordTransfer={onRecordTransfer} />);
    click(v.button('Record cash handed over'));
    type(v.input(0), '400');
    act(() => { click(v.button('Record')); });
    expect(onRecordTransfer).not.toHaveBeenCalled();
    expect(v.text()).toMatch(/more than is owed/i);
  });

  it('refuses an empty amount', () => {
    const onRecordTransfer = vi.fn(async (_t: Record<string, unknown>) => {});
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations}
      canRecord onRecordTransfer={onRecordTransfer} />);
    click(v.button('Record cash handed over'));
    type(v.input(0), '0');
    act(() => { click(v.button('Record')); });
    expect(onRecordTransfer).not.toHaveBeenCalled();
    expect(v.text()).toMatch(/Enter an amount/i);
  });

  it('a failure to save is shown, not swallowed', async () => {
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations} canRecord
      onRecordTransfer={async () => { throw new Error('Only the owner may do this.'); }} />);
    click(v.button('Record cash handed over'));
    await act(async () => { click(v.button('Record')); });
    expect(v.text()).toMatch(/Only the owner may do this/);
  });

  it('CANCEL WRITES NOTHING', () => {
    const onRecordTransfer = vi.fn(async (_t: Record<string, unknown>) => {});
    const v = mount(<InterStoreCashPanel positions={owed} locations={locations}
      canRecord onRecordTransfer={onRecordTransfer} />);
    click(v.button('Record cash handed over'));
    click(v.button('Cancel'));
    expect(onRecordTransfer).not.toHaveBeenCalled();
    expect(v.button('Record cash handed over')).toBeTruthy();
  });
});
