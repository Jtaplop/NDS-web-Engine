/**
 * OverworldPhysics — Gen 5 Tile-Grid Movement, 60Hz Fixed Timestep + Interpolation,
 * Ledges, Elevation, 3D Occupancy Checks, Warps & Noclip Flight.
 * Zero external dependencies. Pure ES6 module.
 */

import { HALF_CHUNK, CHUNK_SIZE, TILE_SIZE, GRID_SIZE } from './streamer.js';

export const FIXED_DT = 1 / 60;
export const MAX_SUB_STEPS = 4;

// Standard Gen 4 & Gen 5 one-way jump ledge behaviors
const LEDGE_DIRS = {
  0x38: { dx: 1, dy: 0, dir: 'east' },
  0x39: { dx: -1, dy: 0, dir: 'west' },
  0x3a: { dx: 0, dy: -1, dir: 'north' },
  0x3b: { dx: 0, dy: 1, dir: 'south' },
  0x45: { dx: -1, dy: 0, dir: 'west' },
  0x46: { dx: 0, dy: -1, dir: 'north' },
  0x47: { dx: 0, dy: 1, dir: 'south' },
  0x72: { dx: 1, dy: 0, dir: 'east' },
  0x73: { dx: -1, dy: 0, dir: 'west' },
  0x74: { dx: 0, dy: -1, dir: 'north' },
  0x75: { dx: 0, dy: 1, dir: 'south' },
};

const DIR_DELTAS = {
  north: { dx: 0, dy: -1 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
  east: { dx: 1, dy: 0 },
};

export function isTallGrassTile(tile) {
  if (!tile) return false;
  if (tile.behavior === 0x03) return false;
  if (tile.is_tall_grass === true) return true;
  const colLo = (tile.collision || 0) & 0xff;
  if (colLo & 0x01) return false;
  if (colLo === 0x24) return true;
  const beh = tile.behavior || 0;
  return beh === 0x02 || beh === 0x04 || beh === 0x06 || beh === 0x07 || beh === 0x0b;
}

export function isWaterTile(tile) {
  if (!tile) return false;
  const colLo = (tile.collision || 0) & 0xff;
  if (colLo & 0x01) return false;
  if (tile.is_water === true) return true;
  if (colLo === 0x16 || colLo === 0x56) return true;
  const beh = tile.behavior || 0;
  return beh === 0x3d || beh === 0x3f || beh === 0x43 || (beh >= 0x94 && beh <= 0x97);
}

function isDoorBehavior(beh) {
  return beh >= 0x60 && beh <= 0x6f;
}

/**
 * Convert raw NDS sec 1 or NPC elevation u16 to world Y units.
 * If elevation is 0 / unset / 0xffff and a chunk + tile (tx, ty) are provided,
 * falls back to querying chunk.tileGrid at (tx, ty) so entities stay grounded on stairs & bridges.
 *
 * @param {number} elevation
 * @param {object|null} [chunk=null]
 * @param {number|null} [tx=null]
 * @param {number|null} [ty=null]
 * @returns {number}
 */
export function elevationToWorldY(elevation, chunk = null, tx = null, ty = null) {
  let tile = null;
  if (chunk && tx !== null && tx !== undefined && ty !== null && ty !== undefined) {
    if (typeof chunk.getTile === 'function') {
      tile = chunk.getTile(tx, ty);
    } else if (chunk.tileGrid) {
      const w = (chunk.data && chunk.data.width) || GRID_SIZE;
      const h = (chunk.data && chunk.data.height) || GRID_SIZE;
      const ix = Math.floor(tx);
      const iy = Math.floor(ty);
      if (ix >= 0 && ix < w && iy >= 0 && iy < h) {
        tile = chunk.tileGrid[iy * w + ix] || null;
      }
    }
    if (tile && typeof tile.ground_y === 'number' && Number.isFinite(tile.ground_y)) {
      return tile.ground_y;
    }
  }

  let raw = elevation;
  if ((raw === undefined || raw === null || raw === 0 || raw === 0xffff) && tile) {
    if (tile.elevation !== undefined && tile.elevation !== null && tile.elevation !== 0xffff) {
      raw = tile.elevation;
    }
  }

  if (!raw || raw === 0xffff) return 0;
  // Signed 16-bit check
  const signed = raw > 0x7fff ? raw - 0x10000 : raw;
  if (Math.abs(signed) <= 32) {
    return signed * 8.0;
  }
  // Fixed-point style (e.g. 256 = 16 units)
  return signed / 16.0;
}

function createStateSnapshot() {
  return {
    x: 0,
    y: 0,
    z: 0,
    mx: 0,
    my: 0,
    tileX: 16,
    tileY: 16,
    facing: 'south',
    isMoving: false,
    isRunning: false,
    isJumping: false,
    jumpHeight: 0,
    inTallGrass: false,
    isSurfing: false,
    walkPhase: 0,
    stepParity: 0,
    stepProgress: 0,
    noclip: false,
    stepCount: 0,
  };
}

export class OverworldPhysics {
  constructor(streamer, callbacks = {}) {
    this.streamer = streamer;
    this.npcManager = callbacks.npcManager || null;
    this.onWarp = callbacks.onWarp || null;
    this.onZoneChange = callbacks.onZoneChange || null;
    this.onStep = callbacks.onStep || null;
    this.onGrassRustle = callbacks.onGrassRustle || null;

    // Fixed timestep parameters
    this.FIXED_DT = FIXED_DT;
    this.maxSubSteps = MAX_SUB_STEPS;
    this._accumulator = 0;

    // Discrete grid coordinates
    this.mx = 0;
    this.my = 0;
    this.tileX = 16;
    this.tileY = 16;

    // Continuous world coordinates
    this.x = 0;
    this.y = 0;
    this.z = 0;

    // Character motion state
    this.facing = 'south';
    this.isMoving = false;
    this.isRunning = false;
    this.isJumping = false;
    this.jumpHeight = 0;
    this.inTallGrass = false;
    this.isSurfing = false;
    this.walkPhase = 0;
    this.stepParity = 0;
    this.stepProgress = 0;
    this._surfBobPhase = 0;
    this.noclip = false;

    // Interpolation state for tile-to-tile movement
    this._moveActive = false;
    this._moveT = 0;
    this._moveDuration = 0.21;
    this._startX = 0;
    this._startY = 0;
    this._startZ = 0;
    this._targetX = 0;
    this._targetY = 0;
    this._targetZ = 0;
    this._targetMx = 0;
    this._targetMy = 0;
    this._targetTileX = 16;
    this._targetTileY = 16;
    this._jumpArcHeight = 0;

    // Input state
    this._keys = new Set();

    // Tracking for zone changes & warp debounce
    this._lastZoneKey = '';
    this._warpCooldown = 0;
    this._stepCount = 0;

    // Movement speeds
    this.walkTileDuration = 0.21; // ~4.76 tiles/sec
    this.runTileDuration = 0.115; // ~8.7 tiles/sec
    this.surfTileDuration = 0.15; // smooth swimming speed
    this.ledgeDuration = 0.34;
    this.noclipSpeed = 240.0; // world units/sec
    this.noclipBoostSpeed = 560.0;

    // Pre-allocated state objects for zero-allocation hot loop
    this._prevState = createStateSnapshot();
    this._currState = createStateSnapshot();
    this._interpState = createStateSnapshot();
    this._inputVec = { ix: 0, iz: 0 };
    this._offsetScratch = { mx: 0, my: 0, tileX: 0, tileY: 0 };
    this._ledgeLandingScratch = { mx: 0, my: 0, tileX: 0, tileY: 0 };
    this._walkResultScratch = { allowed: false, tile: null, isLedge: false, isShoreHop: false, isWater: false, ledge: null };
    this._worldPosScratch = { x: 0, z: 0 };
  }

  setNpcManager(npcManager) {
    this.npcManager = npcManager || null;
  }

  _syncStateSnapshot(target) {
    target.x = this.x;
    target.y = this.y;
    target.z = this.z;
    target.mx = this.mx;
    target.my = this.my;
    target.tileX = this.tileX;
    target.tileY = this.tileY;
    target.facing = this.facing;
    target.isMoving = this.isMoving;
    target.isRunning = this.isRunning;
    target.isJumping = this.isJumping;
    target.jumpHeight = this.jumpHeight;
    target.inTallGrass = this.inTallGrass;
    target.isSurfing = this.isSurfing;
    target.walkPhase = this.walkPhase;
    target.stepParity = this.stepParity;
    target.stepProgress = this.stepProgress;
    target.noclip = this.noclip;
    target.stepCount = this._stepCount;
    return target;
  }

  syncPrevToCurr() {
    this._syncStateSnapshot(this._currState);
    this._syncStateSnapshot(this._prevState);
  }

  _snapshotPrevFromCurr() {
    const p = this._prevState;
    const c = this._currState;
    p.x = c.x;
    p.y = c.y;
    p.z = c.z;
    p.mx = c.mx;
    p.my = c.my;
    p.tileX = c.tileX;
    p.tileY = c.tileY;
    p.facing = c.facing;
    p.isMoving = c.isMoving;
    p.isRunning = c.isRunning;
    p.isJumping = c.isJumping;
    p.jumpHeight = c.jumpHeight;
    p.inTallGrass = c.inTallGrass;
    p.isSurfing = c.isSurfing;
    p.walkPhase = c.walkPhase;
    p.stepParity = c.stepParity;
    p.stepProgress = c.stepProgress;
    p.noclip = c.noclip;
    p.stepCount = c.stepCount;
  }

  /**
   * Immediately place player on a discrete matrix + tile coordinate.
   */
  teleportTo(mx, my, tileX, tileY, facing = 'south') {
    this.mx = mx;
    this.my = my;
    this.tileX = Math.max(0, Math.min(GRID_SIZE - 1, Math.round(tileX)));
    this.tileY = Math.max(0, Math.min(GRID_SIZE - 1, Math.round(tileY)));
    this.facing = facing || 'south';

    const world = this.streamer.matrixTileToWorld(this.mx, this.my, this.tileX, this.tileY);
    const ch = this.streamer.getChunkAtMatrix(this.mx, this.my);
    const tile = this.streamer.getTileAt(this.mx, this.my, this.tileX, this.tileY);
    const targetY = tile ? elevationToWorldY(tile.elevation, ch, this.tileX, this.tileY) : 0;

    this.x = world.x;
    this.y = targetY;
    this.z = world.z;

    this._moveActive = false;
    this._moveT = 0;
    this.isMoving = false;
    this.isJumping = false;
    this.jumpHeight = 0;
    this.stepProgress = 0;
    this.inTallGrass = isTallGrassTile(tile);
    this.isSurfing = isWaterTile(tile);
    this._warpCooldown = 0.65;
    this._accumulator = 0;

    this.syncPrevToCurr();
    this._syncStateSnapshot(this._interpState);

    this.streamer.updateFocus(this.mx, this.my);
    this._checkZoneChanged();
  }

  setWorldPosition(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    const pos = this.streamer.worldToMatrixTile(x, z);
    this.mx = pos.mx;
    this.my = pos.my;
    this.tileX = pos.tileX;
    this.tileY = pos.tileY;
    this._moveActive = false;
    this._moveT = 0;
    this.isMoving = false;
    this.isJumping = false;
    this.jumpHeight = 0;
    this._accumulator = 0;

    this.syncPrevToCurr();
    this._syncStateSnapshot(this._interpState);

    this.streamer.updateFocus(this.mx, this.my);
    this._checkZoneChanged();
  }

  setNoclip(enabled) {
    const next = !!enabled;
    if (this.noclip === next) return;
    this.noclip = next;
    if (!next) {
      // Snap back to nearest tile when exiting noclip
      const pos = this.streamer.worldToMatrixTile(this.x, this.z);
      this.teleportTo(pos.mx, pos.my, pos.tileX, pos.tileY, this.facing);
    } else {
      this._moveActive = false;
      this.isJumping = false;
      this.jumpHeight = 0;
      this.syncPrevToCurr();
    }
  }

  toggleNoclip() {
    this.setNoclip(!this.noclip);
    return this.noclip;
  }

  setKey(code, pressed) {
    if (pressed) {
      this._keys.add(code);
    } else {
      this._keys.delete(code);
    }
  }

  clearInputs() {
    this._keys.clear();
  }

  _isRunHeld() {
    return this._keys.has('ShiftLeft') || this._keys.has('ShiftRight');
  }

  _getDesiredInputVector() {
    let ix = 0;
    let iz = 0;
    if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) iz -= 1;
    if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) iz += 1;
    if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) ix -= 1;
    if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) ix += 1;
    this._inputVec.ix = ix;
    this._inputVec.iz = iz;
    return this._inputVec;
  }

  /**
   * Map raw WASD input to a cardinal direction, optionally rotated by camera yaw.
   */
  _getDesiredDirection(cameraYaw = 0) {
    const { ix, iz } = this._getDesiredInputVector();
    if (ix === 0 && iz === 0) return null;

    // Rotate input by camera yaw so controls feel natural in Free 3D camera mode
    const cos = Math.cos(cameraYaw);
    const sin = Math.sin(cameraYaw);
    const wx = ix * cos + iz * sin;
    const wz = -ix * sin + iz * cos;

    if (Math.abs(wx) > Math.abs(wz)) {
      return wx > 0 ? 'east' : 'west';
    }
    return wz > 0 ? 'south' : 'north';
  }

  /**
   * Step a discrete tile coordinate by (dx, dy), seamlessly wrapping across chunk boundaries.
   */
  _offsetTile(mx, my, tileX, tileY, dx, dy, out = null) {
    let nmx = mx;
    let nmy = my;
    let ntx = tileX + dx;
    let nty = tileY + dy;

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

  _matrixTileToWorldZeroAlloc(mx, my, tileX, tileY, out) {
    out.x = mx * CHUNK_SIZE - HALF_CHUNK + (tileX + 0.5) * TILE_SIZE;
    out.z = my * CHUNK_SIZE - HALF_CHUNK + (tileY + 0.5) * TILE_SIZE;
    return out;
  }

  _canWalkInto(mx, my, tileX, tileY, moveDir) {
    const res = this._walkResultScratch;
    res.allowed = false;
    res.tile = null;
    res.isLedge = false;
    res.isShoreHop = false;
    res.isWater = false;
    res.ledge = null;

    const cell = this.streamer.getMatrixCell(mx, my);
    if (!cell || cell.chunk_id === null || cell.chunk_id === undefined) {
      return res;
    }

    const ch = this.streamer.getChunkAtMatrix(mx, my);
    const tile = this.streamer.getTileAt(mx, my, tileX, tileY);
    if (!tile) {
      // Chunk still loading or has no sec 1 grid
      if (ch && ch.ready && (!ch.data || !ch.data.tiles || ch.data.tiles.length === 0)) {
        if (!this.noclip && this.npcManager && this.npcManager.isOccupiedByNpc(mx, my, tileX, tileY, this.y)) {
          return res;
        }
        res.allowed = true;
        return res;
      }
      return res;
    }

    const beh = tile.behavior || 0;
    const colLo = (tile.collision || 0) & 0xff;
    const targetY = elevationToWorldY(tile.elevation, ch, tileX, tileY);

    // Check 1-way jump ledges (0x38..0x3B, 0x45..0x47, 0x72..0x75)
    if (LEDGE_DIRS[beh]) {
      const ledge = LEDGE_DIRS[beh];
      if (ledge.dir === moveDir) {
        const landing = this._offsetTile(mx, my, tileX, tileY, ledge.dx, ledge.dy, this._ledgeLandingScratch);
        const landingTile = this.streamer.getTileAt(landing.mx, landing.my, landing.tileX, landing.tileY);
        if (!landingTile) return res;
        if (((landingTile.collision || 0) & 0x01) !== 0) return res;
        if (!landingTile.walkable && !isTallGrassTile(landingTile) && !isWaterTile(landingTile)) return res;

        const landingChunk = this.streamer.getChunkAtMatrix(landing.mx, landing.my);
        const landingY = elevationToWorldY(landingTile.elevation, landingChunk, landing.tileX, landing.tileY);
        if (!this.noclip && this.npcManager && this.npcManager.isOccupiedByNpc(landing.mx, landing.my, landing.tileX, landing.tileY, landingY)) {
          return res;
        }
        res.allowed = true;
        res.tile = tile;
        res.isLedge = true;
        res.ledge = ledge;
        return res;
      }
      return res;
    }

    // Check Gen 5 shoreline / pier Surf border (behavior 0x44, col_lo 0x83):
    // Allows hopping between dry land and surfable water without clipping into cliffs.
    if (beh === 0x44) {
      const delta = DIR_DELTAS[moveDir];
      if (!delta) return res;
      const landing = this._offsetTile(mx, my, tileX, tileY, delta.dx, delta.dy, this._ledgeLandingScratch);
      const landingTile = this.streamer.getTileAt(landing.mx, landing.my, landing.tileX, landing.tileY);
      if (!landingTile) return res;
      const landingWater = isWaterTile(landingTile);
      const landingLand =
        !landingWater &&
        ((landingTile.collision || 0) & 0x01) === 0 &&
        (landingTile.walkable || isTallGrassTile(landingTile));
      const canHop = (!this.isSurfing && landingWater) || (this.isSurfing && landingLand);
      if (!canHop) return res;

      const landingChunk = this.streamer.getChunkAtMatrix(landing.mx, landing.my);
      const landingY = elevationToWorldY(landingTile.elevation, landingChunk, landing.tileX, landing.tileY);
      if (!this.noclip && this.npcManager && this.npcManager.isOccupiedByNpc(landing.mx, landing.my, landing.tileX, landing.tileY, landingY)) {
        return res;
      }
      res.allowed = true;
      res.tile = tile;
      res.isLedge = true;
      res.isShoreHop = true;
      res.ledge = delta;
      return res;
    }

    // Surfable water tiles (is_water / col_lo 0x16 / beh 0x3F etc.)
    if (isWaterTile(tile)) {
      if (!this.noclip && this.npcManager && this.npcManager.isOccupiedByNpc(mx, my, tileX, tileY, targetY)) {
        return res;
      }
      res.allowed = true;
      res.tile = tile;
      res.isWater = true;
      return res;
    }

    // Strictly enforce solid/blocked tiles ((col_lo & 1) !== 0 or !walkable).
    // Doors/warps are already handled by _findWarpAt() before _canWalkInto().
    const isWalkableGround = Boolean(tile.walkable || isTallGrassTile(tile));
    if (!isWalkableGround || (colLo & 0x01) !== 0) {
      return res;
    }

    // 3D Elevation-Band NPC Occupancy Check
    if (!this.noclip && this.npcManager && this.npcManager.isOccupiedByNpc(mx, my, tileX, tileY, targetY)) {
      return res;
    }

    res.allowed = true;
    res.tile = tile;
    return res;
  }

  /**
   * Advance one deterministic 60Hz physics substep.
   */
  stepFixed(fixedDt = FIXED_DT, cameraYaw = 0) {
    this._snapshotPrevFromCurr();

    if (this._warpCooldown > 0) {
      this._warpCooldown = Math.max(0, this._warpCooldown - fixedDt);
    }

    this.isRunning = this._isRunHeld();

    if (this.noclip) {
      this._updateNoclip(fixedDt, cameraYaw);
      return this._syncStateSnapshot(this._currState);
    }

    if (this.isSurfing) {
      this._surfBobPhase += fixedDt * 4.2;
    } else {
      this._surfBobPhase = 0;
    }

    // Advance active tile-to-tile interpolation
    if (this._moveActive) {
      this._moveT += fixedDt / this._moveDuration;
      const t = this._moveT >= 1.0 ? 1.0 : this._moveT;

      this.x = this._startX + (this._targetX - this._startX) * t;
      this.y = this._startY + (this._targetY - this._startY) * t;
      this.z = this._startZ + (this._targetZ - this._startZ) * t;
      this.jumpHeight = this._jumpArcHeight > 0 ? Math.sin(t * Math.PI) * this._jumpArcHeight : 0;
      this.stepProgress = t;
      const rate = this.isRunning ? 2.4 : 1.75;
      this.walkPhase = Math.max(0.01, (this._stepCount * 2 + Math.min(0.999, t) * 2) / rate);
      this.isMoving = true;

      if (this._moveT >= 1.0) {
        const overshootSec = Math.max(0, (this._moveT - 1.0) * this._moveDuration);
        this._finishStep();

        // Seamlessly chain next step using any sub-tick overshoot so velocity stays uniform
        if (!this._moveActive) {
          const dir = this._getDesiredDirection(cameraYaw);
          if (dir) {
            this.facing = dir;
            this._tryStartStep(dir);
            if (this._moveActive && overshootSec > 0) {
              const frac = Math.min(0.45, overshootSec / this._moveDuration);
              this._moveT = frac;
              this.stepProgress = frac;
              const chainRate = this.isRunning ? 2.4 : 1.75;
              this.walkPhase = Math.max(0.01, (this._stepCount * 2 + Math.min(0.999, frac) * 2) / chainRate);
              this.x = this._startX + (this._targetX - this._startX) * frac;
              this.y = this._startY + (this._targetY - this._startY) * frac;
              this.z = this._startZ + (this._targetZ - this._startZ) * frac;
              this.jumpHeight = this._jumpArcHeight > 0 ? Math.sin(frac * Math.PI) * this._jumpArcHeight : 0;
            }
          } else {
            this.isMoving = false;
            this.isJumping = false;
            this.jumpHeight = 0;
            this.stepProgress = 0;
          }
        }
      }
    } else {
      const dir = this._getDesiredDirection(cameraYaw);
      if (dir) {
        this.facing = dir;
        this._tryStartStep(dir);
      } else {
        this.isMoving = false;
        this.isJumping = false;
        this.jumpHeight = 0;
        this.stepProgress = 0;
      }

      if (!this._moveActive) {
        const ch = this.streamer.getChunkAtMatrix(this.mx, this.my);
        const tile = this.streamer.getTileAt(this.mx, this.my, this.tileX, this.tileY);
        if (tile) {
          const groundY = elevationToWorldY(tile.elevation, ch, this.tileX, this.tileY);
          if (Math.abs(groundY - this.y) > 0.01) {
            this.y += (groundY - this.y) * Math.min(1.0, fixedDt * 18.0);
          } else {
            this.y = groundY;
          }
        }
      }
    }

    return this._syncStateSnapshot(this._currState);
  }

  /**
   * Backward-compatible rawDt update wrapper using a clamped 60Hz accumulator.
   */
  update(rawDt, cameraYaw = 0) {
    const clampedDt = Math.min(Math.max(rawDt || 0, 0), 0.05);
    this._accumulator += clampedDt;

    let subSteps = 0;
    while (this._accumulator >= FIXED_DT && subSteps < MAX_SUB_STEPS) {
      this.stepFixed(FIXED_DT, cameraYaw);
      this._accumulator -= FIXED_DT;
      subSteps++;
    }
    if (subSteps >= MAX_SUB_STEPS && this._accumulator > FIXED_DT) {
      this._accumulator = 0;
    }

    return this.getInterpolatedState(this._accumulator / FIXED_DT);
  }

  /**
   * Return visually interpolated state between prevState and currState (zero allocations).
   */
  getInterpolatedState(alpha = 1.0) {
    const a = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    const p = this._prevState;
    const c = this._currState;
    const out = this._interpState;

    const surfBob = c.isSurfing && !c.isJumping ? Math.sin(this._surfBobPhase) * 0.9 : 0;
    out.x = p.x + (c.x - p.x) * a;
    out.y = p.y + (c.y - p.y) * a + surfBob;
    out.z = p.z + (c.z - p.z) * a;
    out.jumpHeight = p.jumpHeight + (c.jumpHeight - p.jumpHeight) * a;
    out.walkPhase = p.walkPhase + (c.walkPhase - p.walkPhase) * a;

    out.mx = c.mx;
    out.my = c.my;
    out.tileX = c.tileX;
    out.tileY = c.tileY;
    out.facing = c.facing;
    out.isMoving = c.isMoving;
    out.isRunning = c.isRunning;
    out.isJumping = c.isJumping;
    out.inTallGrass = c.inTallGrass;
    out.isSurfing = c.isSurfing;
    out.stepParity = c.stepParity;
    if (!c.isMoving) {
      out.stepProgress = 0;
    } else if (p.isMoving && p.stepParity === c.stepParity && c.stepProgress >= p.stepProgress) {
      out.stepProgress = p.stepProgress + (c.stepProgress - p.stepProgress) * a;
    } else {
      out.stepProgress = c.stepProgress;
    }
    out.noclip = c.noclip;
    out.stepCount = c.stepCount;
    return out;
  }

  _tryStartStep(dir) {
    const delta = DIR_DELTAS[dir];
    const next = this._offsetTile(this.mx, this.my, this.tileX, this.tileY, delta.dx, delta.dy, this._offsetScratch);

    // Check door/location warps BEFORE blocking on !tile.walkable
    // (Gen 5 building doors frequently have collision=129 / walkable=false on the warp tile)
    const nextWarp = this._findWarpAt(next.mx, next.my, next.tileX, next.tileY);
    if (nextWarp && this._warpCooldown <= 0 && this.onWarp) {
      this._warpCooldown = 0.65;
      this.isMoving = false;
      this.onWarp(nextWarp, this._syncStateSnapshot(this._currState));
      return;
    }

    const check = this._canWalkInto(next.mx, next.my, next.tileX, next.tileY, dir);

    if (!check.allowed) {
      this.isMoving = false;
      return;
    }

    let finalDest = next;
    let isLedgeJump = false;

    if (check.isLedge) {
      const landing = this._offsetTile(
        next.mx,
        next.my,
        next.tileX,
        next.tileY,
        delta.dx,
        delta.dy,
        this._ledgeLandingScratch
      );
      finalDest = landing;
      isLedgeJump = true;
    }

    const targetWorld = this._matrixTileToWorldZeroAlloc(
      finalDest.mx,
      finalDest.my,
      finalDest.tileX,
      finalDest.tileY,
      this._worldPosScratch
    );
    const landingChunk = this.streamer.getChunkAtMatrix(finalDest.mx, finalDest.my);
    const landingTile = this.streamer.getTileAt(
      finalDest.mx,
      finalDest.my,
      finalDest.tileX,
      finalDest.tileY
    );
    const destIsWater = isWaterTile(landingTile);

    this._startX = this.x;
    this._startY = this.y;
    this._startZ = this.z;
    this._targetX = targetWorld.x;
    this._targetY = landingTile
      ? elevationToWorldY(landingTile.elevation, landingChunk, finalDest.tileX, finalDest.tileY)
      : this.y;
    this._targetZ = targetWorld.z;
    this._targetMx = finalDest.mx;
    this._targetMy = finalDest.my;
    this._targetTileX = finalDest.tileX;
    this._targetTileY = finalDest.tileY;

    this._moveT = 0;
    this.stepProgress = 0;
    this._moveDuration = isLedgeJump
      ? (check.isShoreHop ? 0.26 : this.ledgeDuration)
      : destIsWater || this.isSurfing
      ? (this.isRunning ? this.runTileDuration : this.surfTileDuration)
      : this.isRunning
      ? this.runTileDuration
      : this.walkTileDuration;
    this._jumpArcHeight = isLedgeJump ? (check.isShoreHop ? 10.0 : 18.0) : 0.0;
    this.isJumping = isLedgeJump;
    if (destIsWater) {
      this.isSurfing = true;
    } else if (!check.isShoreHop && this.isSurfing && !destIsWater) {
      this.isSurfing = false;
    }
    this._moveActive = true;
    this.isMoving = true;
  }

  _finishStep() {
    const prevMx = this.mx;
    const prevMy = this.my;

    this.mx = this._targetMx;
    this.my = this._targetMy;
    this.tileX = this._targetTileX;
    this.tileY = this._targetTileY;
    this.x = this._targetX;
    this.y = this._targetY;
    this.z = this._targetZ;
    this._moveActive = false;
    this.isJumping = false;
    this.jumpHeight = 0;
    this.stepProgress = 0;
    this._stepCount++;
    this.stepParity = this._stepCount & 1;

    // Stream neighboring chunks seamlessly when crossing a chunk border
    if (this.mx !== prevMx || this.my !== prevMy) {
      this.streamer.updateFocus(this.mx, this.my);
    }

    const tile = this.streamer.getTileAt(this.mx, this.my, this.tileX, this.tileY);
    this.inTallGrass = isTallGrassTile(tile);
    this.isSurfing = isWaterTile(tile);
    this._syncStateSnapshot(this._currState);

    if (this.inTallGrass && this.onGrassRustle) {
      this.onGrassRustle(tile, this._currState);
    }

    if (this.onStep) {
      this.onStep(this._currState, tile);
    }

    this._checkZoneChanged();
    this._checkWarpTrigger(tile);
  }

  _updateNoclip(dt, cameraYaw) {
    const { ix, iz } = this._getDesiredInputVector();
    let iy = 0;
    if (this._keys.has('Space') || this._keys.has('KeyE')) iy += 1;
    if (this._keys.has('KeyQ') || this._keys.has('ControlLeft')) iy -= 1;

    if (ix !== 0 || iz !== 0 || iy !== 0) {
      const speed = this.isRunning ? this.noclipBoostSpeed : this.noclipSpeed;
      const cos = Math.cos(cameraYaw);
      const sin = Math.sin(cameraYaw);
      let wx = ix * cos + iz * sin;
      let wz = -ix * sin + iz * cos;
      const hLen = Math.hypot(wx, wz);
      if (hLen > 1e-4) {
        wx /= hLen;
        wz /= hLen;
        if (Math.abs(wx) > Math.abs(wz)) {
          this.facing = wx > 0 ? 'east' : 'west';
        } else {
          this.facing = wz > 0 ? 'south' : 'north';
        }
      }

      this.x += wx * speed * dt;
      this.y = Math.max(-64, Math.min(600, this.y + iy * speed * 0.75 * dt));
      this.z += wz * speed * dt;
      this.walkPhase += dt * 10.0;
      this.isMoving = true;

      const pos = this.streamer.worldToMatrixTile(this.x, this.z);
      const changedChunk = pos.mx !== this.mx || pos.my !== this.my;
      this.mx = pos.mx;
      this.my = pos.my;
      this.tileX = pos.tileX;
      this.tileY = pos.tileY;

      if (changedChunk) {
        this.streamer.updateFocus(this.mx, this.my);
      }
      this._checkZoneChanged();
    } else {
      this.isMoving = false;
    }
  }

  _checkZoneChanged() {
    const info = this.streamer.getCurrentZoneInfo(this.x, this.z);
    const zoneKey = `${info.matrixId}:${info.headerId ?? 'none'}:${info.locationName}`;
    if (zoneKey !== this._lastZoneKey) {
      this._lastZoneKey = zoneKey;
      if (this.onZoneChange) {
        this.onZoneChange(info);
      }
    }
  }

  _isValidWarp(warp) {
    return Boolean(warp && (warp.dest_chunk_id != null || warp.dest_header_id != null));
  }

  _matchWarpInChunk(ch, mx, my, tx, ty, globalOnly = false) {
    if (!ch || !ch.events || !Array.isArray(ch.events.warps) || ch.events.warps.length === 0) {
      return null;
    }

    const globalX = mx * GRID_SIZE + tx;
    const globalY = my * GRID_SIZE + ty;
    const isSingleCellInterior = Boolean(
      ch.isInterior &&
      this.streamer.activeMatrix &&
      this.streamer.activeMatrix.width <= 1 &&
      this.streamer.activeMatrix.height <= 1
    );

    for (const warp of ch.events.warps) {
      if (!this._isValidWarp(warp)) continue;
      const w = Math.max(1, warp.width || 1);
      const h = Math.max(1, warp.height || 1);

      if (!globalOnly) {
        const sameChunk =
          warp.matrix_x === undefined ||
          isSingleCellInterior ||
          (warp.matrix_x === mx && warp.matrix_y === my);

        const lx = warp.local_x !== undefined ? warp.local_x : warp.x;
        const ly = warp.local_y !== undefined ? warp.local_y : warp.y;

        if (sameChunk && tx >= lx && tx < lx + w && ty >= ly && ty < ly + h) {
          return warp;
        }
      }

      if (
        typeof warp.x === 'number' &&
        typeof warp.y === 'number' &&
        globalX >= warp.x && globalX < warp.x + w &&
        globalY >= warp.y && globalY < warp.y + h
      ) {
        return warp;
      }
    }
    return null;
  }

  _findWarpAt(mx, my, tx, ty) {
    const ch = this.streamer.getChunkAtMatrix(mx, my);
    const found = this._matchWarpInChunk(ch, mx, my, tx, ty, false);
    if (found) return found;

    if (mx !== this.mx || my !== this.my) {
      const curCh = this.streamer.getChunkAtMatrix(this.mx, this.my);
      return this._matchWarpInChunk(curCh, mx, my, tx, ty, true);
    }
    return null;
  }

  _checkWarpTrigger(tile) {
    if (this._warpCooldown > 0 || !this.onWarp) return;
    const warp = this._findWarpAt(this.mx, this.my, this.tileX, this.tileY);
    if (warp) {
      this._warpCooldown = 0.65;
      this.onWarp(warp, this._syncStateSnapshot(this._currState));
      return;
    }

    // Secondary proximity check if stepping directly onto a door tile (behavior 0x60..0x6F)
    if (tile && isDoorBehavior(tile.behavior || 0)) {
      const ch = this.streamer.getChunkAtMatrix(this.mx, this.my);
      if (!ch || !ch.events || !Array.isArray(ch.events.warps) || ch.events.warps.length === 0) {
        return;
      }
      const globalX = this.mx * GRID_SIZE + this.tileX;
      const globalY = this.my * GRID_SIZE + this.tileY;
      let nearest = null;
      let bestDist = Infinity;
      for (const w of ch.events.warps) {
        if (!this._isValidWarp(w)) continue;
        const lx = w.local_x !== undefined ? w.local_x : w.x;
        const ly = w.local_y !== undefined ? w.local_y : w.y;
        const dxL = Math.abs(lx - this.tileX);
        const dyL = Math.abs(ly - this.tileY);
        const dxG = Math.abs(w.x - globalX);
        const dyG = Math.abs(w.y - globalY);
        const d = Math.min(dxL + dyL, dxG + dyG);
        if (d < bestDist) {
          bestDist = d;
          nearest = w;
        }
      }
      if (nearest && bestDist <= 2) {
        this._warpCooldown = 0.65;
        this.onWarp(nearest, this._syncStateSnapshot(this._currState));
      }
    }
  }

  /**
   * Check whether the player is currently occupying (or stepping into) a given discrete tile & worldY.
   * Used by NpcManager to prevent NPCs from walking onto the player's tile.
   */
  isTileOccupiedByPlayer(mx, my, tileX, tileY, targetWorldY) {
    if (this.noclip) return false;
    if (Math.abs(this.y - targetWorldY) >= 12.0) return false;
    if (this.mx === mx && this.my === my && this.tileX === tileX && this.tileY === tileY) {
      return true;
    }
    if (
      this._moveActive &&
      this._targetMx === mx &&
      this._targetMy === my &&
      this._targetTileX === tileX &&
      this._targetTileY === tileY
    ) {
      return true;
    }
    return false;
  }

  getState() {
    return this._syncStateSnapshot(this._currState);
  }
}
