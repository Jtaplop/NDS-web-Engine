/**
 * CameraRig - Authentic Nintendo DS Gen 5 Camera Controller
 * Classic DS follow locks to the player with a narrow lens and fixed room/field framing.
 * Free 3D Orbit and Top-Down Aerial keep smooth damping.
 */

import * as THREE from '../../vendor/three-diorama.js';

const FIELD = { distance: 248, pitch: 0.78 };
const ROOM = { distance: 208, pitch: 0.88 };

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export class CameraRig {
  constructor(aspect = 16 / 9) {
    this.camera = new THREE.PerspectiveCamera(28, Math.max(0.1, aspect), 4.0, 3200.0);
    this.target = new THREE.Vector3(0, 8, 0);

    this.freeYaw = 0.0;
    this.freePitch = 0.68;
    this.activeYaw = 0.0;
    this.activePitch = FIELD.pitch;

    this._currentDist = FIELD.distance;
    this._currentPitch = FIELD.pitch;
    this._currentFov = 28.0;
    this._initialized = false;

    this._dragging = false;
    this._lastMouseX = 0;
    this._lastMouseY = 0;
    this._boundListeners = [];
    this._getModeFn = () => 'classic';
    this._onZoomFn = null;
  }

  setAspect(width, height) {
    const aspect = Math.max(0.1, width / Math.max(1, height));
    if (Math.abs(this.camera.aspect - aspect) > 1e-4) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  getYaw(cameraMode = 'classic') {
    return cameraMode === 'free' ? this.freeYaw : 0;
  }

  getPitch() {
    return this.activePitch;
  }

  attachControls(element, getModeFn, onZoomChange) {
    this.detachControls();
    this._getModeFn = getModeFn || (() => 'classic');
    this._onZoomFn = onZoomChange || null;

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

      if (this._getModeFn() === 'free') {
        this.freeYaw -= dx * 0.0065;
        this.freePitch = Math.max(0.16, Math.min(1.44, this.freePitch + dy * 0.0055));
      }
    };

    const onUp = () => {
      this._dragging = false;
    };

    const onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.08 : 0.92;
      if (this._onZoomFn) {
        this._onZoomFn(factor);
      }
    };

    const onContext = (e) => e.preventDefault();

    element.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onContext);

    this._boundListeners.push(
      [element, 'mousedown', onDown],
      [window, 'mousemove', onMove],
      [window, 'mouseup', onUp],
      [element, 'wheel', onWheel],
      [element, 'contextmenu', onContext]
    );
  }

  detachControls() {
    for (const [el, evt, fn] of this._boundListeners) {
      el.removeEventListener(evt, fn);
    }
    this._boundListeners = [];
    this._dragging = false;
  }

  update(dt, playerState, options = {}) {
    const {
      cameraMode = 'classic',
      cameraZoom = 1.0,
      inInterior = false,
    } = options;

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05);
    const px = playerState ? (playerState.x || 0) : 0;
    const py = playerState ? (playerState.y || 0) : 0;
    const pz = playerState ? (playerState.z || 0) : 0;

    let desiredDist;
    let desiredPitch;
    let desiredYaw;
    let desiredFov;

    if (cameraMode === 'topdown') {
      desiredDist = (inInterior ? 250 : 340) * cameraZoom;
      desiredPitch = 1.32;
      desiredYaw = 0;
      desiredFov = 36;
    } else if (cameraMode === 'free') {
      desiredDist = (inInterior ? 175 : 210) * cameraZoom;
      desiredPitch = this.freePitch;
      desiredYaw = this.freeYaw;
      desiredFov = 38;
    } else {
      const preset = inInterior ? ROOM : FIELD;
      desiredDist = preset.distance * cameraZoom;
      desiredPitch = preset.pitch;
      desiredYaw = 0;
      desiredFov = 28;
    }

    const desiredY = py + 8.0;

    if (cameraMode === 'classic') {
      // Lock tightly onto interpolated player position with zero rubber-banding
      this.target.set(px, desiredY, pz);
      this._currentDist = desiredDist;
      this._currentPitch = desiredPitch;
      this._currentFov = desiredFov;
    } else {
      const jumpDist = Math.hypot(px - this.target.x, pz - this.target.z);
      const isTeleport = !this._initialized || jumpDist > 380;

      const posAlpha = isTeleport ? 1.0 : 1.0 - Math.exp(-clampedDt * 14.0);
      const rigAlpha = isTeleport ? 1.0 : 1.0 - Math.exp(-clampedDt * 12.0);

      this.target.x = lerp(this.target.x, px, posAlpha);
      this.target.y = lerp(this.target.y, desiredY, posAlpha);
      this.target.z = lerp(this.target.z, pz, posAlpha);

      this._currentDist = lerp(this._currentDist, desiredDist, rigAlpha);
      this._currentPitch = lerp(this._currentPitch, desiredPitch, rigAlpha);
      this._currentFov = lerp(this._currentFov, desiredFov, rigAlpha);
    }
    this._initialized = true;

    this.activeYaw = desiredYaw;
    this.activePitch = this._currentPitch;

    if (Math.abs(this.camera.fov - this._currentFov) > 0.02) {
      this.camera.fov = this._currentFov;
      this.camera.updateProjectionMatrix();
    }

    const horiz = Math.cos(this._currentPitch) * this._currentDist;
    const vert = Math.sin(this._currentPitch) * this._currentDist;

    this.camera.position.set(
      this.target.x + Math.sin(desiredYaw) * horiz,
      this.target.y + vert,
      this.target.z + Math.cos(desiredYaw) * horiz
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  dispose() {
    this.detachControls();
  }
}
