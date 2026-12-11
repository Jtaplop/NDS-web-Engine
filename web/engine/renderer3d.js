/**
 * HD3DRenderer — Native WebGL2 Natural Volumetric 3D Engine for Nintendo DS Gen 5 Worlds
 * Zero external dependencies. Pure ES6 module + native WebGL2.
 *
 * Upgrades:
 * - True 3D Volumetric Articulated Chibi Characters & 12 Distinct NPC Archetypes
 *   (3D rounded head, eyes/catchlights, cap/beret/hair styles, jacket/coat/apron, 3D backpack,
 *    articulated swinging arms & legs, smooth yaw rotation, real 3D shadow casting!)
 * - Double-sided BMD0 + BTX0 rendering so trees, foliage, fences & interior furniture never cull out
 * - Warm cozy Interior Studio Lighting, closer framing & clean dark backdrop (no outdoor sky/fog bleed)
 * - Natural Volumetric 3D Shader: sRGB-linear pipeline, hybrid dFdx/dFdy + vertex normals,
 *   hemisphere sky/ground bounce, subtle PBR specular & rim light, NDS vertex-color AO, ACES Filmic
 * - 2048x2048 Rotated-PCF Soft Directional Shadow Map
 * - WebGL2 Post-Processing FBO: Selective Highlight Bloom + Diorama Tilt-Shift Depth of Field
 */

import { CHUNK_SIZE, HALF_CHUNK, TILE_SIZE, GRID_SIZE } from './streamer.js';

const WATER_REGEX = /(water|mizu|umi|river|sea|lake|pond|nami|kawa|ike|suimen|pool|wave|wtr)/i;

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency Mat4 / Math Utilities (Column-Major for WebGL2)
// ---------------------------------------------------------------------------

function mat4Create() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

function mat4Multiply(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  let b0, b1, b2, b3;
  b0 = b[0]; b1 = b[1]; b2 = b[2]; b3 = b[3];
  out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
  out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
  out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
  out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  return out;
}

function mat4Perspective(out, fovyRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovyRad * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4Ortho(out, left, right, bottom, top, near, far) {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

function mat4LookAt(out, eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-6) {
    zz = 1;
  } else {
    zx /= len; zy /= len; zz /= len;
  }

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= len; xy /= len; xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

function mat4FromTranslationRotationY(out, tx, ty, tz, rotYRad, sx = 1, sy = 1, sz = 1) {
  const c = Math.cos(rotYRad);
  const s = Math.sin(rotYRad);
  out[0] = c * sx;  out[1] = 0;    out[2] = -s * sx; out[3] = 0;
  out[4] = 0;       out[5] = sy;   out[6] = 0;       out[7] = 0;
  out[8] = s * sz;  out[9] = 0;    out[10] = c * sz; out[11] = 0;
  out[12] = tx;     out[13] = ty;  out[14] = tz;     out[15] = 1;
  return out;
}

/**
 * Build a local articulated part transform: Translate(lx, ly, lz) * RotateX(rx) * RotateZ(rz)
 * and multiply by parent character root matrix.
 */
function mat4PartTransform(out, rootMat, lx, ly, lz, rotX = 0, rotY = 0, rotZ = 0) {
  const cx = Math.cos(rotX), sx = Math.sin(rotX);
  const cy = Math.cos(rotY), sy = Math.sin(rotY);
  const cz = Math.cos(rotZ), sz = Math.sin(rotZ);

  // R = Ry * Rx * Rz
  const m00 = cy * cz + sy * sx * sz;
  const m01 = cx * sz;
  const m02 = -sy * cz + cy * sx * sz;

  const m10 = -cy * sz + sy * sx * cz;
  const m11 = cx * cz;
  const m12 = sy * sz + cy * sx * cz;

  const m20 = sy * cx;
  const m21 = -sx;
  const m22 = cy * cx;

  const local = _scratchPartLocal;
  local[0] = m00; local[1] = m01; local[2] = m02; local[3] = 0;
  local[4] = m10; local[5] = m11; local[6] = m12; local[7] = 0;
  local[8] = m20; local[9] = m21; local[10] = m22; local[11] = 0;
  local[12] = lx; local[13] = ly; local[14] = lz; local[15] = 1;

  return mat4Multiply(out, rootMat, local);
}
const _scratchPartLocal = new Float32Array(16);

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpVec3(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function hexToRgb01(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function facingToYaw(facing) {
  if (typeof facing === 'number') {
    // Gen 5 numeric facing: 0=north, 1=south, 2=west, 3=east
    if (facing === 0) return Math.PI;
    if (facing === 2) return -Math.PI * 0.5;
    if (facing === 3) return Math.PI * 0.5;
    return 0;
  }
  if (facing === 'north') return Math.PI;
  if (facing === 'east') return Math.PI * 0.5;
  if (facing === 'west') return -Math.PI * 0.5;
  return 0; // south (+Z)
}

// ---------------------------------------------------------------------------
// Procedural 3D Articulated Chibi Character Builder (Zero External Assets)
// ---------------------------------------------------------------------------

class MeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = [];
    this.indices = [];
  }

  pushVertex(px, py, pz, nx, ny, nz, r, g, b) {
    const idx = this.positions.length / 3;
    this.positions.push(px, py, pz);
    const len = Math.hypot(nx, ny, nz) || 1;
    this.normals.push(nx / len, ny / len, nz / len);
    this.uvs.push(0.5, 0.5);
    this.colors.push(r, g, b);
    return idx;
  }

  pushTri(i0, i1, i2) {
    this.indices.push(i0, i1, i2);
  }

  pushQuad(i0, i1, i2, i3) {
    this.indices.push(i0, i1, i2, i0, i2, i3);
  }
}

function addEllipsoid(
  mb,
  cx, cy, cz,
  rx, ry, rz,
  rgb,
  latSegs = 12,
  lonSegs = 16,
  latMin = 0,
  latMax = Math.PI,
  lonMin = 0,
  lonMax = Math.PI * 2,
  aoBottom = 0.86
) {
  const grid = [];
  for (let i = 0; i <= latSegs; i++) {
    const v = i / latSegs;
    const theta = latMin + (latMax - latMin) * v;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    const row = [];
    const shade = lerp(aoBottom, 1.04, cosT * 0.5 + 0.5);
    for (let j = 0; j <= lonSegs; j++) {
      const u = j / lonSegs;
      const phi = lonMin + (lonMax - lonMin) * u;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);

      // Local unit sphere direction (+Z is front when phi=0)
      const ux = sinT * sinP;
      const uy = cosT;
      const uz = sinT * cosP;

      const px = cx + ux * rx;
      const py = cy + uy * ry;
      const pz = cz + uz * rz;

      const nx = ux / (rx || 1);
      const ny = uy / (ry || 1);
      const nz = uz / (rz || 1);

      row.push(
        mb.pushVertex(
          px, py, pz,
          nx, ny, nz,
          Math.min(1, rgb[0] * shade),
          Math.min(1, rgb[1] * shade),
          Math.min(1, rgb[2] * shade)
        )
      );
    }
    grid.push(row);
  }

  for (let i = 0; i < latSegs; i++) {
    for (let j = 0; j < lonSegs; j++) {
      const a = grid[i][j];
      const b = grid[i + 1][j];
      const c = grid[i + 1][j + 1];
      const d = grid[i][j + 1];
      mb.pushQuad(a, b, c, d);
    }
  }
}

function addTaperedLimb(
  mb,
  cx, y0, z0, r0x, r0z,
  y1, z1, r1x, r1z,
  rgb,
  segs = 12,
  capBottom = true,
  capTop = true
) {
  const ring0 = [];
  const ring1 = [];
  const dy = y1 - y0;
  const slopeY = ((r0x - r1x) * 0.5) / (Math.abs(dy) || 1);

  for (let j = 0; j <= segs; j++) {
    const phi = (j / segs) * Math.PI * 2;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    const nx = sp / (r0x || 1);
    const nz = cp / (r0z || 1);

    ring0.push(
      mb.pushVertex(
        cx + sp * r0x, y0, z0 + cp * r0z,
        nx, slopeY, nz,
        rgb[0] * 0.90, rgb[1] * 0.90, rgb[2] * 0.90
      )
    );
    ring1.push(
      mb.pushVertex(
        cx + sp * r1x, y1, z1 + cp * r1z,
        nx, slopeY, nz,
        rgb[0], rgb[1], rgb[2]
      )
    );
  }

  for (let j = 0; j < segs; j++) {
    if (y1 >= y0) {
      mb.pushQuad(ring1[j], ring0[j], ring0[j + 1], ring1[j + 1]);
    } else {
      mb.pushQuad(ring0[j], ring1[j], ring1[j + 1], ring0[j + 1]);
    }
  }

  if (capBottom) {
    const ny = y1 >= y0 ? -1 : 1;
    const center = mb.pushVertex(cx, y0, z0, 0, ny, 0, rgb[0] * 0.86, rgb[1] * 0.86, rgb[2] * 0.86);
    for (let j = 0; j < segs; j++) {
      if (y1 >= y0) mb.pushTri(center, ring0[j + 1], ring0[j]);
      else mb.pushTri(center, ring0[j], ring0[j + 1]);
    }
  }
  if (capTop) {
    const ny = y1 >= y0 ? 1 : -1;
    const center = mb.pushVertex(cx, y1, z1, 0, ny, 0, rgb[0], rgb[1], rgb[2]);
    for (let j = 0; j < segs; j++) {
      if (y1 >= y0) mb.pushTri(center, ring1[j], ring1[j + 1]);
      else mb.pushTri(center, ring1[j + 1], ring1[j]);
    }
  }
}

function addRoundedBox(mb, cx, cy, cz, hx, hy, hz, rgb) {
  // Beveled 3D box with distinct face normals for crisp 3D backpacks, visors & pockets
  const faces = [
    { n: [0, 0, 1], s: 1.0, v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], s: 0.92, v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], s: 0.95, v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], s: 0.95, v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], s: 1.04, v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], s: 0.82, v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  for (const f of faces) {
    const r = Math.min(1, rgb[0] * f.s);
    const g = Math.min(1, rgb[1] * f.s);
    const b = Math.min(1, rgb[2] * f.s);
    const idx = f.v.map((p) =>
      mb.pushVertex(cx + p[0], cy + p[1], cz + p[2], f.n[0], f.n[1], f.n[2], r, g, b)
    );
    mb.pushQuad(idx[0], idx[1], idx[2], idx[3]);
  }
}

// Player + 12 Distinct NPC Character Archetypes
const PLAYER_ARCHETYPE = {
  skin: '#f8d3b6',
  hair: '#4a2f1d',
  eyes: '#1e293b',
  hatType: 'cap',      // cap | beret | band | none
  hatColor: '#dc2626',
  hatAccent: '#f8fafc',
  hairStyle: 'spiky',  // spiky | bob | neat | long
  jacket: '#2563eb',
  shirt: '#f8fafc',
  collar: '#1d4ed8',
  pants: '#1e293b',
  shoes: '#dc2626',
  sole: '#f8fafc',
  hasBackpack: true,
  packColor: '#1e3a8a',
  packAccent: '#ef4444',
};

const NPC_ARCHETYPES = [
  // 0: Mom / Homemaker (rose cardigan + cream apron + warm chestnut bob)
  {
    skin: '#f9d5b8', hair: '#6b3e26', eyes: '#292524', hatType: 'none',
    hairStyle: 'bob', jacket: '#e11d48', shirt: '#fef3c7', collar: '#fda4af',
    pants: '#475569', shoes: '#9f1239', sole: '#f8fafc', hasBackpack: false,
  },
  // 1: Professor / Scientist (white lab coat + teal shirt + neat brown hair)
  {
    skin: '#f5cfa8', hair: '#5c4033', eyes: '#1e293b', hatType: 'none',
    hairStyle: 'neat', jacket: '#f1f5f9', shirt: '#0d9488', collar: '#cbd5e1',
    pants: '#57534e', shoes: '#44403c', sole: '#e7e5e4', hasBackpack: false,
  },
  // 2: Rival Cheren (sleek navy blazer + crisp white shirt + dark spiky hair)
  {
    skin: '#f7d6bc', hair: '#18181b', eyes: '#1e3a8a', hatType: 'none',
    hairStyle: 'spiky', jacket: '#1e3a8a', shirt: '#f8fafc', collar: '#dc2626',
    pants: '#18181b', shoes: '#1e293b', sole: '#f1f5f9', hasBackpack: false,
  },
  // 3: Rival Bianca (white beret + golden blonde hair + lime vest + orange skirt)
  {
    skin: '#fde0c8', hair: '#eab308', eyes: '#15803d', hatType: 'beret',
    hatColor: '#f8fafc', hatAccent: '#84cc16', hairStyle: 'long',
    jacket: '#65a30d', shirt: '#ffffff', collar: '#fde047',
    pants: '#ea580c', shoes: '#c2410c', sole: '#fffbeb', hasBackpack: true,
    packColor: '#f97316', packAccent: '#fef08a',
  },
  // 4: Youngster (tangerine hoodie + sky-blue cap + backpack)
  {
    skin: '#f6d0b0', hair: '#52341e', eyes: '#1e293b', hatType: 'cap',
    hatColor: '#0284c7', hatAccent: '#fde047', hairStyle: 'spiky',
    jacket: '#f97316', shirt: '#fef08a', collar: '#ea580c',
    pants: '#2563eb', shoes: '#0284c7', sole: '#ffffff', hasBackpack: true,
    packColor: '#0369a1', packAccent: '#fb923c',
  },
  // 5: Lass (coral-pink jacket + hairband + auburn bob)
  {
    skin: '#fbd8be', hair: '#7c2d12', eyes: '#312e81', hatType: 'band',
    hatColor: '#f43f5e', hatAccent: '#ffffff', hairStyle: 'bob',
    jacket: '#ec4899', shirt: '#fdf2f8', collar: '#be185d',
    pants: '#1e293b', shoes: '#db2777', sole: '#ffffff', hasBackpack: false,
  },
  // 6: Elder / Gentleman (plum coat + silver hair + warm vest)
  {
    skin: '#f0c8a4', hair: '#cbd5e1', eyes: '#334155', hatType: 'none',
    hairStyle: 'neat', jacket: '#5b21b6', shirt: '#fef9c3', collar: '#ddd6fe',
    pants: '#334155', shoes: '#1e293b', sole: '#cbd5e1', hasBackpack: false,
  },
  // 7: Pokémon Ranger (forest green tunic + gold collar + field pack)
  {
    skin: '#f3c9a4', hair: '#3f2e21', eyes: '#14532d', hatType: 'beret',
    hatColor: '#15803d', hatAccent: '#facc15', hairStyle: 'spiky',
    jacket: '#16a34a', shirt: '#dcfce7', collar: '#eab308',
    pants: '#1e293b', shoes: '#78350f', sole: '#d6d3d1', hasBackpack: true,
    packColor: '#78350f', packAccent: '#eab308',
  },
  // 8: Ace Trainer (royal purple/crimson jacket + teal hair)
  {
    skin: '#f7d4b8', hair: '#0f766e', eyes: '#1e1b4b', hatType: 'none',
    hairStyle: 'spiky', jacket: '#7e22ce', shirt: '#f1f5f9', collar: '#f43f5e',
    pants: '#1e293b', shoes: '#9333ea', sole: '#ffffff', hasBackpack: false,
  },
  // 9: Nurse / Clerk (pastel sakura dress + white apron + coral hair)
  {
    skin: '#fde2cc', hair: '#fb7185', eyes: '#1e3a8a', hatType: 'band',
    hatColor: '#ffffff', hatAccent: '#f43f5e', hairStyle: 'long',
    jacket: '#f472b6', shirt: '#ffffff', collar: '#fce7f3',
    pants: '#fbcfe8', shoes: '#e11d48', sole: '#ffffff', hasBackpack: false,
  },
  // 10: Hiker / Mountaineer (olive parka + brown cap + large hiker pack)
  {
    skin: '#e8b892', hair: '#451a03', eyes: '#1c1917', hatType: 'cap',
    hatColor: '#78350f', hatAccent: '#d97706', hairStyle: 'neat',
    jacket: '#4d7c0f', shirt: '#fef08a', collar: '#3f6212',
    pants: '#78350f', shoes: '#451a03', sole: '#a8a29e', hasBackpack: true,
    packColor: '#713f12', packAccent: '#65a30d',
  },
  // 11: Preschooler / Kid (sunny yellow smock + sky-blue cap + red sneakers)
  {
    skin: '#fad6b8', hair: '#6b3e26', eyes: '#1e293b', hatType: 'cap',
    hatColor: '#38bdf8', hatAccent: '#fde047', hairStyle: 'bob',
    jacket: '#eab308', shirt: '#ffffff', collar: '#38bdf8',
    pants: '#0284c7', shoes: '#ef4444', sole: '#ffffff', hasBackpack: true,
    packColor: '#ef4444', packAccent: '#fde047',
  },
];

function buildCharacterArchetypeBuffers(arch) {
  const skin = hexToRgb01(arch.skin);
  const blush = [Math.min(1, skin[0] * 1.04), skin[1] * 0.72, skin[2] * 0.74];
  const hair = hexToRgb01(arch.hair);
  const eyes = hexToRgb01(arch.eyes);
  const white = [0.98, 0.98, 1.0];
  const jacket = hexToRgb01(arch.jacket);
  const shirt = hexToRgb01(arch.shirt);
  const collar = hexToRgb01(arch.collar || arch.jacket);
  const pants = hexToRgb01(arch.pants);
  const shoes = hexToRgb01(arch.shoes);
  const sole = hexToRgb01(arch.sole || '#f8fafc');
  const hatCol = hexToRgb01(arch.hatColor || arch.jacket);
  const hatAcc = hexToRgb01(arch.hatAccent || '#ffffff');

  // 1. TORSO + SHIRT + COLLAR + BACKPACK (local origin at ground y=0; torso spans y=6.8..13.6)
  const torso = new MeshBuilder();
  // Main jacket body
  addTaperedLimb(torso, 0, 6.8, 0, 3.65, 2.55, 13.5, 0, 3.15, 2.25, jacket, 14, true, true);
  // Front inner shirt / apron panel (+Z)
  addRoundedBox(torso, 0, 10.2, 2.05, 1.45, 3.0, 0.48, shirt);
  // Jacket collar / lapel ring
  addTaperedLimb(torso, 0, 13.0, 0.05, 3.25, 2.35, 13.85, 0.05, 2.55, 2.0, collar, 12, false, true);
  // Neck cylinder
  addTaperedLimb(torso, 0, 13.4, 0, 1.45, 1.45, 14.5, 0, 1.40, 1.40, skin, 10, false, false);
  // Pelvis / belt base connecting legs cleanly
  addEllipsoid(torso, 0, 6.9, 0, 3.4, 1.5, 2.35, pants, 8, 12);

  if (arch.hasBackpack) {
    const pCol = hexToRgb01(arch.packColor || '#1e3a8a');
    const pAcc = hexToRgb01(arch.packAccent || '#ef4444');
    // 3D Rounded Backpack on back (-Z)
    addRoundedBox(torso, 0, 10.4, -2.85, 2.55, 2.55, 1.25, pCol);
    addEllipsoid(torso, 0, 12.7, -2.85, 2.50, 0.85, 1.22, pAcc, 8, 12);
    addRoundedBox(torso, 0, 9.4, -3.75, 1.75, 1.25, 0.55, pAcc);
  }

  // 2. HEAD + FACE + HAIR + HAT (local origin at neck pivot y=14.0 -> center of head at local y=3.6)
  const head = new MeshBuilder();
  // Smooth rounded chibi head
  addEllipsoid(head, 0, 3.6, 0, 4.75, 4.45, 4.45, skin, 14, 18);
  // Cute 3D ears
  addEllipsoid(head, -4.65, 3.3, -0.1, 0.75, 1.05, 0.65, skin, 6, 8);
  addEllipsoid(head, 4.65, 3.3, -0.1, 0.75, 1.05, 0.65, skin, 6, 8);
  // Subtle nose bump (+Z)
  addEllipsoid(head, 0, 2.95, 4.42, 0.48, 0.42, 0.45, blush, 6, 8);
  // Rosy cheeks
  addEllipsoid(head, -2.75, 2.35, 3.82, 0.75, 0.45, 0.35, blush, 6, 8);
  addEllipsoid(head, 2.75, 2.35, 3.82, 0.75, 0.45, 0.35, blush, 6, 8);

  // 3D Expressive Anime Eyes (+Z front face)
  for (const side of [-1, 1]) {
    const ex = side * 1.78;
    // White sclera
    addEllipsoid(head, ex, 3.35, 4.05, 0.92, 1.18, 0.42, white, 8, 10);
    // Colored/dark iris
    addEllipsoid(head, ex * 0.98, 3.32, 4.22, 0.66, 0.96, 0.40, eyes, 8, 10);
    // Bright specular catchlight
    addEllipsoid(head, ex - 0.22, 3.68, 4.46, 0.25, 0.28, 0.25, white, 6, 6);
    // Eyebrow
    addRoundedBox(head, ex, 4.72, 4.12, 0.72, 0.16, 0.24, hair);
  }

  // Back & side 3D hair volume (always present under hats & without hats)
  addEllipsoid(
    head, 0, 3.85, -0.35,
    5.05, 4.72, 4.82,
    hair, 10, 14,
    0.08 * Math.PI, 0.74 * Math.PI,
    0.36 * Math.PI, 1.64 * Math.PI
  );

  // Side hair locks framing the face
  if (arch.hairStyle === 'bob' || arch.hairStyle === 'long') {
    const lockLen = arch.hairStyle === 'long' ? 2.4 : 1.7;
    addEllipsoid(head, -4.35, 2.4, 1.55, 0.95, lockLen, 1.35, hair, 8, 10);
    addEllipsoid(head, 4.35, 2.4, 1.55, 0.95, lockLen, 1.35, hair, 8, 10);
    if (arch.hairStyle === 'long') {
      addEllipsoid(head, 0, 1.5, -3.9, 3.8, 2.4, 1.4, hair, 8, 12);
    }
  } else if (arch.hairStyle === 'spiky') {
    // Spiky hair tufts peeking out at sides and back
    addEllipsoid(head, -4.5, 3.9, 1.2, 1.05, 0.85, 1.15, hair, 6, 8);
    addEllipsoid(head, 4.5, 3.9, 1.2, 1.05, 0.85, 1.15, hair, 6, 8);
    addEllipsoid(head, 0, 2.6, -4.6, 2.6, 1.1, 1.1, hair, 6, 8);
    addEllipsoid(head, -2.4, 3.0, -4.4, 1.3, 0.9, 1.0, hair, 6, 8);
    addEllipsoid(head, 2.4, 3.0, -4.4, 1.3, 0.9, 1.0, hair, 6, 8);
  }

  // Hat or Full Crown Hair
  if (arch.hatType === 'cap') {
    // 3D Trainer Cap crown dome
    addEllipsoid(head, 0, 4.25, 0.05, 5.18, 4.55, 5.05, hatCol, 10, 16, 0, 0.50 * Math.PI);
    // White Poké-crest accent on front of cap
    addEllipsoid(
      head, 0, 5.25, 2.65,
      2.35, 1.65, 2.35,
      hatAcc, 8, 10
    );
    // 3D Curved Cap Visor Brim extending forward (+Z)
    addEllipsoid(head, 0, 4.75, 3.85, 4.15, 0.52, 2.85, hatCol, 8, 14);
    addEllipsoid(head, 0, 4.66, 3.95, 3.75, 0.35, 2.55, hatAcc, 6, 12);
  } else if (arch.hatType === 'beret') {
    // Stylish 3D tilted beret hat + front bangs
    addEllipsoid(head, 0.35, 6.35, -0.15, 5.1, 2.35, 4.95, hatCol, 10, 16);
    addEllipsoid(head, 0, 5.3, 0, 4.85, 0.75, 4.65, hatAcc, 6, 14);
    // Front bangs under beret
    addEllipsoid(head, -1.2, 5.35, 3.55, 2.4, 1.15, 1.35, hair, 8, 10);
    addEllipsoid(head, 1.8, 5.45, 3.45, 1.9, 1.05, 1.25, hair, 8, 10);
  } else {
    // Full lush 3D top hair crown + sculpted front bangs
    addEllipsoid(head, 0, 4.35, -0.05, 5.15, 4.55, 4.95, hair, 10, 16, 0, 0.52 * Math.PI);
    addEllipsoid(head, -1.35, 5.45, 3.45, 2.35, 1.35, 1.55, hair, 8, 10);
    addEllipsoid(head, 1.65, 5.55, 3.35, 2.15, 1.25, 1.45, hair, 8, 10);
    if (arch.hatType === 'band') {
      // Cute 3D hairband arc over crown
      addEllipsoid(head, 0, 4.65, 0.35, 5.32, 4.65, 2.05, hatCol, 8, 14, 0, 0.52 * Math.PI);
    }
  }

  // 3. ARM (shared template for left/right, origin at shoulder pivot (0,0,0), extends down to y=-6.2)
  const arm = new MeshBuilder();
  addEllipsoid(arm, 0, 0, 0, 1.38, 1.38, 1.38, jacket, 8, 10);
  addTaperedLimb(arm, 0, -4.4, 0, 1.12, 1.12, 0.0, 0, 1.34, 1.34, jacket, 10, true, false);
  // Sleeve cuff
  addTaperedLimb(arm, 0, -4.85, 0, 1.18, 1.18, -4.3, 0, 1.18, 1.18, collar, 10, true, true);
  // 3D Spherical Hand
  addEllipsoid(arm, 0, -5.45, 0.1, 1.18, 1.18, 1.22, skin, 8, 10);

  // 4. LEG + SNEAKER (origin at hip pivot (0, 0, 0) placed at world y=7.0 -> sole touches y=0.0!)
  const leg = new MeshBuilder();
  addTaperedLimb(leg, 0, -5.2, 0, 1.32, 1.32, 0.0, 0, 1.54, 1.54, pants, 10, true, true);
  // Chunky 3D Sneaker projecting forward (+Z)
  addEllipsoid(leg, 0, -5.95, 0.65, 1.58, 1.12, 2.35, shoes, 8, 12);
  // Crisp white shoe sole resting right at y = -7.0
  addRoundedBox(leg, 0, -6.72, 0.65, 1.52, 0.28, 2.28, sole);

  return { torso, head, arm, leg };
}

// ---------------------------------------------------------------------------
// Time-of-Day, Interior Studio & Season Presets (Calibrated for Linear/ACES)
// ---------------------------------------------------------------------------

const TIME_PRESETS = {
  morning: {
    skyTop: [0.24, 0.48, 0.85],
    skyHorizon: [0.95, 0.74, 0.58],
    fogColor: [0.90, 0.78, 0.68],
    sunDir: [0.70, 0.48, 0.52],
    sunColor: [1.0, 0.86, 0.70],
    sunIntensity: 1.15,
    ambientSky: [0.46, 0.54, 0.72],
    ambientGround: [0.34, 0.28, 0.24],
    fogDensity: 0.00050,
  },
  day: {
    skyTop: [0.16, 0.48, 0.90],
    skyHorizon: [0.64, 0.83, 0.98],
    fogColor: [0.68, 0.84, 0.97],
    sunDir: [0.42, 0.80, 0.43],
    sunColor: [1.0, 0.97, 0.91],
    sunIntensity: 1.28,
    ambientSky: [0.50, 0.62, 0.78],
    ambientGround: [0.36, 0.34, 0.28],
    fogDensity: 0.00038,
  },
  sunset: {
    skyTop: [0.20, 0.19, 0.44],
    skyHorizon: [0.96, 0.48, 0.26],
    fogColor: [0.86, 0.50, 0.36],
    sunDir: [-0.74, 0.35, 0.57],
    sunColor: [1.0, 0.58, 0.30],
    sunIntensity: 1.22,
    ambientSky: [0.48, 0.36, 0.46],
    ambientGround: [0.30, 0.21, 0.19],
    fogDensity: 0.00056,
  },
  night: {
    skyTop: [0.03, 0.06, 0.14],
    skyHorizon: [0.09, 0.15, 0.28],
    fogColor: [0.08, 0.13, 0.25],
    sunDir: [-0.35, 0.76, -0.54],
    sunColor: [0.48, 0.64, 0.98],
    sunIntensity: 0.72,
    ambientSky: [0.20, 0.28, 0.46],
    ambientGround: [0.13, 0.15, 0.22],
    fogDensity: 0.00064,
  },
};

// Warm, cozy indoor studio illumination (immune to night darkness or outdoor sky bleed!)
const INTERIOR_PRESET = {
  skyTop: [0.055, 0.068, 0.098],
  skyHorizon: [0.095, 0.112, 0.152],
  fogColor: [0.095, 0.112, 0.152],
  sunDir: [0.26, 0.88, 0.39],
  sunColor: [1.0, 0.95, 0.86],
  sunIntensity: 1.08,
  ambientSky: [0.64, 0.62, 0.60],
  ambientGround: [0.48, 0.40, 0.34],
  fogDensity: 0.0,
};

const SEASON_TINTS = {
  spring: [1.02, 1.03, 1.00],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.10, 0.94, 0.82],
  winter: [0.91, 0.98, 1.10],
};

// ---------------------------------------------------------------------------
// WebGL2 GLSL Shaders (Natural Volumetric 3D + Shadow Map + Post-Process FBO)
// ---------------------------------------------------------------------------

const SKY_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.9999, 1.0);
}
`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSunColor;
uniform vec3 uSeasonTint;
uniform int uIsInterior;
out vec4 fragColor;
void main() {
  float h = clamp(vUv.y, 0.0, 1.0);
  if (uIsInterior == 1) {
    // Clean dark studio vignette backdrop for interior rooms
    vec2 c = vUv - vec2(0.5);
    float vig = 1.0 - dot(c, c) * 0.55;
    vec3 studio = mix(uSkyHorizon, uSkyTop, h) * clamp(vig, 0.55, 1.0);
    fragColor = vec4(studio, 1.0);
    return;
  }
  float curve = pow(h, 0.62);
  vec3 col = mix(uSkyHorizon, uSkyTop, curve);
  float glow = exp(-abs(h - 0.16) * 8.5) * 0.18;
  col += uSunColor * glow;
  col *= mix(vec3(1.0), uSeasonTint, 0.35);
  fragColor = vec4(col, 1.0);
}
`;

const SHADOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uLightVP;
uniform mat4 uModel;
void main() {
  gl_Position = uLightVP * uModel * vec4(aPos, 1.0);
}
`;

const SHADOW_FS = `#version 300 es
precision mediump float;
void main() {
  // Hardware depth write
}
`;

const WORLD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat4 uLightVP;

out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUv;
out vec3 vColor;
out vec4 vLightSpacePos;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  // Safe normal transform supporting non-uniform or uniform scales
  mat3 nMat = mat3(uModel);
  vec3 tn = nMat * aNormal;
  float len = length(tn);
  vNormal = len > 1e-5 ? (tn / len) : vec3(0.0, 1.0, 0.0);
  vUv = aUv;
  vColor = aColor;
  vLightSpacePos = uLightVP * wp;
  gl_Position = uViewProj * wp;
}
`;

const WORLD_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUv;
in vec3 vColor;
in vec4 vLightSpacePos;

uniform sampler2D uTex;
uniform sampler2D uShadowMap;
uniform int uHasTex;
uniform vec2 uTexSize;
uniform int uPixelFilter;   // 0=sharp, 1=nearest, 2=linear
uniform int uVisualStyle;   // 0=natural, 1=crisp, 2=classic
uniform int uIsCharacter;   // 1 for 3D chibi characters, 0 for world/props
uniform float uAlpha;
uniform int uAlphaTest;
uniform int uIsWater;
uniform int uAnimatedWater;
uniform float uTime;

uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientSky;
uniform vec3 uAmbientGround;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uEnableFog;
uniform int uEnableShadows;
uniform vec3 uSeasonTint;

out vec4 fragColor;

vec2 computeSharpUV(vec2 uv, vec2 texSize, float softness) {
  vec2 pix = uv * texSize;
  vec2 fw = max(fwidth(pix) * softness, vec2(1e-4));
  vec2 fl = floor(pix - 0.5) + 0.5;
  vec2 fr = clamp((pix - fl) / fw, -0.5, 0.5);
  return (fl + fr) / texSize;
}

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 acesFilmic(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

const vec2 POISSON[9] = vec2[9](
  vec2(0.0, 0.0),
  vec2(-0.94201624, -0.39906216),
  vec2(0.94558609, -0.76890725),
  vec2(-0.09418410, -0.92938870),
  vec2(0.34495938, 0.29387760),
  vec2(-0.91588581, 0.45771432),
  vec2(-0.81544232, -0.87912464),
  vec2(0.97484398, 0.75648379),
  vec2(0.44323325, -0.97511554)
);

float calcShadow(vec4 lightSpacePos, vec3 N, vec3 L) {
  if (uEnableShadows == 0) return 1.0;
  vec3 proj = lightSpacePos.xyz / lightSpacePos.w;
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.005 || proj.x > 0.995 || proj.y < 0.005 || proj.y > 0.995 || proj.z > 0.999) {
    return 1.0;
  }
  float ndl = max(dot(N, L), 0.0);
  float bias = max(0.0016 * (1.0 - ndl), 0.00055);
  vec2 texelSize = 1.35 / vec2(textureSize(uShadowMap, 0));
  float shadow = 0.0;
  for (int i = 0; i < 9; ++i) {
    float pcfDepth = texture(uShadowMap, proj.xy + POISSON[i] * texelSize).r;
    shadow += (proj.z - bias > pcfDepth) ? 0.44 : 1.0;
  }
  return shadow / 9.0;
}

void main() {
  vec2 uv = vUv;
  if (uIsWater == 1 && uAnimatedWater == 1) {
    uv.x += uTime * 0.065 + sin(vWorldPos.z * 0.045 + uTime * 1.7) * 0.018;
    uv.y += uTime * 0.042 + cos(vWorldPos.x * 0.045 + uTime * 1.5) * 0.018;
  }

  vec4 texel = vec4(1.0);
  if (uHasTex == 1) {
    vec2 sampleUv = uv;
    if (uVisualStyle == 0 && uPixelFilter != 1 && uTexSize.x > 1.0) {
      // Natural 3D: gentle anti-aliased texel edges without blur
      sampleUv = computeSharpUV(uv, uTexSize, 1.35);
    } else if (uPixelFilter == 0 && uVisualStyle != 2 && uTexSize.x > 1.0) {
      sampleUv = computeSharpUV(uv, uTexSize, 0.95);
    }
    texel = texture(uTex, sampleUv);
  }

  float outAlpha = texel.a * uAlpha;
  if (uAlphaTest == 1 && outAlpha < 0.42) {
    discard;
  }

  // Classic NDS unlit/lightly-tinted mode option
  if (uVisualStyle == 2) {
    vec3 classicCol = texel.rgb * vColor * uSeasonTint;
    if (uEnableFog == 1) {
      float dist = length(uCameraPos - vWorldPos);
      float fogF = 1.0 - exp(-pow(max(0.0, dist - 240.0) * uFogDensity, 1.4));
      classicCol = mix(classicCol, uFogColor, clamp(fogF, 0.0, 0.88));
    }
    fragColor = vec4(classicCol, outAlpha);
    return;
  }

  // Hybrid volumetric normal: combine smooth vertex normal with crisp geometric dFdx/dFdy facet normal
  vec3 baseN = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 dpx = dFdx(vWorldPos);
  vec3 dpy = dFdy(vWorldPos);
  vec3 faceN = cross(dpx, dpy);
  float faceLen = length(faceN);
  if (faceLen > 1e-6) {
    faceN /= faceLen;
    if (dot(faceN, baseN) < 0.0) faceN = -faceN;
  } else {
    faceN = baseN;
  }

  // Characters stay silky-smooth; buildings/terrain get crisp architectural 3D facets
  float facetMix = (uIsCharacter == 1) ? 0.06 : ((uVisualStyle == 0) ? 0.34 : 0.45);
  vec3 N = normalize(mix(baseN, faceN, facetMix));
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 H = normalize(L + V);

  // Convert albedo & NDS vertex-color AO to linear light space for rich natural shading
  vec3 albedoLin = srgbToLinear(texel.rgb);
  vec3 vColLin = (uIsCharacter == 1) ? srgbToLinear(vColor) : mix(vec3(1.0), srgbToLinear(vColor), 0.85);
  vec3 baseLin = albedoLin * vColLin;

  // Wrapped half-lambert diffuse for appealing Nintendo-style 3D volume (never harsh black!)
  float rawNdl = dot(N, L);
  float ndl = (uIsCharacter == 1)
    ? clamp(rawNdl * 0.62 + 0.38, 0.0, 1.0)
    : max(rawNdl, 0.0);

  float shadow = calcShadow(vLightSpacePos, N, L);

  // Hemisphere sky + warm ground bounce
  float hemi = N.y * 0.5 + 0.5;
  vec3 ambientLin = srgbToLinear(mix(uAmbientGround, uAmbientSky, hemi)) * 0.72;
  vec3 sunLin = srgbToLinear(uSunColor) * (ndl * uSunIntensity * shadow * 0.82);

  // Subtle PBR-style specular highlight & sky rim bounce for genuine 3D depth
  float specPower = (uIsCharacter == 1) ? 26.0 : 32.0;
  float specStrength = (uIsCharacter == 1) ? 0.14 : 0.10;
  float spec = pow(max(dot(N, H), 0.0), specPower) * specStrength * shadow;
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2) * ((uIsCharacter == 1) ? 0.16 : 0.07) * hemi;

  vec3 litLin = baseLin * (ambientLin + sunLin) + srgbToLinear(uSunColor) * spec + srgbToLinear(uAmbientSky) * rim;

  // Enhanced Animated Reflective Water (dual-octave procedural ripples + Fresnel sky + sun sparkles)
  if (uIsWater == 1 && uAnimatedWater == 1) {
    float w1 = sin(vWorldPos.x * 0.16 + uTime * 2.5) * cos(vWorldPos.z * 0.15 - uTime * 2.0);
    float w2 = sin((vWorldPos.x + vWorldPos.z) * 0.28 - uTime * 3.1) * 0.5;
    float wave = w1 + w2;
    vec3 wn = normalize(vec3(wave * 0.16, 1.0, (w1 - w2) * 0.16));
    float wSpec = pow(max(dot(wn, H), 0.0), 64.0) * 0.95;
    float fresnel = pow(1.0 - max(dot(wn, V), 0.0), 2.8) * 0.45;
    vec3 skyReflect = srgbToLinear(uAmbientSky) * 1.45;
    litLin = mix(litLin, skyReflect, clamp(fresnel, 0.0, 0.65)) + srgbToLinear(uSunColor) * wSpec;
  }

  // Season color grading
  litLin *= uSeasonTint;

  // ACES Filmic Tone Mapping + subtle natural vibrance boost + sRGB output encoding
  vec3 mapped = acesFilmic(litLin * 1.12);
  vec3 outSrgb = linearToSrgb(mapped);

  if (uVisualStyle == 0) {
    // Natural vibrance boost so grass, roofs, flowers & outfits look lush and alive
    float luma = dot(outSrgb, vec3(0.2126, 0.7152, 0.0722));
    outSrgb = clamp(mix(vec3(luma), outSrgb, 1.14), 0.0, 1.0);
  }

  // Atmospheric distance fog
  if (uEnableFog == 1) {
    float dist = length(uCameraPos - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(max(0.0, dist - 230.0) * uFogDensity, 1.45));
    outSrgb = mix(outSrgb, uFogColor, clamp(fogFactor, 0.0, 0.90));
  }

  fragColor = vec4(outSrgb, outAlpha);
}
`;

// Post-Processing Shaders (Selective Bloom Extraction + Tilt-Shift DoF Composite)
const POST_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const BLOOM_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneTex;
uniform vec2 uTexelSize;
out vec4 fragColor;

vec3 extractBright(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = smoothstep(0.68, 0.96, luma);
  return c * knee;
}

void main() {
  // 9-tap tent filter downsample + highlight extraction
  vec2 ts = uTexelSize * 2.2;
  vec3 sum = extractBright(texture(uSceneTex, vUv).rgb) * 0.25;
  sum += extractBright(texture(uSceneTex, vUv + vec2( ts.x,  ts.y)).rgb) * 0.125;
  sum += extractBright(texture(uSceneTex, vUv + vec2(-ts.x,  ts.y)).rgb) * 0.125;
  sum += extractBright(texture(uSceneTex, vUv + vec2( ts.x, -ts.y)).rgb) * 0.125;
  sum += extractBright(texture(uSceneTex, vUv + vec2(-ts.x, -ts.y)).rgb) * 0.125;
  sum += extractBright(texture(uSceneTex, vUv + vec2( ts.x * 2.0, 0.0)).rgb) * 0.0625;
  sum += extractBright(texture(uSceneTex, vUv + vec2(-ts.x * 2.0, 0.0)).rgb) * 0.0625;
  sum += extractBright(texture(uSceneTex, vUv + vec2(0.0,  ts.y * 2.0)).rgb) * 0.0625;
  sum += extractBright(texture(uSceneTex, vUv + vec2(0.0, -ts.y * 2.0)).rgb) * 0.0625;
  fragColor = vec4(sum, 1.0);
}
`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneTex;
uniform sampler2D uBloomTex;
uniform vec2 uTexelSize;
uniform int uEnableBloom;
uniform int uEnableTiltShift;
uniform float uTiltShiftStrength;
out vec4 fragColor;

const vec2 RING[8] = vec2[8](
  vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
  vec2(0.707, 0.707), vec2(-0.707, 0.707), vec2(0.707, -0.707), vec2(-0.707, -0.707)
);

void main() {
  vec3 col = texture(uSceneTex, vUv).rgb;

  // Subtle Nintendo Switch diorama Tilt-Shift Depth of Field at far top & near bottom edges
  if (uEnableTiltShift == 1 && uTiltShiftStrength > 0.01) {
    float topBlur = smoothstep(0.78, 0.99, vUv.y);
    float botBlur = smoothstep(0.18, 0.01, vUv.y) * 0.75;
    float coc = clamp(max(topBlur, botBlur), 0.0, 1.0) * uTiltShiftStrength;
    if (coc > 0.02) {
      vec2 radius = uTexelSize * (coc * 2.4);
      vec3 blurred = col * 0.28;
      for (int i = 0; i < 8; ++i) {
        blurred += texture(uSceneTex, vUv + RING[i] * radius).rgb * 0.09;
      }
      col = mix(col, blurred, clamp(coc, 0.0, 0.85));
    }
  }

  if (uEnableBloom == 1) {
    // 5-tap upsample from half-res bloom texture
    vec2 bts = uTexelSize * 3.0;
    vec3 bloom = texture(uBloomTex, vUv).rgb * 0.4;
    bloom += texture(uBloomTex, vUv + vec2( bts.x,  bts.y)).rgb * 0.15;
    bloom += texture(uBloomTex, vUv + vec2(-bts.x,  bts.y)).rgb * 0.15;
    bloom += texture(uBloomTex, vUv + vec2( bts.x, -bts.y)).rgb * 0.15;
    bloom += texture(uBloomTex, vUv + vec2(-bts.x, -bts.y)).rgb * 0.15;
    col += bloom * 0.28;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const SPRITE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec2 aUv;

uniform mat4 uViewProj;
uniform vec3 uWorldPos;
uniform vec2 uSize;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec4 uUvRect;

out vec2 vUv;

void main() {
  vec3 pos = uWorldPos + uCamRight * (aCorner.x * uSize.x) + uCamUp * (aCorner.y * uSize.y);
  vUv = uUvRect.xy + aUv * uUvRect.zw;
  gl_Position = uViewProj * vec4(pos, 1.0);
}
`;

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec3 uTint;
uniform float uAlpha;
out vec4 fragColor;
void main() {
  vec4 c = texture(uTex, vUv);
  if (c.a < 0.04) discard;
  fragColor = vec4(c.rgb * uTint, c.a * uAlpha);
}
`;

const FLAT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uViewProj * uModel * vec4(aPos, 1.0);
}
`;

const FLAT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}
`;

// ---------------------------------------------------------------------------
// WebGL2 Compilation & Normal Helpers
// ---------------------------------------------------------------------------

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL2 shader compile error: ${info}`);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${info}`);
  }
  return prog;
}

function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;

    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }

  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      normals[i] = nx / len;
      normals[i + 1] = ny / len;
      normals[i + 2] = nz / len;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
}

function createContactShadowCanvas() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(10, 14, 24, 0.50)');
  grad.addColorStop(0.55, 'rgba(10, 14, 24, 0.24)');
  grad.addColorStop(1.0, 'rgba(10, 14, 24, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

// Legacy 2.5D fallback sprite sheet (used ONLY if user explicitly toggles characters3D = false)
function createClassicFallbackSpriteSheet(capColor, jacketColor) {
  const fw = 16, fh = 24;
  const canvas = document.createElement('canvas');
  canvas.width = fw * 3;
  canvas.height = fh * 4;
  const ctx = canvas.getContext('2d');
  for (let dir = 0; dir < 4; dir++) {
    for (let f = 0; f < 3; f++) {
      const ox = f * fw, oy = dir * fh;
      ctx.fillStyle = '#161b26';
      ctx.fillRect(ox + 3, oy + 2, 10, 18);
      ctx.fillStyle = capColor;
      ctx.fillRect(ox + 4, oy + 2, 8, 4);
      ctx.fillStyle = dir === 1 ? '#4a3222' : '#f6d2b4';
      ctx.fillRect(ox + 4, oy + 6, 8, 5);
      ctx.fillStyle = jacketColor;
      ctx.fillRect(ox + 4, oy + 11, 8, 7);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(ox + 4, oy + 18, 3, 4);
      ctx.fillRect(ox + 9, oy + 18, 3, 4);
    }
  }
  return canvas;
}

// ---------------------------------------------------------------------------
// HD3DRenderer Class
// ---------------------------------------------------------------------------

export class HD3DRenderer {
  constructor(canvas, streamer) {
    this.canvas = canvas;
    this.streamer = streamer;
    this.gl = null;
    this.anisoExt = null;
    this.maxAniso = 1;

    this.settings = {
      visualStyle: 'natural', // natural | crisp | classic
      timeOfDay: 'day',       // morning | day | sunset | night | auto
      season: 'spring',       // spring | summer | autumn | winter
      showBuildings: true,
      enableShadows: true,
      animatedWater: true,
      enableFog: true,
      enableBloom: true,
      enableTiltShift: true,
      characters3D: true,
      showCollisionOverlay: false,
      cameraMode: 'classic',  // classic | free | topdown
      cameraZoom: 1.0,
      pixelFilter: 'sharp',   // sharp | nearest | linear
    };

    // Camera state
    this.camPos = [0, 140, 200];
    this.camTarget = [0, 0, 0];
    this.camYaw = 0;
    this.camPitch = 0.68;
    this._freeYaw = 0;
    this._freePitch = 0.62;
    this._dragging = false;
    this._lastMouseX = 0;
    this._lastMouseY = 0;

    // Smooth character rotation state
    this._playerYaw = 0;
    this._playerYawInit = false;

    // Clocks
    this._elapsed = 0;
    this._autoCyclePhase = 0.32;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._currentFps = 60;

    // GPU caches
    this._chunkGpuCache = new Map();
    this._buildingGpuCache = new Map();
    this._overlayGpuCache = new Map();
    this._textureCache = new Map();
    this._charRigCache = new Map(); // 'player' | 0..11 -> { torso, head, arm, leg } GPU VAOs
    this._placeholderBoxGpu = null;

    // Matrices
    this._proj = mat4Create();
    this._view = mat4Create();
    this._viewProj = mat4Create();
    this._lightProj = mat4Create();
    this._lightView = mat4Create();
    this._lightVP = mat4Create();
    this._modelMat = mat4Create();

    // 2048x2048 Shadow Map FBO
    this._shadowSize = 2048;
    this._shadowFbo = null;
    this._shadowTex = null;

    // Post-Process Scene + Half-Res Bloom FBOs
    this._fboWidth = 0;
    this._fboHeight = 0;
    this._sceneFbo = null;
    this._sceneTex = null;
    this._sceneDepthRb = null;
    this._bloomFbo = null;
    this._bloomTex = null;
    this._postVao = null;

    // Programs
    this._skyProg = null;
    this._skyVao = null;
    this._skyLoc = {};
    this._shadowProg = null;
    this._shadowLoc = {};
    this._worldProg = null;
    this._worldLoc = {};
    this._bloomProg = null;
    this._bloomLoc = {};
    this._compositeProg = null;
    this._compositeLoc = {};
    this._spriteProg = null;
    this._spriteLoc = {};
    this._spriteVao = null;
    this._flatProg = null;
    this._flatLoc = {};

    this._whiteTex = null;
    this._contactShadowTex = null;
    this._playerFallbackTex = null;
    this._npcFallbackTex = null;

    this._stats = {
      drawCalls: 0,
      triangles: 0,
      chunksRendered: 0,
      buildingsRendered: 0,
      characters3DRendered: 0,
      texturesLoaded: 0,
      fps: 60,
    };

    this._boundListeners = [];
  }

  init() {
    const gl = this.canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported in this browser.');
    }
    this.gl = gl;

    this.anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    if (this.anisoExt) {
      this.maxAniso = Math.min(8, gl.getParameter(this.anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
    }

    // Sky program
    this._skyProg = createProgram(gl, SKY_VS, SKY_FS);
    this._skyVao = gl.createVertexArray();
    this._postVao = gl.createVertexArray();
    this._skyLoc = {
      uSkyTop: gl.getUniformLocation(this._skyProg, 'uSkyTop'),
      uSkyHorizon: gl.getUniformLocation(this._skyProg, 'uSkyHorizon'),
      uSunColor: gl.getUniformLocation(this._skyProg, 'uSunColor'),
      uSeasonTint: gl.getUniformLocation(this._skyProg, 'uSeasonTint'),
      uIsInterior: gl.getUniformLocation(this._skyProg, 'uIsInterior'),
    };

    // Shadow program
    this._shadowProg = createProgram(gl, SHADOW_VS, SHADOW_FS);
    this._shadowLoc = {
      uLightVP: gl.getUniformLocation(this._shadowProg, 'uLightVP'),
      uModel: gl.getUniformLocation(this._shadowProg, 'uModel'),
    };

    // Main Natural Volumetric 3D world & character program
    this._worldProg = createProgram(gl, WORLD_VS, WORLD_FS);
    const wp = this._worldProg;
    this._worldLoc = {
      uViewProj: gl.getUniformLocation(wp, 'uViewProj'),
      uModel: gl.getUniformLocation(wp, 'uModel'),
      uLightVP: gl.getUniformLocation(wp, 'uLightVP'),
      uTex: gl.getUniformLocation(wp, 'uTex'),
      uShadowMap: gl.getUniformLocation(wp, 'uShadowMap'),
      uHasTex: gl.getUniformLocation(wp, 'uHasTex'),
      uTexSize: gl.getUniformLocation(wp, 'uTexSize'),
      uPixelFilter: gl.getUniformLocation(wp, 'uPixelFilter'),
      uVisualStyle: gl.getUniformLocation(wp, 'uVisualStyle'),
      uIsCharacter: gl.getUniformLocation(wp, 'uIsCharacter'),
      uAlpha: gl.getUniformLocation(wp, 'uAlpha'),
      uAlphaTest: gl.getUniformLocation(wp, 'uAlphaTest'),
      uIsWater: gl.getUniformLocation(wp, 'uIsWater'),
      uAnimatedWater: gl.getUniformLocation(wp, 'uAnimatedWater'),
      uTime: gl.getUniformLocation(wp, 'uTime'),
      uCameraPos: gl.getUniformLocation(wp, 'uCameraPos'),
      uSunDir: gl.getUniformLocation(wp, 'uSunDir'),
      uSunColor: gl.getUniformLocation(wp, 'uSunColor'),
      uSunIntensity: gl.getUniformLocation(wp, 'uSunIntensity'),
      uAmbientSky: gl.getUniformLocation(wp, 'uAmbientSky'),
      uAmbientGround: gl.getUniformLocation(wp, 'uAmbientGround'),
      uFogColor: gl.getUniformLocation(wp, 'uFogColor'),
      uFogDensity: gl.getUniformLocation(wp, 'uFogDensity'),
      uEnableFog: gl.getUniformLocation(wp, 'uEnableFog'),
      uEnableShadows: gl.getUniformLocation(wp, 'uEnableShadows'),
      uSeasonTint: gl.getUniformLocation(wp, 'uSeasonTint'),
    };

    // Post-processing programs
    this._bloomProg = createProgram(gl, POST_VS, BLOOM_FS);
    this._bloomLoc = {
      uSceneTex: gl.getUniformLocation(this._bloomProg, 'uSceneTex'),
      uTexelSize: gl.getUniformLocation(this._bloomProg, 'uTexelSize'),
    };

    this._compositeProg = createProgram(gl, POST_VS, COMPOSITE_FS);
    this._compositeLoc = {
      uSceneTex: gl.getUniformLocation(this._compositeProg, 'uSceneTex'),
      uBloomTex: gl.getUniformLocation(this._compositeProg, 'uBloomTex'),
      uTexelSize: gl.getUniformLocation(this._compositeProg, 'uTexelSize'),
      uEnableBloom: gl.getUniformLocation(this._compositeProg, 'uEnableBloom'),
      uEnableTiltShift: gl.getUniformLocation(this._compositeProg, 'uEnableTiltShift'),
      uTiltShiftStrength: gl.getUniformLocation(this._compositeProg, 'uTiltShiftStrength'),
    };

    // Contact shadow / 2.5D fallback sprite program
    this._spriteProg = createProgram(gl, SPRITE_VS, SPRITE_FS);
    const sp = this._spriteProg;
    this._spriteLoc = {
      uViewProj: gl.getUniformLocation(sp, 'uViewProj'),
      uWorldPos: gl.getUniformLocation(sp, 'uWorldPos'),
      uSize: gl.getUniformLocation(sp, 'uSize'),
      uCamRight: gl.getUniformLocation(sp, 'uCamRight'),
      uCamUp: gl.getUniformLocation(sp, 'uCamUp'),
      uUvRect: gl.getUniformLocation(sp, 'uUvRect'),
      uTex: gl.getUniformLocation(sp, 'uTex'),
      uTint: gl.getUniformLocation(sp, 'uTint'),
      uAlpha: gl.getUniformLocation(sp, 'uAlpha'),
    };

    this._flatProg = createProgram(gl, FLAT_VS, FLAT_FS);
    this._flatLoc = {
      uViewProj: gl.getUniformLocation(this._flatProg, 'uViewProj'),
      uModel: gl.getUniformLocation(this._flatProg, 'uModel'),
    };

    this._initShadowFbo();
    this._initBuiltInTextures();
    this._initSpriteQuad();
    this._initPlaceholderBox();

    // Pre-build Player 3D articulated rig immediately
    this._getOrCreateCharacterRig('player');

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.resize();
    return this;
  }

  _initShadowFbo() {
    const gl = this.gl;
    const size = this._shadowSize;
    this._shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._shadowTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      size,
      size,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._shadowFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this._shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _ensurePostProcessFbos(w, h) {
    if (this._sceneFbo && this._fboWidth === w && this._fboHeight === h) return;
    const gl = this.gl;

    if (this._sceneFbo) gl.deleteFramebuffer(this._sceneFbo);
    if (this._sceneTex) gl.deleteTexture(this._sceneTex);
    if (this._sceneDepthRb) gl.deleteRenderbuffer(this._sceneDepthRb);
    if (this._bloomFbo) gl.deleteFramebuffer(this._bloomFbo);
    if (this._bloomTex) gl.deleteTexture(this._bloomTex);

    this._fboWidth = w;
    this._fboHeight = h;

    // Full-res RGBA8 Scene FBO + Depth24 Renderbuffer
    this._sceneTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._sceneDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this._sceneDepthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);

    this._sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._sceneTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this._sceneDepthRb);

    // Half-res RGBA8 Bloom FBO
    const bw = Math.max(1, w >> 1);
    const bh = Math.max(1, h >> 1);
    this._bloomTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._bloomTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._bloomFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._bloomFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._bloomTex, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  _initBuiltInTextures() {
    const gl = this.gl;
    this._whiteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._whiteTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255])
    );

    this._contactShadowTex = this._uploadCanvasTexture(createContactShadowCanvas(), gl.LINEAR);
    this._playerFallbackTex = this._uploadCanvasTexture(
      createClassicFallbackSpriteSheet('#d9383a', '#2563eb'),
      gl.NEAREST
    );
    this._npcFallbackTex = this._uploadCanvasTexture(
      createClassicFallbackSpriteSheet('#0f766e', '#f59e0b'),
      gl.NEAREST
    );
  }

  _uploadCanvasTexture(canvas, filter) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _initSpriteQuad() {
    const gl = this.gl;
    const verts = new Float32Array([
      -0.5, 0.0, 0.0, 1.0,
       0.5, 0.0, 1.0, 1.0,
       0.5, 1.0, 1.0, 0.0,
      -0.5, 0.0, 0.0, 1.0,
       0.5, 1.0, 1.0, 0.0,
      -0.5, 1.0, 0.0, 0.0,
    ]);
    this._spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this._spriteVao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
  }

  _initPlaceholderBox() {
    const gl = this.gl;
    const hw = 14, h = 28, hd = 14;
    const c = [0.45, 0.72, 0.96, 0.32];
    const faces = [
      [-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, 0, hd], [hw, h, hd], [-hw, h, hd],
      [hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd],
      [-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, 0, -hd], [-hw, h, hd], [-hw, h, -hd],
      [hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, 0, hd], [hw, h, -hd], [hw, h, hd],
      [-hw, h, hd], [hw, h, hd], [hw, h, -hd], [-hw, h, hd], [hw, h, -hd], [-hw, h, -hd],
    ];
    const data = new Float32Array(faces.length * 7);
    for (let i = 0; i < faces.length; i++) {
      data[i * 7 + 0] = faces[i][0];
      data[i * 7 + 1] = faces[i][1];
      data[i * 7 + 2] = faces[i][2];
      data[i * 7 + 3] = c[0];
      data[i * 7 + 4] = c[1];
      data[i * 7 + 5] = c[2];
      data[i * 7 + 6] = c[3];
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    this._placeholderBoxGpu = { vao, vbo, count: faces.length };
  }

  _uploadMeshBuilderPart(mb) {
    const gl = this.gl;
    const positions = new Float32Array(mb.positions);
    const normals = new Float32Array(mb.normals);
    const uvs = new Float32Array(mb.uvs);
    const colors = new Float32Array(mb.colors);
    const indices = new Uint16Array(mb.indices);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    const uvBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

    const colBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    return {
      vao,
      buffers: [posBuf, normBuf, uvBuf, colBuf, idxBuf],
      indexCount: indices.length,
      indexType: gl.UNSIGNED_SHORT,
      triangleCount: Math.floor(indices.length / 3),
    };
  }

  _getOrCreateCharacterRig(key) {
    const existing = this._charRigCache.get(key);
    if (existing) return existing;

    const arch =
      key === 'player'
        ? PLAYER_ARCHETYPE
        : NPC_ARCHETYPES[Math.abs(Number(key) || 0) % NPC_ARCHETYPES.length];
    const parts = buildCharacterArchetypeBuffers(arch);
    const rig = {
      torso: this._uploadMeshBuilderPart(parts.torso),
      head: this._uploadMeshBuilderPart(parts.head),
      arm: this._uploadMeshBuilderPart(parts.arm),
      leg: this._uploadMeshBuilderPart(parts.leg),
    };
    this._charRigCache.set(key, rig);
    return rig;
  }

  resize() {
    if (!this.canvas || !this.gl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  setHDSettings(opts = {}) {
    Object.assign(this.settings, opts);
    if (opts.cameraZoom !== undefined) {
      this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, Number(opts.cameraZoom) || 1.0));
    }
    if (opts.visualStyle === 'classic' && opts.pixelFilter === undefined) {
      this.settings.pixelFilter = 'nearest';
    } else if (opts.visualStyle === 'natural' && opts.pixelFilter === undefined) {
      this.settings.pixelFilter = 'sharp';
    }
    return this.getHDSettings();
  }

  getHDSettings() {
    return { ...this.settings };
  }

  cycleCameraMode() {
    const modes = ['classic', 'free', 'topdown'];
    const idx = modes.indexOf(this.settings.cameraMode);
    this.settings.cameraMode = modes[(idx + 1) % modes.length];
    return this.settings.cameraMode;
  }

  cycleTimeOfDay() {
    const times = ['morning', 'day', 'sunset', 'night', 'auto'];
    const idx = times.indexOf(this.settings.timeOfDay);
    this.settings.timeOfDay = times[(idx + 1) % times.length];
    return this.settings.timeOfDay;
  }

  getCameraYaw() {
    return this.settings.cameraMode === 'free' ? this._freeYaw : 0;
  }

  attachCameraControls(element) {
    const onDown = (e) => {
      if (e.button === 0 || e.button === 2) {
        this._dragging = true;
        this._lastMouseX = e.clientX;
        this._lastMouseY = e.clientY;
      }
    };
    const onMove = (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastMouseX;
      const dy = e.clientY - this._lastMouseY;
      this._lastMouseX = e.clientX;
      this._lastMouseY = e.clientY;
      if (this.settings.cameraMode === 'free') {
        this._freeYaw -= dx * 0.0065;
        this._freePitch = Math.max(0.16, Math.min(1.44, this._freePitch + dy * 0.0055));
      }
    };
    const onUp = () => {
      this._dragging = false;
    };
    const onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.08 : 0.92;
      this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, this.settings.cameraZoom * factor));
    };
    const onCtx = (e) => e.preventDefault();

    element.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onCtx);

    this._boundListeners.push(
      [element, 'mousedown', onDown],
      [window, 'mousemove', onMove],
      [window, 'mouseup', onUp],
      [element, 'wheel', onWheel],
      [element, 'contextmenu', onCtx]
    );
  }

  // -------------------------------------------------------------------------
  // Texture & Mesh GPU Upload
  // -------------------------------------------------------------------------

  _getOrLoadTexture(texMeta) {
    if (!texMeta || !texMeta.url) return null;
    const gl = this.gl;
    const key = `${texMeta.url}|${texMeta.repeat_s ? 1 : 0}${texMeta.repeat_t ? 1 : 0}${texMeta.flip_s ? 1 : 0}${texMeta.flip_t ? 1 : 0}`;
    const existing = this._textureCache.get(key);
    if (existing) return existing;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([215, 220, 228, 255])
    );

    const wrapS = texMeta.repeat_s
      ? texMeta.flip_s
        ? gl.MIRRORED_REPEAT
        : gl.REPEAT
      : gl.CLAMP_TO_EDGE;
    const wrapT = texMeta.repeat_t
      ? texMeta.flip_t
        ? gl.MIRRORED_REPEAT
        : gl.REPEAT
      : gl.CLAMP_TO_EDGE;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const record = {
      tex,
      width: texMeta.width || 16,
      height: texMeta.height || 16,
      ready: false,
      name: texMeta.name || '',
    };
    this._textureCache.set(key, record);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!this.gl) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (this.anisoExt) {
        gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
      }
      record.width = img.naturalWidth || record.width;
      record.height = img.naturalHeight || record.height;
      record.ready = true;
    };
    img.src = texMeta.url;
    return record;
  }

  _uploadMeshBatches(mesh3d) {
    const gl = this.gl;
    if (!mesh3d || !Array.isArray(mesh3d.batches)) return [];

    const texMetaByKey = new Map();
    if (Array.isArray(mesh3d.textures)) {
      for (const t of mesh3d.textures) {
        if (t && t.tex_key) texMetaByKey.set(t.tex_key, t);
      }
    }

    const gpuBatches = [];
    for (const batch of mesh3d.batches) {
      if (!batch.positions || !batch.indices || batch.indices.length === 0) continue;

      const positions = new Float32Array(batch.positions);
      const uvs = batch.uvs && batch.uvs.length > 0
        ? new Float32Array(batch.uvs)
        : new Float32Array((positions.length / 3) * 2);
      const colors = batch.colors && batch.colors.length === positions.length
        ? new Float32Array(batch.colors)
        : new Float32Array(positions.length).fill(1.0);

      const useUint32 = (positions.length / 3) > 65535;
      const indices = useUint32 ? new Uint32Array(batch.indices) : new Uint16Array(batch.indices);
      const normals = batch.normals && batch.normals.length === positions.length
        ? new Float32Array(batch.normals)
        : computeNormals(positions, indices);

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

      const normBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

      const colBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);

      const idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      gl.bindVertexArray(null);

      const texMeta = batch.tex_key ? texMetaByKey.get(batch.tex_key) : null;
      const texRec = texMeta ? this._getOrLoadTexture(texMeta) : null;
      const matName = `${batch.material_name || ''} ${batch.tex_name || ''} ${texMeta?.name || ''}`;
      const isWater = WATER_REGEX.test(matName);
      const rawAlpha = batch.alpha !== undefined ? batch.alpha : 31;
      const alphaNorm = rawAlpha > 1 ? Math.min(1.0, rawAlpha / 31.0) : rawAlpha;
      const isTranslucent = alphaNorm > 0.02 && alphaNorm < 0.96;

      gpuBatches.push({
        vao,
        buffers: [posBuf, normBuf, uvBuf, colBuf, idxBuf],
        indexCount: indices.length,
        indexType: useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        triangleCount: Math.floor(indices.length / 3),
        texRec,
        alpha: alphaNorm <= 0.02 ? 1.0 : alphaNorm,
        isTranslucent,
        isWater,
        cullMode: batch.cull_mode || 'none',
      });
    }

    return gpuBatches;
  }

  _ensureChunkGpu(chunk) {
    if (!chunk.ready || !chunk.mesh3d) return null;
    const existing = this._chunkGpuCache.get(chunk.key);
    if (existing && !chunk.gpuDirty && existing.chunkId === chunk.chunkId) {
      return existing;
    }
    if (existing) {
      this._disposeBatchList(existing.batches);
    }
    const batches = this._uploadMeshBatches(chunk.mesh3d);
    const gpu = { chunkId: chunk.chunkId, batches };
    this._chunkGpuCache.set(chunk.key, gpu);
    chunk.gpuDirty = false;
    return gpu;
  }

  _ensureBuildingGpu(modelId, isInterior, packId = null) {
    const key = `${isInterior ? 1 : 0}:${packId ?? 'auto'}:${modelId}`;
    const existing = this._buildingGpuCache.get(key);
    if (existing) return existing;

    const mesh = this.streamer.getBuildingMesh(modelId, isInterior, packId);
    if (!mesh) return null;
    if (mesh.failed) {
      const failedRec = { failed: true, batches: [] };
      this._buildingGpuCache.set(key, failedRec);
      return failedRec;
    }

    const batches = this._uploadMeshBatches(mesh);
    const rec = { failed: batches.length === 0, batches, bounds: mesh.bounds || null };
    this._buildingGpuCache.set(key, rec);
    return rec;
  }

  _ensureCollisionOverlayGpu(chunk) {
    if (!chunk.ready || !chunk.data || !Array.isArray(chunk.data.tiles)) return null;
    const existing = this._overlayGpuCache.get(chunk.key);
    if (existing && existing.chunkId === chunk.chunkId) return existing;

    const gl = this.gl;
    const verts = [];
    const pushQuad = (x0, z0, x1, z1, y, r, g, b, a) => {
      verts.push(
        x0, y, z0, r, g, b, a,
        x1, y, z0, r, g, b, a,
        x1, y, z1, r, g, b, a,
        x0, y, z0, r, g, b, a,
        x1, y, z1, r, g, b, a,
        x0, y, z1, r, g, b, a
      );
    };

    for (const t of chunk.data.tiles) {
      const x0 = -HALF_CHUNK + t.x * TILE_SIZE + 0.8;
      const z0 = -HALF_CHUNK + t.y * TILE_SIZE + 0.8;
      const x1 = x0 + TILE_SIZE - 1.6;
      const z1 = z0 + TILE_SIZE - 1.6;
      const y = (t.elevation && t.elevation < 32 ? t.elevation * 8.0 : 0) + 1.2;
      const beh = t.behavior || 0;

      if (beh >= 0x60 && beh <= 0x6f) {
        pushQuad(x0, z0, x1, z1, y, 0.96, 0.25, 0.85, 0.55);
      } else if ((beh >= 0x10 && beh <= 0x18) || (beh >= 0x94 && beh <= 0x97)) {
        pushQuad(x0, z0, x1, z1, y, 0.12, 0.72, 0.96, 0.40);
      } else if (beh >= 0x38 && beh <= 0x3b) {
        pushQuad(x0, z0, x1, z1, y, 0.98, 0.68, 0.14, 0.50);
      } else if (beh >= 2 && beh <= 13) {
        pushQuad(x0, z0, x1, z1, y, 0.16, 0.86, 0.42, 0.36);
      } else if (!t.walkable || (t.collision & 1) !== 0) {
        pushQuad(x0, z0, x1, z1, y, 0.95, 0.22, 0.22, 0.34);
      }
    }

    const arr = new Float32Array(verts);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);

    const rec = { chunkId: chunk.chunkId, vao, vbo, count: verts.length / 7 };
    this._overlayGpuCache.set(chunk.key, rec);
    return rec;
  }

  _disposeBatchList(batches) {
    const gl = this.gl;
    if (!gl || !batches) return;
    for (const b of batches) {
      if (b.vao) gl.deleteVertexArray(b.vao);
      if (b.buffers) {
        for (const buf of b.buffers) gl.deleteBuffer(buf);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Atmosphere, Camera & Articulated 3D Character Pose Assembly
  // -------------------------------------------------------------------------

  _isInteriorActive(activeChunks) {
    if (this.streamer && this.streamer.isInteriorMode()) return true;
    for (const ch of activeChunks) {
      if (ch.isInterior || ch.data?.area_info?.is_interior) return true;
    }
    return false;
  }

  _computeAtmosphere(dt, inInterior) {
    if (inInterior) {
      return INTERIOR_PRESET;
    }
    if (this.settings.timeOfDay === 'auto') {
      this._autoCyclePhase = (this._autoCyclePhase + dt * 0.016) % 1.0;
      const stages = ['night', 'morning', 'day', 'sunset', 'night'];
      const scaled = this._autoCyclePhase * 4.0;
      const idx = Math.floor(scaled) % 4;
      const t = scaled - Math.floor(scaled);
      const a = TIME_PRESETS[stages[idx]];
      const b = TIME_PRESETS[stages[idx + 1]];
      return {
        skyTop: lerpVec3(a.skyTop, b.skyTop, t),
        skyHorizon: lerpVec3(a.skyHorizon, b.skyHorizon, t),
        fogColor: lerpVec3(a.fogColor, b.fogColor, t),
        sunDir: lerpVec3(a.sunDir, b.sunDir, t),
        sunColor: lerpVec3(a.sunColor, b.sunColor, t),
        sunIntensity: lerp(a.sunIntensity, b.sunIntensity, t),
        ambientSky: lerpVec3(a.ambientSky, b.ambientSky, t),
        ambientGround: lerpVec3(a.ambientGround, b.ambientGround, t),
        fogDensity: lerp(a.fogDensity, b.fogDensity, t),
      };
    }
    return TIME_PRESETS[this.settings.timeOfDay] || TIME_PRESETS.day;
  }

  _updateCamera(dt, playerState, inInterior, activeChunks = []) {
    const px = playerState ? playerState.x : 0;
    const py = playerState ? playerState.y + (playerState.jumpHeight || 0) : 0;
    const pz = playerState ? playerState.z : 0;

    const zoom = this.settings.cameraZoom;
    let targetDist, pitch, yaw, fovDeg;

    if (this.settings.cameraMode === 'topdown') {
      targetDist = (inInterior ? 260 : 350) * zoom;
      pitch = 1.30;
      yaw = 0;
      fovDeg = 38;
    } else if (this.settings.cameraMode === 'free') {
      targetDist = (inInterior ? 175 : 210) * zoom;
      pitch = this._freePitch;
      yaw = this._freeYaw;
      fovDeg = 40;
    } else {
      // Classic Gen 5 perspective — framed cleanly indoors so all room walls & furniture fit!
      targetDist = (inInterior ? 196 : 218) * zoom;
      pitch = inInterior ? 0.72 : 0.65;
      yaw = 0;
      fovDeg = inInterior ? 35 : 33;
    }

    this.camYaw = yaw;
    this.camPitch = pitch;

    let focusX = px;
    let focusZ = pz;
    // In single-room interiors, gently pull camera target toward room BMD0 center so north wall & furniture are never clipped when standing on the south doormat
    if (inInterior && this.settings.cameraMode === 'classic' && activeChunks.length === 1) {
      const ch = activeChunks[0];
      const b = ch && ch.mesh3d && ch.mesh3d.bounds;
      if (b && b.max_x > b.min_x && b.max_z > b.min_z) {
        const roomCx = ch.worldX + (b.min_x + b.max_x) * 0.5;
        const roomCz = ch.worldZ + (b.min_z + b.max_z) * 0.5;
        focusX = lerp(px, roomCx, 0.38);
        focusZ = lerp(pz, roomCz, 0.42);
      }
    }

    const desiredTarget = [focusX, py + 13.0, focusZ];
    const jumpDist = Math.hypot(
      desiredTarget[0] - this.camTarget[0],
      desiredTarget[2] - this.camTarget[2]
    );
    const smooth = jumpDist > 380 ? 1.0 : 1.0 - Math.exp(-Math.min(dt, 0.05) * 12.0);
    this.camTarget[0] = lerp(this.camTarget[0], desiredTarget[0], smooth);
    this.camTarget[1] = lerp(this.camTarget[1], desiredTarget[1], smooth);
    this.camTarget[2] = lerp(this.camTarget[2], desiredTarget[2], smooth);

    const horiz = Math.cos(pitch) * targetDist;
    const vert = Math.sin(pitch) * targetDist;

    this.camPos[0] = this.camTarget[0] + Math.sin(yaw) * horiz;
    this.camPos[1] = this.camTarget[1] + vert;
    this.camPos[2] = this.camTarget[2] + Math.cos(yaw) * horiz;

    const aspect = Math.max(0.1, this.canvas.width / Math.max(1, this.canvas.height));
    mat4Perspective(this._proj, (fovDeg * Math.PI) / 180, aspect, 4.0, 3200.0);
    mat4LookAt(this._view, this.camPos, this.camTarget, [0, 1, 0]);
    mat4Multiply(this._viewProj, this._proj, this._view);
  }

  _updateLightMatrix(atmo, focusX, focusY, focusZ, inInterior) {
    const s = atmo.sunDir;
    const len = Math.hypot(s[0], s[1], s[2]) || 1;
    const lx = s[0] / len, ly = s[1] / len, lz = s[2] / len;

    const extent = inInterior ? 210 : 320;
    const texelWorld = (extent * 2) / this._shadowSize;
    const snapX = Math.round(focusX / texelWorld) * texelWorld;
    const snapZ = Math.round(focusZ / texelWorld) * texelWorld;

    const eye = [snapX + lx * 420, focusY + ly * 420, snapZ + lz * 420];
    const target = [snapX, focusY, snapZ];

    mat4Ortho(this._lightProj, -extent, extent, -extent, extent, 20, 1100);
    mat4LookAt(this._lightView, eye, target, [0, 1, 0]);
    mat4Multiply(this._lightVP, this._lightProj, this._lightView);
  }

  /**
   * Assemble articulated 3D draw parts (torso, head, left/right arms, left/right legs)
   * for player and all visible NPCs so they cast real 3D shadows and receive 3D lighting.
   */
  _build3DCharacterDrawList(dt, playerState, activeChunks) {
    const drawParts = [];
    const shadowBlobs = [];
    let charCount = 0;

    const pushArticulatedCharacter = (rig, wx, wy, wz, yaw, walkPhase, isMoving, isRunning, idleSeed) => {
      charCount++;
      const swingAmp = isMoving ? (isRunning ? 0.85 : 0.60) : 0.0;
      const s = isMoving ? Math.sin(walkPhase * 1.45) : 0.0;
      const bounce = isMoving
        ? Math.abs(Math.sin(walkPhase * 1.45)) * (isRunning ? 1.35 : 0.85)
        : Math.sin(this._elapsed * 2.4 + idleSeed) * 0.22;
      const lean = isMoving ? (isRunning ? 0.13 : 0.06) : 0.0;

      const root = mat4Create();
      mat4FromTranslationRotationY(root, wx, wy + bounce, wz, yaw, 1.0, 1.0, 1.0);

      // Torso (slight forward lean when running)
      const torsoMat = mat4Create();
      mat4PartTransform(torsoMat, root, 0, 0, 0, lean, 0, 0);
      drawParts.push({ part: rig.torso, model: torsoMat });

      // Head (subtle counter-bob & idle look)
      const headTurn = isMoving ? Math.sin(walkPhase * 0.725) * 0.05 : Math.sin(this._elapsed * 1.3 + idleSeed) * 0.08;
      const headMat = mat4Create();
      mat4PartTransform(headMat, root, 0, 14.0, lean * 1.5, -lean * 0.35, headTurn, 0);
      drawParts.push({ part: rig.head, model: headMat });

      // Left Arm (+X shoulder) & Right Arm (-X shoulder) swing opposite to legs
      const leftArmMat = mat4Create();
      mat4PartTransform(leftArmMat, root, 4.15, 12.6, 0, s * swingAmp, 0, 0.10);
      drawParts.push({ part: rig.arm, model: leftArmMat });

      const rightArmMat = mat4Create();
      mat4PartTransform(rightArmMat, root, -4.15, 12.6, 0, -s * swingAmp, 0, -0.10);
      drawParts.push({ part: rig.arm, model: rightArmMat });

      // Left Leg (+X hip) & Right Leg (-X hip)
      const leftLegMat = mat4Create();
      mat4PartTransform(leftLegMat, root, 1.85, 7.0 - bounce * 0.35, 0, -s * swingAmp * 0.92, 0, 0);
      drawParts.push({ part: rig.leg, model: leftLegMat });

      const rightLegMat = mat4Create();
      mat4PartTransform(rightLegMat, root, -1.85, 7.0 - bounce * 0.35, 0, s * swingAmp * 0.92, 0, 0);
      drawParts.push({ part: rig.leg, model: rightLegMat });
    };

    // 1. Player 3D Articulated Trainer
    if (playerState) {
      const targetYaw = facingToYaw(playerState.facing || 'south');
      if (!this._playerYawInit) {
        this._playerYaw = targetYaw;
        this._playerYawInit = true;
      } else {
        this._playerYaw = lerpAngle(
          this._playerYaw,
          targetYaw,
          1.0 - Math.exp(-Math.min(dt, 0.05) * 18.0)
        );
      }

      const jumpH = playerState.jumpHeight || 0;
      const playerRig = this._getOrCreateCharacterRig('player');
      pushArticulatedCharacter(
        playerRig,
        playerState.x,
        playerState.y + jumpH,
        playerState.z,
        this._playerYaw,
        playerState.walkPhase || 0,
        !!playerState.isMoving,
        !!playerState.isRunning,
        0.0
      );
      shadowBlobs.push({
        x: playerState.x,
        y: playerState.y,
        z: playerState.z,
        radius: Math.max(9.0, 14.5 - jumpH * 0.22),
      });
    }

    // 2. NPCs from active chunks (each gets a deterministic distinct outfit/hair archetype!)
    for (const chunk of activeChunks) {
      const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (const npc of npcs) {
        if (
          !chunk.isInterior &&
          npc.matrix_x !== undefined &&
          (npc.matrix_x !== chunk.mx || npc.matrix_y !== chunk.my)
        ) {
          continue;
        }
        const localTx = npc.local_x !== undefined ? npc.local_x : ((npc.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const localTy = npc.local_y !== undefined ? npc.local_y : ((npc.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const nwx = chunk.worldX - HALF_CHUNK + (localTx + 0.5) * TILE_SIZE;
        const nwz = chunk.worldZ - HALF_CHUNK + (localTy + 0.5) * TILE_SIZE;
        const rawElev = npc.elevation !== undefined ? npc.elevation : (npc.z || 0);
        const nwy = rawElev > 0 && rawElev < 32 ? rawElev * 8.0 : 0;

        const archIdx = Math.abs((npc.sprite_id || 0) * 31 + (npc.id || 0) * 7) % NPC_ARCHETYPES.length;
        const npcRig = this._getOrCreateCharacterRig(archIdx);
        const npcYaw = facingToYaw(npc.facing);

        pushArticulatedCharacter(
          npcRig,
          nwx,
          nwy,
          nwz,
          npcYaw,
          0,
          false,
          false,
          (npc.id || 0) * 1.7 + localTx * 0.5
        );
        shadowBlobs.push({ x: nwx, y: nwy, z: nwz, radius: 13.5 });
      }
    }

    return { drawParts, shadowBlobs, charCount };
  }

  _resolveBuildingRotationRad(b) {
    if (typeof b.rotation === 'number') return (b.rotation / 65536.0) * Math.PI * 2.0;
    if (typeof b.rotation_rad === 'number') return b.rotation_rad;
    if (typeof b.rotation_deg === 'number') return (b.rotation_deg * Math.PI) / 180.0;
    return 0;
  }

  // -------------------------------------------------------------------------
  // Main Render Loop
  // -------------------------------------------------------------------------

  render(dt, playerState) {
    const gl = this.gl;
    if (!gl) return this._stats;

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.1);
    this._elapsed += clampedDt;
    this._fpsAccum += clampedDt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.4) {
      this._currentFps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    this.resize();
    const activeChunks = this.streamer ? this.streamer.getActiveChunks() : [];
    const inInterior = this._isInteriorActive(activeChunks);
    const atmo = this._computeAtmosphere(clampedDt, inInterior);
    const seasonTint = inInterior ? [1.0, 1.0, 1.0] : (SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring);

    this._updateCamera(clampedDt, playerState, inInterior, activeChunks);
    this._updateLightMatrix(atmo, this.camTarget[0], this.camTarget[1], this.camTarget[2], inInterior);

    const renderItems = [];
    const fallbackBoxes = [];

    for (const chunk of activeChunks) {
      const gpu = this._ensureChunkGpu(chunk);
      if (gpu) {
        const model = mat4Create();
        mat4FromTranslationRotationY(model, chunk.worldX, 0, chunk.worldZ, 0);
        renderItems.push({ gpu, model, isBuilding: false });
      }

      if (this.settings.showBuildings && chunk.ready && Array.isArray(chunk.buildings)) {
        const defaultPack = chunk.data && chunk.data.area_info ? chunk.data.area_info.pack_id : null;
        const defaultInt = chunk.isInterior || Boolean(chunk.data?.area_info?.is_interior);
        for (const b of chunk.buildings) {
          const bx = chunk.worldX + b.x * TILE_SIZE;
          const by = b.y * TILE_SIZE;
          const bz = chunk.worldZ + b.z * TILE_SIZE;
          const rotRad = this._resolveBuildingRotationRad(b);
          const sx = b.scale_x ?? b.scale ?? 1.0;
          const sy = b.scale_y ?? b.scale ?? 1.0;
          const sz = b.scale_z ?? b.scale ?? 1.0;
          const packId = b.pack_id !== undefined && b.pack_id !== null ? b.pack_id : defaultPack;
          const bInt = b.is_interior !== undefined && b.is_interior !== null ? !!b.is_interior : defaultInt;

          const bGpu = this._ensureBuildingGpu(b.model_id, bInt, packId);
          if (bGpu && !bGpu.failed && bGpu.batches.length > 0) {
            const model = mat4Create();
            mat4FromTranslationRotationY(model, bx, by, bz, rotRad, sx, sy, sz);
            renderItems.push({ gpu: bGpu, model, isBuilding: true });
          } else if (bGpu && bGpu.failed) {
            const model = mat4Create();
            mat4FromTranslationRotationY(model, bx, by, bz, rotRad, sx, sy, sz);
            fallbackBoxes.push(model);
          }
        }
      }
    }

    // Build articulated 3D character draw list (unless classic 2.5D mode requested)
    const charBundle = this.settings.characters3D
      ? this._build3DCharacterDrawList(clampedDt, playerState, activeChunks)
      : { drawParts: [], shadowBlobs: [], charCount: 0 };

    let drawCalls = 0;
    let triangles = 0;
    let chunksRendered = 0;
    let buildingsRendered = 0;
    for (const item of renderItems) {
      if (item.isBuilding) buildingsRendered++;
      else chunksRendered++;
    }

    // -----------------------------------------------------------------------
    // 1. 2048x2048 Directional Shadow Map Pass (World + Buildings + 3D Chibi Characters!)
    // -----------------------------------------------------------------------
    if (this.settings.enableShadows && (renderItems.length > 0 || charBundle.drawParts.length > 0)) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
      gl.viewport(0, 0, this._shadowSize, this._shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      // Double-sided shadow casting so tree leaves, fences & props all cast solid shadows!
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.8, 2.6);

      gl.useProgram(this._shadowProg);
      gl.uniformMatrix4fv(this._shadowLoc.uLightVP, false, this._lightVP);

      for (const item of renderItems) {
        gl.uniformMatrix4fv(this._shadowLoc.uModel, false, item.model);
        for (const batch of item.gpu.batches) {
          if (batch.isTranslucent) continue;
          gl.bindVertexArray(batch.vao);
          gl.drawElements(gl.TRIANGLES, batch.indexCount, batch.indexType, 0);
          drawCalls++;
        }
      }

      for (const cp of charBundle.drawParts) {
        gl.uniformMatrix4fv(this._shadowLoc.uModel, false, cp.model);
        gl.bindVertexArray(cp.part.vao);
        gl.drawElements(gl.TRIANGLES, cp.part.indexCount, cp.part.indexType, 0);
        drawCalls++;
      }

      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // -----------------------------------------------------------------------
    // 2. Main Scene Pass (into Post-Process FBO if Bloom or Tilt-Shift enabled)
    // -----------------------------------------------------------------------
    const usePostProcess =
      this.settings.visualStyle !== 'classic' &&
      (this.settings.enableBloom || this.settings.enableTiltShift);

    if (usePostProcess) {
      this._ensurePostProcessFbos(this.canvas.width, this.canvas.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(atmo.skyHorizon[0], atmo.skyHorizon[1], atmo.skyHorizon[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 2a. Sky Dome (or Indoor Studio Backdrop)
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this._skyProg);
    gl.uniform3fv(this._skyLoc.uSkyTop, atmo.skyTop);
    gl.uniform3fv(this._skyLoc.uSkyHorizon, atmo.skyHorizon);
    gl.uniform3fv(this._skyLoc.uSunColor, atmo.sunColor);
    gl.uniform3fv(this._skyLoc.uSeasonTint, seasonTint);
    gl.uniform1i(this._skyLoc.uIsInterior, inInterior ? 1 : 0);
    gl.bindVertexArray(this._skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // 2b. Opaque World Terrain & 3D Buildings (Double-Sided so foliage & props NEVER disappear!)
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    const loc = this._worldLoc;
    gl.useProgram(this._worldProg);
    gl.uniformMatrix4fv(loc.uViewProj, false, this._viewProj);
    gl.uniformMatrix4fv(loc.uLightVP, false, this._lightVP);
    gl.uniform3fv(loc.uCameraPos, this.camPos);
    gl.uniform3fv(loc.uSunDir, atmo.sunDir);
    gl.uniform3fv(loc.uSunColor, atmo.sunColor);
    gl.uniform1f(loc.uSunIntensity, atmo.sunIntensity);
    gl.uniform3fv(loc.uAmbientSky, atmo.ambientSky);
    gl.uniform3fv(loc.uAmbientGround, atmo.ambientGround);
    gl.uniform3fv(loc.uFogColor, atmo.fogColor);
    gl.uniform1f(loc.uFogDensity, atmo.fogDensity);
    gl.uniform1i(loc.uEnableFog, this.settings.enableFog && !inInterior ? 1 : 0);
    gl.uniform1i(loc.uEnableShadows, this.settings.enableShadows ? 1 : 0);
    gl.uniform1i(loc.uAnimatedWater, this.settings.animatedWater ? 1 : 0);
    gl.uniform1f(loc.uTime, this._elapsed);
    gl.uniform3fv(loc.uSeasonTint, seasonTint);
    gl.uniform1i(
      loc.uVisualStyle,
      this.settings.visualStyle === 'crisp' ? 1 : this.settings.visualStyle === 'classic' ? 2 : 0
    );
    gl.uniform1i(
      loc.uPixelFilter,
      this.settings.pixelFilter === 'nearest' ? 1 : this.settings.pixelFilter === 'linear' ? 2 : 0
    );
    gl.uniform1i(loc.uIsCharacter, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._shadowTex);
    gl.uniform1i(loc.uShadowMap, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(loc.uTex, 0);

    const translucentQueue = [];

    const drawWorldBatch = (batch, isTranslucentPass) => {
      const texRec = batch.texRec;
      if (texRec && texRec.tex) {
        gl.bindTexture(gl.TEXTURE_2D, texRec.tex);
        const wantNearest =
          this.settings.pixelFilter === 'nearest' || this.settings.visualStyle === 'classic';
        if (texRec.ready) {
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MAG_FILTER,
            wantNearest ? gl.NEAREST : gl.LINEAR
          );
        }
        gl.uniform1i(loc.uHasTex, 1);
        gl.uniform2f(loc.uTexSize, texRec.width, texRec.height);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, this._whiteTex);
        gl.uniform1i(loc.uHasTex, 0);
        gl.uniform2f(loc.uTexSize, 1, 1);
      }

      gl.uniform1f(loc.uAlpha, batch.alpha);
      gl.uniform1i(loc.uAlphaTest, isTranslucentPass ? 0 : 1);
      gl.uniform1i(loc.uIsWater, batch.isWater ? 1 : 0);

      gl.bindVertexArray(batch.vao);
      gl.drawElements(gl.TRIANGLES, batch.indexCount, batch.indexType, 0);
      drawCalls++;
      triangles += batch.triangleCount;
    };

    for (const item of renderItems) {
      gl.uniformMatrix4fv(loc.uModel, false, item.model);
      for (const batch of item.gpu.batches) {
        if (batch.isTranslucent) {
          translucentQueue.push({ model: item.model, batch });
          continue;
        }
        drawWorldBatch(batch, false);
      }
    }

    // 2c. True 3D Volumetric Articulated Characters & NPCs (Opaque 3D Mesh Pass!)
    if (this.settings.characters3D && charBundle.drawParts.length > 0) {
      gl.bindTexture(gl.TEXTURE_2D, this._whiteTex);
      gl.uniform1i(loc.uHasTex, 0);
      gl.uniform2f(loc.uTexSize, 1, 1);
      gl.uniform1f(loc.uAlpha, 1.0);
      gl.uniform1i(loc.uAlphaTest, 0);
      gl.uniform1i(loc.uIsWater, 0);
      gl.uniform1i(loc.uIsCharacter, 1);

      for (const cp of charBundle.drawParts) {
        gl.uniformMatrix4fv(loc.uModel, false, cp.model);
        gl.bindVertexArray(cp.part.vao);
        gl.drawElements(gl.TRIANGLES, cp.part.indexCount, cp.part.indexType, 0);
        drawCalls++;
        triangles += cp.part.triangleCount;
      }
      gl.uniform1i(loc.uIsCharacter, 0);
    }

    // 2d. Translucent World Pass (Water, Glass, Decals)
    if (translucentQueue.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const entry of translucentQueue) {
        gl.uniformMatrix4fv(loc.uModel, false, entry.model);
        drawWorldBatch(entry.batch, true);
      }
      gl.depthMask(true);
    }

    // 2e. Soft Contact Shadows under 3D Characters (or Classic 2.5D Fallback Sprites)
    if (this.settings.characters3D) {
      drawCalls += this._renderContactShadowsOnly(charBundle.shadowBlobs);
    } else {
      drawCalls += this._renderClassic25DFallback(playerState, activeChunks, atmo, seasonTint);
    }

    // 2f. Styled 3D Fallback Placeholders (only if a building model failed to load)
    if (fallbackBoxes.length > 0 && this._placeholderBoxGpu) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this._flatProg);
      gl.uniformMatrix4fv(this._flatLoc.uViewProj, false, this._viewProj);
      gl.bindVertexArray(this._placeholderBoxGpu.vao);
      for (const model of fallbackBoxes) {
        gl.uniformMatrix4fv(this._flatLoc.uModel, false, model);
        gl.drawArrays(gl.TRIANGLES, 0, this._placeholderBoxGpu.count);
        drawCalls++;
        triangles += Math.floor(this._placeholderBoxGpu.count / 3);
      }
      gl.depthMask(true);
    }

    // 2g. Optional 32x32 Collision / Grass / Water / Warp Debug Overlay
    if (this.settings.showCollisionOverlay) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this._flatProg);
      gl.uniformMatrix4fv(this._flatLoc.uViewProj, false, this._viewProj);
      for (const chunk of activeChunks) {
        const ov = this._ensureCollisionOverlayGpu(chunk);
        if (!ov || ov.count === 0) continue;
        mat4FromTranslationRotationY(this._modelMat, chunk.worldX, 0, chunk.worldZ, 0);
        gl.uniformMatrix4fv(this._flatLoc.uModel, false, this._modelMat);
        gl.bindVertexArray(ov.vao);
        gl.drawArrays(gl.TRIANGLES, 0, ov.count);
        drawCalls++;
      }
      gl.depthMask(true);
    }

    // -----------------------------------------------------------------------
    // 3. Post-Processing Pass (Half-Res Selective Bloom + Diorama Tilt-Shift DoF)
    // -----------------------------------------------------------------------
    if (usePostProcess) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);

      const w = this.canvas.width;
      const h = this.canvas.height;

      if (this.settings.enableBloom) {
        const bw = Math.max(1, w >> 1);
        const bh = Math.max(1, h >> 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._bloomFbo);
        gl.viewport(0, 0, bw, bh);
        gl.useProgram(this._bloomProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
        gl.uniform1i(this._bloomLoc.uSceneTex, 0);
        gl.uniform2f(this._bloomLoc.uTexelSize, 1.0 / w, 1.0 / h);
        gl.bindVertexArray(this._postVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        drawCalls++;
      }

      // Composite to screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(this._compositeProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
      gl.uniform1i(this._compositeLoc.uSceneTex, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this._bloomTex);
      gl.uniform1i(this._compositeLoc.uBloomTex, 1);

      gl.uniform2f(this._compositeLoc.uTexelSize, 1.0 / w, 1.0 / h);
      gl.uniform1i(this._compositeLoc.uEnableBloom, this.settings.enableBloom ? 1 : 0);
      const allowTilt =
        this.settings.enableTiltShift &&
        this.settings.cameraMode === 'classic';
      gl.uniform1i(this._compositeLoc.uEnableTiltShift, allowTilt ? 1 : 0);
      gl.uniform1f(this._compositeLoc.uTiltShiftStrength, inInterior ? 0.35 : 0.85);

      gl.bindVertexArray(this._postVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      drawCalls++;

      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
    }

    gl.bindVertexArray(null);

    let texturesLoaded = 0;
    for (const rec of this._textureCache.values()) {
      if (rec.ready) texturesLoaded++;
    }

    this._stats = {
      drawCalls,
      triangles,
      chunksRendered,
      buildingsRendered,
      characters3DRendered: charBundle.charCount,
      texturesLoaded,
      fps: this._currentFps,
    };
    return this._stats;
  }

  _renderContactShadowsOnly(shadowBlobs) {
    if (!shadowBlobs || shadowBlobs.length === 0) return 0;
    const gl = this.gl;
    let calls = 0;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(this._spriteProg);
    gl.uniformMatrix4fv(this._spriteLoc.uViewProj, false, this._viewProj);
    gl.bindVertexArray(this._spriteVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._contactShadowTex);
    gl.uniform1i(this._spriteLoc.uTex, 0);
    gl.uniform3f(this._spriteLoc.uCamRight, 1, 0, 0);
    gl.uniform3f(this._spriteLoc.uCamUp, 0, 0, 1);
    gl.uniform4f(this._spriteLoc.uUvRect, 0, 0, 1, 1);
    gl.uniform3f(this._spriteLoc.uTint, 1, 1, 1);
    gl.uniform1f(this._spriteLoc.uAlpha, 0.72);

    for (const b of shadowBlobs) {
      gl.uniform3f(this._spriteLoc.uWorldPos, b.x, b.y + 0.45, b.z - b.radius * 0.5);
      gl.uniform2f(this._spriteLoc.uSize, b.radius, b.radius);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls++;
    }
    gl.depthMask(true);
    return calls;
  }

  _renderClassic25DFallback(playerState, activeChunks, atmo, seasonTint) {
    const gl = this.gl;
    let calls = 0;
    const camRight = [this._view[0], this._view[4], this._view[8]];
    const viewForward = [-this._view[2], -this._view[6], -this._view[10]];
    const tilt = this.settings.cameraMode === 'topdown' ? 0.52 : 0.24;
    let upX = -viewForward[0] * tilt, upY = 1.0, upZ = -viewForward[2] * tilt;
    const upLen = Math.hypot(upX, upY, upZ) || 1;
    const camUp = [upX / upLen, upY / upLen, upZ / upLen];

    const entityTint = [
      Math.min(1.1, (atmo.ambientSky[0] * 0.6 + atmo.sunColor[0] * 0.5) * seasonTint[0]),
      Math.min(1.1, (atmo.ambientSky[1] * 0.6 + atmo.sunColor[1] * 0.5) * seasonTint[1]),
      Math.min(1.1, (atmo.ambientSky[2] * 0.6 + atmo.sunColor[2] * 0.5) * seasonTint[2]),
    ];

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this._spriteProg);
    gl.uniformMatrix4fv(this._spriteLoc.uViewProj, false, this._viewProj);
    gl.bindVertexArray(this._spriteVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this._spriteLoc.uTex, 0);

    const drawSprite = (wx, wy, wz, w, h, tex, col, row) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform3f(this._spriteLoc.uWorldPos, wx, wy, wz);
      gl.uniform2f(this._spriteLoc.uSize, w, h);
      gl.uniform3fv(this._spriteLoc.uCamRight, camRight);
      gl.uniform3fv(this._spriteLoc.uCamUp, camUp);
      gl.uniform4f(this._spriteLoc.uUvRect, col / 3, row / 4, 1 / 3, 1 / 4);
      gl.uniform3fv(this._spriteLoc.uTint, entityTint);
      gl.uniform1f(this._spriteLoc.uAlpha, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls++;
    };

    for (const chunk of activeChunks) {
      const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (const npc of npcs) {
        if (!chunk.isInterior && npc.matrix_x !== undefined && (npc.matrix_x !== chunk.mx || npc.matrix_y !== chunk.my)) continue;
        const localTx = npc.local_x !== undefined ? npc.local_x : ((npc.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const localTy = npc.local_y !== undefined ? npc.local_y : ((npc.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const nwx = chunk.worldX - HALF_CHUNK + (localTx + 0.5) * TILE_SIZE;
        const nwz = chunk.worldZ - HALF_CHUNK + (localTy + 0.5) * TILE_SIZE;
        const rawElev = npc.elevation !== undefined ? npc.elevation : 0;
        const nwy = rawElev > 0 && rawElev < 32 ? rawElev * 8.0 : 0;
        drawSprite(nwx, nwy + 0.5, nwz, 18, 27, this._npcFallbackTex, 1, this._facingToRow(npc.facing));
      }
    }

    if (playerState) {
      const step = playerState.isMoving ? (Math.floor(playerState.walkPhase) % 4) : 1;
      const col = step === 0 ? 0 : step === 2 ? 2 : 1;
      drawSprite(
        playerState.x,
        playerState.y + (playerState.jumpHeight || 0) + 0.5,
        playerState.z,
        19,
        28.5,
        this._playerFallbackTex,
        col,
        this._facingToRow(playerState.facing)
      );
    }
    return calls;
  }

  _facingToRow(facing) {
    let angle = facingToYaw(facing) - this.camYaw;
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;
    if (angle >= -Math.PI * 0.25 && angle < Math.PI * 0.25) return 0;
    if (angle >= Math.PI * 0.25 && angle < Math.PI * 0.75) return 3;
    if (angle >= -Math.PI * 0.75 && angle < -Math.PI * 0.25) return 2;
    return 1;
  }

  getStats() {
    return { ...this._stats };
  }

  dispose() {
    for (const [el, evt, fn] of this._boundListeners) {
      el.removeEventListener(evt, fn);
    }
    this._boundListeners = [];

    const gl = this.gl;
    if (!gl) return;

    for (const rec of this._chunkGpuCache.values()) this._disposeBatchList(rec.batches);
    this._chunkGpuCache.clear();

    for (const rec of this._buildingGpuCache.values()) this._disposeBatchList(rec.batches);
    this._buildingGpuCache.clear();

    for (const rig of this._charRigCache.values()) {
      this._disposeBatchList([rig.torso, rig.head, rig.arm, rig.leg]);
    }
    this._charRigCache.clear();

    for (const rec of this._overlayGpuCache.values()) {
      if (rec.vao) gl.deleteVertexArray(rec.vao);
      if (rec.vbo) gl.deleteBuffer(rec.vbo);
    }
    this._overlayGpuCache.clear();

    for (const rec of this._textureCache.values()) {
      if (rec.tex) gl.deleteTexture(rec.tex);
    }
    this._textureCache.clear();

    if (this._shadowFbo) gl.deleteFramebuffer(this._shadowFbo);
    if (this._shadowTex) gl.deleteTexture(this._shadowTex);
    if (this._sceneFbo) gl.deleteFramebuffer(this._sceneFbo);
    if (this._sceneTex) gl.deleteTexture(this._sceneTex);
    if (this._sceneDepthRb) gl.deleteRenderbuffer(this._sceneDepthRb);
    if (this._bloomFbo) gl.deleteFramebuffer(this._bloomFbo);
    if (this._bloomTex) gl.deleteTexture(this._bloomTex);
    this.gl = null;
  }
}
