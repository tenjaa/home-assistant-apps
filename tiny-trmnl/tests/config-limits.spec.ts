import { expect, test } from '@playwright/test';
import { loadScreenConfigs, parseScreenConfigs } from '../src/config.js';

const screen = {
  screenId: 'screen',
  pluginId: 'calendar',
  refresh: 3600,
};

test('screen refresh fits in a Node timer delay', () => {
  expect(parseScreenConfigs([{ ...screen, refresh: 1 }])[0]?.refresh).toBe(1);
  expect(
    parseScreenConfigs([{ ...screen, refresh: 2_147_483 }])[0]?.refresh,
  ).toBe(2_147_483);
  for (const refresh of [0, -1, 1.5, 2_147_484]) {
    expect(() => parseScreenConfigs([{ ...screen, refresh }])).toThrow(
      '0.refresh',
    );
  }
});

test('screen dimensions accept existing and boundary sizes', () => {
  expect(parseScreenConfigs([screen])[0]?.screenSize).toEqual({
    width: 800,
    height: 480,
  });
  for (const screenSize of [
    { width: 800, height: 480 },
    { width: 1872, height: 1404 },
    { width: 8192, height: 2048 },
    { width: 2048, height: 8192 },
    { width: 4096, height: 4096 },
  ]) {
    expect(
      parseScreenConfigs([{ ...screen, screenSize }])[0]?.screenSize,
    ).toEqual(screenSize);
  }
});

test('screen dimensions reject oversized and invalid sizes', () => {
  for (const screenSize of [
    { width: 8193, height: 1 },
    { width: 1, height: 8193 },
    { width: 8192, height: 2049 },
    { width: 2049, height: 8192 },
    { width: 0, height: 480 },
    { width: 800, height: -1 },
    { width: 800.5, height: 480 },
  ]) {
    expect(() => parseScreenConfigs([{ ...screen, screenSize }])).toThrow(
      '0.screenSize',
    );
  }
});

test('new demo config omits weather', () => {
  const demoPath = test.info().outputPath('demo.json');
  expect(loadScreenConfigs(demoPath).map((item) => item.pluginId)).toEqual([
    'calendar',
  ]);
});
