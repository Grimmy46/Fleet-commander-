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
 *     Mk 45 5-in gun forward, 32-cell fwd & 64-cell aft Mk 41 VLS, SPY-1D deckhouse,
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
// Produces a 49-point symmetric hull with a pointed flared bow, broad 20 m beam
// across midships, and a flat 11.6 m transom stern.
const BURKE_STARBOARD_HULL = [
  [74.5, 0.85],
  [70.5, 1.95],
  [65.5, 3.3],
  [60.0, 4.65],
  [54.0, 5.9],
  [47.5, 7.05],
  [40.5, 8.05],
  [33.0, 8.85],
  [25.0, 9.45],
  [17.0, 9.85],
  [9.0, 10.0],
  [0.0, 10.0],
  [-9.0, 10.0],
  [-18.0, 9.95],
  [-26.5, 9.75],
  [-35.0, 9.4],
  [-43.0, 8.95],
  [-50.5, 8.4],
  [-57.5, 7.8],
  [-63.5, 7.2],
  [-69.0, 6.65],
  [-73.5, 6.2],
  [-76.8, 5.88],
  [-77.65, 5.8],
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
        [58.8, 0.85],
        [57.2, 1.45],
        [54.8, 1.45],
        [54.8, -1.45],
        [57.2, -1.45],
        [58.8, -0.85],
      ],
    },
    {
      id: 'gun-mk45-barrel',
      kind: 'gun',
      closed: false,
      points: [
        [58.8, 0],
        [64.2, 0],
      ],
    },

    // 2. Forward 32-cell Mk 41 VLS block (4 x 8-cell modules)
    {
      id: 'vls-fwd',
      kind: 'vls',
      closed: true,
      points: [
        [47.8, 3.6],
        [41.4, 3.6],
        [41.4, -3.6],
        [47.8, -3.6],
      ],
    },

    // 3. Forward superstructure with angled SPY-1D deckhouse
    {
      id: 'superstructure-fwd',
      kind: 'superstructure',
      closed: true,
      points: [
        [37.8, 3.6],
        [33.5, 7.4],
        [27.5, 7.8],
        [16.0, 7.5],
        [5.0, 6.7],
        [2.5, 5.4],
        [2.5, -5.4],
        [5.0, -6.7],
        [16.0, -7.5],
        [27.5, -7.8],
        [33.5, -7.4],
        [37.8, -3.6],
      ],
    },
    {
      id: 'bridge-tier',
      kind: 'superstructure',
      closed: true,
      points: [
        [35.2, 2.8],
        [31.8, 5.6],
        [26.5, 5.6],
        [24.5, 4.0],
        [24.5, -4.0],
        [26.5, -5.6],
        [31.8, -5.6],
        [35.2, -2.8],
      ],
    },

    // 4. Raked tripod mainmast + yardarm
    {
      id: 'mast-main',
      kind: 'mast',
      closed: true,
      points: [
        [23.2, 0],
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
        [20.2, 5.2],
        [20.2, -5.2],
      ],
    },

    // 5. Forward and aft shrouded exhaust stacks
    {
      id: 'stack-fwd',
      kind: 'stack',
      closed: true,
      points: [
        [14.2, 1.8],
        [12.6, 2.9],
        [7.2, 2.9],
        [7.2, -2.9],
        [12.6, -2.9],
        [14.2, -1.8],
      ],
    },
    {
      id: 'stack-aft',
      kind: 'stack',
      closed: true,
      points: [
        [-4.5, 1.8],
        [-6.1, 2.9],
        [-11.5, 2.9],
        [-11.5, -2.9],
        [-6.1, -2.9],
        [-4.5, -1.8],
      ],
    },

    // 6. Aft 64-cell Mk 41 VLS block (8 x 8-cell modules)
    {
      id: 'vls-aft',
      kind: 'vls',
      closed: true,
      points: [
        [-17.2, 3.7],
        [-28.4, 3.7],
        [-28.4, -3.7],
        [-17.2, -3.7],
      ],
    },

    // 7. Aft superstructure enclosing aft stack, aft VLS, and Flight IIA dual hangars
    {
      id: 'superstructure-aft',
      kind: 'superstructure',
      closed: true,
      points: [
        [-2.5, 5.2],
        [-4.5, 6.4],
        [-14.5, 6.6],
        [-16.8, 7.3],
        [-31.0, 7.2],
        [-46.2, 6.7],
        [-46.2, 1.2],
        [-45.0, 1.2],
        [-45.0, -1.2],
        [-46.2, -1.2],
        [-46.2, -6.7],
        [-31.0, -7.2],
        [-16.8, -7.3],
        [-14.5, -6.6],
        [-4.5, -6.4],
        [-2.5, -5.2],
      ],
    },
    {
      id: 'hangar-divider',
      kind: 'superstructure',
      closed: false,
      points: [
        [-30.5, 0],
        [-40.2, 0],
      ],
    },

    // 8. Aft 20 mm Phalanx CIWS mount overlooking the flight deck
    {
      id: 'ciws-aft',
      kind: 'ciws',
      closed: true,
      points: regularPolygon(-42.8, 0, 1.45, 8, Math.PI / 8),
    },

    // 9. Flight deck outline and helipad landing circle (20-gon)
    {
      id: 'flight-deck',
      kind: 'helipad',
      closed: true,
      points: [
        [-47.2, 6.9],
        [-75.8, 5.0],
        [-75.8, -5.0],
        [-47.2, -6.9],
      ],
    },
    {
      id: 'helipad-circle',
      kind: 'helipad',
      closed: true,
      points: regularPolygon(-61.5, 0, 4.9, 20),
    },
  ],
};
