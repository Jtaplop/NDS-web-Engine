/**
 * HD3DRenderer — Native WebGL2 HD-2.5D Engine for Nintendo DS Gen 5 Worlds
 * Zero external dependencies. Pure ES6 module + native WebGL2.
 *
 * Features:
 * - Real 3D BMD0 + BTX0 terrain across seamless 3x3 chunk window
 * - Real 3D Buildings (sec 2 + /api/building/<id>/mesh3d) with styled fallback on error
 * - Real-time Directional Shadow Map (1024x1024 depth FBO + 3x3 PCF)
 * - Dynamic Day/Night Cycle (morning, day, sunset, night, auto) + Sky Dome + Fog
 * - Gen 5 Season Color Grading (spring, summer, autumn, winter)
 * - Animated Water Shader (auto-detected water materials, UV scroll + Fresnel shimmer)
 * - Crisp Sharp-Pixel-Art UV filtering + NDS vertex-color AO preservation
 * - 2.5D Tilted Billboard Player & NPC sprites with contact shadows & 4-dir walk animation
 * - 3 Camera Modes (classic Gen 5, free mouse-orbit 3D, topdown aerial)
 * - Optional 32x32 Collision / Grass / Water / Warp debug overlay
 */

import { CHUNK_SIZE, HALF_CHUNK, TILE_SIZE, GRID_SIZE } from './streamer.js';

const WATER_REGEX = /(water|mizu|umi|river|sea|lake|pond|nami|kawa|ike|suimen|pool|wave|wtr)/i;

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency Mat4 / Vec3 Math (Column-Major for WebGL)
// ---------------------------------------------------------------------------

function mat4Create() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

function mat4Identity(out) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}

function mat4Multiply(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  let b0, b1, b2, b3;
  b0 = b[0]; b1 = b[1]; b2 = b[2]; b3 = b[3];
  out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
  out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
  out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
  out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  return out;
}

function mat4Perspective(out, fovyRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovyRad * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4Ortho(out, left, right, bottom, top, near, far) {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

function mat4LookAt(out, eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-6) {
    zz = 1;
  } else {
    zx /= len; zy /= len; zz /= len;
  }

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= len; xy /= len; xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

function mat4FromTranslationRotationY(out, tx, ty, tz, rotYRad, sx = 1, sy = 1, sz = 1) {
  const c = Math.cos(rotYRad);
  const s = Math.sin(rotYRad);
  out[0] = c * sx;  out[1] = 0;    out[2] = -s * sx; out[3] = 0;
  out[4] = 0;       out[5] = sy;   out[6] = 0;       out[7] = 0;
  out[8] = s * sz;  out[9] = 0;    out[10] = c * sz; out[11] = 0;
  out[12] = tx;     out[13] = ty;  out[14] = tz;     out[15] = 1;
  return out;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpVec3(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

// ---------------------------------------------------------------------------
// Time-of-Day & Season Presets
// ---------------------------------------------------------------------------

const TIME_PRESETS = {
  morning: {
    skyTop: [0.34, 0.56, 0.88],
    skyHorizon: [0.96, 0.78, 0.64],
    fogColor: [0.92, 0.82, 0.74],
    sunDir: [0.72, 0.45, 0.52],
    sunColor: [1.0, 0.88, 0.74],
    sunIntensity: 0.92,
    ambientSky: [0.58, 0.64, 0.78],
    ambientGround: [0.42, 0.36, 0.34],
    fogDensity: 0.00055,
  },
  day: {
    skyTop: [0.22, 0.54, 0.92],
    skyHorizon: [0.74, 0.88, 0.99],
    fogColor: [0.76, 0.87, 0.97],
    sunDir: [0.42, 0.82, 0.39],
    sunColor: [1.0, 0.98, 0.94],
    sunIntensity: 1.05,
    ambientSky: [0.64, 0.74, 0.86],
    ambientGround: [0.44, 0.42, 0.38],
    fogDensity: 0.00042,
  },
  sunset: {
    skyTop: [0.24, 0.22, 0.46],
    skyHorizon: [0.98, 0.52, 0.30],
    fogColor: [0.88, 0.56, 0.42],
    sunDir: [-0.76, 0.32, 0.56],
    sunColor: [1.0, 0.64, 0.38],
    sunIntensity: 0.96,
    ambientSky: [0.58, 0.44, 0.52],
    ambientGround: [0.36, 0.26, 0.24],
    fogDensity: 0.00062,
  },
  night: {
    skyTop: [0.04, 0.07, 0.16],
    skyHorizon: [0.12, 0.19, 0.34],
    fogColor: [0.10, 0.16, 0.28],
    sunDir: [-0.35, 0.76, -0.54],
    sunColor: [0.52, 0.66, 0.96],
    sunIntensity: 0.56,
    ambientSky: [0.26, 0.34, 0.52],
    ambientGround: [0.16, 0.18, 0.26],
    fogDensity: 0.00072,
  },
};

const SEASON_TINTS = {
  spring: [1.03, 1.04, 1.01],
  summer: [1.04, 1.02, 0.96],
  autumn: [1.09, 0.95, 0.84],
  winter: [0.92, 0.98, 1.09],
};

// ---------------------------------------------------------------------------
// WebGL2 GLSL Shaders
// ---------------------------------------------------------------------------

const SKY_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.9999, 1.0);
}
`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSunColor;
uniform vec3 uSeasonTint;
out vec4 fragColor;
void main() {
  float h = clamp(vUv.y, 0.0, 1.0);
  float curve = pow(h, 0.65);
  vec3 col = mix(uSkyHorizon, uSkyTop, curve);
  // Subtle horizon glow
  float glow = exp(-abs(h - 0.18) * 9.0) * 0.16;
  col += uSunColor * glow;
  col *= mix(vec3(1.0), uSeasonTint, 0.35);
  fragColor = vec4(col, 1.0);
}
`;

const SHADOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uLightVP;
uniform mat4 uModel;
void main() {
  gl_Position = uLightVP * uModel * vec4(aPos, 1.0);
}
`;

const SHADOW_FS = `#version 300 es
precision mediump float;
void main() {
  // Depth-only pass
}
`;

const WORLD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat4 uLightVP;

out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUv;
out vec3 vColor;
out vec4 vLightSpacePos;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  vUv = aUv;
  vColor = aColor;
  vLightSpacePos = uLightVP * wp;
  gl_Position = uViewProj * wp;
}
`;

const WORLD_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUv;
in vec3 vColor;
in vec4 vLightSpacePos;

uniform sampler2D uTex;
uniform sampler2D uShadowMap;
uniform int uHasTex;
uniform vec2 uTexSize;
uniform int uPixelFilter; // 0=sharp, 1=nearest, 2=linear
uniform float uAlpha;
uniform int uAlphaTest;
uniform int uIsWater;
uniform int uAnimatedWater;
uniform float uTime;

uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientSky;
uniform vec3 uAmbientGround;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uEnableFog;
uniform int uEnableShadows;
uniform vec3 uSeasonTint;

out vec4 fragColor;

vec2 computeSharpUV(vec2 uv, vec2 texSize) {
  vec2 pix = uv * texSize;
  vec2 fw = max(fwidth(pix), vec2(1e-4));
  vec2 fl = floor(pix - 0.5) + 0.5;
  vec2 fr = clamp((pix - fl) / fw, -0.5, 0.5);
  return (fl + fr) / texSize;
}

float calcShadow(vec4 lightSpacePos, vec3 N, vec3 L) {
  if (uEnableShadows == 0) return 1.0;
  vec3 proj = lightSpacePos.xyz / lightSpacePos.w;
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 1.0) {
    return 1.0;
  }
  float bias = max(0.0022 * (1.0 - max(dot(N, L), 0.0)), 0.0008);
  vec2 texelSize = 1.0 / vec2(textureSize(uShadowMap, 0));
  float shadow = 0.0;
  for (int x = -1; x <= 1; ++x) {
    for (int y = -1; y <= 1; ++y) {
      float pcfDepth = texture(uShadowMap, proj.xy + vec2(x, y) * texelSize).r;
      shadow += (proj.z - bias > pcfDepth) ? 0.52 : 1.0;
    }
  }
  return shadow / 9.0;
}

void main() {
  vec2 uv = vUv;
  if (uIsWater == 1 && uAnimatedWater == 1) {
    uv.x += uTime * 0.08 + sin(vWorldPos.z * 0.04 + uTime * 1.6) * 0.015;
    uv.y += uTime * 0.05 + cos(vWorldPos.x * 0.04 + uTime * 1.4) * 0.015;
  }

  vec4 texel = vec4(1.0);
  if (uHasTex == 1) {
    vec2 sampleUv = (uPixelFilter == 0 && uTexSize.x > 1.0) ? computeSharpUV(uv, uTexSize) : uv;
    texel = texture(uTex, sampleUv);
  }

  float outAlpha = texel.a * uAlpha;
  if (uAlphaTest == 1 && outAlpha < 0.45) {
    discard;
  }

  vec3 N = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCameraPos - vWorldPos);

  float ndl = max(dot(N, L), 0.0);
  float shadow = calcShadow(vLightSpacePos, N, L);

  // Hemisphere ambient + directional sun/moon
  float hemi = N.y * 0.5 + 0.5;
  vec3 ambient = mix(uAmbientGround, uAmbientSky, hemi) * 0.85;
  vec3 diffuse = uSunColor * (ndl * uSunIntensity * shadow * 0.72);

  // Preserve NDS baked vertex colors (AO & artistic tint)
  vec3 ao = mix(vec3(1.0), vColor, 0.88);
  vec3 lit = texel.rgb * ao * (ambient + diffuse);

  // Animated water Fresnel & specular shimmer
  if (uIsWater == 1 && uAnimatedWater == 1) {
    float wave = sin(vWorldPos.x * 0.14 + uTime * 2.4) * cos(vWorldPos.z * 0.14 - uTime * 1.9);
    vec3 wn = normalize(vec3(wave * 0.18, 1.0, wave * 0.14));
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(wn, H), 0.0), 36.0) * 0.55;
    float fresnel = pow(1.0 - max(dot(wn, V), 0.0), 3.0) * 0.32;
    lit = mix(lit, uAmbientSky * 1.25, fresnel) + uSunColor * spec;
  }

  // Subtle Gen 5 season color grading
  lit *= uSeasonTint;

  // Soft ACES-like highlight roll-off (preserves vivid Pokemon palette)
  lit = (lit * (2.2 * lit + 0.12)) / (lit * (2.0 * lit + 0.65) + 0.06);

  // Atmospheric distance fog
  if (uEnableFog == 1) {
    float dist = length(uCameraPos - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(max(0.0, dist - 220.0) * uFogDensity, 1.45));
    lit = mix(lit, uFogColor, clamp(fogFactor, 0.0, 0.92));
  }

  fragColor = vec4(lit, outAlpha);
}
`;

const SPRITE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner; // (-0.5..0.5, 0..1)
layout(location = 1) in vec2 aUv;

uniform mat4 uViewProj;
uniform vec3 uWorldPos;
uniform vec2 uSize;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec4 uUvRect; // x, y, w, h

out vec2 vUv;

void main() {
  vec3 pos = uWorldPos + uCamRight * (aCorner.x * uSize.x) + uCamUp * (aCorner.y * uSize.y);
  vUv = uUvRect.xy + aUv * uUvRect.zw;
  gl_Position = uViewProj * vec4(pos, 1.0);
}
`;

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec3 uTint;
uniform float uAlpha;
out vec4 fragColor;
void main() {
  vec4 c = texture(uTex, vUv);
  if (c.a < 0.25) discard;
  fragColor = vec4(c.rgb * uTint, c.a * uAlpha);
}
`;

const FLAT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uViewProj * uModel * vec4(aPos, 1.0);
}
`;

const FLAT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}
`;

// ---------------------------------------------------------------------------
// Shader & Geometry Helpers
// ---------------------------------------------------------------------------

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL2 shader compile error: ${info}`);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${info}`);
  }
  return prog;
}

/**
 * Compute smooth area-weighted vertex normals from indexed positions.
 */
function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;

    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }

  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      normals[i] = nx / len;
      normals[i + 1] = ny / len;
      normals[i + 2] = nz / len;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
}

/**
 * Procedurally generate a crisp 16x24 pixel-art 2.5D Trainer/NPC sprite sheet
 * (4 rows: south, north, west, east; 3 columns: left-step, idle, right-step).
 */
function createProceduralSpriteSheet(palette) {
  const fw = 16;
  const fh = 24;
  const canvas = document.createElement('canvas');
  canvas.width = fw * 3;
  canvas.height = fh * 4;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const { cap, capAccent, hair, skin, jacket, shirt, pants, shoes, outline } = palette;

  const drawRect = (ox, oy, x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(ox + x, oy + y, w, h);
  };

  for (let dir = 0; dir < 4; dir++) {
    for (let frame = 0; frame < 3; frame++) {
      const ox = frame * fw;
      const oy = dir * fh;
      const bob = frame === 1 ? 0 : -1;
      const leftLegY = frame === 0 ? 18 : frame === 2 ? 20 : 19;
      const rightLegY = frame === 2 ? 18 : frame === 0 ? 20 : 19;

      // Outline shadow silhouette behind head/torso
      drawRect(ox, oy + bob, 3, 2, 10, 9, outline);
      drawRect(ox, oy + bob, 3, 11, 10, 8, outline);

      // Cap
      drawRect(ox, oy + bob, 4, 2, 8, 4, cap);
      drawRect(ox, oy + bob, 5, 3, 6, 1, capAccent);
      if (dir === 0) {
        // South visor
        drawRect(ox, oy + bob, 4, 5, 8, 1, capAccent);
      } else if (dir === 2) {
        // West visor
        drawRect(ox, oy + bob, 2, 5, 4, 1, capAccent);
      } else if (dir === 3) {
        // East visor
        drawRect(ox, oy + bob, 10, 5, 4, 1, capAccent);
      }

      // Face / Hair
      if (dir === 1) {
        // North (back of head)
        drawRect(ox, oy + bob, 4, 6, 8, 5, hair);
      } else {
        drawRect(ox, oy + bob, 4, 6, 8, 5, skin);
        drawRect(ox, oy + bob, 4, 6, 1, 3, hair);
        drawRect(ox, oy + bob, 11, 6, 1, 3, hair);
        // Eyes
        if (dir === 0) {
          drawRect(ox, oy + bob, 5, 8, 2, 2, '#182030');
          drawRect(ox, oy + bob, 9, 8, 2, 2, '#182030');
          drawRect(ox, oy + bob, 5, 8, 1, 1, '#ffffff');
          drawRect(ox, oy + bob, 9, 8, 1, 1, '#ffffff');
        } else if (dir === 2) {
          drawRect(ox, oy + bob, 5, 8, 2, 2, '#182030');
        } else if (dir === 3) {
          drawRect(ox, oy + bob, 9, 8, 2, 2, '#182030');
        }
      }

      // Torso (jacket + shirt)
      drawRect(ox, oy + bob, 4, 11, 8, 7, jacket);
      if (dir === 0) {
        drawRect(ox, oy + bob, 6, 11, 4, 6, shirt);
      } else if (dir === 1) {
        // Backpack on back
        drawRect(ox, oy + bob, 5, 12, 6, 5, capAccent);
      }

      // Arms swinging slightly
      const armOffset = frame === 0 ? 1 : frame === 2 ? -1 : 0;
      drawRect(ox, oy + bob + armOffset, 2, 12, 2, 5, jacket);
      drawRect(ox, oy + bob - armOffset, 12, 12, 2, 5, jacket);
      drawRect(ox, oy + bob + armOffset, 2, 16, 2, 1, skin);
      drawRect(ox, oy + bob - armOffset, 12, 16, 2, 1, skin);

      // Legs & Shoes
      drawRect(ox, oy, 4, leftLegY, 3, 3, pants);
      drawRect(ox, oy, 9, rightLegY, 3, 3, pants);
      drawRect(ox, oy, 4, leftLegY + 2, 3, 2, shoes);
      drawRect(ox, oy, 9, rightLegY + 2, 3, 2, shoes);
    }
  }
  return canvas;
}

function createContactShadowCanvas() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(10, 14, 24, 0.58)');
  grad.addColorStop(0.55, 'rgba(10, 14, 24, 0.30)');
  grad.addColorStop(1.0, 'rgba(10, 14, 24, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

// ---------------------------------------------------------------------------
// HD3DRenderer Class
// ---------------------------------------------------------------------------

export class HD3DRenderer {
  constructor(canvas, streamer) {
    this.canvas = canvas;
    this.streamer = streamer;
    this.gl = null;
    this.anisoExt = null;
    this.maxAniso = 1;

    this.settings = {
      timeOfDay: 'day',       // morning | day | sunset | night | auto
      season: 'spring',       // spring | summer | autumn | winter
      showBuildings: true,
      enableShadows: true,
      animatedWater: true,
      enableFog: true,
      showCollisionOverlay: false,
      cameraMode: 'classic',  // classic | free | topdown
      cameraZoom: 1.0,
      pixelFilter: 'sharp',   // sharp | nearest | linear
    };

    // Camera state
    this.camPos = [0, 140, 200];
    this.camTarget = [0, 0, 0];
    this.camYaw = 0;        // radians around Y (0 = looking north / -Z)
    this.camPitch = 0.68;   // radians down from horizontal
    this._freeYaw = 0;
    this._freePitch = 0.62;
    this._dragging = false;
    this._lastMouseX = 0;
    this._lastMouseY = 0;

    // Clocks
    this._elapsed = 0;
    this._autoCyclePhase = 0.32; // starts in daytime
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._currentFps = 60;

    // GPU resource caches
    this._chunkGpuCache = new Map();     // chunkKey -> { chunkId, batches: [...] }
    this._buildingGpuCache = new Map();  // "ext:69" -> { batches: [...], bounds }
    this._overlayGpuCache = new Map();   // chunkKey -> { vao, vbo, count }
    this._textureCache = new Map();      // url+wrap -> { tex, width, height, ready }
    this._placeholderBoxGpu = null;

    // Matrices
    this._proj = mat4Create();
    this._view = mat4Create();
    this._viewProj = mat4Create();
    this._lightProj = mat4Create();
    this._lightView = mat4Create();
    this._lightVP = mat4Create();
    this._modelMat = mat4Create();

    // Shadow map FBO
    this._shadowSize = 1024;
    this._shadowFbo = null;
    this._shadowTex = null;

    // Shaders & VAOs
    this._skyProg = null;
    this._skyVao = null;
    this._shadowProg = null;
    this._worldProg = null;
    this._worldLoc = {};
    this._shadowLoc = {};
    this._skyLoc = {};
    this._spriteProg = null;
    this._spriteLoc = {};
    this._spriteVao = null;
    this._flatProg = null;
    this._flatLoc = {};
    this._whiteTex = null;
    this._playerTex = null;
    this._npcTex = null;
    this._contactShadowTex = null;
    this._groundQuadVao = null;

    this._stats = {
      drawCalls: 0,
      triangles: 0,
      chunksRendered: 0,
      buildingsRendered: 0,
      texturesLoaded: 0,
      fps: 60,
    };

    this._boundListeners = [];
  }

  init() {
    const gl = this.canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported in this browser.');
    }
    this.gl = gl;

    this.anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    if (this.anisoExt) {
      this.maxAniso = Math.min(8, gl.getParameter(this.anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
    }

    // Compile shader programs
    this._skyProg = createProgram(gl, SKY_VS, SKY_FS);
    this._skyVao = gl.createVertexArray();
    this._skyLoc = {
      uSkyTop: gl.getUniformLocation(this._skyProg, 'uSkyTop'),
      uSkyHorizon: gl.getUniformLocation(this._skyProg, 'uSkyHorizon'),
      uSunColor: gl.getUniformLocation(this._skyProg, 'uSunColor'),
      uSeasonTint: gl.getUniformLocation(this._skyProg, 'uSeasonTint'),
    };

    this._shadowProg = createProgram(gl, SHADOW_VS, SHADOW_FS);
    this._shadowLoc = {
      uLightVP: gl.getUniformLocation(this._shadowProg, 'uLightVP'),
      uModel: gl.getUniformLocation(this._shadowProg, 'uModel'),
    };

    this._worldProg = createProgram(gl, WORLD_VS, WORLD_FS);
    const wp = this._worldProg;
    this._worldLoc = {
      uViewProj: gl.getUniformLocation(wp, 'uViewProj'),
      uModel: gl.getUniformLocation(wp, 'uModel'),
      uLightVP: gl.getUniformLocation(wp, 'uLightVP'),
      uTex: gl.getUniformLocation(wp, 'uTex'),
      uShadowMap: gl.getUniformLocation(wp, 'uShadowMap'),
      uHasTex: gl.getUniformLocation(wp, 'uHasTex'),
      uTexSize: gl.getUniformLocation(wp, 'uTexSize'),
      uPixelFilter: gl.getUniformLocation(wp, 'uPixelFilter'),
      uAlpha: gl.getUniformLocation(wp, 'uAlpha'),
      uAlphaTest: gl.getUniformLocation(wp, 'uAlphaTest'),
      uIsWater: gl.getUniformLocation(wp, 'uIsWater'),
      uAnimatedWater: gl.getUniformLocation(wp, 'uAnimatedWater'),
      uTime: gl.getUniformLocation(wp, 'uTime'),
      uCameraPos: gl.getUniformLocation(wp, 'uCameraPos'),
      uSunDir: gl.getUniformLocation(wp, 'uSunDir'),
      uSunColor: gl.getUniformLocation(wp, 'uSunColor'),
      uSunIntensity: gl.getUniformLocation(wp, 'uSunIntensity'),
      uAmbientSky: gl.getUniformLocation(wp, 'uAmbientSky'),
      uAmbientGround: gl.getUniformLocation(wp, 'uAmbientGround'),
      uFogColor: gl.getUniformLocation(wp, 'uFogColor'),
      uFogDensity: gl.getUniformLocation(wp, 'uFogDensity'),
      uEnableFog: gl.getUniformLocation(wp, 'uEnableFog'),
      uEnableShadows: gl.getUniformLocation(wp, 'uEnableShadows'),
      uSeasonTint: gl.getUniformLocation(wp, 'uSeasonTint'),
    };

    this._spriteProg = createProgram(gl, SPRITE_VS, SPRITE_FS);
    const sp = this._spriteProg;
    this._spriteLoc = {
      uViewProj: gl.getUniformLocation(sp, 'uViewProj'),
      uWorldPos: gl.getUniformLocation(sp, 'uWorldPos'),
      uSize: gl.getUniformLocation(sp, 'uSize'),
      uCamRight: gl.getUniformLocation(sp, 'uCamRight'),
      uCamUp: gl.getUniformLocation(sp, 'uCamUp'),
      uUvRect: gl.getUniformLocation(sp, 'uUvRect'),
      uTex: gl.getUniformLocation(sp, 'uTex'),
      uTint: gl.getUniformLocation(sp, 'uTint'),
      uAlpha: gl.getUniformLocation(sp, 'uAlpha'),
    };

    this._flatProg = createProgram(gl, FLAT_VS, FLAT_FS);
    this._flatLoc = {
      uViewProj: gl.getUniformLocation(this._flatProg, 'uViewProj'),
      uModel: gl.getUniformLocation(this._flatProg, 'uModel'),
    };

    this._initShadowFbo();
    this._initBuiltInTextures();
    this._initSpriteQuad();
    this._initPlaceholderBox();

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.resize();
    return this;
  }

  _initShadowFbo() {
    const gl = this.gl;
    const size = this._shadowSize;
    this._shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._shadowTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      size,
      size,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._shadowFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this._shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _initBuiltInTextures() {
    const gl = this.gl;

    // 1x1 white fallback texture
    this._whiteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._whiteTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255])
    );

    // Procedural 2.5D Player Trainer (Gen 5 Hilbert-inspired palette)
    const playerCanvas = createProceduralSpriteSheet({
      cap: '#d9383a',
      capAccent: '#f4f6fa',
      hair: '#4a3222',
      skin: '#f6d2b4',
      jacket: '#2563eb',
      shirt: '#f1f5f9',
      pants: '#1e293b',
      shoes: '#dc2626',
      outline: '#161b26',
    });
    this._playerTex = this._uploadCanvasTexture(playerCanvas, gl.NEAREST);

    // Procedural 2.5D NPC palette (Teal/Amber explorer)
    const npcCanvas = createProceduralSpriteSheet({
      cap: '#0f766e',
      capAccent: '#fde68a',
      hair: '#3b2f2f',
      skin: '#f5cfa8',
      jacket: '#f59e0b',
      shirt: '#ffffff',
      pants: '#334155',
      shoes: '#7c2d12',
      outline: '#161b26',
    });
    this._npcTex = this._uploadCanvasTexture(npcCanvas, gl.NEAREST);

    // Soft radial contact shadow
    const shadowCanvas = createContactShadowCanvas();
    this._contactShadowTex = this._uploadCanvasTexture(shadowCanvas, gl.LINEAR);
  }

  _uploadCanvasTexture(canvas, filter) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _initSpriteQuad() {
    const gl = this.gl;
    // 2 triangles: corner (x in -0.5..0.5, y in 0..1) + uv (u, v)
    const verts = new Float32Array([
      -0.5, 0.0, 0.0, 1.0,
       0.5, 0.0, 1.0, 1.0,
       0.5, 1.0, 1.0, 0.0,
      -0.5, 0.0, 0.0, 1.0,
       0.5, 1.0, 1.0, 0.0,
      -0.5, 1.0, 0.0, 0.0,
    ]);
    this._spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this._spriteVao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
  }

  _initPlaceholderBox() {
    const gl = this.gl;
    // Styled 3D glass/wireframe fallback box (32 x 36 x 32) centered in X/Z, resting on y=0
    const hw = 16, h = 34, hd = 16;
    const c = [0.45, 0.72, 0.96, 0.34];
    const faces = [
      // Front
      [-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, 0, hd], [hw, h, hd], [-hw, h, hd],
      // Back
      [hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd],
      // Left
      [-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, 0, -hd], [-hw, h, hd], [-hw, h, -hd],
      // Right
      [hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, 0, hd], [hw, h, -hd], [hw, h, hd],
      // Top
      [-hw, h, hd], [hw, h, hd], [hw, h, -hd], [-hw, h, hd], [hw, h, -hd], [-hw, h, -hd],
    ];
    const data = new Float32Array(faces.length * 7);
    for (let i = 0; i < faces.length; i++) {
      data[i * 7 + 0] = faces[i][0];
      data[i * 7 + 1] = faces[i][1];
      data[i * 7 + 2] = faces[i][2];
      data[i * 7 + 3] = c[0];
      data[i * 7 + 4] = c[1];
      data[i * 7 + 5] = c[2];
      data[i * 7 + 6] = c[3];
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    this._placeholderBoxGpu = { vao, vbo, count: faces.length };
  }

  resize() {
    if (!this.canvas || !this.gl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  setHDSettings(opts = {}) {
    Object.assign(this.settings, opts);
    if (opts.cameraZoom !== undefined) {
      this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, Number(opts.cameraZoom) || 1.0));
    }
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
    return this.settings.cameraMode === 'free' ? this._freeYaw : 0;
  }

  attachCameraControls(element) {
    const onDown = (e) => {
      if (e.button === 0 || e.button === 2) {
        this._dragging = true;
        this._lastMouseX = e.clientX;
        this._lastMouseY = e.clientY;
      }
    };
    const onMove = (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastMouseX;
      const dy = e.clientY - this._lastMouseY;
      this._lastMouseX = e.clientX;
      this._lastMouseY = e.clientY;
      if (this.settings.cameraMode === 'free') {
        this._freeYaw -= dx * 0.0065;
        this._freePitch = Math.max(0.18, Math.min(1.42, this._freePitch + dy * 0.0055));
      }
    };
    const onUp = () => {
      this._dragging = false;
    };
    const onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.08 : 0.92;
      this.settings.cameraZoom = Math.max(0.45, Math.min(2.6, this.settings.cameraZoom * factor));
    };
    const onCtx = (e) => e.preventDefault();

    element.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onCtx);

    this._boundListeners.push(
      [element, 'mousedown', onDown],
      [window, 'mousemove', onMove],
      [window, 'mouseup', onUp],
      [element, 'wheel', onWheel],
      [element, 'contextmenu', onCtx]
    );
  }

  // -------------------------------------------------------------------------
  // Texture & Mesh GPU Upload
  // -------------------------------------------------------------------------

  _getOrLoadTexture(texMeta) {
    if (!texMeta || !texMeta.url) return null;
    const gl = this.gl;
    const key = `${texMeta.url}|${texMeta.repeat_s ? 1 : 0}${texMeta.repeat_t ? 1 : 0}${texMeta.flip_s ? 1 : 0}${texMeta.flip_t ? 1 : 0}`;
    const existing = this._textureCache.get(key);
    if (existing) return existing;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([210, 215, 224, 255])
    );

    const wrapS = texMeta.repeat_s
      ? texMeta.flip_s
        ? gl.MIRRORED_REPEAT
        : gl.REPEAT
      : gl.CLAMP_TO_EDGE;
    const wrapT = texMeta.repeat_t
      ? texMeta.flip_t
        ? gl.MIRRORED_REPEAT
        : gl.REPEAT
      : gl.CLAMP_TO_EDGE;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const record = {
      tex,
      width: texMeta.width || 16,
      height: texMeta.height || 16,
      ready: false,
      name: texMeta.name || '',
    };
    this._textureCache.set(key, record);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!this.gl) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (this.anisoExt) {
        gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
      }
      record.width = img.naturalWidth || record.width;
      record.height = img.naturalHeight || record.height;
      record.ready = true;
    };
    img.src = texMeta.url;
    return record;
  }

  _uploadMeshBatches(mesh3d) {
    const gl = this.gl;
    if (!mesh3d || !Array.isArray(mesh3d.batches)) return [];

    const texMetaByKey = new Map();
    if (Array.isArray(mesh3d.textures)) {
      for (const t of mesh3d.textures) {
        if (t && t.tex_key) texMetaByKey.set(t.tex_key, t);
      }
    }

    const gpuBatches = [];
    for (const batch of mesh3d.batches) {
      if (!batch.positions || !batch.indices || batch.indices.length === 0) continue;

      const positions = new Float32Array(batch.positions);
      const uvs = batch.uvs && batch.uvs.length > 0
        ? new Float32Array(batch.uvs)
        : new Float32Array((positions.length / 3) * 2);
      const colors = batch.colors && batch.colors.length === positions.length
        ? new Float32Array(batch.colors)
        : new Float32Array(positions.length).fill(1.0);

      const useUint32 = (positions.length / 3) > 65535;
      const indices = useUint32 ? new Uint32Array(batch.indices) : new Uint16Array(batch.indices);
      const normals = batch.normals && batch.normals.length === positions.length
        ? new Float32Array(batch.normals)
        : computeNormals(positions, indices);

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

      const normBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

      const colBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);

      const idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      gl.bindVertexArray(null);

      const texMeta = batch.tex_key ? texMetaByKey.get(batch.tex_key) : null;
      const texRec = texMeta ? this._getOrLoadTexture(texMeta) : null;
      const matName = `${batch.material_name || ''} ${batch.tex_name || ''} ${texMeta?.name || ''}`;
      const isWater = WATER_REGEX.test(matName);
      const rawAlpha = batch.alpha !== undefined ? batch.alpha : 31;
      const alphaNorm = rawAlpha > 1 ? Math.min(1.0, rawAlpha / 31.0) : rawAlpha;
      const isTranslucent = alphaNorm < 0.96;

      gpuBatches.push({
        vao,
        buffers: [posBuf, normBuf, uvBuf, colBuf, idxBuf],
        indexCount: indices.length,
        indexType: useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        triangleCount: Math.floor(indices.length / 3),
        texRec,
        alpha: alphaNorm,
        isTranslucent,
        isWater,
        cullMode: batch.cull_mode || 'back',
      });
    }

    return gpuBatches;
  }

  _ensureChunkGpu(chunk) {
    if (!chunk.ready || !chunk.mesh3d) return null;
    const existing = this._chunkGpuCache.get(chunk.key);
    if (existing && !chunk.gpuDirty && existing.chunkId === chunk.chunkId) {
      return existing;
    }
    if (existing) {
      this._disposeBatchList(existing.batches);
    }
    const batches = this._uploadMeshBatches(chunk.mesh3d);
    const gpu = { chunkId: chunk.chunkId, batches };
    this._chunkGpuCache.set(chunk.key, gpu);
    chunk.gpuDirty = false;
    return gpu;
  }

  _ensureBuildingGpu(modelId, isInterior, packId = null) {
    const key = `${isInterior ? 1 : 0}:${packId ?? 'auto'}:${modelId}`;
    const existing = this._buildingGpuCache.get(key);
    if (existing) return existing;

    const mesh = this.streamer.getBuildingMesh(modelId, isInterior, packId);
    if (!mesh) return null; // still loading
    if (mesh.failed) {
      const failedRec = { failed: true, batches: [] };
      this._buildingGpuCache.set(key, failedRec);
      return failedRec;
    }

    const batches = this._uploadMeshBatches(mesh);
    const rec = { failed: batches.length === 0, batches, bounds: mesh.bounds || null };
    this._buildingGpuCache.set(key, rec);
    return rec;
  }

  _ensureCollisionOverlayGpu(chunk) {
    if (!chunk.ready || !chunk.data || !Array.isArray(chunk.data.tiles)) return null;
    const existing = this._overlayGpuCache.get(chunk.key);
    if (existing && existing.chunkId === chunk.chunkId) return existing;

    const gl = this.gl;
    const verts = [];
    const pushQuad = (x0, z0, x1, z1, y, r, g, b, a) => {
      verts.push(
        x0, y, z0, r, g, b, a,
        x1, y, z0, r, g, b, a,
        x1, y, z1, r, g, b, a,
        x0, y, z0, r, g, b, a,
        x1, y, z1, r, g, b, a,
        x0, y, z1, r, g, b, a
      );
    };

    for (const t of chunk.data.tiles) {
      const x0 = -HALF_CHUNK + t.x * TILE_SIZE + 0.8;
      const z0 = -HALF_CHUNK + t.y * TILE_SIZE + 0.8;
      const x1 = x0 + TILE_SIZE - 1.6;
      const z1 = z0 + TILE_SIZE - 1.6;
      const y = (t.elevation && t.elevation < 32 ? t.elevation * 8.0 : 0) + 1.2;
      const beh = t.behavior || 0;

      if (beh >= 0x60 && beh <= 0x6f) {
        pushQuad(x0, z0, x1, z1, y, 0.96, 0.25, 0.85, 0.55); // Door/Warp: magenta
      } else if ((beh >= 0x10 && beh <= 0x18) || (beh >= 0x94 && beh <= 0x97)) {
        pushQuad(x0, z0, x1, z1, y, 0.12, 0.72, 0.96, 0.40); // Water: cyan
      } else if (beh >= 0x38 && beh <= 0x3b) {
        pushQuad(x0, z0, x1, z1, y, 0.98, 0.68, 0.14, 0.50); // Ledge: amber
      } else if (beh >= 2 && beh <= 13) {
        pushQuad(x0, z0, x1, z1, y, 0.16, 0.86, 0.42, 0.36); // Tall grass: emerald
      } else if (!t.walkable || (t.collision & 1) !== 0) {
        pushQuad(x0, z0, x1, z1, y, 0.95, 0.22, 0.22, 0.34); // Blocked: red
      }
    }

    const arr = new Float32Array(verts);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);

    const rec = { chunkId: chunk.chunkId, vao, vbo, count: verts.length / 7 };
    this._overlayGpuCache.set(chunk.key, rec);
    return rec;
  }

  _disposeBatchList(batches) {
    const gl = this.gl;
    if (!gl || !batches) return;
    for (const b of batches) {
      if (b.vao) gl.deleteVertexArray(b.vao);
      if (b.buffers) {
        for (const buf of b.buffers) gl.deleteBuffer(buf);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Lighting & Camera Computation
  // -------------------------------------------------------------------------

  _computeAtmosphere(dt) {
    if (this.settings.timeOfDay === 'auto') {
      this._autoCyclePhase = (this._autoCyclePhase + dt * 0.016) % 1.0;
      const stages = ['night', 'morning', 'day', 'sunset', 'night'];
      const scaled = this._autoCyclePhase * 4.0;
      const idx = Math.floor(scaled) % 4;
      const t = scaled - Math.floor(scaled);
      const a = TIME_PRESETS[stages[idx]];
      const b = TIME_PRESETS[stages[idx + 1]];
      return {
        skyTop: lerpVec3(a.skyTop, b.skyTop, t),
        skyHorizon: lerpVec3(a.skyHorizon, b.skyHorizon, t),
        fogColor: lerpVec3(a.fogColor, b.fogColor, t),
        sunDir: lerpVec3(a.sunDir, b.sunDir, t),
        sunColor: lerpVec3(a.sunColor, b.sunColor, t),
        sunIntensity: lerp(a.sunIntensity, b.sunIntensity, t),
        ambientSky: lerpVec3(a.ambientSky, b.ambientSky, t),
        ambientGround: lerpVec3(a.ambientGround, b.ambientGround, t),
        fogDensity: lerp(a.fogDensity, b.fogDensity, t),
      };
    }
    return TIME_PRESETS[this.settings.timeOfDay] || TIME_PRESETS.day;
  }

  _updateCamera(dt, playerState) {
    const px = playerState ? playerState.x : 0;
    const py = playerState ? playerState.y + (playerState.jumpHeight || 0) : 0;
    const pz = playerState ? playerState.z : 0;

    const zoom = this.settings.cameraZoom;
    let targetDist, pitch, yaw, fovDeg;

    if (this.settings.cameraMode === 'topdown') {
      targetDist = 360 * zoom;
      pitch = 1.32;
      yaw = 0;
      fovDeg = 38;
    } else if (this.settings.cameraMode === 'free') {
      targetDist = 215 * zoom;
      pitch = this._freePitch;
      yaw = this._freeYaw;
      fovDeg = 40;
    } else {
      // Classic Gen 5 tilted miniature perspective
      targetDist = 225 * zoom;
      pitch = 0.66;
      yaw = 0;
      fovDeg = 33;
    }

    this.camYaw = yaw;
    this.camPitch = pitch;

    const desiredTarget = [px, py + 14, pz];
    const smooth = 1.0 - Math.exp(-Math.min(dt, 0.05) * 11.0);
    this.camTarget[0] = lerp(this.camTarget[0], desiredTarget[0], smooth);
    this.camTarget[1] = lerp(this.camTarget[1], desiredTarget[1], smooth);
    this.camTarget[2] = lerp(this.camTarget[2], desiredTarget[2], smooth);

    const horiz = Math.cos(pitch) * targetDist;
    const vert = Math.sin(pitch) * targetDist;

    this.camPos[0] = this.camTarget[0] + Math.sin(yaw) * horiz;
    this.camPos[1] = this.camTarget[1] + vert;
    this.camPos[2] = this.camTarget[2] + Math.cos(yaw) * horiz;

    const aspect = Math.max(0.1, this.canvas.width / Math.max(1, this.canvas.height));
    mat4Perspective(this._proj, (fovDeg * Math.PI) / 180, aspect, 4.0, 3200.0);
    mat4LookAt(this._view, this.camPos, this.camTarget, [0, 1, 0]);
    mat4Multiply(this._viewProj, this._proj, this._view);
  }

  _updateLightMatrix(atmo, focusX, focusY, focusZ) {
    const s = atmo.sunDir;
    const len = Math.hypot(s[0], s[1], s[2]) || 1;
    const lx = s[0] / len, ly = s[1] / len, lz = s[2] / len;

    // Texel-snap shadow frustum center to eliminate shadow swimming
    const extent = 340;
    const texelWorld = (extent * 2) / this._shadowSize;
    const snapX = Math.round(focusX / texelWorld) * texelWorld;
    const snapZ = Math.round(focusZ / texelWorld) * texelWorld;

    const eye = [snapX + lx * 420, focusY + ly * 420, snapZ + lz * 420];
    const target = [snapX, focusY, snapZ];

    mat4Ortho(this._lightProj, -extent, extent, -extent, extent, 20, 1100);
    mat4LookAt(this._lightView, eye, target, [0, 1, 0]);
    mat4Multiply(this._lightVP, this._lightProj, this._lightView);
  }

  // -------------------------------------------------------------------------
  // Main Render Loop
  // -------------------------------------------------------------------------

  render(dt, playerState) {
    const gl = this.gl;
    if (!gl) return this._stats;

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
    const atmo = this._computeAtmosphere(clampedDt);
    const seasonTint = SEASON_TINTS[this.settings.season] || SEASON_TINTS.spring;

    this._updateCamera(clampedDt, playerState);
    this._updateLightMatrix(atmo, this.camTarget[0], this.camTarget[1], this.camTarget[2]);

    const activeChunks = this.streamer ? this.streamer.getActiveChunks() : [];
    const renderItems = [];
    const fallbackBoxes = [];

    for (const chunk of activeChunks) {
      const gpu = this._ensureChunkGpu(chunk);
      if (gpu) {
        const model = mat4Create();
        mat4FromTranslationRotationY(model, chunk.worldX, 0, chunk.worldZ, 0);
        renderItems.push({ gpu, model, isBuilding: false });
      }

      if (this.settings.showBuildings && chunk.ready && Array.isArray(chunk.buildings)) {
        const defaultPack = chunk.data && chunk.data.area_info ? chunk.data.area_info.pack_id : null;
        for (const b of chunk.buildings) {
          const bx = chunk.worldX + b.x * TILE_SIZE;
          const by = b.y * TILE_SIZE;
          const bz = chunk.worldZ + b.z * TILE_SIZE;
          const rotRad = ((b.rotation || 0) / 65536.0) * Math.PI * 2.0;
          const packId = b.pack_id !== undefined && b.pack_id !== null ? b.pack_id : defaultPack;
          const bInt = b.is_interior !== undefined && b.is_interior !== null ? !!b.is_interior : chunk.isInterior;

          const bGpu = this._ensureBuildingGpu(b.model_id, bInt, packId);
          if (bGpu && !bGpu.failed && bGpu.batches.length > 0) {
            const model = mat4Create();
            mat4FromTranslationRotationY(model, bx, by, bz, rotRad);
            renderItems.push({ gpu: bGpu, model, isBuilding: true });
          } else if (bGpu && bGpu.failed) {
            const model = mat4Create();
            mat4FromTranslationRotationY(model, bx, by, bz, rotRad);
            fallbackBoxes.push(model);
          }
        }
      }
    }

    let drawCalls = 0;
    let triangles = 0;
    let chunksRendered = 0;
    let buildingsRendered = 0;
    for (const item of renderItems) {
      if (item.isBuilding) buildingsRendered++;
      else chunksRendered++;
    }

    // 1. Directional Shadow Map Pass
    if (this.settings.enableShadows && renderItems.length > 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
      gl.viewport(0, 0, this._shadowSize, this._shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.5, 2.0);

      gl.useProgram(this._shadowProg);
      gl.uniformMatrix4fv(this._shadowLoc.uLightVP, false, this._lightVP);

      for (const item of renderItems) {
        gl.uniformMatrix4fv(this._shadowLoc.uModel, false, item.model);
        for (const batch of item.gpu.batches) {
          if (batch.isTranslucent) continue;
          gl.bindVertexArray(batch.vao);
          gl.drawElements(gl.TRIANGLES, batch.indexCount, batch.indexType, 0);
          drawCalls++;
        }
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // 2. Main Screen Pass
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(atmo.skyHorizon[0], atmo.skyHorizon[1], atmo.skyHorizon[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 2a. Sky Dome Gradient
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this._skyProg);
    gl.uniform3fv(this._skyLoc.uSkyTop, atmo.skyTop);
    gl.uniform3fv(this._skyLoc.uSkyHorizon, atmo.skyHorizon);
    gl.uniform3fv(this._skyLoc.uSunColor, atmo.sunColor);
    gl.uniform3fv(this._skyLoc.uSeasonTint, seasonTint);
    gl.bindVertexArray(this._skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // 2b. World Terrain & 3D Buildings (Opaque Pass)
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    const loc = this._worldLoc;
    gl.useProgram(this._worldProg);
    gl.uniformMatrix4fv(loc.uViewProj, false, this._viewProj);
    gl.uniformMatrix4fv(loc.uLightVP, false, this._lightVP);
    gl.uniform3fv(loc.uCameraPos, this.camPos);
    gl.uniform3fv(loc.uSunDir, atmo.sunDir);
    gl.uniform3fv(loc.uSunColor, atmo.sunColor);
    gl.uniform1f(loc.uSunIntensity, atmo.sunIntensity);
    gl.uniform3fv(loc.uAmbientSky, atmo.ambientSky);
    gl.uniform3fv(loc.uAmbientGround, atmo.ambientGround);
    gl.uniform3fv(loc.uFogColor, atmo.fogColor);
    gl.uniform1f(loc.uFogDensity, atmo.fogDensity);
    gl.uniform1i(loc.uEnableFog, this.settings.enableFog ? 1 : 0);
    gl.uniform1i(loc.uEnableShadows, this.settings.enableShadows ? 1 : 0);
    gl.uniform1i(loc.uAnimatedWater, this.settings.animatedWater ? 1 : 0);
    gl.uniform1f(loc.uTime, this._elapsed);
    gl.uniform3fv(loc.uSeasonTint, seasonTint);
    gl.uniform1i(
      loc.uPixelFilter,
      this.settings.pixelFilter === 'nearest' ? 1 : this.settings.pixelFilter === 'linear' ? 2 : 0
    );

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._shadowTex);
    gl.uniform1i(loc.uShadowMap, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(loc.uTex, 0);

    const translucentQueue = [];

    const drawBatch = (batch, isTranslucentPass) => {
      const texRec = batch.texRec;
      if (texRec && texRec.tex) {
        gl.bindTexture(gl.TEXTURE_2D, texRec.tex);
        const wantNearest = this.settings.pixelFilter === 'nearest';
        if (texRec.ready) {
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MAG_FILTER,
            wantNearest ? gl.NEAREST : gl.LINEAR
          );
        }
        gl.uniform1i(loc.uHasTex, 1);
        gl.uniform2f(loc.uTexSize, texRec.width, texRec.height);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, this._whiteTex);
        gl.uniform1i(loc.uHasTex, 0);
        gl.uniform2f(loc.uTexSize, 1, 1);
      }

      gl.uniform1f(loc.uAlpha, batch.alpha);
      gl.uniform1i(loc.uAlphaTest, isTranslucentPass ? 0 : 1);
      gl.uniform1i(loc.uIsWater, batch.isWater ? 1 : 0);

      if (batch.cullMode === 'none') {
        gl.disable(gl.CULL_FACE);
      } else {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(batch.cullMode === 'front' ? gl.FRONT : gl.BACK);
      }

      gl.bindVertexArray(batch.vao);
      gl.drawElements(gl.TRIANGLES, batch.indexCount, batch.indexType, 0);
      drawCalls++;
      triangles += batch.triangleCount;
    };

    for (const item of renderItems) {
      gl.uniformMatrix4fv(loc.uModel, false, item.model);
      for (const batch of item.gpu.batches) {
        if (batch.isTranslucent) {
          translucentQueue.push({ model: item.model, batch });
          continue;
        }
        drawBatch(batch, false);
      }
    }

    // 2c. Translucent World Pass
    if (translucentQueue.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const entry of translucentQueue) {
        gl.uniformMatrix4fv(loc.uModel, false, entry.model);
        drawBatch(entry.batch, true);
      }
      gl.depthMask(true);
    }

    gl.disable(gl.CULL_FACE);

    // 2d. Styled 3D Fallback Placeholders (only if a building model failed to load)
    if (fallbackBoxes.length > 0 && this._placeholderBoxGpu) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this._flatProg);
      gl.uniformMatrix4fv(this._flatLoc.uViewProj, false, this._viewProj);
      gl.bindVertexArray(this._placeholderBoxGpu.vao);
      for (const model of fallbackBoxes) {
        gl.uniformMatrix4fv(this._flatLoc.uModel, false, model);
        gl.drawArrays(gl.TRIANGLES, 0, this._placeholderBoxGpu.count);
        drawCalls++;
        triangles += Math.floor(this._placeholderBoxGpu.count / 3);
      }
      gl.depthMask(true);
    }

    // 2e. Optional 32x32 Collision / Grass / Water / Warp Debug Overlay
    if (this.settings.showCollisionOverlay) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this._flatProg);
      gl.uniformMatrix4fv(this._flatLoc.uViewProj, false, this._viewProj);
      for (const chunk of activeChunks) {
        const ov = this._ensureCollisionOverlayGpu(chunk);
        if (!ov || ov.count === 0) continue;
        mat4FromTranslationRotationY(this._modelMat, chunk.worldX, 0, chunk.worldZ, 0);
        gl.uniformMatrix4fv(this._flatLoc.uModel, false, this._modelMat);
        gl.bindVertexArray(ov.vao);
        gl.drawArrays(gl.TRIANGLES, 0, ov.count);
        drawCalls++;
      }
      gl.depthMask(true);
    }

    // 2f. 2.5D Player & NPC Billboards + Contact Shadows
    drawCalls += this._renderEntities(playerState, activeChunks, atmo, seasonTint);

    gl.bindVertexArray(null);

    let texturesLoaded = 0;
    for (const rec of this._textureCache.values()) {
      if (rec.ready) texturesLoaded++;
    }

    this._stats = {
      drawCalls,
      triangles,
      chunksRendered,
      buildingsRendered,
      texturesLoaded,
      fps: this._currentFps,
    };
    return this._stats;
  }

  _renderEntities(playerState, activeChunks, atmo, seasonTint) {
    const gl = this.gl;
    let calls = 0;

    // Compute camera right vector + tilted Y-billboard up vector (authentic Gen 5 2.5D look)
    const camRight = [this._view[0], this._view[4], this._view[8]];
    const viewForward = [-this._view[2], -this._view[6], -this._view[10]];
    // Tilt sprite ~22 deg toward camera so it looks crisp even from tilted/topdown angles
    const tilt = this.settings.cameraMode === 'topdown' ? 0.52 : 0.24;
    let upX = -viewForward[0] * tilt;
    let upY = 1.0;
    let upZ = -viewForward[2] * tilt;
    const upLen = Math.hypot(upX, upY, upZ) || 1;
    const camUp = [upX / upLen, upY / upLen, upZ / upLen];

    // Ground plane right/forward vectors for flat contact shadow
    const shadowRight = [1, 0, 0];
    const shadowForward = [0, 0, 1];

    const entityTint = [
      (atmo.ambientSky[0] * 0.55 + atmo.sunColor[0] * atmo.sunIntensity * 0.55) * seasonTint[0],
      (atmo.ambientSky[1] * 0.55 + atmo.sunColor[1] * atmo.sunIntensity * 0.55) * seasonTint[1],
      (atmo.ambientSky[2] * 0.55 + atmo.sunColor[2] * atmo.sunIntensity * 0.55) * seasonTint[2],
    ];

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this._spriteProg);
    gl.uniformMatrix4fv(this._spriteLoc.uViewProj, false, this._viewProj);
    gl.bindVertexArray(this._spriteVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this._spriteLoc.uTex, 0);

    const drawBillboard = (wx, wy, wz, width, height, tex, uvRect, tint, alpha = 1.0) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform3f(this._spriteLoc.uWorldPos, wx, wy, wz);
      gl.uniform2f(this._spriteLoc.uSize, width, height);
      gl.uniform3fv(this._spriteLoc.uCamRight, camRight);
      gl.uniform3fv(this._spriteLoc.uCamUp, camUp);
      gl.uniform4fv(this._spriteLoc.uUvRect, uvRect);
      gl.uniform3fv(this._spriteLoc.uTint, tint);
      gl.uniform1f(this._spriteLoc.uAlpha, alpha);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls++;
    };

    const drawContactShadow = (wx, wy, wz, radius) => {
      gl.depthMask(false);
      gl.bindTexture(gl.TEXTURE_2D, this._contactShadowTex);
      gl.uniform3f(this._spriteLoc.uWorldPos, wx, wy + 0.55, wz - radius * 0.5);
      gl.uniform2f(this._spriteLoc.uSize, radius, radius);
      gl.uniform3fv(this._spriteLoc.uCamRight, shadowRight);
      gl.uniform3fv(this._spriteLoc.uCamUp, shadowForward);
      gl.uniform4f(this._spriteLoc.uUvRect, 0, 0, 1, 1);
      gl.uniform3f(this._spriteLoc.uTint, 1, 1, 1);
      gl.uniform1f(this._spriteLoc.uAlpha, 0.85);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.depthMask(true);
      calls++;
    };

    // Draw NPCs from active chunks' events.npcs
    for (const chunk of activeChunks) {
      const npcs = chunk.events && Array.isArray(chunk.events.npcs) ? chunk.events.npcs : [];
      for (const npc of npcs) {
        if (
          !chunk.isInterior &&
          npc.matrix_x !== undefined &&
          (npc.matrix_x !== chunk.mx || npc.matrix_y !== chunk.my)
        ) {
          continue;
        }
        const localTx = npc.local_x !== undefined ? npc.local_x : ((npc.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const localTy = npc.local_y !== undefined ? npc.local_y : ((npc.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
        const nwx = chunk.worldX - HALF_CHUNK + (localTx + 0.5) * TILE_SIZE;
        const nwz = chunk.worldZ - HALF_CHUNK + (localTy + 0.5) * TILE_SIZE;
        const rawElev = npc.elevation !== undefined ? npc.elevation : (npc.z || 0);
        const nwy = rawElev > 0 && rawElev < 32 ? rawElev * 8.0 : 0;

        drawContactShadow(nwx, nwy, nwz, 15.0);
        const dirRow = this._facingToRow(npc.facing);
        drawBillboard(
          nwx,
          nwy + 0.5,
          nwz,
          18.0,
          27.0,
          this._npcTex,
          [1 / 3, dirRow / 4, 1 / 3, 1 / 4],
          entityTint,
          1.0
        );
      }
    }

    // Draw Player 2.5D Sprite
    if (playerState) {
      const jumpH = playerState.jumpHeight || 0;
      const shadowScale = Math.max(10.0, 17.0 - jumpH * 0.25);
      drawContactShadow(playerState.x, playerState.y, playerState.z, shadowScale);

      const dirRow = this._facingToRow(playerState.facing || 'south');
      let frameCol = 1;
      if (playerState.isMoving) {
        const step = Math.floor(playerState.walkPhase) % 4;
        frameCol = step === 0 ? 0 : step === 2 ? 2 : 1;
      }

      drawBillboard(
        playerState.x,
        playerState.y + jumpH + 0.5,
        playerState.z,
        19.0,
        28.5,
        this._playerTex,
        [frameCol / 3, dirRow / 4, 1 / 3, 1 / 4],
        entityTint,
        1.0
      );
    }

    return calls;
  }

  _facingToRow(facing) {
    // Accept both string directions and Gen 5 numeric facing (0=north, 1=south, 2=west, 3=east)
    let dirName = facing;
    if (typeof facing === 'number') {
      dirName = facing === 0 ? 'north' : facing === 2 ? 'west' : facing === 3 ? 'east' : 'south';
    }
    // Map world facing relative to camera yaw (in free camera mode)
    const dirAngles = { south: 0, west: Math.PI * 0.5, north: Math.PI, east: -Math.PI * 0.5 };
    let angle = (dirAngles[dirName] ?? 0) - this.camYaw;
    // Normalize to [-PI, PI]
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;

    if (angle >= -Math.PI * 0.25 && angle < Math.PI * 0.25) return 0; // south (facing camera)
    if (angle >= Math.PI * 0.25 && angle < Math.PI * 0.75) return 2;  // west
    if (angle >= -Math.PI * 0.75 && angle < -Math.PI * 0.25) return 3; // east
    return 1; // north (away from camera)
  }

  getStats() {
    return { ...this._stats };
  }

  dispose() {
    for (const [el, evt, fn] of this._boundListeners) {
      el.removeEventListener(evt, fn);
    }
    this._boundListeners = [];

    const gl = this.gl;
    if (!gl) return;

    for (const rec of this._chunkGpuCache.values()) {
      this._disposeBatchList(rec.batches);
    }
    this._chunkGpuCache.clear();

    for (const rec of this._buildingGpuCache.values()) {
      this._disposeBatchList(rec.batches);
    }
    this._buildingGpuCache.clear();

    for (const rec of this._overlayGpuCache.values()) {
      if (rec.vao) gl.deleteVertexArray(rec.vao);
      if (rec.vbo) gl.deleteBuffer(rec.vbo);
    }
    this._overlayGpuCache.clear();

    for (const rec of this._textureCache.values()) {
      if (rec.tex) gl.deleteTexture(rec.tex);
    }
    this._textureCache.clear();

    if (this._shadowFbo) gl.deleteFramebuffer(this._shadowFbo);
    if (this._shadowTex) gl.deleteTexture(this._shadowTex);
    this.gl = null;
  }
}
