/**
 * OverworldSpriteSystem — Authentic Pokémon Black/White (Gen 5) Pixel-Art 2.5D Sprites
 *
 * Loads real ROM overworld sprite sheets from:
 *   GET /api/overworld-sprites/<sprite_id>/sheet.png
 * Format: 96x128 RGBA PNG (3 columns [idle, step1, step2] x 4 rows [south, north, west, east], 32x32 each).
 *
 * Features:
 * - THREE.NearestFilter + generateMipmaps = false + SRGBColorSpace for razor-sharp pixels at 1080p/4K
 * - Shared texture & MeshLambertMaterial cache per spriteId (zero duplicate GPU uploads)
 * - Per-entity 4-vertex quad UV updates for independent 4-direction facing & walk cycles
 * - Camera-relative 4-direction mapping (supports Classic DS, Free Orbit, and Top-Down cameras)
 * - Gen 5 tilted 2.5D billboard (~24x24 world units) with subtle elliptical ground contact shadow
 * - Deterministic .dispose() cleanup of all GPU resources
 */

import * as THREE from '../../vendor/three-diorama.js';
import { HALF_CHUNK, TILE_SIZE, GRID_SIZE } from '../streamer.js';
import { elevationToWorldY } from '../physics.js';
import { loadTextureImage } from './loadTextureImage.js';

const SPRITE_WORLD_WIDTH = 20.0;
const SPRITE_WORLD_HEIGHT = 20.0;
const SPRITE_TILT_X = -0.35; // Upright Gen 5 DS billboard tilt matching ~49 deg camera pitch
const UV_EPS = 0.0005;

function resolveSpriteTiltX(cameraPitch) {
  // Keep the feet anchored and the apparent height stable even on a steep staircase.
  return Number.isFinite(cameraPitch) ? -Math.max(0, cameraPitch - 0.4) : SPRITE_TILT_X;
}

// Walk cycle column order: step1 -> idle -> step2 -> idle
const WALK_COLUMNS = [1, 0, 2, 0];

function normalizeAngle(rad) {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function facingToWorldAngle(facing) {
  if (typeof facing === 'number') {
    if (facing === 0) return Math.PI;        // north
    if (facing === 1) return 0;              // south
    if (facing === 2) return -Math.PI * 0.5; // west
    if (facing === 3) return Math.PI * 0.5;  // east
    return 0;
  }
  const f = String(facing || 'south').toLowerCase();
  if (f === 'north') return Math.PI;
  if (f === 'west') return -Math.PI * 0.5;
  if (f === 'east') return Math.PI * 0.5;
  return 0; // south
}

/**
 * Resolve sprite sheet row (0=south, 1=north, 2=west, 3=east) relative to camera yaw.
 */
function resolveRelativeRow(facing, camYaw) {
  const worldAngle = facingToWorldAngle(facing);
  const rel = normalizeAngle(worldAngle - (camYaw || 0));
  const absRel = Math.abs(rel);
  if (absRel <= Math.PI * 0.25) return 0; // facing camera -> south / front
  if (absRel >= Math.PI * 0.75) return 1; // facing away -> north / back
  return rel < 0 ? 2 : 3;                 // left -> west, right -> east
}

/**
 * Create a crisp 96x128 pixel-art fallback sheet (3 cols x 4 rows of 32x32)
 * displayed while the ROM sheet loads or if a sprite ID is unavailable.
 */
function createFallbackSheetTexture(isPlayer = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const cap = isPlayer ? '#dc2626' : '#0284c7';
  const jacket = isPlayer ? '#2563eb' : '#10b981';
  const skin = '#f5cfa8';
  const hair = isPlayer ? '#27272a' : '#451a03';
  const pants = '#1e293b';
  const outline = '#111827';

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      const ox = col * 32;
      const oy = row * 32;
      const legShift = col === 1 ? -1 : (col === 2 ? 1 : 0);
      const bob = col === 0 ? 0 : -1;

      // Outline body
      ctx.fillStyle = outline;
      ctx.fillRect(ox + 10, oy + 5 + bob, 12, 21);

      // Cap / hair
      ctx.fillStyle = cap;
      ctx.fillRect(ox + 11, oy + 6 + bob, 10, 4);
      ctx.fillStyle = hair;
      ctx.fillRect(ox + 11, oy + 10 + bob, 10, 2);

      // Face (hidden on north/back row)
      ctx.fillStyle = row === 1 ? hair : skin;
      ctx.fillRect(ox + 11, oy + 12 + bob, 10, 4);

      if (row === 0) {
        ctx.fillStyle = outline;
        ctx.fillRect(ox + 13, oy + 13 + bob, 2, 2);
        ctx.fillRect(ox + 17, oy + 13 + bob, 2, 2);
      } else if (row === 2) {
        ctx.fillStyle = outline;
        ctx.fillRect(ox + 12, oy + 13 + bob, 2, 2);
      } else if (row === 3) {
        ctx.fillStyle = outline;
        ctx.fillRect(ox + 18, oy + 13 + bob, 2, 2);
      }

      // Jacket
      ctx.fillStyle = jacket;
      ctx.fillRect(ox + 11, oy + 16 + bob, 10, 6);

      // Legs
      ctx.fillStyle = pants;
      ctx.fillRect(ox + 11, oy + 22 + Math.max(0, legShift), 4, 5);
      ctx.fillRect(ox + 17, oy + 22 + Math.max(0, -legShift), 4, 5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.flipY = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Native-pixel contact shadow with two bands of ink.
 */
function createContactShadowTexture() {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = ((x - 7.5) / 7.5) ** 2 + ((y - 7.5) / 5) ** 2;
      if (radius > 1) continue;
      ctx.fillStyle = radius > 0.65 ? '#20253846' : '#20253870';
      ctx.fillRect(x, y, 1, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create a crisp pixel-styled blue water-ring / surfboard shadow texture for surfing.
 */
function createSurfRingTexture() {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = (px - 15.5) / 13.0;
      const dy = (py - 15.5) / 11.0;
      const r2 = dx * dx + dy * dy;
      if (r2 > 1.0) continue;

      if (r2 >= 0.74) {
        ctx.fillStyle = ((px + py) & 1) === 0 ? 'rgba(186, 242, 255, 0.92)' : 'rgba(110, 212, 255, 0.85)';
      } else if (r2 >= 0.30) {
        ctx.fillStyle = 'rgba(37, 137, 245, 0.85)';
      } else {
        ctx.fillStyle = 'rgba(18, 58, 138, 0.88)';
      }
      ctx.fillRect(px, py, 1, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create a 4-vertex billboard quad with bottom-center pivot at (0, 0, 0)
 * and upward-facing normals (0, 1, 0) so Time-of-Day lighting matches the ground evenly.
 */
function createSpriteQuadGeometry() {
  const geo = new THREE.PlaneGeometry(SPRITE_WORLD_WIDTH, SPRITE_WORLD_HEIGHT);
  geo.translate(0, SPRITE_WORLD_HEIGHT * 0.5, 0);

  const normalAttr = geo.getAttribute('normal');
  for (let i = 0; i < normalAttr.count; i++) {
    normalAttr.setXYZ(i, 0, 1, 0);
  }
  normalAttr.needsUpdate = true;
  return geo;
}

/**
 * Update quad UV buffer for a specific sheet cell (col: 0..2, row: 0..3).
 * With flipY = true:
 *   row 0 (South) -> v in [0.75, 1.00]
 *   row 1 (North) -> v in [0.50, 0.75]
 *   row 2 (West)  -> v in [0.25, 0.50]
 *   row 3 (East)  -> v in [0.00, 0.25]
 */
function setQuadCellUV(geometry, col, row) {
  const c = Math.max(0, Math.min(2, col | 0));
  const r = Math.max(0, Math.min(3, row | 0));

  const u0 = c / 3.0 + UV_EPS;
  const u1 = (c + 1) / 3.0 - UV_EPS;
  const v0 = (3 - r) * 0.25 + UV_EPS;
  const v1 = v0 + 0.25 - UV_EPS * 2.0;

  const uv = geometry.getAttribute('uv');
  // Three.js PlaneGeometry vertex order: 0=top-left, 1=top-right, 2=bottom-left, 3=bottom-right
  uv.setXY(0, u0, v1);
  uv.setXY(1, u1, v1);
  uv.setXY(2, u0, v0);
  uv.setXY(3, u1, v0);
  uv.needsUpdate = true;
}

export class OverworldSpriteSystem {
  /**
   * @param {THREE.Group} parentGroup
   */
  constructor(parentGroup) {
    this.parentGroup = parentGroup;
    this.group = new THREE.Group();
    this.group.name = 'OverworldSpriteSystem';
    if (this.parentGroup) {
      this.parentGroup.add(this.group);
    }

    this.playerSpriteId = 0;
    this._elapsed = 0.0;
    this._tintColor = new THREE.Color(0xffffff);

    // Fallback textures
    this._playerFallbackTex = createFallbackSheetTexture(true);
    this._npcFallbackTex = createFallbackSheetTexture(false);

    // Shared circular ground contact shadow resources
    this._shadowTex = createContactShadowTexture();
    this._shadowGeo = new THREE.PlaneGeometry(12.0, 12.0);
    this._shadowGeo.rotateX(-Math.PI * 0.5);
    this._shadowMat = new THREE.MeshBasicMaterial({
      map: this._shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.78,
      fog: false,
    });

    // Shared pixel-styled surf water-ring resources
    this._surfTex = createSurfRingTexture();
    this._surfGeo = new THREE.PlaneGeometry(18.0, 18.0);
    this._surfGeo.rotateX(-Math.PI * 0.5);
    this._surfMat = new THREE.MeshBasicMaterial({
      map: this._surfTex,
      transparent: true,
      alphaTest: 0.1,
      depthWrite: false,
      fog: false,
    });

    // Shared NPC walk sheets, and independent player walk/run sheets.
    // value: { spriteId, texture, material, ready, failed }
    this._sheetCache = new Map();

    // Active entity visuals
    this._playerEntity = null;
    this._npcEntities = new Map(); // key -> entity record
    this._seenNpcKeys = new Set();
  }

  setVisible(visible) {
    this.group.visible = Boolean(visible);
  }

  setTintColor(colorOrHex) {
    if (colorOrHex && colorOrHex.isColor) {
      this._tintColor.copy(colorOrHex);
    } else if (typeof colorOrHex === 'number') {
      this._tintColor.setHex(colorOrHex);
    } else {
      this._tintColor.setHex(0xffffff);
    }
    for (const rec of this._sheetCache.values()) {
      if (rec.material) {
        rec.material.color.copy(this._tintColor);
      }
    }
  }

  setPlayerSpriteId(spriteId) {
    const id = Number.isFinite(Number(spriteId)) ? Math.max(0, Math.floor(Number(spriteId))) : 0;
    if (this.playerSpriteId === id) return;
    this.playerSpriteId = id;
    if (this._playerEntity) {
      const sheet = this._getOrLoadSheet(id, true);
      this._playerEntity.spriteId = id;
      this._playerEntity.mesh.material = sheet.material;
    }
  }

  _getOrLoadSheet(spriteId, isPlayer = false, running = false) {
    const id = Number.isFinite(Number(spriteId)) ? Math.max(0, Math.floor(Number(spriteId))) : 0;
    const cacheKey = `${isPlayer ? 'p' : 'n'}:${id}${running ? ':run' : ''}`;
    let rec = this._sheetCache.get(cacheKey);
    if (rec) return rec;

    const fallbackTex = isPlayer ? this._playerFallbackTex : this._npcFallbackTex;
    const material = new THREE.MeshBasicMaterial({
      map: fallbackTex,
      color: this._tintColor.clone(),
      transparent: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
      fog: false,
    });

    rec = {
      key: cacheKey,
      spriteId: id,
      texture: null,
      material,
      ready: false,
      failed: false,
    };
    this._sheetCache.set(cacheKey, rec);

    const url = `/api/overworld-sprites/${id}/sheet.png${running ? '?running=1' : ''}`;
    rec.cancelLoad = loadTextureImage(url, {
      onLoad: (img) => {
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        rec.texture = tex;
        rec.ready = true;
        rec.material.map = tex;
        rec.material.needsUpdate = true;
      },
      onError: () => { rec.failed = true; },
    });

    return rec;
  }

  _createEntity(spriteId, isPlayer = false) {
    const sheet = this._getOrLoadSheet(spriteId, isPlayer);
    const root = new THREE.Group();

    const geo = createSpriteQuadGeometry();
    setQuadCellUV(geo, 0, 0);

    const mesh = new THREE.Mesh(geo, sheet.material);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.x = SPRITE_TILT_X;
    mesh.renderOrder = 3;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    root.add(mesh);

    const shadow = new THREE.Mesh(this._shadowGeo, this._shadowMat);
    shadow.position.y = 0.2;
    shadow.renderOrder = 1;
    root.add(shadow);

    const surfRing = new THREE.Mesh(this._surfGeo, this._surfMat);
    surfRing.position.y = 0.22;
    surfRing.renderOrder = 2;
    surfRing.visible = false;
    root.add(surfRing);

    this.group.add(root);

    return {
      root,
      mesh,
      shadow,
      surfRing,
      geometry: geo,
      spriteId,
      isPlayer,
      lastCol: 0,
      lastRow: 0,
      animPhase: 0,
    };
  }

  _disposeEntity(entity) {
    if (!entity) return;
    this.group.remove(entity.root);
    entity.geometry?.dispose();
  }

  _updateEntityVisual(
    entity,
    dt,
    x,
    y,
    z,
    jumpHeight,
    facing,
    isMoving,
    isRunning,
    walkPhase,
    camYaw,
    tiltX = SPRITE_TILT_X,
    stepProgress = undefined,
    stepParity = undefined,
    isSurfing = false
  ) {
    const groundY = y || 0;
    const jh = jumpHeight || 0;

    entity.root.position.set(x || 0, groundY, z || 0);
    entity.mesh.rotation.y = camYaw || 0;
    entity.mesh.rotation.x = tiltX;

    if (isSurfing) {
      const bob = Math.sin(this._elapsed * 5.0) * 1.2;
      entity.mesh.position.y = jh + bob;
      entity.shadow.visible = false;
      entity.surfRing.visible = true;
      const ringScale = 1.0 + Math.sin(this._elapsed * 5.0) * 0.06;
      entity.surfRing.scale.set(ringScale, 1.0, ringScale);
    } else {
      entity.mesh.position.y = jh;
      entity.shadow.visible = true;
      entity.surfRing.visible = false;
      const shadowScale = Math.max(0.55, 1.0 - jh * 0.025);
      entity.shadow.scale.set(shadowScale, 1.0, shadowScale);
    }

    const row = resolveRelativeRow(facing, camYaw);
    let col = 0;

    if (isMoving) {
      if (typeof stepProgress === 'number' && Number.isFinite(stepProgress)) {
        if (stepProgress > 0.12 && stepProgress < 0.88) {
          col = (stepParity === 0 || stepParity === undefined) ? 1 : 2;
        } else {
          col = 0;
        }
      } else if (typeof walkPhase === 'number' && Number.isFinite(walkPhase) && walkPhase > 0) {
        const rate = isRunning ? 2.4 : 1.75;
        const stepIdx = Math.floor(walkPhase * rate) & 3;
        col = WALK_COLUMNS[stepIdx];
      } else {
        entity.animPhase += dt * (isRunning ? 10.5 : 6.8);
        col = WALK_COLUMNS[Math.floor(entity.animPhase) & 3];
      }
    } else {
      entity.animPhase = 0;
      col = 0;
    }

    if (col !== entity.lastCol || row !== entity.lastRow) {
      setQuadCellUV(entity.geometry, col, row);
      entity.lastCol = col;
      entity.lastRow = row;
    }
  }

  /**
   * Update player and all active NPC pixel-art sprites.
   *
   * @param {number} dt
   * @param {object|null} playerState
   * @param {Array<object>|null} npcStates
   * @param {Array<object>} activeChunks
   * @param {number} camYaw
   * @param {number} cameraPitch
   * @returns {number} total sprites rendered
   */
  update(dt, playerState, npcStates, activeChunks, camYaw = 0, cameraPitch = 0.86) {
    if (!this.group.visible) return 0;

    this._elapsed += dt;
    const tiltX = resolveSpriteTiltX(cameraPitch);
    let count = 0;

    // 1. Update Player
    if (playerState) {
      if (!this._playerEntity) {
        this._playerEntity = this._createEntity(this.playerSpriteId, true);
      }
      const running = playerState.isMoving && playerState.isRunning && !playerState.isSurfing && !playerState.isJumping;
      const sheet = this._getOrLoadSheet(this.playerSpriteId, true, running);
      this._playerEntity.mesh.material = sheet.ready ? sheet.material : this._getOrLoadSheet(this.playerSpriteId, true).material;
      this._playerEntity.root.visible = true;
      this._updateEntityVisual(
        this._playerEntity,
        dt,
        playerState.x,
        playerState.y,
        playerState.z,
        playerState.jumpHeight || 0,
        playerState.facing || 'south',
        Boolean(playerState.isMoving),
        Boolean(playerState.isRunning),
        playerState.walkPhase || 0,
        camYaw,
        tiltX,
        playerState.stepProgress,
        playerState.stepParity,
        Boolean(playerState.isSurfing)
      );
      count++;
    } else if (this._playerEntity) {
      this._playerEntity.root.visible = false;
    }

    // 2. Update NPCs (prefer live NpcManager render states; fallback to raw chunk events)
    this._seenNpcKeys.clear();

    if (Array.isArray(npcStates) && npcStates.length > 0) {
      for (const npc of npcStates) {
        const key = String(npc.key ?? `npc:${npc.id ?? count}`);
        const sid = npc.spriteId ?? npc.sprite_id ?? 1;
        this._seenNpcKeys.add(key);

        let ent = this._npcEntities.get(key);
        if (!ent) {
          ent = this._createEntity(sid, false);
          this._npcEntities.set(key, ent);
        } else if (ent.spriteId !== sid) {
          const sheet = this._getOrLoadSheet(sid, false);
          ent.spriteId = sid;
          ent.mesh.material = sheet.material;
        }

        this._updateEntityVisual(
          ent,
          dt,
          npc.x,
          npc.y,
          npc.z,
          0,
          npc.facing || 'south',
          Boolean(npc.isMoving),
          false,
          npc.walkPhase || 0,
          camYaw,
          tiltX,
          npc.stepProgress,
          npc.stepParity,
          Boolean(npc.isSurfing)
        );
        count++;
      }
    } else if (Array.isArray(activeChunks)) {
      for (const chunk of activeChunks) {
        const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
        for (let i = 0; i < npcs.length; i++) {
          const npc = npcs[i];
          if (!chunk.isInterior && npc.matrix_x !== undefined && (npc.matrix_x !== chunk.mx || npc.matrix_y !== chunk.my)) {
            continue;
          }
          const key = `${chunk.key}:${npc.id ?? i}`;
          const sid = npc.sprite_id ?? npc.spriteId ?? 1;
          this._seenNpcKeys.add(key);

          const localTx = npc.local_x !== undefined ? npc.local_x : ((npc.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
          const localTy = npc.local_y !== undefined ? npc.local_y : ((npc.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
          const nwx = chunk.worldX - HALF_CHUNK + (localTx + 0.5) * TILE_SIZE;
          const nwz = chunk.worldZ - HALF_CHUNK + (localTy + 0.5) * TILE_SIZE;
          const elevInput =
            npc.elevation_raw === 0 || npc.elevation === 0
              ? 0
              : (npc.elevation_raw ?? npc.elevation ?? 0);
          const nwy = elevationToWorldY(elevInput, chunk, localTx, localTy);

          let ent = this._npcEntities.get(key);
          if (!ent) {
            ent = this._createEntity(sid, false);
            this._npcEntities.set(key, ent);
          } else if (ent.spriteId !== sid) {
            const sheet = this._getOrLoadSheet(sid, false);
            ent.spriteId = sid;
            ent.mesh.material = sheet.material;
          }

          this._updateEntityVisual(
            ent,
            dt,
            nwx,
            nwy,
            nwz,
            0,
            npc.facing ?? npc.direction ?? 'south',
            false,
            false,
            0,
            camYaw,
            tiltX
          );
          count++;
        }
      }
    }

    // 3. Evict NPCs that are no longer active
    for (const [key, ent] of this._npcEntities.entries()) {
      if (!this._seenNpcKeys.has(key)) {
        this._disposeEntity(ent);
        this._npcEntities.delete(key);
      }
    }

    return count;
  }

  getLoadedSheetCount() {
    let n = 0;
    for (const rec of this._sheetCache.values()) {
      if (rec.ready) n++;
    }
    return n;
  }

  dispose() {
    if (this._playerEntity) {
      this._disposeEntity(this._playerEntity);
      this._playerEntity = null;
    }
    for (const ent of this._npcEntities.values()) {
      this._disposeEntity(ent);
    }
    this._npcEntities.clear();
    this._seenNpcKeys.clear();

    for (const rec of this._sheetCache.values()) {
      rec.cancelLoad();
      rec.texture?.dispose();
      rec.material?.dispose();
    }
    this._sheetCache.clear();

    this._playerFallbackTex?.dispose();
    this._npcFallbackTex?.dispose();
    this._shadowGeo?.dispose();
    this._shadowMat?.dispose();
    this._shadowTex?.dispose();
    this._surfGeo?.dispose();
    this._surfMat?.dispose();
    this._surfTex?.dispose();

    if (this.parentGroup) {
      this.parentGroup.remove(this.group);
    }
  }
}
