import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import * as z from 'zod';

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

export interface ScreenConfig {
  screenId: string;
  refresh: number; // seconds
  pluginId: string;
  pluginConfig: unknown;
  screenSize: ScreenSize;
}

export interface AppConfig {
  baseUrl: string;
  ha: {
    baseUrl: string;
    token: string;
    nighttimeEntity?: string;
  };
}

const ZodAppConfig = z.object({
  baseUrl: z.string().min(1),
  ha: z.object({
    baseUrl: z.string().min(1),
    token: z.string(),
    nighttimeEntity: z
      .string()
      .regex(/^[a-z0-9_]+\.[a-z0-9_]+$/)
      .optional(),
  }),
});

const MAX_REFRESH_SECONDS = Math.floor(2_147_483_647 / 1000);
const MAX_SCREEN_DIMENSION = 8192;
const MAX_SCREEN_PIXELS = 16 * 1024 * 1024;

const ZodScreenConfig = z.object({
  screenId: z.string().min(1),
  refresh: z.int().positive().max(MAX_REFRESH_SECONDS),
  pluginId: z.string().min(1),
  pluginConfig: z.object({}).catchall(z.unknown()).default({}),
  screenSize: z
    .object({
      width: z.int().positive().max(MAX_SCREEN_DIMENSION),
      height: z.int().positive().max(MAX_SCREEN_DIMENSION),
    })
    .refine(({ width, height }) => width * height <= MAX_SCREEN_PIXELS, {
      message: `Screen size must not exceed ${MAX_SCREEN_PIXELS} pixels`,
    })
    .optional()
    .default({
      width: 800,
      height: 480,
    }),
});

const ZodScreenConfigs = z.array(ZodScreenConfig);

const DEMO_SCREEN_CONFIGS: ScreenConfig[] = [
  {
    screenId: 'daily-calendar',
    pluginId: 'calendar',
    refresh: 3600,
    pluginConfig: { calendars: [] },
    screenSize: {
      width: 800,
      height: 480,
    },
  },
];

function formatValidationError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch (error) {
    throw new Error(`Failed to read JSON from ${filePath}: ${error}`);
  }
}

function ensureScreenConfigFile(filePath: string): void {
  if (existsSync(filePath)) {
    return;
  }

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(DEMO_SCREEN_CONFIGS, null, 2)}\n`);
  console.log(
    `[config] No screen config found at ${filePath}. Created demo config with ${DEMO_SCREEN_CONFIGS.length} screens.`,
  );
}

function validateUniqueScreenIds(screenConfigs: ScreenConfig[]): void {
  const seen = new Set<string>();

  for (const screenConfig of screenConfigs) {
    if (seen.has(screenConfig.screenId)) {
      throw new Error(
        `Duplicate screenId found in screen config: ${screenConfig.screenId}`,
      );
    }

    seen.add(screenConfig.screenId);
  }
}

export function parseScreenConfigs(rawScreenConfigs: unknown): ScreenConfig[] {
  let screenConfigs: ScreenConfig[];
  try {
    screenConfigs = ZodScreenConfigs.parse(rawScreenConfigs);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(formatValidationError(error));
    }
    throw error;
  }

  validateUniqueScreenIds(screenConfigs);

  return screenConfigs;
}

export function loadScreenConfigs(screensPath: string): ScreenConfig[] {
  ensureScreenConfigFile(screensPath);

  console.log(`[config] Loading screen configs from ${screensPath}...`);
  const rawScreenConfigs = readJsonFile(screensPath);

  try {
    return parseScreenConfigs(rawScreenConfigs);
  } catch (error) {
    throw new Error(`Invalid screen config in ${screensPath}: ${error}`);
  }
}

export function writeScreenConfigs(
  screensPath: string,
  screenConfigs: readonly unknown[],
): void {
  mkdirSync(dirname(screensPath), { recursive: true });

  const tmpPath = `${screensPath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(screenConfigs, null, 2)}\n`);
  renameSync(tmpPath, screensPath);
  console.log(
    `[config] Stored ${screenConfigs.length} screen config(s) in ${screensPath}`,
  );
}

export function loadRuntimeConfig(
  dataDir = process.env.DATA_DIR ?? '/data',
  screenLoader = loadScreenConfigs,
): {
  appConfig: AppConfig;
  dataDir: string;
  optionsPath: string;
  screenConfigs: ScreenConfig[];
  screensPath: string;
} {
  const optionsPath = join(dataDir, 'options.json');
  const screensPath = join(dataDir, 'screens.json');

  console.log(`[config] Loading add-on options from ${optionsPath}...`);
  const rawAppConfig = readJsonFile(optionsPath);

  let appConfig: AppConfig;
  try {
    appConfig = ZodAppConfig.parse(rawAppConfig);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(
        `Invalid add-on options in ${optionsPath}: ${formatValidationError(error)}`,
      );
    }
    throw error;
  }

  const screenConfigs = screenLoader(screensPath);

  console.log(
    `[config] Config loaded: baseUrl=${appConfig.baseUrl}, screens=${screenConfigs.length}`,
  );

  return {
    appConfig,
    dataDir,
    optionsPath,
    screenConfigs,
    screensPath,
  };
}
