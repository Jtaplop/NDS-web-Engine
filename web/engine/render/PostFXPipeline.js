/**
 * PostFXPipeline — Strict HDR Linear Post-Processing Pipeline (HalfFloatType)
 * Pass order:
 *  1. RenderPass (HDR Linear)
 *  2. N8AOPostPass (halfRes, aoRadius 14, cool indigo tint #1f2848)
 *  3. EffectPass #1: Selective Bloom (>1.15) + AgX ToneMapping
 *  4. EffectPass #2: Lightweight Diorama Vertical Tilt-Shift (top/bottom 14%)
 *  5. EffectPass #3: SMAA Anti-Aliasing
 */

import * as THREE from '../../vendor/three-diorama.js';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectAttribute,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  N8AOPostPass,
} from '../../vendor/three-diorama.js';

const DIORAMA_TILT_SHIFT_FRAG = /* glsl */ `
uniform float tiltStrength;
uniform float focusBand;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  if (tiltStrength <= 0.001) {
    outputColor = inputColor;
    return;
  }

  float topBlur = smoothstep(1.0 - focusBand, 1.0, uv.y);
  float botBlur = smoothstep(focusBand, 0.0, uv.y) * 0.78;
  float coc = clamp(max(topBlur, botBlur), 0.0, 1.0) * tiltStrength;
  if (coc <= 0.01) {
    outputColor = inputColor;
    return;
  }

  vec2 r = texelSize * (coc * 2.8);
  vec4 blurred = inputColor * 0.24;
  blurred += texture2D(inputBuffer, uv + vec2( r.x,  0.0)) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2(-r.x,  0.0)) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2( 0.0,  r.y)) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2( 0.0, -r.y)) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2( r.x,  r.y) * 0.707) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2(-r.x,  r.y) * 0.707) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2( r.x, -r.y) * 0.707) * 0.095;
  blurred += texture2D(inputBuffer, uv + vec2(-r.x, -r.y) * 0.707) * 0.095;

  outputColor = vec4(mix(inputColor.rgb, blurred.rgb, clamp(coc, 0.0, 0.85)), inputColor.a);
}
`;

class DioramaTiltShiftEffect extends Effect {
  constructor({ strength = 0.85, focusBand = 0.14 } = {}) {
    super('DioramaTiltShiftEffect', DIORAMA_TILT_SHIFT_FRAG, {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map([
        ['tiltStrength', new THREE.Uniform(strength)],
        ['focusBand', new THREE.Uniform(focusBand)],
      ]),
    });
  }

  setStrength(value) {
    this.uniforms.get('tiltStrength').value = value;
  }
}

export class PostFXPipeline {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   */
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const size = renderer.getSize(new THREE.Vector2());
    const width = Math.max(1, size.x);
    const height = Math.max(1, size.y);

    // Strict HDR Linear HalfFloatType composer (never RGBA8)
    this.composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      multisampling: 0,
    });

    // 1. HDR Linear Scene RenderPass
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    // 2. N8AOPostPass (halfRes for < 1.5ms budget, cool indigo AO tint)
    this.n8aoPass = new N8AOPostPass(scene, camera, width, height);
    this.n8aoPass.setQualityMode('Low');
    this.n8aoPass.configuration.halfRes = true;
    this.n8aoPass.configuration.aoRadius = 14.0;
    this.n8aoPass.configuration.distanceFalloff = 1.0;
    this.n8aoPass.configuration.intensity = 1.6;
    // Pass sRGB bytes in LinearSRGBColorSpace because N8AOPostPass calls .convertSRGBToLinear() internally
    this.n8aoPass.configuration.color = new THREE.Color().setRGB(
      0x1f / 255,
      0x28 / 255,
      0x48 / 255,
      THREE.LinearSRGBColorSpace
    );
    this.n8aoPass.configuration.gammaCorrection = false;
    this.composer.addPass(this.n8aoPass);

    // 3. Selective HDR Bloom + AgX Tone Mapping
    this._bloomEnabled = true;
    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.15,
      luminanceSmoothing: 0.25,
      intensity: 0.42,
      resolutionScale: 0.5,
    });
    const origBloomUpdate = this.bloomEffect.update.bind(this.bloomEffect);
    this.bloomEffect.update = (r, inputBuffer, dt) => {
      if (this._bloomEnabled) {
        origBloomUpdate(r, inputBuffer, dt);
      }
    };

    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX,
    });

    this.hdrGradePass = new EffectPass(camera, this.bloomEffect, this.toneMappingEffect);
    this.composer.addPass(this.hdrGradePass);

    // 4. Lightweight Diorama Vertical Tilt-Shift (top/bottom 14% softening)
    this.tiltShiftEffect = new DioramaTiltShiftEffect({
      strength: 0.85,
      focusBand: 0.14,
    });
    this.tiltShiftPass = new EffectPass(camera, this.tiltShiftEffect);
    this.composer.addPass(this.tiltShiftPass);

    // 5. Clean SMAA Anti-Aliasing
    this.smaaEffect = new SMAAEffect({
      preset: SMAAPreset.MEDIUM,
    });
    this.smaaPass = new EffectPass(camera, this.smaaEffect);
    this.composer.addPass(this.smaaPass);

    this.options = {
      enableBloom: false,
      enableTiltShift: false,
      enableAO: false,
      visualStyle: 'native',
      cameraMode: 'classic',
      inInterior: false,
    };
    this._syncRenderToScreen();
  }

  setSize(width, height) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    // updateStyle=false so CSS layout controls canvas element dimensions
    this.composer.setSize(w, h, false);
  }

  setOptions(opts = {}) {
    Object.assign(this.options, opts);
    const isDirect = this.options.visualStyle === 'native' || this.options.visualStyle === 'classic';

    this.n8aoPass.enabled = Boolean(this.options.enableAO && !isDirect);

    this._bloomEnabled = Boolean(this.options.enableBloom && !isDirect);
    this.bloomEffect.blendMode.opacity.value = this._bloomEnabled ? 1.0 : 0.0;

    this.toneMappingEffect.mode = isDirect ? ToneMappingMode.LINEAR : ToneMappingMode.AGX;

    const allowTilt =
      Boolean(this.options.enableTiltShift) &&
      !isDirect &&
      this.options.cameraMode === 'classic';
    this.tiltShiftPass.enabled = allowTilt;
    this.tiltShiftEffect.setStrength(this.options.inInterior ? 0.40 : 0.85);

    this.smaaPass.enabled = !isDirect;

    this._syncRenderToScreen();
  }

  _syncRenderToScreen() {
    let lastEnabled = null;
    for (const pass of this.composer.passes) {
      pass.renderToScreen = false;
      if (pass.enabled) lastEnabled = pass;
    }
    if (lastEnabled) {
      lastEnabled.renderToScreen = true;
    }
  }

  render(dt) {
    if (this.options.visualStyle === 'native') {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render(dt);
  }

  dispose() {
    this.composer.dispose();
  }
}
