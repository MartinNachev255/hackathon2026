import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StoreProvider, useStore } from '../data/store';
import FallAlarm from './FallAlarm';

function Harness() {
  const { cameraFall, bandImpact, toggleChime, alerts } = useStore();
  const { pathname } = useLocation();
  return (
    <div>
      <div data-testid="path">{pathname}</div>
      <div data-testid="open-count">{alerts.filter((a) => a.state === 'open').length}</div>
      <div data-testid="acked-count">{alerts.filter((a) => a.state === 'acknowledged').length}</div>
      <button onClick={() => cameraFall('r101')}>cam-r101</button>
      <button onClick={() => bandImpact('R01')}>band-R01</button>
      <button onClick={() => bandImpact('R02')}>band-R02</button>
      <button onClick={toggleChime}>toggle-chime</button>
      <FallAlarm />
    </div>
  );
}

function renderAlarm(initialEntry = '/') {
  return render(
    <StoreProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="*" element={<Harness />} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
}

function mockAudioContext() {
  const oscillators: { type: string; frequency: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  const resume = vi.fn().mockResolvedValue(undefined);
  const ctor = vi.fn(() => ({
    state: 'suspended',
    currentTime: 1,
    destination: {},
    resume,
    createOscillator: () => {
      const osc = {
        type: 'sine',
        frequency: { value: 0, setTargetAtTime: vi.fn() },
        connect: () => ({ connect: () => {} }),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as null | (() => void),
      };
      oscillators.push(osc);
      return osc;
    },
    createGain: () => ({
      gain: {
        value: 0.12,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
      connect: () => ({ connect: () => {} }),
      disconnect: vi.fn(),
    }),
  }));
  vi.stubGlobal('AudioContext', ctor);
  return { ctor, oscillators, resume };
}

describe('FallAlarm modal, siren, and tab title flash', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.title = 'Opora';
  });

  it('does not render when there are no urgent open alerts', () => {
    const audio = mockAudioContext();
    renderAlarm('/');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(audio.ctor).not.toHaveBeenCalled();
  });

  it('shows modal, focuses primary action, plays siren, and acks + navigates on Отивам', async () => {
    const user = userEvent.setup();
    const audio = mockAudioContext();
    renderAlarm('/');

    await user.click(screen.getByRole('button', { name: 'cam-r101' }));

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent('Човек на пода');
    expect(dialog).toHaveTextContent('Стая 101');

    const goBtn = screen.getByRole('button', { name: 'Отивам' });
    expect(goBtn).toHaveFocus();

    // MEDIUM alarm started: a burst of three 784 Hz triangle beeps
    expect(audio.ctor).toHaveBeenCalledTimes(1);
    expect(audio.oscillators.map((o) => [o.type, o.frequency.value])).toEqual([
      ['triangle', 784],
      ['triangle', 784],
      ['triangle', 784],
    ]);

    // Clicking Отивам acknowledges alert, closes popup, stops siren, and navigates to alert detail
    await user.click(goBtn);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/alerts/A-0415');
    expect(screen.getByTestId('acked-count')).toHaveTextContent('1');
    // Beeps are cut short right away (stopped within 0.2 s of currentTime = 1)
    expect(audio.oscillators.every((o) => (o.stop.mock.calls.at(-1)![0] as number) <= 1.2)).toBe(true);
  });

  it('Отвори navigates without acknowledging, and Скрий / Escape dismisses until upgraded to HIGH', async () => {
    const user = userEvent.setup();
    const audio = mockAudioContext();
    renderAlarm('/');

    // Trigger camera fall -> dismiss with Escape
    await user.click(screen.getByRole('button', { name: 'cam-r101' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('alertdialog').parentElement!, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('open-count')).toHaveTextContent('1');

    // Sensor fusion upgrades A-0415 from MEDIUM -> HIGH -> keyOf changes so popup re-opens immediately!
    await user.click(screen.getByRole('button', { name: 'band-R01' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Вероятно падане');
    expect(dialog).toHaveTextContent('В.В., Стая 101');
    // HIGH alarm took over: five faster, higher beeps after the three MEDIUM ones
    expect(audio.oscillators.map((o) => o.frequency.value)).toEqual([784, 784, 784, 988, 1175, 988, 1175, 988]);

    // Clicking Отвори navigates to /alerts/A-0415 without acknowledging
    await user.click(screen.getByRole('button', { name: 'Отвори' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/alerts/A-0415');
    expect(screen.getByTestId('open-count')).toHaveTextContent('1');
    expect(screen.getByTestId('acked-count')).toHaveTextContent('0');
  });

  it('queues multiple urgent alerts, shows +N more counter, and respects chime=false', async () => {
    const user = userEvent.setup();
    const audio = mockAudioContext();
    renderAlarm('/');

    // Disable audio siren first
    await user.click(screen.getByRole('button', { name: 'toggle-chime' }));
    await user.click(screen.getByRole('button', { name: 'cam-r101' }));
    await user.click(screen.getByRole('button', { name: 'band-R02' }));

    // AudioContext may unlock on pointerdown, but no siren oscillators are created when chime=false
    expect(audio.oscillators).toHaveLength(0);
    expect(screen.getByText('+1 още тревоги')).toBeInTheDocument();

    // Both alerts have identical openedAt within the same tick; prepended R02 is shown first, then r101 on dismiss
    expect(screen.getByRole('alertdialog')).toHaveTextContent('М.И., Стая 102');
    await user.click(screen.getByRole('button', { name: 'Скрий' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Стая 101');
    expect(screen.queryByText(/\+\d+ още тревоги/)).not.toBeInTheDocument();
  });

  it('flashes browser tab title while urgent alerts exist and restores original title on resolve/ack', () => {
    vi.useFakeTimers();
    document.title = 'Opora – Табло';
    renderAlarm('/');

    fireEvent.click(screen.getByRole('button', { name: 'cam-r101' }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.title).toBe('⚠ ТРЕВОГА – Opora');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.title).toBe('Opora – Табло');

    // Acknowledging clears urgent queue and restores title
    fireEvent.click(screen.getByRole('button', { name: 'Отивам' }));
    expect(document.title).toBe('Opora – Табло');
  });
});
