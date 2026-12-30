import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono } from 'hono';
import { createDeviceApi } from './device-api.ts';
import { createManagementApp } from './management.ts';
import { requestLogger } from './request-logger.ts';

export function createHttpApps(
  management: Parameters<typeof createManagementApp>[0],
  device: Parameters<typeof createDeviceApi>[0],
  getHtml: (id: string) => string | undefined,
) {
  const publicApp = new Hono();
  const ingressApp = new Hono();
  publicApp.use(requestLogger());
  ingressApp.use(requestLogger());
  ingressApp.use('*', async (c, next) => {
    let address: string | undefined;
    try {
      address = getConnInfo(c).remote.address;
    } catch {
      return c.text('Forbidden', 403);
    }
    if (address !== '172.30.32.2' && address !== '::ffff:172.30.32.2')
      return c.text('Forbidden', 403);
    await next();
  });

  publicApp.route('/', createDeviceApi(device));
  ingressApp.route('/', createManagementApp(management));

  const screens = new Hono();
  screens.get('/api/html/:screenId', (c) => {
    const html = getHtml(c.req.param('screenId'));
    return html === undefined ? c.text('Screen not found', 404) : c.html(html);
  });
  screens.get('/api/image/:screenId', (c) => {
    const image = device.getImage(c.req.param('screenId'));
    return image === undefined
      ? c.text('Screen not found', 404)
      : c.body(new Uint8Array(image), 200, { 'content-type': 'image/png' });
  });
  publicApp.route('/', screens);
  ingressApp.route('/', screens);
  return { publicApp, ingressApp };
}
