/**
 * GrassInstancer — Single-Draw-Call-Per-Chunk 3D Stylized Tall Grass System
 *
 * Features:
 * - Filters strictly for tall grass tiles (behavior === 2 || behavior === 3)
 * - Excludes warp/door tiles and tiles within 1 tile of building entrances
 * - Places 4-5 stylized 3-blade grass tufts per tall-grass tile with deterministic jitter
 * - Exactly 1 THREE.InstancedMesh (1 draw call) per chunk
 * - Wind wave + smooth player-step bend via createGrassMaterial()
 */

import * as THREE from '../../vendor/three-diorama.js';
import { HALF_CHUNK, TILE_SIZE, GRID_SIZE } from '../streamer.js';
import { createGrassMaterial } from './shaders/dioramaShaders.js';

const SEASON_TINTS = {
  spring: [1.01, 1.02, 1.00],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.08, 0.95, 0.84],
  winter: [0.92, 0.98, 1.08],
};

export function elevationToWorldY(elevation) {
  return elevation > 0 && elevation < 32 ? elevation * 8.0 : 0.0;
}

/**
 * Deterministic fast hash -> [0, 1) for reproducible grass placement per tile.
 */
function seededRand(seed) {
  let x = (seed | 0) ^ 0x6d2b79f5;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}

/**
 * Build a stylized 3-blade fanned grass tuft BufferGeometry (15 vertices, 9 triangles).
 * Each blade is a 2-segment tapered strip with a subtle natural outward curve.
 * uv.y encodes normalized height [0..1] for root-to-tip shading and wind bend.
 */
function buildGrassTuftGeometry() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const indices = [];

  const blades = [
    { angle: 0.0, lean: 1.55, height: 8.6, width: 1.85, tint: 1.02 },
    { angle: (Math.PI * 2) / 3 + 0.12, lean: 1.75, height: 7.4, width: 1.70, tint: 0.94 },
    { angle: (Math.PI * 4) / 3 - 0.10, lean: 1.65, height: 8.0, width: 1.75, tint: 0.98 },
  ];

  for (let b = 0; b < blades.length; b++) {
    const blade = blades[b];
    const cosA = Math.cos(blade.angle);
    const sinA = Math.sin(blade.angle);
    // Tangent along blade width, radial outward direction for lean
    const tx = -sinA;
    const tz = cosA;
    const rx = cosA;
    const rz = sinA;

    const halfW0 = blade.width * 0.5;
    const halfW1 = blade.width * 0.34;
    const h1 = blade.height * 0.52;
    const h2 = blade.height;
    const lean1 = blade.lean * 0.35;
    const lean2 = blade.lean;

    // Upward-biased normal so diorama lighting catches blades softly
    const nx = rx * 0.42;
    const ny = 0.85;
    const nz = rz * 0.42;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const unx = nx / nLen;
    const uny = ny / nLen;
    const unz = nz / nLen;

    const baseIdx = positions.length / 3;
    const c = blade.tint;

    // 0: bottom-left
    positions.push(-tx * halfW0, 0.0, -tz * halfW0);
    normals.push(unx, uny, unz);
    uvs.push(0.0, 0.0);
    colors.push(c * 0.88, c * 0.90, c * 0.88);

    // 1: bottom-right
    positions.push(tx * halfW0, 0.0, tz * halfW0);
    normals.push(unx, uny, unz);
    uvs.push(1.0, 0.0);
    colors.push(c * 0.88, c * 0.90, c * 0.88);

    // 2: mid-left
    positions.push(rx * lean1 - tx * halfW1, h1, rz * lean1 - tz * halfW1);
    normals.push(unx, uny, unz);
    uvs.push(0.15, 0.52);
    colors.push(c, c, c);

    // 3: mid-right
    positions.push(rx * lean1 + tx * halfW1, h1, rz * lean1 + tz * halfW1);
    normals.push(unx, uny, unz);
    uvs.push(0.85, 0.52);
    colors.push(c, c, c);

    // 4: tip
    positions.push(rx * lean2, h2, rz * lean2);
    normals.push(0.0, 1.0, 0.0);
    uvs.push(0.5, 1.0);
    colors.push(c * 1.06, c * 1.08, c * 1.02);

    indices.push(
      baseIdx + 0, baseIdx + 1, baseIdx + 2,
      baseIdx + 1, baseIdx + 3, baseIdx + 2,
      baseIdx + 2, baseIdx + 3, baseIdx + 4
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(colors), 3));
  geo.setIndex(new THREE.Uint16BufferAttribute(new Uint16Array(indices), 1));
  geo.computeBoundingSphere();
  return geo;
}

export class GrassInstancer {
  /**
   * @param {object} [sharedUniforms] Shared uniforms from MaterialFactory (optional standalone fallback)
   */
  constructor(sharedUniforms = null) {
    this.sharedUniforms = sharedUniforms || {
      uTime: { value: 0.0 },
      uPlayerPos: { value: new THREE.Vector3(0, -9999, 0) },
      uSunDir: { value: new THREE.Vector3(0.42, 0.80, 0.43).normalize() },
      uSunColor: { value: new THREE.Color(0xfff7e8) },
      uSeasonTint: { value: new THREE.Vector3(1.01, 1.02, 1.0) },
      uNightFactor: { value: 0.0 },
      uGrassWindStrength: { value: 1.0 },
    };

    this.group = new THREE.Group();
    this.group.name = 'DioramaGrassGroup';

    this._baseGeometry = buildGrassTuftGeometry();
    this.material = createGrassMaterial(this.sharedUniforms);
    this._chunkMeshes = new Map(); // chunkKey -> THREE.InstancedMesh

    // Scratch transform objects for zero-allocation matrix composition
    this._dummyPos = new THREE.Vector3();
    this._dummyQuat = new THREE.Quaternion();
    this._dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._dummyScale = new THREE.Vector3();
    this._dummyMatrix = new THREE.Matrix4();
  }

  /**
   * Build a set of excluded "tx,ty" keys covering warps/doors and building entrances.
   */
  _buildExclusionSet(chunk, chunkData) {
    const excluded = new Set();

    const markRadius = (cx, cy, radius) => {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx >= 0 && nx < GRID_SIZE && ny >= 0 && ny < GRID_SIZE) {
            excluded.add(`${nx},${ny}`);
          }
        }
      }
    };

    // Exclude warp/door tiles and 1-tile clearance around them
    const warps =
      (chunk.events && Array.isArray(chunk.events.warps) && chunk.events.warps) ||
      (chunkData?.events && Array.isArray(chunkData.events.warps) && chunkData.events.warps) ||
      [];
    for (const w of warps) {
      const wx =
        w.local_x !== undefined
          ? w.local_x
          : (w.x !== undefined ? ((Math.floor(w.x) % GRID_SIZE) + GRID_SIZE) % GRID_SIZE : null);
      const wy =
        w.local_y !== undefined
          ? w.local_y
          : (w.y !== undefined ? ((Math.floor(w.y) % GRID_SIZE) + GRID_SIZE) % GRID_SIZE : null);
      if (wx !== null && wy !== null) {
        markRadius(wx, wy, 1);
      }
    }

    // Exclude tiles within 1 tile of building entrances/footprints
    const buildings =
      (Array.isArray(chunk.buildings) && chunk.buildings) ||
      (Array.isArray(chunkData?.buildings) && chunkData.buildings) ||
      [];
    for (const b of buildings) {
      if (typeof b.x !== 'number' || typeof b.z !== 'number') continue;
      // Building coordinates are in chunk-centered tile units [-16, +16]
      const btx = Math.floor(b.x + GRID_SIZE * 0.5);
      const bty = Math.floor(b.z + GRID_SIZE * 0.5);
      markRadius(btx, bty, 1);
    }

    return excluded;
  }

  /**
   * Populate 3D instanced grass for a loaded chunk (exactly 1 InstancedMesh draw call).
   *
   * @param {string} chunkKey
   * @param {object} chunk
   * @returns {THREE.InstancedMesh|null}
   */
  addChunk(chunkKey, chunk) {
    if (!chunkKey || !chunk) return null;
    if (this._chunkMeshes.has(chunkKey)) {
      this.removeChunk(chunkKey);
    }

    const chunkData = chunk.chunkData || chunk.data;
    const isInterior = Boolean(chunk.isInterior || chunkData?.area_info?.is_interior);
    if (isInterior || !chunkData || !Array.isArray(chunkData.tiles)) {
      return null;
    }

    const excluded = this._buildExclusionSet(chunk, chunkData);
    const grassTiles = [];
    for (const tile of chunkData.tiles) {
      if (!tile) continue;
      const beh = tile.behavior || 0;
      if (beh !== 2 && beh !== 3) continue;
      if (excluded.has(`${tile.x},${tile.y}`)) continue;
      grassTiles.push(tile);
    }

    if (grassTiles.length === 0) return null;

    const chunkSeedBase = ((chunk.chunkId || 0) * 73856093) ^ 0x9e3779b9;

    // Pre-count total tufts (4-5 per tall-grass tile)
    const tuftCounts = new Uint8Array(grassTiles.length);
    let totalInstances = 0;
    for (let i = 0; i < grassTiles.length; i++) {
      const t = grassTiles[i];
      const countSeed = chunkSeedBase ^ (t.x * 19349663) ^ (t.y * 83492791);
      const nTufts = seededRand(countSeed) > 0.45 ? 5 : 4;
      tuftCounts[i] = nTufts;
      totalInstances += nTufts;
    }

    // Clone the tiny 15-vertex tuft geometry so removeChunk can safely call mesh.geometry.dispose()
    const chunkGeo = this._baseGeometry.clone();
    const mesh = new THREE.InstancedMesh(chunkGeo, this.material, totalInstances);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;

    const worldX = chunk.worldX !== undefined ? chunk.worldX : (chunk.worldOffsetX || 0);
    const worldZ = chunk.worldZ !== undefined ? chunk.worldZ : (chunk.worldOffsetZ || 0);
    mesh.position.set(worldX, 0, worldZ);

    let instanceIdx = 0;
    for (let i = 0; i < grassTiles.length; i++) {
      const t = grassTiles[i];
      const nTufts = tuftCounts[i];
      const centerX = -HALF_CHUNK + (t.x + 0.5) * TILE_SIZE;
      const centerZ = -HALF_CHUNK + (t.y + 0.5) * TILE_SIZE;
      const baseY = elevationToWorldY(t.elevation || 0);

      for (let k = 0; k < nTufts; k++) {
        const s0 = chunkSeedBase ^ (t.x * 2654435761) ^ (t.y * 1597334677) ^ ((k + 1) * 2246822519);
        const rAngle = seededRand(s0 + 1);
        const rDist = seededRand(s0 + 2);
        const rRotY = seededRand(s0 + 3);
        const rScale = seededRand(s0 + 4);
        const rTiltX = seededRand(s0 + 5);
        const rTiltZ = seededRand(s0 + 6);

        // Stratified angular jitter inside the 16x16 tile
        const theta = ((k + rAngle * 0.75) / nTufts) * Math.PI * 2.0;
        const radius = 1.6 + rDist * 4.4;
        const px = centerX + Math.cos(theta) * radius;
        const pz = centerZ + Math.sin(theta) * radius;

        const scaleXZ = 0.8 + rScale * 0.45; // 0.80 .. 1.25
        const scaleY = 0.82 + seededRand(s0 + 7) * 0.43; // 0.82 .. 1.25

        this._dummyPos.set(px, baseY, pz);
        this._dummyEuler.set(
          (rTiltX - 0.5) * 0.20,
          rRotY * Math.PI * 2.0,
          (rTiltZ - 0.5) * 0.20
        );
        this._dummyQuat.setFromEuler(this._dummyEuler);
        this._dummyScale.set(scaleXZ, scaleY, scaleXZ);
        this._dummyMatrix.compose(this._dummyPos, this._dummyQuat, this._dummyScale);

        mesh.setMatrixAt(instanceIdx++, this._dummyMatrix);
      }
    }

    mesh.instanceMatrix.needsUpdate = true;
    // Set generous chunk-local bounding sphere for reliable frustum culling
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 64, 0), HALF_CHUNK * 1.6);

    this.group.add(mesh);
    this._chunkMeshes.set(chunkKey, mesh);
    return mesh;
  }

  /**
   * Remove a chunk's grass InstancedMesh and dispose its geometry.
   *
   * @param {string} chunkKey
   */
  removeChunk(chunkKey) {
    const mesh = this._chunkMeshes.get(chunkKey);
    if (!mesh) return;
    this.group.remove(mesh);
    mesh.geometry.dispose();
    if (typeof mesh.dispose === 'function') {
      mesh.dispose();
    }
    this._chunkMeshes.delete(chunkKey);
  }

  /**
   * Update per-frame wind time, player step-bend position, season tint, and lighting state.
   *
   * @param {number} time
   * @param {object|null} playerPos
   * @param {string} season
   * @param {object} [lightingState]
   */
  update(time, playerPos, season = 'spring', lightingState = {}) {
    const isClassic = lightingState?.visualStyle === 'classic';
    const inInterior = Boolean(lightingState?.inInterior);
    this.group.visible = !isClassic && !inInterior;

    this.sharedUniforms.uTime.value = time;

    if (playerPos && typeof playerPos.x === 'number' && typeof playerPos.z === 'number') {
      this.sharedUniforms.uPlayerPos.value.set(
        playerPos.x,
        typeof playerPos.y === 'number' ? playerPos.y : 0.0,
        playerPos.z
      );
    } else {
      this.sharedUniforms.uPlayerPos.value.set(0, -9999, 0);
    }

    const sTint = SEASON_TINTS[season] || SEASON_TINTS.spring;
    this.sharedUniforms.uSeasonTint.value.set(sTint[0], sTint[1], sTint[2]);

    if (lightingState?.sunDir) {
      this.sharedUniforms.uSunDir.value.copy(lightingState.sunDir).normalize();
    }
    if (lightingState?.sunColor) {
      this.sharedUniforms.uSunColor.value.copy(lightingState.sunColor);
    }
    if (lightingState?.uNightFactor !== undefined) {
      this.sharedUniforms.uNightFactor.value = lightingState.uNightFactor;
    }
  }

  getChunkCount() {
    return this._chunkMeshes.size;
  }

  dispose() {
    for (const key of Array.from(this._chunkMeshes.keys())) {
      this.removeChunk(key);
    }
    this._baseGeometry?.dispose();
    this._baseGeometry = null;
    this.material?.dispose();
    this.material = null;
  }
}
