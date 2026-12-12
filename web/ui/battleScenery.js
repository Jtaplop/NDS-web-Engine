// Work in native pixels. Integer spans keep even the sloped roofs and ellipse rims hard-edged.
function rect(ctx, color, x, y, w, h) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function ellipse(ctx, color, x, y, rx, ry) {
  for (let dy = -ry; dy <= ry; dy++) {
    const span = Math.floor(rx * Math.sqrt(1 - (dy / ry) ** 2));
    rect(ctx, color, x - span, y + dy, span * 2 + 1, 1);
  }
}

function ridge(ctx, color, points, base) {
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i];
    for (let x = x0; x < x1; x++) {
      const y = Math.round(y0 + (y1 - y0) * (x - x0) / (x1 - x0));
      rect(ctx, color, x, Math.min(y, base), 1, Math.abs(base - y) + 1);
    }
  }
}

const HORIZON = 69;
const PALETTES = {
  // Field bands (far to near), platform underside, rim, top, fleck.
  grass:  ['#b6d68b', '#a5cd78', '#93bf69', '#86b565', '#567e49', '#7eab55', '#b7d876', '#dfec99'],
  town:   ['#cbbfa5', '#c1b49b', '#b5a991', '#a79b89', '#736d67', '#a09480', '#d3c7aa', '#eee0bf'],
  indoor: ['#e0be92', '#d1aa80', '#c79c73', '#b68c68', '#805e51', '#ad8265', '#dfbb8d', '#f2d9a9'],
  cave:   ['#667184', '#5e697b', '#556172', '#485466', '#323946', '#515969', '#869398', '#b3beb0'],
  water:  ['#8fd9db', '#78ccd6', '#61bdce', '#50aebe', '#3b91a6', '#8ad9dc', '#b4e9df', '#e4f8e9'],
};

function sky(ctx) {
  rect(ctx, '#70add0', 0, 0, 320, 22);
  rect(ctx, '#8fc5dc', 0, 22, 320, 16);
  rect(ctx, '#b2dce3', 0, 38, 320, 15);
  rect(ctx, '#d4e9df', 0, 53, 320, 17);
  for (const [x, y, size] of [[28, 24, 14], [114, 12, 19], [207, 32, 12], [281, 19, 20]]) {
    ellipse(ctx, '#c2e0e5', x, y + 2, size + 6, 3);
    ellipse(ctx, '#e8f2e8', x - 5, y, size, 3);
    ellipse(ctx, '#f7f7e9', x, y - 2, size - 5, 4);
    rect(ctx, '#edf5ec', x + 4, y, size, 2);
  }
  ridge(ctx, '#96bdba', [[0,53],[24,48],[44,51],[78,36],[96,42],[125,52],[157,46],[189,51],[226,38],[242,43],[270,54],[305,46],[320,49]], HORIZON);
}

function treeLine(ctx) {
  for (const [base, step, shade, leaf] of [[61, 11, '#76a596', '#89b49d'], [68, 15, '#56856c', '#70a276']]) {
    for (let x = -5, i = 0; x < 332; x += step, i++) {
      const y = base - (i * 7 % 5);
      ellipse(ctx, shade, x, y, step, 7);
      ellipse(ctx, leaf, x - 2, y - 3, step - 4, 5);
      rect(ctx, shade, x - 1, y + 1, 3, 2);
      if (base === 68) {
        rect(ctx, '#8eb47b', x - 5, y - 5, 4, 1);
        rect(ctx, '#507661', x + 2, y + 4, 2, 3);
      }
    }
  }
  rect(ctx, '#769851', 0, 67, 320, 2);
}

function town(ctx) {
  treeLine(ctx);
  for (const [x, y, w, roof] of [[-6,49,35,'#8c6d68'],[38,46,32,'#72849a'],[86,50,39,'#9c7065'],
    [139,44,44,'#637b8b'],[198,48,31,'#987269'],[243,51,28,'#718393'],[284,46,40,'#9b7063']]) {
    rect(ctx, '#c4b59b', x, y + 4, w, HORIZON - y - 4);
    rect(ctx, '#e3d1ac', x + 2, y + 5, w - 6, HORIZON - y - 5);
    rect(ctx, '#756d6a', x + w - 9, y - 5, 3, 6);
    ridge(ctx, roof, [[x-2,y+4],[x+3,y-3],[x+w-5,y-3],[x+w+2,y+4]], y + 5);
    rect(ctx, '#665e61', x - 2, y + 5, w + 4, 2);
    rect(ctx, '#b4a08c', x + 3, y - 3, w - 8, 1);
    rect(ctx, '#8c7d71', x + w - 10, y + 9, 5, HORIZON - y - 9);
    for (let dx = 4; dx < w - 13; dx += 10) {
      rect(ctx, '#797b79', x + dx, y + 9, 5, 7);
      rect(ctx, '#afc4bc', x + dx + 1, y + 10, 3, 3);
    }
  }
  rect(ctx, '#a29b88', 0, 67, 320, 2);
}

function room(ctx) {
  rect(ctx, '#8999a4', 0, 0, 320, 69);
  rect(ctx, '#a6b3b5', 0, 5, 320, 47);
  for (let x = 7; x < 320; x += 43) {
    rect(ctx, '#778993', x, 10, 29, 33);
    rect(ctx, '#ede4c8', x + 2, 12, 25, 29);
    rect(ctx, '#a4c7d0', x + 4, 14, 21, 25);
    rect(ctx, '#cde1d9', x + 4, 28, 21, 11);
    rect(ctx, '#e6dbc1', x + 13, 13, 2, 27);
    rect(ctx, '#e6dbc1', x + 3, 25, 23, 2);
    rect(ctx, '#7e827f', x - 1, 43, 31, 2);
  }
  rect(ctx, '#886f63', 0, 51, 320, 18);
  for (let x = 0; x < 320; x += 12) rect(ctx, '#9f8674', x + 1, 54, 9, 10);
  rect(ctx, '#c1a38a', 0, 51, 320, 2);
  rect(ctx, '#685c5a', 0, 66, 320, 3);
}

function cave(ctx) {
  rect(ctx, '#313949', 0, 0, 320, 69);
  ridge(ctx, '#475366', [[0,35],[19,24],[31,32],[48,30],[73,49],[104,21],[136,46],[156,32],
    [177,40],[202,19],[223,42],[249,36],[264,47],[291,28],[320,39]], HORIZON);
  ridge(ctx, '#657181', [[0,54],[27,44],[39,51],[60,48],[82,63],[114,41],[148,57],[176,48],
    [193,59],[221,43],[252,55],[282,40],[320,55]], HORIZON);
  ridge(ctx, '#505a6c', [[0,12],[16,15],[23,38],[30,12],[53,17],[62,27],[67,10],[99,5],[115,17],
    [120,31],[127,11],[175,4],[198,13],[206,25],[213,12],[253,8],[276,18],[283,36],[291,17],[320,12]], 0);
  // Narrow, lit rock faces break up the silhouettes at the cave mouth.
  for (const [x, y, size] of [[14,48,9],[59,54,6],[108,46,8],[176,52,5],[216,48,7],[282,43,10]]) {
    for (let row = 0; row < size; row++) {
      const start = x - Math.floor(row * 0.6);
      rect(ctx, '#859093', start, y + row, 2 + Math.floor(row * 0.45), 1);
      rect(ctx, '#566073', x + 2, y + row + 1, row + 1, 1);
    }
  }
  for (const [x, y] of [[18,51],[38,54],[107,48],[115,45],[220,47],[276,46]]) {
    rect(ctx, '#9aafb2', x, y, 1, 3);
    rect(ctx, '#a7bcbb', x - 1, y + 1, 3, 1);
  }
}

function field(ctx, biome) {
  const p = PALETTES[biome];
  for (const [i, y, h] of [[0,69,9],[1,78,16],[2,94,33],[3,127,53]]) rect(ctx, p[i], 0, y, 320, h);
  if (biome === 'town' || biome === 'indoor') {
    let row = 0;
    for (let y = HORIZON + 2; y < 180; row++) {
      const height = 3 + row * 2;
      rect(ctx, p[4], 0, y, 320, 1);
      rect(ctx, p[0], 0, y + 1, 320, 1);
      const stride = (biome === 'town' ? 18 : 39) + row * 6;
      for (let x = -stride + (row % 2) * Math.floor(stride / 2); x < 320; x += stride) {
        for (let dy = 1; dy < height; dy++) {
          rect(ctx, p[5], x + Math.round((x - 160) * dy / (100 + y)), y + dy, 1, 1);
        }
      }
      y += height;
    }
  } else {
    for (let i = 0; i < 112; i++) {
      const x = (i * 97 + (i % 11) * 71) % 320;
      const y = 71 + (i * 43 % 108);
      const n = 1 + Math.floor((y - 69) / 28);
      if (biome === 'water') {
        rect(ctx, p[0], x, y, n * 3, 1);
        rect(ctx, p[6], x + n * 3, y - 1, n + 1, 1);
      } else {
        rect(ctx, p[5], x, y, n + 1, 1);
        rect(ctx, biome === 'cave' ? p[2] : p[1], x - 1, y - 1, n, 1);
        if (biome === 'grass') rect(ctx, p[5], x + n, y - 1, 1, 1);
      }
    }
  }
}

function platform(canvas, biome) {
  const ctx = canvas.getContext('2d');
  const p = PALETTES[biome];
  ctx.clearRect(0, 0, 128, 36);
  ellipse(ctx, p[4], 64, 19, 62, 15);
  ellipse(ctx, p[5], 64, 17, 63, 15);
  ellipse(ctx, p[6], 64, 15, 61, 13);
  // Follow the far lip with tufts, stone chips, or a broken ring of foam.
  for (let i = 0; i < 33; i++) {
    const a = i * 2.4;
    const x = 64 + Math.round(Math.cos(a) * (48 + i % 10));
    const y = 15 + Math.round(Math.sin(a) * (8 + i % 4));
    rect(ctx, i % 3 ? p[5] : p[7], x, y, biome === 'water' ? 6 : 3, 1);
    if (biome === 'grass' || biome === 'cave') rect(ctx, p[7], x + 1, y - 1, 1, 1);
  }
  if (biome === 'grass') {
    for (const [x, y] of [[13,13],[27,8],[49,4],[88,6],[107,11],[96,24],[42,26],[17,21]]) {
      rect(ctx, p[5], x, y, 4, 1);
      rect(ctx, p[5], x + 2, y - 2, 1, 2);
      rect(ctx, p[7], x - 1, y - 1, 2, 1);
    }
  } else if (biome === 'water') {
    for (const [x, y, w] of [[6,18,6],[12,21,8],[23,24,9],[49,28,19],[75,28,8],[102,24,9],[115,20,6]]) {
      rect(ctx, p[7], x, y, w, 1);
    }
  }
  if (biome === 'indoor' || biome === 'town') {
    for (const [x, y, w] of [[28,8,63],[12,15,103],[26,22,75]]) rect(ctx, p[5], x, y, w, 1);
    for (const [x, y] of [[48,9],[84,16],[63,22]]) rect(ctx, p[5], x, y, 1, 5);
  }
}

export function drawBattleScenery(biome, backdrop, platforms) {
  const ctx = backdrop.getContext('2d');
  if (biome === 'indoor') room(ctx);
  else if (biome === 'cave') cave(ctx);
  else {
    sky(ctx);
    if (biome === 'town') town(ctx);
    else if (biome === 'grass') treeLine(ctx);
    else {
      ridge(ctx, '#80aaa3', [[0,52],[18,54],[30,58],[47,60],[54,65],[72,67]], HORIZON);
      rect(ctx, '#e6f0df', 0, HORIZON - 1, 320, 1);
    }
  }
  field(ctx, biome);
  for (const canvas of platforms) platform(canvas, biome);
}
