/**
 * MaterialFactory — Centralized Ref-Counted Texture & Diorama Material Manager
 *
 * Responsibilities:
 * - Reference-counted texture cache shared across chunks & buildings (diffuse, normal, emissive)
 * - Graceful Sprint 2A contract support: tex.hd_url, tex.normal_url, tex.emissive_url,
 *   tex.has_emissive, tex.is_foliage_tex, batch.is_foliage, batch.foliage_center
 * - Shader patching via dioramaShaders.js (matte terrain micro-grain, fluffy foliage, stylized water)
 * - Dynamic night/sunset/cave emissive glow animation for selective HDR Bloom (>1.15)
 * - Single per-frame shared uniform update (uTime, uSunDir, uSkyColor, uSeasonTint, uNightFactor)
 */

import * as THREE from '../../vendor/three-diorama.js';
import {
  patchTerrainMaterial,
  patchFoliageMaterial,
  patchWaterMaterial,
} from './shaders/dioramaShaders.js';

const WATER_REGEX = /(water|mizu|umi|river|sea|lake|pond|nami|kawa|ike|suimen|pool|wave|wtr)/i;
const KAGE_REGEX = /(kage|shadow)/i;
const FOLIAGE_REGEX = /(tree|leaf|leaves|ha_|kusa|bush|foliage|canopy|mori|wood_l|hana|flower|shrub|ivy)/i;

export const SEASON_TINTS = {
  spring: [1.01, 1.02, 1.00],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.08, 0.95, 0.84],
  winter: [0.92, 0.98, 1.08],
};

function createNeutralPlaceholderCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#dde2ea';
  ctx.fillRect(0, 0, 2, 2);
  return canvas;
}

export class MaterialFactory {
  /**
   * @param {number} maxAniso
   * @param {object} [initialSettings]
   */
  constructor(maxAniso = 4, initialSettings = {}) {
    this.maxAniso = Math.max(1, Math.min(4, maxAniso || 1));
    this.settings = {
      visualStyle: initialSettings.visualStyle || 'natural',
      pixelFilter: initialSettings.pixelFilter || 'sharp',
      season: initialSettings.season || 'spring',
      animatedWater: initialSettings.animatedWater !== false,
    };

    // Shared uniforms referenced by all patched shaders & GrassInstancer
    this.sharedUniforms = {
      uTime: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(0.42, 0.80, 0.43).normalize() },
      uSunColor: { value: new THREE.Color(0xfff7e8) },
      uSkyColor: { value: new THREE.Color(0x8ec5fc) },
      uSeasonTint: { value: new THREE.Vector3(1.01, 1.02, 1.0) },
      uNightFactor: { value: 0.0 },
      uMicroGrainStrength: { value: this.settings.visualStyle === 'classic' ? 0.0 : 1.0 },
      uFoliageWindStrength: { value: this.settings.visualStyle === 'classic' ? 0.0 : 1.0 },
      uAnimatedWater: { value: this.settings.animatedWater ? 1.0 : 0.0 },
      uGrassWindStrength: { value: this.settings.visualStyle === 'classic' ? 0.0 : 1.0 },
      uPlayerPos: { value: new THREE.Vector3(0, -9999, 0) },
    };

    this._elapsed = 0.0;
    this._currentEmissiveIntensity = 0.0;

    // Ref-counted texture cache: key -> record
    this._textureCache = new Map();
    // Active entries for season / style updates
    this._activeEntries = new Set();
    // Tracked emissive materials for O(E) night-glow updates
    this._emissiveMaterials = new Set();

    // Neutral placeholder while async images decode
    this._placeholderTex = new THREE.CanvasTexture(createNeutralPlaceholderCanvas());
    this._placeholderTex.colorSpace = THREE.SRGBColorSpace;
    this._placeholderTex.needsUpdate = true;

    // Scratch canvas for alpha cutout vs translucent classification
    this._alphaProbeCanvas = null;
    this._alphaProbeCtx = null;
  }

  // -------------------------------------------------------------------------
  // Settings & Filtering
  // -------------------------------------------------------------------------

  setSettings(opts = {}) {
    const prevStyle = this.settings.visualStyle;
    const prevFilter = this.settings.pixelFilter;
    const prevSeason = this.settings.season;

    if (opts.visualStyle !== undefined) this.settings.visualStyle = opts.visualStyle;
    if (opts.pixelFilter !== undefined) this.settings.pixelFilter = opts.pixelFilter;
    if (opts.season !== undefined) this.settings.season = opts.season;
    if (opts.animatedWater !== undefined) this.settings.animatedWater = Boolean(opts.animatedWater);

    const isClassic = this.settings.visualStyle === 'classic';
    this.sharedUniforms.uMicroGrainStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uFoliageWindStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uGrassWindStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uAnimatedWater.value = this.settings.animatedWater ? 1.0 : 0.0;

    if (prevFilter !== this.settings.pixelFilter || prevStyle !== this.settings.visualStyle) {
      this._refreshAllTextureFilters();
    }
    if (prevSeason !== this.settings.season) {
      this._refreshSeasonMaterials();
    }
  }

  _applyTextureFilter(texture, role = 'diffuse') {
    if (role === 'normal') {
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.needsUpdate = true;
      return;
    }

    const mode = this.settings.visualStyle === 'classic' ? 'nearest' : this.settings.pixelFilter;
    if (mode === 'linear') {
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
    } else if (mode === 'nearest') {
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
    } else {
      // 'sharp': crisp pixel-art magnification + mipmapped anisotropic distance filtering
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
    }
    texture.needsUpdate = true;
  }

  _refreshAllTextureFilters() {
    for (const rec of this._textureCache.values()) {
      if (rec.ready && rec.texture) {
        this._applyTextureFilter(rec.texture, rec.role);
      }
    }
  }

  _refreshSeasonMaterials() {
    const sTint = SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring;
    this.sharedUniforms.uSeasonTint.value.set(sTint[0], sTint[1], sTint[2]);
    for (const entry of this._activeEntries) {
      if (!entry.isInterior && entry.material) {
        entry.material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
      }
    }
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

  // -------------------------------------------------------------------------
  // Ref-Counted Texture Cache (Diffuse / Normal / Emissive)
  // -------------------------------------------------------------------------

  _buildTexCacheKey(url, role, texMeta, isWater) {
    const rs = texMeta?.repeat_s ? 1 : 0;
    const rt = texMeta?.repeat_t ? 1 : 0;
    const fs = texMeta?.flip_s ? 1 : 0;
    const ft = texMeta?.flip_t ? 1 : 0;
    return `${role}|${url}|${rs}${rt}${fs}${ft}|${isWater ? 1 : 0}`;
  }

  _applyTextureToEntry(entry, record) {
    if (!entry || !entry.material) return;
    if (record.role === 'diffuse') {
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
    } else if (record.role === 'normal') {
      entry.material.normalMap = record.texture;
      entry.material.normalScale.set(0.35, 0.35);
      entry.material.needsUpdate = true;
    } else if (record.role === 'emissive') {
      entry.material.emissiveMap = record.texture;
      entry.material.emissive.setHex(0xffffff);
      entry.material.emissiveIntensity = this._currentEmissiveIntensity;
      this._emissiveMaterials.add(entry.material);
      entry.material.needsUpdate = true;
    }
  }

  /**
   * Acquire a reference-counted texture by URL and role ('diffuse' | 'normal' | 'emissive').
   * Supports graceful fallbackUrl if primary URL (e.g. hd_url) fails to load.
   */
  acquireTexture(url, options = {}) {
    if (!url) return null;
    const {
      role = 'diffuse',
      texMeta = null,
      isWater = false,
      fallbackUrl = null,
      entry = null,
    } = options;

    const key = this._buildTexCacheKey(url, role, texMeta, isWater);
    let record = this._textureCache.get(key);

    if (record) {
      record.refCount++;
      if (entry) {
        if (record.ready && record.texture) {
          this._applyTextureToEntry(entry, record);
        } else {
          if (role === 'diffuse') entry.material.map = this._placeholderTex;
          record.waitingEntries.add(entry);
        }
      }
      return key;
    }

    record = {
      key,
      url,
      role,
      texture: null,
      alphaMode: 'cutout',
      refCount: 1,
      ready: false,
      isWater: role === 'diffuse' && isWater,
      waitingEntries: new Set(),
    };
    if (entry) {
      if (role === 'diffuse') entry.material.map = this._placeholderTex;
      record.waitingEntries.add(entry);
    }
    this._textureCache.set(key, record);

    const loadImg = (srcUrl, allowFallback) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (this._textureCache.get(key) !== record) return;
        const alphaMode = role === 'diffuse' ? this._classifyImageAlpha(img) : 'cutout';
        const texture = new THREE.Texture(img);
        texture.colorSpace = role === 'normal' ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        texture.flipY = false;
        texture.wrapS = texMeta?.repeat_s
          ? (texMeta.flip_s ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
          : THREE.ClampToEdgeWrapping;
        texture.wrapT = texMeta?.repeat_t
          ? (texMeta.flip_t ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
          : THREE.ClampToEdgeWrapping;
        texture.anisotropy = this.maxAniso;
        texture.generateMipmaps = true;
        this._applyTextureFilter(texture, role);

        record.texture = texture;
        record.alphaMode = alphaMode;
        record.ready = true;
        for (const waiting of record.waitingEntries) {
          this._applyTextureToEntry(waiting, record);
        }
        record.waitingEntries.clear();
      };
      img.onerror = () => {
        if (allowFallback && fallbackUrl && fallbackUrl !== srcUrl && this._textureCache.get(key) === record) {
          loadImg(fallbackUrl, false);
        } else {
          record.waitingEntries.clear();
        }
      };
      img.src = srcUrl;
    };

    loadImg(url, Boolean(fallbackUrl));
    return key;
  }

  /**
   * Release one reference to a cached texture, disposing GPU memory when refCount reaches 0.
   */
  releaseTexture(key, entry = null) {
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
  // Material Creation & Release for Chunk / Building Batches
  // -------------------------------------------------------------------------

  /**
   * Build a configured diorama MeshStandardMaterial & entry descriptor for a mesh3d batch.
   */
  createBatchEntry(batch, texMeta, options = {}) {
    const isInterior = Boolean(options.isInterior);
    const season = options.season || this.settings.season;

    const matName = `${batch.material_name || ''} ${batch.tex_name || ''}`;
    const fullMatName = `${matName} ${texMeta?.name || ''}`;
    const isWater = WATER_REGEX.test(fullMatName);
    const isKage = KAGE_REGEX.test(fullMatName);
    const isFoliage = Boolean(
      batch.is_foliage ||
      texMeta?.is_foliage_tex ||
      (!isWater && !isKage && FOLIAGE_REGEX.test(fullMatName))
    );
    const foliageCenter =
      Array.isArray(batch.foliage_center) && batch.foliage_center.length === 3
        ? batch.foliage_center
        : [0, 0, 0];

    const rawAlpha = batch.alpha !== undefined ? batch.alpha : 31;
    const alphaNorm = rawAlpha > 1 ? Math.min(1.0, rawAlpha / 31.0) : rawAlpha;
    const isTranslucent = alphaNorm > 0.02 && alphaNorm < 0.96;
    const alpha = alphaNorm <= 0.02 ? 1.0 : alphaNorm;

    const material = new THREE.MeshStandardMaterial({
      map: null,
      roughness: isWater ? 0.24 : (isFoliage ? 0.82 : 0.86),
      metalness: isWater ? 0.06 : 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: isTranslucent,
      opacity: alpha,
      alphaTest: isTranslucent ? 0.01 : 0.5,
      depthWrite: !isTranslucent,
    });

    if (!isInterior) {
      const sTint = SEASON_TINTS[season] || SEASON_TINTS.spring;
      material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
    }

    // Apply stylized diorama shader hook by surface class
    if (isWater) {
      patchWaterMaterial(material, this.sharedUniforms);
    } else if (isFoliage) {
      patchFoliageMaterial(material, this.sharedUniforms, foliageCenter);
    } else if (!isKage) {
      patchTerrainMaterial(material, this.sharedUniforms);
    }

    const entry = {
      geometry: null,
      material,
      texKey: null,
      normalTexKey: null,
      emissiveTexKey: null,
      isWater,
      isKage,
      isFoliage,
      baseOpacity: alpha,
      isTranslucent,
      isInterior,
      meshes: new Set(),
      triangleCount: Math.floor((batch.indices?.length || 0) / 3),
    };

    if (texMeta && (texMeta.hd_url || texMeta.url)) {
      const useNaturalHD = this.settings.visualStyle === 'natural';
      const diffuseUrl = useNaturalHD ? (texMeta.hd_url || texMeta.url) : texMeta.url;
      const fallbackUrl = diffuseUrl !== texMeta.url ? texMeta.url : null;

      entry.texKey = this.acquireTexture(diffuseUrl, {
        role: 'diffuse',
        texMeta,
        isWater,
        fallbackUrl,
        entry,
      });

      if (useNaturalHD && texMeta.normal_url && !isWater && !isKage) {
        entry.normalTexKey = this.acquireTexture(texMeta.normal_url, {
          role: 'normal',
          texMeta,
          isWater: false,
          entry,
        });
      }

      if (texMeta.has_emissive && texMeta.emissive_url) {
        entry.emissiveTexKey = this.acquireTexture(texMeta.emissive_url, {
          role: 'emissive',
          texMeta,
          isWater: false,
          entry,
        });
      }
    }

    this._activeEntries.add(entry);
    return entry;
  }

  /**
   * Release a batch entry's material and all associated texture references.
   */
  releaseBatchEntry(entry) {
    if (!entry) return;
    this._activeEntries.delete(entry);
    if (entry.material) {
      this._emissiveMaterials.delete(entry.material);
      entry.material.dispose();
    }
    this.releaseTexture(entry.texKey, entry);
    this.releaseTexture(entry.normalTexKey, entry);
    this.releaseTexture(entry.emissiveTexKey, entry);
  }

  // -------------------------------------------------------------------------
  // Per-Frame Uniform & Emissive Animation Update
  // -------------------------------------------------------------------------

  /**
   * Update shared diorama uniforms, animated water UVs, and night/cave emissive glow.
   *
   * @param {number} dt
   * @param {object} lightingState
   * @param {string} season
   */
  update(dt, lightingState = {}, season = this.settings.season) {
    this._elapsed += dt;
    this.sharedUniforms.uTime.value = this._elapsed;

    const isClassic = (lightingState.visualStyle || this.settings.visualStyle) === 'classic';
    const animatedWater =
      lightingState.animatedWater !== undefined
        ? Boolean(lightingState.animatedWater)
        : this.settings.animatedWater;

    this.sharedUniforms.uMicroGrainStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uFoliageWindStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uGrassWindStrength.value = isClassic ? 0.0 : 1.0;
    this.sharedUniforms.uAnimatedWater.value = animatedWater ? 1.0 : 0.0;

    if (lightingState.sunDir) {
      this.sharedUniforms.uSunDir.value.copy(lightingState.sunDir).normalize();
    }
    if (lightingState.sunColor) {
      this.sharedUniforms.uSunColor.value.copy(lightingState.sunColor);
    }
    if (lightingState.skyColor) {
      this.sharedUniforms.uSkyColor.value.copy(lightingState.skyColor);
    }

    const sTint = lightingState.inInterior
      ? [1.0, 1.0, 1.0]
      : (SEASON_TINTS[season] || SEASON_TINTS.spring);
    this.sharedUniforms.uSeasonTint.value.set(sTint[0], sTint[1], sTint[2]);

    // Compute night factor & target emissive intensity
    const tod = lightingState.timeOfDay || 'day';
    const starFactor = Number(lightingState.starFactor) || 0.0;
    const inInterior = Boolean(lightingState.inInterior);
    const isCave = Boolean(lightingState.isCave);

    let nightFactor = 0.0;
    let targetEmissive = 0.0;

    if (isCave || inInterior) {
      nightFactor = isCave ? 0.85 : 0.2;
      targetEmissive = 1.9;
    } else if (tod === 'night') {
      nightFactor = 1.0;
      targetEmissive = 1.9;
    } else if (tod === 'sunset') {
      nightFactor = 0.45;
      targetEmissive = 1.1;
    } else if (tod === 'auto') {
      nightFactor = starFactor;
      targetEmissive = starFactor > 0.5 ? 1.9 : (starFactor > 0.05 ? 1.1 : 0.0);
    } else {
      nightFactor = 0.0;
      targetEmissive = 0.0;
    }

    if (isClassic) {
      targetEmissive *= 0.35;
    }

    this.sharedUniforms.uNightFactor.value = nightFactor;

    // Smoothly approach target emissive intensity for HDR Bloom (>1.15)
    const blend = 1.0 - Math.exp(-Math.min(dt, 0.1) * 6.0);
    this._currentEmissiveIntensity += (targetEmissive - this._currentEmissiveIntensity) * blend;

    for (const mat of this._emissiveMaterials) {
      mat.emissiveIntensity = this._currentEmissiveIntensity;
    }

    // Gently scroll water diffuse texture UVs
    if (animatedWater) {
      for (const rec of this._textureCache.values()) {
        if (rec.isWater && rec.ready && rec.texture) {
          rec.texture.offset.x = (this._elapsed * 0.065) % 1.0;
          rec.texture.offset.y = (this._elapsed * 0.042) % 1.0;
        }
      }
    }
  }

  getLoadedTextureCount() {
    let count = 0;
    for (const rec of this._textureCache.values()) {
      if (rec.ready) count++;
    }
    return count;
  }

  dispose() {
    for (const rec of this._textureCache.values()) {
      if (rec.texture) rec.texture.dispose();
      rec.waitingEntries.clear();
    }
    this._textureCache.clear();
    this._activeEntries.clear();
    this._emissiveMaterials.clear();
    this._placeholderTex?.dispose();
    this._placeholderTex = null;
  }
}
