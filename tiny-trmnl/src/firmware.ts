const CATALOG_URL = 'https://trmnl.com/api/firmware';
const ARTIFACT_ORIGIN = 'https://trmnl-fw.s3.us-east-2.amazonaws.com';
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 25 * 60 * 60 * 1000;

type Model = 'og' | 'x';
type Version = [number, number, number];
interface VerifiedRelease {
  version: Version;
  url: string;
  knownVersions: Set<string>;
  verifiedAt: number;
}

// https://trmnl.com/api/firmware publishes production OTA releases. The
// official release workflow maps the native models to these OTA prefixes:
// https://github.com/usetrmnl/trmnl-firmware/blob/v1.8.23/.github/workflows/publish-release-firmware.yml
const models: Record<Model, { catalog: string; slug: string }> = {
  og: { catalog: 'og_png', slug: 'trmnl_og' },
  x: { catalog: 'v2', slug: 'trmnl_x' },
};

function versionParts(value: string | null): Version | undefined {
  if (!value || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value))
    return undefined;
  const [major, minor, patch] = value.split('.').map(Number);
  if (
    major === undefined ||
    minor === undefined ||
    patch === undefined ||
    ![major, minor, patch].every(Number.isSafeInteger)
  )
    return undefined;
  return [major, minor, patch];
}

function newer(candidate: Version, current: Version): boolean {
  for (let i = 0; i < 3; i++) {
    const next = candidate[i];
    const previous = current[i];
    if (next === undefined || previous === undefined) return false;
    if (next !== previous) return next > previous;
  }
  return false;
}

export class FirmwareUpdates {
  private releases: Partial<Record<Model, VerifiedRelease>> = {};
  private refreshing = false;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  start(): void {
    void this.refresh();
    setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS).unref();
  }

  getUpdate(headers: Headers): string | undefined {
    const model = headers.get('model');
    const version = headers.get('fw-version');
    if ((model !== 'og' && model !== 'x') || !version) return undefined;
    const current = versionParts(version);
    const release = this.releases[model];
    if (
      !current ||
      // Older OG and BWRY firmware both identify as "og". X EPDIY builds
      // identify as "x" but do not send the stock X battery gauge headers.
      newer(model === 'og' ? [1, 8, 17] : [1, 8, 16], current) ||
      (model === 'x' &&
        (!headers.has('battery-count') || !headers.has('battery-health'))) ||
      !release ||
      this.now() - release.verifiedAt > MAX_AGE_MS ||
      !release.knownVersions.has(version) ||
      !newer(release.version, current)
    )
      return undefined;
    return release.url;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    // Never serve an old verification while an upstream check is in flight.
    this.releases = {};
    try {
      const response = await fetch(CATALOG_URL, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 200) return;
      const body: unknown = await response.json();
      if (
        !body ||
        typeof body !== 'object' ||
        !('data' in body) ||
        !Array.isArray(body.data)
      )
        return;
      const data: unknown[] = body.data;
      await Promise.all(
        (Object.keys(models) as Model[]).map(async (model) => {
          const release = await this.verifyModel(model, data);
          if (release) this.releases[model] = release;
        }),
      );
    } catch {
      this.releases = {};
    } finally {
      this.refreshing = false;
    }
  }

  private async verifyModel(
    model: Model,
    data: unknown[],
  ): Promise<VerifiedRelease | undefined> {
    const target = models[model];
    const matches = data.filter(
      (entry: unknown) =>
        entry &&
        typeof entry === 'object' &&
        'model' in entry &&
        entry.model === target.catalog,
    );
    if (matches.length !== 1) return undefined;
    const entry = matches[0] as Record<string, unknown>;
    if (typeof entry.latest !== 'string' || !Array.isArray(entry.versions))
      return undefined;
    const version = versionParts(entry.latest);
    const url = `${ARTIFACT_ORIGIN}/${target.slug}/FW${entry.latest}.bin`;
    if (!version || entry.url !== url) return undefined;
    const knownVersions = new Set<string>();
    for (const release of entry.versions as unknown[]) {
      if (
        release &&
        typeof release === 'object' &&
        'version' in release &&
        typeof release.version === 'string' &&
        versionParts(release.version) &&
        'url' in release &&
        release.url ===
          `${ARTIFACT_ORIGIN}/${target.slug}/FW${release.version}.bin`
      )
        knownVersions.add(release.version);
    }
    if (!knownVersions.has(entry.latest)) return undefined;
    try {
      const artifact = await fetch(url, {
        method: 'HEAD',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const size = Number(artifact.headers.get('content-length'));
      if (
        artifact.status !== 200 ||
        artifact.headers.get('content-type') !== 'application/octet-stream' ||
        !Number.isSafeInteger(size) ||
        size <= 0
      )
        return undefined;
      return { version, url, knownVersions, verifiedAt: this.now() };
    } catch {
      return undefined;
    }
  }
}
