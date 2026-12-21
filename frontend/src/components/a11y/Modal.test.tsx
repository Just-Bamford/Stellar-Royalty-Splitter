import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AccessibleModal } from './AccessibleModal';

describe('AccessibleModal async operations', () => {
  function renderModal(onConfirm: () => void | Promise<void>, onClose = vi.fn()) {
    return {
      onClose,
      ...render(
        <AccessibleModal
          isOpen
          title="Save changes"
          onClose={onClose}
          onConfirm={onConfirm}
        >
          <p>Modal content</p>
        </AccessibleModal>,
      ),
    };
  }

  it('shows a spinner and disables all actions while confirming', async () => {
    let resolveConfirm: () => void = () => undefined;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    renderModal(onConfirm);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const saveButton = await screen.findByRole('button', { name: 'Saving…' });
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close modal' })).toBeDisabled();

    fireEvent.click(saveButton);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    resolveConfirm();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved successfully.'));
  });

  it('closes after a successful confirmation', async () => {
    const onClose = vi.fn();
    renderModal(vi.fn().mockResolvedValue(undefined), onClose);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('shows the error and allows retrying after a failed confirmation', async () => {
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    renderModal(onConfirm, onClose);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Network error');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
