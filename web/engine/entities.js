/**
 * entities.js — Gen 5 Live NPC Simulation (NpcManager)
 *
 * Features:
 * - Syncs live NPCs across active chunks in WorldStreamer
 * - Unified elevationToWorldY(elev, chunk, tx, ty) querying chunk.tileGrid when elev === 0
 * - Authentic Gen 5 movement_type behaviors (0x00/0x01 idle_alive, 0x02 turn, 0x03 wander, 0x04 N-S, 0x05 E-W)
 * - 3D Elevation-Band Collision ("mx:my:tx:ty:elevBand" + |yA - yB| < 12.0)
 * - Anti-Softlock yielding (> 1.2s player block -> yielding = true for 1.5s)
 * - Facing NPC Spanish dialogue interaction (zone_dialogues + curated fallback)
 * - Prev/Curr state snapshots + getRenderStates(alpha) for smooth 60-165 FPS rendering
 */

import { CHUNK_SIZE, HALF_CHUNK, TILE_SIZE, GRID_SIZE } from './streamer.js';
import { elevationToWorldY, isWaterTile } from './physics.js';

const DIR_DELTAS = {
  north: { dx: 0, dy: -1 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
  east: { dx: 1, dy: 0 },
};

const CARDINALS = ['north', 'south', 'west', 'east'];

const FALLBACK_OUTDOOR_DIALOGUES = [
  (zone) => `¡Qué agradable brisa corre hoy por ${zone}! Los Pokémon salvajes están muy activos.`,
  () => 'Si mantienes pulsado Shift mientras caminas, correrás mucho más rápido con tus Deportivas.',
  () => 'Al caer el sol, las farolas y ventanas iluminan todos los rincones de Teselia.',
  (zone) => `Dicen que los entrenadores más atentos descubren caminos secretos explorando ${zone}.`,
  () => 'Pulsa Tab cuando quieras consultar el mapa de Teselia.',
  () => '¡Cuidado si te adentras en la hierba alta sin haber curado antes a tu equipo!',
];

const FALLBACK_INTERIOR_DIALOGUES = [
  () => '¡Bienvenido! Ponte cómodo, aquí dentro se está muy tranquilo.',
  () => 'Siempre es un placer charlar con viajeros que recorren cada ciudad de Teselia.',
  () => 'Si necesitas volver al exterior en cualquier momento, solo acércate a la salida o usa Tab.',
  () => 'Me encanta cómo entra la luz cálida en esta habitación. ¡Buena suerte en tu aventura!',
];

export function getElevBand(worldY) {
  return Math.round((worldY || 0) / 12.0);
}

export function normalizeFacing(facing) {
  if (typeof facing === 'number') {
    if (facing === 0) return 'north';
    if (facing === 1) return 'south';
    if (facing === 2) return 'west';
    if (facing === 3) return 'east';
    return 'south';
  }
  if (typeof facing === 'string') {
    const f = facing.toLowerCase();
    if (f === 'north' || f === 'south' || f === 'west' || f === 'east') return f;
  }
  return 'south';
}

export function facingToYaw(facing) {
  const f = normalizeFacing(facing);
  if (f === 'north') return Math.PI;
  if (f === 'east') return Math.PI * 0.5;
  if (f === 'west') return -Math.PI * 0.5;
  return 0;
}

export function oppositeFacing(facing) {
  const f = normalizeFacing(facing);
  if (f === 'north') return 'south';
  if (f === 'south') return 'north';
  if (f === 'east') return 'west';
  return 'east';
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

function tileToWorldCenter(mx, my, tx, ty) {
  return {
    x: mx * CHUNK_SIZE - HALF_CHUNK + (tx + 0.5) * TILE_SIZE,
    z: my * CHUNK_SIZE - HALF_CHUNK + (ty + 0.5) * TILE_SIZE,
  };
}

function offsetTile(mx, my, tx, ty, dx, dy, out = null) {
  let nmx = mx;
  let nmy = my;
  let ntx = tx + dx;
  let nty = ty + dy;

  while (ntx < 0) {
    ntx += GRID_SIZE;
    nmx -= 1;
  }
  while (ntx >= GRID_SIZE) {
    ntx -= GRID_SIZE;
    nmx += 1;
  }
  while (nty < 0) {
    nty += GRID_SIZE;
    nmy -= 1;
  }
  while (nty >= GRID_SIZE) {
    nty -= GRID_SIZE;
    nmy += 1;
  }

  const target = out || { mx: 0, my: 0, tileX: 0, tileY: 0 };
  target.mx = nmx;
  target.my = nmy;
  target.tileX = ntx;
  target.tileY = nty;
  return target;
}

function isDoorBehavior(beh) {
  return beh >= 0x60 && beh <= 0x6f;
}

function isLedgeBehavior(beh) {
  return (
    (beh >= 0x38 && beh <= 0x3b) ||
    (beh >= 0x44 && beh <= 0x47) ||
    (beh >= 0x72 && beh <= 0x75)
  );
}

function isWaterBehavior(beh) {
  return beh === 0x3d || beh === 0x3f || beh === 0x43 || (beh >= 0x94 && beh <= 0x97);
}

function resolveNpcElevInput(rawNpc) {
  if (!rawNpc) return 0;
  if (rawNpc.elevation_raw === 0 || rawNpc.elevation === 0) return 0;
  if (rawNpc.elevation_raw !== undefined && rawNpc.elevation_raw !== null) {
    return rawNpc.elevation_raw;
  }
  if (rawNpc.elevation !== undefined && rawNpc.elevation !== null) {
    return rawNpc.elevation;
  }
  return 0;
}

function sanitizeDialogueLine(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\{CMD:[^}]+\}/g, '')
    .replace(/[\f\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function seededRand(seed) {
  let x = (seed | 0) ^ 0x6d2b79f5;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}

export class NpcManager {
  /**
   * @param {import('./streamer.js').WorldStreamer} streamer
   */
  constructor(streamer) {
    this.streamer = streamer;
    this.npcs = new Map(); // npcKey -> live npc sim record
    this._syncedChunks = new Map();
    this._occupancy = new Map(); // "mx:my:tx:ty:elevBand" -> NpcRecord[]
    this._bucketPool = [];
    this._activeBuckets = [];
    this._renderStates = [];
    this._stepScratch = { mx: 0, my: 0, tileX: 0, tileY: 0 };
    this._aheadScratch = { mx: 0, my: 0, tileX: 0, tileY: 0 };
    this._rngState = 0x12345678;
  }

  _rand() {
    let x = this._rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this._rngState = x;
    return (x >>> 0) / 4294967296;
  }

  _randRange(min, max) {
    return min + (max - min) * this._rand();
  }

  clear() {
    this.npcs.clear();
    this._syncedChunks.clear();
    this._clearOccupancy();
    this._renderStates.length = 0;
  }

  getNpcCount() {
    return this.npcs.size;
  }

  /**
   * Synchronize live NPC entities with the currently loaded active chunks.
   *
   * @param {Array<object>} activeChunks
   */
  syncChunks(activeChunks = []) {
    const activeKeys = new Set();

    for (const chunk of activeChunks) {
      if (!chunk?.ready) continue;
      activeKeys.add(chunk.key);

      const previous = this._syncedChunks.get(chunk.key);
      if (previous === chunk) continue;
      if (previous) this._removeNpcsForChunkKey(chunk.key);
      this._syncedChunks.set(chunk.key, chunk);

      const rawNpcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (let idx = 0; idx < rawNpcs.length; idx++) {
        const raw = rawNpcs[idx];
        if (!raw) continue;
        if (
          !chunk.isInterior &&
          raw.matrix_x !== undefined &&
          (raw.matrix_x !== chunk.mx || raw.matrix_y !== chunk.my)
        ) {
          continue;
        }

        const localTx =
          raw.local_x !== undefined
            ? raw.local_x
            : ((Number(raw.x) || 0) % GRID_SIZE + GRID_SIZE) % GRID_SIZE;
        const localTy =
          raw.local_y !== undefined
            ? raw.local_y
            : ((Number(raw.y) || 0) % GRID_SIZE + GRID_SIZE) % GRID_SIZE;

        const key = `${chunk.key}:${raw.id ?? idx}:${idx}`;
        const worldPos = tileToWorldCenter(chunk.mx, chunk.my, localTx, localTy);
        const elevInput = resolveNpcElevInput(raw);
        const worldY = elevationToWorldY(elevInput, chunk, localTx, localTy);

        const facing = normalizeFacing(raw.facing ?? raw.direction);
        const yaw = facingToYaw(facing);
        const movementType = Number(raw.movement_type ?? raw.move_type ?? 0) | 0;
        const xLeash = typeof raw.x_leash === 'number' && raw.x_leash > 0 ? Math.min(8, Math.floor(raw.x_leash)) : 2;
        const yLeash = typeof raw.y_leash === 'number' && raw.y_leash > 0 ? Math.min(8, Math.floor(raw.y_leash)) : 2;

        const seed = seededRand(((raw.id ?? idx) + 1) * 73856093 ^ (localTx * 19349663) ^ (localTy * 83492791));
        const idleDelay =
          movementType === 0x02
            ? 2.0 + seed * 2.5
            : movementType === 0x04 || movementType === 0x05
            ? 0.35 + seed * 0.65
            : 1.0 + seed * 2.2;

        const rec = {
          key,
          chunkKey: chunk.key,
          chunkId: chunk.chunkId,
          raw,
          id: raw.id ?? idx,
          spriteId: raw.sprite_id ?? raw.overworld_id ?? 0,
          scriptId: raw.script_id ?? 0,
          palette: raw.palette || null,
          movementType,
          xLeash,
          yLeash,

          originMx: chunk.mx,
          originMy: chunk.my,
          originTx: localTx,
          originTy: localTy,
          originGlobalX: chunk.mx * GRID_SIZE + localTx,
          originGlobalY: chunk.my * GRID_SIZE + localTy,
          originFacing: facing,

          mx: chunk.mx,
          my: chunk.my,
          tx: localTx,
          ty: localTy,
          elevInput,

          prevX: worldPos.x,
          prevY: worldY,
          prevZ: worldPos.z,
          prevYaw: yaw,
          prevWalkPhase: 0,
          prevStepProgress: 0,

          currX: worldPos.x,
          currY: worldY,
          currZ: worldPos.z,
          currYaw: yaw,
          currWalkPhase: 0,
          currStepProgress: 0,

          stepCount: 0,
          stepParity: 0,

          facing,
          targetYaw: yaw,

          isMoving: false,
          moveT: 0,
          moveDuration: 0.29,
          startX: worldPos.x,
          startY: worldY,
          startZ: worldPos.z,
          targetX: worldPos.x,
          targetY: worldY,
          targetZ: worldPos.z,
          targetMx: chunk.mx,
          targetMy: chunk.my,
          targetTx: localTx,
          targetTy: localTy,

          actionTimer: idleDelay,
          dialoguePauseTimer: 0,
          dialogueCursor: 0,
          blockedTime: 0,
          blockedDir: null,
          yielding: false,
          yieldTimer: 0,
          seed: seed * 10.0,
        };

        this.npcs.set(key, rec);
      }
    }

    // Evict NPCs whose chunks left the active window
    for (const chunkKey of this._syncedChunks.keys()) {
      if (!activeKeys.has(chunkKey)) {
        this._removeNpcsForChunkKey(chunkKey);
        this._syncedChunks.delete(chunkKey);
      }
    }

    this._rebuildOccupancy();
  }

  _removeNpcsForChunkKey(chunkKey) {
    for (const [npcKey, npc] of this.npcs.entries()) {
      if (npc.chunkKey === chunkKey) {
        this.npcs.delete(npcKey);
      }
    }
  }

  _clearOccupancy() {
    for (let i = 0; i < this._activeBuckets.length; i++) {
      const b = this._activeBuckets[i];
      b.length = 0;
      this._bucketPool.push(b);
    }
    this._activeBuckets.length = 0;
    this._occupancy.clear();
  }

  _addToOccupancy(mx, my, tx, ty, worldY, npc) {
    const band = getElevBand(worldY);
    const key = `${mx}:${my}:${tx}:${ty}:${band}`;
    let bucket = this._occupancy.get(key);
    if (!bucket) {
      bucket = this._bucketPool.length > 0 ? this._bucketPool.pop() : [];
      this._occupancy.set(key, bucket);
      this._activeBuckets.push(bucket);
    }
    bucket.push(npc);
  }

  _rebuildOccupancy() {
    this._clearOccupancy();
    for (const npc of this.npcs.values()) {
      if (npc.yielding) continue;
      this._addToOccupancy(npc.mx, npc.my, npc.tx, npc.ty, npc.currY, npc);
      if (npc.isMoving) {
        this._addToOccupancy(npc.targetMx, npc.targetMy, npc.targetTx, npc.targetTy, npc.targetY, npc);
      }
    }
  }

  /**
   * 3D Elevation-Band Collision Check.
   * Checks key "${mx}:${my}:${tx}:${ty}:${elevBand}" (and adjacent +/-1 bands for ramp boundary cases)
   * AND requires Math.abs(npc.currY - playerWorldY) < 12.0 so bridges/overpasses never cause phantom blocks.
   *
   * @param {number} mx
   * @param {number} my
   * @param {number} tx
   * @param {number} ty
   * @param {number} playerWorldY
   * @param {string|null} [ignoreKey=null]
   * @returns {boolean}
   */
  isOccupiedByNpc(mx, my, tx, ty, playerWorldY = 0, ignoreKey = null) {
    const baseBand = getElevBand(playerWorldY);
    for (let b = baseBand - 1; b <= baseBand + 1; b++) {
      const key = `${mx}:${my}:${tx}:${ty}:${b}`;
      const bucket = this._occupancy.get(key);
      if (!bucket || bucket.length === 0) continue;
      for (let i = 0; i < bucket.length; i++) {
        const npc = bucket[i];
        if (npc.yielding || npc.key === ignoreKey) continue;
        const npcY = npc.isMoving ? npc.targetY : npc.currY;
        if (Math.abs(npcY - playerWorldY) < 12.0 || Math.abs(npc.currY - playerWorldY) < 12.0) {
          return true;
        }
      }
    }
    return false;
  }

  clearDoorway(mx, my, tx, ty, worldY, moveDir, playerState) {
    const npc = this._findNpcAtTile(mx, my, tx, ty, worldY, getElevBand(worldY));
    if (!npc || npc.isMoving || npc.dialoguePauseTimer > 0) return;

    const sidesteps = DIR_DELTAS[moveDir].dx === 0 ? ['west', 'east'] : ['north', 'south'];
    for (const side of sidesteps) {
      if (this._tryStartNpcStep(npc, side, 0, playerState)) return;
    }
  }

  _isTileWalkableForNpc(mx, my, tx, ty, currentY) {
    const cell = this.streamer.getMatrixCell(mx, my);
    if (!cell || cell.chunk_id === null || cell.chunk_id === undefined) {
      return { walkable: false, targetY: currentY };
    }

    const ch = this.streamer.getChunkAtMatrix(mx, my);
    if (!ch || !ch.ready) {
      return { walkable: false, targetY: currentY };
    }

    const tile = this.streamer.getTileAt(mx, my, tx, ty);
    if (!tile) {
      const noGrid = !ch.data || !ch.data.tiles || ch.data.tiles.length === 0;
      return { walkable: noGrid, targetY: currentY };
    }

    const beh = tile.behavior || 0;
    if (isDoorBehavior(beh) || isLedgeBehavior(beh) || isWaterTile(tile) || isWaterBehavior(beh)) {
      return { walkable: false, targetY: currentY };
    }

    if (!tile.walkable || ((tile.collision || 0) & 1) !== 0) {
      return { walkable: false, targetY: currentY };
    }

    const targetY = elevationToWorldY(tile.elevation, ch, tx, ty);
    // Keep NPCs from walking off steep cliffs/overpass drops (> 16 world units in 1 tile)
    if (Math.abs(targetY - currentY) > 16.0) {
      return { walkable: false, targetY };
    }

    return { walkable: true, targetY };
  }

  _isBlockedByPlayer(mx, my, tx, ty, targetY, playerState) {
    if (!playerState) return false;
    const py = playerState.y || 0;
    if (Math.abs(py - targetY) >= 12.0) return false;
    return (
      playerState.mx === mx &&
      playerState.my === my &&
      playerState.tileX === tx &&
      playerState.tileY === ty
    );
  }

  _tryStartNpcStep(npc, dir, fixedDt, playerState) {
    const delta = DIR_DELTAS[dir];
    if (!delta) return false;

    const next = offsetTile(npc.mx, npc.my, npc.tx, npc.ty, delta.dx, delta.dy, this._stepScratch);
    const nextGlobalX = next.mx * GRID_SIZE + next.tileX;
    const nextGlobalY = next.my * GRID_SIZE + next.tileY;

    // Enforce leash bounds around origin
    if (
      Math.abs(nextGlobalX - npc.originGlobalX) > npc.xLeash ||
      Math.abs(nextGlobalY - npc.originGlobalY) > npc.yLeash
    ) {
      return false;
    }

    const tileCheck = this._isTileWalkableForNpc(next.mx, next.my, next.tileX, next.tileY, npc.currY);
    if (!tileCheck.walkable) {
      return false;
    }

    const destChunk = this.streamer.getChunkAtMatrix(next.mx, next.my);
    const destTile = this.streamer.getTileAt(next.mx, next.my, next.tileX, next.tileY);
    const targetY =
      destTile && typeof destTile.ground_y === 'number' && Number.isFinite(destTile.ground_y)
        ? destTile.ground_y
        : npc.elevInput === 0
        ? elevationToWorldY(0, destChunk, next.tileX, next.tileY)
        : npc.currY;

    // 3D occupancy check against other NPCs (unless yielding)
    if (!npc.yielding && this.isOccupiedByNpc(next.mx, next.my, next.tileX, next.tileY, targetY, npc.key)) {
      return false;
    }

    // Check player collision + Anti-Softlock timer
    const playerBlocked = !npc.yielding && this._isBlockedByPlayer(next.mx, next.my, next.tileX, next.tileY, targetY, playerState);
    if (playerBlocked) {
      npc.blockedTime += fixedDt;
      npc.blockedDir = dir;
      if (npc.blockedTime > 1.2) {
        npc.yielding = true;
        npc.yieldTimer = 1.5;
        npc.blockedTime = 0;
        npc.blockedDir = null;
      } else {
        // Turn to face direction while politely waiting
        npc.facing = dir;
        npc.targetYaw = facingToYaw(dir);
        return false;
      }
    } else {
      npc.blockedTime = 0;
      npc.blockedDir = null;
    }

    const targetWorld = tileToWorldCenter(next.mx, next.my, next.tileX, next.tileY);
    npc.facing = dir;
    npc.targetYaw = facingToYaw(dir);
    npc.isMoving = true;
    npc.moveT = 0;
    npc.currStepProgress = 0;
    npc.startX = npc.currX;
    npc.startY = npc.currY;
    npc.startZ = npc.currZ;
    npc.targetX = targetWorld.x;
    npc.targetY = targetY;
    npc.targetZ = targetWorld.z;
    npc.targetMx = next.mx;
    npc.targetMy = next.my;
    npc.targetTx = next.tileX;
    npc.targetTy = next.tileY;
    return true;
  }

  /**
   * Step all NPCs by one deterministic fixedDt (60Hz).
   *
   * @param {number} fixedDt
   * @param {object|null} playerState
   * @param {object} [options]
   */
  update(fixedDt, playerState = null, options = {}) {
    const paused = Boolean(options && options.paused);
    const activeChunks = this.streamer ? this.streamer.getActiveChunks() : [];
    if (activeChunks.length > 0 || this.npcs.size > 0) {
      this.syncChunks(activeChunks);
    }

    for (const npc of this.npcs.values()) {
      // Snapshot prevState for visual interpolation
      npc.prevX = npc.currX;
      npc.prevY = npc.currY;
      npc.prevZ = npc.currZ;
      npc.prevYaw = npc.currYaw;
      npc.prevWalkPhase = npc.currWalkPhase;
      npc.prevStepProgress = npc.currStepProgress;

      // Update anti-softlock yield timer
      if (npc.yielding) {
        npc.yieldTimer -= fixedDt;
        if (npc.yieldTimer <= 0) {
          npc.yielding = false;
          npc.yieldTimer = 0;
        }
      }

      if (npc.dialoguePauseTimer > 0) {
        npc.dialoguePauseTimer = Math.max(0, npc.dialoguePauseTimer - fixedDt);
      }

      // Smoothly rotate visual yaw toward targetYaw even while talking/paused
      npc.currYaw = lerpAngle(npc.currYaw, npc.targetYaw, 1.0 - Math.exp(-fixedDt * 14.0));

      // Advance active tile-to-tile movement
      if (npc.isMoving) {
        npc.moveT += fixedDt / npc.moveDuration;
        const t = npc.moveT >= 1.0 ? 1.0 : npc.moveT;

        npc.currX = lerp(npc.startX, npc.targetX, t);
        npc.currY = lerp(npc.startY, npc.targetY, t);
        npc.currZ = lerp(npc.startZ, npc.targetZ, t);
        npc.currStepProgress = t;
        npc.currWalkPhase = Math.max(0.01, (npc.stepCount * 2 + Math.min(0.999, t) * 2) / 1.75);

        if (npc.moveT >= 1.0) {
          npc.mx = npc.targetMx;
          npc.my = npc.targetMy;
          npc.tx = npc.targetTx;
          npc.ty = npc.targetTy;
          npc.currX = npc.targetX;
          npc.currY = npc.targetY;
          npc.currZ = npc.targetZ;
          npc.isMoving = false;
          npc.moveT = 0;
          npc.currStepProgress = 0;
          npc.stepCount = (npc.stepCount || 0) + 1;
          npc.stepParity = npc.stepCount & 1;

          if (npc.movementType === 0x04 || npc.movementType === 0x05) {
            npc.actionTimer = this._randRange(0.08, 0.22);
          } else {
            npc.actionTimer = this._randRange(1.2, 3.2);
          }
        }
        continue;
      }

      npc.currStepProgress = 0;

      if (paused || npc.dialoguePauseTimer > 0) {
        continue;
      }

      const mt = npc.movementType;

      if (mt === 0x02) {
        // Periodic random facing turns (2.0-4.5s)
        npc.actionTimer -= fixedDt;
        if (npc.actionTimer <= 0) {
          npc.actionTimer = this._randRange(2.0, 4.5);
          const nextDir = CARDINALS[Math.floor(this._rand() * 4) % 4];
          npc.facing = nextDir;
          npc.targetYaw = facingToYaw(nextDir);
        }
      } else if (mt === 0x03) {
        // Gentle random wandering within [originX +/- x_leash, originY +/- y_leash]
        npc.actionTimer -= fixedDt;
        if (npc.actionTimer <= 0) {
          const dir = npc.blockedDir || CARDINALS[Math.floor(this._rand() * 4) % 4];
          const started = this._tryStartNpcStep(npc, dir, fixedDt, playerState);
          if (!started) {
            // If blocked by player, check every fixed tick so blockedTime accrues cleanly at 1.0x real time
            npc.actionTimer = npc.blockedTime > 0 ? 0 : this._randRange(0.8, 2.2);
          }
        }
      } else if (mt === 0x04 || mt === 0x05) {
        // N-S (0x04) or E-W (0x05) patrol within leash
        npc.actionTimer -= fixedDt;
        if (npc.actionTimer <= 0) {
          let dir = npc.facing;
          if (mt === 0x04 && dir !== 'north' && dir !== 'south') dir = 'south';
          if (mt === 0x05 && dir !== 'east' && dir !== 'west') dir = 'east';

          const started = this._tryStartNpcStep(npc, dir, fixedDt, playerState);
          if (!started) {
            if (npc.blockedTime > 0) {
              // Wait politely on every tick so anti-softlock triggers after >1.2s
              npc.actionTimer = 0;
            } else {
              const rev = oppositeFacing(dir);
              npc.facing = rev;
              npc.targetYaw = facingToYaw(rev);
              npc.actionTimer = this._randRange(0.45, 0.9);
            }
          }
        }
      } else {
        // 0x00 / 0x01 (and static look codes): idle_alive
        // Smoothly turn head/facing toward player when player passes within < 3 tiles on same elevBand
        if (playerState) {
          const pgx = playerState.mx * GRID_SIZE + playerState.tileX;
          const pgy = playerState.my * GRID_SIZE + playerState.tileY;
          const ngx = npc.mx * GRID_SIZE + npc.tx;
          const ngy = npc.my * GRID_SIZE + npc.ty;
          const dx = pgx - ngx;
          const dy = pgy - ngy;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.1 && dist < 3.0 && Math.abs((playerState.y || 0) - npc.currY) < 12.0) {
            const lookDir =
              Math.abs(dx) >= Math.abs(dy)
                ? (dx > 0 ? 'east' : 'west')
                : (dy > 0 ? 'south' : 'north');
            npc.facing = lookDir;
            npc.targetYaw = facingToYaw(lookDir);
          } else if (dist >= 3.8) {
            npc.facing = npc.originFacing;
            npc.targetYaw = facingToYaw(npc.originFacing);
          }
        }
      }
    }

    this._rebuildOccupancy();
  }

  /**
   * Return interpolated NPC render states for the active frame (60-165 FPS smooth).
   *
   * @param {number} [alpha=1.0]
   * @returns {Array<object>}
   */
  getRenderStates(alpha = 1.0) {
    const a = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    let idx = 0;

    for (const npc of this.npcs.values()) {
      let out = this._renderStates[idx];
      if (!out) {
        out = {
          key: '',
          id: 0,
          spriteId: 0,
          palette: null,
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          walkPhase: 0,
          stepParity: 0,
          stepProgress: 0,
          facing: 'south',
          isMoving: false,
          yielding: false,
          seed: 0,
          mx: 0,
          my: 0,
          tx: 0,
          ty: 0,
        };
        this._renderStates[idx] = out;
      }

      out.key = npc.key;
      out.id = npc.id;
      out.spriteId = npc.spriteId;
      out.palette = npc.palette;
      out.x = lerp(npc.prevX, npc.currX, a);
      out.y = lerp(npc.prevY, npc.currY, a);
      out.z = lerp(npc.prevZ, npc.currZ, a);
      out.yaw = lerpAngle(npc.prevYaw, npc.currYaw, a);
      out.walkPhase = lerp(npc.prevWalkPhase, npc.currWalkPhase, a);
      out.stepParity = npc.stepParity;
      if (!npc.isMoving) {
        out.stepProgress = 0;
      } else if (npc.currStepProgress >= npc.prevStepProgress) {
        out.stepProgress = lerp(npc.prevStepProgress, npc.currStepProgress, a);
      } else {
        out.stepProgress = npc.currStepProgress;
      }
      out.facing = npc.facing;
      out.isMoving = npc.isMoving;
      out.yielding = npc.yielding;
      out.seed = npc.seed;
      out.mx = npc.mx;
      out.my = npc.my;
      out.tx = npc.tx;
      out.ty = npc.ty;
      idx++;
    }

    this._renderStates.length = idx;
    return this._renderStates;
  }

  _pickDialogueLine(npc, chunk) {
    // 1. Direct per-NPC text if provided
    const direct = sanitizeDialogueLine(npc.raw?.dialogue || npc.raw?.text || '');
    if (direct) return direct;

    // 2. Sprint 3A chunk.chunkData.zone_dialogues (or chunk.data.zone_dialogues / chunk.zone_dialogues)
    const chunkData = chunk?.chunkData || chunk?.data || chunk;
    const zd = chunkData?.zone_dialogues || chunk?.zone_dialogues || chunkData?.events?.zone_dialogues;

    let candidates = [];
    if (Array.isArray(zd)) {
      // Check script_id match if elements are objects
      const matched = zd.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          (item.script_id === npc.scriptId || item.npc_id === npc.id) &&
          sanitizeDialogueLine(item.text || item.dialogue || '')
      );
      if (matched.length > 0) {
        const picked = matched[npc.dialogueCursor % matched.length];
        npc.dialogueCursor++;
        return sanitizeDialogueLine(picked.text || picked.dialogue);
      }

      for (const item of zd) {
        const str =
          typeof item === 'string'
            ? sanitizeDialogueLine(item)
            : item && typeof item === 'object'
            ? sanitizeDialogueLine(item.text || item.dialogue || item.line || '')
            : '';
        if (str) candidates.push(str);
      }
    } else if (zd && typeof zd === 'object') {
      const byScript = zd[String(npc.scriptId)] ?? zd[String(npc.id)];
      if (typeof byScript === 'string') {
        const clean = sanitizeDialogueLine(byScript);
        if (clean) return clean;
      } else if (Array.isArray(byScript)) {
        for (const s of byScript) {
          const clean = sanitizeDialogueLine(s);
          if (clean) candidates.push(clean);
        }
      }
      if (candidates.length === 0) {
        for (const val of Object.values(zd)) {
          if (typeof val === 'string') {
            const clean = sanitizeDialogueLine(val);
            if (clean) candidates.push(clean);
          } else if (Array.isArray(val)) {
            for (const s of val) {
              const clean = sanitizeDialogueLine(s);
              if (clean) candidates.push(clean);
            }
          }
        }
      }
    }

    if (candidates.length > 0) {
      const idx = (Math.abs(npc.scriptId * 3 + npc.id) + npc.dialogueCursor) % candidates.length;
      npc.dialogueCursor++;
      return candidates[idx];
    }

    // 3. Natural Spanish fallback contextualized by current zone
    const zoneName =
      chunk?.cell?.location_name ||
      chunkData?.headers?.[0]?.location_name ||
      chunkData?.area_info?.name ||
      'Teselia';
    const isInterior = Boolean(chunk?.isInterior || chunkData?.area_info?.is_interior);
    const pool = isInterior ? FALLBACK_INTERIOR_DIALOGUES : FALLBACK_OUTDOOR_DIALOGUES;
    const lineFn = pool[(Math.abs(npc.id + npc.spriteId) + npc.dialogueCursor) % pool.length];
    npc.dialogueCursor++;
    return lineFn(zoneName);
  }

  _findNpcAtTile(mx, my, tileX, tileY, playerY, playerBand) {
    for (const npc of this.npcs.values()) {
      const matchCurrent =
        npc.mx === mx && npc.my === my && npc.tx === tileX && npc.ty === tileY;
      const matchTarget =
        npc.isMoving &&
        npc.targetMx === mx &&
        npc.targetMy === my &&
        npc.targetTx === tileX &&
        npc.targetTy === tileY;

      if (!matchCurrent && !matchTarget) continue;

      const npcBand = getElevBand(npc.currY);
      if (Math.abs(npcBand - playerBand) <= 1 && Math.abs(npc.currY - playerY) < 12.0) {
        return npc;
      }
    }
    return null;
  }

  /**
   * Check 1 tile ahead of the player's facing direction (same elevBand),
   * or 2 tiles ahead across a counter/desk tile.
   * If an NPC is there, turn that NPC toward the player and return { npc, text }.
   *
   * @param {object} playerState
   * @param {import('./streamer.js').WorldStreamer} [streamer]
   * @returns {{ npc: object, text: string }|null}
   */
  interactFacing(playerState, streamer = this.streamer) {
    if (!playerState) return null;
    const activeStreamer = streamer || this.streamer;
    const facing = normalizeFacing(playerState.facing);
    const delta = DIR_DELTAS[facing] || DIR_DELTAS.south;

    const ahead = offsetTile(
      playerState.mx,
      playerState.my,
      playerState.tileX,
      playerState.tileY,
      delta.dx,
      delta.dy,
      this._aheadScratch
    );

    const playerY = playerState.y || 0;
    const playerBand = getElevBand(playerY);

    let targetNpc = this._findNpcAtTile(ahead.mx, ahead.my, ahead.tileX, ahead.tileY, playerY, playerBand);

    // Allow talking across counters/desks (e.g. Nurse Joy behind Pokémon Center counter)
    if (!targetNpc && activeStreamer) {
      const aheadTile = activeStreamer.getTileAt(ahead.mx, ahead.my, ahead.tileX, ahead.tileY);
      if (aheadTile && (!aheadTile.walkable || aheadTile.behavior === 212)) {
        const ahead2 = offsetTile(
          ahead.mx,
          ahead.my,
          ahead.tileX,
          ahead.tileY,
          delta.dx,
          delta.dy,
          { mx: 0, my: 0, tileX: 0, tileY: 0 }
        );
        targetNpc = this._findNpcAtTile(ahead2.mx, ahead2.my, ahead2.tileX, ahead2.tileY, playerY, playerBand);
      }
    }

    if (!targetNpc) return null;

    // Turn NPC toward player and pause movement smoothly
    const lookBack = oppositeFacing(facing);
    targetNpc.facing = lookBack;
    targetNpc.targetYaw = facingToYaw(lookBack);
    targetNpc.dialoguePauseTimer = 2.6;
    targetNpc.blockedTime = 0;

    const chunk =
      activeStreamer?.getChunkAtMatrix(targetNpc.originMx, targetNpc.originMy) ||
      activeStreamer?.getChunkAtMatrix(ahead.mx, ahead.my) ||
      null;
    const text = this._pickDialogueLine(targetNpc, chunk);

    const chunkData = chunk?.chunkData || chunk?.data || chunk;
    const zoneName =
      chunk?.cell?.location_name ||
      chunkData?.headers?.[0]?.location_name ||
      'Teselia';

    return {
      npc: {
        key: targetNpc.key,
        id: targetNpc.id,
        spriteId: targetNpc.spriteId,
        scriptId: targetNpc.scriptId,
        dialogues: targetNpc.raw?.dialogues || [],
        headerId: chunk?.data?.events?.header_id,
        chunkId: targetNpc.chunkId,
        facing: targetNpc.facing,
        mx: targetNpc.mx,
        my: targetNpc.my,
        tx: targetNpc.tx,
        ty: targetNpc.ty,
        y: targetNpc.currY,
        zoneName,
      },
      text,
    };
  }
}
