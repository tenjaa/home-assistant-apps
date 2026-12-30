import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

const validScreen = {
  screenId: 'daily-calendar',
  pluginId: 'calendar',
  refresh: 3600,
  screenSize: { width: 800, height: 480 },
  pluginConfig: { calendars: [] },
};
const rawInvalid = {
  screenId: 'unsupported',
  pluginId: 'third-party',
  refresh: 3600,
  pluginConfig: null,
  extra: { preserved: '<img src=x onerror="window.compromised=true">' },
};
const invalidMessage =
  '<script>window.compromised=true</script>Unsupported plugin';

async function openManagement(
  page: Page,
  screenConfigs: ({ screenId: string } & Record<string, unknown>)[] = [
    { ...rawInvalid, screenSize: validScreen.screenSize },
    validScreen,
  ],
  invalidScreens: Record<string, { message: string; config: unknown }> = {
    unsupported: { message: invalidMessage, config: rawInvalid },
  },
) {
  const saves: unknown[][] = [];
  const deviceSaves: unknown[] = [];
  const errors: string[] = [];
  let failSave = false;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://management.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/config/screens') {
      if (route.request().method() === 'POST') {
        if (failSave) {
          await route.fulfill({
            status: 500,
            json: { error: 'Storage unavailable' },
          });
          return;
        }
        screenConfigs = route.request().postDataJSON().screenConfigs;
        saves.push(structuredClone(screenConfigs));
        const ids = new Set(screenConfigs.map((screen) => screen.screenId));
        invalidScreens = Object.fromEntries(
          Object.entries(invalidScreens).filter(([id]) => ids.has(id)),
        );
      }
      await route.fulfill({
        json: {
          screenConfigs: screenConfigs.map((screen) => ({
            ...screen,
            screenSize: screen.screenSize ?? validScreen.screenSize,
          })),
          invalidScreens,
        },
      });
    } else if (pathname === '/api/config/devices') {
      if (route.request().method() === 'POST')
        deviceSaves.push(route.request().postDataJSON());
      await route.fulfill({
        json: {
          devices: [
            {
              id: 'device-one',
              model: 'TRMNL',
              width: 800,
              height: 480,
              refresh: 3600,
              screenId: 'unsupported',
            },
          ],
        },
      });
    } else if (pathname === '/api/config/calendars') {
      await route.fulfill({ json: { calendars: [] } });
    } else {
      const filename =
        pathname === '/' ? 'index.html' : pathname.slice('/ui/'.length);
      await route.fulfill({
        body: readFileSync(new URL(`../web/${filename}`, import.meta.url)),
        contentType: filename.endsWith('.js')
          ? 'text/javascript'
          : filename.endsWith('.css')
            ? 'text/css'
            : 'text/html',
      });
    }
  });
  await page.goto('http://management.test/');
  await expect(page.locator('#status')).toHaveText('All changes saved');
  return {
    saves,
    deviceSaves,
    errors,
    failSave: (value: boolean) => {
      failSave = value;
    },
  };
}

test('invalid screens show generic errors and original JSON as safe, read-only text', async ({
  page,
}) => {
  const { errors, deviceSaves } = await openManagement(page);
  await expect(page.locator('#screens button').first()).toContainText(
    'Invalid screen',
  );
  await expect(page.locator('#invalid-message')).toHaveText(invalidMessage);
  await expect(page.locator('#invalid-config')).toHaveText(
    JSON.stringify(rawInvalid, null, 2),
  );
  await expect(
    page.locator('#invalid-screen script, #invalid-screen img'),
  ).toHaveCount(0);
  await expect(page.locator('#form')).toBeHidden();
  await expect(page.locator('#fields')).toHaveAttribute('disabled', '');
  await expect(page.locator('#preview-panel')).toBeHidden();
  await expect(page.locator('#endpoints')).toBeVisible();
  await expect(page.locator('#image-link')).toHaveAttribute(
    'href',
    'api/image/unsupported',
  );
  await expect(page.locator('#html-link')).toHaveAttribute(
    'href',
    'api/html/unsupported',
  );
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await expect(page.getByLabel('Assigned screen')).toHaveValue('unsupported');
  await expect(page.locator('#devices option[value="unsupported"]')).toHaveText(
    'unsupported',
  );
  await page.getByLabel('Assigned screen').selectOption('daily-calendar');
  await page.getByLabel('Assigned screen').selectOption('unsupported');
  await page.getByRole('button', { name: 'Save device', exact: true }).click();
  await expect(page.locator('#device-status')).toContainText('Device saved.');
  expect(deviceSaves).toEqual([
    {
      id: 'device-one',
      screenId: 'unsupported',
      refresh: 3600,
    },
  ]);
  expect(
    await page.evaluate(
      () => (window as Window & { compromised?: boolean }).compromised,
    ),
  ).toBeUndefined();
  expect(errors).toEqual([]);
});

test('saving another screen preserves the full original invalid config and subsequent response metadata', async ({
  page,
}) => {
  const { saves, errors } = await openManagement(page, [
    {
      screenId: 'unsupported',
      pluginId: 'third-party',
      refresh: 3600,
      screenSize: validScreen.screenSize,
      pluginConfig: {},
    },
    validScreen,
  ]);
  await page.getByRole('button', { name: /daily-calendar/ }).click();
  await page
    .getByLabel('Refresh interval (seconds)', { exact: true })
    .fill('7200');
  await page.getByRole('button', { name: /unsupported/ }).click();
  await expect(page.locator('#endpoints')).toBeHidden();
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved.');
  expect(saves).toEqual([[rawInvalid, { ...validScreen, refresh: 7200 }]]);
  await page.getByRole('button', { name: /unsupported/ }).click();
  await expect(page.locator('#invalid-config')).toHaveText(
    JSON.stringify(rawInvalid, null, 2),
  );
  await expect(page.locator('#fields')).toHaveAttribute('disabled', '');
  await expect(page.locator('#endpoints')).toBeVisible();
  await page.getByRole('button', { name: /daily-calendar/ }).click();
  await expect(
    page.getByLabel('Refresh interval (seconds)', { exact: true }),
  ).toBeEnabled();
  expect(errors).toEqual([]);
});

test('saved invalid screens with nonmatching dimensions retain the unavailable assignment warning', async ({
  page,
}) => {
  const { errors } = await openManagement(page, [
    {
      ...rawInvalid,
      screenSize: { width: 1200, height: 800 },
    },
  ]);
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await expect(page.getByLabel('Assigned screen')).toHaveValue('unsupported');
  await expect(page.locator('#devices option[value="unsupported"]')).toHaveText(
    'unsupported (missing or wrong size)',
  );
  expect(errors).toEqual([]);
});

test('invalid deletion is explicit, survives failed save, and persists after retry', async ({
  page,
}) => {
  const state = await openManagement(page, [rawInvalid]);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Delete screen' }).click();
  await expect(page.locator('#invalid-screen')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save all changes' }),
  ).toBeDisabled();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete screen' }).click();
  await expect(page.locator('#empty')).toBeVisible();
  state.failSave(true);
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText(
    'Could not save: Storage unavailable',
  );
  state.failSave(false);
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved.');
  expect(state.saves).toEqual([[]]);
  await page.reload();
  await expect(page.locator('#empty')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('malformed calendar fields without invalid metadata never crash or silently change', async ({
  page,
}) => {
  const malformed = [
    { ...validScreen, screenId: 'null-config', pluginConfig: null },
    {
      ...validScreen,
      screenId: 'bad-calendars',
      pluginConfig: { calendars: [null] },
    },
    { ...validScreen, screenId: 'missing-calendars', pluginConfig: {} },
    {
      ...validScreen,
      screenId: 'string-config',
      pluginConfig: 'not an object',
    },
    { ...validScreen, screenId: 'array-config', pluginConfig: [] },
  ];
  const { saves, errors } = await openManagement(
    page,
    [...malformed, validScreen],
    {},
  );
  for (const screen of malformed) {
    await page
      .getByRole('button', { name: new RegExp(screen.screenId) })
      .click();
    await expect(page.locator('#invalid-config')).toHaveText(
      JSON.stringify(screen, null, 2),
    );
    await expect(page.locator('#form')).toBeHidden();
  }
  await page.getByRole('button', { name: /daily-calendar/ }).click();
  await page
    .getByLabel('Refresh interval (seconds)', { exact: true })
    .fill('7200');
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved.');
  expect(saves).toEqual([[...malformed, { ...validScreen, refresh: 7200 }]]);
  expect(errors).toEqual([]);
});
