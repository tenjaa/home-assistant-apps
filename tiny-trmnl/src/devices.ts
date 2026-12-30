import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import * as z from 'zod';

const DeviceLogSchema = z.object({
  receivedAt: z.string(),
  message: z.string().max(4096),
  level: z.string().max(32),
  deviceTime: z.union([z.number(), z.string().max(100)]).optional(),
  source: z.string().max(256).optional(),
});

const DeviceSchema = z.object({
  id: z.string().regex(/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/),
  token: z.string().min(1),
  model: z.string(),
  firmware: z.string(),
  width: z.int().nonnegative(),
  height: z.int().nonnegative(),
  screenId: z.string().nullable(),
  refresh: z.int().min(60).max(86400),
  lastSeen: z.string(),
  battery: z.string(),
  rssi: z.string(),
  logs: z.array(DeviceLogSchema).max(100).default([]),
});

export type Device = z.infer<typeof DeviceSchema>;
export type PublicDevice = Omit<Device, 'token' | 'logs'>;
export type DeviceLog = z.infer<typeof DeviceLogSchema>;

export function normalizeDeviceId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const normalized = id.toUpperCase().replaceAll('-', ':');
  return DeviceSchema.shape.id.safeParse(normalized).success
    ? normalized
    : undefined;
}

export class DeviceStore {
  private devices: Device[];
  private revokedIds: Set<string>;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    const raw: unknown = existsSync(path)
      ? JSON.parse(readFileSync(path, 'utf8'))
      : [];
    const state = Array.isArray(raw)
      ? { devices: z.array(DeviceSchema).parse(raw), revokedIds: [] }
      : z
          .object({
            devices: z.array(DeviceSchema),
            revokedIds: z.array(DeviceSchema.shape.id),
          })
          .parse(raw);
    this.devices = state.devices;
    this.revokedIds = new Set(state.revokedIds);
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(
      temporary,
      `${JSON.stringify({ devices: this.devices, revokedIds: [...this.revokedIds] }, null, 2)}\n`,
      { mode: 0o600 },
    );
    renameSync(temporary, this.path);
  }

  list(): PublicDevice[] {
    return this.devices.map(({ token: _token, logs: _logs, ...device }) => ({
      ...device,
    }));
  }

  get(id: string): Device | undefined {
    return this.devices.find((device) => device.id === id);
  }

  private create(id: string, token: string): Device {
    const device: Device = {
      id,
      token,
      model: '',
      firmware: '',
      width: 0,
      height: 0,
      screenId: null,
      refresh: 900,
      lastSeen: '',
      battery: '',
      rssi: '',
      logs: [],
    };
    this.devices.push(device);
    return device;
  }

  setup(id: string, headers: Headers): Device {
    const device =
      this.get(id) ?? this.create(id, randomBytes(32).toString('hex'));
    this.revokedIds.delete(id);
    this.updateStatus(device, headers);
    return device;
  }

  enrollExisting(
    id: string | undefined,
    token: string | undefined,
    headers: Headers,
  ): Device | undefined {
    if (
      !id ||
      !token ||
      token.length > 512 ||
      this.get(id) ||
      this.revokedIds.has(id)
    )
      return undefined;
    const device = this.create(id, token);
    this.updateStatus(device, headers);
    return device;
  }

  authenticate(
    id: string | undefined,
    token: string | undefined,
  ): Device | undefined {
    const device = id ? this.get(id) : undefined;
    if (!device || !token) return undefined;
    const expected = Buffer.from(device.token);
    const actual = Buffer.from(token);
    return expected.length === actual.length &&
      timingSafeEqual(expected, actual)
      ? device
      : undefined;
  }

  updateStatus(device: Device, headers: Headers): void {
    device.model = headers.get('model') || device.model;
    device.firmware = headers.get('fw-version') || device.firmware;
    for (const dimension of ['width', 'height'] as const) {
      const value = Number(headers.get(dimension));
      if (Number.isInteger(value) && value > 0 && value <= 10000)
        device[dimension] = value;
    }
    device.battery = headers.get('battery-voltage') || device.battery;
    device.rssi = headers.get('rssi') || device.rssi;
    device.lastSeen = new Date().toISOString();
    this.save();
  }

  configure(id: string, screenId: string | null, refresh: number): void {
    const device = this.get(id);
    if (!device) throw new Error('Device not found');
    device.screenId = screenId;
    device.refresh = refresh;
    this.save();
  }

  addLogs(device: Device, logs: DeviceLog[]): void {
    device.logs = [...device.logs, ...logs].slice(-100);
    this.save();
  }

  remove(id: string): void {
    this.devices = this.devices.filter((device) => device.id !== id);
    this.revokedIds.add(id);
    this.save();
  }
}
