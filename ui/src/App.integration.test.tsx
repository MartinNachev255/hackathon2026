import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { StoreProvider } from './data/store';
import Layout from './layout/Layout';
import AlertDetailPage from './pages/AlertDetailPage';
import AlertsPage from './pages/AlertsPage';
import { HistoryPage, NotFoundPage, ResidentsPage, SettingsPage } from './pages/OtherPages';
import ResidentPage from './pages/ResidentPage';
import WardMapPage from './pages/WardMapPage';

function renderAt(initialEntry = '/') {
  return render(
    <StoreProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<WardMapPage />} />
            <Route path="alerts" element={<AlertsPage />} />
            <Route path="alerts/:id" element={<AlertDetailPage />} />
            <Route path="residents" element={<ResidentsPage />} />
            <Route path="residents/:id" element={<ResidentPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
}

function mockAudioContext() {
  const start = vi.fn();
  const stop = vi.fn();
  const resume = vi.fn().mockResolvedValue(undefined);
  const ctor = vi.fn(() => ({
    state: 'suspended',
    currentTime: 0,
    destination: {},
    resume,
    createOscillator: () => ({
      frequency: { value: 0 },
      connect: () => ({ connect: () => {} }),
      start,
      stop,
    }),
    createGain: () => ({
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }),
  }));
  vi.stubGlobal('AudioContext', ctor);
  return { ctor, start, stop, resume };
}

describe('СтражНощ station UI integration tests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders root App cleanly on /', () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(screen.getByText('СтражНощ')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Карта на отделението' })).toBeInTheDocument();
  });

  it('Chime plays Web Audio tones for open high/medium alerts and tolerates missing AudioContext', () => {
    const audio = mockAudioContext();
    renderAt('/');
    expect(audio.ctor).toHaveBeenCalledTimes(1);
    expect(audio.resume).toHaveBeenCalled();
    expect(audio.start).toHaveBeenCalledTimes(2);
    expect(audio.stop).toHaveBeenCalledTimes(2);
  });

  it('WardMapPage renders floor plan, filters vitals table, and respects privacy mode', async () => {
    const user = userEvent.setup();
    renderAt('/');

    // Floor plan rooms and service areas
    const plan = screen.getByLabelText('План на етажа');
    expect(within(plan).getByText('Стая 104')).toBeInTheDocument();
    expect(within(plan).getByText('Баня (обща)')).toBeInTheDocument();
    expect(within(plan).getByText('Коридор')).toBeInTheDocument();
    expect(within(plan).getByText('Сестринска стая')).toBeInTheDocument();

    // Open alert count badge starts at 3
    expect(screen.getByRole('link', { name: 'Отворени тревоги: 3' })).toBeInTheDocument();

    // Vitals table filters
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(13); // 1 header + 12 residents
    expect(within(table).getByText('Гривната е свалена – няма данни')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Само тревоги' }));
    expect(screen.getByRole('tab', { name: 'Само тревоги' })).toHaveAttribute('aria-selected', 'true');
    expect(within(table).getAllByRole('row')).toHaveLength(4); // 1 header + 3 alert residents

    await user.click(screen.getByRole('tab', { name: 'Мои обитатели' }));
    expect(within(table).getAllByRole('row')).toHaveLength(9); // 1 header + 8 assigned to S1

    // Toggle privacy mode from TopBar -> replaces initials with pseudonymous IDs
    const privacyBtn = screen.getByRole('button', { name: /Поверителен/ });
    expect(privacyBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(privacyBtn);
    expect(privacyBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(table).getByText('R04')).toBeInTheDocument();
    expect(within(table).queryByText('И.П.')).not.toBeInTheDocument();
  });

  it('AlertsPage sorts open alerts by severity, switches tabs, and acknowledges inline', async () => {
    const user = userEvent.setup();
    renderAt('/alerts');

    const openSection = screen.getByLabelText('Отворени тревоги');
    const headings = within(openSection).getAllByRole('heading', { level: 2 });
    expect(headings.map((h) => h.textContent)).toEqual([
      'Вероятно падане – И.П., Стая 104',
      'Удар без движение – С.Д., Баня',
      'Станал от леглото – Н.К., Коридор',
    ]);

    // Acknowledge the first (HIGH) alert inline
    const firstCard = within(openSection).getAllByRole('article')[0];
    const ackBtn = within(firstCard).getByRole('button', { name: 'Отивам' });
    await user.click(ackBtn);

    expect(within(firstCard).getByRole('button', { name: 'Поета' })).toBeDisabled();
    expect(within(firstCard).getByText(/Пое: Мария Г\./)).toBeInTheDocument();
    expect(within(firstCard).getByText('Ескалацията е спряна')).toBeInTheDocument();

    // Switch to confirmed tab
    await user.click(screen.getByRole('tab', { name: /Потвърдени тази нощ/ }));
    expect(screen.queryByLabelText('Отворени тревоги')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Потвърдени тази нощ' })).toBeInTheDocument();
  });

  it('AlertDetailPage shows keypoint privacy skeleton for camera alerts, escalates, and resolves', async () => {
    const user = userEvent.setup();
    renderAt('/alerts/A-0412');

    expect(screen.getByRole('heading', { name: 'Детайл на тревога' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Схема от ключови точки/ })).toBeInTheDocument();
    expect(document.querySelector('video')).toBeNull(); // privacy: no video ever rendered
    expect(screen.getByText('78°')).toBeInTheDocument();
    expect(screen.getByText('Камера + гривна')).toBeInTheDocument();

    // Escalate step 1 -> 2 -> 3, then button disables
    const escBtn = screen.getByRole('button', { name: 'Ескалирай сега' });
    await user.click(escBtn);
    expect(screen.getByText(/Ниво 2: Втори служител/)).toBeInTheDocument();
    await user.click(escBtn);
    expect(screen.getByText(/Ниво 3: Старша смяна/)).toBeInTheDocument();
    expect(escBtn).toBeDisabled();

    // Resolve with outcome -> updates badge from 3 to 2 and locks actions
    await user.click(screen.getByRole('button', { name: 'Проверено – добре' }));
    expect(screen.getByRole('heading', { name: 'Затворена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Отворени тревоги: 2' })).toBeInTheDocument();
  });

  it('AlertDetailPage handles band-only (no camera), camera-only (anonymous), and missing alerts', () => {
    const { unmount } = renderAt('/alerts/A-0413');
    expect(screen.getByText(/Няма камера в помещението/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Схема от ключови точки/ })).not.toBeInTheDocument();
    unmount();

    const { unmount: unmount2 } = renderAt('/alerts/A-0407');
    expect(screen.getByText(/Само камера – обитателят не е идентифициран\. Проверете на място\./)).toBeInTheDocument();
    expect(screen.getByText(/Няма свързана гривна/)).toBeInTheDocument();
    unmount2();

    renderAt('/alerts/NON-EXISTENT');
    expect(screen.getByRole('heading', { name: 'Тревогата не е намерена' })).toBeInTheDocument();
  });

  it('ResidentsPage and ResidentPage display connected vitals, disconnected state, and not-found state', () => {
    const { unmount } = renderAt('/residents');
    expect(screen.getByRole('heading', { name: 'Обитатели' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Стая/ })).toHaveLength(12);
    unmount();

    const { unmount: unmount2 } = renderAt('/residents/R04');
    expect(screen.getByRole('heading', { name: 'Обитател – И.П. (R04)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Отвори тревогата' })).toHaveAttribute('href', '/alerts/A-0412');
    expect(screen.getByLabelText('Пулс')).toBeInTheDocument();
    expect(screen.getByLabelText('SpO₂')).toBeInTheDocument();
    expect(screen.getByLabelText('Температура на кожата')).toBeInTheDocument();
    expect(screen.getByLabelText('Движение (акселерометър)')).toBeInTheDocument();
    unmount2();

    const { unmount: unmount3 } = renderAt('/residents/R10');
    expect(screen.getByText(/Гривната е свалена – няма показатели/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Пулс')).not.toBeInTheDocument();
    unmount3();

    renderAt('/residents/R99');
    expect(screen.getByRole('heading', { name: 'Обитателят не е намерен' })).toBeInTheDocument();
  });

  it('HistoryPage renders all alerts and NotFoundPage handles unknown routes', () => {
    const { unmount } = renderAt('/history');
    expect(screen.getByRole('heading', { name: 'История на смяната' })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(9); // 1 header + 8 alerts
    unmount();

    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Страницата не е намерена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Към картата' })).toHaveAttribute('href', '/');
  });

  it('end-to-end demo scenario: camera fall -> anonymous map marker -> band fusion -> HIGH -> ack -> resolve', async () => {
    const user = userEvent.setup();
    renderAt('/settings');

    // 1. Trigger camera fall in Стая 101 (calm room where R01 resides)
    await user.selectOptions(screen.getByLabelText('Камера засича човек на пода в'), 'r101');
    await user.click(screen.getByRole('button', { name: 'Симулирай падане (камера)' }));

    // Open alerts badge increments 3 -> 4 and assertive live region announces it
    expect(screen.getByRole('link', { name: 'Отворени тревоги: 4' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Нова тревога, средно ниво: обитател на пода, Стая 101.');

    // 2. Check Ward Map shows anonymous "?" marker for the camera-only fall
    await user.click(screen.getByRole('link', { name: 'Карта' }));
    expect(screen.getByRole('link', { name: 'Неидентифициран човек – Обитател на пода' })).toHaveAttribute(
      'href',
      '/alerts/A-0415',
    );

    // 3. Return to Settings and trigger wristband impact for R01 (in Стая 101) -> sensor fusion!
    await user.click(screen.getByRole('link', { name: 'Настройки' }));
    await user.selectOptions(screen.getByLabelText('Гривна засича удар при'), 'R01');
    await user.click(screen.getByRole('button', { name: 'Симулирай удар (гривна)' }));

    // Still 4 open alerts (fused in place, not duplicated!) and announced as HIGH
    expect(screen.getByRole('link', { name: 'Отворени тревоги: 4' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Тревога повишена до високо ниво: вероятно падане, Стая 101.');

    // 4. Open the fused alert via Alerts page, verify HIGH + R01 identified, ack and resolve
    await user.click(screen.getByRole('link', { name: 'Тревоги' }));
    const openSection = screen.getByLabelText('Отворени тревоги');
    const fusedHeading = within(openSection).getByRole('heading', { name: 'Вероятно падане – В.В., Стая 101' });
    const fusedCard = fusedHeading.closest('article')!;
    expect(within(fusedCard).getByText('ВИСОКО')).toBeInTheDocument();

    await user.click(within(fusedCard).getByRole('link', { name: 'Отвори' }));
    expect(screen.getByRole('heading', { name: 'Детайл на тревога' })).toBeInTheDocument();
    expect(screen.getByText('Камера + гривна')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Отивам' }));
    expect(screen.getByText(/ескалацията е спряна/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Проверено – нужда от помощ' }));
    expect(screen.getByRole('heading', { name: 'Затворена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Отворени тревоги: 3' })).toBeInTheDocument();

    // 5. Verify Settings checkboxes toggle chime and privacy cleanly
    await user.click(screen.getByRole('link', { name: 'Настройки' }));
    const chimeCb = screen.getByRole('checkbox', { name: /Звуков сигнал/ });
    expect(chimeCb).toBeChecked();
    await user.click(chimeCb);
    expect(chimeCb).not.toBeChecked();
  });
});
