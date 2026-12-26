import { createContext, useContext } from 'react';

// The quote the Sales Presenter was opened from, for the calculators inside it
// (Kyle, 26/12/2026). Opened from a quote, a calculator adds its lines to that
// quote instead of raising another one.
//
//   quoteId          the open quote, or null (opened from a job, or alone)
//   onQuoteUpdated() told after a calculator added to it, so the page behind
//                    shows the new lines
export const PresenterQuoteContext = createContext({ quoteId: null, onQuoteUpdated: null });

export const usePresenterQuote = () => useContext(PresenterQuoteContext);

/**
 * What a guided calculator does with "Add to the quote" (Kyle, 26/12/2026).
 *
 * Every item priced becomes its own line on the SAME quote: the one the
 * presenter was opened from, else the one the first item raised. targetRef
 * holds that quote between items.
 *
 *   another  true: add it and stay, to price the next item
 *
 * Returns 'added' (stay in the calculator) or 'navigated' (gone to the quote).
 */
export async function addToQuote(api, quoteFromBom, opts, { targetRef, ctx, another = false }) {
  const made = await quoteFromBom(api, { ...opts, asQuote: true, quoteId: targetRef.current || ctx?.quoteId || null });
  if (made.quote?.id) targetRef.current = made.quote.id;
  if (ctx?.quoteId) {
    await Promise.resolve(ctx.onQuoteUpdated?.()).catch(() => {});
    return 'added';
  }
  if (another || !targetRef.current) return 'added';
  window.location.href = `/quotes/${targetRef.current}`;
  return 'navigated';
}
