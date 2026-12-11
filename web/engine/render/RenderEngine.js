/**
 * RenderEngine — Modular Three.js HDR Diorama Rendering Pipeline
 * Drop-in compatible API with HD3DRenderer (renderer3d.js).
 *
 * Features:
 * - Linear-sRGB color pipeline (ColorManagement + SRGBColorSpace + HalfFloat HDR)
 * - LightingRig with 2048x2048 PCFSoftShadowMap & light-space Texel Snapping
 * - PostFXPipeline with half-res N8AO, selective HDR Bloom (>1.15), Diorama Tilt-Shift, AgX & SMAA
 * - Matte PBR MeshStandardMaterial (roughness 0.86, metalness 0.0, double-sided, NDS vertex AO)
 * - Reference-counted texture cache & deterministic chunk/building GPU resource disposal
 * - Modular this.characterGroup for 3D articulated chibi player & NPCs
 */

import * as THREE from '../../vendor/three-diorama.js';
import { CHUNK_SIZE, HALF_CHUNK, TILE_SIZE, GRID_SIZE } from '../streamer.js';
import { LightingRig } from './LightingRig.js';
import { PostFXPipeline } from './PostFXPipeline.js';
import { CameraRig } from './CameraRig.js';

const WATER_REGEX = /(water|mizu|umi|river|sea|lake|pond|nami|kawa|ike|suimen|pool|wave|wtr)/i;
const KAGE_REGEX = /(kage|shadow)/i;

const SEASON_TINTS = {
  spring: [1.01, 1.02, 1.00],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.08, 0.95, 0.84],
  winter: [0.92, 0.98, 1.08],
};

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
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
    if (facing === 0) return Math.PI;
    if (facing === 2) return -Math.PI * 0.5;
    if (facing === 3) return Math.PI * 0.5;
    return 0;
  }
  if (facing === 'north') return Math.PI;
  if (facing === 'east') return Math.PI * 0.5;
  if (facing === 'west') return -Math.PI * 0.5;
  return 0;
}

function resolveBuildingRotationRad(b) {
  if (typeof b.rotation === 'number') return (b.rotation / 65536.0) * Math.PI * 2.0;
  if (typeof b.rotation_rad === 'number') return b.rotation_rad;
  if (typeof b.rotation_deg === 'number') return (b.rotation_deg * Math.PI) / 180.0;
  return 0;
}

// ---------------------------------------------------------------------------
// Procedural 3D Articulated Chibi Character Builder (Shared Modular Hook)
// ---------------------------------------------------------------------------

class ChibiMeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.colors = [];
    this.indices = [];
  }

  pushVertex(px, py, pz, nx, ny, nz, r, g, b) {
    const idx = this.positions.length / 3;
    this.positions.push(px, py, pz);
    const len = Math.hypot(nx, ny, nz) || 1;
    this.normals.push(nx / len, ny / len, nz / len);
    this.colors.push(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
    return idx;
  }

  pushTri(i0, i1, i2) {
    this.indices.push(i0, i1, i2);
  }

  pushQuad(i0, i1, i2, i3) {
    this.indices.push(i0, i1, i2, i0, i2, i3);
  }

  toBufferGeometry() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(this.positions), 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(this.normals), 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(this.colors), 3));
    geo.setIndex(new THREE.Uint16BufferAttribute(new Uint16Array(this.indices), 1));
    geo.computeBoundingSphere();
    return geo;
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

      const ux = sinT * sinP;
      const uy = cosT;
      const uz = sinT * cosP;

      row.push(
        mb.pushVertex(
          cx + ux * rx,
          cy + uy * ry,
          cz + uz * rz,
          ux / (rx || 1),
          uy / (ry || 1),
          uz / (rz || 1),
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
      mb.pushQuad(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]);
    }
  }
}

function addTaperedLimb(mb, cx, y0, z0, r0x, r0z, y1, z1, r1x, r1z, rgb, segs = 12, capBottom = true, capTop = true) {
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

    ring0.push(mb.pushVertex(cx + sp * r0x, y0, z0 + cp * r0z, nx, slopeY, nz, rgb[0] * 0.9, rgb[1] * 0.9, rgb[2] * 0.9));
    ring1.push(mb.pushVertex(cx + sp * r1x, y1, z1 + cp * r1z, nx, slopeY, nz, rgb[0], rgb[1], rgb[2]));
  }

  for (let j = 0; j < segs; j++) {
    if (y1 >= y0) mb.pushQuad(ring1[j], ring0[j], ring0[j + 1], ring1[j + 1]);
    else mb.pushQuad(ring0[j], ring1[j], ring1[j + 1], ring0[j + 1]);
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
    const idx = f.v.map((p) => mb.pushVertex(cx + p[0], cy + p[1], cz + p[2], f.n[0], f.n[1], f.n[2], r, g, b));
    mb.pushQuad(idx[0], idx[1], idx[2], idx[3]);
  }
}

const PLAYER_ARCHETYPE = {
  skin: '#f8d3b6',
  hair: '#4a2f1d',
  eyes: '#1e293b',
  hatType: 'cap',
  hatColor: '#dc2626',
  hatAccent: '#f8fafc',
  hairStyle: 'spiky',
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
  { skin: '#f9d5b8', hair: '#6b3e26', eyes: '#292524', hatType: 'none', hairStyle: 'bob', jacket: '#e11d48', shirt: '#fef3c7', collar: '#fda4af', pants: '#475569', shoes: '#9f1239', sole: '#f8fafc', hasBackpack: false },
  { skin: '#f5cfa8', hair: '#5c4033', eyes: '#1e293b', hatType: 'none', hairStyle: 'neat', jacket: '#f1f5f9', shirt: '#0d9488', collar: '#cbd5e1', pants: '#57534e', shoes: '#44403c', sole: '#e7e5e4', hasBackpack: false },
  { skin: '#f7d6bc', hair: '#18181b', eyes: '#1e3a8a', hatType: 'none', hairStyle: 'spiky', jacket: '#1e3a8a', shirt: '#f8fafc', collar: '#dc2626', pants: '#18181b', shoes: '#1e293b', sole: '#f1f5f9', hasBackpack: false },
  { skin: '#fde0c8', hair: '#eab308', eyes: '#15803d', hatType: 'beret', hatColor: '#f8fafc', hatAccent: '#84cc16', hairStyle: 'long', jacket: '#65a30d', shirt: '#ffffff', collar: '#fde047', pants: '#ea580c', shoes: '#c2410c', sole: '#fffbeb', hasBackpack: true, packColor: '#f97316', packAccent: '#fef08a' },
  { skin: '#f6d0b0', hair: '#52341e', eyes: '#1e293b', hatType: 'cap', hatColor: '#0284c7', hatAccent: '#fde047', hairStyle: 'spiky', jacket: '#f97316', shirt: '#fef08a', collar: '#ea580c', pants: '#2563eb', shoes: '#0284c7', sole: '#ffffff', hasBackpack: true, packColor: '#0369a1', packAccent: '#fb923c' },
  { skin: '#fbd8be', hair: '#7c2d12', eyes: '#312e81', hatType: 'band', hatColor: '#f43f5e', hatAccent: '#ffffff', hairStyle: 'bob', jacket: '#ec4899', shirt: '#fdf2f8', collar: '#be185d', pants: '#1e293b', shoes: '#db2777', sole: '#ffffff', hasBackpack: false },
  { skin: '#f0c8a4', hair: '#cbd5e1', eyes: '#334155', hatType: 'none', hairStyle: 'neat', jacket: '#5b21b6', shirt: '#fef9c3', collar: '#ddd6fe', pants: '#334155', shoes: '#1e293b', sole: '#cbd5e1', hasBackpack: false },
  { skin: '#f3c9a4', hair: '#3f2e21', eyes: '#14532d', hatType: 'beret', hatColor: '#15803d', hatAccent: '#facc15', hairStyle: 'spiky', jacket: '#16a34a', shirt: '#dcfce7', collar: '#eab308', pants: '#1e293b', shoes: '#78350f', sole: '#d6d3d1', hasBackpack: true, packColor: '#78350f', packAccent: '#eab308' },
  { skin: '#f7d4b8', hair: '#0f766e', eyes: '#1e1b4b', hatType: 'none', hairStyle: 'spiky', jacket: '#7e22ce', shirt: '#f1f5f9', collar: '#f43f5e', pants: '#1e293b', shoes: '#9333ea', sole: '#ffffff', hasBackpack: false },
  { skin: '#fde2cc', hair: '#fb7185', eyes: '#1e3a8a', hatType: 'band', hatColor: '#ffffff', hatAccent: '#f43f5e', hairStyle: 'long', jacket: '#f472b6', shirt: '#ffffff', collar: '#fce7f3', pants: '#fbcfe8', shoes: '#e11d48', sole: '#ffffff', hasBackpack: false },
  { skin: '#e8b892', hair: '#451a03', eyes: '#1c1917', hatType: 'cap', hatColor: '#78350f', hatAccent: '#d97706', hairStyle: 'neat', jacket: '#4d7c0f', shirt: '#fef08a', collar: '#3f6212', pants: '#78350f', shoes: '#451a03', sole: '#a8a29e', hasBackpack: true, packColor: '#713f12', packAccent: '#65a30d' },
  { skin: '#fad6b8', hair: '#6b3e26', eyes: '#1e293b', hatType: 'cap', hatColor: '#38bdf8', hatAccent: '#fde047', hairStyle: 'bob', jacket: '#eab308', shirt: '#ffffff', collar: '#38bdf8', pants: '#0284c7', shoes: '#ef4444', sole: '#ffffff', hasBackpack: true, packColor: '#ef4444', packAccent: '#fde047' },
];

function buildCharacterGeometries(arch) {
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

  const torso = new ChibiMeshBuilder();
  addTaperedLimb(torso, 0, 6.8, 0, 3.65, 2.55, 13.5, 0, 3.15, 2.25, jacket, 14, true, true);
  addRoundedBox(torso, 0, 10.2, 2.05, 1.45, 3.0, 0.48, shirt);
  addTaperedLimb(torso, 0, 13.0, 0.05, 3.25, 2.35, 13.85, 0.05, 2.55, 2.0, collar, 12, false, true);
  addTaperedLimb(torso, 0, 13.4, 0, 1.45, 1.45, 14.5, 0, 1.4, 1.4, skin, 10, false, false);
  addEllipsoid(torso, 0, 6.9, 0, 3.4, 1.5, 2.35, pants, 8, 12);

  if (arch.hasBackpack) {
    const pCol = hexToRgb01(arch.packColor || '#1e3a8a');
    const pAcc = hexToRgb01(arch.packAccent || '#ef4444');
    addRoundedBox(torso, 0, 10.4, -2.85, 2.55, 2.55, 1.25, pCol);
    addEllipsoid(torso, 0, 12.7, -2.85, 2.5, 0.85, 1.22, pAcc, 8, 12);
    addRoundedBox(torso, 0, 9.4, -3.75, 1.75, 1.25, 0.55, pAcc);
  }

  const head = new ChibiMeshBuilder();
  addEllipsoid(head, 0, 3.6, 0, 4.75, 4.45, 4.45, skin, 14, 18);
  addEllipsoid(head, -4.65, 3.3, -0.1, 0.75, 1.05, 0.65, skin, 6, 8);
  addEllipsoid(head, 4.65, 3.3, -0.1, 0.75, 1.05, 0.65, skin, 6, 8);
  addEllipsoid(head, 0, 2.95, 4.42, 0.48, 0.42, 0.45, blush, 6, 8);
  addEllipsoid(head, -2.75, 2.35, 3.82, 0.75, 0.45, 0.35, blush, 6, 8);
  addEllipsoid(head, 2.75, 2.35, 3.82, 0.75, 0.45, 0.35, blush, 6, 8);

  for (const side of [-1, 1]) {
    const ex = side * 1.78;
    addEllipsoid(head, ex, 3.35, 4.05, 0.92, 1.18, 0.42, white, 8, 10);
    addEllipsoid(head, ex * 0.98, 3.32, 4.22, 0.66, 0.96, 0.4, eyes, 8, 10);
    addEllipsoid(head, ex - 0.22, 3.68, 4.46, 0.25, 0.28, 0.25, white, 6, 6);
    addRoundedBox(head, ex, 4.72, 4.12, 0.72, 0.16, 0.24, hair);
  }

  addEllipsoid(head, 0, 3.85, -0.35, 5.05, 4.72, 4.82, hair, 10, 14, 0.08 * Math.PI, 0.74 * Math.PI, 0.36 * Math.PI, 1.64 * Math.PI);

  if (arch.hairStyle === 'bob' || arch.hairStyle === 'long') {
    const lockLen = arch.hairStyle === 'long' ? 2.4 : 1.7;
    addEllipsoid(head, -4.35, 2.4, 1.55, 0.95, lockLen, 1.35, hair, 8, 10);
    addEllipsoid(head, 4.35, 2.4, 1.55, 0.95, lockLen, 1.35, hair, 8, 10);
    if (arch.hairStyle === 'long') {
      addEllipsoid(head, 0, 1.5, -3.9, 3.8, 2.4, 1.4, hair, 8, 12);
    }
  } else if (arch.hairStyle === 'spiky') {
    addEllipsoid(head, -4.5, 3.9, 1.2, 1.05, 0.85, 1.15, hair, 6, 8);
    addEllipsoid(head, 4.5, 3.9, 1.2, 1.05, 0.85, 1.15, hair, 6, 8);
    addEllipsoid(head, 0, 2.6, -4.6, 2.6, 1.1, 1.1, hair, 6, 8);
    addEllipsoid(head, -2.4, 3.0, -4.4, 1.3, 0.9, 1.0, hair, 6, 8);
    addEllipsoid(head, 2.4, 3.0, -4.4, 1.3, 0.9, 1.0, hair, 6, 8);
  }

  if (arch.hatType === 'cap') {
    addEllipsoid(head, 0, 4.25, 0.05, 5.18, 4.55, 5.05, hatCol, 10, 16, 0, 0.5 * Math.PI);
    addEllipsoid(head, 0, 5.25, 2.65, 2.35, 1.65, 2.35, hatAcc, 8, 10);
    addEllipsoid(head, 0, 4.75, 3.85, 4.15, 0.52, 2.85, hatCol, 8, 14);
    addEllipsoid(head, 0, 4.66, 3.95, 3.75, 0.35, 2.55, hatAcc, 6, 12);
  } else if (arch.hatType === 'beret') {
    addEllipsoid(head, 0.35, 6.35, -0.15, 5.1, 2.35, 4.95, hatCol, 10, 16);
    addEllipsoid(head, 0, 5.3, 0, 4.85, 0.75, 4.65, hatAcc, 6, 14);
    addEllipsoid(head, -1.2, 5.35, 3.55, 2.4, 1.15, 1.35, hair, 8, 10);
    addEllipsoid(head, 1.8, 5.45, 3.45, 1.9, 1.05, 1.25, hair, 8, 10);
  } else {
    addEllipsoid(head, 0, 4.35, -0.05, 5.15, 4.55, 4.95, hair, 10, 16, 0, 0.52 * Math.PI);
    addEllipsoid(head, -1.35, 5.45, 3.45, 2.35, 1.35, 1.55, hair, 8, 10);
    addEllipsoid(head, 1.65, 5.55, 3.35, 2.15, 1.25, 1.45, hair, 8, 10);
    if (arch.hatType === 'band') {
      addEllipsoid(head, 0, 4.65, 0.35, 5.32, 4.65, 2.05, hatCol, 8, 14, 0, 0.52 * Math.PI);
    }
  }

  const arm = new ChibiMeshBuilder();
  addEllipsoid(arm, 0, 0, 0, 1.38, 1.38, 1.38, jacket, 8, 10);
  addTaperedLimb(arm, 0, -4.4, 0, 1.12, 1.12, 0.0, 0, 1.34, 1.34, jacket, 10, true, false);
  addTaperedLimb(arm, 0, -4.85, 0, 1.18, 1.18, -4.3, 0, 1.18, 1.18, collar, 10, true, true);
  addEllipsoid(arm, 0, -5.45, 0.1, 1.18, 1.18, 1.22, skin, 8, 10);

  const leg = new ChibiMeshBuilder();
  addTaperedLimb(leg, 0, -5.2, 0, 1.32, 1.32, 0.0, 0, 1.54, 1.54, pants, 10, true, true);
  addEllipsoid(leg, 0, -5.95, 0.65, 1.58, 1.12, 2.35, shoes, 8, 12);
  addRoundedBox(leg, 0, -6.72, 0.65, 1.52, 0.28, 2.28, sole);

  return {
    torso: torso.toBufferGeometry(),
    head: head.toBufferGeometry(),
    arm: arm.toBufferGeometry(),
    leg: leg.toBufferGeometry(),
  };
}

function createContactShadowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(12, 16, 32, 0.45)');
  grad.addColorStop(0.55, 'rgba(12, 16, 32, 0.20)');
  grad.addColorStop(1.0, 'rgba(12, 16, 32, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createNeutralPlaceholderCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#dde2ea';
  ctx.fillRect(0, 0, 2, 2);
  return canvas;
}

function createFallbackSpriteTexture(capColor, jacketColor) {
  const fw = 16;
  const fh = 24;
  const canvas = document.createElement('canvas');
  canvas.width = fw;
  canvas.height = fh;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#161b26';
  ctx.fillRect(3, 2, 10, 18);
  ctx.fillStyle = capColor;
  ctx.fillRect(4, 2, 8, 4);
  ctx.fillStyle = '#f6d2b4';
  ctx.fillRect(4, 6, 8, 5);
  ctx.fillStyle = jacketColor;
  ctx.fillRect(4, 11, 8, 7);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(4, 18, 3, 4);
  ctx.fillRect(9, 18, 3, 4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// RenderEngine Class
// ---------------------------------------------------------------------------

export class RenderEngine {
  constructor(canvas, streamer) {
    this.canvas = canvas;
    this.streamer = streamer;

    THREE.ColorManagement.enabled = true;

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
      enableAO: true,
      characters3D: true,
      showCollisionOverlay: false,
      cameraMode: 'classic',  // classic | free | topdown
      cameraZoom: 1.0,
      pixelFilter: 'sharp',   // sharp | nearest | linear
    };

    this.renderer = null;
    this.scene = null;
    this.cameraRig = null;
    this.lightingRig = null;
    this.postFX = null;
    this.maxAniso = 1;

    // Scene Graph Groups
    this.worldGroup = new THREE.Group();
    this.buildingsGroup = new THREE.Group();
    this.characterGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();

    // Caches & Resource Tracking
    this._textureCache = new Map();       // texCacheKey -> { texture, refCount, ready, isWater }
    this._chunkRecords = new Map();       // chunk.key -> { chunkId, group, buildingGroup, buildingSlots, disposables, texKeys, overlayMesh, tplKeys }
    this._buildingTemplates = new Map();  // tplKey -> { failed, refCount, entries: [{ geometry, material, texKey, isWater }] }

    // Character Rig Caches & Live Instances (modular hook for Sprint 3 upgrades)
    this._charGeoCache = new Map();       // 'player' | archIdx -> { torso, head, arm, leg }
    this._charMaterial = null;
    this._contactShadowTex = null;
    this._contactShadowGeo = null;
    this._contactShadowMat = null;
    this._playerRigInstance = null;
    this._npcInstances = new Map();       // npcKey -> { root, parts, shadow, ... }
    this._playerYaw = 0;
    this._playerYawInit = false;

    // Fallback 2.5D Sprite Resources
    this._fallbackGroup = new THREE.Group();
    this._playerSpriteMat = null;
    this._npcSpriteMat = null;
    this._spriteGeo = null;

    // Building & Texture loading placeholder resources
    this._placeholderGeo = null;
    this._placeholderMat = null;
    this._placeholderTex = null;
    this._alphaProbeCanvas = null;
    this._alphaProbeCtx = null;

    // Clocks & Stats
    this._elapsed = 0;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._currentFps = 60;
    this._stats = {
      drawCalls: 0,
      triangles: 0,
      chunksRendered: 0,
      buildingsRendered: 0,
      characters3DRendered: 0,
      texturesLoaded: 0,
      fps: 60,
    };
  }

  init() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping; // AgX handled in PostFXPipeline
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.info.autoReset = false;

    this.maxAniso = Math.min(4, this.renderer.capabilities.getMaxAnisotropy() || 1);

    this.scene = new THREE.Scene();
    this.scene.add(this.worldGroup);
    this.scene.add(this.buildingsGroup);
    this.scene.add(this.characterGroup);
    this.scene.add(this.overlayGroup);
    this.characterGroup.add(this._fallbackGroup);
    this._fallbackGroup.visible = false;

    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth || 1280);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight || 800);

    this.cameraRig = new CameraRig(cssW / cssH);
    this.lightingRig = new LightingRig(this.scene);
    this.postFX = new PostFXPipeline(this.renderer, this.scene, this.cameraRig.camera);

    this._initSharedAssets();
    this.resize();
    this._syncPostFXOptions(false);
    return this;
  }

  _initSharedAssets() {
    this._placeholderTex = new THREE.CanvasTexture(createNeutralPlaceholderCanvas());
    this._placeholderTex.colorSpace = THREE.SRGBColorSpace;
    this._placeholderTex.needsUpdate = true;

    this._charMaterial = new THREE.MeshStandardMaterial({
      roughness: 0.78,
      metalness: 0.0,
      vertexColors: true,
    });

    this._contactShadowTex = createContactShadowTexture();
    this._contactShadowGeo = new THREE.PlaneGeometry(1, 1);
    this._contactShadowGeo.rotateX(-Math.PI * 0.5);
    this._contactShadowMat = new THREE.MeshBasicMaterial({
      map: this._contactShadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });

    this._placeholderGeo = new THREE.BoxGeometry(28, 28, 28);
    this._placeholderGeo.translate(0, 14, 0);
    this._placeholderMat = new THREE.MeshStandardMaterial({
      color: 0x6ba8f2,
      roughness: 0.85,
      metalness: 0.0,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });

    this._spriteGeo = new THREE.PlaneGeometry(1, 1);
    this._spriteGeo.translate(0, 0.5, 0);
    this._playerSpriteMat = new THREE.MeshBasicMaterial({
      map: createFallbackSpriteTexture('#dc2626', '#2563eb'),
      transparent: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
    });
    this._npcSpriteMat = new THREE.MeshBasicMaterial({
      map: createFallbackSpriteTexture('#0f766e', '#f59e0b'),
      transparent: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
    });

    // Pre-build player chibi rig immediately
    this._ensurePlayerInstance();
  }

  resize() {
    if (!this.renderer || !this.canvas) return;
    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.cameraRig?.setAspect(cssW, cssH);
    this.postFX?.setSize(cssW, cssH);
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

    if (opts.pixelFilter !== undefined || opts.visualStyle !== undefined) {
      this._refreshAllTextureFilters();
    }
    if (opts.season !== undefined) {
      this._refreshSeasonMaterials();
    }
    this.buildingsGroup.visible = Boolean(this.settings.showBuildings);
    this.overlayGroup.visible = Boolean(this.settings.showCollisionOverlay);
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
    return this.cameraRig ? this.cameraRig.getYaw(this.settings.cameraMode) : 0;
  }

  attachCameraControls(element) {
    if (!this.cameraRig || !element) return;
    this.cameraRig.attachControls(
      element,
      () => this.settings.cameraMode,
      (factor) => {
        this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, this.settings.cameraZoom * factor));
      }
    );
  }

  // -------------------------------------------------------------------------
  // Texture Cache (Ref-Counted, SRGBColorSpace, flipY = false, Aniso <= 4)
  // -------------------------------------------------------------------------

  _wantNearestFilter() {
    return this.settings.pixelFilter === 'nearest' || this.settings.visualStyle === 'classic';
  }

  _applyTextureFilter(texture) {
    const mode = this.settings.visualStyle === 'classic' ? 'nearest' : this.settings.pixelFilter;
    if (mode === 'linear') {
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
    } else if (mode === 'nearest') {
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
    } else {
      // 'sharp': crisp pixel art magnification + mipmapped anisotropic distance filtering
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
    }
    texture.needsUpdate = true;
  }

  _classifyImageAlpha(img) {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (!w || !h || w > 512 || h > 512) return 'cutout';

    if (!this._alphaProbeCanvas) {
      this._alphaProbeCanvas = document.createElement('canvas');
      this._alphaProbeCtx = this._alphaProbeCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (this._alphaProbeCanvas.width < w) this._alphaProbeCanvas.width = w;
    if (this._alphaProbeCanvas.height < h) this._alphaProbeCanvas.height = h;

    const ctx = this._alphaProbeCtx;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    let maxAlpha = 0;
    let partialCount = 0;
    const total = w * h;
    for (let i = 3; i < data.length; i += 4) {
      const a = data[i];
      if (a > maxAlpha) maxAlpha = a;
      if (a >= 8 && a <= 220) partialCount++;
    }

    if (maxAlpha > 0 && (maxAlpha <= 185 || partialCount / total >= 0.08)) {
      return 'translucent';
    }
    return 'cutout';
  }

  _applyEntryTextureRecord(entry, record) {
    entry.material.map = record.texture;
    if (record.alphaMode === 'translucent') {
      entry.isTranslucent = true;
      entry.material.transparent = true;
      entry.material.depthWrite = false;
      entry.material.alphaTest = 0.01;
      entry.material.opacity = entry.isKage ? entry.baseOpacity * 0.45 : entry.baseOpacity;
      for (const mesh of entry.meshes) {
        mesh.castShadow = false;
        mesh.renderOrder = 2;
        mesh.userData.treatAsOpaque = true;
      }
    }
    entry.material.needsUpdate = true;
  }

  _refreshAllTextureFilters() {
    for (const rec of this._textureCache.values()) {
      if (rec.ready && rec.texture) {
        this._applyTextureFilter(rec.texture);
      }
    }
  }

  _bindTexture(entry, texMeta, isWater = false) {
    if (!texMeta || !texMeta.url) return null;
    const key = `${texMeta.url}|${texMeta.repeat_s ? 1 : 0}${texMeta.repeat_t ? 1 : 0}${texMeta.flip_s ? 1 : 0}${texMeta.flip_t ? 1 : 0}|${isWater ? 1 : 0}`;
    let record = this._textureCache.get(key);

    if (record) {
      record.refCount++;
      if (record.ready && record.texture) {
        this._applyEntryTextureRecord(entry, record);
      } else {
        entry.material.map = this._placeholderTex;
        record.waitingEntries.add(entry);
      }
      return key;
    }

    record = {
      key,
      texture: null,
      alphaMode: 'cutout',
      refCount: 1,
      ready: false,
      isWater,
      waitingEntries: new Set([entry]),
    };
    this._textureCache.set(key, record);
    entry.material.map = this._placeholderTex;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!this._textureCache.has(key)) return;
      const alphaMode = this._classifyImageAlpha(img);
      const texture = new THREE.Texture(img);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false;
      texture.wrapS = texMeta.repeat_s
        ? (texMeta.flip_s ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
        : THREE.ClampToEdgeWrapping;
      texture.wrapT = texMeta.repeat_t
        ? (texMeta.flip_t ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
        : THREE.ClampToEdgeWrapping;
      texture.anisotropy = this.maxAniso;
      texture.generateMipmaps = true;
      this._applyTextureFilter(texture);

      record.texture = texture;
      record.alphaMode = alphaMode;
      record.ready = true;
      for (const waiting of record.waitingEntries) {
        this._applyEntryTextureRecord(waiting, record);
      }
      record.waitingEntries.clear();
    };
    img.src = texMeta.url;

    return key;
  }

  _releaseTexture(key, entry = null) {
    if (!key) return;
    const rec = this._textureCache.get(key);
    if (!rec) return;
    if (entry) {
      rec.waitingEntries.delete(entry);
    }
    rec.refCount--;
    if (rec.refCount <= 0) {
      if (rec.texture) rec.texture.dispose();
      rec.waitingEntries.clear();
      this._textureCache.delete(key);
    }
  }

  // -------------------------------------------------------------------------
  // Geometry & Material Builders for Chunks and Buildings
  // -------------------------------------------------------------------------

  _buildGeometryFromBatch(batch) {
    const positions = new Float32Array(batch.positions);
    const vertCount = positions.length / 3;

    const uvs = batch.uvs && batch.uvs.length === vertCount * 2
      ? new Float32Array(batch.uvs)
      : new Float32Array(vertCount * 2);

    const linearColors = new Float32Array(positions.length);
    if (batch.colors && batch.colors.length === positions.length) {
      const src = batch.colors;
      for (let i = 0; i < src.length; i++) {
        linearColors[i] = srgbToLinear(src[i]);
      }
    } else {
      linearColors.fill(1.0);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(linearColors, 3));

    const useUint32 = vertCount > 65535;
    const indexAttr = useUint32
      ? new THREE.Uint32BufferAttribute(new Uint32Array(batch.indices), 1)
      : new THREE.Uint16BufferAttribute(new Uint16Array(batch.indices), 1);
    geometry.setIndex(indexAttr);

    if (batch.normals && batch.normals.length === positions.length) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(batch.normals), 3));
    } else {
      geometry.computeVertexNormals();
    }

    geometry.computeBoundingSphere();
    return geometry;
  }

  _buildBatchedMeshEntries(mesh3d, isInterior) {
    if (!mesh3d || !Array.isArray(mesh3d.batches)) return [];

    const texMetaByKey = new Map();
    if (Array.isArray(mesh3d.textures)) {
      for (const t of mesh3d.textures) {
        if (t && t.tex_key) texMetaByKey.set(t.tex_key, t);
      }
    }

    const sTint = isInterior ? [1, 1, 1] : (SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring);
    const entries = [];

    for (const batch of mesh3d.batches) {
      if (!batch.positions || !batch.indices || batch.indices.length === 0) continue;

      const matName = `${batch.material_name || ''} ${batch.tex_name || ''}`;
      const texMeta = batch.tex_key ? texMetaByKey.get(batch.tex_key) : null;
      const fullMatName = `${matName} ${texMeta?.name || ''}`;
      const isWater = WATER_REGEX.test(fullMatName);
      const isKage = KAGE_REGEX.test(fullMatName);

      const rawAlpha = batch.alpha !== undefined ? batch.alpha : 31;
      const alphaNorm = rawAlpha > 1 ? Math.min(1.0, rawAlpha / 31.0) : rawAlpha;
      const isTranslucent = alphaNorm > 0.02 && alphaNorm < 0.96;
      const alpha = alphaNorm <= 0.02 ? 1.0 : alphaNorm;

      const geometry = this._buildGeometryFromBatch(batch);

      const material = new THREE.MeshStandardMaterial({
        map: null,
        roughness: isWater ? 0.30 : 0.86,
        metalness: isWater ? 0.06 : 0.0,
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: isTranslucent,
        opacity: alpha,
        alphaTest: isTranslucent ? 0.01 : 0.5,
        depthWrite: !isTranslucent,
      });

      if (!isInterior) {
        material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
      }

      const entry = {
        geometry,
        material,
        texKey: null,
        isWater,
        isKage,
        baseOpacity: alpha,
        isTranslucent,
        isInterior,
        meshes: new Set(),
        triangleCount: Math.floor(batch.indices.length / 3),
      };
      entry.texKey = texMeta ? this._bindTexture(entry, texMeta, isWater) : null;

      entries.push(entry);
    }

    return entries;
  }

  _refreshSeasonMaterials() {
    const sTint = SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring;
    for (const rec of this._chunkRecords.values()) {
      for (const entry of rec.entries) {
        if (!entry.isInterior) {
          entry.material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
        }
      }
    }
    for (const tpl of this._buildingTemplates.values()) {
      if (tpl.failed) continue;
      for (const entry of tpl.entries) {
        if (!entry.isInterior) {
          entry.material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Chunk & Building Scene Reconciliation + Clean Disposal
  // -------------------------------------------------------------------------

  _syncActiveChunks(activeChunks) {
    const activeKeys = new Set();

    for (const chunk of activeChunks) {
      activeKeys.add(chunk.key);
      if (!chunk.ready || !chunk.mesh3d) continue;

      let rec = this._chunkRecords.get(chunk.key);
      if (rec && (chunk.gpuDirty || rec.chunkId !== chunk.chunkId)) {
        this._disposeChunkRecord(rec);
        this._chunkRecords.delete(chunk.key);
        rec = null;
      }

      if (!rec) {
        rec = this._createChunkRecord(chunk);
        this._chunkRecords.set(chunk.key, rec);
        chunk.gpuDirty = false;
      }

      this._resolvePendingBuildingsForChunk(rec);

      if (this.settings.showCollisionOverlay && !rec.overlayMesh) {
        rec.overlayMesh = this._createCollisionOverlayMesh(chunk);
        if (rec.overlayMesh) {
          rec.overlayMesh.position.set(chunk.worldX, 0, chunk.worldZ);
          this.overlayGroup.add(rec.overlayMesh);
        }
      }
    }

    // Dispose any chunks evicted from the active streaming window
    for (const [key, rec] of this._chunkRecords.entries()) {
      if (!activeKeys.has(key)) {
        this._disposeChunkRecord(rec);
        this._chunkRecords.delete(key);
      }
    }
  }

  _createChunkRecord(chunk) {
    const isInterior = Boolean(chunk.isInterior || chunk.data?.area_info?.is_interior);
    const entries = this._buildBatchedMeshEntries(chunk.mesh3d, isInterior);

    const terrainGroup = new THREE.Group();
    terrainGroup.position.set(chunk.worldX, 0, chunk.worldZ);

    let triangleCount = 0;
    for (const entry of entries) {
      const mesh = new THREE.Mesh(entry.geometry, entry.material);
      mesh.castShadow = !entry.isTranslucent;
      mesh.receiveShadow = true;
      if (entry.isTranslucent) {
        mesh.renderOrder = 2;
        mesh.userData.treatAsOpaque = true;
      }
      entry.meshes.add(mesh);
      terrainGroup.add(mesh);
      triangleCount += entry.triangleCount;
    }
    this.worldGroup.add(terrainGroup);

    const buildingGroup = new THREE.Group();
    this.buildingsGroup.add(buildingGroup);

    const defaultPack = chunk.data?.area_info?.pack_id ?? null;
    const buildingSlots = [];
    if (Array.isArray(chunk.buildings)) {
      for (const b of chunk.buildings) {
        buildingSlots.push({
          modelId: b.model_id,
          isInterior: b.is_interior !== undefined && b.is_interior !== null ? Boolean(b.is_interior) : isInterior,
          packId: b.pack_id !== undefined && b.pack_id !== null ? b.pack_id : defaultPack,
          bx: chunk.worldX + b.x * TILE_SIZE,
          by: b.y * TILE_SIZE,
          bz: chunk.worldZ + b.z * TILE_SIZE,
          rotRad: resolveBuildingRotationRad(b),
          sx: b.scale_x ?? b.scale ?? 1.0,
          sy: b.scale_y ?? b.scale ?? 1.0,
          sz: b.scale_z ?? b.scale ?? 1.0,
          placed: false,
          tplKey: null,
          meshGroup: null,
        });
      }
    }

    return {
      key: chunk.key,
      chunkId: chunk.chunkId,
      terrainGroup,
      buildingGroup,
      entries,
      triangleCount,
      buildingSlots,
      allBuildingsPlaced: buildingSlots.length === 0,
      overlayMesh: null,
    };
  }

  _getOrBuildBuildingTemplate(modelId, isInterior, packId) {
    const key = `${isInterior ? 1 : 0}:${packId ?? 'auto'}:${modelId}`;
    const existing = this._buildingTemplates.get(key);
    if (existing) return { key, template: existing };

    const mesh3d = this.streamer.getBuildingMesh(modelId, isInterior, packId);
    if (!mesh3d) return null;

    if (mesh3d.failed || !Array.isArray(mesh3d.batches) || mesh3d.batches.length === 0) {
      const rec = { key, failed: true, refCount: 0, entries: [], triangleCount: 0 };
      this._buildingTemplates.set(key, rec);
      return { key, template: rec };
    }

    const entries = this._buildBatchedMeshEntries(mesh3d, isInterior);
    let triangleCount = 0;
    for (const e of entries) triangleCount += e.triangleCount;

    const rec = { key, failed: entries.length === 0, refCount: 0, entries, triangleCount };
    this._buildingTemplates.set(key, rec);
    return { key, template: rec };
  }

  _resolvePendingBuildingsForChunk(rec) {
    if (!this.settings.showBuildings || rec.allBuildingsPlaced) return;

    let allDone = true;
    for (const slot of rec.buildingSlots) {
      if (slot.placed) continue;

      const resolved = this._getOrBuildBuildingTemplate(slot.modelId, slot.isInterior, slot.packId);
      if (!resolved) {
        allDone = false;
        continue;
      }

      const { key, template } = resolved;
      const group = new THREE.Group();
      group.position.set(slot.bx, slot.by, slot.bz);
      group.rotation.y = slot.rotRad;
      group.scale.set(slot.sx, slot.sy, slot.sz);

      if (template.failed) {
        const box = new THREE.Mesh(this._placeholderGeo, this._placeholderMat);
        box.userData.treatAsOpaque = true;
        group.add(box);
      } else {
        template.refCount++;
        slot.tplKey = key;
        for (const entry of template.entries) {
          const mesh = new THREE.Mesh(entry.geometry, entry.material);
          mesh.castShadow = !entry.isTranslucent;
          mesh.receiveShadow = true;
          if (entry.isTranslucent) {
            mesh.renderOrder = 2;
            mesh.userData.treatAsOpaque = true;
          }
          entry.meshes.add(mesh);
          group.add(mesh);
        }
      }

      rec.buildingGroup.add(group);
      slot.meshGroup = group;
      slot.placed = true;
    }
    rec.allBuildingsPlaced = allDone;
  }

  _createCollisionOverlayMesh(chunk) {
    if (!chunk.ready || !chunk.data || !Array.isArray(chunk.data.tiles)) return null;

    const positions = [];
    const colors = [];
    const pushQuad = (x0, z0, x1, z1, y, r, g, b) => {
      positions.push(
        x0, y, z0, x1, y, z0, x1, y, z1,
        x0, y, z0, x1, y, z1, x0, y, z1
      );
      for (let i = 0; i < 6; i++) colors.push(r, g, b);
    };

    for (const t of chunk.data.tiles) {
      const x0 = -HALF_CHUNK + t.x * TILE_SIZE + 0.8;
      const z0 = -HALF_CHUNK + t.y * TILE_SIZE + 0.8;
      const x1 = x0 + TILE_SIZE - 1.6;
      const z1 = z0 + TILE_SIZE - 1.6;
      const y = (t.elevation && t.elevation < 32 ? t.elevation * 8.0 : 0) + 1.2;
      const beh = t.behavior || 0;

      if (beh >= 0x60 && beh <= 0x6f) {
        pushQuad(x0, z0, x1, z1, y, 0.96, 0.25, 0.85);
      } else if ((beh >= 0x10 && beh <= 0x18) || (beh >= 0x94 && beh <= 0x97)) {
        pushQuad(x0, z0, x1, z1, y, 0.12, 0.72, 0.96);
      } else if (beh >= 0x38 && beh <= 0x3b) {
        pushQuad(x0, z0, x1, z1, y, 0.98, 0.68, 0.14);
      } else if (beh >= 2 && beh <= 13) {
        pushQuad(x0, z0, x1, z1, y, 0.16, 0.86, 0.42);
      } else if (!t.walkable || (t.collision & 1) !== 0) {
        pushQuad(x0, z0, x1, z1, y, 0.95, 0.22, 0.22);
      }
    }

    if (positions.length === 0) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(colors), 3));
    geo.computeBoundingSphere();

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.treatAsOpaque = true;
    mesh.renderOrder = 10;
    return mesh;
  }

  _disposeChunkRecord(rec) {
    this.worldGroup.remove(rec.terrainGroup);
    for (const entry of rec.entries) {
      entry.meshes.clear();
      entry.geometry.dispose();
      entry.material.dispose();
      this._releaseTexture(entry.texKey, entry);
    }

    this.buildingsGroup.remove(rec.buildingGroup);
    for (const slot of rec.buildingSlots) {
      if (slot.meshGroup && slot.tplKey) {
        const tpl = this._buildingTemplates.get(slot.tplKey);
        if (tpl) {
          for (const child of slot.meshGroup.children) {
            for (const entry of tpl.entries) entry.meshes.delete(child);
          }
        }
      }
      if (slot.tplKey) {
        const tpl = this._buildingTemplates.get(slot.tplKey);
        if (tpl) {
          tpl.refCount = Math.max(0, tpl.refCount - 1);
          if (tpl.refCount === 0 && this._buildingTemplates.size > 160) {
            this._disposeBuildingTemplate(tpl);
            this._buildingTemplates.delete(slot.tplKey);
          }
        }
      }
    }

    if (rec.overlayMesh) {
      this.overlayGroup.remove(rec.overlayMesh);
      rec.overlayMesh.geometry.dispose();
      rec.overlayMesh.material.dispose();
    }
  }

  _disposeBuildingTemplate(tpl) {
    for (const entry of tpl.entries) {
      entry.meshes.clear();
      entry.geometry.dispose();
      entry.material.dispose();
      this._releaseTexture(entry.texKey, entry);
    }
  }

  // -------------------------------------------------------------------------
  // Articulated 3D Chibi Characters (in modular this.characterGroup)
  // -------------------------------------------------------------------------

  _getOrCreateCharGeos(key) {
    const existing = this._charGeoCache.get(key);
    if (existing) return existing;

    const arch =
      key === 'player'
        ? PLAYER_ARCHETYPE
        : NPC_ARCHETYPES[Math.abs(Number(key) || 0) % NPC_ARCHETYPES.length];
    const geos = buildCharacterGeometries(arch);
    this._charGeoCache.set(key, geos);
    return geos;
  }

  _createRigInstance(key) {
    const geos = this._getOrCreateCharGeos(key);
    const root = new THREE.Group();

    const makePart = (geo) => {
      const m = new THREE.Mesh(geo, this._charMaterial);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };

    const torso = makePart(geos.torso);
    const head = makePart(geos.head);
    const leftArm = makePart(geos.arm);
    const rightArm = makePart(geos.arm);
    const leftLeg = makePart(geos.leg);
    const rightLeg = makePart(geos.leg);

    root.add(torso, head, leftArm, rightArm, leftLeg, rightLeg);

    const shadow = new THREE.Mesh(this._contactShadowGeo, this._contactShadowMat);
    shadow.userData.treatAsOpaque = true;
    shadow.renderOrder = 3;

    return { root, torso, head, leftArm, rightArm, leftLeg, rightLeg, shadow };
  }

  _ensurePlayerInstance() {
    if (!this._playerRigInstance) {
      this._playerRigInstance = this._createRigInstance('player');
      this.characterGroup.add(this._playerRigInstance.root);
      this.characterGroup.add(this._playerRigInstance.shadow);
    }
    return this._playerRigInstance;
  }

  _poseRigInstance(rig, wx, wy, wz, groundY, yaw, walkPhase, isMoving, isRunning, idleSeed, shadowRadius) {
    const swingAmp = isMoving ? (isRunning ? 0.85 : 0.60) : 0.0;
    const s = isMoving ? Math.sin(walkPhase * 1.45) : 0.0;
    const bounce = isMoving
      ? Math.abs(Math.sin(walkPhase * 1.45)) * (isRunning ? 1.35 : 0.85)
      : Math.sin(this._elapsed * 2.4 + idleSeed) * 0.22;
    const lean = isMoving ? (isRunning ? 0.13 : 0.06) : 0.0;

    rig.root.position.set(wx, wy + bounce, wz);
    rig.root.rotation.y = yaw;

    rig.torso.rotation.set(lean, 0, 0);

    const headTurn = isMoving
      ? Math.sin(walkPhase * 0.725) * 0.05
      : Math.sin(this._elapsed * 1.3 + idleSeed) * 0.08;
    rig.head.position.set(0, 14.0, lean * 1.5);
    rig.head.rotation.set(-lean * 0.35, headTurn, 0, 'YXZ');

    rig.leftArm.position.set(4.15, 12.6, 0);
    rig.leftArm.rotation.set(s * swingAmp, 0, 0.10);

    rig.rightArm.position.set(-4.15, 12.6, 0);
    rig.rightArm.rotation.set(-s * swingAmp, 0, -0.10);

    rig.leftLeg.position.set(1.85, 7.0 - bounce * 0.35, 0);
    rig.leftLeg.rotation.set(-s * swingAmp * 0.92, 0, 0);

    rig.rightLeg.position.set(-1.85, 7.0 - bounce * 0.35, 0);
    rig.rightLeg.rotation.set(s * swingAmp * 0.92, 0, 0);

    rig.shadow.position.set(wx, groundY + 0.35, wz);
    rig.shadow.scale.set(shadowRadius, 1, shadowRadius);
  }

  _updateCharacters(dt, playerState, activeChunks) {
    const use3D = Boolean(this.settings.characters3D);
    this._fallbackGroup.visible = !use3D;

    if (!use3D) {
      if (this._playerRigInstance) {
        this._playerRigInstance.root.visible = false;
        this._playerRigInstance.shadow.visible = false;
      }
      for (const npc of this._npcInstances.values()) {
        npc.root.visible = false;
        npc.shadow.visible = false;
      }
      return this._updateFallback25DSprites(playerState, activeChunks);
    }

    let charCount = 0;

    // 1. Player
    if (playerState) {
      charCount++;
      const pRig = this._ensurePlayerInstance();
      pRig.root.visible = true;
      pRig.shadow.visible = true;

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
      const shadowRad = Math.max(9.0, 14.5 - jumpH * 0.22);
      this._poseRigInstance(
        pRig,
        playerState.x,
        playerState.y + jumpH,
        playerState.z,
        playerState.y,
        this._playerYaw,
        playerState.walkPhase || 0,
        Boolean(playerState.isMoving),
        Boolean(playerState.isRunning),
        0.0,
        shadowRad
      );
    } else if (this._playerRigInstance) {
      this._playerRigInstance.root.visible = false;
      this._playerRigInstance.shadow.visible = false;
    }

    // 2. NPCs from active chunks
    const activeNpcKeys = new Set();
    for (const chunk of activeChunks) {
      const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (let idx = 0; idx < npcs.length; idx++) {
        const npc = npcs[idx];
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
        const npcKey = `${chunk.key}_${npc.id ?? idx}_${archIdx}`;
        activeNpcKeys.add(npcKey);

        let rig = this._npcInstances.get(npcKey);
        if (!rig) {
          rig = this._createRigInstance(archIdx);
          this.characterGroup.add(rig.root);
          this.characterGroup.add(rig.shadow);
          this._npcInstances.set(npcKey, rig);
        }
        rig.root.visible = true;
        rig.shadow.visible = true;

        charCount++;
        this._poseRigInstance(
          rig,
          nwx,
          nwy,
          nwz,
          nwy,
          facingToYaw(npc.facing),
          0,
          false,
          false,
          (npc.id || 0) * 1.7 + localTx * 0.5,
          13.5
        );
      }
    }

    for (const [k, rig] of this._npcInstances.entries()) {
      if (!activeNpcKeys.has(k)) {
        this.characterGroup.remove(rig.root);
        this.characterGroup.remove(rig.shadow);
        this._npcInstances.delete(k);
      }
    }

    return charCount;
  }

  _updateFallback25DSprites(playerState, activeChunks) {
    while (this._fallbackGroup.children.length > 0) {
      this._fallbackGroup.remove(this._fallbackGroup.children[0]);
    }

    let count = 0;
    const camYaw = this.getCameraYaw();
    const addBillboard = (x, y, z, w, h, mat) => {
      const m = new THREE.Mesh(this._spriteGeo, mat);
      m.position.set(x, y + 0.4, z);
      m.scale.set(w, h, 1);
      m.rotation.y = camYaw;
      this._fallbackGroup.add(m);
      count++;
    };

    if (playerState) {
      addBillboard(
        playerState.x,
        playerState.y + (playerState.jumpHeight || 0),
        playerState.z,
        19,
        28,
        this._playerSpriteMat
      );
    }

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
        addBillboard(nwx, nwy, nwz, 18, 27, this._npcSpriteMat);
      }
    }
    return count;
  }

  // -------------------------------------------------------------------------
  // Main Render Loop
  // -------------------------------------------------------------------------

  _isInteriorActive(activeChunks) {
    if (this.streamer && this.streamer.isInteriorMode()) return true;
    for (const ch of activeChunks) {
      if (ch.isInterior || ch.data?.area_info?.is_interior) return true;
    }
    return false;
  }

  _syncPostFXOptions(inInterior) {
    this.postFX?.setOptions({
      enableBloom: this.settings.enableBloom,
      enableTiltShift: this.settings.enableTiltShift,
      enableAO: this.settings.enableAO,
      visualStyle: this.settings.visualStyle,
      cameraMode: this.settings.cameraMode,
      inInterior,
    });
  }

  render(dt, playerState) {
    if (!this.renderer || !this.postFX) return this._stats;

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

    // 1. Reconcile streamed world chunks & buildings
    this._syncActiveChunks(activeChunks);
    this.buildingsGroup.visible = Boolean(this.settings.showBuildings);
    this.overlayGroup.visible = Boolean(this.settings.showCollisionOverlay);

    // 2. Animate water UVs gently
    if (this.settings.animatedWater) {
      for (const rec of this._textureCache.values()) {
        if (rec.isWater && rec.ready && rec.texture) {
          rec.texture.offset.x = (this._elapsed * 0.065) % 1.0;
          rec.texture.offset.y = (this._elapsed * 0.042) % 1.0;
        }
      }
    }

    // 3. Update articulated 3D characters & NPCs
    const charsRendered = this._updateCharacters(clampedDt, playerState, activeChunks);

    // 4. Update CameraRig with smooth exponential damping & indoor framing
    this.cameraRig.update(clampedDt, playerState, {
      cameraMode: this.settings.cameraMode,
      cameraZoom: this.settings.cameraZoom,
      inInterior,
      activeChunks,
    });

    // 5. Update LightingRig (sky, fog, hemisphere bounce, texel-snapped shadow frustum)
    this.lightingRig.update(clampedDt, {
      timeOfDay: this.settings.timeOfDay,
      season: this.settings.season,
      visualStyle: this.settings.visualStyle,
      enableShadows: this.settings.enableShadows,
      enableFog: this.settings.enableFog,
      inInterior,
      focusX: this.cameraRig.target.x,
      focusY: this.cameraRig.target.y,
      focusZ: this.cameraRig.target.z,
      cameraPos: this.cameraRig.camera.position,
    });

    // 6. Sync PostFX options & execute HDR Linear Render + N8AO + Bloom + Tilt-Shift + AgX + SMAA
    this._syncPostFXOptions(inInterior);
    this.renderer.info.reset();
    this.postFX.render(clampedDt);

    // 7. Collect telemetry stats
    let chunksRendered = 0;
    let buildingsRendered = 0;
    for (const rec of this._chunkRecords.values()) {
      chunksRendered++;
      for (const slot of rec.buildingSlots) {
        if (slot.placed && this.settings.showBuildings) buildingsRendered++;
      }
    }

    let texturesLoaded = 0;
    for (const rec of this._textureCache.values()) {
      if (rec.ready) texturesLoaded++;
    }

    this._stats = {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      chunksRendered,
      buildingsRendered,
      characters3DRendered: charsRendered,
      texturesLoaded,
      fps: this._currentFps,
    };
    return this._stats;
  }

  getStats() {
    return { ...this._stats };
  }

  dispose() {
    this.cameraRig?.dispose();
    this.lightingRig?.dispose();
    this.postFX?.dispose();

    for (const rec of this._chunkRecords.values()) {
      this._disposeChunkRecord(rec);
    }
    this._chunkRecords.clear();

    for (const tpl of this._buildingTemplates.values()) {
      this._disposeBuildingTemplate(tpl);
    }
    this._buildingTemplates.clear();

    for (const geos of this._charGeoCache.values()) {
      geos.torso.dispose();
      geos.head.dispose();
      geos.arm.dispose();
      geos.leg.dispose();
    }
    this._charGeoCache.clear();

    for (const rec of this._textureCache.values()) {
      if (rec.texture) rec.texture.dispose();
      rec.waitingEntries.clear();
    }
    this._textureCache.clear();

    this._placeholderTex?.dispose();
    this._charMaterial?.dispose();
    this._contactShadowTex?.dispose();
    this._contactShadowGeo?.dispose();
    this._contactShadowMat?.dispose();
    this._placeholderGeo?.dispose();
    this._placeholderMat?.dispose();
    this._spriteGeo?.dispose();
    this._playerSpriteMat?.map?.dispose();
    this._playerSpriteMat?.dispose();
    this._npcSpriteMat?.map?.dispose();
    this._npcSpriteMat?.dispose();

    this.renderer?.dispose();
    this.renderer = null;
  }
}
