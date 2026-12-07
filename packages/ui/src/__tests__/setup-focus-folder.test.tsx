import type { FocusFolderCheck } from '@costgoblin/core/browser';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { MockCostApi } from '../__fixtures__/mock-api.js';
import { FocusFolderStep } from '../views/setup-focus-folder.js';
import type { FocusFolderStepProps } from '../views/setup-focus-folder.js';

const RETENTION = [
  { days: 90, label: '3 months' },
  { days: 365, label: '12 months' },
];

function renderStep(props?: Partial<FocusFolderStepProps>, prepare?: (api: MockCostApi) => void) {
  const api = new MockCostApi();
  prepare?.(api);
  const onDone = vi.fn();
  const onBack = vi.fn();
  const user = userEvent.setup();
  render(
    <CostApiProvider value={api}>
      <FocusFolderStep
        vendor="azure"
        checkTaken={false}
        takenNames={[]}
        retentionOptions={RETENTION}
        onDone={onDone}
        onBack={onBack}
        {...props}
      />
    </CostApiProvider>,
  );
  return { api, onDone, onBack, user };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

afterEach(cleanup);

describe('FocusFolderStep', () => {
  it('checks the folder the picker returns and says what it holds', async () => {
    const { api, user } = renderStep();
    // Nothing to save until a folder has been read.
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    await screen.findByText('FOCUS data found');
    expect(api.focusFoldersChecked).toEqual(['/Users/me/exports/azure']);
    expect(screen.getByLabelText<HTMLInputElement>('Folder').value).toBe('/Users/me/exports/azure');
    expect(screen.getByText('2 billing periods (2026-04 to 2026-05), 2,300 rows in 2 files')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(false);
  });

  it('leaves the folder alone when the picker is cancelled', async () => {
    const { api, user } = renderStep(undefined, (mock) => { mock.focusFolderPick = null; });
    await user.type(screen.getByLabelText('Folder'), '/data/exports');
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    expect(screen.getByLabelText<HTMLInputElement>('Folder').value).toBe('/data/exports');
    expect(api.focusFoldersChecked).toEqual([]);
  });

  it('refuses a path that is not absolute before asking about it', async () => {
    const { api, user } = renderStep();
    await user.type(screen.getByLabelText('Folder'), 'exports/azure{Enter}');
    expect(screen.getByLabelText('Folder').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('button', { name: 'Check' }).hasAttribute('disabled')).toBe(true);
    expect(api.focusFoldersChecked).toEqual([]);
  });

  it('checks a typed folder on Enter, trimmed', async () => {
    const { api, user } = renderStep();
    await user.type(screen.getByLabelText('Folder'), '  /data/exports {Enter}');
    await screen.findByText('FOCUS data found');
    expect(api.focusFoldersChecked).toEqual(['/data/exports']);
  });

  it('shows why a folder was refused, with the files left out, and offers no save', async () => {
    const check: FocusFolderCheck = {
      ok: false,
      error: 'No FOCUS data found in /data/empty.',
      issues: ['a.csv: no ChargePeriodStart column', 'b.csv: unreadable', 'c.csv: unreadable', 'd.csv: unreadable', 'e.csv: unreadable', 'f.csv: unreadable'],
    };
    const { user } = renderStep(undefined, (mock) => { mock.focusFolderCheck = check; });
    await user.type(screen.getByLabelText('Folder'), '/data/empty');
    await user.click(screen.getByRole('button', { name: 'Check' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('No FOCUS data found in /data/empty.')).toBeDefined();
    expect(within(alert).getByText('a.csv: no ChargePeriodStart column')).toBeDefined();
    // Four issues in full, the rest counted.
    expect(within(alert).queryByText('e.csv: unreadable')).toBeNull();
    expect(within(alert).getByText('And 2 more files left out.')).toBeDefined();
    expect(screen.queryByLabelText('Provider name')).toBeNull();
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows a check that rejects as the reason', async () => {
    const { user } = renderStep(undefined, (mock) => {
      vi.spyOn(mock, 'checkFocusFolder').mockRejectedValue(new Error("Error invoking remote method 'setup:check-focus-folder': Error: The query engine stopped unexpectedly"));
    });
    await user.type(screen.getByLabelText('Folder'), '/data/exports{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('The query engine stopped unexpectedly');
  });

  it('says so when the files are not billed in dollars', async () => {
    const { user } = renderStep(undefined, (mock) => {
      mock.focusFolderCheck = { ok: true, fileCount: 1, periods: [{ period: '2026-05', rows: 10 }], currencies: ['EUR'], issues: ['notes.csv: no ChargePeriodStart column'] };
    });
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    await screen.findByText('1 billing period (2026-05), 10 rows in 1 file');
    expect(screen.getByText(/These files are billed in EUR, and are shown in it\. CostGoblin cannot convert them/)).toBeDefined();
    // A file left out does not block the rest.
    expect(screen.getByText('notes.csv: no ChargePeriodStart column')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(false);
  });

  it('drops the answer once the folder is edited, and ignores a slow one for the old folder', async () => {
    const slow = deferred<FocusFolderCheck>();
    const { api, user } = renderStep(undefined, (mock) => {
      vi.spyOn(mock, 'checkFocusFolder').mockReturnValueOnce(slow.promise);
    });
    await user.type(screen.getByLabelText('Folder'), '/data/old{Enter}');
    await screen.findByText('Reading the folder…');
    await user.type(screen.getByLabelText('Folder'), '-edited');
    expect(screen.queryByText('Reading the folder…')).toBeNull();

    slow.resolve(api.focusFolderCheck);
    await slow.promise;
    await Promise.resolve();
    expect(screen.queryByText('FOCUS data found')).toBeNull();
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(true);
  });

  it('names the source after its vendor, skipping names already taken', async () => {
    const { user } = renderStep({ vendor: 'other', takenNames: ['focus-main'], checkTaken: true });
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    const name = await screen.findByLabelText<HTMLInputElement>('Provider name');
    expect(name.value).not.toBe('focus-main');
    expect(name.value.startsWith('focus-main')).toBe(true);

    // A taken name is refused when adding a provider.
    await user.clear(name);
    await user.type(name, 'focus-main');
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(true);
  });

  it('writes a focus provider on the checked folder with the retention picked', async () => {
    const { api, onDone, user } = renderStep();
    const writeConfig = vi.spyOn(api, 'writeConfig');
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    const retention = await screen.findByRole('group', { name: 'Retention' });
    expect(within(retention).getByRole('button', { name: '12 months' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(within(retention).getByRole('button', { name: '3 months' }));
    await user.click(screen.getByRole('button', { name: 'Complete Setup' }));

    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(1); });
    expect(writeConfig).toHaveBeenCalledWith({ providerName: 'azure-main', type: 'focus', profile: '', dailyBucket: '/Users/me/exports/azure', retentionDays: 90 });
  });

  it('keeps the step open with the reason when the save fails', async () => {
    const { api, onDone, user } = renderStep();
    vi.spyOn(api, 'writeConfig').mockRejectedValue(new Error('EACCES: costgoblin.yaml'));
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    await screen.findByText('FOCUS data found');
    await user.click(screen.getByRole('button', { name: 'Complete Setup' }));

    expect((await screen.findByRole('alert')).textContent).toContain('EACCES: costgoblin.yaml');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Complete Setup' }).hasAttribute('disabled')).toBe(false);
  });

  it('reopens on a configured provider: its folder checked at once, its name and window kept', async () => {
    const { api, user } = renderStep({ initialFolder: '/Users/me/exports/azure', fixedName: 'azure-main', existingRetentionDays: 400, onBack: undefined });
    const writeConfig = vi.spyOn(api, 'writeConfig');
    await screen.findByText('FOCUS data found');
    expect(api.focusFoldersChecked).toEqual(['/Users/me/exports/azure']);
    // The name is shown, not editable, and a hand-tuned window is still a choice.
    expect(screen.queryByRole('textbox', { name: 'Provider name' })).toBeNull();
    expect(screen.getByText('azure-main')).toBeDefined();
    expect(screen.getByRole('button', { name: '400 days' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('← Back')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Complete Setup' }));
    await waitFor(() => { expect(writeConfig).toHaveBeenCalledTimes(1); });
    expect(writeConfig).toHaveBeenCalledWith({ providerName: 'azure-main', type: 'focus', profile: '', dailyBucket: '/Users/me/exports/azure', retentionDays: 400 });
  });
});
