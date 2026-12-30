const CATALOG_URL = 'https://trmnl.com/api/firmware';
const ARTIFACT_ORIGIN = 'https://trmnl-fw.s3.us-east-2.amazonaws.com';

type Model = 'og' | 'x';

// https://trmnl.com/api/firmware publishes production OTA releases. The
// official release workflow maps the native models to these OTA prefixes:
// https://github.com/usetrmnl/trmnl-firmware/blob/v1.8.23/.github/workflows/publish-release-firmware.yml
const models: Record<Model, { catalog: string; slug: string }> = {
  og: { catalog: 'og_png', slug: 'trmnl_og' },
  x: { catalog: 'v2', slug: 'trmnl_x' },
};

function versionParts(value: string | null): number[] | undefined {
  if (!value || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value))
    return undefined;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : undefined;
}

function newer(candidate: number[], current: number[]): boolean {
  for (let i = 0; i < 3; i++) {
    const next = candidate[i];
    const previous = current[i];
    if (next === undefined || previous === undefined) return false;
    if (next !== previous) return next > previous;
  }
  return false;
}

export async function officialFirmwareUpdate(
  model: string | null,
  version: string | null,
): Promise<string | undefined> {
  if (model !== 'og' && model !== 'x') return undefined;
  const current = versionParts(version);
  if (!current) return undefined;
  const target = models[model];
  try {
    const response = await fetch(CATALOG_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (
      !body ||
      typeof body !== 'object' ||
      !('data' in body) ||
      !Array.isArray(body.data)
    )
      return undefined;
    const matches = body.data.filter(
      (entry: unknown) =>
        entry &&
        typeof entry === 'object' &&
        'model' in entry &&
        entry.model === target.catalog,
    );
    if (matches.length !== 1) return undefined;
    const entry = matches[0] as Record<string, unknown>;
    if (typeof entry.latest !== 'string' || typeof entry.url !== 'string')
      return undefined;
    if (!Array.isArray(entry.versions)) return undefined;
    const versions: unknown[] = entry.versions;
    const knownVersion = (value: string | null) =>
      versions.some(
        (release: unknown) =>
          release !== null &&
          typeof release === 'object' &&
          'version' in release &&
          release.version === value &&
          'url' in release &&
          release.url === `${ARTIFACT_ORIGIN}/${target.slug}/FW${value}.bin`,
      );
    if (!knownVersion(version) || !knownVersion(entry.latest)) return undefined;
    const latest = versionParts(entry.latest);
    if (!latest || !newer(latest, current)) return undefined;
    const url = `${ARTIFACT_ORIGIN}/${target.slug}/FW${entry.latest}.bin`;
    if (entry.url !== url) return undefined;
    const artifact = await fetch(url, {
      method: 'HEAD',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const size = Number(artifact.headers.get('content-length'));
    if (
      !artifact.ok ||
      artifact.headers.get('content-type') !== 'application/octet-stream' ||
      !Number.isSafeInteger(size) ||
      size <= 0
    )
      return undefined;
    return url;
  } catch {
    return undefined;
  }
}
