/**
 * CharacterSystem — Expressive Stylized Chibi 3D Character & Particle Renderer
 *
 * Features:
 * - Smooth parametric chibi geometry (20x16 SphereGeometry head, tapered Lathe torso,
 *   3D hair/cap/beret/band, backpack, capsule arms & legs with cuffed sleeves & sneakers)
 * - Colored inverted-hull outline (THREE.BackSide, scale ~ 1.045, warm deep indigo/brown #2b2238
 *   modulated by active scene lighting — never harsh pure black)
 * - 256x256 Canvas 2D expressive face overlay (iris gradient, glossy catchlights, brows,
 *   rosy blush, smile) with independent per-character random blink state machine (2.5-5.0s)
 * - Half-Lambert wrap diffuse + soft view-space Rim Light (roughness 0.85, metalness 0.0)
 * - Volume-preserving squash & stretch synchronized to stride cycle + subtle idle breathing
 * - Single-draw-call InstancedMesh running dust puffs behind player's feet when sprinting
 * - Full support for Sprint 3A npc.palette ({ hair, top, bottom, skin }) with deterministic fallbacks
 */

import * as THREE from '../../vendor/three-diorama.js';
import { HALF_CHUNK, TILE_SIZE, GRID_SIZE } from '../streamer.js';
import { elevationToWorldY } from '../physics.js';

const MAX_DUST_PARTICLES = 36;
const OUTLINE_TINT_HEX = '#2b2238';

const PLAYER_ARCHETYPE = {
  skin: '#f8d3b6',
  hair: '#4a2f1d',
  eyes: '#2563eb',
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
  { skin: '#f9d5b8', hair: '#6b3e26', eyes: '#3b82f6', hatType: 'none', hairStyle: 'bob', jacket: '#e11d48', shirt: '#fef3c7', collar: '#fda4af', pants: '#475569', shoes: '#9f1239', sole: '#f8fafc', hasBackpack: false },
  { skin: '#f5cfa8', hair: '#5c4033', eyes: '#0f766e', hatType: 'none', hairStyle: 'neat', jacket: '#f1f5f9', shirt: '#0d9488', collar: '#cbd5e1', pants: '#57534e', shoes: '#44403c', sole: '#e7e5e4', hasBackpack: false },
  { skin: '#f7d6bc', hair: '#27272a', eyes: '#1d4ed8', hatType: 'none', hairStyle: 'spiky', jacket: '#1e3a8a', shirt: '#f8fafc', collar: '#dc2626', pants: '#18181b', shoes: '#1e293b', sole: '#f1f5f9', hasBackpack: false },
  { skin: '#fde0c8', hair: '#eab308', eyes: '#15803d', hatType: 'beret', hatColor: '#f8fafc', hatAccent: '#84cc16', hairStyle: 'long', jacket: '#65a30d', shirt: '#ffffff', collar: '#fde047', pants: '#ea580c', shoes: '#c2410c', sole: '#fffbeb', hasBackpack: true, packColor: '#f97316', packAccent: '#fef08a' },
  { skin: '#f6d0b0', hair: '#52341e', eyes: '#0284c7', hatType: 'cap', hatColor: '#0284c7', hatAccent: '#fde047', hairStyle: 'spiky', jacket: '#f97316', shirt: '#fef08a', collar: '#ea580c', pants: '#2563eb', shoes: '#0284c7', sole: '#ffffff', hasBackpack: true, packColor: '#0369a1', packAccent: '#fb923c' },
  { skin: '#fbd8be', hair: '#7c2d12', eyes: '#4338ca', hatType: 'band', hatColor: '#f43f5e', hatAccent: '#ffffff', hairStyle: 'bob', jacket: '#ec4899', shirt: '#fdf2f8', collar: '#be185d', pants: '#1e293b', shoes: '#db2777', sole: '#ffffff', hasBackpack: false },
  { skin: '#f0c8a4', hair: '#cbd5e1', eyes: '#475569', hatType: 'none', hairStyle: 'neat', jacket: '#5b21b6', shirt: '#fef9c3', collar: '#ddd6fe', pants: '#334155', shoes: '#1e293b', sole: '#cbd5e1', hasBackpack: false },
  { skin: '#f3c9a4', hair: '#3f2e21', eyes: '#15803d', hatType: 'beret', hatColor: '#15803d', hatAccent: '#facc15', hairStyle: 'spiky', jacket: '#16a34a', shirt: '#dcfce7', collar: '#eab308', pants: '#1e293b', shoes: '#78350f', sole: '#d6d3d1', hasBackpack: true, packColor: '#78350f', packAccent: '#eab308' },
  { skin: '#f7d4b8', hair: '#0f766e', eyes: '#4f46e5', hatType: 'none', hairStyle: 'spiky', jacket: '#7e22ce', shirt: '#f1f5f9', collar: '#f43f5e', pants: '#1e293b', shoes: '#9333ea', sole: '#ffffff', hasBackpack: false },
  { skin: '#fde2cc', hair: '#fb7185', eyes: '#2563eb', hatType: 'band', hatColor: '#ffffff', hatAccent: '#f43f5e', hairStyle: 'long', jacket: '#f472b6', shirt: '#ffffff', collar: '#fce7f3', pants: '#fbcfe8', shoes: '#e11d48', sole: '#ffffff', hasBackpack: false },
  { skin: '#e8b892', hair: '#451a03', eyes: '#b45309', hatType: 'cap', hatColor: '#78350f', hatAccent: '#d97706', hairStyle: 'neat', jacket: '#4d7c0f', shirt: '#fef08a', collar: '#3f6212', pants: '#78350f', shoes: '#451a03', sole: '#a8a29e', hasBackpack: true, packColor: '#713f12', packAccent: '#65a30d' },
  { skin: '#fad6b8', hair: '#6b3e26', eyes: '#0ea5e9', hatType: 'cap', hatColor: '#38bdf8', hatAccent: '#fde047', hairStyle: 'bob', jacket: '#eab308', shirt: '#ffffff', collar: '#38bdf8', pants: '#0284c7', shoes: '#ef4444', sole: '#ffffff', hasBackpack: true, packColor: '#ef4444', packAccent: '#fde047' },
];

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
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

function sanitizeHex(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`;
  return fallback;
}

function adjustHexBrightness(hex, factor) {
  const clean = sanitizeHex(hex, '#808080').slice(1);
  const n = parseInt(clean, 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function mixHex(hexA, hexB, t) {
  const a = parseInt(sanitizeHex(hexA, '#808080').slice(1), 16);
  const b = parseInt(sanitizeHex(hexB, '#ffffff').slice(1), 16);
  const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerp(a & 255, b & 255, t));
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

function resolveAppearance(isPlayer, spriteId = 0, npcId = 0, palette = null) {
  if (isPlayer) {
    return { ...PLAYER_ARCHETYPE };
  }
  const idx = Math.abs((spriteId || 0) * 31 + (npcId || 0) * 7) % NPC_ARCHETYPES.length;
  const base = NPC_ARCHETYPES[idx];
  if (!palette || typeof palette !== 'object') {
    return { ...base };
  }

  const hair = sanitizeHex(palette.hair, base.hair);
  const jacket = sanitizeHex(palette.top, base.jacket);
  const pants = sanitizeHex(palette.bottom, base.pants);
  const skin = sanitizeHex(palette.skin, base.skin);
  const eyes = sanitizeHex(palette.eyes, base.eyes);
  const shoes = sanitizeHex(palette.shoes, adjustHexBrightness(pants, 0.72));
  const collar = sanitizeHex(palette.collar, adjustHexBrightness(jacket, 0.82));
  const hatColor = sanitizeHex(palette.hatColor, base.hatColor || jacket);

  return {
    ...base,
    hair,
    jacket,
    pants,
    skin,
    eyes,
    shoes,
    collar,
    hatColor,
  };
}

function createContactShadowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(18, 22, 40, 0.44)');
  grad.addColorStop(0.55, 'rgba(18, 22, 40, 0.20)');
  grad.addColorStop(1.0, 'rgba(18, 22, 40, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Draw 256x256 expressive chibi face features onto a transparent CanvasTexture.
 * Mapped cleanly onto the curved front sphere patch of the head.
 */
function createFaceTexture(eyeColor, hairColor, isBlink) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const browColor = adjustHexBrightness(hairColor, 0.72);
  const irisTop = adjustHexBrightness(eyeColor, 0.62);
  const irisMid = sanitizeHex(eyeColor, '#2563eb');
  const irisBot = mixHex(irisMid, '#ffffff', 0.42);

  // Soft rosy blush cheeks
  for (const bx of [54, 202]) {
    const blush = ctx.createRadialGradient(bx, 166, 2, bx, 166, 26);
    blush.addColorStop(0.0, 'rgba(244, 114, 136, 0.48)');
    blush.addColorStop(0.65, 'rgba(244, 114, 136, 0.18)');
    blush.addColorStop(1.0, 'rgba(244, 114, 136, 0.0)');
    ctx.fillStyle = blush;
    ctx.beginPath();
    ctx.ellipse(bx, 166, 26, 15, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft expressive eyebrows
  ctx.strokeStyle = browColor;
  ctx.lineWidth = 5.2;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const cx = 128 + side * 44;
    ctx.beginPath();
    ctx.moveTo(cx - side * 18, 88);
    ctx.quadraticCurveTo(cx, 78, cx + side * 16, 86);
    ctx.stroke();
  }

  // Eyes (open expressive oval eyes OR smooth closed blink arc)
  for (const side of [-1, 1]) {
    const ex = 128 + side * 44;
    const ey = 128;

    if (isBlink) {
      ctx.strokeStyle = '#231b2e';
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ex - 20, ey + 6);
      ctx.quadraticCurveTo(ex, ey - 8, ex + 20, ey + 6);
      ctx.stroke();
    } else {
      // Sclera oval
      ctx.fillStyle = '#fcfdff';
      ctx.beginPath();
      ctx.ellipse(ex, ey, 21, 27, 0, 0, Math.PI * 2);
      ctx.fill();

      // Clip iris inside eye oval
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ex, ey, 20, 26, 0, 0, Math.PI * 2);
      ctx.clip();

      const irisGrad = ctx.createLinearGradient(ex, ey - 22, ex, ey + 24);
      irisGrad.addColorStop(0.0, irisTop);
      irisGrad.addColorStop(0.55, irisMid);
      irisGrad.addColorStop(1.0, irisBot);

      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.ellipse(ex - side * 1.5, ey + 1, 15.5, 21.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Deep pupil
      ctx.fillStyle = '#181424';
      ctx.beginPath();
      ctx.ellipse(ex - side * 1.5, ey + 1, 8.2, 11.4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Glossy white catchlights
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex - 6.5, ey - 8.5, 6.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ex + 6.0, ey + 9.5, 3.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Warm dark upper lash rim (never pure harsh black)
      ctx.strokeStyle = '#231b2e';
      ctx.lineWidth = 5.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.ellipse(ex, ey, 21, 27, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
    }
  }

  // Cute nose shadow dot
  ctx.fillStyle = 'rgba(170, 102, 82, 0.36)';
  ctx.beginPath();
  ctx.ellipse(128, 160, 4.2, 2.8, 0, 0, Math.PI * 2);
  ctx.fill();

  // Warm gentle smile
  ctx.strokeStyle = '#7d3f3d';
  ctx.lineWidth = 4.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(111, 184);
  ctx.quadraticCurveTo(128, 196, 145, 184);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Patch MeshStandardMaterial with Half-Lambert wrap diffuse + soft view-space Rim Light.
 */
function patchChibiToonMaterial(material, sharedUniforms) {
  material.customProgramCacheKey = () => 'chibi-halflambert-rim-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uSkyColor = sharedUniforms.uSkyColor;
    shader.uniforms.uNightFactor = sharedUniforms.uNightFactor;

    const hlChunk = THREE.ShaderChunk.lights_physical_pars_fragment
      .replace(
        'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\tvec3 irradiance = dotNL * directLight.color;',
        /* glsl */ `
        float chRawNL = dot( geometryNormal, directLight.direction );
        float dotNL = saturate( chRawNL );
        float chHalfLambert = chRawNL * 0.5 + 0.5;
        vec3 chHlIrradiance = (chHalfLambert * chHalfLambert) * directLight.color;
        vec3 irradiance = dotNL * directLight.color;
        `
      )
      .replace(
        'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
        'reflectedLight.directDiffuse += chHlIrradiance * BRDF_Lambert( material.diffuseColor );'
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform float uNightFactor;
        `
      )
      .replace('#include <lights_physical_pars_fragment>', hlChunk)
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `
        #include <lights_fragment_end>
        vec3 chRimN = normalize(geometryNormal);
        vec3 chRimV = normalize(geometryViewDir);
        float chRimF = pow(1.0 - clamp(dot(chRimN, chRimV), 0.0, 1.0), 3.0);
        float chRimTop = smoothstep(-0.35, 0.75, chRimN.y * 0.5 + 0.5);
        vec3 chRimCol = mix(uSkyColor, uSunColor, 0.42);
        reflectedLight.indirectSpecular += chRimCol * (chRimF * chRimTop * 0.28 * (1.0 - uNightFactor * 0.45));
        `
      );
  };

  material.needsUpdate = true;
  return material;
}

function buildSharedGeometries() {
  // Smooth rounded chibi head (20x16 segments)
  const head = new THREE.SphereGeometry(4.55, 20, 16);
  head.scale(1.05, 0.96, 0.98);

  // Curved front face overlay hugging head sphere
  const face = new THREE.SphereGeometry(
    4.60,
    20,
    14,
    Math.PI * 0.5 - 0.72,
    1.44,
    Math.PI * 0.24,
    Math.PI * 0.54
  );
  face.scale(1.05, 0.96, 0.98);

  const ear = new THREE.SphereGeometry(0.82, 10, 8);
  ear.scale(0.74, 1.08, 0.65);

  // Hair dome & stylized tufts
  const hairDome = new THREE.SphereGeometry(4.84, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.58);
  hairDome.scale(1.05, 0.98, 1.02);

  const hairLock = new THREE.CapsuleGeometry(0.90, 2.0, 6, 10);
  const hairBack = new THREE.SphereGeometry(4.15, 16, 12);
  hairBack.scale(1.02, 0.82, 0.65);

  const bangTuft = new THREE.SphereGeometry(1.75, 12, 10);
  bangTuft.scale(1.22, 0.68, 0.72);

  // Hats: cap, beret, band
  const capCrown = new THREE.SphereGeometry(4.92, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.48);
  capCrown.scale(1.05, 0.92, 1.02);
  const capEmblem = new THREE.SphereGeometry(1.75, 12, 10);
  capEmblem.scale(1.25, 0.85, 0.55);
  const capVisor = new THREE.CylinderGeometry(4.15, 4.55, 0.46, 16, 1, false, -0.78, 1.56);
  capVisor.scale(1.02, 1.0, 0.92);

  const beretCrown = new THREE.SphereGeometry(4.85, 18, 12);
  beretCrown.scale(1.05, 0.45, 1.02);
  const beretRim = new THREE.TorusGeometry(4.35, 0.44, 8, 20);
  beretRim.rotateX(Math.PI * 0.5);

  const hairBand = new THREE.TorusGeometry(4.80, 0.42, 8, 20, Math.PI * 1.12);

  // Smooth tapered rounded torso via LatheGeometry (hips y=6.5 .. shoulders y=13.6)
  const torsoPts = [
    new THREE.Vector2(0.0, 6.45),
    new THREE.Vector2(2.65, 6.55),
    new THREE.Vector2(3.15, 7.6),
    new THREE.Vector2(3.18, 9.6),
    new THREE.Vector2(3.05, 11.7),
    new THREE.Vector2(2.65, 13.0),
    new THREE.Vector2(1.45, 13.65),
    new THREE.Vector2(0.0, 13.75),
  ];
  const torso = new THREE.LatheGeometry(torsoPts, 18);
  torso.scale(1.06, 1.0, 0.78);

  const collar = new THREE.TorusGeometry(2.05, 0.44, 8, 16);
  collar.rotateX(Math.PI * 0.5);

  const shirtBib = new THREE.CapsuleGeometry(1.12, 2.75, 6, 10);
  shirtBib.scale(1.08, 1.0, 0.42);

  const neck = new THREE.CylinderGeometry(1.22, 1.38, 1.5, 12);
  const belt = new THREE.TorusGeometry(2.58, 0.34, 8, 18);
  belt.rotateX(Math.PI * 0.5);
  belt.scale(1.06, 1.0, 0.78);

  // Backpack
  const packBody = new THREE.CapsuleGeometry(1.85, 2.2, 8, 12);
  packBody.scale(1.26, 1.0, 0.68);
  const packFlap = new THREE.SphereGeometry(2.05, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56);
  packFlap.scale(1.18, 0.62, 0.68);
  const packPocket = new THREE.CapsuleGeometry(1.05, 0.85, 6, 10);
  packPocket.rotateZ(Math.PI * 0.5);
  packPocket.scale(1.0, 1.0, 0.55);

  // Smooth capsule arm (pivot at shoulder y = 0)
  const armSleeve = new THREE.CapsuleGeometry(1.04, 2.65, 8, 12);
  armSleeve.translate(0, -1.75, 0);
  const armCuff = new THREE.CylinderGeometry(1.12, 1.12, 0.62, 12);
  armCuff.translate(0, -3.55, 0);
  const hand = new THREE.SphereGeometry(1.04, 12, 10);
  hand.translate(0, -4.35, 0.08);

  // Smooth capsule leg + sneaker + sole (pivot at hip y = 6.7 -> sole bottom at -6.7 -> y = 0)
  const legPants = new THREE.CapsuleGeometry(1.20, 2.45, 8, 12);
  legPants.translate(0, -2.05, 0);
  const shoeUpper = new THREE.CapsuleGeometry(1.24, 1.45, 8, 12);
  shoeUpper.rotateX(Math.PI * 0.5);
  shoeUpper.scale(1.04, 0.84, 1.0);
  shoeUpper.translate(0, -5.25, 0.62);
  const shoeSole = new THREE.CylinderGeometry(1.30, 1.38, 0.54, 12);
  shoeSole.scale(1.0, 1.0, 1.44);
  shoeSole.translate(0, -6.43, 0.62);

  // Contact shadow & dust puff
  const contactShadow = new THREE.PlaneGeometry(1, 1);
  contactShadow.rotateX(-Math.PI * 0.5);

  const dustPuff = new THREE.IcosahedronGeometry(1.0, 1);

  return {
    head,
    face,
    ear,
    hairDome,
    hairLock,
    hairBack,
    bangTuft,
    capCrown,
    capEmblem,
    capVisor,
    beretCrown,
    beretRim,
    hairBand,
    torso,
    collar,
    shirtBib,
    neck,
    belt,
    packBody,
    packFlap,
    packPocket,
    armSleeve,
    armCuff,
    hand,
    legPants,
    shoeUpper,
    shoeSole,
    contactShadow,
    dustPuff,
  };
}

export class CharacterSystem {
  /**
   * @param {object} [sharedUniforms]
   * @param {THREE.Group|null} [parentGroup]
   */
  constructor(sharedUniforms = null, parentGroup = null) {
    this.sharedUniforms = sharedUniforms || {
      uSunColor: { value: new THREE.Color(0xfff7e8) },
      uSkyColor: { value: new THREE.Color(0x8ec5fc) },
      uNightFactor: { value: 0.0 },
      uTime: { value: 0.0 },
    };

    this.group = parentGroup || new THREE.Group();
    this._rigContainer = new THREE.Group();
    this._rigContainer.name = 'ChibiCharactersGroup';
    this.group.add(this._rigContainer);

    this._geos = buildSharedGeometries();
    this._materialCache = new Map(); // hex -> MeshStandardMaterial
    this._faceTexCache = new Map();  // `${eye}|${hair}|blink` -> CanvasTexture

    // Colored inverted-hull outline material (warm deep indigo-brown #2b2238, modulated by lighting)
    this._outlineMat = this._createOutlineMaterial();

    // Contact shadow resources
    this._contactShadowTex = createContactShadowTexture();
    this._contactShadowMat = new THREE.MeshBasicMaterial({
      map: this._contactShadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });

    // Instanced running dust particles (1 draw call total)
    this._initDustSystem();

    // Live rig instances
    this._playerRig = null;
    this._playerYaw = 0;
    this._playerYawInit = false;
    this._npcRigs = new Map(); // npcKey -> rig
    this._elapsed = 0;
  }

  _createOutlineMaterial() {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(OUTLINE_TINT_HEX),
      side: THREE.BackSide,
    });
    const shared = this.sharedUniforms;
    mat.customProgramCacheKey = () => 'chibi-outline-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSunColor = shared.uSunColor;
      shader.uniforms.uSkyColor = shared.uSkyColor;
      shader.uniforms.uNightFactor = shared.uNightFactor;

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform vec3 uSunColor;
          uniform vec3 uSkyColor;
          uniform float uNightFactor;
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec3 oLightMod = clamp(uSunColor * 0.54 + uSkyColor * 0.46, vec3(0.48), vec3(1.28));
          diffuseColor.rgb *= mix(vec3(0.88), oLightMod, 0.68);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.12, 0.10, 0.18), uNightFactor * 0.40);
          `
        );
    };
    mat.needsUpdate = true;
    return mat;
  }

  _getPartMaterial(hexColor) {
    const hex = sanitizeHex(hexColor, '#cbd5e1');
    let mat = this._materialCache.get(hex);
    if (mat) return mat;

    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(hex),
      roughness: 0.85,
      metalness: 0.0,
    });
    patchChibiToonMaterial(mat, this.sharedUniforms);
    this._materialCache.set(hex, mat);
    return mat;
  }

  _getFaceTextures(eyeColor, hairColor) {
    const eye = sanitizeHex(eyeColor, '#2563eb');
    const hair = sanitizeHex(hairColor, '#4a2f1d');
    const key = `${eye}|${hair}`;
    let pair = this._faceTexCache.get(key);
    if (pair) return pair;

    pair = {
      open: createFaceTexture(eye, hair, false),
      blink: createFaceTexture(eye, hair, true),
    };
    this._faceTexCache.set(key, pair);
    return pair;
  }

  _initDustSystem() {
    this._dustAlphas = new Float32Array(MAX_DUST_PARTICLES);
    const alphaAttr = new THREE.InstancedBufferAttribute(this._dustAlphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);

    const dustGeo = this._geos.dustPuff.clone();
    dustGeo.setAttribute('aAlpha', alphaAttr);

    const dustMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#faf5ea'),
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    dustMat.customProgramCacheKey = () => 'chibi-dust-v1';
    dustMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aAlpha;
          varying float vDustAlpha;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vDustAlpha = aAlpha;
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying float vDustAlpha;
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          diffuseColor.a *= vDustAlpha;
          `
        );
    };
    dustMat.needsUpdate = true;

    this._dustMesh = new THREE.InstancedMesh(dustGeo, dustMat, MAX_DUST_PARTICLES);
    this._dustMesh.castShadow = false;
    this._dustMesh.receiveShadow = false;
    this._dustMesh.frustumCulled = false;
    this._dustMesh.userData.treatAsOpaque = true;
    this._dustMesh.renderOrder = 4;
    this._rigContainer.add(this._dustMesh);

    this._dustPool = [];
    for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
      this._dustPool.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.4,
        baseScale: 1.0,
        rotY: 0,
      });
    }
    this._dustCursor = 0;
    this._dustSpawnAccum = 0;
    this._dustFootSide = 1;
    this._dummyPos = new THREE.Vector3();
    this._dummyEuler = new THREE.Euler();
    this._dummyQuat = new THREE.Quaternion();
    this._dummyScale = new THREE.Vector3();
    this._dummyMatrix = new THREE.Matrix4();

    // Initialize zero-scale matrices
    this._dummyScale.set(0, 0, 0);
    this._dummyMatrix.compose(this._dummyPos, this._dummyQuat, this._dummyScale);
    for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
      this._dustMesh.setMatrixAt(i, this._dummyMatrix);
      this._dustAlphas[i] = 0;
    }
    this._dustMesh.instanceMatrix.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    this._dustAlphaAttr = alphaAttr;
  }

  _addPartWithOutline(parent, geo, mat, outlineScale = 1.045, isLimb = false, pos = null, rot = null) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (pos) mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);

    const outline = new THREE.Mesh(geo, this._outlineMat);
    outline.castShadow = false;
    outline.receiveShadow = false;
    if (isLimb) {
      outline.scale.set(outlineScale * 1.045, 1.03, outlineScale * 1.045);
      outline.position.y = 0.08;
    } else {
      outline.scale.setScalar(outlineScale);
    }
    mesh.add(outline);
    parent.add(mesh);
    return mesh;
  }

  _createRig(appearance, seedOffset = 0.0) {
    const g = this._geos;
    const root = new THREE.Group();
    const bodyPivot = new THREE.Group();
    root.add(bodyPivot);

    const skinMat = this._getPartMaterial(appearance.skin);
    const hairMat = this._getPartMaterial(appearance.hair);
    const jacketMat = this._getPartMaterial(appearance.jacket);
    const shirtMat = this._getPartMaterial(appearance.shirt);
    const collarMat = this._getPartMaterial(appearance.collar);
    const pantsMat = this._getPartMaterial(appearance.pants);
    const shoeMat = this._getPartMaterial(appearance.shoes);
    const soleMat = this._getPartMaterial(appearance.sole || '#f8fafc');
    const hatMat = this._getPartMaterial(appearance.hatColor || appearance.jacket);
    const hatAccMat = this._getPartMaterial(appearance.hatAccent || '#f8fafc');

    // 1. Torso group (pivots slightly for run lean)
    const torsoGroup = new THREE.Group();
    bodyPivot.add(torsoGroup);

    this._addPartWithOutline(torsoGroup, g.torso, jacketMat, 1.045);
    this._addPartWithOutline(torsoGroup, g.collar, collarMat, 1.04, false, [0, 13.25, 0.05]);
    this._addPartWithOutline(torsoGroup, g.shirtBib, shirtMat, 1.04, false, [0, 10.15, 2.16]);
    this._addPartWithOutline(torsoGroup, g.belt, pantsMat, 1.04, false, [0, 6.9, 0]);
    this._addPartWithOutline(torsoGroup, g.neck, skinMat, 1.04, false, [0, 13.9, 0]);

    if (appearance.hasBackpack) {
      const packMat = this._getPartMaterial(appearance.packColor || '#1e3a8a');
      const packAccMat = this._getPartMaterial(appearance.packAccent || '#ef4444');
      this._addPartWithOutline(torsoGroup, g.packBody, packMat, 1.045, false, [0, 10.2, -2.55]);
      this._addPartWithOutline(torsoGroup, g.packFlap, packAccMat, 1.045, false, [0, 11.7, -2.55]);
      this._addPartWithOutline(torsoGroup, g.packPocket, packAccMat, 1.045, false, [0, 9.1, -3.55]);
    }

    // 2. Head group (smooth sphere + 256x256 blinking face + hair + optional hat)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 17.7, 0);
    bodyPivot.add(headGroup);

    this._addPartWithOutline(headGroup, g.head, skinMat, 1.045);
    this._addPartWithOutline(headGroup, g.ear, skinMat, 1.05, false, [-4.68, -0.35, -0.15]);
    this._addPartWithOutline(headGroup, g.ear, skinMat, 1.05, false, [4.68, -0.35, -0.15]);

    const faceTextures = this._getFaceTextures(appearance.eyes, appearance.hair);
    const faceMat = new THREE.MeshStandardMaterial({
      map: faceTextures.open,
      roughness: 0.85,
      metalness: 0.0,
      transparent: true,
      alphaTest: 0.02,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    patchChibiToonMaterial(faceMat, this.sharedUniforms);

    const faceMesh = new THREE.Mesh(g.face, faceMat);
    faceMesh.castShadow = false;
    faceMesh.receiveShadow = false;
    faceMesh.userData.treatAsOpaque = true;
    faceMesh.renderOrder = 1;
    headGroup.add(faceMesh);

    // Hair base & style (skip overlapping top dome when wearing a full cap so zero z-fighting occurs)
    if (appearance.hatType !== 'cap') {
      this._addPartWithOutline(headGroup, g.hairDome, hairMat, 1.045, false, [0, 0.28, -0.25], [-0.22, 0, 0]);
    }
    this._addPartWithOutline(headGroup, g.hairBack, hairMat, 1.045, false, [0, -1.05, -3.55]);

    if (appearance.hairStyle === 'bob' || appearance.hairStyle === 'long') {
      const sideY = appearance.hairStyle === 'long' ? -1.85 : -1.25;
      this._addPartWithOutline(headGroup, g.hairLock, hairMat, 1.045, false, [-4.3, sideY, 1.45]);
      this._addPartWithOutline(headGroup, g.hairLock, hairMat, 1.045, false, [4.3, sideY, 1.45]);
    } else if (appearance.hatType !== 'cap') {
      this._addPartWithOutline(headGroup, g.bangTuft, hairMat, 1.045, false, [-1.45, 2.75, 3.05], [0.18, -0.2, 0.14]);
      this._addPartWithOutline(headGroup, g.bangTuft, hairMat, 1.045, false, [1.45, 2.80, 3.05], [0.18, 0.2, -0.14]);
    } else {
      // Subtle sideburns tucked neatly beneath cap rim
      this._addPartWithOutline(headGroup, g.hairLock, hairMat, 1.045, false, [-4.25, -0.55, 0.85]);
      this._addPartWithOutline(headGroup, g.hairLock, hairMat, 1.045, false, [4.25, -0.55, 0.85]);
    }

    // Hat variants
    if (appearance.hatType === 'cap') {
      this._addPartWithOutline(headGroup, g.capCrown, hatMat, 1.045, false, [0, 0.78, -0.05], [-0.14, 0, 0]);
      this._addPartWithOutline(headGroup, g.capEmblem, hatAccMat, 1.04, false, [0, 2.55, 3.88], [-0.36, 0, 0]);
      this._addPartWithOutline(headGroup, g.capVisor, hatMat, 1.045, false, [0, 1.85, 1.48], [-0.04, 0, 0]);
    } else if (appearance.hatType === 'beret') {
      this._addPartWithOutline(headGroup, g.beretCrown, hatMat, 1.045, false, [0.35, 3.25, -0.15], [0, 0, -0.14]);
      this._addPartWithOutline(headGroup, g.beretRim, hatAccMat, 1.04, false, [0.15, 2.30, -0.1], [0, 0, -0.14]);
    } else if (appearance.hatType === 'band') {
      this._addPartWithOutline(headGroup, g.hairBand, hatMat, 1.04, false, [0, 0.55, 0.45], [-0.15, 0, -0.06]);
    }

    // 3. Arms (pivoted at shoulder)
    const makeArm = (xPos) => {
      const armPivot = new THREE.Group();
      armPivot.position.set(xPos, 12.6, 0);
      this._addPartWithOutline(armPivot, g.armSleeve, jacketMat, 1.045, true);
      this._addPartWithOutline(armPivot, g.armCuff, collarMat, 1.04, true);
      this._addPartWithOutline(armPivot, g.hand, skinMat, 1.05, true);
      bodyPivot.add(armPivot);
      return armPivot;
    };
    const leftArm = makeArm(3.95);
    const rightArm = makeArm(-3.95);

    // 4. Legs (pivoted at hip y = 6.7 so sole sits at y = 0)
    const makeLeg = (xPos) => {
      const legPivot = new THREE.Group();
      legPivot.position.set(xPos, 6.7, 0);
      this._addPartWithOutline(legPivot, g.legPants, pantsMat, 1.045, true);
      this._addPartWithOutline(legPivot, g.shoeUpper, shoeMat, 1.045, true);
      this._addPartWithOutline(legPivot, g.shoeSole, soleMat, 1.04, true);
      bodyPivot.add(legPivot);
      return legPivot;
    };
    const leftLeg = makeLeg(1.78);
    const rightLeg = makeLeg(-1.78);

    // 5. Ground contact shadow disc
    const shadow = new THREE.Mesh(g.contactShadow, this._contactShadowMat);
    shadow.userData.treatAsOpaque = true;
    shadow.renderOrder = 3;

    this._rigContainer.add(root);
    this._rigContainer.add(shadow);

    return {
      root,
      bodyPivot,
      torsoGroup,
      headGroup,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      shadow,
      faceMat,
      faceTextures,
      blinkTimer: 0.6 + (seedOffset % 4.0),
      isBlinking: false,
      appearanceSig: '',
    };
  }

  _disposeRig(rig) {
    if (!rig) return;
    this._rigContainer.remove(rig.root);
    this._rigContainer.remove(rig.shadow);
    rig.faceMat?.dispose();
  }

  _ensurePlayerRig() {
    if (!this._playerRig) {
      const app = resolveAppearance(true);
      this._playerRig = this._createRig(app, 0.8);
      this._playerRig.appearanceSig = 'player';
    }
    return this._playerRig;
  }

  _updateBlink(rig, dt) {
    rig.blinkTimer -= dt;
    if (rig.blinkTimer <= 0) {
      if (!rig.isBlinking) {
        rig.isBlinking = true;
        rig.faceMat.map = rig.faceTextures.blink;
        rig.blinkTimer = 0.14;
      } else {
        rig.isBlinking = false;
        rig.faceMat.map = rig.faceTextures.open;
        rig.blinkTimer = 2.5 + Math.random() * 2.5;
      }
    }
  }

  _poseRig(rig, wx, wy, wz, groundY, yaw, walkPhase, isMoving, isRunning, idleSeed, shadowRadius) {
    const swingAmp = isMoving ? (isRunning ? 0.86 : 0.62) : 0.0;
    const s = isMoving ? Math.sin(walkPhase * 1.45) : 0.0;
    const bounce = isMoving
      ? Math.abs(Math.sin(walkPhase * 1.45)) * (isRunning ? 1.35 : 0.82)
      : Math.sin(this._elapsed * 2.4 + idleSeed) * 0.18;
    const lean = isMoving ? (isRunning ? 0.13 : 0.06) : 0.0;

    // Volume-preserving squash & stretch synchronized to stride cycle or breathing
    let sy = 1.0;
    if (isMoving) {
      const amp = isRunning ? 0.068 : 0.048;
      sy = 1.0 + Math.cos(walkPhase * 2.9) * amp;
    } else {
      sy = 1.0 + Math.sin(this._elapsed * 2.6 + idleSeed) * 0.018;
    }
    const sxz = 1.0 / Math.sqrt(sy);

    rig.root.position.set(wx, wy + bounce, wz);
    rig.root.rotation.y = yaw;
    rig.bodyPivot.scale.set(sxz, sy, sxz);

    rig.torsoGroup.rotation.set(lean, 0, 0);

    const headTurn = isMoving
      ? Math.sin(walkPhase * 0.725) * 0.045
      : Math.sin(this._elapsed * 1.35 + idleSeed) * 0.075;
    rig.headGroup.position.set(0, 17.7, lean * 1.4);
    rig.headGroup.rotation.set(-lean * 0.35, headTurn, 0, 'YXZ');

    rig.leftArm.rotation.set(s * swingAmp, 0, 0.12);
    rig.rightArm.rotation.set(-s * swingAmp, 0, -0.12);

    rig.leftLeg.position.y = 6.7 - bounce * 0.32;
    rig.leftLeg.rotation.set(-s * swingAmp * 0.90, 0, 0);

    rig.rightLeg.position.y = 6.7 - bounce * 0.32;
    rig.rightLeg.rotation.set(s * swingAmp * 0.90, 0, 0);

    rig.shadow.position.set(wx, groundY + 0.35, wz);
    rig.shadow.scale.set(shadowRadius, 1, shadowRadius);
  }

  _updateDustParticles(dt, playerState, playerYaw) {
    const shouldEmit = Boolean(
      playerState &&
        playerState.isRunning &&
        playerState.isMoving &&
        !playerState.noclip &&
        !playerState.isJumping
    );

    if (shouldEmit) {
      this._dustSpawnAccum += dt;
      while (this._dustSpawnAccum >= 0.055) {
        this._dustSpawnAccum -= 0.055;
        const slot = this._dustPool[this._dustCursor];
        this._dustCursor = (this._dustCursor + 1) % MAX_DUST_PARTICLES;

        const backX = -Math.sin(playerYaw);
        const backZ = -Math.cos(playerYaw);
        const rightX = Math.cos(playerYaw);
        const rightZ = -Math.sin(playerYaw);
        this._dustFootSide = -this._dustFootSide;
        const sideOffset = this._dustFootSide * 1.9 + (Math.random() - 0.5) * 1.1;

        slot.active = true;
        slot.x = playerState.x + backX * 3.8 + rightX * sideOffset;
        slot.y = playerState.y + 1.1 + Math.random() * 0.6;
        slot.z = playerState.z + backZ * 3.8 + rightZ * sideOffset;
        slot.vx = backX * (8.0 + Math.random() * 6.0) + (Math.random() - 0.5) * 4.5;
        slot.vy = 11.0 + Math.random() * 6.0;
        slot.vz = backZ * (8.0 + Math.random() * 6.0) + (Math.random() - 0.5) * 4.5;
        slot.life = 0;
        slot.maxLife = 0.34 + Math.random() * 0.14;
        slot.baseScale = 1.15 + Math.random() * 0.45;
        slot.rotY = Math.random() * Math.PI * 2;
      }
    } else {
      this._dustSpawnAccum = 0.04;
    }

    let needsMatrixUpdate = false;
    for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
      const p = this._dustPool[i];
      if (!p.active) {
        if (this._dustAlphas[i] !== 0) {
          this._dustAlphas[i] = 0;
          this._dummyScale.set(0, 0, 0);
          this._dummyMatrix.compose(this._dummyPos, this._dummyQuat, this._dummyScale);
          this._dustMesh.setMatrixAt(i, this._dummyMatrix);
          needsMatrixUpdate = true;
        }
        continue;
      }

      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this._dustAlphas[i] = 0;
        this._dummyScale.set(0, 0, 0);
        this._dummyMatrix.compose(this._dummyPos, this._dummyQuat, this._dummyScale);
        this._dustMesh.setMatrixAt(i, this._dummyMatrix);
        needsMatrixUpdate = true;
        continue;
      }

      const t = p.life / p.maxLife;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= 1.0 - dt * 3.2;
      p.vz *= 1.0 - dt * 3.2;
      p.vy *= 1.0 - dt * 1.4;

      const scale = p.baseScale * (1.0 + t * 1.65);
      const alpha = (1.0 - t) * (1.0 - t) * 0.72;

      this._dummyPos.set(p.x, p.y, p.z);
      this._dummyEuler.set(t * 0.9, p.rotY + t * 1.2, 0);
      this._dummyQuat.setFromEuler(this._dummyEuler);
      this._dummyScale.set(scale, scale * 0.82, scale);
      this._dummyMatrix.compose(this._dummyPos, this._dummyQuat, this._dummyScale);

      this._dustMesh.setMatrixAt(i, this._dummyMatrix);
      this._dustAlphas[i] = alpha;
      needsMatrixUpdate = true;
    }

    if (needsMatrixUpdate) {
      this._dustMesh.instanceMatrix.needsUpdate = true;
      this._dustAlphaAttr.needsUpdate = true;
    }
  }

  setVisible(visible) {
    this._rigContainer.visible = Boolean(visible);
  }

  /**
   * Update and render player & all active NPCs + dust instanced particles.
   *
   * @param {number} dt
   * @param {object|null} playerState
   * @param {Array<object>|null} [npcStates=null]
   * @param {Array<object>} [activeChunks=[]]
   * @returns {number} count of 3D characters rendered
   */
  update(dt, playerState, npcStates = null, activeChunks = []) {
    const clampedDt = Math.min(Math.max(dt || 0.016, 0.0005), 0.05);
    this._elapsed += clampedDt;

    if (!this._rigContainer.visible) {
      return 0;
    }

    let charCount = 0;

    // 1. Player
    if (playerState) {
      charCount++;
      const pRig = this._ensurePlayerRig();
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
          1.0 - Math.exp(-clampedDt * 18.0)
        );
      }

      this._updateBlink(pRig, clampedDt);

      const jumpH = playerState.jumpHeight || 0;
      const shadowRad = Math.max(9.0, 14.5 - jumpH * 0.22);
      this._poseRig(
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

      this._updateDustParticles(clampedDt, playerState, this._playerYaw);
    } else {
      if (this._playerRig) {
        this._playerRig.root.visible = false;
        this._playerRig.shadow.visible = false;
      }
      this._updateDustParticles(clampedDt, null, 0);
    }

    // 2. NPCs (prefer live interpolated states from NpcManager; graceful fallback to activeChunks)
    const activeKeys = new Set();

    if (Array.isArray(npcStates)) {
      for (let i = 0; i < npcStates.length; i++) {
        const npc = npcStates[i];
        const npcKey = npc.key || `npc_${i}`;
        activeKeys.add(npcKey);

        const pal = npc.palette || null;
        const palSig = pal ? `${pal.hair || ''}|${pal.top || ''}|${pal.bottom || ''}|${pal.skin || ''}` : '';
        const sig = `${npc.spriteId || 0}:${npc.id || 0}:${palSig}`;

        let rig = this._npcRigs.get(npcKey);
        if (!rig || rig.appearanceSig !== sig) {
          if (rig) this._disposeRig(rig);
          const app = resolveAppearance(false, npc.spriteId || 0, npc.id || 0, pal);
          rig = this._createRig(app, npc.seed || i * 1.3);
          rig.appearanceSig = sig;
          this._npcRigs.set(npcKey, rig);
        }

        rig.root.visible = true;
        rig.shadow.visible = true;
        this._updateBlink(rig, clampedDt);

        charCount++;
        this._poseRig(
          rig,
          npc.x,
          npc.y,
          npc.z,
          npc.y,
          npc.yaw !== undefined ? npc.yaw : facingToYaw(npc.facing),
          npc.walkPhase || 0,
          Boolean(npc.isMoving),
          false,
          npc.seed || i * 1.7,
          13.5
        );
      }
    } else if (Array.isArray(activeChunks)) {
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
          const elevInput =
            npc.elevation_raw === 0 || npc.elevation === 0
              ? 0
              : (npc.elevation_raw ?? npc.elevation ?? 0);
          const nwy = elevationToWorldY(elevInput, chunk, localTx, localTy);

          const npcKey = `${chunk.key}:${npc.id ?? idx}:${idx}`;
          activeKeys.add(npcKey);
          const sig = `${npc.sprite_id || 0}:${npc.id || 0}:`;
          let rig = this._npcRigs.get(npcKey);
          if (!rig || rig.appearanceSig !== sig) {
            if (rig) this._disposeRig(rig);
            const app = resolveAppearance(false, npc.sprite_id || 0, npc.id || 0, npc.palette || null);
            rig = this._createRig(app, (npc.id || 0) * 1.7);
            rig.appearanceSig = sig;
            this._npcRigs.set(npcKey, rig);
          }

          rig.root.visible = true;
          rig.shadow.visible = true;
          this._updateBlink(rig, clampedDt);

          charCount++;
          this._poseRig(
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
    }

    for (const [k, rig] of this._npcRigs.entries()) {
      if (!activeKeys.has(k)) {
        this._disposeRig(rig);
        this._npcRigs.delete(k);
      }
    }

    return charCount;
  }

  dispose() {
    if (this._playerRig) {
      this._disposeRig(this._playerRig);
      this._playerRig = null;
    }
    for (const rig of this._npcRigs.values()) {
      this._disposeRig(rig);
    }
    this._npcRigs.clear();

    if (this._dustMesh) {
      this._rigContainer.remove(this._dustMesh);
      this._dustMesh.geometry.dispose();
      this._dustMesh.material.dispose();
      this._dustMesh = null;
    }

    for (const geo of Object.values(this._geos)) {
      geo?.dispose();
    }
    for (const mat of this._materialCache.values()) {
      mat.dispose();
    }
    this._materialCache.clear();

    for (const pair of this._faceTexCache.values()) {
      pair.open?.dispose();
      pair.blink?.dispose();
    }
    this._faceTexCache.clear();

    this._outlineMat?.dispose();
    this._contactShadowTex?.dispose();
    this._contactShadowMat?.dispose();
    this.group.remove(this._rigContainer);
  }
}
