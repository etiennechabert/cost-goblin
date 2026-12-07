import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asDimensionId } from '@costgoblin/core/browser';
import type { BuiltInDimension, CostApi, DimensionsConfig } from '@costgoblin/core/browser';
import { MockCostApi } from '../__fixtures__/mock-api.js';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { DimensionsView } from '../views/dimensions.js';
import { openBuiltInEditor } from './helpers/dimensions-editor.js';

/** The Short Description dimension cuts its values to a maximum length, 50
 *  characters unless the dimension sets its own. Its editor has the field for
 *  that, and previews the values at the length typed before anything is
 *  saved. */

const SERVICE: BuiltInDimension = { name: asDimensionId('service'), label: 'Service', field: 'service' };
const SHORT: BuiltInDimension = { name: asDimensionId('short_description'), label: 'Short Description', field: 'short_description' };
const LENGTH = 'Maximum length (characters)';

function renderView(shortDim: BuiltInDimension) {
  const api: CostApi = new MockCostApi();
  const config: DimensionsConfig = { builtIn: [shortDim, SERVICE], tags: [] };
  vi.spyOn(api, 'getDimensionsConfig').mockResolvedValue(config);
  const discover = vi.spyOn(api, 'discoverColumnValues');
  const estimate = vi.spyOn(api, 'estimateRollupGrain');
  const save = vi.spyOn(api, 'saveDimensionsConfig');
  const user = userEvent.setup();
  render(
    <CostApiProvider value={api}>
      <DimensionsView />
    </CostApiProvider>,
  );
  return { discover, estimate, save, user };
}

async function saveAndApply(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await user.click(await screen.findByRole('button', { name: /Apply & rebuild/ }));
}

/** Longer than the length field's debounce. */
function pastDebounce(): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, 600); });
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('BuiltInEditor — Short Description dimension', () => {
  it('previews at the default until a length is typed, then at that length, and saves it', async () => {
    const { discover, save, user } = renderView(SHORT);
    await openBuiltInEditor(user, 'short_description');
    const field = screen.getByLabelText<HTMLInputElement>(LENGTH);
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('50');
    await waitFor(() => { expect(discover).toHaveBeenLastCalledWith('short_description', { maxLength: 50 }); });

    await user.type(field, '30');
    await waitFor(() => { expect(discover).toHaveBeenLastCalledWith('short_description', { maxLength: 30 }); });

    await saveAndApply(user);
    await waitFor(() => { expect(save).toHaveBeenCalledTimes(1); });
    expect(save.mock.calls[0]?.[0].builtIn[0]).toEqual({ ...SHORT, maxLength: 30 });
  });

  it('opens on the saved length, and saves the default as no length at all', async () => {
    const { save, user } = renderView({ ...SHORT, maxLength: 80 });
    await openBuiltInEditor(user, 'short_description');
    const field = screen.getByLabelText<HTMLInputElement>(LENGTH);
    expect(field.value).toBe('80');

    await user.clear(field);
    await user.type(field, '50');
    await saveAndApply(user);
    await waitFor(() => { expect(save).toHaveBeenCalledTimes(1); });
    expect(save.mock.calls[0]?.[0].builtIn[0]).toEqual(SHORT);
  });

  it.each(['9', '201', '30.5', 'forty'])('refuses %s: says why, keeps Save off and the preview where it was', async (typed) => {
    const { discover, save, user } = renderView(SHORT);
    await openBuiltInEditor(user, 'short_description');
    await waitFor(() => { expect(discover).toHaveBeenCalled(); });
    const asked = discover.mock.calls.length;

    await user.type(screen.getByLabelText(LENGTH), typed);
    expect((await screen.findByRole('alert')).textContent).toContain('a whole number from 10 to 200, or empty for 50');
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(saveButton.disabled).toBe(true);
    expect(saveButton.title).toBe('Fix the maximum length first');
    // No preview was asked for text that is no length.
    await pastDebounce();
    expect(discover).toHaveBeenCalledTimes(asked);
    expect(save).not.toHaveBeenCalled();
  });

  // Asked without a length, the main process cuts at the one dimensions.yaml
  // holds: an emptied field has to ask for the default by its number.
  it('previews an emptied field at the default, whatever length is saved, and keeps the last length under text that is none', async () => {
    const { discover, user } = renderView({ ...SHORT, maxLength: 80 });
    await openBuiltInEditor(user, 'short_description');
    const field = screen.getByLabelText(LENGTH);
    await waitFor(() => { expect(discover).toHaveBeenLastCalledWith('short_description', { maxLength: 80 }); });

    await user.clear(field);
    await waitFor(() => { expect(discover).toHaveBeenLastCalledWith('short_description', { maxLength: 50 }); });

    await user.type(field, '30');
    await waitFor(() => { expect(discover).toHaveBeenLastCalledWith('short_description', { maxLength: 30 }); });
    const asked = discover.mock.calls.length;
    await user.type(field, '0');
    await screen.findByRole('alert');
    await pastDebounce();
    expect(discover).toHaveBeenCalledTimes(asked);
  });

  // A shorter cut stores fewer values: the rollup estimate is for one length.
  it('asks for a new rollup estimate once the length changes', async () => {
    const { estimate, user } = renderView(SHORT);
    await openBuiltInEditor(user, 'short_description');
    await waitFor(() => { expect(estimate).toHaveBeenCalled(); });
    const asked = estimate.mock.calls.length;

    await user.type(screen.getByLabelText(LENGTH), '30');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => { expect(estimate.mock.calls.length).toBeGreaterThan(asked); });
    expect(estimate.mock.calls.at(-1)?.[0].builtIn[0]).toEqual({ ...SHORT, maxLength: 30 });
  });

  it('offers no length on another dimension', async () => {
    const { user } = renderView(SHORT);
    await openBuiltInEditor(user, 'service');
    expect(screen.queryByLabelText(LENGTH)).toBeNull();
  });
});
