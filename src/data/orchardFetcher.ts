/**
 * Optional OpenStreetMap Overpass API fetcher for `landuse=orchard` polygons
 * (inspects `trees`, `crop`, and `produce` tags to distinguish olive vs. orange groves).
 *
 * Pure data layer: ZERO Three.js imports.
 * Gracefully degrades to an empty list when offline, rate-limited, or timed out
 * so callers always fall back smoothly to satellite imagery and climate region.
 */

const METERS_PER_DEG_LAT = 111320;
function metersPerDegreeLat(): number {
  return METERS_PER_DEG_LAT;
}
function metersPerDegreeLon(latDeg: number): number {
  return METERS_PER_DEG_LAT * Math.cos((latDeg * Math.PI) / 180);
}

export type OrchardCropKind = 'olive' | 'orange' | 'oasis' | 'other';

export interface OrchardPolygon {
  id: number;
  kind: OrchardCropKind;
  polygon: Array<{ lat: number; lon: number }>;
}

const DEFAULT_OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const DEFAULT_TIMEOUT_MS = 6500;

/**
 * Classifies OSM `landuse=orchard` / `natural=oasis` tags (`trees`, `crop`, `produce`) into olive, orange, oasis, or other.
 */
export function classifyOrchardTags(tags: Record<string, string | undefined> | undefined): OrchardCropKind {
  if (!tags) return 'other';
  if (tags.natural === 'oasis' || tags.place === 'oasis') return 'oasis';
  const raw = [tags.trees, tags.crop, tags.produce, tags.species, tags['plant:genus'], tags.name]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();
  if (!raw) return 'other';
  if (
    raw.includes('date') ||
    raw.includes('palm') ||
    raw.includes('phoenix') ||
    raw.includes('dactylifera') ||
    raw.includes('palmier') ||
    raw.includes('dattier') ||
    raw.includes('oasis')
  ) {
    return 'oasis';
  }
  if (
    raw.includes('olive') ||
    raw.includes('olea') ||
    raw.includes('olives') ||
    raw.includes('aceituna')
  ) {
    return 'olive';
  }
  if (
    raw.includes('orange') ||
    raw.includes('citrus') ||
    raw.includes('mandarin') ||
    raw.includes('tangerine') ||
    raw.includes('clementine') ||
    raw.includes('lemon') ||
    raw.includes('grapefruit') ||
    raw.includes('naranja')
  ) {
    return 'orange';
  }
  return 'other';
}

/**
 * Builds the Overpass QL query string for `landuse=orchard` and `natural=oasis` within the given geographic bbox.
 */
export function buildOrchardOverpassQuery(
  latMin: number,
  lonMin: number,
  latMax: number,
  lonMax: number,
): string {
  const bbox = `${latMin.toFixed(5)},${lonMin.toFixed(5)},${latMax.toFixed(5)},${lonMax.toFixed(5)}`;
  return (
    `[out:json][timeout:6];` +
    `(` +
    `way["landuse"="orchard"](${bbox});` +
    `relation["landuse"="orchard"](${bbox});` +
    `way["natural"="oasis"](${bbox});` +
    `relation["natural"="oasis"](${bbox});` +
    `way["landuse"="farmland"]["trees"~"palm|date|phoenix",i](${bbox});` +
    `way["natural"="wood"]["trees"~"palm|date|phoenix",i](${bbox});` +
    `);` +
    `out tags geom;`
  );
}

interface OverpassElement {
  id: number;
  type: 'way' | 'relation' | string;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{ role?: string; geometry?: Array<{ lat: number; lon: number }> }>;
}

/**
 * Pure parser converting an Overpass JSON payload into typed OrchardPolygon records.
 */
export function parseOrchardOverpassResponse(payload: unknown): OrchardPolygon[] {
  if (!payload || typeof payload !== 'object') return [];
  const elements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return [];
  const out: OrchardPolygon[] = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as OverpassElement;
    if (!el || typeof el.id !== 'number') continue;
    const kind = classifyOrchardTags(el.tags);
    if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 3) {
      out.push({ id: el.id, kind, polygon: el.geometry });
    } else if (el.type === 'relation' && Array.isArray(el.members)) {
      for (const m of el.members) {
        if ((m.role === 'outer' || !m.role) && Array.isArray(m.geometry) && m.geometry.length >= 3) {
          out.push({ id: el.id, kind, polygon: m.geometry });
        }
      }
    }
  }
  return out;
}

/**
 * Fetches OSM `landuse=orchard` polygons centered at (lat, lon) covering `sizeM x sizeM`.
 * Returns `[]` cleanly on any network, CORS, timeout, or HTTP error so callers can fall back seamlessly.
 */
export async function fetchOrchardsForArea(
  lat: number,
  lon: number,
  sizeM: number,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<OrchardPolygon[]> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || sizeM <= 0) return [];
  const halfM = sizeM * 0.5;
  const dLat = halfM / metersPerDegreeLat();
  const dLon = halfM / Math.max(1000, metersPerDegreeLon(lat));
  const query = buildOrchardOverpassQuery(lat - dLat, lon - dLon, lat + dLat, lon + dLon);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(DEFAULT_OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const json = await res.json();
    return parseOrchardOverpassResponse(json);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Rasterizes orchard/oasis polygons onto a square grid centered at (centerLat, centerLon) spanning `sizeM`:
 *  0 = none, 1 = olive grove, 2 = orange grove, 3 = palm oasis, 4 = generic orchard (oasis when in hot desert).
 */
export function rasterizeOrchardsToMask(
  orchards: ReadonlyArray<OrchardPolygon>,
  centerLat: number,
  centerLon: number,
  sizeM: number,
  gridSize: number,
): Uint8Array {
  const mask = new Uint8Array(gridSize * gridSize);
  if (orchards.length === 0 || sizeM <= 0 || gridSize < 2) return mask;

  const halfM = sizeM * 0.5;
  const mPerLat = metersPerDegreeLat();
  const mPerLon = Math.max(1000, metersPerDegreeLon(centerLat));

  for (const orch of orchards) {
    if (orch.polygon.length < 3) continue;
    const code = orch.kind === 'olive' ? 1 : orch.kind === 'orange' ? 2 : orch.kind === 'oasis' ? 3 : 4;
    const pts = orch.polygon.map((p) => {
      const wx = (p.lon - centerLon) * mPerLon;
      const wz = -(p.lat - centerLat) * mPerLat;
      return {
        x: ((wx + halfM) / sizeM) * (gridSize - 1),
        y: ((wz + halfM) / sizeM) * (gridSize - 1),
      };
    });
    let minY = gridSize;
    let maxY = -1;
    for (const pt of pts) {
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(gridSize - 1, Math.ceil(maxY));
    for (let py = y0; py <= y1; py++) {
      const sy = py + 0.5;
      const xs: number[] = [];
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i];
        const b = pts[j];
        if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) {
          xs.push(a.x + ((sy - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const row = py * gridSize;
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
        const xEnd = Math.min(gridSize - 1, Math.floor(xs[k + 1] - 0.5));
        for (let px = xStart; px <= xEnd; px++) {
          mask[row + px] = code;
        }
      }
    }
  }
  return mask;
}
