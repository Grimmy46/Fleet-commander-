/**
 * Top-down vector outlines of ships in metres in ship space.
 *
 * Coordinate convention (2D canvas ship space):
 *   - Origin (0, 0) is at the geometric centre of the hull.
 *   - +x points toward the bow; -x points toward the stern.
 *   - +y points to starboard; -y points to port.
 *   - Closed hull polygons are listed clockwise in canvas/screen space
 *     (bow -> starboard -> stern -> port), without repeating the first point.
 *
 * Public reference material used to derive Arleigh Burke Flight IIA proportions
 * (stylised geometry derived from published dimensions and general arrangement):
 *   - US Navy DDG-51 Fact File (LOA 509.5 ft / 155.29 m, Flight IIA dual MH-60R hangars):
 *     https://www.navy.mil/Resources/Fact-Files/Display-FactFiles/Article/2169871/destroyers-ddg-51/
 *   - Wikipedia, Arleigh Burke-class destroyer (Flight IIA: 155.3 m LOA, 20 m extreme beam,
 *     Mk 45 5-in/62 gun forward, 32-cell fwd & 64-cell aft Mk 41 VLS, SPY-1D deckhouse,
 *     raked tripod mast, dual stacks, outboard twin hangars, aft Phalanx CIWS):
 *     https://en.wikipedia.org/wiki/Arleigh_Burke-class_destroyer
 *   - Wikipedia, Mark 41 Vertical Launching System (8-cell module footprint 2.62 m x 3.43 m):
 *     https://en.wikipedia.org/wiki/Mark_41_vertical_launching_system
 *   - GlobalSecurity, DDG-51 Arleigh Burke Flight IIA general arrangement:
 *     https://www.globalsecurity.org/military/systems/ship/ddg-51-flt2a.htm
 *   - Destroyer History Foundation, Flight IIA overview:
 *     https://destroyerhistory.org/arleighburkeclass/flightiia/
 */

function mirrorHull(bowX, starboardPoints) {
  const portPoints = [];
  for (let i = starboardPoints.length - 1; i >= 0; i -= 1) {
    const [x, y] = starboardPoints[i];
    portPoints.push([x, -y]);
  }
  return [[bowX, 0], ...starboardPoints, ...portPoints];
}

function regularPolygon(cx, cy, radius, sides, startAngleRad = 0) {
  const pts = [];
  for (let i = 0; i < sides; i += 1) {
    const a = startAngleRad + (i * Math.PI * 2) / sides;
    pts.push([
      Number((cx + Math.cos(a) * radius).toFixed(2)),
      Number((cy + Math.sin(a) * radius).toFixed(2)),
    ]);
  }
  return pts;
}

// Starboard half of the Flight IIA hull (24 stations, bow-to-stern).
// Produces a 49-point symmetric hull with a fine pointed bow, pronounced bow flare,
// broad 20 m beam across midships, and a wide 12.4 m flat transom stern.
const BURKE_STARBOARD_HULL = [
  [75.2, 0.55],
  [71.8, 1.48],
  [67.2, 2.72],
  [61.5, 4.18],
  [55.2, 5.62],
  [48.5, 6.92],
  [41.2, 8.02],
  [33.5, 8.9],
  [25.5, 9.52],
  [17.0, 9.88],
  [8.5, 10.0],
  [0.0, 10.0],
  [-9.0, 10.0],
  [-18.0, 9.95],
  [-26.5, 9.78],
  [-35.0, 9.48],
  [-43.0, 9.08],
  [-50.5, 8.58],
  [-57.5, 8.02],
  [-63.8, 7.45],
  [-69.2, 6.95],
  [-73.8, 6.52],
  [-76.9, 6.26],
  [-77.65, 6.2],
];

export const ARLEIGH_BURKE = {
  name: 'Arleigh Burke-class Destroyer (Flight IIA)',
  lengthM: 155.3,
  beamM: 20,
  hull: mirrorHull(77.65, BURKE_STARBOARD_HULL),
  details: [
    // 1. 5-inch / 62-caliber Mk 45 Mod 4 gun mount + barrel
    {
      id: 'gun-mk45',
      kind: 'gun',
      closed: true,
      points: [
        [59.0, 0.9],
        [57.2, 1.55],
        [54.6, 1.55],
        [54.6, -1.55],
        [57.2, -1.55],
        [59.0, -0.9],
      ],
    },
    {
      id: 'gun-mk45-barrel',
      kind: 'gun',
      closed: false,
      points: [
        [59.0, 0],
        [64.5, 0],
      ],
    },

    // 2. Forward 32-cell Mk 41 VLS block (4 x 8-cell modules)
    {
      id: 'vls-fwd',
      kind: 'vls',
      closed: true,
      points: [
        [48.2, 3.65],
        [41.4, 3.65],
        [41.4, -3.65],
        [48.2, -3.65],
      ],
    },

    // 3. Forward superstructure with angled SPY-1D deckhouse
    {
      id: 'superstructure-fwd',
      kind: 'superstructure',
      closed: true,
      points: [
        [38.2, 3.5],
        [33.4, 7.5],
        [27.2, 7.8],
        [16.0, 7.4],
        [5.0, 6.7],
        [2.2, 5.4],
        [2.2, -5.4],
        [5.0, -6.7],
        [16.0, -7.4],
        [27.2, -7.8],
        [33.4, -7.5],
        [38.2, -3.5],
      ],
    },
    {
      id: 'bridge-tier',
      kind: 'superstructure',
      closed: true,
      points: [
        [35.6, 2.7],
        [32.0, 5.7],
        [26.4, 5.7],
        [24.0, 4.1],
        [24.0, -4.1],
        [26.4, -5.7],
        [32.0, -5.7],
        [35.6, -2.7],
      ],
    },

    // 4. Raked tripod mainmast + yardarm
    {
      id: 'mast-main',
      kind: 'mast',
      closed: true,
      points: [
        [23.4, 0],
        [19.2, 2.2],
        [17.4, 0],
        [19.2, -2.2],
      ],
    },
    {
      id: 'mast-yardarm',
      kind: 'mast',
      closed: false,
      points: [
        [20.4, 5.6],
        [20.4, -5.6],
      ],
    },

    // 5. Forward and aft shrouded exhaust stacks
    {
      id: 'stack-fwd',
      kind: 'stack',
      closed: true,
      points: [
        [14.2, 1.85],
        [12.4, 3.0],
        [7.0, 3.0],
        [7.0, -3.0],
        [12.4, -3.0],
        [14.2, -1.85],
      ],
    },
    {
      id: 'stack-aft',
      kind: 'stack',
      closed: true,
      points: [
        [-4.2, 1.85],
        [-6.0, 3.0],
        [-11.4, 3.0],
        [-11.4, -3.0],
        [-6.0, -3.0],
        [-4.2, -1.85],
      ],
    },

    // 6. Aft 64-cell Mk 41 VLS block (8 x 8-cell modules) between twin hangars
    {
      id: 'vls-aft',
      kind: 'vls',
      closed: true,
      points: [
        [-17.4, 3.7],
        [-29.0, 3.7],
        [-29.0, -3.7],
        [-17.4, -3.7],
      ],
    },

    // 7. Aft superstructure enclosing aft stack, aft VLS, and Flight IIA dual hangars
    {
      id: 'superstructure-aft',
      kind: 'superstructure',
      closed: true,
      points: [
        [-2.8, 5.1],
        [-4.8, 6.4],
        [-14.2, 6.6],
        [-16.8, 7.5],
        [-32.0, 7.4],
        [-46.2, 6.9],
        [-46.2, 1.2],
        [-45.0, 1.2],
        [-45.0, -1.2],
        [-46.2, -1.2],
        [-46.2, -6.9],
        [-32.0, -7.4],
        [-16.8, -7.5],
        [-14.2, -6.6],
        [-4.8, -6.4],
        [-2.8, -5.1],
      ],
    },

    // 8. Aft 20 mm Phalanx CIWS mount overlooking the flight deck
    {
      id: 'ciws-aft',
      kind: 'ciws',
      closed: true,
      points: regularPolygon(-42.5, 0, 1.45, 8, Math.PI / 8),
    },

    // 9. Flight deck outline and helipad landing circle (20-gon)
    {
      id: 'flight-deck',
      kind: 'helipad',
      closed: true,
      points: [
        [-46.8, 7.1],
        [-76.0, 5.4],
        [-76.0, -5.4],
        [-46.8, -7.1],
      ],
    },
    {
      id: 'helipad-circle',
      kind: 'helipad',
      closed: true,
      points: regularPolygon(-61.5, 0, 5.0, 20),
    },
  ],
};
