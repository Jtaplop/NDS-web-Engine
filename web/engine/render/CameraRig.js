/**
 * CameraRig — Smooth Exponentially-Damped Diorama Camera Controller
 * Supports Classic Gen 5 follow (with smart indoor room framing), Free 3D Orbit, and Top-Down Aerial.
 */

import * as THREE from '../../vendor/three-diorama.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export class CameraRig {
  constructor(aspect = 16 / 9) {
    this.camera = new THREE.PerspectiveCamera(28, Math.max(0.1, aspect), 4.0, 3200.0);
    this.target = new THREE.Vector3(0, 12, 0);

    this.freeYaw = 0.0;
    this.freePitch = 0.68;
    this.activeYaw = 0.0;
    this.activePitch = 0.92;

    this._currentDist = 245.0;
    this._currentPitch = 0.92;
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
      activeChunks = [],
    } = options;

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05);
    const px = playerState ? playerState.x : 0;
    const py = playerState ? playerState.y + (playerState.jumpHeight || 0) : 0;
    const pz = playerState ? playerState.z : 0;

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
      // Authentic PokeMMO / Gen 5 steeper 2.5D DS camera perspective
      desiredDist = (inInterior ? 195 : 245) * cameraZoom;
      desiredPitch = inInterior ? 0.88 : 0.92;
      desiredYaw = 0;
      desiredFov = inInterior ? 30 : 28;
    }

    let focusX = px;
    let focusZ = pz;
    // Pull target subtly toward interior room center so north walls & 16+ decorations stay framed cleanly
    if (inInterior && cameraMode === 'classic' && activeChunks.length === 1) {
      const ch = activeChunks[0];
      const b = ch && ch.mesh3d && ch.mesh3d.bounds;
      if (b && b.max_x > b.min_x && b.max_z > b.min_z) {
        const roomCx = ch.worldX + (b.min_x + b.max_x) * 0.5;
        const roomCz = ch.worldZ + (b.min_z + b.max_z) * 0.5;
        focusX = lerp(px, roomCx, 0.38);
        focusZ = lerp(pz, roomCz, 0.42);
      }
    }

    const desiredY = py + 13.0;
    const jumpDist = Math.hypot(focusX - this.target.x, focusZ - this.target.z);
    const isTeleport = !this._initialized || jumpDist > 380;

    const posAlpha = isTeleport ? 1.0 : 1.0 - Math.exp(-clampedDt * 12.0);
    const rigAlpha = isTeleport ? 1.0 : 1.0 - Math.exp(-clampedDt * 10.0);

    this.target.x = lerp(this.target.x, focusX, posAlpha);
    this.target.y = lerp(this.target.y, desiredY, posAlpha);
    this.target.z = lerp(this.target.z, focusZ, posAlpha);

    this._currentDist = lerp(this._currentDist, desiredDist, rigAlpha);
    this._currentPitch = lerp(this._currentPitch, desiredPitch, rigAlpha);
    this._currentFov = lerp(this._currentFov, desiredFov, rigAlpha);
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
