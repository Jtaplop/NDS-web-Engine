/**
 * LightingRig — Dynamic HDR Sun/Moon Rig with Light-Space Texel Snapping,
 * Hemisphere Sky/Ground Bounce, Sky Dome Shader, Atmospheric Fog & Interior Mode.
 */

import * as THREE from '../../vendor/three-diorama.js';

const SHADOW_MAP_SIZE = 2048;
const OUTDOOR_SHADOW_HALF_EXTENT = 360.0; // 45 x 45 tiles (45 * 16 = 720 world units)
const INTERIOR_SHADOW_HALF_EXTENT = 200.0;

const NATIVE_SKY_COLORS = {
  morning: 0xb8dcfa,
  day: 0x88c8f8,
  sunset: 0xf6b088,
  night: 0x141d38,
};

const NATIVE_TINT_COLORS = {
  morning: 0xffe2c4,
  day: 0xffffff,
  sunset: 0xffb884,
  night: 0x7a90c8,
};

const AUTO_STAGES = ['night', 'morning', 'day', 'sunset', 'night'];

const TIME_PRESETS = {
  morning: {
    skyTop: [0.30, 0.56, 0.90],
    skyHorizon: [0.96, 0.80, 0.64],
    fogColor: [0.90, 0.80, 0.72],
    sunDir: [0.68, 0.55, 0.48],
    sunColor: [1.0, 0.90, 0.78],
    sunIntensity: 0.46,
    ambientSky: [0.88, 0.86, 0.94],
    ambientGround: [0.68, 0.60, 0.52],
    hemiIntensity: 0.74,
    fillIntensity: 0.14,
    fogDensity: 0.00028,
    starFactor: 0.0,
  },
  day: {
    skyTop: [0.22, 0.54, 0.94],
    skyHorizon: [0.68, 0.86, 0.99],
    fogColor: [0.72, 0.87, 0.98],
    sunDir: [0.40, 0.82, 0.41],
    sunColor: [1.0, 0.99, 0.95],
    sunIntensity: 0.44,
    ambientSky: [0.94, 0.97, 1.0],
    ambientGround: [0.76, 0.75, 0.70],
    hemiIntensity: 0.78,
    fillIntensity: 0.15,
    fogDensity: 0.00022,
    starFactor: 0.0,
  },
  sunset: {
    skyTop: [0.22, 0.22, 0.48],
    skyHorizon: [0.96, 0.52, 0.30],
    fogColor: [0.86, 0.55, 0.40],
    sunDir: [-0.70, 0.42, 0.58],
    sunColor: [1.0, 0.68, 0.42],
    sunIntensity: 0.50,
    ambientSky: [0.84, 0.66, 0.74],
    ambientGround: [0.58, 0.44, 0.38],
    hemiIntensity: 0.66,
    fillIntensity: 0.12,
    fogDensity: 0.00032,
    starFactor: 0.15,
  },
  night: {
    skyTop: [0.04, 0.07, 0.16],
    skyHorizon: [0.10, 0.17, 0.32],
    fogColor: [0.09, 0.15, 0.28],
    sunDir: [-0.35, 0.76, -0.54],
    sunColor: [0.62, 0.78, 1.0],
    sunIntensity: 0.26,
    ambientSky: [0.48, 0.58, 0.82],
    ambientGround: [0.32, 0.36, 0.48],
    hemiIntensity: 0.52,
    fillIntensity: 0.10,
    fogDensity: 0.00036,
    starFactor: 1.0,
  },
};

const INTERIOR_PRESET = {
  skyTop: [0.03, 0.04, 0.06],
  skyHorizon: [0.03, 0.04, 0.06],
  fogColor: [0.03, 0.04, 0.06],
  sunDir: [0.24, 0.90, 0.36],
  sunColor: [1.0, 0.96, 0.88],
  sunIntensity: 0.28,
  ambientSky: [0.98, 0.95, 0.90],
  ambientGround: [0.76, 0.70, 0.64],
  hemiIntensity: 0.88,
  fillIntensity: 0.16,
  fogDensity: 0.0,
  starFactor: 0.0,
};

const SEASON_TINTS = {
  spring: [1.01, 1.02, 1.00],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.08, 0.95, 0.84],
  winter: [0.92, 0.98, 1.08],
};

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSkyTop;
  uniform vec3 uSkyHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSeasonTint;
  uniform float uStarFactor;
  varying vec3 vWorldDir;

  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.zyx + 31.32);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = clamp(dir.y, 0.0, 1.0);
    float curve = pow(h, 0.58);
    vec3 col = mix(uSkyHorizon, uSkyTop, curve);

    // Subtle atmospheric horizon scatter & soft sun disk glow
    float horizonGlow = exp(-abs(dir.y) * 9.0) * 0.14;
    float sunAlign = max(dot(dir, normalize(uSunDir)), 0.0);
    float sunGlow = pow(sunAlign, 18.0) * 0.22 + pow(sunAlign, 180.0) * 0.45;
    col += uSunColor * (horizonGlow + sunGlow);
    col *= mix(vec3(1.0), uSeasonTint, 0.28);

    // Subtle starfield at night / dusk above horizon
    if (uStarFactor > 0.02 && dir.y > 0.05) {
      vec3 grid = floor(dir * 260.0);
      float rnd = hash13(grid);
      if (rnd > 0.9965) {
        float twinkle = smoothstep(0.9965, 1.0, rnd) * smoothstep(0.05, 0.35, dir.y);
        col += vec3(0.85, 0.90, 1.0) * (twinkle * uStarFactor * 0.9);
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpArr3(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export class LightingRig {
  /**
   * @param {THREE.Scene} scene
   */
  constructor(scene) {
    this.scene = scene;
    this.autoCyclePhase = 0.32;
    this.currentHalfExtent = OUTDOOR_SHADOW_HALF_EXTENT;

    // Primary shadow-casting directional light (Sun / Moon / Interior overhead studio key)
    this.sunLight = new THREE.DirectionalLight(0xfff7e8, 2.65);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    this.sunLight.shadow.camera.left = -OUTDOOR_SHADOW_HALF_EXTENT;
    this.sunLight.shadow.camera.right = OUTDOOR_SHADOW_HALF_EXTENT;
    this.sunLight.shadow.camera.top = OUTDOOR_SHADOW_HALF_EXTENT;
    this.sunLight.shadow.camera.bottom = -OUTDOOR_SHADOW_HALF_EXTENT;
    this.sunLight.shadow.camera.near = 40;
    this.sunLight.shadow.camera.far = 1400;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.28;
    this.sunLight.shadow.radius = 2.0;

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Sky/ground bounce light so shadows stay cool blue/lavender (never pure black)
    this.hemiLight = new THREE.HemisphereLight(0x94b3eb, 0x706652, 1.32);
    this.scene.add(this.hemiLight);

    // Soft opposing fill light for readable north walls & indoor furniture corners
    this.fillLight = new THREE.DirectionalLight(0xdce8ff, 0.36);
    this.fillLight.castShadow = false;
    this.scene.add(this.fillLight);
    this.scene.add(this.fillLight.target);

    // Atmospheric distance fog
    this.fog = new THREE.FogExp2(0xaed6f7, 0.00034);
    this.scene.fog = this.fog;

    // Sky dome gradient sphere (hidden automatically in interior mode)
    this._skyUniforms = {
      uSkyTop: { value: new THREE.Color(0x297ae6) },
      uSkyHorizon: { value: new THREE.Color(0xa3d4fa) },
      uSunColor: { value: new THREE.Color(0xfff7e8) },
      uSunDir: { value: new THREE.Vector3(0.42, 0.80, 0.43).normalize() },
      uSeasonTint: { value: new THREE.Vector3(1, 1, 1) },
      uStarFactor: { value: 0.0 },
    };

    const skyGeo = new THREE.SphereGeometry(2200, 32, 16);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this._skyUniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -1000;
    this.scene.add(this.skyDome);

    this._interiorBgColor = new THREE.Color(0x0a0d14);
    this._nativeSkyColor = new THREE.Color(NATIVE_SKY_COLORS.day);
    this._nativeTintColor = new THREE.Color(NATIVE_TINT_COLORS.day);
    this._tmpColorA = new THREE.Color();
    this._tmpColorB = new THREE.Color();

    // Reusable scratch vectors for zero-allocation texel snapping
    this._sunDirVec = new THREE.Vector3();
    this._lightRight = new THREE.Vector3();
    this._lightUp = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._altUp = new THREE.Vector3(0, 0, 1);
    this._focusVec = new THREE.Vector3();
    this._snappedTarget = new THREE.Vector3();
    this._tmpColor = new THREE.Color();
  }

  getNativeTintColor() {
    return this._nativeTintColor;
  }

  _updateNativeColors(timeOfDay, inInterior) {
    if (inInterior) {
      this._nativeSkyColor.copy(this._interiorBgColor);
      this._nativeTintColor.setHex(0xffffff);
      return;
    }
    if (timeOfDay === 'auto') {
      const scaled = this.autoCyclePhase * 4.0;
      const idx = Math.floor(scaled) % 4;
      const t = scaled - Math.floor(scaled);
      const stA = AUTO_STAGES[idx];
      const stB = AUTO_STAGES[idx + 1];
      this._tmpColorA.setHex(NATIVE_SKY_COLORS[stA]);
      this._tmpColorB.setHex(NATIVE_SKY_COLORS[stB]);
      this._nativeSkyColor.copy(this._tmpColorA).lerp(this._tmpColorB, t);

      this._tmpColorA.setHex(NATIVE_TINT_COLORS[stA]);
      this._tmpColorB.setHex(NATIVE_TINT_COLORS[stB]);
      this._nativeTintColor.copy(this._tmpColorA).lerp(this._tmpColorB, t);
      return;
    }
    this._nativeSkyColor.setHex(NATIVE_SKY_COLORS[timeOfDay] ?? NATIVE_SKY_COLORS.day);
    this._nativeTintColor.setHex(NATIVE_TINT_COLORS[timeOfDay] ?? NATIVE_TINT_COLORS.day);
  }

  /**
   * Compute active lighting state (supports morning, day, sunset, night, auto, and interior).
   */
  _resolvePreset(dt, timeOfDay, inInterior) {
    if (inInterior) {
      return INTERIOR_PRESET;
    }
    if (timeOfDay === 'auto') {
      this.autoCyclePhase = (this.autoCyclePhase + dt * 0.016) % 1.0;
      const stages = ['night', 'morning', 'day', 'sunset', 'night'];
      const scaled = this.autoCyclePhase * 4.0;
      const idx = Math.floor(scaled) % 4;
      const t = scaled - Math.floor(scaled);
      const a = TIME_PRESETS[stages[idx]];
      const b = TIME_PRESETS[stages[idx + 1]];
      return {
        skyTop: lerpArr3(a.skyTop, b.skyTop, t),
        skyHorizon: lerpArr3(a.skyHorizon, b.skyHorizon, t),
        fogColor: lerpArr3(a.fogColor, b.fogColor, t),
        sunDir: lerpArr3(a.sunDir, b.sunDir, t),
        sunColor: lerpArr3(a.sunColor, b.sunColor, t),
        sunIntensity: lerp(a.sunIntensity, b.sunIntensity, t),
        ambientSky: lerpArr3(a.ambientSky, b.ambientSky, t),
        ambientGround: lerpArr3(a.ambientGround, b.ambientGround, t),
        hemiIntensity: lerp(a.hemiIntensity, b.hemiIntensity, t),
        fillIntensity: lerp(a.fillIntensity, b.fillIntensity, t),
        fogDensity: lerp(a.fogDensity, b.fogDensity, t),
        starFactor: lerp(a.starFactor, b.starFactor, t),
      };
    }
    return TIME_PRESETS[timeOfDay] || TIME_PRESETS.day;
  }

  /**
   * Update lights, sky dome, fog, and light-space texel-snapped shadow frustum.
   */
  update(dt, options = {}) {
    const {
      timeOfDay = 'day',
      season = 'spring',
      visualStyle = 'native',
      enableShadows = false,
      enableFog = true,
      inInterior = false,
      focusX = 0,
      focusY = 0,
      focusZ = 0,
      cameraPos = null,
    } = options;

    const preset = this._resolvePreset(dt, timeOfDay, inInterior);
    const sTint = inInterior ? [1, 1, 1] : (SEASON_TINTS[season] || SEASON_TINTS.spring);

    const isNative = visualStyle === 'native' || visualStyle === 'classic';
    this._updateNativeColors(timeOfDay, inInterior);

    this._sunDirVec.set(preset.sunDir[0], preset.sunDir[1], preset.sunDir[2]).normalize();

    // Update directional key light
    this.sunLight.color.setRGB(preset.sunColor[0], preset.sunColor[1], preset.sunColor[2], THREE.SRGBColorSpace);
    this.sunLight.intensity = preset.sunIntensity;
    this.sunLight.castShadow = Boolean(enableShadows && !isNative);

    // Update hemisphere bounce light
    this.hemiLight.color.setRGB(preset.ambientSky[0], preset.ambientSky[1], preset.ambientSky[2], THREE.SRGBColorSpace);
    this.hemiLight.groundColor.setRGB(
      preset.ambientGround[0],
      preset.ambientGround[1],
      preset.ambientGround[2],
      THREE.SRGBColorSpace
    );
    this.hemiLight.intensity = preset.hemiIntensity;

    // Update fill light (gentle opposite bounce so north walls & rooms stay readable)
    this.fillLight.color.setRGB(
      inInterior ? 1.0 : preset.ambientSky[0],
      inInterior ? 0.96 : preset.ambientSky[1],
      inInterior ? 0.90 : preset.ambientSky[2],
      THREE.SRGBColorSpace
    );
    this.fillLight.intensity = preset.fillIntensity;
    this.fillLight.target.position.set(focusX, focusY, focusZ);
    this.fillLight.position.set(
      focusX - this._sunDirVec.x * 300,
      focusY + 260,
      focusZ - this._sunDirVec.z * 300
    );
    this.fillLight.target.updateMatrixWorld();

    // Dynamic orthographic shadow frustum + light-space texel snapping
    const targetHalfExtent = inInterior ? INTERIOR_SHADOW_HALF_EXTENT : OUTDOOR_SHADOW_HALF_EXTENT;
    if (this.currentHalfExtent !== targetHalfExtent) {
      this.currentHalfExtent = targetHalfExtent;
      const sc = this.sunLight.shadow.camera;
      sc.left = -targetHalfExtent;
      sc.right = targetHalfExtent;
      sc.top = targetHalfExtent;
      sc.bottom = -targetHalfExtent;
      sc.updateProjectionMatrix();
    }

    this._snapShadowToTexel(focusX, focusY, focusZ, targetHalfExtent);

    // Sky backdrop vs cozy indoor dark studio backdrop
    if (inInterior) {
      this.skyDome.visible = false;
      this.scene.background = this._interiorBgColor;
      this.scene.fog = null;
    } else if (isNative) {
      this.skyDome.visible = false;
      this.scene.background = this._nativeSkyColor;
      this.scene.fog = null;
    } else {
      this.skyDome.visible = true;
      this.scene.background = null;
      if (cameraPos) {
        this.skyDome.position.copy(cameraPos);
      } else {
        this.skyDome.position.set(focusX, focusY, focusZ);
      }

      this._skyUniforms.uSkyTop.value.setRGB(preset.skyTop[0], preset.skyTop[1], preset.skyTop[2], THREE.SRGBColorSpace);
      this._skyUniforms.uSkyHorizon.value.setRGB(
        preset.skyHorizon[0],
        preset.skyHorizon[1],
        preset.skyHorizon[2],
        THREE.SRGBColorSpace
      );
      this._skyUniforms.uSunColor.value.setRGB(preset.sunColor[0], preset.sunColor[1], preset.sunColor[2], THREE.SRGBColorSpace);
      this._skyUniforms.uSunDir.value.copy(this._sunDirVec);
      this._skyUniforms.uSeasonTint.value.set(sTint[0], sTint[1], sTint[2]);
      this._skyUniforms.uStarFactor.value = preset.starFactor;

      if (enableFog && preset.fogDensity > 0) {
        this.fog.color.setRGB(preset.fogColor[0], preset.fogColor[1], preset.fogColor[2], THREE.SRGBColorSpace);
        this.fog.color.multiply(this._tmpColor.setRGB(
          lerp(1.0, sTint[0], 0.25),
          lerp(1.0, sTint[1], 0.25),
          lerp(1.0, sTint[2], 0.25),
          THREE.LinearSRGBColorSpace
        ));
        this.fog.density = preset.fogDensity;
        this.scene.fog = this.fog;
      } else {
        this.scene.fog = null;
      }
    }
  }

  /**
   * Snap shadow camera target to exact light-space texel increments so shadows never shimmer when walking.
   */
  _snapShadowToTexel(focusX, focusY, focusZ, halfExtent) {
    const texelWorld = (halfExtent * 2.0) / SHADOW_MAP_SIZE;
    const zAxis = this._sunDirVec;
    const upRef = Math.abs(zAxis.y) > 0.99 ? this._altUp : this._worldUp;

    this._lightRight.crossVectors(upRef, zAxis).normalize();
    this._lightUp.crossVectors(zAxis, this._lightRight).normalize();

    this._focusVec.set(focusX, focusY, focusZ);
    const u = this._focusVec.dot(this._lightRight);
    const v = this._focusVec.dot(this._lightUp);
    const w = this._focusVec.dot(zAxis);

    const uSnap = Math.round(u / texelWorld) * texelWorld;
    const vSnap = Math.round(v / texelWorld) * texelWorld;
    const wSnap = Math.round(w / texelWorld) * texelWorld;

    this._snappedTarget
      .set(0, 0, 0)
      .addScaledVector(this._lightRight, uSnap)
      .addScaledVector(this._lightUp, vSnap)
      .addScaledVector(zAxis, wSnap);

    this.sunLight.target.position.copy(this._snappedTarget);
    this.sunLight.position.copy(this._snappedTarget).addScaledVector(zAxis, 650);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.updateMatrixWorld();
  }

  dispose() {
    this.scene.remove(this.sunLight);
    this.scene.remove(this.sunLight.target);
    this.scene.remove(this.hemiLight);
    this.scene.remove(this.fillLight);
    this.scene.remove(this.fillLight.target);
    this.scene.remove(this.skyDome);
    this.sunLight.shadow.map?.dispose();
    this.skyDome.geometry?.dispose();
    this.skyDome.material?.dispose();
  }
}
