/**
 * WorldStreamer — Seamless 3x3 Overworld Chunk & Interior Matrix Streamer
 * Zero external dependencies. Pure ES6 module.
 *
 * Coordinate system (verified against NDS Gen 5 BMD0):
 * - Each chunk is 32x32 tiles, TILE_SIZE = 16.0 world units -> CHUNK_SIZE = 512.0
 * - Local chunk geometry spans [-256, +256] in X and Z (origin = -256)
 * - World center of Matrix cell (mx, my) is (mx * 512, my * 512)
 */

export const CHUNK_SIZE = 512.0;
export const HALF_CHUNK = 256.0;
export const TILE_SIZE = 16.0;
export const GRID_SIZE = 32;
export const MAX_CACHED_CHUNKS = 18;
export const MAX_CACHED_BUILDINGS = 48;

class LRUCache {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, val) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    this.map.set(key, val);
  }

  has(key) {
    return this.map.has(key);
  }

  get size() {
    return this.map.size;
  }

  clear() {
    this.map.clear();
  }
}

export class WorldStreamer {
  constructor(options = {}) {
    this.onChunkLoaded = options.onChunkLoaded || null;
    this.onChunkUnloaded = options.onChunkUnloaded || null;
    this.onBuildingLoaded = options.onBuildingLoaded || null;
    this.onMatrixChanged = options.onMatrixChanged || null;

    this.worldData = null;
    this.activeMatrixId = 0;
    this.activeHeaderId = null;
    this.activeMatrix = null; // { matrix_id, width, height, cells, cellMap }

    this.matrixCache = new Map(); // matrixId -> normalized matrix object
    this.zonesByHeader = new Map(); // header_id -> zone
    this.chunkToMatrix0Cell = new Map(); // chunk_id -> { x, y, cell }

    // Strict LRU caches for parsed API payloads shared across matrix transitions.
    this.chunkDataCache = new LRUCache(options.maxChunkCache || MAX_CACHED_CHUNKS);
    this.chunkMeshCache = new LRUCache(options.maxChunkCache || MAX_CACHED_CHUNKS);
    this.buildingMeshCache = new LRUCache(options.maxBuildingCache || MAX_CACHED_BUILDINGS);

    // Off-main-thread PFM1 binary mesh worker + transferable request map
    this._meshWorker = null;
    this._workerFailed = false;
    this._workerReqId = 1;
    this._workerPending = new Map();
    this._initMeshWorker();

    // In-flight deduplication
    this._pendingChunks = new Map();
    this._pendingBuildings = new Map();
    this._pendingCount = 0;

    // Active chunks currently rendered in the scene: key "m{matrixId}_{mx}_{my}" -> LoadedChunk
    this.activeChunks = new Map();
    this._focusMx = null;
    this._focusMy = null;
    this._focusRadius = 1; // 3x3 window around player
  }

  _initMeshWorker() {
    if (typeof Worker === 'undefined') {
      this._workerFailed = true;
      return;
    }
    try {
      const workerUrl = new URL('./mesh_worker.js', import.meta.url);
      const worker = new Worker(workerUrl);
      worker.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id === undefined) return;
        const pending = this._workerPending.get(msg.id);
        if (!pending) return;
        this._workerPending.delete(msg.id);
        if (msg.ok) {
          pending.resolve(msg.mesh);
        } else {
          const err = new Error(msg.error || 'Worker mesh fetch failed');
          err.status = msg.status || 0;
          pending.reject(err);
        }
      };
      worker.onerror = () => {
        this._workerFailed = true;
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        if (this._meshWorker === worker) {
          this._meshWorker = null;
        }
        for (const [, pending] of this._workerPending.entries()) {
          const err = new Error('Mesh worker crashed');
          err.status = 0;
          pending.reject(err);
        }
        this._workerPending.clear();
      };
      this._meshWorker = worker;
    } catch {
      this._workerFailed = true;
      this._meshWorker = null;
    }
  }

  async _fetchMeshBinaryOrJson(binUrl, jsonUrl) {
    if (this._meshWorker && !this._workerFailed) {
      try {
        const id = this._workerReqId++;
        const mesh = await new Promise((resolve, reject) => {
          this._workerPending.set(id, { resolve, reject });
          this._meshWorker.postMessage({ id, url: binUrl });
        });
        return mesh;
      } catch (err) {
        // Real HTTP 404/4xx from server means the asset does not exist; do not retry JSON.
        if (err && err.status >= 400 && err.status < 500) {
          throw err;
        }
        // Otherwise gracefully fall back to JSON fetch on main thread.
      }
    }

    const res = await fetch(jsonUrl);
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} for ${jsonUrl}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  dispose() {
    if (this._meshWorker) {
      try {
        this._meshWorker.terminate();
      } catch {
        // ignore
      }
      this._meshWorker = null;
    }
    this._workerPending.clear();
  }

  async init(worldData = null) {
    if (!worldData) {
      const res = await fetch('/api/world');
      if (!res.ok) {
        throw new Error(`Failed to fetch /api/world (${res.status})`);
      }
      worldData = await res.json();
    }

    this.worldData = worldData;
    this.zonesByHeader.clear();
    this.chunkToMatrix0Cell.clear();

    if (Array.isArray(worldData.zones)) {
      for (const z of worldData.zones) {
        this.zonesByHeader.set(z.header_id, z);
      }
    }

    const m0 = this._normalizeMatrix({
      matrix_id: 0,
      width: worldData.width,
      height: worldData.height,
      cells: worldData.cells || [],
      headers: [],
    });
    this.matrixCache.set(0, m0);

    for (const cell of m0.cells) {
      if (cell.chunk_id !== null && cell.chunk_id !== undefined) {
        if (!this.chunkToMatrix0Cell.has(cell.chunk_id)) {
          this.chunkToMatrix0Cell.set(cell.chunk_id, cell);
        }
      }
    }

    this.activeMatrixId = 0;
    this.activeHeaderId = null;
    this.activeMatrix = m0;
    return worldData;
  }

  _normalizeMatrix(raw) {
    const cellMap = new Map();
    const cells = Array.isArray(raw.cells) ? raw.cells : [];
    for (const c of cells) {
      cellMap.set(`${c.x},${c.y}`, c);
    }
    return {
      matrix_id: raw.matrix_id,
      width: raw.width || 1,
      height: raw.height || 1,
      cells,
      cellMap,
      headers: raw.headers || [],
    };
  }

  getWorldData() {
    return this.worldData;
  }

  getActiveMatrixId() {
    return this.activeMatrixId;
  }

  getActiveMatrix() {
    return this.activeMatrix;
  }

  isInteriorMode() {
    return this.activeMatrixId !== 0;
  }

  getZoneByHeader(headerId) {
    return this.zonesByHeader.get(headerId) || null;
  }

  getMatrixCell(mx, my) {
    if (!this.activeMatrix) return null;
    return this.activeMatrix.cellMap.get(`${mx},${my}`) || null;
  }

  getHeaderIdAtMatrix(mx, my) {
    return this.getChunkAtMatrix(mx, my)?.data?.events?.header_id
      ?? this.getMatrixCell(mx, my)?.header_id
      ?? this.activeHeaderId;
  }

  findMatrixCellForChunk(chunkId) {
    // Check active matrix first
    if (this.activeMatrix) {
      for (const c of this.activeMatrix.cells) {
        if (c.chunk_id === chunkId) return c;
      }
    }
    // Fallback to Matrix 0
    return this.chunkToMatrix0Cell.get(chunkId) || null;
  }

  /**
   * Convert continuous world coordinates (worldX, worldZ) into matrix cell + 32x32 tile indices.
   */
  worldToMatrixTile(worldX, worldZ) {
    const mx = Math.floor((worldX + HALF_CHUNK) / CHUNK_SIZE);
    const my = Math.floor((worldZ + HALF_CHUNK) / CHUNK_SIZE);
    const localX = worldX - mx * CHUNK_SIZE;
    const localZ = worldZ - my * CHUNK_SIZE;
    const tileX = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor((localX + HALF_CHUNK) / TILE_SIZE)));
    const tileY = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor((localZ + HALF_CHUNK) / TILE_SIZE)));
    return { mx, my, tileX, tileY, localX, localZ };
  }

  /**
   * Convert matrix cell (mx, my) and tile (tileX, tileY) to world-space center (x, z).
   */
  matrixTileToWorld(mx, my, tileX, tileY) {
    return {
      x: mx * CHUNK_SIZE - HALF_CHUNK + (tileX + 0.5) * TILE_SIZE,
      z: my * CHUNK_SIZE - HALF_CHUNK + (tileY + 0.5) * TILE_SIZE,
    };
  }

  getActiveChunks() {
    return Array.from(this.activeChunks.values());
  }

  getChunkAtMatrix(mx, my) {
    return this.activeChunks.get(`m${this.activeMatrixId}_${mx}_${my}`) || null;
  }

  getChunkById(chunkId) {
    for (const ch of this.activeChunks.values()) {
      if (ch.chunkId === chunkId) return ch;
    }
    return null;
  }

  /**
   * Get permission tile data at (mx, my, tileX, tileY).
   */
  getTileAt(mx, my, tileX, tileY) {
    const ch = this.getChunkAtMatrix(mx, my);
    if (!ch || !ch.data || !ch.tileGrid) return null;
    const w = ch.data.width || GRID_SIZE;
    const h = ch.data.height || GRID_SIZE;
    if (tileX < 0 || tileX >= w || tileY < 0 || tileY >= h) return null;
    return ch.tileGrid[tileY * w + tileX] || null;
  }

  getTileAtWorld(worldX, worldZ) {
    const pos = this.worldToMatrixTile(worldX, worldZ);
    const tile = this.getTileAt(pos.mx, pos.my, pos.tileX, pos.tileY);
    if (!tile) return null;
    return { ...tile, mx: pos.mx, my: pos.my };
  }

  /**
   * Return current zone metadata, warps, NPCs, and buildings for HUD & 2nd screen.
   */
  getCurrentZoneInfo(worldX, worldZ) {
    const { mx, my, tileX, tileY } = this.worldToMatrixTile(worldX, worldZ);
    const ch = this.getChunkAtMatrix(mx, my);
    const cell = this.getMatrixCell(mx, my);

    const headerId = this.getHeaderIdAtMatrix(mx, my);
    const header = this.getZoneByHeader(headerId);
    const locationName = header?.location_name || cell?.location_name || 'Teselia';

    const events = (ch && ch.events) || { warps: [], npcs: [], triggers: [] };

    return {
      locationName,
      headerId,
      chunkId: ch ? ch.chunkId : (cell ? cell.chunk_id : null),
      matrixId: this.activeMatrixId,
      mx,
      my,
      tileX,
      tileY,
      category: header?.category || cell?.category || (this.activeMatrixId === 0 ? 'Exterior' : 'Interior'),
      warps: events.warps || [],
      npcs: events.npcs || [],
      triggers: events.triggers || [],
      buildings: (ch && ch.buildings) || [],
    };
  }

  /**
   * Find a safe walkable tile inside a loaded (or cached) chunk for spawning.
   */
  async findWalkableTile(chunkId) {
    let data = null;
    const active = this.getChunkById(chunkId);
    if (active && active.data) {
      data = active.data;
    } else {
      for (const cached of this.chunkDataCache.map.values()) {
        if (cached && cached.chunk_id === chunkId) {
          data = cached;
          break;
        }
      }
    }
    if (!data) {
      try {
        data = await this._fetchChunkData(chunkId);
      } catch {
        return { tileX: 16, tileY: 16, elevation: 0 };
      }
    }

    const tiles = data && Array.isArray(data.tiles) ? data.tiles : [];
    const w = (data && data.width) || GRID_SIZE;
    const h = (data && data.height) || GRID_SIZE;
    if (tiles.length === 0) {
      return { tileX: Math.floor(w / 2), tileY: Math.floor(h / 2), elevation: 0 };
    }

    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    let best = null;
    let bestScore = Infinity;

    for (const t of tiles) {
      if (!t.walkable) continue;
      // Avoid doors (0x60..0x6F), ledges (0x38..0x3B), and water (0x10..0x18)
      const beh = t.behavior || 0;
      const isDoor = beh >= 0x60 && beh <= 0x6f;
      const isLedge = beh >= 0x38 && beh <= 0x3b;
      const isWater = (beh >= 0x10 && beh <= 0x18) || (beh >= 0x94 && beh <= 0x97);
      if (isDoor || isLedge || isWater) continue;

      // Prefer tiles slightly away from chunk edges and close to center
      const distSq = (t.x - cx) * (t.x - cx) + (t.y - cy) * (t.y - cy);
      const edgePenalty = (t.x < 3 || t.x > w - 4 || t.y < 3 || t.y > h - 4) ? 200 : 0;
      const score = distSq + edgePenalty;
      if (score < bestScore) {
        bestScore = score;
        best = t;
      }
    }

    if (best) {
      return { tileX: best.x, tileY: best.y, elevation: best.elevation || 0 };
    }

    // Fallback: any walkable tile
    const anyWalkable = tiles.find((t) => t.walkable);
    if (anyWalkable) {
      return { tileX: anyWalkable.x, tileY: anyWalkable.y, elevation: anyWalkable.elevation || 0 };
    }
    return { tileX: cx, tileY: cy, elevation: 0 };
  }

  /**
   * Switch to a specific matrix (0 = Unova overworld, >0 = interior/cave/gym).
   * Preserves LRU caches so returning to Matrix 0 is instantaneous.
   */
  async loadMatrix(matrixId, focusMx = 0, focusMy = 0, overrideHeaderId = null) {
    let matrix = this.matrixCache.get(matrixId);
    if (!matrix) {
      const res = await fetch(`/api/matrix/${matrixId}`);
      if (!res.ok) {
        throw new Error(`Failed to fetch /api/matrix/${matrixId} (${res.status})`);
      }
      const raw = await res.json();
      matrix = this._normalizeMatrix(raw);
      this.matrixCache.set(matrixId, matrix);
    }

    // Cells with their own headers identify themselves. Shared interiors use the entry warp's header.
    const isInterior = matrixId !== 0;
    const activeHeaderId = isInterior ? overrideHeaderId : null;
    const focusCell = matrix.cellMap.get(`${focusMx},${focusMy}`);
    if (focusCell?.chunk_id == null) {
      throw new Error(`No destination chunk in matrix ${matrixId} at (${focusMx},${focusMy})`);
    }
    await this._fetchCellResources(focusCell, activeHeaderId, isInterior);

    // Unload currently active chunks from scene (they stay in LRU cache)
    for (const [key, ch] of this.activeChunks.entries()) {
      this.activeChunks.delete(key);
      if (this.onChunkUnloaded) this.onChunkUnloaded(ch);
    }

    this.activeMatrixId = matrixId;
    this.activeHeaderId = activeHeaderId;
    this.activeMatrix = matrix;
    this._focusMx = null;
    this._focusMy = null;

    if (this.onMatrixChanged) {
      this.onMatrixChanged(matrixId, matrix);
    }

    await this.updateFocus(focusMx, focusMy);
    return matrix;
  }

  /**
   * Load a standalone single chunk (useful when jumping directly to a chunk without a matrix cell).
   */
  async loadSingleChunk(chunkId, textureId = null, isInterior = false) {
    for (const [key, ch] of this.activeChunks.entries()) {
      this.activeChunks.delete(key);
      if (this.onChunkUnloaded) this.onChunkUnloaded(ch);
    }

    const syntheticMatrixId = isInterior ? -1 : 0;
    const cell = {
      x: 0,
      y: 0,
      chunk_id: chunkId,
      header_id: null,
      location_name: null,
      texture_id: textureId,
      category: isInterior ? 'Interior' : 'Exterior',
    };

    this.activeMatrixId = syntheticMatrixId;
    this.activeHeaderId = null;
    this.activeMatrix = this._normalizeMatrix({
      matrix_id: syntheticMatrixId,
      width: 1,
      height: 1,
      cells: [cell],
    });
    this._focusMx = 0;
    this._focusMy = 0;

    if (this.onMatrixChanged) {
      this.onMatrixChanged(syntheticMatrixId, this.activeMatrix);
    }

    await this._ensureChunkLoaded(0, 0, cell, isInterior);
    return this.getChunkAtMatrix(0, 0);
  }

  /**
   * Update the active streaming window around (mx, my).
   * - On Matrix 0: maintains a seamless 3x3 window (radius 1) around (mx, my).
   * - On Interior matrices: loads all valid cells in the matrix (or 3x3 if larger).
   */
  async updateFocus(mx, my) {
    if (!this.activeMatrix) return [];
    if (this._focusMx === mx && this._focusMy === my && this.activeChunks.size > 0) {
      return this.getActiveChunks();
    }
    this._focusMx = mx;
    this._focusMy = my;

    const desiredKeys = new Set();
    const toLoad = [];
    const isInterior = this.activeMatrixId !== 0;

    if (isInterior && this.activeMatrix.width <= 4 && this.activeMatrix.height <= 4) {
      for (const cell of this.activeMatrix.cells) {
        if (cell.chunk_id === null || cell.chunk_id === undefined) continue;
        const key = `m${this.activeMatrixId}_${cell.x}_${cell.y}`;
        desiredKeys.add(key);
        if (!this.activeChunks.has(key)) {
          toLoad.push({ mx: cell.x, my: cell.y, cell, key });
        }
      }
    } else {
      const r = this._focusRadius;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const cx = mx + dx;
          const cy = my + dy;
          const cell = this.getMatrixCell(cx, cy);
          if (!cell || cell.chunk_id === null || cell.chunk_id === undefined) continue;
          const key = `m${this.activeMatrixId}_${cx}_${cy}`;
          desiredKeys.add(key);
          if (!this.activeChunks.has(key)) {
            toLoad.push({ mx: cx, my: cy, cell, key });
          }
        }
      }
    }

    // Evict chunks outside active window
    for (const [key, ch] of this.activeChunks.entries()) {
      if (!desiredKeys.has(key)) {
        this.activeChunks.delete(key);
        if (this.onChunkUnloaded) this.onChunkUnloaded(ch);
      }
    }

    // Load center chunk first, then neighbors in parallel
    toLoad.sort((a, b) => {
      const da = Math.abs(a.mx - mx) + Math.abs(a.my - my);
      const db = Math.abs(b.mx - mx) + Math.abs(b.my - my);
      return da - db;
    });

    const loaded = await Promise.all(
      toLoad.map((item) => this._ensureChunkLoaded(item.mx, item.my, item.cell, isInterior))
    );
    return loaded.filter(Boolean);
  }

  _resolveCellTextureId(mx, my, cell, isInterior) {
    if (cell && cell.texture_id != null) {
      return cell.texture_id;
    }
    if (isInterior) {
      return null;
    }
    const m0 = this.matrixCache.get(0) || this.activeMatrix;
    if (!m0 || !m0.cellMap) return null;

    let bestTexId = null;
    let bestDistSq = Infinity;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dy === 0) continue;
        const neighbor = m0.cellMap.get(`${mx + dx},${my + dy}`);
        if (neighbor && neighbor.texture_id != null) {
          const distSq = dx * dx + dy * dy;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestTexId = neighbor.texture_id;
          }
        }
      }
    }
    return bestTexId;
  }

  _fetchCellResources(cell, activeHeaderId, isInterior) {
    const { x: mx, y: my, chunk_id: chunkId } = cell;
    const headerId = cell.header_id ?? activeHeaderId;
    const textureId = this.getZoneByHeader(headerId)?.texture_id
      ?? this._resolveCellTextureId(mx, my, cell, isInterior);
    return Promise.all([
      this._fetchChunkData(chunkId, headerId, mx, my),
      this._fetchChunkMesh3d(chunkId, textureId),
    ]);
  }

  async _ensureChunkLoaded(mx, my, cell, isInterior) {
    const matrixId = this.activeMatrixId;
    const key = `m${matrixId}_${mx}_${my}`;
    const chunkId = cell.chunk_id;

    if (this.activeChunks.has(key)) {
      return this.activeChunks.get(key);
    }

    const entry = {
      key,
      chunkId,
      matrixId,
      mx,
      my,
      worldX: mx * CHUNK_SIZE,
      worldZ: my * CHUNK_SIZE,
      cell,
      isInterior,
      data: null,
      tileGrid: null,
      getTile(tx, ty) {
        if (!this.tileGrid) return null;
        const w = (this.data && this.data.width) || GRID_SIZE;
        const h = (this.data && this.data.height) || GRID_SIZE;
        const ix = Math.floor(tx);
        const iy = Math.floor(ty);
        if (ix < 0 || ix >= w || iy < 0 || iy >= h) return null;
        return this.tileGrid[iy * w + ix] || null;
      },
      mesh3d: null,
      buildings: [],
      events: { warps: [], npcs: [], triggers: [] },
      ready: false,
      gpuDirty: true,
    };

    this.activeChunks.set(key, entry);

    try {
      const [chunkData, mesh3d] = await this._fetchCellResources(cell, this.activeHeaderId, isInterior);

      // Check if chunk was evicted while fetching
      if (this.activeChunks.get(key) !== entry) {
        return null;
      }

      entry.data = chunkData;
      entry.mesh3d = mesh3d;
      entry.isInterior = Boolean(isInterior || chunkData?.area_info?.is_interior);
      entry.buildings = Array.isArray(chunkData.buildings) ? chunkData.buildings : [];
      entry.events = this._normalizeEvents(chunkData);

      // Build fast 2D lookup array for tiles
      const w = chunkData.width || GRID_SIZE;
      const h = chunkData.height || GRID_SIZE;
      const grid = new Array(w * h).fill(null);
      if (Array.isArray(chunkData.tiles)) {
        for (const t of chunkData.tiles) {
          if (t.x >= 0 && t.x < w && t.y >= 0 && t.y < h) {
            grid[t.y * w + t.x] = t;
          }
        }
      }
      entry.tileGrid = grid;
      entry.ready = true;
      entry.gpuDirty = true;

      if (this.onChunkLoaded) {
        this.onChunkLoaded(entry);
      }

      // Kick off non-blocking building model fetches for this chunk
      if (entry.buildings.length > 0) {
        const defaultPack = chunkData.area_info ? chunkData.area_info.pack_id : null;
        this._prefetchBuildings(entry.buildings, isInterior, defaultPack);
      }

      return entry;
    } catch (err) {
      console.warn(`[WorldStreamer] Failed loading chunk ${chunkId} at (${mx},${my}):`, err);
      return entry;
    }
  }

  _normalizeEvents(chunkData) {
    const raw = chunkData && chunkData.events ? chunkData.events : null;
    if (raw) {
      return {
        warps: Array.isArray(raw.warps) ? raw.warps : [],
        npcs: Array.isArray(raw.npcs) ? raw.npcs : [],
        triggers: Array.isArray(raw.triggers) ? raw.triggers : [],
      };
    }
    return {
      warps: Array.isArray(chunkData?.warps) ? chunkData.warps : [],
      npcs: Array.isArray(chunkData?.npcs) ? chunkData.npcs : [],
      triggers: Array.isArray(chunkData?.triggers) ? chunkData.triggers : [],
    };
  }

  async _fetchChunkData(chunkId, headerId = null, mx = null, my = null) {
    const cacheKey = `${chunkId}:${headerId ?? 'auto'}:${mx ?? 'x'}:${my ?? 'y'}`;
    const cached = this.chunkDataCache.get(cacheKey);
    if (cached) return cached;

    const inflightKey = `data:${cacheKey}`;
    if (this._pendingChunks.has(inflightKey)) {
      return this._pendingChunks.get(inflightKey);
    }

    const params = [];
    if (headerId !== null && headerId !== undefined) params.push(`header_id=${encodeURIComponent(headerId)}`);
    if (mx !== null && mx !== undefined) params.push(`mx=${encodeURIComponent(mx)}`);
    if (my !== null && my !== undefined) params.push(`my=${encodeURIComponent(my)}`);
    const url = `/api/chunk/${chunkId}${params.length ? '?' + params.join('&') : ''}`;

    this._pendingCount++;
    const promise = fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        const json = await res.json();
        this.chunkDataCache.set(cacheKey, json);
        return json;
      })
      .finally(() => {
        this._pendingChunks.delete(inflightKey);
        this._pendingCount = Math.max(0, this._pendingCount - 1);
      });

    this._pendingChunks.set(inflightKey, promise);
    return promise;
  }

  async _fetchChunkMesh3d(chunkId, textureId = null) {
    const cacheKey = `${chunkId}:${textureId ?? 'default'}`;
    const cached = this.chunkMeshCache.get(cacheKey);
    if (cached) return cached;

    const inflightKey = `mesh:${cacheKey}`;
    if (this._pendingChunks.has(inflightKey)) {
      return this._pendingChunks.get(inflightKey);
    }

    const jsonUrl =
      textureId != null
        ? `/api/chunk/${chunkId}/mesh3d?texture_id=${encodeURIComponent(textureId)}`
        : `/api/chunk/${chunkId}/mesh3d`;
    const binUrl =
      textureId != null
        ? `/api/chunk/${chunkId}/mesh3d?texture_id=${encodeURIComponent(textureId)}&format=bin`
        : `/api/chunk/${chunkId}/mesh3d?format=bin`;

    this._pendingCount++;
    const promise = this._fetchMeshBinaryOrJson(binUrl, jsonUrl)
      .then((mesh) => {
        this.chunkMeshCache.set(cacheKey, mesh);
        return mesh;
      })
      .finally(() => {
        this._pendingChunks.delete(inflightKey);
        this._pendingCount = Math.max(0, this._pendingCount - 1);
      });

    this._pendingChunks.set(inflightKey, promise);
    return promise;
  }

  _prefetchBuildings(buildings, isInterior, defaultPack = null) {
    const seen = new Set();
    for (const b of buildings) {
      if (b && b.model_id !== undefined && b.model_id !== null) {
        const packId = b.pack_id !== undefined && b.pack_id !== null ? b.pack_id : defaultPack;
        const bInt = b.is_interior !== undefined && b.is_interior !== null ? !!b.is_interior : isInterior;
        const k = `${bInt ? 1 : 0}:${packId ?? 'auto'}:${b.model_id}`;
        if (!seen.has(k)) {
          seen.add(k);
          this.fetchBuildingMesh(b.model_id, bInt, packId);
        }
      }
    }
  }

  /**
   * Synchronous cache lookup for a building 3D mesh; triggers async fetch if absent.
   * Returns:
   * - mesh3d object if loaded & valid
   * - { failed: true } if fetch failed / 0 triangles (so renderer can show styled fallback)
   * - null if still loading
   */
  getBuildingMesh(modelId, isInterior = false, packId = null) {
    const key = `${isInterior ? 1 : 0}:${packId ?? 'auto'}:${modelId}`;
    const cached = this.buildingMeshCache.get(key);
    if (cached !== undefined) return cached;
    // Trigger background fetch
    this.fetchBuildingMesh(modelId, isInterior, packId);
    return null;
  }

  async fetchBuildingMesh(modelId, isInterior = false, packId = null) {
    const key = `${isInterior ? 1 : 0}:${packId ?? 'auto'}:${modelId}`;
    const cached = this.buildingMeshCache.get(key);
    if (cached !== undefined) return cached;

    if (this._pendingBuildings.has(key)) {
      return this._pendingBuildings.get(key);
    }

    const params = [`interior=${isInterior ? 1 : 0}`];
    if (packId !== null && packId !== undefined) {
      params.push(`pack=${encodeURIComponent(packId)}`);
    }
    const qs = params.join('&');
    const jsonUrl = `/api/building/${modelId}/mesh3d?${qs}`;
    const binUrl = `/api/building/${modelId}/mesh3d?${qs}&format=bin`;
    this._pendingCount++;

    const promise = this._fetchMeshBinaryOrJson(binUrl, jsonUrl)
      .then((mesh) => {
        if (!mesh || !Array.isArray(mesh.batches) || mesh.batches.length === 0) {
          const sentinel = { failed: true, model_id: modelId, pack_id: packId, is_interior: isInterior };
          this.buildingMeshCache.set(key, sentinel);
          return sentinel;
        }
        this.buildingMeshCache.set(key, mesh);
        if (this.onBuildingLoaded) {
          this.onBuildingLoaded(modelId, isInterior, mesh);
        }
        return mesh;
      })
      .catch(() => {
        const sentinel = { failed: true, model_id: modelId, pack_id: packId, is_interior: isInterior };
        this.buildingMeshCache.set(key, sentinel);
        return sentinel;
      })
      .finally(() => {
        this._pendingBuildings.delete(key);
        this._pendingCount = Math.max(0, this._pendingCount - 1);
      });

    this._pendingBuildings.set(key, promise);
    return promise;
  }

  getStats() {
    return {
      activeChunks: this.activeChunks.size,
      cachedChunks: this.chunkMeshCache.size,
      cachedChunkData: this.chunkDataCache.size,
      cachedBuildings: this.buildingMeshCache.size,
      maxCachedChunks: this.chunkMeshCache.maxSize,
      maxCachedBuildings: this.buildingMeshCache.maxSize,
      workerEnabled: Boolean(this._meshWorker && !this._workerFailed),
      pendingRequests: this._pendingCount,
      matrixId: this.activeMatrixId,
    };
  }
}
