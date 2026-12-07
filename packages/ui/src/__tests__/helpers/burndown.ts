import { screen } from '@testing-library/react';

/** The burndown header's end label, matched on its whole text: the gap to the
 *  budget is an element of its own inside it. */
export function findBurndownSubtitle(text: string): Promise<HTMLElement> {
  return screen.findByText((_, element) => element instanceof HTMLElement && element.dataset['testid'] === 'burndown-subtitle' && element.textContent === text);
}
