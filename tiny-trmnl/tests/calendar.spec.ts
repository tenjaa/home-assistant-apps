import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { Liquid } from 'liquidjs';
import type { ScreenConfig } from '../src/config.ts';
import type { CalendarEvent, HomeAssistantApi } from '../src/home-assistant.ts';
import { CalendarCache } from '../src/plugins/calendar-cache.ts';
import { PluginFactory } from '../src/plugins/plugin-factory.ts';

const config: ScreenConfig = {
  screenId: 'calendar',
  pluginId: 'calendar',
  refresh: 60,
  screenSize: { width: 800, height: 480 },
  pluginConfig: {
    calendars: [
      { entity: 'calendar.a', label: 'A' },
      { entity: 'calendar.b', label: 'B' },
    ],
  },
};

function event(summary: string): CalendarEvent {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  date.setDate(date.getDate() + 1);
  const end = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return {
    start: { date: day },
    end: { date: end },
    summary,
    description: null,
    location: null,
    uid: null,
    recurrence_id: null,
    rrule: null,
  };
}

test('calendar sources update independently, retain cached timestamps, and recover', async ({
  page,
}) => {
  const failures = new Set<string>();
  const events = new Map([
    ['calendar.a', [event('Old A')]],
    ['calendar.b', [event('Old B')]],
  ]);
  const ha = {
    async fetchCalendarEvents(entity: string) {
      if (failures.has(entity)) throw new Error('Unavailable');
      return events.get(entity) ?? [];
    },
  } as HomeAssistantApi;
  const factory = new PluginFactory(ha);
  const first = (await factory.createScreen(config).getData()) as {
    calendarStatus: { updatedAt: string | null }[];
  };
  const liquid = new Liquid({ root: resolve('templates'), extname: '.liquid' });
  const firstHtml = await liquid.renderFile('calendar', first);
  expect(firstHtml).toContain('Last updated');
  expect(firstHtml).toContain('Old A');
  expect(firstHtml).toContain('Old B');

  failures.add('calendar.a');
  events.set('calendar.b', [event('New B')]);
  const partial = await factory.createScreen(config).getData();
  const partialHtml = await liquid.renderFile('calendar', partial);
  expect(partialHtml).toContain('Old A');
  expect(partialHtml).toContain('New B');
  expect(partialHtml).not.toContain('Old B');
  expect(partialHtml).toContain('Update failed');
  expect(partial).toMatchObject({
    calendarStatus: [
      {
        label: 'A',
        failed: true,
        updatedAt: first.calendarStatus[0]?.updatedAt,
      },
      { label: 'B', failed: false },
    ],
  });

  await page.setViewportSize(config.screenSize);
  await page.setContent(partialHtml);
  await expect(page.getByRole('status')).toContainText('A: Last updated');
  await expect(page.locator('.calendar-warning')).toBeVisible();
  expect(
    await page
      .locator('.calendar-warning')
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize),
      ),
  ).toBeGreaterThanOrEqual(20);
  for (const screenSize of [config.screenSize, { width: 1872, height: 1404 }]) {
    await page.setViewportSize(screenSize);
    const status = await page.getByRole('status').boundingBox();
    const container = await page.locator('.container').boundingBox();
    expect(status).not.toBeNull();
    expect(container?.width).toBeGreaterThan(screenSize.width * 0.95);
    expect(status?.width).toBeGreaterThan(screenSize.width * 0.95);
    expect(status?.y).toBeGreaterThanOrEqual(0);
    expect((status?.y ?? 0) + (status?.height ?? 0)).toBeLessThanOrEqual(
      screenSize.height,
    );
  }

  failures.add('calendar.b');
  const allFailed = await liquid.renderFile(
    'calendar',
    await factory.createScreen(config).getData(),
  );
  expect(allFailed).toContain('Old A');
  expect(allFailed).toContain('New B');
  expect(allFailed).toContain('Update failed');

  failures.clear();
  events.set('calendar.a', [event('New A')]);
  const recovered = await liquid.renderFile(
    'calendar',
    await factory.createScreen(config).getData(),
  );
  expect(recovered).toContain('New A');
  expect(recovered).not.toContain('Update failed');
});

test('calendar cache survives a restart and is isolated by Home Assistant server', async () => {
  const directory = test.info().outputPath('calendar-cache');
  let unavailable = false;
  const ha = {
    async fetchCalendarEvents(entity: string) {
      if (unavailable) throw new Error('Unavailable');
      const { start, end } = event(entity);
      return [{ start, end, summary: entity }];
    },
  } as HomeAssistantApi;
  const first = new PluginFactory(ha, new CalendarCache(directory, 'server-a'));
  const original = await first.createScreen(config).getData();
  unavailable = true;
  const restarted = new PluginFactory(
    ha,
    new CalendarCache(directory, 'server-a'),
  );
  const restored = await restarted.createScreen(config).getData();
  const liquid = new Liquid({ root: resolve('templates'), extname: '.liquid' });
  const html = await liquid.renderFile('calendar', restored);
  expect(html).toContain('calendar.a');
  expect(html).toContain('calendar.b');
  expect(html).toContain('Update failed');
  expect(restored).toMatchObject({
    calendarStatus: (
      original as { calendarStatus: object[] }
    ).calendarStatus.map((status) => ({ ...status, failed: true })),
  });
  const otherServer = new PluginFactory(
    ha,
    new CalendarCache(directory, 'server-b'),
  );
  const otherHtml = await liquid.renderFile(
    'calendar',
    await otherServer.createScreen(config).getData(),
  );
  expect(otherHtml).toContain('No cached data');
  expect(otherHtml).not.toContain('calendar.a');
});

test('a calendar without cached data shows a warning while other sources update', async () => {
  const factory = new PluginFactory({
    async fetchCalendarEvents(entity: string) {
      if (entity === 'calendar.a') throw new Error('Unavailable');
      return [event('Available')];
    },
  } as HomeAssistantApi);
  const liquid = new Liquid({ root: resolve('templates'), extname: '.liquid' });
  const html = await liquid.renderFile(
    'calendar',
    await factory.createScreen(config).getData(),
  );
  expect(html).toContain('Available');
  expect(html).toContain('No cached data');
  expect(html).toContain('Update failed');
});

test('malformed data does not overwrite the cache, but an empty calendar does', async () => {
  let response: unknown = [event('Cached event')];
  const factory = new PluginFactory({
    async fetchCalendarEvents(_entity: string) {
      return response as CalendarEvent[];
    },
  } as HomeAssistantApi);
  const singleCalendar = {
    ...config,
    pluginConfig: { calendars: [{ entity: 'calendar.a', label: 'A' }] },
  };
  const liquid = new Liquid({ root: resolve('templates'), extname: '.liquid' });
  await factory.createScreen(singleCalendar).getData();
  response = [{ summary: 'Malformed' }];
  const stale = await liquid.renderFile(
    'calendar',
    await factory.createScreen(singleCalendar).getData(),
  );
  expect(stale).toContain('Cached event');
  expect(stale).toContain('Update failed');
  response = [];
  const empty = await liquid.renderFile(
    'calendar',
    await factory.createScreen(singleCalendar).getData(),
  );
  expect(empty).not.toContain('Cached event');
  expect(empty).not.toContain('Update failed');
});
