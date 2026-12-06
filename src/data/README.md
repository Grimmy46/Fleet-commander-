# Coastline Data (`coast.json`)

- **Source:** Natural Earth 1:10m physical vectors (`ne_10m_land` + `ne_10m_minor_islands`), [naturalearthdata.com](https://www.naturalearthdata.com) via `nvkelso/natural-earth-vector`.
- **Licence:** Public domain (`naturalearthdata.com/about/terms-of-use/`). Commercial use permitted; no attribution required.
- **Bounding box:** `lon 49.5..62.5 E`, `lat 21.5..29.5 N` (`[49.5, 21.5, 62.5, 29.5]`), WGS84 lon/lat degrees (projection is applied in the renderer).
- **Format:** `{ source, bbox, polygons: [{ bbox, ring }] }`. Each `ring` is a flat array `[lon0, lat0, ...]` of outer-ring vertices (no interior holes, no repeated closing point, rounded to 5 decimals), sorted largest area first.
- **Regenerate:** Run `node tools/build-coast.mjs` from the repo root (Node 20+, zero npm dependencies; caches downloads in the OS temp folder).

## Upgrade Path (Higher Zoom & Depth)
- **2 km close-up coastlines:** Upgrade to **OpenStreetMap Land Polygons** (`osmdata.openstreetmap.de`, **ODbL** — ship `coast.json` unencrypted as an independent external file + open build script and display `© OpenStreetMap contributors` with licence link; do not merge proprietary mission data into the OSM database) or **GSHHG v2.3.7 Full (`f`)** (~178 m mean spacing, **LGPL-3+** — include prominent notice, GPL + LGPL licence texts, and ship as an external user-replaceable file).
- **Bathymetry / shallow water:** Add **NOAA ETOPO 2022** (15 arc-sec ≈ 440 m, **CC0-1.0** public domain; "not to be used for navigation") contoured offline (`gdal_contour -p`) for shallow-water visuals and shoal draft rules.
