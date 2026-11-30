import { useEffect, useRef } from 'react';

// Shared Escape-to-close handler for hand-rolled modals that don't use
// ResponsiveDialog. Pass the same close function the modal's own
// backdrop/Cancel/X button already calls (e.g. a `requestClose` that guards
// on unsaved changes) — never bypass an existing guard.
//
// THE HANDLER IS READ THROUGH A REF, not depended on. Every caller passes an
// inline arrow, so `[active, onEscape]` tore the keydown listener off the
// document and put it back on EVERY render of every modal using this. Nothing
// visibly broke — unlike ResponsiveDialog's version of the same mistake,
// which also re-focused and ate keystrokes (PR #241) — but it is the same
// shape: work keyed on something that changes every render. The listener is
// now attached once per open and always calls the current handler.
export function useEscapeKey(onEscape: () => void, active: boolean = true): void {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') ref.current(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);
}
