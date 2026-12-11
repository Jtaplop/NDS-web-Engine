/**
 * OverworldPhysics — Gen 5 Tile-Grid Movement, Ledges, Elevation, Warps & Noclip Flight
 * Zero external dependencies. Pure ES6 module.
 */

import { CHUNK_SIZE, HALF_CHUNK, TILE_SIZE, GRID_SIZE } from './streamer.js';

const TALL_GRASS_BEHAVIORS = new Set([2, 3, 4, 5, 6, 7, 11, 12, 13]);

// Standard Gen 5 ledge behaviors
const LEDGE_DIRS = {
  0x38: { dx: 1, dy: 0, dir: 'east' },
  0x39: { dx: -1, dy: 0, dir: 'west' },
  0x3a: { dx: 0, dy: -1, dir: 'north' },
  0x3b: { dx: 0, dy: 1, dir: 'south' },
};

const DIR_DELTAS = {
  north: { dx: 0, dy: -1 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
  east: { dx: 1, dy: 0 },
};

function isDoorBehavior(beh) {
  return beh >= 0x60 && beh <= 0x6f;
}

/**
 * Convert raw NDS sec 1 elevation u16 to world Y units.
 * In Gen 5, tile elevation is stored in 16-bit units (often 0, 1, 2... or multiples of 0x10 / 0x20).
 * We clamp & scale conservatively so terrain alignment stays grounded.
 */
export function elevationToWorldY(elevation) {
  if (!elevation || elevation === 0xffff) return 0;
  // Signed 16-bit check
  const signed = elevation > 0x7fff ? elevation - 0x10000 : elevation;
  if (Math.abs(signed) <= 32) {
    return signed * 8.0;
  }
  // Fixed-point style (e.g. 256 = 16 units)
  return (signed / 16.0);
}

export class OverworldPhysics {
  constructor(streamer, callbacks = {}) {
    this.streamer = streamer;
    this.onWarp = callbacks.onWarp || null;
    this.onZoneChange = callbacks.onZoneChange || null;
    this.onStep = callbacks.onStep || null;
    this.onGrassRustle = callbacks.onGrassRustle || null;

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
    this.walkPhase = 0;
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
    this.ledgeDuration = 0.34;
    this.noclipSpeed = 240.0; // world units/sec
    this.noclipBoostSpeed = 560.0;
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
    const tile = this.streamer.getTileAt(this.mx, this.my, this.tileX, this.tileY);
    const targetY = tile ? elevationToWorldY(tile.elevation) : 0;

    this.x = world.x;
    this.y = targetY;
    this.z = world.z;

    this._moveActive = false;
    this._moveT = 0;
    this.isMoving = false;
    this.isJumping = false;
    this.jumpHeight = 0;
    this.inTallGrass = !!(tile && TALL_GRASS_BEHAVIORS.has(tile.behavior));
    this._warpCooldown = 1.0;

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
    this.isMoving = false;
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
    return { ix, iz };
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
  _offsetTile(mx, my, tileX, tileY, dx, dy) {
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
    return { mx: nmx, my: nmy, tileX: ntx, tileY: nty };
  }

  _canWalkInto(mx, my, tileX, tileY, moveDir) {
    const cell = this.streamer.getMatrixCell(mx, my);
    if (!cell || cell.chunk_id === null || cell.chunk_id === undefined) {
      return { allowed: false };
    }

    const tile = this.streamer.getTileAt(mx, my, tileX, tileY);
    if (!tile) {
      // Chunk still loading or has no sec 1 grid
      const ch = this.streamer.getChunkAtMatrix(mx, my);
      if (ch && ch.ready && (!ch.data || !ch.data.tiles || ch.data.tiles.length === 0)) {
        // Chunk has no permission grid (allow free walking inside it)
        return { allowed: true, tile: null, isLedge: false };
      }
      return { allowed: false };
    }

    const beh = tile.behavior || 0;

    // Check 1-way ledge
    if (LEDGE_DIRS[beh]) {
      const ledge = LEDGE_DIRS[beh];
      if (ledge.dir === moveDir) {
        return { allowed: true, tile, isLedge: true, ledge };
      }
      return { allowed: false };
    }

    // Allow stepping onto doors/warps even if collision bit is set
    if (isDoorBehavior(beh)) {
      return { allowed: true, tile, isLedge: false, isDoor: true };
    }

    const blocked = !tile.walkable || (tile.collision & 1) !== 0;
    if (blocked) {
      return { allowed: false };
    }

    return { allowed: true, tile, isLedge: false };
  }

  update(dt, cameraYaw = 0) {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    if (this._warpCooldown > 0) {
      this._warpCooldown = Math.max(0, this._warpCooldown - clampedDt);
    }

    this.isRunning = this._isRunHeld();

    if (this.noclip) {
      this._updateNoclip(clampedDt, cameraYaw);
      return this.getState();
    }

    // Advance active tile-to-tile interpolation
    if (this._moveActive) {
      this._moveT += clampedDt / this._moveDuration;
      const t = Math.min(1.0, this._moveT);

      this.x = this._startX + (this._targetX - this._startX) * t;
      this.y = this._startY + (this._targetY - this._startY) * t;
      this.z = this._startZ + (this._targetZ - this._startZ) * t;
      this.jumpHeight = this._jumpArcHeight > 0 ? Math.sin(t * Math.PI) * this._jumpArcHeight : 0;
      this.walkPhase += clampedDt * (this.isRunning ? 15.0 : 9.5);
      this.isMoving = true;

      if (t >= 1.0) {
        this._finishStep();
      }
    }

    // Start a new step immediately if idle (or chained seamlessly on arrival)
    if (!this._moveActive) {
      const dir = this._getDesiredDirection(cameraYaw);
      if (dir) {
        this.facing = dir;
        this._tryStartStep(dir);
      } else {
        this.isMoving = false;
        this.isJumping = false;
        this.jumpHeight = 0;
      }
    }

    return this.getState();
  }

  _tryStartStep(dir) {
    const delta = DIR_DELTAS[dir];
    const next = this._offsetTile(this.mx, this.my, this.tileX, this.tileY, delta.dx, delta.dy);
    const check = this._canWalkInto(next.mx, next.my, next.tileX, next.tileY, dir);

    if (!check.allowed) {
      // Blocked: keep facing updated, subtle bump animation
      this.isMoving = false;
      return;
    }

    let finalDest = next;
    let isLedgeJump = false;

    if (check.isLedge) {
      // Jump 2 tiles in the ledge direction
      const landing = this._offsetTile(next.mx, next.my, next.tileX, next.tileY, delta.dx, delta.dy);
      finalDest = landing;
      isLedgeJump = true;
    }

    const targetWorld = this.streamer.matrixTileToWorld(
      finalDest.mx,
      finalDest.my,
      finalDest.tileX,
      finalDest.tileY
    );
    const landingTile = this.streamer.getTileAt(
      finalDest.mx,
      finalDest.my,
      finalDest.tileX,
      finalDest.tileY
    );

    this._startX = this.x;
    this._startY = this.y;
    this._startZ = this.z;
    this._targetX = targetWorld.x;
    this._targetY = landingTile ? elevationToWorldY(landingTile.elevation) : this.y;
    this._targetZ = targetWorld.z;
    this._targetMx = finalDest.mx;
    this._targetMy = finalDest.my;
    this._targetTileX = finalDest.tileX;
    this._targetTileY = finalDest.tileY;

    this._moveT = 0;
    this._moveDuration = isLedgeJump
      ? this.ledgeDuration
      : this.isRunning
      ? this.runTileDuration
      : this.walkTileDuration;
    this._jumpArcHeight = isLedgeJump ? 18.0 : 0.0;
    this.isJumping = isLedgeJump;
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
    this._stepCount++;

    // Stream neighboring chunks seamlessly when crossing a chunk border
    if (this.mx !== prevMx || this.my !== prevMy) {
      this.streamer.updateFocus(this.mx, this.my);
    }

    const tile = this.streamer.getTileAt(this.mx, this.my, this.tileX, this.tileY);
    this.inTallGrass = !!(tile && TALL_GRASS_BEHAVIORS.has(tile.behavior));
    if (this.inTallGrass && this.onGrassRustle) {
      this.onGrassRustle(tile, this.getState());
    }

    if (this.onStep) {
      this.onStep(this.getState(), tile);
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

  _checkWarpTrigger(tile) {
    if (this._warpCooldown > 0 || !this.onWarp) return;
    const ch = this.streamer.getChunkAtMatrix(this.mx, this.my);
    if (!ch || !ch.events || !Array.isArray(ch.events.warps) || ch.events.warps.length === 0) {
      return;
    }

    const globalX = this.mx * GRID_SIZE + this.tileX;
    const globalY = this.my * GRID_SIZE + this.tileY;

    for (const warp of ch.events.warps) {
      const w = Math.max(1, warp.width || 1);
      const h = Math.max(1, warp.height || 1);

      const sameChunk =
        warp.matrix_x === undefined ||
        ch.isInterior ||
        (warp.matrix_x === this.mx && warp.matrix_y === this.my);

      const lx = warp.local_x !== undefined ? warp.local_x : warp.x;
      const ly = warp.local_y !== undefined ? warp.local_y : warp.y;

      const matchLocal =
        sameChunk &&
        this.tileX >= lx && this.tileX < lx + w && this.tileY >= ly && this.tileY < ly + h;
      const matchGlobal =
        this.tileX !== undefined &&
        globalX >= warp.x && globalX < warp.x + w && globalY >= warp.y && globalY < warp.y + h;

      if (matchLocal || matchGlobal) {
        this._warpCooldown = 1.25;
        this.onWarp(warp, this.getState());
        return;
      }
    }

    // Secondary proximity check if stepping directly onto a door tile (behavior 0x60..0x6F)
    if (tile && isDoorBehavior(tile.behavior || 0)) {
      let nearest = null;
      let bestDist = Infinity;
      for (const warp of ch.events.warps) {
        const lx = warp.local_x !== undefined ? warp.local_x : warp.x;
        const ly = warp.local_y !== undefined ? warp.local_y : warp.y;
        const dxL = Math.abs(lx - this.tileX);
        const dyL = Math.abs(ly - this.tileY);
        const dxG = Math.abs(warp.x - globalX);
        const dyG = Math.abs(warp.y - globalY);
        const d = Math.min(dxL + dyL, dxG + dyG);
        if (d < bestDist) {
          bestDist = d;
          nearest = warp;
        }
      }
      if (nearest && bestDist <= 2) {
        this._warpCooldown = 1.25;
        this.onWarp(nearest, this.getState());
      }
    }
  }

  getState() {
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      mx: this.mx,
      my: this.my,
      tileX: this.tileX,
      tileY: this.tileY,
      facing: this.facing,
      isMoving: this.isMoving,
      isRunning: this.isRunning,
      isJumping: this.isJumping,
      jumpHeight: this.jumpHeight,
      inTallGrass: this.inTallGrass,
      walkPhase: this.walkPhase,
      noclip: this.noclip,
      stepCount: this._stepCount,
    };
  }
}
