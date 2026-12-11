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
 * - Modular CharacterSystem for expressive 3D chibi player, NPCs & running dust particles
 */

import * as THREE from '../../vendor/three-diorama.js';
import { HALF_CHUNK, TILE_SIZE, GRID_SIZE } from '../streamer.js';
import { elevationToWorldY } from '../physics.js';
import { LightingRig } from './LightingRig.js';
import { PostFXPipeline } from './PostFXPipeline.js';
import { CameraRig } from './CameraRig.js';
import { MaterialFactory } from './MaterialFactory.js';
import { GrassInstancer } from './GrassInstancer.js';
import { CharacterSystem } from './CharacterSystem.js';

const CAVE_NAME_REGEX = /(cave|cueva|cavern|tunnel|electrorroca|chargestone|wellspring|mistralton|twist|relic|abyssal|clay|seaside|reversal|victory|mine|ruin)/i;
const MAX_GPU_UPLOAD_MS = 2.0;

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function resolveBuildingRotationRad(b) {
  if (typeof b.rotation === 'number') return (b.rotation / 65536.0) * Math.PI * 2.0;
  if (typeof b.rotation_rad === 'number') return b.rotation_rad;
  if (typeof b.rotation_deg === 'number') return (b.rotation_deg * Math.PI) / 180.0;
  return 0;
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
    this.materialFactory = null;
    this.grassInstancer = null;
    this.maxAniso = 1;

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

    // Expressive 3D Character System (delegated to CharacterSystem.js)
    this.characterSystem = null;

    // Fallback 2.5D Sprite Resources
    this._fallbackGroup = new THREE.Group();
    this._playerSpriteMat = null;
    this._npcSpriteMat = null;
    this._spriteGeo = null;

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
    this.materialFactory = new MaterialFactory(this.maxAniso, this.settings);
    this.grassInstancer = new GrassInstancer(this.materialFactory.sharedUniforms);
    this.scene.add(this.grassInstancer.group);

    this._initSharedAssets();
    this.resize();
    this._syncPostFXOptions(false);
    return this;
  }

  _initSharedAssets() {
    this.characterSystem = new CharacterSystem(
      this.materialFactory.sharedUniforms,
      this.characterGroup
    );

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

    // Populate single-draw-call 3D instanced tall grass for this chunk
    this.grassInstancer?.addChunk(chunk.key, chunk);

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
    this.grassInstancer?.removeChunk(rec.key);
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
  // Expressive 3D Chibi Characters (delegated to CharacterSystem)
  // -------------------------------------------------------------------------

  _updateCharacters(dt, playerState, activeChunks, npcStates = null) {
    const use3D = Boolean(this.settings.characters3D);
    this._fallbackGroup.visible = !use3D;
    this.characterSystem?.setVisible(use3D);

    if (!use3D) {
      return this._updateFallback25DSprites(playerState, activeChunks, npcStates);
    }

    return this.characterSystem
      ? this.characterSystem.update(dt, playerState, npcStates, activeChunks)
      : 0;
  }

  _updateFallback25DSprites(playerState, activeChunks, npcStates = null) {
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

    if (Array.isArray(npcStates)) {
      for (const npc of npcStates) {
        addBillboard(npc.x, npc.y, npc.z, 18, 27, this._npcSpriteMat);
      }
      return count;
    }

    for (const chunk of activeChunks) {
      const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (const npc of npcs) {
        if (!chunk.isInterior && npc.matrix_x !== undefined && (npc.matrix_x !== chunk.mx || npc.matrix_y !== chunk.my)) continue;
        const localTx = npc.local_x !== undefined ? npc.local_x : ((npc.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const localTy = npc.local_y !== undefined ? npc.local_y : ((npc.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const nwx = chunk.worldX - HALF_CHUNK + (localTx + 0.5) * TILE_SIZE;
        const nwz = chunk.worldZ - HALF_CHUNK + (localTy + 0.5) * TILE_SIZE;
        const elevInput =
          npc.elevation_raw === 0 || npc.elevation === 0
            ? 0
            : (npc.elevation_raw ?? npc.elevation ?? 0);
        const nwy = elevationToWorldY(elevInput, chunk, localTx, localTy);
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
    const isCave = this._isCaveActive(activeChunks);

    // 1. Reconcile streamed world chunks, buildings & 3D instanced grass (time-sliced GPU uploads)
    this._syncActiveChunks(activeChunks, playerState);
    this.buildingsGroup.visible = Boolean(this.settings.showBuildings);
    this.overlayGroup.visible = Boolean(this.settings.showCollisionOverlay);

    // 2. Update expressive 3D characters, NPCs & running dust particles
    const charsRendered = this._updateCharacters(clampedDt, playerState, activeChunks, npcStates);

    // 3. Update CameraRig with smooth exponential damping & indoor framing
    this.cameraRig.update(clampedDt, playerState, {
      cameraMode: this.settings.cameraMode,
      cameraZoom: this.settings.cameraZoom,
      inInterior,
      activeChunks,
    });

    // 4. Update LightingRig (sky, fog, hemisphere bounce, texel-snapped shadow frustum)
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

    // 5. Update diorama shader uniforms, water ripples, night/cave emissive glow & 3D grass
    const lightingState = {
      timeOfDay: this.settings.timeOfDay,
      inInterior,
      isCave,
      sunDir: this.lightingRig._sunDirVec,
      sunColor: this.lightingRig.sunLight.color,
      skyColor: inInterior
        ? this.lightingRig.hemiLight.color
        : this.lightingRig._skyUniforms.uSkyHorizon.value,
      starFactor: this.lightingRig._skyUniforms.uStarFactor.value,
      visualStyle: this.settings.visualStyle,
      animatedWater: this.settings.animatedWater,
    };
    this.materialFactory?.update(clampedDt, lightingState, this.settings.season);
    this.grassInstancer?.update(this._elapsed, playerState, this.settings.season, lightingState);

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

    const texturesLoaded = this.materialFactory ? this.materialFactory.getLoadedTextureCount() : 0;
    const memInfo = this.renderer.info.memory || { geometries: 0, textures: 0 };

    this._stats = {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      chunksRendered,
      buildingsRendered,
      characters3DRendered: charsRendered,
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

    for (const rec of this._chunkRecords.values()) {
      this._disposeChunkRecord(rec);
    }
    this._chunkRecords.clear();

    for (const tpl of this._buildingTemplates.values()) {
      this._disposeBuildingTemplate(tpl);
    }
    this._buildingTemplates.clear();

    this.characterSystem?.dispose();
    this.characterSystem = null;

    this.grassInstancer?.dispose();
    this.grassInstancer = null;
    this.materialFactory?.dispose();
    this.materialFactory = null;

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
