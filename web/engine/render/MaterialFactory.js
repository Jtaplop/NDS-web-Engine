/**
 * MaterialFactory — Authentic Native Pixel-Art Pokémon Black/White Material & Texture Manager
 *
 * Responsibilities:
 * - Reference-counted texture cache shared across chunks & buildings
 * - Loads ORIGINAL ROM pixel-art textures (tex.url) with THREE.NearestFilter & generateMipmaps = false
 * - Clean MeshLambertMaterial (vertexColors: true, DoubleSide, alphaTest: 0.1, zero plastic specular)
 * - Subtle animated UV scroll ONLY for water textures (pure pixel-art water movement)
 * - Gentle night/cave window emissive glow & authentic Gen 5 season tinting
 */

import * as THREE from '../../vendor/three-diorama.js';

const WATER_REGEX = /(water|mizu|umi|river|sea|lake|pond|nami|kawa|ike|suimen|pool|wave|wtr)/i;
const KAGE_REGEX = /(kage|shadow)/i;

export const SEASON_TINTS = {
  spring: [1.00, 1.01, 1.00],
  summer: [1.03, 1.01, 0.96],
  autumn: [1.06, 0.95, 0.85],
  winter: [0.93, 0.98, 1.06],
};

export const NATIVE_TOD_TINTS = {
  morning: 0xffe2c4,
  day: 0xffffff,
  sunset: 0xffb884,
  night: 0x7a90c8,
};

const AUTO_TOD_STAGES = ['night', 'morning', 'day', 'sunset', 'night'];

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
  constructor(maxAniso = 1, initialSettings = {}) {
    this.maxAniso = Math.max(1, Math.min(4, maxAniso || 1));
    this.settings = {
      visualStyle: initialSettings.visualStyle || 'native',
      pixelFilter: initialSettings.pixelFilter || 'nearest',
      season: initialSettings.season || 'spring',
      animatedWater: initialSettings.animatedWater !== false,
    };

    // Shared uniforms kept for backwards compatibility with optional subsystems
    this.sharedUniforms = {
      uTime: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(0.42, 0.80, 0.43).normalize() },
      uSunColor: { value: new THREE.Color(0xfff7e8) },
      uSkyColor: { value: new THREE.Color(0x8ec5fc) },
      uSeasonTint: { value: new THREE.Vector3(1.0, 1.01, 1.0) },
      uNightFactor: { value: 0.0 },
      uMicroGrainStrength: { value: 0.0 },
      uFoliageWindStrength: { value: 0.0 },
      uAnimatedWater: { value: this.settings.animatedWater ? 1.0 : 0.0 },
      uGrassWindStrength: { value: 0.0 },
      uPlayerPos: { value: new THREE.Vector3(0, -9999, 0) },
    };

    this._elapsed = 0.0;
    this._currentEmissiveIntensity = 0.0;
    this._currentTodColor = new THREE.Color(NATIVE_TOD_TINTS.day);
    this._tmpColorA = new THREE.Color();
    this._tmpColorB = new THREE.Color();

    // Ref-counted texture cache: key -> record
    this._textureCache = new Map();
    // Active entries for season / filter updates
    this._activeEntries = new Set();
    // Tracked emissive materials for O(E) night-glow updates
    this._emissiveMaterials = new Set();

    // Crisp placeholder while async images decode
    this._placeholderTex = new THREE.CanvasTexture(createNeutralPlaceholderCanvas());
    this._placeholderTex.colorSpace = THREE.SRGBColorSpace;
    this._placeholderTex.magFilter = THREE.NearestFilter;
    this._placeholderTex.minFilter = THREE.NearestFilter;
    this._placeholderTex.generateMipmaps = false;
    this._placeholderTex.needsUpdate = true;

    // Scratch canvas for alpha cutout vs translucent classification
    this._alphaProbeCanvas = null;
    this._alphaProbeCtx = null;
  }

  // -------------------------------------------------------------------------
  // Settings & Filtering
  // -------------------------------------------------------------------------

  setSettings(opts = {}) {
    const prevFilter = this.settings.pixelFilter;
    const prevSeason = this.settings.season;

    if (opts.visualStyle !== undefined) this.settings.visualStyle = opts.visualStyle;
    if (opts.pixelFilter !== undefined) this.settings.pixelFilter = opts.pixelFilter;
    if (opts.season !== undefined) this.settings.season = opts.season;
    if (opts.animatedWater !== undefined) this.settings.animatedWater = Boolean(opts.animatedWater);

    this.sharedUniforms.uAnimatedWater.value = this.settings.animatedWater ? 1.0 : 0.0;

    if (prevFilter !== this.settings.pixelFilter) {
      this._refreshAllTextureFilters();
    }
    if (prevSeason !== this.settings.season) {
      this._refreshSeasonMaterials();
    }
  }

  _applyTextureFilter(texture) {
    // Crisp native pixel-art filtering on all map & building textures
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.anisotropy = 1;
    texture.needsUpdate = true;
  }

  _refreshAllTextureFilters() {
    for (const rec of this._textureCache.values()) {
      if (rec.ready && rec.texture) {
        this._applyTextureFilter(rec.texture);
      }
    }
  }

  _refreshSeasonMaterials() {
    const sTint = SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring;
    this.sharedUniforms.uSeasonTint.value.set(sTint[0], sTint[1], sTint[2]);
    const isNative = this.settings.visualStyle === 'native' || this.settings.visualStyle === 'classic';
    if (isNative) return;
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
  // Ref-Counted Texture Cache (Original Pixel-Art Diffuse & Optional Emissive)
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
        entry.material.opacity = entry.isKage ? entry.baseOpacity * 0.48 : entry.baseOpacity;
        for (const mesh of entry.meshes) {
          mesh.castShadow = false;
          mesh.renderOrder = 2;
          mesh.userData.treatAsOpaque = true;
        }
      }
      entry.material.needsUpdate = true;
    } else if (record.role === 'emissive' && entry.material.emissive !== undefined) {
      entry.material.emissiveMap = record.texture;
      entry.material.emissive.setHex(0xffe7b8);
      entry.material.emissiveIntensity = this._currentEmissiveIntensity;
      this._emissiveMaterials.add(entry.material);
      entry.material.needsUpdate = true;
    }
  }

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
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        texture.wrapS = texMeta?.repeat_s
          ? (texMeta.flip_s ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
          : THREE.ClampToEdgeWrapping;
        texture.wrapT = texMeta?.repeat_t
          ? (texMeta.flip_t ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping)
          : THREE.ClampToEdgeWrapping;
        this._applyTextureFilter(texture);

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
   * Build a crisp native pixel-art MeshBasicMaterial (or MeshLambertMaterial in diorama mode)
   * & entry descriptor for a mesh3d batch.
   */
  createBatchEntry(batch, texMeta, options = {}) {
    const isInterior = Boolean(options.isInterior);
    const season = options.season || this.settings.season;
    const isNative = this.settings.visualStyle === 'native' || this.settings.visualStyle === 'classic';

    const matName = `${batch.material_name || ''} ${batch.tex_name || ''}`;
    const fullMatName = `${matName} ${texMeta?.name || ''}`;
    const isWater = WATER_REGEX.test(fullMatName);
    const isKage = KAGE_REGEX.test(fullMatName);

    const rawAlpha = batch.alpha !== undefined ? batch.alpha : 31;
    const alphaNorm = rawAlpha > 1 ? Math.min(1.0, rawAlpha / 31.0) : rawAlpha;
    const isTranslucent = alphaNorm > 0.02 && alphaNorm < 0.96;
    const alpha = alphaNorm <= 0.02 ? 1.0 : alphaNorm;

    const material = isNative
      ? new THREE.MeshBasicMaterial({
          map: null,
          vertexColors: true,
          side: THREE.DoubleSide,
          transparent: isTranslucent,
          opacity: alpha,
          alphaTest: isTranslucent ? 0.01 : 0.1,
          depthWrite: !isTranslucent,
          fog: false,
        })
      : new THREE.MeshLambertMaterial({
          map: null,
          vertexColors: true,
          side: THREE.DoubleSide,
          transparent: isTranslucent,
          opacity: alpha,
          alphaTest: isTranslucent ? 0.01 : 0.1,
          depthWrite: !isTranslucent,
        });

    if (isNative) {
      if (isInterior) {
        material.color.setHex(0xffffff);
      } else {
        material.color.copy(this._currentTodColor);
      }
    } else if (!isInterior) {
      const sTint = SEASON_TINTS[season] || SEASON_TINTS.spring;
      material.color.setRGB(sTint[0], sTint[1], sTint[2], THREE.SRGBColorSpace);
    }

    const entry = {
      geometry: null,
      material,
      texKey: null,
      normalTexKey: null,
      emissiveTexKey: null,
      isWater,
      isKage,
      baseOpacity: alpha,
      isTranslucent,
      isInterior,
      meshes: new Set(),
      triangleCount: Math.floor((batch.indices?.length || 0) / 3),
    };

    // Always load ORIGINAL pixel-art texture (texMeta.url), never bilateral-blurred hd_url or Sobel normal_url
    const diffuseUrl = texMeta?.url || texMeta?.hd_url || null;
    if (diffuseUrl) {
      entry.texKey = this.acquireTexture(diffuseUrl, {
        role: 'diffuse',
        texMeta,
        isWater,
        fallbackUrl: null,
        entry,
      });

      if (texMeta?.has_emissive && texMeta?.emissive_url) {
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

  _resolveNativeTodColor(lightingState, outColor) {
    if (lightingState.inInterior) {
      outColor.setHex(0xffffff);
      return outColor;
    }
    if (lightingState.nativeTint && lightingState.nativeTint.isColor) {
      outColor.copy(lightingState.nativeTint);
      return outColor;
    }
    const tod = lightingState.timeOfDay || 'day';
    if (tod === 'auto') {
      const phase = Number(lightingState.autoCyclePhase);
      if (Number.isFinite(phase)) {
        const scaled = ((phase % 1.0) + 1.0) % 1.0 * 4.0;
        const idx = Math.floor(scaled) % 4;
        const t = scaled - Math.floor(scaled);
        this._tmpColorA.setHex(NATIVE_TOD_TINTS[AUTO_TOD_STAGES[idx]]);
        this._tmpColorB.setHex(NATIVE_TOD_TINTS[AUTO_TOD_STAGES[idx + 1]]);
        outColor.copy(this._tmpColorA).lerp(this._tmpColorB, t);
        return outColor;
      }
      const sf = Math.max(0.0, Math.min(1.0, Number(lightingState.starFactor) || 0.0));
      this._tmpColorA.setHex(NATIVE_TOD_TINTS.day);
      this._tmpColorB.setHex(NATIVE_TOD_TINTS.night);
      outColor.copy(this._tmpColorA).lerp(this._tmpColorB, sf);
      return outColor;
    }
    outColor.setHex(NATIVE_TOD_TINTS[tod] ?? NATIVE_TOD_TINTS.day);
    return outColor;
  }

  // -------------------------------------------------------------------------
  // Per-Frame Time-of-Day Tint, Water UV Scroll & Optional Emissive Update
  // -------------------------------------------------------------------------

  update(dt, lightingState = {}, season = this.settings.season) {
    this._elapsed += dt;
    this.sharedUniforms.uTime.value = this._elapsed;

    const animatedWater =
      lightingState.animatedWater !== undefined
        ? Boolean(lightingState.animatedWater)
        : this.settings.animatedWater;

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

    // Update native MeshBasicMaterial color tint purely by timeOfDay (or pure #FFFFFF indoors)
    this._resolveNativeTodColor(lightingState, this._currentTodColor);
    const inInterior = Boolean(lightingState.inInterior);
    for (const entry of this._activeEntries) {
      const mat = entry.material;
      if (mat && mat.isMeshBasicMaterial) {
        if (entry.isInterior || inInterior) {
          mat.color.setHex(0xffffff);
        } else {
          mat.color.copy(this._currentTodColor);
        }
      }
    }

    // Gentle night/cave window emissive glow (used by MeshLambertMaterial in diorama mode)
    const tod = lightingState.timeOfDay || 'day';
    const starFactor = Number(lightingState.starFactor) || 0.0;
    const isCave = Boolean(lightingState.isCave);

    let nightFactor = 0.0;
    let targetEmissive = 0.0;

    if (isCave) {
      nightFactor = 0.85;
      targetEmissive = 0.65;
    } else if (inInterior) {
      nightFactor = 0.15;
      targetEmissive = 0.35;
    } else if (tod === 'night') {
      nightFactor = 1.0;
      targetEmissive = 0.85;
    } else if (tod === 'sunset') {
      nightFactor = 0.45;
      targetEmissive = 0.42;
    } else if (tod === 'auto') {
      nightFactor = starFactor;
      targetEmissive = starFactor > 0.5 ? 0.85 : (starFactor > 0.05 ? 0.42 : 0.0);
    }

    this.sharedUniforms.uNightFactor.value = nightFactor;

    const blend = 1.0 - Math.exp(-Math.min(dt, 0.1) * 6.0);
    this._currentEmissiveIntensity += (targetEmissive - this._currentEmissiveIntensity) * blend;

    for (const mat of this._emissiveMaterials) {
      mat.emissiveIntensity = this._currentEmissiveIntensity;
    }

    // Subtle pixel-art UV scroll ONLY for water textures
    if (animatedWater) {
      for (const rec of this._textureCache.values()) {
        if (rec.isWater && rec.ready && rec.texture) {
          rec.texture.offset.x = (this._elapsed * 0.055) % 1.0;
          rec.texture.offset.y = (this._elapsed * 0.032) % 1.0;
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
