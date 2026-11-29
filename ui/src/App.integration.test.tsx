import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { FakeEventSource } from './test/fakeEventSource';
import { StoreProvider } from './data/store';
import Layout from './layout/Layout';
import AlertDetailPage from './pages/AlertDetailPage';
import AlertsPage from './pages/AlertsPage';
import { HistoryPage, NotFoundPage, ResidentsPage, SettingsPage } from './pages/OtherPages';
import ResidentPage from './pages/ResidentPage';
import WardMapPage from './pages/WardMapPage';

// The app starts with no open alerts, only tonight's 5 resolved ones (mock.DEMO_STARTUP_FALLS = false).
// Tests raise alerts through the demo controls on the Settings page, as a presenter would.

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

type User = ReturnType<typeof userEvent.setup>;

const demo = {
  cameraFall: async (user: User, room: string) => {
    await user.selectOptions(screen.getByLabelText('Камера засича човек на пода в'), room);
    await user.click(screen.getByRole('button', { name: 'Симулирай падане (камера)' }));
  },
  bandImpact: async (user: User, residentId: string) => {
    await user.selectOptions(screen.getByLabelText('Гривна засича удар при'), residentId);
    await user.click(screen.getByRole('button', { name: 'Симулирай удар (гривна)' }));
  },
  combinedFall: async (user: User, residentId: string) => {
    await user.selectOptions(screen.getByLabelText('Камера и гривна засичат падане при'), residentId);
    await user.click(screen.getByRole('button', { name: 'Изпрати ВИСОКА тревога (камера + гривна)' }));
  },
};

const nav = (name: string) => screen.getByRole('link', { name });
const badge = (n: number) => screen.getByRole('link', { name: `${n} Тревоги (текущи)` });
const alarm = () => screen.queryByRole('alertdialog');

/** Minimal Web Audio stand-in that records the siren's oscillators. */
function mockAudioContext() {
  const oscillators: {
    type: string;
    frequency: { value: number };
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }[] = [];
  const resume = vi.fn().mockResolvedValue(undefined);
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    setTargetAtTime: vi.fn(),
  });
  const ctor = vi.fn(function (this: unknown) {
    return {
      state: 'suspended',
      currentTime: 0,
      destination: {},
      resume,
      createOscillator: () => {
        const osc = { type: '', frequency: param(), connect: (n: unknown) => n, start: vi.fn(), stop: vi.fn() };
        oscillators.push(osc);
        return osc;
      },
      createGain: () => ({ gain: param(), connect: (n: unknown) => n, disconnect: vi.fn() }),
    };
  });
  vi.stubGlobal('AudioContext', ctor);
  return { ctor, resume, oscillators };
}

/** Records the HTMLAudioElements the detector voice alert creates. */
function mockAudioElement() {
  const instances: { src: string; currentTime: number; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }[] = [];
  const ctor = vi.fn(function (this: unknown, src: string) {
    const el = {
      src,
      currentTime: 0,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
      load: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      removeAttribute: vi.fn(),
    };
    instances.push(el);
    return el;
  });
  vi.stubGlobal('Audio', ctor);
  return { ctor, instances };
}

describe('Opora station UI integration tests', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a fall from the camera detector raises a HIGH alert in the Стая за хакатона', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const audio = mockAudioContext();
    const voice = mockAudioElement();
    const user = userEvent.setup();
    renderAt('/');
    expect(badge(0)).toBeInTheDocument();

    const [es] = FakeEventSource.instances;
    expect(es.url).toBe('/detector/events');
    act(() => es.emit('fall'));

    const dialog = screen.getByRole('alertdialog', { name: 'Студент на Унибит се нуждае от помощ' });
    expect(dialog).toHaveClass('high');
    expect(badge(1)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Студент на Унибит се нуждае от помощ');

    // Detector alerts play the recorded voice message instead of the beeps.
    expect(voice.instances).toHaveLength(1);
    expect(voice.instances[0].src).toBe('/sounds/camera-alert.mp3');
    expect(voice.instances[0].play).toHaveBeenCalledTimes(1);
    expect(audio.oscillators).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Скрий' }));
    expect(voice.instances[0].pause).toHaveBeenCalled();

    // The map marks the Стая за хакатона with an unidentified person
    const plan = screen.getByLabelText('План на етажа');
    expect(within(plan).getByText('Стая за хакатона')).toBeInTheDocument();
    expect(
      within(plan).getByRole('link', { name: 'Неидентифициран човек – Студент на Унибит се нуждае от помощ' }),
    ).toHaveAttribute('href', '/alerts/A-0415');

    // Repeated signals for the same incident don't stack up
    act(() => es.emit('fall'));
    expect(badge(1)).toBeInTheDocument();

    await user.click(nav('Тревоги'));
    expect(
      screen.getByRole('heading', { name: 'Студент на Унибит се нуждае от помощ – Стая за хакатона' }),
    ).toBeInTheDocument();
  });

  it('a closed detector alert does not pop up again after 30 s', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('EventSource', FakeEventSource);
    renderAt('/');

    act(() => FakeEventSource.instances[0].emit('fall', { type: 'fall', id: 'boot-1' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Скрий' }));
    expect(alarm()).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(31_000));
    expect(alarm()).not.toBeInTheDocument(); // the YOLO alert stays closed
    expect(badge(1)).toBeInTheDocument(); // ...but is still open and unacknowledged
    vi.useRealTimers();
  });

  it('an unacknowledged non-detector alert pops up again 30 s after it was closed', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    renderAt('/settings');
    fireEvent.change(screen.getByLabelText('Камера засича човек на пода в'), { target: { value: 'r108' } });
    fireEvent.click(screen.getByRole('button', { name: 'Симулирай падане (камера)' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Скрий' }));
    expect(alarm()).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(31_000));
    expect(screen.getByRole('alertdialog', { name: 'Човек на пода' })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('answering a detector alert tells the detector, so it skips the phone alert', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderAt('/');

    act(() => FakeEventSource.instances[0].emit('fall', { type: 'fall', id: 'boot-1' }));
    expect(fetchMock).not.toHaveBeenCalled(); // nobody has responded yet

    // A second fall in the room before anyone responds joins the same alert
    act(() => FakeEventSource.instances[0].emit('fall', { type: 'fall', id: 'boot-3' }));

    // "Скрий" only hides the popup: not a response
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Скрий' }));
    expect(fetchMock).not.toHaveBeenCalled();

    // "Отивам" on the card is: both incidents are reported, once each
    await user.click(nav('Тревоги'));
    const card = screen.getByRole('heading', { name: /Студент на Унибит се нуждае от помощ/ }).closest('article')!;
    await user.click(within(card).getByRole('button', { name: 'Отивам' }));
    expect(fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body).incident])).toEqual([
      ['/detector/ack', 'boot-1'],
      ['/detector/ack', 'boot-3'],
    ]);

    await user.click(within(card).getByRole('link', { name: 'Отвори' }));
    await user.click(screen.getByRole('button', { name: 'Проверено – добре' }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // closing later doesn't report again
  });

  it('after its one alert the camera is spent: the top bar offers a reset until it is re-armed', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderAt('/');
    expect(screen.queryByRole('button', { name: 'Нулирай камерата' })).toBeNull();

    act(() => FakeEventSource.instances[0].emit('fall', { type: 'fall', id: 'boot-1' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Скрий' }));
    expect(screen.getByText(/Камерата вече изпрати тревога/)).toBeInTheDocument();

    // Detector refuses: the button stays and says so
    await user.click(screen.getByRole('button', { name: 'Нулирай камерата' }));
    expect(fetchMock).toHaveBeenCalledWith('/detector/reset', { method: 'POST' });
    expect(screen.getByText(/Неуспешно/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Нулирай камерата' }));
    expect(screen.queryByRole('button', { name: 'Нулирай камерата' })).toBeNull();

    // Another UI reset it while this one shows it spent: the `armed` event hides it here too
    act(() => FakeEventSource.instances[0].emit('fall', { type: 'fall', id: 'boot-2' }));
    expect(screen.getByRole('button', { name: 'Нулирай камерата' })).toBeInTheDocument();
    act(() => FakeEventSource.instances[0].emit('armed', { type: 'armed' }));
    expect(screen.queryByRole('button', { name: 'Нулирай камерата' })).toBeNull();
  });

  it('renders root App cleanly on / with no open alerts', () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(screen.getByText('Opora')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Карта на отделението' })).toBeInTheDocument();
    expect(badge(0)).toHaveAttribute('href', '/alerts');
    expect(screen.getByText('Мария Георгиева')).toBeInTheDocument();
    expect(alarm()).not.toBeInTheDocument();
  });

  it('WardMapPage renders floor plan and filters vitals table', async () => {
    const user = userEvent.setup();
    renderAt('/');

    const plan = screen.getByLabelText('План на етажа');
    expect(within(plan).getByText('Стая 104')).toBeInTheDocument();
    expect(within(plan).getByText('Баня (обща)')).toBeInTheDocument();
    expect(within(plan).getByText('Коридор')).toBeInTheDocument();
    expect(within(plan).getByText('Сестринска стая')).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(13); // 1 header + 12 residents
    expect(within(table).getByText('Гривната е свалена – няма данни')).toBeInTheDocument();
    // R05's low battery: amber pill in the battery column and a status under the name
    expect(within(table).getByTitle('Ниска батерия – заредете гривната')).toHaveTextContent('9');
    expect(within(table).getByText('НИСКО · Ниска батерия – 9 %')).toBeInTheDocument();
    expect(within(screen.getByLabelText('План на етажа')).getByText('Ниска батерия – 9 %')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Само тревоги' }));
    expect(screen.getByRole('tab', { name: 'Само тревоги' })).toHaveAttribute('aria-selected', 'true');
    expect(within(table).getAllByRole('row')).toHaveLength(1); // header only: nobody has an open alert

    await user.click(screen.getByRole('tab', { name: 'Мои обитатели' }));
    expect(within(table).getAllByRole('row')).toHaveLength(9); // 1 header + 8 assigned to S1
  });

  it('MEDIUM alarm: amber popup with a three-beep alarm that "Скрий" silences', async () => {
    const audio = mockAudioContext();
    const voice = mockAudioElement();
    const user = userEvent.setup();
    renderAt('/settings');

    await demo.cameraFall(user, 'r108');

    const dialog = screen.getByRole('alertdialog', { name: 'Човек на пода' });
    expect(dialog).toHaveClass('alarm-card', 'medium');
    expect(within(dialog).getByText('СРЕДНО')).toBeInTheDocument();
    expect(within(dialog).getByText('Само един сензор – проверете на място.')).toBeInTheDocument();
    expect(within(dialog).getByRole('list', { name: 'Само камера – обитателят не е идентифициран' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Отивам' })).toHaveFocus();

    // The first click unlocked audio; the popup then played a burst of three beeps.
    expect(audio.ctor).toHaveBeenCalledTimes(1);
    expect(audio.resume).toHaveBeenCalled();
    expect(audio.oscillators.map((o) => [o.type, o.frequency.value])).toEqual([['triangle', 784], ['triangle', 784], ['triangle', 784]]);
    expect(audio.oscillators.every((o) => o.start.mock.calls.length === 1)).toBe(true);
    expect(voice.instances).toHaveLength(0); // only YOLO detector alerts use the voice message

    await user.click(within(dialog).getByRole('button', { name: 'Скрий' }));
    expect(alarm()).not.toBeInTheDocument();
    const lastStop = (o: (typeof audio.oscillators)[number]) => o.stop.mock.calls.at(-1)![0] as number;
    expect(audio.oscillators.every((o) => lastStop(o) <= 0.2)).toBe(true); // cut short right away
    expect(badge(1)).toBeInTheDocument(); // hiding the popup does not acknowledge the alert
  });

  it('HIGH alarm takes over from MEDIUM with faster, higher beeps', async () => {
    const audio = mockAudioContext();
    const user = userEvent.setup();
    renderAt('/settings');

    await demo.cameraFall(user, 'r108');
    expect(screen.getByRole('alertdialog')).toHaveClass('medium');

    await demo.combinedFall(user, 'R12');
    const dialog = screen.getByRole('alertdialog', { name: 'Вероятно падане' });
    expect(dialog).toHaveClass('alarm-card', 'high');
    expect(within(dialog).getByText('Е.Т., Обща зала')).toBeInTheDocument();
    expect(within(dialog).getByRole('list', { name: 'Камера + гривна' })).toBeInTheDocument();
    expect(within(dialog).queryByText(/Само един сензор/)).not.toBeInTheDocument();
    expect(within(dialog).getByText('+1 още тревоги')).toBeInTheDocument();

    // Medium beeps cut short, the five-beep HIGH burst started and plays out.
    const lastStop = (o: (typeof audio.oscillators)[number]) => o.stop.mock.calls.at(-1)![0] as number;
    expect(audio.oscillators.map((o) => o.frequency.value)).toEqual([784, 784, 784, 988, 1175, 988, 1175, 988]);
    expect(audio.oscillators.every((o) => o.type === 'triangle')).toBe(true);
    expect(audio.oscillators.slice(0, 3).every((o) => lastStop(o) <= 0.2)).toBe(true);
    expect(audio.oscillators.slice(3).map(lastStop)).toEqual([0.13, 0.27, 0.41, 0.69, 0.83].map((t) => expect.closeTo(t, 5)));
  });

  it('alarm still shows when Web Audio is unavailable, and the chime setting mutes it', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const user = userEvent.setup();
    renderAt('/settings');

    const chime = screen.getByRole('checkbox', { name: /Алармен сигнал/ });
    expect(chime).toBeChecked();
    await user.click(chime);
    expect(chime).not.toBeChecked();

    await demo.cameraFall(user, 'r103');
    expect(screen.getByRole('alertdialog', { name: 'Човек на пода' })).toBeInTheDocument();
  });

  it('AlertsPage lists open alerts by severity and acknowledges inline', async () => {
    const user = userEvent.setup();
    renderAt('/alerts');

    // Starts empty, with tonight's resolved alerts below.
    expect(screen.getByRole('tab', { name: 'Текущи (0)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Няма текущи тревоги.')).toBeInTheDocument();
    const confirmed = screen.getByRole('heading', { name: 'Потвърдени тази нощ' }).closest('section')!;
    expect(within(confirmed).getAllByRole('row')).toHaveLength(6); // 1 header + 5 resolved

    await user.click(nav('Настройки'));
    await demo.cameraFall(user, 'r108');
    await demo.bandImpact(user, 'R06');
    await demo.combinedFall(user, 'R12');
    await user.click(nav('Тревоги'));

    expect(screen.getByRole('tab', { name: 'Текущи (3)' })).toBeInTheDocument();
    const openSection = screen.getByLabelText('Текущи тревоги');
    const headings = within(openSection)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent);
    expect(headings[0]).toBe('Вероятно падане – Е.Т., Обща зала'); // HIGH first
    expect(headings.slice(1).sort()).toEqual(['Рязко моментно внезапно движение – С.Д., Баня', 'Човек на пода – Стая 108']);

    const cameraOnly = within(openSection).getByRole('heading', { name: 'Човек на пода – Стая 108' }).closest('article')!;
    expect(within(cameraOnly).getByText('Обитателят не е идентифициран')).toBeInTheDocument();

    const first = within(openSection).getAllByRole('article')[0];
    expect(within(first).getByText('ВИСОКО')).toBeInTheDocument();
    expect(within(first).getByText('0.91')).toBeInTheDocument();
    await user.click(within(first).getByRole('button', { name: 'Отивам' }));
    expect(within(first).getByRole('button', { name: 'Поета' })).toBeDisabled();
    expect(within(first).getByText(/Пое: Мария Г\./)).toBeInTheDocument();
    expect(badge(3)).toBeInTheDocument(); // acknowledged alerts stay open until resolved

    await user.click(screen.getByRole('tab', { name: /Потвърдени тази нощ/ }));
    expect(screen.queryByLabelText('Текущи тревоги')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Потвърдени тази нощ' })).toBeInTheDocument();
  });

  it('AlertDetailPage shows sensors, vitals and timeline, then acknowledges and resolves', async () => {
    const user = userEvent.setup();
    renderAt('/settings');
    await demo.combinedFall(user, 'R12');

    // "Отвори" on the popup opens the detail without acknowledging.
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Отвори' }));
    expect(screen.getByRole('heading', { name: 'Детайл на тревога' })).toBeInTheDocument();
    expect(alarm()).not.toBeInTheDocument(); // no popup for the alert already on screen
    expect(document.querySelector('video')).toBeNull(); // privacy: no video ever rendered
    expect(screen.getByRole('link', { name: 'Е.Т. (R12) – Обща зала' })).toHaveAttribute('href', '/residents/R12');
    expect(screen.getByText('Камера + гривна')).toBeInTheDocument();
    expect(screen.getByText('Без движение от')).toBeInTheDocument();
    expect(screen.getByText('Пулс')).toBeInTheDocument();
    const timeline = screen.getByRole('heading', { name: 'Хронология на събитието' }).closest('section')!;
    expect(within(timeline).getByText('ВИСОКО')).toBeInTheDocument();
    expect(screen.getByText(/никой не я е поел/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Отивам' }));
    expect(screen.getByText(/Пое: Мария Г\. в/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Отивам' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Проверено – добре' }));
    expect(screen.getByRole('heading', { name: 'Затворена' })).toBeInTheDocument();
    expect(screen.getByText(/от Мария Г\. в/)).toBeInTheDocument();
    expect(badge(0)).toBeInTheDocument();
  });

  it('AlertDetailPage handles band-only, camera-only (anonymous), and missing alerts', () => {
    const { unmount } = renderAt('/alerts/A-0408'); // resolved, band only, R10's band is now off
    expect(screen.getByText('Само гривна, без камера')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Г.К. (R10) – Стая 109' })).toBeInTheDocument();
    expect(screen.getByText('Гривната е свалена – няма данни.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Затворена' })).toBeInTheDocument();
    unmount();

    const { unmount: unmount2 } = renderAt('/alerts/A-0407');
    expect(screen.getByText(/Само камера – обитателят не е идентифициран\. Проверете на място\./)).toBeInTheDocument();
    expect(screen.getByText(/Няма свързана гривна/)).toBeInTheDocument();
    expect(screen.getByText('Проверено – нужда от помощ')).toBeInTheDocument();
    unmount2();

    renderAt('/alerts/NON-EXISTENT');
    expect(screen.getByRole('heading', { name: 'Тревогата не е намерена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Към тревогите' })).toHaveAttribute('href', '/alerts');
  });

  it('ResidentsPage and ResidentPage display connected vitals, disconnected state, and not-found state', () => {
    const { unmount } = renderAt('/residents');
    expect(screen.getByRole('heading', { name: 'Обитатели' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Стая/ })).toHaveLength(12);
    unmount();

    const { unmount: unmount2 } = renderAt('/residents/R04');
    expect(screen.getByRole('heading', { name: 'Обитател – И.П. (R04)' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Отвори тревогата' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Пулс')).toBeInTheDocument();
    expect(screen.getByLabelText('SpO₂')).toBeInTheDocument();
    expect(screen.getByLabelText('Температура на кожата')).toBeInTheDocument();
    expect(screen.getByLabelText('Движение (акселерометър)')).toBeInTheDocument();
    unmount2();

    const { unmount: low } = renderAt('/residents/R05');
    expect(screen.getByText('свързана, батерия 9 % – ниска, заредете гривната')).toBeInTheDocument();
    expect(screen.getByText('НИСКО · Ниска батерия – 9 %')).toBeInTheDocument();
    expect(screen.getByText('Ниска батерия на гривната – 9 %, сменете или заредете')).toBeInTheDocument();
    low();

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
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(6); // 1 header + 5 alerts
    unmount();

    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Страницата не е намерена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Към картата' })).toHaveAttribute('href', '/');
  });

  it('end-to-end demo: camera fall -> anonymous marker -> band fusion -> HIGH popup -> go -> resolve', async () => {
    const user = userEvent.setup();
    renderAt('/settings');

    // 1. Camera sees someone on the floor in Стая 101: MEDIUM, anonymous, announced.
    await demo.cameraFall(user, 'r101');
    expect(badge(1)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Нова тревога, средно ниво: човек на пода, Стая 101.');
    const medium = screen.getByRole('alertdialog', { name: 'Човек на пода' });
    expect(within(medium).getAllByText('Стая 101').length).toBeGreaterThan(0);
    await user.click(within(medium).getByRole('button', { name: 'Скрий' }));

    // 2. The map shows an unidentified-person marker; the hidden popup stays hidden.
    await user.click(nav('Карта'));
    expect(alarm()).not.toBeInTheDocument();
    expect(nav('Неидентифициран човек – Човек на пода')).toHaveAttribute('href', '/alerts/A-0415');

    // 3. R01's band (also in Стая 101) reports an impact: the camera alert is upgraded in place.
    await user.click(nav('Настройки'));
    await demo.bandImpact(user, 'R01');
    expect(badge(1)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Тревога повишена до високо ниво: вероятно падане, Стая 101.');
    // Off the map, a new popup waits a while after the last one was hidden...
    expect(alarm()).not.toBeInTheDocument();

    // ...but on the map it shows straight away, as a new HIGH event with the band's name.
    await user.click(nav('Карта'));
    const high = screen.getByRole('alertdialog', { name: 'Вероятно падане' });
    expect(high).toHaveClass('high');
    expect(within(high).getByText('В.В., Стая 101')).toBeInTheDocument();

    // 4. "Отивам" acknowledges and opens the detail.
    await user.click(within(high).getByRole('button', { name: 'Отивам' }));
    expect(screen.getByRole('heading', { name: 'Детайл на тревога' })).toBeInTheDocument();
    expect(alarm()).not.toBeInTheDocument();
    expect(screen.getByText(/Пое: Мария Г\. в/)).toBeInTheDocument();

    // 5. The resident page links back to the open alert.
    await user.click(screen.getByRole('link', { name: 'В.В. (R01) – Стая 101' }));
    expect(screen.getByRole('link', { name: 'Отвори тревогата' })).toHaveAttribute('href', '/alerts/A-0415');
    await user.click(screen.getByRole('link', { name: 'Отвори тревогата' }));

    // 6. Resolve: nothing left open.
    await user.click(screen.getByRole('button', { name: 'Проверено – нужда от помощ' }));
    expect(screen.getByRole('heading', { name: 'Затворена' })).toBeInTheDocument();
    expect(badge(0)).toBeInTheDocument();
  });
});
