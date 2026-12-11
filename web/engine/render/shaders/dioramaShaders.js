/**
 * dioramaShaders.js — Modular GLSL Shader Hooks for HDR Diorama Rendering
 *
 * Provides Three.js onBeforeCompile material patches for:
 *  1. Tactile Matte Terrain Micro-Grain (patchTerrainMaterial)
 *  2. Fluffy Spherical-Normal Foliage with SSS & Wind Sway (patchFoliageMaterial)
 *  3. Stylized Reflective Water with Dual Ripples, Fresnel & Shore Foam (patchWaterMaterial)
 *  4. 3D Instanced Wind & Player-Reactive Grass (createGrassMaterial)
 */

import * as THREE from '../../../vendor/three-diorama.js';

// ---------------------------------------------------------------------------
// Shared GLSL Helpers
// ---------------------------------------------------------------------------

const GLSL_MICRO_GRAIN_FN = /* glsl */ `
float dioramaHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float dioramaMicroGrain(vec3 wp) {
  vec2 uvA = floor(wp.xz * 1.75 + wp.y * 0.45);
  vec2 uvB = floor(wp.xz * 0.55 - wp.y * 0.25);
  float nA = dioramaHash21(uvA) - 0.5;
  float nB = dioramaHash21(uvB) - 0.5;
  return nA * 0.65 + nB * 0.35;
}
`;

// ---------------------------------------------------------------------------
// 1. Tactile Matte Terrain Micro-Grain
// ---------------------------------------------------------------------------

/**
 * Injects subtle world-space procedural micro-grain into a matte MeshStandardMaterial
 * so ground paths, roofs, and walls feel warm & tactile with zero plastic sheen.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {object} sharedUniforms
 * @returns {THREE.MeshStandardMaterial}
 */
export function patchTerrainMaterial(material, sharedUniforms) {
  material.customProgramCacheKey = () => 'diorama-terrain-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uMicroGrainStrength = sharedUniforms.uMicroGrainStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vDioramaWorldPos;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 dWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          dWorldPos = instanceMatrix * dWorldPos;
        #endif
        dWorldPos = modelMatrix * dWorldPos;
        vDioramaWorldPos = dWorldPos.xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uMicroGrainStrength;
        varying vec3 vDioramaWorldPos;
        ${GLSL_MICRO_GRAIN_FN}
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        float dGrain = dioramaMicroGrain(vDioramaWorldPos);
        diffuseColor.rgb *= (1.0 + dGrain * 0.042 * uMicroGrainStrength);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + dGrain * 0.075 * uMicroGrainStrength, 0.74, 0.98);
        `
      );
  };

  material.needsUpdate = true;
  return material;
}

// ---------------------------------------------------------------------------
// 2. Fluffy Stylized Foliage (Spherical Normals + Fake SSS + Wind Sway)
// ---------------------------------------------------------------------------

/**
 * Patches foliage MeshStandardMaterial with spherical normal blending,
 * backlit fake subsurface scattering, and height-weighted world-space wind sway.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {object} sharedUniforms
 * @param {number[]} [foliageCenter=[0,0,0]]
 * @returns {THREE.MeshStandardMaterial}
 */
export function patchFoliageMaterial(material, sharedUniforms, foliageCenter = [0, 0, 0]) {
  const centerVec = new THREE.Vector3(
    Number(foliageCenter[0]) || 0,
    Number(foliageCenter[1]) || 0,
    Number(foliageCenter[2]) || 0
  );
  const centerUniform = { value: centerVec };

  material.userData.uFoliageCenter = centerUniform;
  material.customProgramCacheKey = () => 'diorama-foliage-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uNightFactor = sharedUniforms.uNightFactor;
    shader.uniforms.uFoliageWindStrength = sharedUniforms.uFoliageWindStrength;
    shader.uniforms.uFoliageCenter = centerUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uFoliageWindStrength;
        uniform vec3 uFoliageCenter;
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageLocalPos;
        `
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        #include <beginnormal_vertex>
        vec3 fToCenter = position - uFoliageCenter;
        float fCenterLen = length(fToCenter);
        vec3 fSphereNormal = fCenterLen > 0.001 ? (fToCenter / fCenterLen) : vec3(0.0, 1.0, 0.0);
        fSphereNormal.y = max(fSphereNormal.y, 0.14);
        fSphereNormal = normalize(fSphereNormal);
        objectNormal = normalize(mix(objectNormal, fSphereNormal, 0.65));
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vFoliageLocalPos = position;
        vec4 fBaseWorld = modelMatrix * vec4(transformed, 1.0);
        float fAnchorHeight = max(0.0, position.y - min(uFoliageCenter.y * 0.35, 4.0));
        float fSwayWeight = clamp(smoothstep(2.0, 22.0, fAnchorHeight), 0.0, 1.0) * uFoliageWindStrength;
        float fWindMain = sin(uTime * 1.8 + fBaseWorld.x * 0.05 + fBaseWorld.z * 0.04);
        float fWindGust = cos(uTime * 1.15 + fBaseWorld.z * 0.06 - fBaseWorld.x * 0.03) * 0.42;
        transformed.x += (fWindMain + fWindGust) * 0.65 * fSwayWeight;
        transformed.z += (fWindMain * 0.60 - fWindGust) * 0.45 * fSwayWeight;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 fWorldOut = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          fWorldOut = instanceMatrix * fWorldOut;
        #endif
        fWorldOut = modelMatrix * fWorldOut;
        vFoliageWorldPos = fWorldOut.xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uNightFactor;
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageLocalPos;
        `
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `
        #include <lights_fragment_end>
        vec3 fViewDir = normalize(cameraPosition - vFoliageWorldPos);
        vec3 fSunDir = normalize(uSunDir);
        float fSssBack = pow(max(dot(fViewDir, -fSunDir), 0.0), 3.0) * 0.25;
        float fSssCanopy = max(0.0, dot(vec3(0.0, 1.0, 0.0), fSunDir) * 0.5 + 0.5) * 0.07;
        float fSssMask = 1.0 - uNightFactor * 0.72;
        reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * (fSssBack + fSssCanopy) * fSssMask;
        `
      );
  };

  material.needsUpdate = true;
  return material;
}

// ---------------------------------------------------------------------------
// 3. Stylized Reflective Water (Dual Ripples + Fresnel Sky + Shore Foam)
// ---------------------------------------------------------------------------

/**
 * Patches water MeshStandardMaterial with dual animated scrolling ripples,
 * Fresnel sky reflection using the active LightingRig sky color, sun sparkle,
 * and subtle animated shore/edge foam highlights.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {object} sharedUniforms
 * @returns {THREE.MeshStandardMaterial}
 */
export function patchWaterMaterial(material, sharedUniforms) {
  material.customProgramCacheKey = () => 'diorama-water-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uSkyColor = sharedUniforms.uSkyColor;
    shader.uniforms.uNightFactor = sharedUniforms.uNightFactor;
    shader.uniforms.uAnimatedWater = sharedUniforms.uAnimatedWater;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vWaterWorldPos;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 wWorldOut = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wWorldOut = instanceMatrix * wWorldOut;
        #endif
        wWorldOut = modelMatrix * wWorldOut;
        vWaterWorldPos = wWorldOut.xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform float uNightFactor;
        uniform float uAnimatedWater;
        varying vec3 vWaterWorldPos;
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        float wTime = uTime * uAnimatedWater;
        vec2 wXZ = vWaterWorldPos.xz;
        float wRippleA = sin(wXZ.x * 0.28 + wTime * 1.65 + cos(wXZ.y * 0.22 - wTime * 1.10));
        float wRippleB = cos(wXZ.y * 0.34 - wTime * 1.35 + sin(wXZ.x * 0.19 + wTime * 0.90));
        vec3 wWorldNormal = normalize(vec3((wRippleA - wRippleB) * 0.085, 1.0, (wRippleA + wRippleB) * 0.085));
        normal = normalize(normal + vec3((wRippleA - wRippleB) * 0.055, 0.0, (wRippleA + wRippleB) * 0.055));
        `
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `
        #include <lights_fragment_end>
        vec3 wViewDir = normalize(cameraPosition - vWaterWorldPos);
        float wNdv = max(dot(wWorldNormal, wViewDir), 0.0);
        float wFresnel = pow(1.0 - wNdv, 3.2);

        // Reflect active LightingRig sky/sunset/night color
        vec3 wSkyReflect = uSkyColor * (0.26 + 0.56 * wFresnel);
        reflectedLight.indirectSpecular += wSkyReflect * 0.52;
        reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse, uSkyColor * 0.62, wFresnel * 0.30);

        // Sun specular sparkle across dual ripples
        vec3 wSunDir = normalize(uSunDir);
        vec3 wHalf = normalize(wSunDir + wViewDir);
        float wSparkle = pow(max(dot(wWorldNormal, wHalf), 0.0), 46.0);
        float wCrest = smoothstep(0.62, 0.98, (wRippleA * 0.5 + 0.5) * (wRippleB * 0.5 + 0.5));
        reflectedLight.directSpecular += uSunColor * (wSparkle * 0.72 + wCrest * 0.14) * (1.0 - uNightFactor * 0.45);

        // Subtle animated shore/edge foam highlights
        float wFoamWave = smoothstep(0.74, 0.98, sin(wXZ.x * 0.42 + wXZ.y * 0.36 + wTime * 2.15) * 0.5 + 0.5);
        float wEdgeHint = smoothstep(0.62, 1.0, max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)));
        float wFoamMask = wFoamWave * (0.09 + wEdgeHint * 0.15);
        reflectedLight.directDiffuse += vec3(0.92, 0.97, 1.0) * wFoamMask * (1.0 - uNightFactor * 0.55);
        `
      );
  };

  material.needsUpdate = true;
  return material;
}

// ---------------------------------------------------------------------------
// 4. 3D Instanced Grass Material (Wind Wave + Player Step Bend + Tip Gradient)
// ---------------------------------------------------------------------------

/**
 * Creates a lit MeshStandardMaterial for 3D instanced grass tufts with:
 *  - Coherent world-space vertex wind wave
 *  - Smooth player step bend within ~20 world units of uPlayerPos
 *  - Root-to-tip vertical color gradient & subtle backlit sunlight glow
 *
 * @param {object} sharedUniforms
 * @returns {THREE.MeshStandardMaterial}
 */
export function createGrassMaterial(sharedUniforms) {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.84,
    metalness: 0.0,
    side: THREE.DoubleSide,
    vertexColors: true,
  });

  material.customProgramCacheKey = () => 'diorama-instanced-grass-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uPlayerPos = sharedUniforms.uPlayerPos;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uSeasonTint = sharedUniforms.uSeasonTint;
    shader.uniforms.uNightFactor = sharedUniforms.uNightFactor;
    shader.uniforms.uGrassWindStrength = sharedUniforms.uGrassWindStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform vec3 uPlayerPos;
        uniform float uGrassWindStrength;
        varying float vGrassTip;
        varying vec3 vGrassWorldPos;
        `
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        vGrassTip = clamp(uv.y, 0.0, 1.0);
        float gBendWeight = vGrassTip * vGrassTip;

        vec4 gLocalPos = vec4(transformed, 1.0);
        vec4 gBasePos = vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          gLocalPos = instanceMatrix * gLocalPos;
          gBasePos = instanceMatrix * gBasePos;
        #endif
        vec4 gWorldPos = modelMatrix * gLocalPos;
        vec4 gWorldBase = modelMatrix * gBasePos;

        // World-space wind wave
        float gPhase = uTime * 2.15 + gWorldBase.x * 0.085 + gWorldBase.z * 0.065;
        float gWindX = (sin(gPhase) + cos(gPhase * 0.55 + gWorldBase.z * 0.04) * 0.42) * 1.45 * uGrassWindStrength;
        float gWindZ = (cos(gPhase * 0.85) * 0.85) * 1.15 * uGrassWindStrength;

        // Player step bend within ~20 world units
        vec2 gToBlade = gWorldBase.xz - uPlayerPos.xz;
        float gDistXZ = length(gToBlade);
        float gHeightDiff = abs(gWorldBase.y - uPlayerPos.y);
        float gPush = smoothstep(20.0, 3.0, gDistXZ) * smoothstep(20.0, 4.0, gHeightDiff);
        vec2 gPushDir = gDistXZ > 0.001 ? (gToBlade / gDistXZ) : vec2(1.0, 0.0);

        gWorldPos.x += (gWindX + gPushDir.x * gPush * 7.2) * gBendWeight;
        gWorldPos.z += (gWindZ + gPushDir.y * gPush * 7.2) * gBendWeight;
        gWorldPos.y -= gPush * 3.1 * gBendWeight;

        vGrassWorldPos = gWorldPos.xyz;
        vec4 mvPosition = viewMatrix * gWorldPos;
        gl_Position = projectionMatrix * mvPosition;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSeasonTint;
        uniform float uNightFactor;
        varying float vGrassTip;
        varying vec3 vGrassWorldPos;
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        vec3 gRootCol = vec3(0.08, 0.20, 0.06);
        vec3 gTipCol = vec3(0.32, 0.62, 0.16) * uSeasonTint;
        vec3 gGrad = mix(gRootCol, gTipCol, smoothstep(0.0, 1.0, vGrassTip));
        diffuseColor.rgb *= gGrad;
        `
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `
        #include <lights_fragment_end>
        vec3 gViewDir = normalize(cameraPosition - vGrassWorldPos);
        vec3 gSunDir = normalize(uSunDir);
        float gSss = pow(max(dot(gViewDir, -gSunDir), 0.0), 3.0) * 0.22 * vGrassTip * (1.0 - uNightFactor * 0.75);
        reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * gSss;
        `
      );
  };

  material.needsUpdate = true;
  return material;
}
