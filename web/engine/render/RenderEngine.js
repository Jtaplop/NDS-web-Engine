/**
 * RenderEngine — Modular Three.js HDR Diorama Rendering Pipeline
 * Drop-in compatible API with HD3DRenderer (renderer3d.js).
 *
 * Features:
 * - Linear-sRGB color pipeline (ColorManagement + SRGBColorSpace + HalfFloat HDR)
 * - LightingRig with 2048x2048 PCFSoftShadowMap & light-space Texel Snapping
 * - PostFXPipeline with half-res N8AO, selective HDR Bloom (>1.15), Diorama Tilt-Shift, AgX & SMAA
 * - ROM polygon culling, cutout textures and vertex colors
 * - Reference-counted texture cache & deterministic chunk/building GPU resource disposal
 * - Modular CharacterSystem for expressive 3D chibi player, NPCs & running dust particles
 */

import * as THREE from '../../vendor/three-diorama.js';
import { HALF_CHUNK, TILE_SIZE } from '../streamer.js';
import { elevationToWorldY } from '../physics.js';
import { LightingRig } from './LightingRig.js';
import { PostFXPipeline } from './PostFXPipeline.js';
import { CameraRig } from './CameraRig.js';
import { MaterialFactory } from './MaterialFactory.js';
import { OverworldSpriteSystem } from './OverworldSpriteSystem.js';
import { CharacterSystem } from './CharacterSystem.js';

const CAVE_NAME_REGEX = /(cave|cueva|cavern|tunnel|electrorroca|chargestone|wellspring|mistralton|twist|relic|abyssal|clay|seaside|reversal|victory|mine|ruin)/i;
const MAX_GPU_UPLOAD_MS = 2.0;

function srgbToLinear(c) {
  const v = c <= 0 ? 0 : c >= 1 ? 1 : c;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function resolveBuildingRotationRad(b) {
  if (typeof b.rotation === 'number') return (b.rotation / 65536.0) * Math.PI * 2.0;
  if (typeof b.rotation_rad === 'number') return b.rotation_rad;
  if (typeof b.rotation_deg === 'number') return (b.rotation_deg * Math.PI) / 180.0;
  return 0;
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
      visualStyle: 'native',   // native (Authentic DS Pixel-Art) | diorama
      timeOfDay: 'day',        // morning | day | sunset | night | auto
      season: 'spring',        // spring | summer | autumn | winter
      showBuildings: true,
      enableShadows: false,
      animatedWater: true,
      enableFog: true,
      enableBloom: false,
      enableTiltShift: false,
      enableAO: false,
      characters3D: false,     // false = real ROM pixel-art OverworldSpriteSystem
      showCollisionOverlay: false,
      cameraMode: 'classic',   // classic | free | topdown
      cameraZoom: 1.0,
      pixelFilter: 'nearest',  // nearest (crisp pixel-art)
    };

    this.renderer = null;
    this.scene = null;
    this.cameraRig = null;
    this.lightingRig = null;
    this.postFX = null;
    this.materialFactory = null;
    this.overworldSprites = null;
    this.maxAniso = 1;
    this._playerSpriteId = 0;
    this._rustles = [];

    // Scene Graph Groups
    this.worldGroup = new THREE.Group();
    this.buildingsGroup = new THREE.Group();
    this.characterGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();

    // Caches & Resource Tracking
    this._chunkRecords = new Map();       // chunk.key -> { chunkId, group, buildingGroup, buildingSlots, entries, overlayMesh }
    this._buildingTemplates = new Map();  // tplKey -> { failed, refCount, entries }
    this._initialBootComplete = false;
    this._pendingUploadCount = 0;

    // Optional 3D Character System (lazy-created only if user enables characters3D)
    this.characterSystem = null;

    // Building loading placeholder resources
    this._placeholderGeo = null;
    this._placeholderMat = null;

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
      geometries: 0,
      textures: 0,
      pendingGpuUploads: 0,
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
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.info.autoReset = false;

    this.maxAniso = 1;

    this.scene = new THREE.Scene();
    this.scene.add(this.worldGroup);
    this.scene.add(this.buildingsGroup);
    this.scene.add(this.characterGroup);
    this.scene.add(this.overlayGroup);

    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth || 1280);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight || 800);

    this.cameraRig = new CameraRig(cssW / cssH);
    this.lightingRig = new LightingRig(this.scene);
    this.materialFactory = new MaterialFactory(this.maxAniso, this.settings);
    this.overworldSprites = new OverworldSpriteSystem(this.characterGroup);
    this.overworldSprites.setPlayerSpriteId(this._playerSpriteId);

    this._initSharedAssets();
    this.resize();
    return this;
  }

  _initSharedAssets() {
    const blade = document.createElement('canvas');
    blade.width = 6;
    blade.height = 5;
    const ctx = blade.getContext('2d');
    ctx.fillStyle = '#315839';
    ctx.fillRect(0, 1, 1, 2);
    ctx.fillRect(1, 2, 2, 2);
    ctx.fillRect(2, 4, 2, 1);
    ctx.fillRect(4, 1, 1, 3);
    ctx.fillStyle = '#71ad4c';
    ctx.fillRect(1, 1, 1, 2);
    ctx.fillRect(3, 2, 1, 2);
    ctx.fillStyle = '#bfda70';
    ctx.fillRect(4, 0, 2, 1);
    const map = new THREE.CanvasTexture(blade);
    map.colorSpace = THREE.SRGBColorSpace;
    map.minFilter = map.magFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    this._grassBlade = new THREE.SpriteMaterial({ map, transparent: true, alphaTest: 0.5, depthWrite: false });

    this._placeholderGeo = new THREE.BoxGeometry(28, 28, 28);
    this._placeholderGeo.translate(0, 14, 0);
    this._placeholderMat = new THREE.MeshBasicMaterial({
      color: 0x6ba8f2,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      fog: false,
    });
  }

  setPlayerSpriteId(spriteId) {
    const id = Number.isFinite(Number(spriteId)) ? Math.max(0, Math.floor(Number(spriteId))) : 0;
    this._playerSpriteId = id;
    this.overworldSprites?.setPlayerSpriteId(id);
  }

  spawnGrassRustle({ x, y, z }) {
    const tuft = new THREE.Group();
    tuft.position.set(x, y + 0.5, z);
    for (let i = 0; i < 3; i++) {
      const blade = new THREE.Sprite(this._grassBlade);
      blade.center.set(0.5, 0);
      blade.scale.set(5, 4, 1);
      blade.position.set((i - 1) * 4, 0, 4 - i % 2);
      blade.renderOrder = 4;
      tuft.add(blade);
    }
    this.characterGroup.add(tuft);
    this._rustles.push({ tuft, age: 0 });
  }

  _updateGrassRustles(dt) {
    for (let i = this._rustles.length - 1; i >= 0; i--) {
      const rustle = this._rustles[i];
      rustle.age += dt;
      if (rustle.age >= 0.25) {
        this.characterGroup.remove(rustle.tuft);
        this._rustles.splice(i, 1);
        continue;
      }
      const frame = Math.floor(rustle.age * 24);
      rustle.tuft.children.forEach((blade, j) => {
        blade.position.x = (j - 1) * (4 + frame);
        blade.position.y = Math.round(Math.sin(frame * Math.PI / 5) * (j === 1 ? 3 : 5));
        blade.position.z = 4 + (j % 2) * frame;
      });
    }
  }

  resize() {
    if (!this.renderer || !this.canvas) return;
    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(cssW, cssH, false);
    this.cameraRig?.setAspect(cssW, cssH);
    this.postFX?.setSize(cssW, cssH);
  }

  setHDSettings(opts = {}) {
    Object.assign(this.settings, opts);
    if (opts.cameraZoom !== undefined) {
      this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, Number(opts.cameraZoom) || 1.0));
    }
    if (opts.visualStyle === 'native' || opts.visualStyle === 'classic') {
      this.settings.pixelFilter = 'nearest';
    }
    if (this.renderer) {
      this.renderer.shadowMap.enabled = Boolean(this.settings.enableShadows && this.settings.visualStyle !== 'native');
    }

    this.materialFactory?.setSettings(this.settings);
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

  getCameraPitch() {
    return this.cameraRig ? this.cameraRig.getPitch() : 0.86;
  }

  getChunkGroundY(mx, my, tx, ty) {
    if (!this.streamer) return 0;
    const ch = this.streamer.getChunkAtMatrix(mx, my);
    const tile = this.streamer.getTileAt(mx, my, tx, ty);
    if (!tile) return 0;
    return elevationToWorldY(tile.elevation, ch, tx, ty);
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
  // Geometry & Material Builders for Chunks and Buildings
  // -------------------------------------------------------------------------

  _buildGeometryFromBatch(batch) {
    const positions = batch.positions instanceof Float32Array
      ? batch.positions
      : new Float32Array(batch.positions);
    const vertCount = positions.length / 3;

    const uvs = batch.uvs && batch.uvs.length === vertCount * 2
      ? (batch.uvs instanceof Float32Array ? batch.uvs : new Float32Array(batch.uvs))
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
    let indexAttr;
    if (useUint32) {
      const idxArr = batch.indices instanceof Uint32Array ? batch.indices : new Uint32Array(batch.indices);
      indexAttr = new THREE.Uint32BufferAttribute(idxArr, 1);
    } else {
      const idxArr = batch.indices instanceof Uint16Array ? batch.indices : new Uint16Array(batch.indices);
      indexAttr = new THREE.Uint16BufferAttribute(idxArr, 1);
    }
    geometry.setIndex(indexAttr);

    if (batch.normals && batch.normals.length === positions.length) {
      const normals = batch.normals instanceof Float32Array
        ? batch.normals
        : new Float32Array(batch.normals);
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      geometry.computeVertexNormals();
    }

    geometry.computeBoundingSphere();
    return geometry;
  }

  _buildBatchedMeshEntries(mesh3d, isInterior) {
    if (!mesh3d || !Array.isArray(mesh3d.batches) || !this.materialFactory) return [];

    const texMetaByKey = new Map();
    if (Array.isArray(mesh3d.textures)) {
      for (const t of mesh3d.textures) {
        if (t && t.tex_key) texMetaByKey.set(t.tex_key, t);
      }
    }

    const entries = [];
    for (const batch of mesh3d.batches) {
      if (!batch.positions || !batch.indices || batch.indices.length === 0) continue;

      const texMeta = batch.tex_key ? texMetaByKey.get(batch.tex_key) : null;
      const entry = this.materialFactory.createBatchEntry(batch, texMeta, {
        isInterior,
        season: this.settings.season,
      });
      entry.geometry = this._buildGeometryFromBatch(batch);
      entries.push(entry);
    }

    return entries;
  }

  // -------------------------------------------------------------------------
  // Chunk & Building Scene Reconciliation + Clean Disposal
  // -------------------------------------------------------------------------

  _syncActiveChunks(activeChunks, playerState = null) {
    const activeKeys = new Set();
    const pendingChunks = [];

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
        pendingChunks.push(chunk);
      }
    }

    // 1. Dispose any chunks evicted from the active streaming window immediately
    for (const [key, rec] of this._chunkRecords.entries()) {
      if (!activeKeys.has(key)) {
        this._disposeChunkRecord(rec);
        this._chunkRecords.delete(key);
      }
    }

    // 2. Time-sliced GPU upload budget (immediate on initial boot, 2.0 ms/frame during streaming)
    const startMs = performance.now();
    const isInitialBoot = !this._initialBootComplete;
    const budgetMs = isInitialBoot ? Infinity : MAX_GPU_UPLOAD_MS;
    let unitsProcessed = 0;

    if (pendingChunks.length > 1 && playerState) {
      const px = playerState.x || 0;
      const pz = playerState.z || 0;
      pendingChunks.sort((a, b) => {
        const da = (a.worldX - px) * (a.worldX - px) + (a.worldZ - pz) * (a.worldZ - pz);
        const db = (b.worldX - px) * (b.worldX - px) + (b.worldZ - pz) * (b.worldZ - pz);
        return da - db;
      });
    }

    let remainingChunks = pendingChunks.length;
    for (const chunk of pendingChunks) {
      if (unitsProcessed > 0 && performance.now() - startMs >= budgetMs) {
        break;
      }
      const rec = this._createChunkRecord(chunk);
      this._chunkRecords.set(chunk.key, rec);
      chunk.gpuDirty = false;
      unitsProcessed++;
      remainingChunks--;
    }

    // 3. Resolve pending buildings and collision overlays within remaining frame budget
    let remainingBuildings = 0;
    for (const chunk of activeChunks) {
      const rec = this._chunkRecords.get(chunk.key);
      if (!rec) continue;

      if (this.settings.showBuildings && !rec.allBuildingsPlaced) {
        const built = this._resolvePendingBuildingsForChunk(rec, startMs, budgetMs, unitsProcessed);
        unitsProcessed += built;
        if (!rec.allBuildingsPlaced) {
          for (const slot of rec.buildingSlots) {
            if (!slot.placed) remainingBuildings++;
          }
        }
      }

      if (this.settings.showCollisionOverlay && !rec.overlayMesh) {
        if (unitsProcessed === 0 || performance.now() - startMs < budgetMs) {
          rec.overlayMesh = this._createCollisionOverlayMesh(chunk);
          if (rec.overlayMesh) {
            rec.overlayMesh.position.set(chunk.worldX, 0, chunk.worldZ);
            this.overlayGroup.add(rec.overlayMesh);
          }
          unitsProcessed++;
        }
      }
    }

    this._pendingUploadCount = remainingChunks + remainingBuildings;
    if (isInitialBoot && this._chunkRecords.size > 0 && remainingChunks === 0) {
      this._initialBootComplete = true;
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

  _resolvePendingBuildingsForChunk(rec, startMs = 0, budgetMs = Infinity, priorUnits = 0) {
    if (!this.settings.showBuildings || rec.allBuildingsPlaced) return 0;

    let allDone = true;
    let unitsBuilt = 0;
    for (const slot of rec.buildingSlots) {
      if (slot.placed) continue;

      const tplKey = `${slot.isInterior ? 1 : 0}:${slot.packId ?? 'auto'}:${slot.modelId}`;
      const alreadyCached = this._buildingTemplates.has(tplKey);
      if (!alreadyCached && (priorUnits + unitsBuilt) > 0 && performance.now() - startMs >= budgetMs) {
        allDone = false;
        break;
      }

      const resolved = this._getOrBuildBuildingTemplate(slot.modelId, slot.isInterior, slot.packId);
      if (!resolved) {
        allDone = false;
        continue;
      }
      if (!alreadyCached) {
        unitsBuilt++;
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
    return unitsBuilt;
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
      const y = elevationToWorldY(t.elevation, chunk, t.x, t.y) + 1.2;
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

  disposeChunkGroup(rec) {
    this._disposeChunkRecord(rec);
  }

  _disposeChunkRecord(rec) {
    if (!rec) return;
    this.worldGroup.remove(rec.terrainGroup);
    rec.terrainGroup?.clear();
    for (const entry of rec.entries) {
      entry.meshes.clear();
      entry.geometry?.dispose();
      this.materialFactory?.releaseBatchEntry(entry);
    }
    rec.entries.length = 0;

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
          if (tpl.refCount === 0) {
            this._disposeBuildingTemplate(tpl);
            this._buildingTemplates.delete(slot.tplKey);
          }
        }
      }
      slot.meshGroup = null;
      slot.tplKey = null;
    }
    rec.buildingGroup?.clear();

    // Prune failed template sentinels so the map never grows unbounded
    if (this._buildingTemplates.size > 64) {
      for (const [k, tpl] of this._buildingTemplates.entries()) {
        if (tpl.failed && tpl.refCount === 0) {
          this._buildingTemplates.delete(k);
        }
      }
    }

    if (rec.overlayMesh) {
      this.overlayGroup.remove(rec.overlayMesh);
      rec.overlayMesh.geometry.dispose();
      rec.overlayMesh.material.dispose();
      rec.overlayMesh = null;
    }
  }

  _disposeBuildingTemplate(tpl) {
    for (const entry of tpl.entries) {
      entry.meshes.clear();
      entry.geometry?.dispose();
      this.materialFactory?.releaseBatchEntry(entry);
    }
  }

  // -------------------------------------------------------------------------
  // Authentic Gen 5 Pixel-Art Overworld Sprites (or optional 3D Characters)
  // -------------------------------------------------------------------------

  _updateCharacters(dt, playerState, activeChunks, npcStates = null) {
    const use3D = Boolean(this.settings.characters3D);

    if (use3D) {
      if (!this.characterSystem) {
        this.characterSystem = new CharacterSystem(
          this.materialFactory.sharedUniforms,
          this.characterGroup
        );
      }
      this.overworldSprites?.setVisible(false);
      this.characterSystem.setVisible(true);
      return this.characterSystem.update(dt, playerState, npcStates, activeChunks);
    }

    this.characterSystem?.setVisible(false);
    this.overworldSprites?.setVisible(true);
    if (Array.isArray(npcStates)) {
      for (let i = 0; i < npcStates.length; i++) {
        const npc = npcStates[i];
        if (npc && (typeof npc.y !== 'number' || !Number.isFinite(npc.y))) {
          if (npc.mx !== undefined && npc.my !== undefined && npc.tx !== undefined && npc.ty !== undefined) {
            npc.y = this.getChunkGroundY(npc.mx, npc.my, npc.tx, npc.ty);
          }
        }
      }
    }
    const camYaw = this.getCameraYaw();
    const camPitch = this.getCameraPitch();
    return this.overworldSprites
      ? this.overworldSprites.update(dt, playerState, npcStates, activeChunks, camYaw, camPitch)
      : 0;
  }

  // -------------------------------------------------------------------------
  // Main Render Loop
  // -------------------------------------------------------------------------

  _isInteriorActive(activeChunks, playerState) {
    if (this.streamer && this.streamer.isInteriorMode()) return true;
    const focus = playerState && this.streamer?.getChunkAtMatrix(playerState.mx, playerState.my);
    if (focus) return Boolean(focus.isInterior || focus.data?.area_info?.is_interior);
    for (const ch of activeChunks) {
      if (ch.isInterior || ch.data?.area_info?.is_interior) return true;
    }
    return false;
  }

  _isCaveActive(activeChunks) {
    for (const ch of activeChunks) {
      const loc =
        ch.cell?.location_name ||
        ch.data?.headers?.[0]?.location_name ||
        ch.data?.area_info?.name ||
        '';
      if (loc && CAVE_NAME_REGEX.test(loc)) return true;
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

  render(dt, playerState, npcStates = null) {
    if (!this.renderer) return this._stats;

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
    const inInterior = this._isInteriorActive(activeChunks, playerState);
    const isCave = this._isCaveActive(activeChunks);

    // 1. Reconcile streamed world chunks & buildings (time-sliced GPU uploads)
    this._syncActiveChunks(activeChunks, playerState);
    this.buildingsGroup.visible = Boolean(this.settings.showBuildings);
    this.overlayGroup.visible = Boolean(this.settings.showCollisionOverlay);

    // 2. Update CameraRig with tight Gen 5 DS framing
    this.cameraRig.update(clampedDt, playerState, {
      cameraMode: this.settings.cameraMode,
      cameraZoom: this.settings.cameraZoom,
      inInterior,
    });

    // 3. Update LightingRig (clean outdoor sky / interior #0A0D14 backdrop & time-of-day tint)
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

    // 4. Update native time-of-day tint, animated water UV scroll & sprite tinting
    const nativeTint = this.lightingRig.getNativeTintColor();
    const lightingState = {
      timeOfDay: this.settings.timeOfDay,
      autoCyclePhase: this.lightingRig.autoCyclePhase,
      nativeTint,
      inInterior,
      isCave,
      sunDir: this.lightingRig._sunDirVec,
      sunColor: this.lightingRig.sunLight.color,
      skyColor: inInterior
        ? this.lightingRig._interiorBgColor
        : this.lightingRig._nativeSkyColor,
      starFactor: this.lightingRig._skyUniforms.uStarFactor.value,
      visualStyle: this.settings.visualStyle,
      animatedWater: this.settings.animatedWater,
    };
    this.materialFactory?.update(clampedDt, lightingState, this.settings.season);
    this.overworldSprites?.setTintColor(nativeTint);

    // 5. Update authentic pixel-art overworld sprites (player + NPCs, camera-relative facing)
    const charsRendered = this._updateCharacters(clampedDt, playerState, activeChunks, npcStates);
    this._updateGrassRustles(clampedDt);

    // 6. Direct Crisp Fullscreen Render (bypasses N8AO/Bloom/TiltShift in default 'native' mode)
    this.renderer.info.reset();
    if (this.settings.visualStyle === 'native' || this.settings.visualStyle === 'classic') {
      this.renderer.render(this.scene, this.cameraRig.camera);
    } else {
      if (!this.postFX) {
        this.postFX = new PostFXPipeline(this.renderer, this.scene, this.cameraRig.camera);
        this.resize();
      }
      this._syncPostFXOptions(inInterior);
      this.postFX.render(clampedDt);
    }

    // 7. Collect telemetry stats
    let chunksRendered = 0;
    let buildingsRendered = 0;
    for (const rec of this._chunkRecords.values()) {
      chunksRendered++;
      for (const slot of rec.buildingSlots) {
        if (slot.placed && this.settings.showBuildings) buildingsRendered++;
      }
    }

    const texturesLoaded = this.materialFactory ? this.materialFactory.getLoadedTextureCount() : 0;
    const overworldSpritesLoaded = this.overworldSprites ? this.overworldSprites.getLoadedSheetCount() : 0;
    const memInfo = this.renderer.info.memory || { geometries: 0, textures: 0 };

    this._stats = {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      chunksRendered,
      buildingsRendered,
      characters3DRendered: charsRendered,
      overworldSpritesLoaded,
      texturesLoaded,
      geometries: memInfo.geometries || 0,
      textures: memInfo.textures || 0,
      pendingGpuUploads: this._pendingUploadCount,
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
    this.postFX = null;

    for (const rec of this._chunkRecords.values()) {
      this._disposeChunkRecord(rec);
    }
    this._chunkRecords.clear();

    for (const tpl of this._buildingTemplates.values()) {
      this._disposeBuildingTemplate(tpl);
    }
    this._buildingTemplates.clear();

    this.overworldSprites?.dispose();
    this.overworldSprites = null;

    this.characterSystem?.dispose();
    this.characterSystem = null;

    this.materialFactory?.dispose();
    this.materialFactory = null;

    this._placeholderGeo?.dispose();
    this._placeholderMat?.dispose();
    for (const { tuft } of this._rustles) this.characterGroup.remove(tuft);
    this._rustles.length = 0;
    this._grassBlade?.map.dispose();
    this._grassBlade?.dispose();

    this.renderer?.dispose();
    this.renderer = null;
  }
}
