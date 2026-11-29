import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoA11yViolations(page: Page, contextLabel: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary })),
  }));
  expect(summary, `WCAG 2.1 AA violations on ${contextLabel}`).toEqual([]);
}

test.describe('WCAG 2.1 AA accessibility & negative requirements', () => {
  test('all static routes pass WCAG 2.1 AA (including real rendered color contrast)', async ({ page }) => {
    const routes = [
      '/',
      '/alerts',
      '/alerts/A-0408',
      '/alerts/A-0407',
      '/residents',
      '/residents/R04',
      '/residents/R05', // low battery resident
      '/residents/R10', // disconnected wristband resident
      '/history',
      '/settings',
      '/non-existent-route',
    ];

    for (const route of routes) {
      await page.goto(route);
      await expect(page.locator('h1')).toBeVisible();
      await expectNoA11yViolations(page, route);
    }
  });

  test('Ward Map filters pass WCAG 2.1 AA and update tab aria-selected', async ({ page }) => {
    await page.goto('/');
    for (const tabName of ['Всички', 'Само тревоги', 'Мои обитатели']) {
      const tab = page.getByRole('tab', { name: tabName });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expectNoA11yViolations(page, `/ (filter: ${tabName})`);
    }
  });

  test('MEDIUM and HIGH FallAlarm modals pass WCAG 2.1 AA, trap focus, and support 1-key ack', async ({ page }) => {
    await page.goto('/settings');

    // 1. Trigger MEDIUM camera fall -> amber modal opens
    await page.getByLabel('Камера засича човек на пода в').selectOption('r101');
    await page.getByRole('button', { name: 'Симулирай падане (камера)' }).click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const goBtn = dialog.getByRole('button', { name: 'Отивам' });
    const openBtn = dialog.getByRole('button', { name: 'Отвори' });
    const hideBtn = dialog.getByRole('button', { name: 'Скрий' });

    // Primary button auto-focused on open (wait for 250ms pop-in animation to finish before measuring contrast)
    await expect(goBtn).toBeFocused();
    await page.waitForTimeout(300);
    await expectNoA11yViolations(page, 'MEDIUM FallAlarm modal');

    // Focus trap: Tab cycles inside modal and never escapes behind backdrop
    await page.keyboard.press('Tab');
    await expect(openBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(hideBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(goBtn).toBeFocused();

    // Shift+Tab cycles backward inside modal
    await page.keyboard.press('Shift+Tab');
    await expect(hideBtn).toBeFocused();

    // Escape closes modal
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // 2. Fuse with wristband impact for R01 (in r101), then return to Ward Map (/) where HIGH modal pops up immediately
    await page.getByLabel('Гривна засича удар при').selectOption('R01');
    await page.getByRole('button', { name: 'Симулирай удар (гривна)' }).click();
    await page.getByRole('link', { name: 'Карта' }).click();

    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('ВИСОКО');
    await expect(goBtn).toBeFocused();
    await page.waitForTimeout(300);
    await expectNoA11yViolations(page, 'HIGH FallAlarm modal');

    // Single-action acknowledgement (НФИ-05): pressing Enter acknowledges & opens alert detail
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/alerts\/A-/);
    await expect(page.getByRole('heading', { name: 'Детайл на тревога' })).toBeVisible();
    await expectNoA11yViolations(page, 'Open HIGH AlertDetailPage');

    // Also audit /alerts with the acknowledged HIGH alert visible
    await page.getByRole('link', { name: 'Тревоги', exact: true }).click();
    await expectNoA11yViolations(page, '/alerts with open alert');
  });

  test('skip link works via keyboard and lands focus on main content', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skipLink = page.getByRole('link', { name: 'Към съдържанието' });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });

  test('zero external cloud requests and zero video elements in staff UI (ФИ-11, ОИ-01, ОИ-02)', async ({ page }) => {
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
        externalRequests.push(req.url());
      }
    });

    // Walk all main flows including triggering alerts
    await page.goto('/');
    await page.getByRole('link', { name: 'Настройки' }).click();
    await page.getByRole('button', { name: 'Изпрати ВИСОКА тревога (камера + гривна)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Отивам' }).click();
    await page.getByRole('button', { name: 'Проверено – добре' }).click();
    await page.getByRole('link', { name: 'Обитатели' }).click();
    await page.getByRole('link', { name: 'История' }).click();

    expect(externalRequests, 'Staff UI must never contact external/cloud servers').toEqual([]);
    expect(await page.locator('video').count()).toBe(0);
    expect(await page.locator('img[src*="/detector/video"]').count()).toBe(0);

    // Negative requirement ОИ-02: never show medical diagnosis terms as observations
    const bodyText = (await page.locator('body').innerText()).toLowerCase();
    for (const forbidden of ['инфаркт', 'инсулт', 'епилепсия', 'тахикардия', 'хипоксия', 'доза', 'лекарство']) {
      expect(bodyText).not.toContain(forbidden);
    }
  });

  test('projector 1280x720 viewport has no horizontal overflow or favicon 404', async ({ page }) => {
    const failed404s: string[] = [];
    page.on('response', (res) => {
      if (res.status() === 404) failed404s.push(res.url());
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await expect(page.locator('h1')).toBeVisible();

    const overflow = await page.evaluate(() => {
      const tableWrap = document.querySelector('.table-wrap');
      const rooms = Array.from(document.querySelectorAll('.room')).filter((el) => el.scrollWidth > el.clientWidth + 1);
      return {
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        tableOverflow: tableWrap ? tableWrap.scrollWidth > tableWrap.clientWidth + 1 : false,
        overflowingRooms: rooms.map((r) => r.textContent?.trim()),
      };
    });

    expect(failed404s).toEqual([]);
    expect(overflow.pageOverflow).toBe(false);
    expect(overflow.tableOverflow).toBe(false);
    expect(overflow.overflowingRooms).toEqual([]);
  });
});
