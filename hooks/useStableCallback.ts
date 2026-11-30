import { useCallback, useRef } from 'react';

/**
 * A CALLBACK WHOSE IDENTITY NEVER CHANGES, WHICH ALWAYS CALLS THE LATEST ONE.
 *
 * WHAT THIS IS FOR. `React.memo` compares props by identity, so a memoised
 * child re-renders anyway if any callback it is handed is rebuilt each render
 * — which is what happens to every inline arrow (`onChange={e => …}`) and to
 * every plain function declared in a parent's body. The memo then costs a
 * comparison and saves nothing: decorative, and worse than nothing because it
 * reads as if the problem were solved.
 *
 * `useCallback` is the usual answer and is not enough on its own here. The
 * grid's handlers come down from App as props (`onUpdate={handleUpdateItem}`),
 * and App rebuilds those on every one of ITS renders — including the render
 * caused by the very edit the grid just made. A `useCallback` depending on
 * them would therefore change identity on exactly the keystrokes it is meant
 * to absorb.
 *
 * So the latest function is kept in a ref, updated on every render, and the
 * thing handed downwards is a wrapper created once. Callers always run the
 * current implementation and never see a new identity.
 *
 * THIS IS THE SAME CLASS OF MISTAKE THE DIALOG FOCUS BUG WAS (PR #241), one
 * layer up: work keyed on something that changes every render. There it was
 * an effect re-running because `onClose` was a new arrow each time; here it is
 * a subtree re-rendering because `onUpdate` is. The fix is the same shape —
 * read the moving part through a ref instead of depending on it.
 *
 * WHEN NOT TO USE IT: anywhere the identity SHOULD change, i.e. where a
 * dependency change is meant to re-run an effect or invalidate a memo. This
 * deliberately hides that signal, which is right for event handlers and wrong
 * for derived values.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  // Assigned during render rather than in an effect: a handler fired before
  // effects have flushed (an autofocused field, a synchronous scan) must
  // already see the current one. Writing a ref during render is safe for this
  // — nothing reads it while rendering, so it cannot affect the output.
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}
