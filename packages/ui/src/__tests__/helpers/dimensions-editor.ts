import { screen, waitFor } from '@testing-library/react';
import type { userEvent } from '@testing-library/user-event';

/** Opens a built-in dimension's editor from its row in the Dimensions view's
 *  list of enabled dimensions, and waits for the editor's fields. The row is
 *  the one button whose text carries the dimension's field. */
export async function openBuiltInEditor(user: ReturnType<typeof userEvent.setup>, field: string): Promise<void> {
  const row = await waitFor(() => {
    const found = screen.getAllByRole('button').find(b => b.textContent.includes(field));
    if (found === undefined) throw new Error(`${field} row not rendered yet`);
    return found;
  });
  await user.click(row);
  await screen.findByLabelText('Display Label');
}
