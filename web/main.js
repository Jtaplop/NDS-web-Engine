/**
 * PokéForge Runner — Main Application Entry & Game Loop
 * Coordinates WorldStreamer, OverworldPhysics, HD3DRenderer, and SecondScreenUI.
 */

import { WorldStreamer } from './engine/streamer.js';
import { OverworldPhysics, FIXED_DT, MAX_SUB_STEPS } from './engine/physics.js';
import { NpcManager } from './engine/entities.js';
import { HD3DRenderer } from './engine/renderer3d.js';
import { RenderEngine } from './engine/render/RenderEngine.js';
import { SecondScreenUI } from './ui/second_screen.js';
import { BattleUI } from './ui/battle.js';

const TOD_LABELS = {
  morning: 'Mañana',
  day: 'Día',
  sunset: 'Atardecer',
  night: 'Noche',
  auto: 'Ciclo Auto',
};

const SEASON_LABELS = {
  spring: 'Primavera',
  summer: 'Verano',
  autumn: 'Otoño',
  winter: 'Invierno',
};

const CAMERA_LABELS = {
  classic: 'Clásica Gen 5',
  free: 'Libre 3D',
  topdown: 'Aérea',
};

const TOD_ICONS = {
  morning: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"></path><path d="m4.93 10.93 1.41 1.41"></path><path d="M2 18h2"></path><path d="M20 18h2"></path><path d="m19.07 10.93-1.41 1.41"></path><path d="M22 22H2"></path><path d="m8 6 4-4 4 4"></path><path d="M16 18a4 4 0 0 0-8 0"></path></svg>',
  day: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m4.93 4.93 1.41 1.41"></path><path d="m17.66 17.66 1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="m6.34 17.66-1.41 1.41"></path><path d="m19.07 4.93-1.41 1.41"></path></svg>',
  sunset: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10V2"></path><path d="m4.93 10.93 1.41 1.41"></path><path d="M2 18h2"></path><path d="M20 18h2"></path><path d="m19.07 10.93-1.41 1.41"></path><path d="M22 22H2"></path><path d="m16 6-4 4-4-4"></path><path d="M16 18a4 4 0 0 0-8 0"></path></svg>',
  night: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>',
  auto: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} en ${url}`);
  }
  return res.json();
}

class RunnerApp {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.elBootOverlay = document.getElementById('boot-overlay');
    this.elBootStatus = document.getElementById('boot-status');
    this.elBootError = document.getElementById('boot-error');
    this.elWarpFade = document.getElementById('warp-fade');
    this.elEncounterFlash = document.getElementById('encounter-flash');

    // HUD elements
    this.elZoneName = document.getElementById('hud-zone-name');
    this.elZoneBadge = document.getElementById('hud-zone-badge');
    this.elCoords = document.getElementById('hud-coords');
    this.elChunk = document.getElementById('hud-chunk');
    this.elNoclipTag = document.getElementById('hud-noclip-tag');
    this.elTodIcon = document.getElementById('hud-tod-icon');
    this.elTodLabel = document.getElementById('hud-tod-label');
    this.elSeasonLabel = document.getElementById('hud-season-label');
    this.elFps = document.getElementById('hud-fps');
    this.elBtnOpenDs = document.getElementById('btn-open-ds');
    this.elHudControls = document.getElementById('hud-controls');
    this.elBtnHideHints = document.getElementById('btn-hide-hints');
    this.elToast = document.getElementById('hud-toast');

    // Cozy NPC Dialogue Box elements
    this.elDialogueBox = document.getElementById('npc-dialogue-box');
    this.elDialogueSpeaker = document.getElementById('npc-dialogue-speaker');
    this.elDialogueZone = document.getElementById('npc-dialogue-zone');
    this.elDialogueText = document.getElementById('npc-dialogue-text');
    this.elBtnCloseDialogue = document.getElementById('btn-close-dialogue');

    this.status = null;
    this.worldData = null;
    this.streamer = null;
    this.npcManager = null;
    this.physics = null;
    this.renderer = null;
    this.ui = null;
    this.battleUI = null;

    this.ready = false;
    this.isTransitioning = false;
    this.dialogueOpen = false;
    this._activeDialogue = null;
    this._hintsHiddenManually = false;
    this.stepsSinceBattle = 0;
    this._encounterPending = false;
    this.lastOverworldPos = { mx: 24, my: 22, tileX: 16, tileY: 16, chunkId: 0 };
    this.lastHudChunkId = null;
    this.errors = [];

    this._toastTimer = null;
    this._fpsFrames = 0;
    this._fpsAccum = 0;
    this._lastFrameTime = 0;
    this._accumulator = 0;
    this._rafId = 0;
    this._lastHudUpdateMs = 0;
    this._hudTextCache = {
      zoneName: '',
      zoneBadge: '',
      coords: '',
      chunk: '',
      fps: '',
    };

    window.addEventListener('error', (e) => {
      this.errors.push(e.message || String(e));
    });
    window.addEventListener('unhandledrejection', (e) => {
      this.errors.push(String(e.reason?.message || e.reason || 'Unhandled rejection'));
    });
  }

  _setBootStatus(msg) {
    if (this.elBootStatus) this.elBootStatus.textContent = msg;
  }

  _showBootError(msg) {
    if (this.elBootError) {
      this.elBootError.textContent = msg;
      this.elBootError.classList.remove('hidden');
    }
  }

  showToast(message, durationMs = 2000) {
    if (!this.elToast) return;
    this.elToast.textContent = message;
    this.elToast.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.elToast?.classList.add('hidden');
    }, durationMs);
  }

  async boot() {
    try {
      this._setBootStatus('Cargando estado de la ROM NDS...');
      const [status, worldData] = await Promise.all([
        fetchJson('/api/status'),
        fetchJson('/api/world'),
      ]);
      this.status = status;
      this.worldData = worldData;

      this._setBootStatus('Inicializando streaming de mundo Teselia...');
      this.streamer = new WorldStreamer({
        onChunkLoaded: () => {
          this.npcManager?.syncChunks(this.streamer.getActiveChunks());
          this._refreshZoneHud();
        },
        onChunkUnloaded: () => {
          this.npcManager?.syncChunks(this.streamer.getActiveChunks());
        },
        onMatrixChanged: () => {
          this.npcManager?.syncChunks(this.streamer.getActiveChunks());
          this._refreshZoneHud();
        },
      });
      await this.streamer.init(worldData);
      this.npcManager = new NpcManager(this.streamer);

      const urlParams = new URLSearchParams(window.location.search);
      const useLegacyEngine = urlParams.get('engine') === 'legacy';
      this._setBootStatus(
        useLegacyEngine
          ? 'Inicializando motor 3D WebGL2 HD (Legacy)...'
          : 'Inicializando motor HDR Diorama (Three.js)...'
      );
      this.renderer = useLegacyEngine
        ? new HD3DRenderer(this.canvas, this.streamer)
        : new RenderEngine(this.canvas, this.streamer);
      this.renderer.init();
      this.renderer.attachCameraControls(this.canvas);

      this.physics = new OverworldPhysics(this.streamer, {
        npcManager: this.npcManager,
        onWarp: (warp) => this.handleWarp(warp),
        onZoneChange: (zoneInfo) => {
          if (zoneInfo?.locationName) {
            this.showToast(zoneInfo.locationName, 1600);
          }
          this._refreshZoneHud();
        },
        onStep: () => {
          const st = this.physics.getState();
          if ((this.streamer.getActiveMatrixId() ?? 0) === 0) {
            this.streamer.updateFocus(st.mx, st.my);
          }
          this._onPlayerStep(st);
        },
        onGrassRustle: () => {
          // Handled via _onPlayerStep for consistent cooldown & cave support
        },
      });

      this.battleUI = new BattleUI({
        onBattleEnd: (res) => {
          this.stepsSinceBattle = 0;
          this.physics?.clearInputs();
          if (this.battleUI?.party) {
            this.ui?.setTeamData({ party: this.battleUI.party });
          }
          if (res?.outcome === 'caught' && res.enemy?.name) {
            this.showToast(`¡${res.enemy.name} atrapado!`, 2400);
          }
        },
      });

      this.ui = new SecondScreenUI({
        onFastTravel: (dest) => this.fastTravel(dest),
        onSettingsChange: (partial) => this.applyHDSettings(partial),
        onNoclipChange: (enabled) => this.setNoclip(enabled),
        onWarp: (warp) => this.handleWarp(warp),
        onReturnOverworld: () => this.returnToOverworld(),
        onToggle: (open) => {
          if (open) {
            this.closeDialogue();
            this.physics?.clearInputs();
          }
        },
      });

      this.ui.setRomInfo(status);
      this.ui.setWorldData(worldData);
      this.ui.syncSettings(this.renderer.getHDSettings(), false);
      this._updateEnvHud();

      // Load sample Pokémon team for 2nd screen & battle system
      fetchJson('/api/pokemon/sample')
        .then((sample) => {
          this.ui.setTeamData(sample);
          const list = Array.isArray(sample)
            ? sample
            : sample?.party || sample?.team || sample?.pokemon || [];
          this.battleUI?.setParty(list);
        })
        .catch(() => this.ui.setTeamData([]));

      // Determine spawn in Pueblo Arcilla (Chunk 0)
      this._setBootStatus('Cargando Pueblo Arcilla (Chunk #0)...');
      await this._spawnInitialPlayer();
      this.npcManager?.syncChunks(this.streamer.getActiveChunks());

      this._bindGlobalEvents();
      this._exposeDebugHandle();

      // Hide boot overlay
      this.ready = true;
      this.elBootOverlay?.classList.add('fade-out');
      setTimeout(() => this.elBootOverlay?.classList.add('hidden'), 300);

      // Start 60Hz fixed-timestep game loop
      this._lastFrameTime = performance.now();
      this._accumulator = 0;
      this._rafId = requestAnimationFrame((t) => this._loop(t));
    } catch (err) {
      this.errors.push(err?.message || String(err));
      this._setBootStatus('Error al inicializar el motor');
      this._showBootError(err?.message || String(err));
      console.error('[RunnerApp] Boot error:', err);
    }
  }

  async _spawnInitialPlayer() {
    const start = this.status?.start || this.status?.spawn || {};
    const startChunkId = start.chunk_id ?? this.status?.start_chunk_id ?? 0;
    const cell = this.streamer.findMatrixCellForChunk(startChunkId);
    const mx = start.matrix_x ?? start.mx ?? cell?.mx ?? 24;
    const my = start.matrix_y ?? start.my ?? cell?.my ?? 23;

    await this.streamer.updateFocus(mx, my);

    const walkable = await this.streamer.findWalkableTile(startChunkId);
    const tileX = start.tile_x ?? walkable?.tileX ?? 15;
    const tileY = start.tile_y ?? walkable?.tileY ?? 15;

    this.lastOverworldPos = { mx, my, tileX, tileY, chunkId: startChunkId };
    this.physics.teleportTo(mx, my, tileX, tileY, 'south');
    this._refreshZoneHud();
  }

  _bindGlobalEvents() {
    window.addEventListener('resize', () => {
      this.renderer?.resize();
    });

    window.addEventListener('blur', () => {
      this.physics?.clearInputs();
    });

    this.elBtnOpenDs?.addEventListener('click', () => {
      this.ui?.toggle();
    });

    this.elBtnHideHints?.addEventListener('click', () => {
      this._hintsHiddenManually = true;
      this.elHudControls?.classList.add('hidden');
    });

    this.elBtnCloseDialogue?.addEventListener('click', () => {
      this.closeDialogue();
    });

    window.addEventListener('keydown', (e) => {
      const targetTag = e.target?.tagName;
      const isTyping = targetTag === 'INPUT' || targetTag === 'TEXTAREA';

      if (e.code === 'Escape') {
        if (this.dialogueOpen) {
          e.preventDefault();
          this.closeDialogue();
          return;
        }
        if (this.ui?.isOpen) {
          e.preventDefault();
          this.ui.close();
        }
        return;
      }

      if (e.code === 'Tab') {
        e.preventDefault();
        this.closeDialogue();
        this.ui?.toggle();
        return;
      }

      if (isTyping) return;

      if (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter') {
        if (this.dialogueOpen) {
          e.preventDefault();
          if (!e.repeat) this.closeDialogue();
          return;
        }
        if (!this.ui?.isOpen && !this.battleUI?.isActive && !this.isTransitioning) {
          const allowNoclipFly = this.physics?.noclip && (e.code === 'Space' || e.code === 'KeyE');
          if (!allowNoclipFly) {
            e.preventDefault();
            if (!e.repeat) this.interactNpc();
            return;
          }
        }
      }

      if (this.dialogueOpen) return;

      if (e.code === 'KeyM') {
        e.preventDefault();
        this.ui?.toggle();
        return;
      }

      if (e.code === 'KeyC') {
        const mode = this.renderer?.cycleCameraMode();
        if (mode) {
          this.ui?.syncSettings(this.renderer.getHDSettings(), this.physics.getState().noclip);
          this.showToast(`Cámara: ${CAMERA_LABELS[mode] || mode}`);
        }
        return;
      }

      if (e.code === 'KeyT') {
        const tod = this.renderer?.cycleTimeOfDay();
        if (tod) {
          this._updateEnvHud();
          this.ui?.syncSettings(this.renderer.getHDSettings(), this.physics.getState().noclip);
          this.showToast(`Hora del día: ${TOD_LABELS[tod] || tod}`);
        }
        return;
      }

      if (e.code === 'KeyV') {
        const enabled = this.physics?.toggleNoclip();
        this._updateNoclipHud(enabled);
        this.ui?.syncSettings(this.renderer.getHDSettings(), enabled);
        this.showToast(enabled ? 'Modo Noclip / Volar activado' : 'Modo Noclip desactivado');
        return;
      }

      if (e.code === 'KeyH') {
        this.elHudControls?.classList.toggle('hidden');
        this._hintsHiddenManually = Boolean(this.elHudControls?.classList.contains('hidden'));
        return;
      }

      // Forward movement keys to physics when 2nd screen, battle & dialogue are closed
      if (!this.ui?.isOpen && !this.battleUI?.isActive && !this.dialogueOpen) {
        this.physics?.setKey(e.code, true);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.physics?.setKey(e.code, false);
    });
  }

  interactNpc() {
    if (!this.ready || this.isTransitioning || this.battleUI?.isActive || this.ui?.isOpen) {
      return null;
    }
    const playerState = this.physics?.getState();
    const res = this.npcManager?.interactFacing(playerState, this.streamer);
    if (!res) return null;

    this.physics?.clearInputs();
    this.dialogueOpen = true;
    this._activeDialogue = res;

    const speaker = res.npc?.spriteId !== undefined
      ? `Habitante de Teselia · #${res.npc.id ?? 0}`
      : 'Habitante de Teselia';
    if (this.elDialogueSpeaker) this.elDialogueSpeaker.textContent = speaker;
    if (this.elDialogueZone) this.elDialogueZone.textContent = res.npc?.zoneName || 'Teselia';
    if (this.elDialogueText) this.elDialogueText.textContent = res.text;
    this.elDialogueBox?.classList.remove('hidden');
    this.elHudControls?.classList.add('hidden');
    return res;
  }

  closeDialogue() {
    if (!this.dialogueOpen && this.elDialogueBox?.classList.contains('hidden')) {
      return;
    }
    this.dialogueOpen = false;
    this._activeDialogue = null;
    this.elDialogueBox?.classList.add('hidden');
    if (!this._hintsHiddenManually) {
      this.elHudControls?.classList.remove('hidden');
    }
  }

  applyHDSettings(partial) {
    if (!this.renderer) return;
    this.renderer.setHDSettings(partial);
    this._updateEnvHud();
    this.ui?.syncSettings(this.renderer.getHDSettings(), this.physics?.getState().noclip ?? false);
  }

  setNoclip(enabled) {
    if (!this.physics) return;
    this.physics.setNoclip(Boolean(enabled));
    this._updateNoclipHud(Boolean(enabled));
    this.ui?.syncSettings(this.renderer?.getHDSettings(), Boolean(enabled));
  }

  _updateNoclipHud(enabled) {
    this.elNoclipTag?.classList.toggle('hidden', !enabled);
  }

  _updateEnvHud() {
    const settings = this.renderer?.getHDSettings();
    if (!settings) return;
    const tod = settings.timeOfDay || 'day';
    const season = settings.season || 'spring';
    if (this.elTodLabel) this.elTodLabel.textContent = TOD_LABELS[tod] || tod;
    if (this.elSeasonLabel) this.elSeasonLabel.textContent = SEASON_LABELS[season] || season;
    if (this.elTodIcon) this.elTodIcon.innerHTML = TOD_ICONS[tod] || TOD_ICONS.day;
  }

  async _withWarpFade(fn) {
    if (this.isTransitioning) return;
    this.isTransitioning = true;
    this.closeDialogue();
    this.physics?.clearInputs();
    this.elWarpFade?.classList.add('active');
    await sleep(190);
    try {
      await fn();
      this.npcManager?.syncChunks(this.streamer.getActiveChunks());
      this._accumulator = 0;
    } finally {
      await sleep(90);
      this.elWarpFade?.classList.remove('active');
      this.isTransitioning = false;
      this._refreshZoneHud();
    }
  }

  async fastTravel(dest) {
    if (!dest) return;
    const label = dest.name || dest.label || 'Destino';
    this.ui?.close();

    await this._withWarpFade(async () => {
      const targetMatrix = dest.matrixId ?? dest.matrix_id ?? 0;
      const rawMx = dest.mx ?? dest.matrix_x;
      const rawMy = dest.my ?? dest.matrix_y;
      const rawChunkId = dest.chunkId ?? dest.chunk_id;
      const rawTileX = dest.tileX ?? dest.tile_x;
      const rawTileY = dest.tileY ?? dest.tile_y;

      // Save overworld position if leaving Matrix 0
      if ((this.streamer.getActiveMatrixId() ?? 0) === 0 && targetMatrix !== 0) {
        const st = this.physics.getState();
        this.lastOverworldPos = { mx: st.mx, my: st.my, tileX: st.tileX, tileY: st.tileY };
      }

      if (targetMatrix === 0) {
        let mx = rawMx;
        let my = rawMy;
        const chunkId = rawChunkId;

        if ((mx === null || mx === undefined || my === null || my === undefined) && chunkId !== null && chunkId !== undefined) {
          const cell = this.streamer.findMatrixCellForChunk(chunkId);
          if (cell) {
            mx = cell.mx;
            my = cell.my;
          }
        }
        mx = mx ?? 24;
        my = my ?? 23;

        await this.streamer.loadMatrix(0, mx, my);
        const cellInfo = this.streamer.getMatrixCell(mx, my);
        const cid = chunkId ?? cellInfo?.chunkId ?? 0;
        const walkable = await this.streamer.findWalkableTile(cid);
        const tx = rawTileX ?? walkable?.tileX ?? 16;
        const ty = rawTileY ?? walkable?.tileY ?? 16;
        this.physics.teleportTo(mx, my, tx, ty, 'south');
      } else {
        // Interior / alternate matrix (e.g. Ciudad Porcelana M8, Cueva Electrorroca M23)
        const mx = rawMx ?? 0;
        const my = rawMy ?? 0;
        await this.streamer.loadMatrix(targetMatrix, mx, my);
        const cellInfo = this.streamer.getMatrixCell(mx, my);
        const cid = rawChunkId ?? cellInfo?.chunkId;
        const walkable = cid !== null && cid !== undefined ? await this.streamer.findWalkableTile(cid) : null;
        const tx = rawTileX ?? walkable?.tileX ?? 16;
        const ty = rawTileY ?? walkable?.tileY ?? 16;
        this.physics.teleportTo(mx, my, tx, ty, 'north');
      }
    });

    this.showToast(`Teletransporte: ${label}`);
  }

  async handleWarp(warp) {
    if (!warp || this.isTransitioning) return;
    this.ui?.close();

    const destHeader = warp.dest_header_id ?? warp.dest_header ?? warp.dest_map ?? warp.target_header;
    const zones = this.worldData?.zones || [];
    const zone = destHeader !== undefined && destHeader !== null
      ? zones.find((z) => (z.header_id ?? z.id) === destHeader)
      : null;

    const currentMatrix = this.streamer.getActiveMatrixId() ?? 0;
    const destMatrix = warp.dest_matrix_id ?? warp.dest_matrix ?? zone?.matrix_id ?? (currentMatrix === 0 ? 1 : 0);
    const destName = warp.dest_location_name || warp.dest_name || zone?.location_name || zone?.name || `Zona #${destHeader ?? '?'}`;

    // If returning from interior to Matrix 0 without explicit coords, restore lastOverworldPos
    if (
      destMatrix === 0 &&
      currentMatrix !== 0 &&
      warp.dest_local_x === undefined &&
      warp.dest_x === undefined &&
      warp.dest_matrix_x === undefined
    ) {
      await this.returnToOverworld();
      return;
    }

    await this._withWarpFade(async () => {
      if (currentMatrix === 0 && destMatrix !== 0) {
        const st = this.physics.getState();
        this.lastOverworldPos = { mx: st.mx, my: st.my, tileX: st.tileX, tileY: st.tileY };
      }

      if (destMatrix === 0) {
        const mx = warp.dest_matrix_x ?? warp.dest_mx ?? (typeof warp.dest_x === 'number' ? Math.floor(warp.dest_x / 32) : this.lastOverworldPos.mx);
        const my = warp.dest_matrix_y ?? warp.dest_my ?? (typeof warp.dest_y === 'number' ? Math.floor(warp.dest_y / 32) : this.lastOverworldPos.my);
        const tx = warp.dest_local_x ?? (typeof warp.dest_x === 'number' ? ((warp.dest_x % 32) + 32) % 32 : this.lastOverworldPos.tileX);
        const ty = warp.dest_local_y ?? (typeof warp.dest_y === 'number' ? ((warp.dest_y % 32) + 32) % 32 : this.lastOverworldPos.tileY);

        await this.streamer.loadMatrix(0, mx, my);
        this.physics.teleportTo(mx, my, tx, ty, 'south');
      } else {
        const mx = warp.dest_matrix_x ?? warp.dest_mx ?? 0;
        const my = warp.dest_matrix_y ?? warp.dest_my ?? 0;
        await this.streamer.loadMatrix(destMatrix, mx, my);
        const cellInfo = this.streamer.getMatrixCell(mx, my);
        const cid = warp.dest_chunk_id ?? cellInfo?.chunkId;
        const walkable = cid !== null && cid !== undefined ? await this.streamer.findWalkableTile(cid) : null;
        const tx =
          typeof warp.dest_local_x === 'number'
            ? warp.dest_local_x
            : typeof warp.dest_x === 'number' && warp.dest_x < 32
              ? warp.dest_x
              : (walkable?.tileX ?? 16);
        const ty =
          typeof warp.dest_local_y === 'number'
            ? warp.dest_local_y
            : typeof warp.dest_y === 'number' && warp.dest_y < 32
              ? warp.dest_y
              : (walkable?.tileY ?? 16);
        this.physics.teleportTo(mx, my, tx, ty, 'north');
      }
    });

    this.showToast(`Entrando a ${destName}`);
  }

  async returnToOverworld() {
    this.ui?.close();
    const pos = this.lastOverworldPos || { mx: 24, my: 22, tileX: 16, tileY: 16 };
    await this._withWarpFade(async () => {
      await this.streamer.loadMatrix(0, pos.mx, pos.my);
      this.physics.teleportTo(pos.mx, pos.my, pos.tileX, pos.tileY, 'south');
    });
    this.showToast('De vuelta en Teselia');
  }

  _setHudText(el, key, value) {
    if (!el || this._hudTextCache[key] === value) return;
    this._hudTextCache[key] = value;
    el.textContent = value;
  }

  _refreshZoneHud() {
    if (!this.physics || !this.streamer) return;
    const st = this.physics.getState();
    const zoneInfo = this.streamer.getCurrentZoneInfo(st.x, st.z);

    this._setHudText(this.elZoneName, 'zoneName', zoneInfo?.locationName || 'Teselia');
    const matId = zoneInfo?.matrixId ?? this.streamer.getActiveMatrixId() ?? 0;
    this._setHudText(this.elZoneBadge, 'zoneBadge', matId === 0 ? 'Teselia' : `Interior M${matId}`);
    this._setHudText(this.elCoords, 'coords', `X: ${st.tileX}, Y: ${st.tileY}`);
    const cid = zoneInfo?.chunkId;
    this._setHudText(this.elChunk, 'chunk', cid !== null && cid !== undefined ? `Chunk #${cid}` : 'Chunk --');

    this.ui?.updatePlayerState(st, zoneInfo);
  }

  _loop(now) {
    this._rafId = requestAnimationFrame((t) => this._loop(t));

    const rawDt = Math.max(0, (now - this._lastFrameTime) / 1000);
    this._lastFrameTime = now;
    const clampedDt = Math.min(rawDt, 0.05);

    if (!this.isTransitioning && !this.battleUI?.isActive && this.physics && this.renderer) {
      this._accumulator += clampedDt;
      const yaw = this.renderer.getCameraYaw ? this.renderer.getCameraYaw() : 0;
      let subSteps = 0;
      while (this._accumulator >= FIXED_DT && subSteps < MAX_SUB_STEPS) {
        if (!this.dialogueOpen && !this.ui?.isOpen) {
          this.physics.stepFixed(FIXED_DT, yaw);
        } else {
          this.physics.syncPrevToCurr();
        }
        this.npcManager?.update(FIXED_DT, this.physics.getState(), {
          paused: this.dialogueOpen || Boolean(this.ui?.isOpen),
        });
        this._accumulator -= FIXED_DT;
        subSteps++;
      }
      if (subSteps >= MAX_SUB_STEPS && this._accumulator > FIXED_DT) {
        this._accumulator = 0;
      }
    }

    const alpha = this._accumulator / FIXED_DT;
    const playerState = this.physics?.getInterpolatedState(alpha) || this.physics?.getState();
    const npcStates = this.npcManager?.getRenderStates(alpha) || [];
    if (this.renderer && playerState) {
      this.renderer.render(Math.max(0.001, clampedDt), playerState, npcStates);
    }

    // Accumulate FPS every frame, flush DOM updates at max 10 Hz (100 ms interval)
    this._fpsFrames++;
    this._fpsAccum += Math.min(rawDt, 0.25);

    if (now - this._lastHudUpdateMs >= 100) {
      this._lastHudUpdateMs = now;

      if (playerState) {
        this._setHudText(this.elCoords, 'coords', `X: ${playerState.tileX}, Y: ${playerState.tileY}`);
        const zoneInfo = this.streamer?.getCurrentZoneInfo(playerState.x, playerState.z);
        if (zoneInfo && zoneInfo.chunkId !== this.lastHudChunkId) {
          this.lastHudChunkId = zoneInfo.chunkId;
          this._refreshZoneHud();
        } else if (this.ui?.isOpen && this.ui.activeTab === 'map') {
          this.ui.updatePlayerState(playerState, zoneInfo);
        }
      }

      if (this._fpsAccum >= 0.4) {
        const fps = Math.round(this._fpsFrames / this._fpsAccum);
        this._setHudText(this.elFps, 'fps', `${fps} FPS`);
        this._fpsFrames = 0;
        this._fpsAccum = 0;
      }
    }
  }

  _onPlayerStep(st) {
    if (this.isTransitioning || this._encounterPending || this.battleUI?.isActive || this.ui?.isOpen) {
      return;
    }
    this.stepsSinceBattle++;
    if (st.noclip) return;

    const zoneInfo = this.streamer?.getCurrentZoneInfo(st.x, st.z);
    const zName = (zoneInfo?.locationName || '').toLowerCase();
    const isCave = zName.includes('cueva') || zName.includes('monte') || zName.includes('calle victoria');
    if (!st.inTallGrass && !isCave) return;

    // Roll ~14% encounter chance after 3-step cooldown
    if (this.stepsSinceBattle >= 3 && Math.random() < 0.14) {
      this.triggerWildEncounter('grass');
    }
  }

  async triggerWildEncounter(terrain = 'grass') {
    if (this._encounterPending || this.battleUI?.isActive) return;
    this._encounterPending = true;
    this.closeDialogue();
    this.physics?.clearInputs();

    try {
      const st = this.physics?.getState();
      const zoneInfo = st ? this.streamer?.getCurrentZoneInfo(st.x, st.z) : null;
      const headerId = zoneInfo?.headerId ?? 317;
      const seasonMap = { spring: 0, summer: 1, autumn: 2, winter: 3 };
      const seasonIdx = seasonMap[this.renderer?.getHDSettings()?.season] ?? 0;

      // Crisp encounter flash
      this.elEncounterFlash?.classList.add('active');
      const wildPromise = fetchJson(
        `/api/battle/wild?header_id=${encodeURIComponent(headerId)}&terrain=${encodeURIComponent(terrain)}&season=${seasonIdx}`
      );
      await sleep(120);
      this.elEncounterFlash?.classList.remove('active');
      await sleep(90);
      this.elEncounterFlash?.classList.add('active');

      const wildData = await wildPromise;
      await sleep(110);
      this.elEncounterFlash?.classList.remove('active');

      this.stepsSinceBattle = 0;
      this.battleUI?.start(wildData);
      return wildData;
    } catch (err) {
      this.elEncounterFlash?.classList.remove('active');
      this.errors.push(err?.message || String(err));
      return null;
    } finally {
      this._encounterPending = false;
    }
  }

  _exposeDebugHandle() {
    window.__RUNNER__ = {
      app: this,
      streamer: this.streamer,
      npcManager: this.npcManager,
      physics: this.physics,
      renderer: this.renderer,
      ui: this.ui,
      battleUI: this.battleUI,
      get ready() {
        return this.app.ready;
      },
      get errors() {
        return this.app.errors;
      },
      getState: () => {
        const player = this.physics?.getState() || null;
        const zone = player ? this.streamer?.getCurrentZoneInfo(player.x, player.z) : null;
        return {
          ready: this.ready,
          player,
          zone,
          npcCount: this.npcManager ? this.npcManager.getNpcCount() : 0,
          dialogueOpen: this.dialogueOpen,
          activeDialogue: this._activeDialogue,
          hdSettings: this.renderer?.getHDSettings() || null,
          rendererStats: this.renderer?.getStats() || null,
          streamerStats: this.streamer?.getStats() || null,
          secondScreenOpen: Boolean(this.ui?.isOpen),
          battle: this.battleUI?.getState() || { active: false },
          errors: this.errors,
        };
      },
      interactNpc: () => this.interactNpc(),
      closeDialogue: () => this.closeDialogue(),
      fastTravel: (dest) => this.fastTravel(dest),
      triggerWarp: (warp) => this.handleWarp(warp),
      returnToOverworld: () => this.returnToOverworld(),
      toggleSecondScreen: () => this.ui?.toggle(),
      setHDSettings: (opts) => this.applyHDSettings(opts),
      setNoclip: (val) => this.setNoclip(val),
      triggerWildEncounter: (terrain = 'grass') => this.triggerWildEncounter(terrain),
      getBattleState: () => this.battleUI?.getState() || { active: false },
      battleMove: (idx = 0) => this.battleUI?.useMove(idx),
      battleThrowBall: () => this.battleUI?.throwBall(),
      battleRun: () => this.battleUI?.run(),
    };
  }
}

const app = new RunnerApp();
app.boot();
