import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const out = new URL('../../public/examples/fatfish/', import.meta.url);
const canonical = new URL('../../src/shared/fatfish/engine/canonical.ts', import.meta.url);
const {
  module: { contentHash, parseLevel },
} = await runnerImport(fileURLToPath(canonical), { configFile: false });
const px = (value) => value * 64;
const rect = (x1, y1, x2, y2) => ({
  outer: [
    { x: px(x1), y: px(y1) },
    { x: px(x2), y: px(y1) },
    { x: px(x2), y: px(y2) },
    { x: px(x1), y: px(y2) },
  ],
  holes: [],
});
const shape = (id, polygon) => ({ id, polygon });
const bowl = (id, polygon, required, capacity) => ({ id, polygon, required, capacity });
const tool = (id, resource_key, polygon, x, y) => ({
  id,
  resource_key,
  polygon,
  placed: true,
  x: px(x),
  y: px(y),
});
const direction = (id, polygon, mode, heading) => ({ id, polygon, mode, heading });
const fishRows = (count, x1, x2, y1, gap, heading = 0) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    x: px(index % 2 === 0 ? x1 : x2),
    y: px(y1 + Math.floor(index / 2) * gap),
    heading,
  }));
const base = (fish, duration_seconds, speed_pixels_per_second, thresholds) => ({
  format: 'nonbiri-fatfish-level',
  format_version: 1,
  engine_version: 4,
  scoring_version: 1,
  duration_seconds,
  speed_pixels_per_second,
  thresholds,
  fish,
  tools: [],
  solids: [],
  hazards: [],
  bowls: [],
  switches: [],
  gates: [],
  directions: [],
});

const right = 0,
  down = 1024,
  left = 2048,
  up = 3072;
const flow = (id, x1, y1, x2, y2, angle) => direction(id, rect(x1, y1, x2, y2), 'oneway', angle);
const turn = (id, x1, y1, x2, y2, angle) => direction(id, rect(x1, y1, x2, y2), 'entry', angle);
const upright = rect(-25, -61, 25, 61);
const across = rect(-61, -25, 61, 25);
const fish = (id, x, y, heading) => ({ id, x: px(x), y: px(y), heading });
const pad = (id, polygon, mode) => ({ id, polygon, mode });
const gate = (id, polygon, switch_ids) => ({
  id,
  polygon,
  initially_open: false,
  mode: 'all',
  switch_ids,
});
const cup = {
  outer: Array.from({ length: 64 }, (_, index) => ({
    x: Math.round(px(31) * Math.cos((index * Math.PI) / 32)) || 0,
    y: Math.round(px(25) * Math.sin((index * Math.PI) / 32)) || 0,
  })),
  holes: [],
};

const firstRice = base(fishRows(8, 48, 95, 374, 30), 90, 62, [5, 7, 8]);
firstRice.tools.push(
  tool(100, 'memory', upright, 170, 420),
  { ...tool(101, 'barrier', across, 136, 624), placed: false },
  { ...tool(102, 'cup', cup, 270, 624), placed: false },
);
firstRice.directions.push(flow(700, 108, 350, 221, 485, right), turn(701, 288, 348, 365, 490, up));
firstRice.bowls.push(bowl(400, rect(252, 85, 330, 155), 0, 8));

const bufferPool = base(fishRows(8, 29, 76, 241, 26), 100, 54, [5, 7, 8]);
bufferPool.tools.push(
  { ...tool(100, 'memory', rect(-21, -81, 21, 81), 544, 280), placed: false },
  tool(101, 'barrier', rect(-14, -61, 14, 61), 120, 280),
);
bufferPool.directions.push(
  flow(700, 39, 228, 107, 332, right),
  flow(701, 58, 75, 364, 157, right),
  flow(702, 58, 403, 364, 485, right),
  turn(703, 386, 67, 455, 208, down),
  turn(704, 386, 352, 455, 493, up),
);
bufferPool.hazards.push(shape(300, rect(268, 218, 343, 342)));
bufferPool.bowls.push(bowl(400, rect(359, 239, 431, 321), 0, 8));

const narrowBridge = base(
  [
    fish(1, 110, 450, left),
    fish(2, 159, 136, right),
    ...fishRows(8, 41, 84, 254, 25).map((item) => ({ ...item, id: item.id + 2 })),
  ],
  120,
  72,
  [7, 9, 10],
);
narrowBridge.solids.push(shape(200, rect(114, 432, 133, 470)));
narrowBridge.hazards.push(
  shape(300, { outer: rect(91, 40, 387, 227).outer, holes: [rect(120, 76, 354, 195).outer] }),
  shape(301, rect(148, 350, 350, 491)),
);
narrowBridge.tools.push(tool(100, 'memory', upright, 221, 290), tool(101, 'cup', cup, 228, 136));
narrowBridge.directions.push(
  flow(700, 104, 236, 362, 340, right),
  flow(701, 163, 116, 267, 155, right),
);
narrowBridge.bowls.push(
  bowl(400, rect(23, 417, 78, 478), 0, 1),
  bowl(401, rect(388, 231, 455, 349), 5, 8),
  bowl(402, rect(277, 104, 333, 165), 1, 1),
);

const twoTurns = base(fishRows(10, 38, 85, 376, 26), 100, 72, [7, 9, 10]);
twoTurns.tools.push(tool(100, 'barrier', upright, 153, 429), tool(101, 'memory', across, 257, 265));
twoTurns.directions.push(
  flow(700, 105, 363, 202, 498, right),
  turn(701, 256, 346, 339, 503, up),
  flow(702, 200, 192, 315, 317, up),
  turn(703, 214, 86, 296, 160, right),
);
twoTurns.hazards.push(shape(300, rect(82, 178, 165, 307)), shape(301, rect(352, 201, 444, 332)));
twoTurns.bowls.push(bowl(400, rect(371, 119, 444, 196), 0, 10));

const lastBarrier = base(
  [
    ...Array.from({ length: 6 }, (_, i) =>
      fish(1 + i, 211 + (i % 3) * 29, 34 + Math.floor(i / 3) * 40, down),
    ),
    ...Array.from({ length: 6 }, (_, i) =>
      fish(7 + i, 211 + (i % 3) * 29, 526 - Math.floor(i / 3) * 40, up),
    ),
  ],
  125,
  60,
  [8, 10, 12],
);
lastBarrier.tools.push(
  { ...tool(100, 'barrier', rect(-85, -58, 85, 58), 235, 624), placed: false },
  tool(101, 'memory', across, 240, 122),
  tool(102, 'memory', across, 240, 438),
);
lastBarrier.directions.push(
  flow(700, 181, 54, 299, 157, down),
  flow(701, 181, 403, 299, 506, up),
  flow(702, 52, 87, 109, 471, up),
  flow(703, 371, 87, 428, 471, down),
);
lastBarrier.hazards.push(shape(300, rect(196, 243, 284, 317)));
lastBarrier.bowls.push(
  bowl(400, rect(69, 58, 150, 128), 0, 12),
  bowl(401, rect(330, 432, 411, 502), 0, 12),
);

const powerButton = base(
  [
    fish(1, 50, 117, right),
    fish(2, 430, 438, left),
    ...fishRows(8, 42, 95, 235, 30).map((item) => ({ ...item, id: item.id + 2 })),
  ],
  120,
  70,
  [7, 9, 10],
);
powerButton.tools.push(
  tool(100, 'cup', cup, 144, 117),
  tool(101, 'fan', rect(-44, -21, 44, 21), 335, 438),
);
powerButton.directions.push(
  flow(700, 91, 88, 196, 146, right),
  flow(701, 279, 410, 401, 466, left),
  flow(702, 135, 215, 320, 344, right),
);
powerButton.switches.push(
  pad(500, rect(226, 85, 283, 149), 'latch'),
  pad(501, rect(197, 406, 254, 470), 'latch'),
);
powerButton.gates.push(gate(600, rect(291, 208, 312, 352), [500, 501]));
powerButton.bowls.push(
  bowl(400, rect(370, 213, 441, 349), 5, 8),
  bowl(401, rect(374, 87, 438, 148), 0, 1),
  bowl(402, rect(42, 408, 106, 469), 0, 1),
);

const oneWayStream = base(
  [
    fish(1, 50, 119, right),
    ...fishRows(8, 42, 95, 380, 30).map((item) => ({ ...item, id: item.id + 1 })),
  ],
  120,
  63,
  [6, 8, 9],
);
oneWayStream.tools.push(tool(100, 'cup', cup, 136, 119), {
  ...tool(101, 'memory', upright, 262, 624),
  placed: false,
});
oneWayStream.directions.push(
  flow(700, 76, 92, 330, 146, right),
  turn(701, 285, 355, 394, 493, up),
  flow(702, 235, 203, 335, 337, up),
);
oneWayStream.switches.push(pad(500, rect(188, 84, 276, 154), 'hold'));
oneWayStream.gates.push(gate(600, rect(225, 247, 346, 272), [500]));
oneWayStream.bowls.push(
  bowl(400, rect(387, 87, 450, 150), 1, 1),
  bowl(401, rect(250, 165, 317, 221), 5, 8),
);

const riceBuffet = base(
  [
    fish(1, 46, 94, right),
    fish(2, 46, 466, right),
    ...fishRows(8, 33, 77, 241, 26).map((item) => ({ ...item, id: item.id + 2 })),
  ],
  135,
  58,
  [8, 9, 10],
);
riceBuffet.tools.push(
  tool(100, 'memory', upright, 117, 94),
  tool(101, 'barrier', upright, 117, 466),
);
riceBuffet.directions.push(
  flow(700, 59, 71, 216, 117, right),
  flow(701, 59, 443, 216, 489, right),
  turn(702, 231, 61, 291, 129, down),
  turn(703, 231, 431, 291, 499, up),
  flow(704, 67, 221, 170, 339, right),
  turn(705, 207, 239, 256, 321, right),
);
riceBuffet.switches.push(
  pad(500, rect(131, 59, 210, 129), 'hold'),
  pad(501, rect(131, 431, 210, 501), 'hold'),
);
riceBuffet.gates.push(gate(600, rect(139, 207, 159, 353), [500, 501]));
riceBuffet.bowls.push(
  bowl(400, rect(276, 224, 345, 336), 3, 4),
  bowl(401, rect(390, 224, 459, 336), 3, 6),
);

const examples = [
  ['01-first-rice', firstRice],
  ['02-buffer-pool', bufferPool],
  ['03-narrow-bridge', narrowBridge],
  ['04-two-turns', twoTurns],
  ['05-last-barrier', lastBarrier],
  ['06-power-button', powerButton],
  ['07-one-way-stream', oneWayStream],
  ['08-rice-buffet', riceBuffet],
];

// Keep the original titles and source attribution. Rebuild both hashes with
// each board, so a downloaded level and a picked example always agree.
const manifestURL = new URL('manifest.json', out);
const manifest = JSON.parse(fs.readFileSync(manifestURL, 'utf8'));
for (const [id, level] of examples) {
  const entry = manifest.examples.find((item) => item.id === id);
  if (!entry) throw new Error('Missing example attribution for ' + id);
  const data = JSON.stringify(level, null, 2) + '\n';
  entry.content_hash = contentHash(parseLevel(data));
  entry.bytes = Buffer.byteLength(data);
  entry.raw_sha256 = createHash('sha256').update(data).digest('hex');
  fs.writeFileSync(new URL(id + '.fatfish.json', out), data);
}
fs.writeFileSync(manifestURL, JSON.stringify(manifest, null, 2) + '\n');
