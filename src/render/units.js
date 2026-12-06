// Number and position formatting shared by the map and the HUD.
export const NM = 1852;

export function pad(n, w) { return String(n).padStart(w, '0'); }

// 26.2083 -> 26°12.5'N
export function fmtLat(lat, dec = 1) {
  const a = Math.abs(lat); let d = Math.floor(a); let m = (a - d) * 60;
  if (+m.toFixed(dec) >= 60) { d += 1; m = 0; }
  return `${pad(d, 2)}°${m.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}'${lat >= 0 ? 'N' : 'S'}`;
}

export function fmtLon(lon, dec = 1) {
  const a = Math.abs(lon); let d = Math.floor(a); let m = (a - d) * 60;
  if (+m.toFixed(dec) >= 60) { d += 1; m = 0; }
  return `${pad(d, 3)}°${m.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}'${lon >= 0 ? 'E' : 'W'}`;
}

export function fmtBearing(rad) {
  let d = Math.round((rad * 180) / Math.PI) % 360;
  if (d < 0) d += 360;
  return pad(d, 3) + '°';
}

export function fmtRangeNm(metres) {
  const nm = metres / NM;
  return (nm < 10 ? nm.toFixed(2) : nm < 100 ? nm.toFixed(1) : nm.toFixed(0)) + ' NM';
}

// seconds -> 1:05:09 or 5:09
export function fmtDuration(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${pad(m, 2)}:${pad(sec, 2)}` : `${m}:${pad(sec, 2)}`;
}

// Time of day on the ship's clock. The patrol starts at 05:40.
export function fmtClock(simSeconds, startSeconds = 5 * 3600 + 40 * 60) {
  const t = Math.floor(startSeconds + simSeconds) % 86400;
  return `${pad(Math.floor(t / 3600), 2)}:${pad(Math.floor((t % 3600) / 60), 2)}:${pad(t % 60, 2)}`;
}

// seconds -> "45 SEC", "19 MIN" or "2 H 05 MIN": reads as a length of time, not a clock.
export function fmtTravel(s) {
  s = Math.max(0, s);
  if (s < 90) return `${Math.round(s)} SEC`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} MIN` : `${Math.floor(m / 60)} H ${pad(m % 60, 2)} MIN`;
}
