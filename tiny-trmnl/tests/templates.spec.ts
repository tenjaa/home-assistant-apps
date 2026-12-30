import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { Liquid } from 'liquidjs';

const liquid = new Liquid({ root: resolve('templates'), extname: '.liquid' });

test('calendar event titles and locations are HTML-escaped', async () => {
  const attack = '<img src=x onerror=alert(1)>';
  const html = await liquid.renderFile('calendar', {
    days: [
      {
        header: 'Today',
        entries: [
          {
            title: attack,
            location: attack,
            label: '10:00',
            time: '10:00',
            until: '',
            allDay: false,
          },
        ],
      },
    ],
    calendarStatus: [],
  });

  expect(html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(2);
  expect(html).not.toContain(attack);
});

test('error template values are HTML-escaped', async () => {
  const attack = '<img src=x onerror=alert(1)>';
  const html = await liquid.renderFile('error', {
    errorMessage: attack,
    pluginId: attack,
    screenId: attack,
    renderedAt: attack,
  });

  expect(html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(5);
  expect(html).not.toContain(attack);
});
