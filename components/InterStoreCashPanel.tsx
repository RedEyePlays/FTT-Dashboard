import React, { useState } from 'react';
import { ArrowRightLeft, Check, Loader2 } from 'lucide-react';
import { InterStoreTransfer, Location } from '../types';
import { InterStorePosition, interStorePositionLabel, interStoreTransferProblem } from '../domain/interStore';
import { todayISO } from '../domain/dates';

/**
 * ONE SHOP HOLDING THE OTHER SHOP'S CASH, SAID OUT LOUD BEFORE THE COUNT.
 *
 * Accepting a store-funded drop-off empties one till; settling it fills
 * another. Whenever those are different shops — which is nearly always,
 * because the buyer settles at Brampton — one drawer is permanently short the
 * principal it advanced and the other is permanently over, while both count
 * correctly every single day.
 *
 * WHY IT LIVES HERE, beside the drawer count, rather than in a report: this is
 * the one moment somebody is looking at the float and deciding whether it is
 * right. A number buried in a monthly summary is a number nobody acts on, and
 * the fix is a physical one — an envelope in a car.
 *
 * NOTHING HERE MOVES MONEY BY ITSELF. The position is derived from the
 * settlements every time it is read; the button records that cash was
 * PHYSICALLY carried, which is an event nothing can recompute. A drawer
 * silently adjusted by a derivation is how a cash count stops being evidence
 * of anything.
 */
export const InterStoreCashPanel: React.FC<{
  positions: InterStorePosition[];
  locations: Location[];
  /** Owner only — see firestore.rules' interStoreTransfers block. */
  canRecord?: boolean;
  onRecordTransfer?: (t: Omit<InterStoreTransfer, 'id'>) => Promise<void> | void;
}> = ({ positions, locations, canRecord = false, onRecordTransfer }) => {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOf = (id: string) => locations.find(l => l.id === id)?.name || 'Other store';
  const money = (n: number) => `$${n.toFixed(2)}`;

  // Nothing owed is not a message. A panel that says "all square" on every
  // screen every day is a panel people stop reading.
  if (!positions.length) return null;

  const keyOf = (p: InterStorePosition) => `${p.holderId}->${p.owedToId}`;

  const open = (p: InterStorePosition) => {
    setOpenFor(keyOf(p));
    setAmount(p.amount.toFixed(2));
    setDate(todayISO());
    setNote('');
    setError(null);
  };

  const submit = async (p: InterStorePosition) => {
    const draft = {
      date, fromLocationId: p.holderId, toLocationId: p.owedToId,
      amount: Math.round((Number(amount) || 0) * 100) / 100,
      note: note.trim() || undefined,
    };
    // The SAME guard the domain uses, so the form cannot record a handover
    // the records do not support: cash that matches no position is
    // indistinguishable from cash going missing.
    const problem = interStoreTransferProblem(draft, positions);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await onRecordTransfer?.(draft);
      setOpenFor(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-3">
      <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-semibold text-sm">
        <ArrowRightLeft className="w-4 h-4" />
        Cash sitting in the wrong till
      </div>
      {positions.map(p => (
        <div key={keyOf(p)} className="space-y-2">
          <p className="text-sm text-slate-800 dark:text-slate-100">
            <b>{interStorePositionLabel(p, nameOf, money)}.</b>{' '}
            {nameOf(p.owedToId)} paid for devices the buyer settled at {nameOf(p.holderId)}.
            Both drawers are correct; the money is simply in the other one.
          </p>
          {canRecord && openFor !== keyOf(p) && (
            <button
              onClick={() => open(p)}
              className="px-3 py-1.5 rounded-lg text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white"
            >
              Record cash handed over
            </button>
          )}
          {canRecord && openFor === keyOf(p) && (
            <div className="flex flex-wrap items-end gap-2 bg-white dark:bg-slate-900 rounded-lg p-3 border border-amber-200 dark:border-amber-800">
              <label className="text-xs text-slate-600 dark:text-slate-300">
                Amount
                <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal"
                  className="block w-28 mt-1 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-transparent text-sm" />
              </label>
              <label className="text-xs text-slate-600 dark:text-slate-300">
                Date moved
                <input type="date" value={date} onChange={e => setDate(e.target.value)}
                  className="block mt-1 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-transparent text-sm" />
              </label>
              <label className="text-xs text-slate-600 dark:text-slate-300 flex-1 min-w-[10rem]">
                Note
                <input value={note} onChange={e => setNote(e.target.value)} placeholder="who carried it"
                  className="block w-full mt-1 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-transparent text-sm" />
              </label>
              <button onClick={() => void submit(p)} disabled={busy}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                Record
              </button>
              <button onClick={() => setOpenFor(null)}
                className="px-3 py-2 rounded-lg text-sm border border-slate-300 dark:border-slate-600">
                Cancel
              </button>
            </div>
          )}
        </div>
      ))}
      {error && <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
      <p className="text-xs text-slate-600 dark:text-slate-400">
        Recording a handover does not change either drawer — it says the cash has already moved.
        Count the tills as they are.
      </p>
    </div>
  );
};
