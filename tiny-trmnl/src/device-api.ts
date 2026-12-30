import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as z from 'zod';
import type { ScreenConfig } from './config.ts';
import { type DeviceStore, normalizeDeviceId } from './devices.ts';
import { FirmwareUpdates } from './firmware.ts';

interface DeviceApiServices {
  devices: DeviceStore;
  baseUrl: string;
  getScreens(): ScreenConfig[];
  getImage(id: string): Buffer | undefined;
  firmwareUpdate?(headers: Headers): string | undefined;
  getNighttimeSleepSeconds?(): Promise<number | undefined>;
}

export function createDeviceApi(services: DeviceApiServices): Hono {
  const app = new Hono();
  let firmware: FirmwareUpdates | undefined;
  const images = new Map<
    string,
    { digest: string; filename: string; image: Buffer; screenId: string }
  >();
  const logPayload = z.object({
    logs: z
      .array(
        z.object({
          message: z.string().max(4096),
          level: z.string().max(32).optional(),
          created_at: z.union([z.number(), z.string().max(100)]).optional(),
          source_path: z.string().max(256).optional(),
          source_line: z.number().optional(),
        }),
      )
      .max(200),
  });

  app.get('/api/setup', (c) => {
    const id = normalizeDeviceId(c.req.header('id'));
    if (!id) return c.json({ status: 400, message: 'Invalid device ID' }, 400);
    const device = services.devices.setup(id, c.req.raw.headers);
    return c.json({
      status: 200,
      api_key: device.token,
      friendly_id: id.replaceAll(':', '').slice(-6),
      is_paired: true,
    });
  });

  app.get('/api/display', async (c) => {
    const id = normalizeDeviceId(c.req.header('id'));
    const token = c.req.header('access-token');
    const device =
      services.devices.authenticate(id, token) ??
      services.devices.enrollExisting(id, token, c.req.raw.headers);
    if (!device) return c.json({ status: 401 }, 401);
    services.devices.updateStatus(device, c.req.raw.headers);
    const nighttimeSleep = await services.getNighttimeSleepSeconds?.();
    const screen = services
      .getScreens()
      .find((item) => item.screenId === device.screenId);
    const image = screen && services.getImage(screen.screenId);
    if (
      !screen ||
      !image ||
      !device.width ||
      !device.height ||
      screen.screenSize.width !== device.width ||
      screen.screenSize.height !== device.height ||
      image.length > (device.model.toLowerCase() === 'x' ? 750000 : 90000)
    ) {
      return c.json({ status: 202, refresh_rate: device.refresh });
    }
    const digest = createHash('sha256').update(image).digest('hex');
    let cached = images.get(device.id);
    if (
      !cached ||
      cached.digest !== digest ||
      cached.screenId !== screen.screenId
    ) {
      const screenHash = createHash('sha256')
        .update(screen.screenId)
        .digest('hex')
        .slice(0, 6);
      const timestamp = Math.max(
        Math.floor(Date.now() / 1000),
        cached ? Number(cached.filename.slice(-10)) + 1 : 0,
      );
      cached = {
        digest,
        filename: `screen-${screenHash}-${timestamp}`,
        image,
        screenId: screen.screenId,
      };
      images.set(device.id, cached);
    }
    const configuredUrl = new URL(services.baseUrl);
    const baseUrl = ['localhost', '127.0.0.1', '[::1]'].includes(
      configuredUrl.hostname.toLowerCase(),
    )
      ? new URL(c.req.url).origin
      : services.baseUrl.replace(/\/+$/, '');
    const requestHeaders = c.req.raw.headers;
    let firmwareUrl: string | undefined;
    if (services.firmwareUpdate) {
      firmwareUrl = services.firmwareUpdate(requestHeaders);
    } else if (
      ['og', 'x'].includes(requestHeaders.get('model') ?? '') &&
      requestHeaders.has('fw-version')
    ) {
      if (!firmware) {
        firmware = new FirmwareUpdates();
        firmware.start();
      }
      firmwareUrl = firmware.getUpdate(requestHeaders);
    }
    return c.json({
      status: 0,
      image_url: `${baseUrl}/api/device-image/${encodeURIComponent(device.id)}/${cached.filename}.png`,
      filename: cached.filename,
      refresh_rate: Math.max(device.refresh, nighttimeSleep ?? device.refresh),
      reset_firmware: false,
      update_firmware: !!firmwareUrl,
      firmware_url: firmwareUrl ?? null,
      special_function: 'none',
      temperature_profile: 'default',
    });
  });

  app.get('/api/device-image/:id/:filename', (c) => {
    const id = normalizeDeviceId(c.req.param('id'));
    const device = services.devices.authenticate(
      id,
      c.req.header('access-token'),
    );
    if (!device) return c.json({ status: 401 }, 401);
    const cached = images.get(device.id);
    if (!cached || c.req.param('filename') !== `${cached.filename}.png`)
      return c.notFound();
    return c.body(new Uint8Array(cached.image), 200, {
      'Content-Type': 'image/png',
      'Content-Length': String(cached.image.length),
    });
  });

  app.use('/api/log', bodyLimit({ maxSize: 65536 }));
  app.post('/api/log', async (c) => {
    const device = services.devices.authenticate(
      normalizeDeviceId(c.req.header('id')),
      c.req.header('access-token'),
    );
    if (!device) return c.json({ status: 401 }, 401);
    let payload: z.infer<typeof logPayload>;
    try {
      payload = logPayload.parse(await c.req.json());
    } catch {
      return c.json({ status: 400, message: 'Invalid device logs' }, 400);
    }
    const receivedAt = new Date().toISOString();
    services.devices.addLogs(
      device,
      payload.logs.map((log) => ({
        receivedAt,
        message: log.message,
        level: log.level || 'info',
        deviceTime: log.created_at,
        source: log.source_path
          ? `${log.source_path}${log.source_line === undefined ? '' : `:${log.source_line}`}`.slice(
              0,
              256,
            )
          : undefined,
      })),
    );
    return c.json({ status: 200 });
  });

  return app;
}
