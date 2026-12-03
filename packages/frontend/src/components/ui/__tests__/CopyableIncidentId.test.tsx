import { act, fireEvent, render, screen } from '@testing-library/react';
import { CopyableIncidentId } from '../CopyableIncidentId';

const FIRST = { source: 'server-body' as const, id: '66666666-6666-4666-8666-666666666666' };
const SECOND = { source: 'server-body' as const, id: '77777777-7777-4777-8777-777777777777' };

describe('CopyableIncidentId', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: jest.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('copies the ID and shows transient confirmation', async () => {
    render(<CopyableIncidentId incident={FIRST} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /copy incident id/i }));
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(FIRST.id);
    expect(screen.getByText('Copied')).toBeInTheDocument();
  });

  it('ignores an obsolete clipboard write that resolves after the incident changed', async () => {
    // Codex P3 round 2: writeText resolving late must not confirm the NEW id
    // while the clipboard still holds the OLD one.
    let resolveWrite: () => void = () => {};
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: jest.fn().mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              resolveWrite = resolve;
            }),
        ),
      },
      configurable: true,
    });

    const { rerender } = render(<CopyableIncidentId incident={FIRST} />);
    fireEvent.click(screen.getByRole('button', { name: /copy incident id/i }));

    rerender(<CopyableIncidentId incident={SECOND} />);
    await act(async () => {
      resolveWrite();
    });

    expect(screen.queryByText('Copied')).not.toBeInTheDocument();
    expect(screen.getByText('Copy')).toBeInTheDocument();
  });

  it('resets the "Copied" confirmation when a NEW incident replaces the old one', async () => {
    // Codex P3: the component stays mounted across failures in the retry
    // banner; a new ID must not inherit the previous confirmation while the
    // clipboard still holds the OLD id.
    const { rerender } = render(<CopyableIncidentId incident={FIRST} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /copy incident id/i }));
    });
    expect(screen.getByText('Copied')).toBeInTheDocument();

    rerender(<CopyableIncidentId incident={SECOND} />);

    expect(screen.getByText(`Server incident ID: ${SECOND.id}`)).toBeInTheDocument();
    expect(screen.queryByText('Copied')).not.toBeInTheDocument();
    expect(screen.getByText('Copy')).toBeInTheDocument();
  });
});
