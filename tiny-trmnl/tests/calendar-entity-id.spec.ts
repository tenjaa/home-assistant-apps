import { mock } from 'node:test';
import { expect, test } from '@playwright/test';
import { HomeAssistantApi } from '../src/home-assistant.ts';
import { ZodCalendarPluginConfig } from '../src/plugins/calendar.ts';

test.afterEach(() => mock.restoreAll());

const invalidIds = [
  '',
  'calendar.',
  'sensor.family',
  'Calendar.family',
  'calendar.Family',
  'calendar.family-name',
  'calendar.fämily',
  ' calendar.family',
  'calendar.family\n',
  'calendar.family/../states',
  'calendar.family%2f..%2fstates',
  'calendar.family?start=evil',
  'calendar.family#fragment',
  'calendar.family.extra',
];

test('calendar configuration accepts only canonical calendar entity IDs', () => {
  for (const entity of ['calendar.a', 'calendar.family_2026', 'calendar.123']) {
    expect(
      ZodCalendarPluginConfig.safeParse({
        calendars: [{ label: 'A', entity }],
      }).success,
    ).toBe(true);
  }
  for (const entity of invalidIds) {
    expect(
      ZodCalendarPluginConfig.safeParse({
        calendars: [{ label: 'A', entity }],
      }).success,
      entity,
    ).toBe(false);
  }
});

test('calendar API rejects invalid IDs without making a request', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () =>
    Response.json([]),
  );
  const api = new HomeAssistantApi('http://home-assistant', 'test-token');
  for (const entity of invalidIds) {
    await expect(api.fetchCalendarEvents(entity), entity).rejects.toThrow();
  }
  expect(fetchMock.mock.callCount()).toBe(0);
});

test('calendar API requests a valid entity as one path segment', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () =>
    Response.json([]),
  );
  const api = new HomeAssistantApi('http://home-assistant', 'test-token');
  await expect(
    api.fetchCalendarEvents('calendar.family_2026'),
  ).resolves.toEqual([]);
  expect(fetchMock.mock.callCount()).toBe(1);
  const [request, options] = fetchMock.mock.calls[0]?.arguments ?? [];
  const url = new URL(String(request));
  expect(url.pathname).toBe('/api/calendars/calendar.family_2026');
  expect([...url.searchParams.keys()]).toEqual(['start', 'end']);
  expect(options?.headers).toEqual({
    Authorization: 'Bearer test-token',
    'Content-Type': 'application/json',
  });
});
