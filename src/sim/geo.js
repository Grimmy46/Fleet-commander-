// Geography: projection and land test for the region map.
//
// Coastline data is real (Natural Earth 1:10m, public domain); only the
// names shown in the game are fictional.
//
// Projection: Mercator scaled at 25.5 N. It keeps bearings true (north is
// up, a course of 090 is a horizontal line, range rings are circles) and
// distances are within about 3 percent across the region. World units are
// metres: x east, y north, origin at PROJ.lat0 / PROJ.lon0.
import coast from '../data/coast.json' with { type: 'json' };

const R = 6371008.8;
const D2R = Math.PI / 180;

export const PROJ = { lat0: 25.5, lon0: 56.0 };
const K = Math.cos(PROJ.lat0 * D2R);
const mercY = (latDeg) => Math.log(Math.tan(Math.PI / 4 + (latDeg * D2R) / 2));
const Y0 = mercY(PROJ.lat0);

export function ll2xy(lat, lon) {
  return { x: R * K * (lon - PROJ.lon0) * D2R, y: R * K * (mercY(lat) - Y0) };
}

export function xy2ll(x, y) {
  return {
    lat: (2 * Math.atan(Math.exp(y / (R * K) + Y0)) - Math.PI / 2) / D2R,
    lon: PROJ.lon0 + x / (R * K) / D2R
  };
}

// Map metres per real metre at a given map y (1.0 at 25.5 N).
export function mapScaleAtY(y) {
  const lat = 2 * Math.atan(Math.exp(y / (R * K) + Y0)) - Math.PI / 2;
  return K / Math.cos(lat);
}

// Land polygons, projected once.
export const LAND = coast.polygons.map((p) => {
  const n = p.ring.length / 2;
  const xy = new Float64Array(n * 2);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const q = ll2xy(p.ring[i * 2 + 1], p.ring[i * 2]);
    xy[i * 2] = q.x; xy[i * 2 + 1] = q.y;
    if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y;
  }
  return { xy, n, minX, minY, maxX, maxY };
});

export function isLandXY(x, y) {
  for (let k = 0; k < LAND.length; k++) {
    const p = LAND[k];
    if (x < p.minX || x > p.maxX || y < p.minY || y > p.maxY) continue;
    const a = p.xy, n = p.n;
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = a[i * 2], yi = a[i * 2 + 1], xj = a[j * 2], yj = a[j * 2 + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

export function isLand(lat, lon) {
  const p = ll2xy(lat, lon);
  return isLandXY(p.x, p.y);
}

const [minLon, minLat, maxLon, maxLat] = coast.bbox;
const sw = ll2xy(minLat, minLon);
const ne = ll2xy(maxLat, maxLon);
// Ships stay half a degree inside the edge of the data.
const psw = ll2xy(minLat + 0.5, minLon + 0.5);
const pne = ll2xy(maxLat - 0.5, maxLon - 0.5);

export const REGION = {
  // Working name for the strait. Real geography, fictional name.
  name: 'Zafir Strait',
  centre: { lat: 26.3, lon: 56.1 },
  source: coast.source,
  bbox: { minLat, minLon, maxLat, maxLon },
  map: { minX: sw.x, minY: sw.y, maxX: ne.x, maxY: ne.y },
  playable: { minX: psw.x, minY: psw.y, maxX: pne.x, maxY: pne.y }
};

export function inPlayable(x, y) {
  const b = REGION.playable;
  return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
}
