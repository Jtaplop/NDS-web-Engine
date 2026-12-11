/**
 * PokéForge Runner — Main Application Entry & Game Loop
 * Coordinates WorldStreamer, OverworldPhysics, RenderEngine, StoryManager,
 * Top-Left Party HUD with Hover Tooltip, Minimalist Dialogue, PokeMMO Tab Menu, and BattleUI.
 */

import { WorldStreamer } from './engine/streamer.js';
import { OverworldPhysics, FIXED_DT, MAX_SUB_STEPS } from './engine/physics.js';
import { NpcManager } from './engine/entities.js';
import { HD3DRenderer } from './engine/renderer3d.js';
import { RenderEngine } from './engine/render/RenderEngine.js';
import { StoryManager } from './engine/story.js';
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
  classic: 'Clásica DS',
  free: 'Libre 3D',
  topdown: 'Aérea',
};

const TYPE_COLORS = {
  normal: '#9ca3af',
  planta: '#22c55e',
  grass: '#22c55e',
  fuego: '#ef4444',
  fire: '#ef4444',
  agua: '#3b82f6',
  water: '#3b82f6',
  electrico: '#eab308',
  electric: '#eab308',
  hielo: '#38bdf8',
  ice: '#38bdf8',
  lucha: '#dc2626',
  fighting: '#dc2626',
  veneno: '#a855f7',
  poison: '#a855f7',
  tierra: '#d97706',
  ground: '#d97706',
  volador: '#818cf8',
  flying: '#818cf8',
  psiquico: '#ec4899',
  psychic: '#ec4899',
  bicho: '#84cc16',
  bug: '#84cc16',
  roca: '#a16207',
  rock: '#a16207',
  fantasma: '#6366f1',
  ghost: '#6366f1',
  dragon: '#4f46e5',
  siniestro: '#475569',
  dark: '#475569',
  acero: '#64748b',
  steel: '#64748b',
};

const EMPTY_SLOT_SVG =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h6M15 12h6"></path><circle cx="12" cy="12" r="2.5"></circle></svg>';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normType(t) {
  return String(t ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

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

    // Top-Left & Top-Right HUD elements
    this.elZoneName = document.getElementById('hud-zone-name');
    this.elZoneScope = document.getElementById('hud-zone-scope');
    this.elClock = document.getElementById('hud-clock');
    this.elMoney = document.getElementById('hud-money');
    this.elNoclipTag = document.getElementById('hud-noclip-tag');
    this.elPartyBar = document.getElementById('hud-party-bar');
    this.elPartyTooltip = document.getElementById('hud-party-tooltip');
    this.elFps = document.getElementById('hud-fps');
    this.elBtnOpenDs = document.getElementById('btn-open-ds');
    this.elHudControls = document.getElementById('hud-controls');
    this.elBtnHideHints = document.getElementById('btn-hide-hints');
    this.elToast = document.getElementById('hud-toast');

    // Minimalist Sandy-Cream Dialogue Box elements
    this.elDialogueBox = document.getElementById('npc-dialogue-box');
    this.elDialogueText = document.getElementById('npc-dialogue-text');
    this.elDialogueChoices = document.getElementById('npc-dialogue-choices');
    this.elDialogueCaret = document.getElementById('npc-dialogue-caret');

    this.status = null;
    this.worldData = null;
    this.streamer = null;
    this.npcManager = null;
    this.physics = null;
    this.renderer = null;
    this.story = new StoryManager();
    this.ui = null;
    this.battleUI = null;

    this.ready = false;
    this.isTransitioning = false;
    this.dialogueOpen = false;
    this._activeDialogue = null;
    this._dialogueQueue = null;
    this._dialoguePageIdx = 0;
    this._hoveredPartyIdx = -1;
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
    this._lastClockUpdateMs = 0;
    this._hudTextCache = {
      zoneName: '',
      zoneScope: '',
      clock: '',
      money: '',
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
          ? 'Inicializando motor 3D WebGL2 (Legacy)...'
          : 'Inicializando motor Pixel-Art Gen 5...'
      );
      this.renderer = useLegacyEngine
        ? new HD3DRenderer(this.canvas, this.streamer)
        : new RenderEngine(this.canvas, this.streamer);
      this.renderer.init();
      this.renderer.setPlayerSpriteId?.(status?.player_sprite_id ?? 0);
      this.renderer.attachCameraControls(this.canvas);

      this.physics = new OverworldPhysics(this.streamer, {
        npcManager: this.npcManager,
        onWarp: (warp) => this.handleWarp(warp),
        onZoneChange: (zoneInfo) => {
          if (zoneInfo?.locationName) {
            this.showToast(zoneInfo.locationName, 1600);
          }
          this.story.onEnterZone(zoneInfo);
          this._refreshZoneHud();
        },
        onStep: () => {
          const st = this.physics.getState();
          if ((this.streamer.getActiveMatrixId() ?? 0) === 0) {
            this.streamer.updateFocus(st.mx, st.my);
          }
          this._onPlayerStep(st);
        },
        onGrassRustle: () => {},
      });

      this.battleUI = new BattleUI({
        story: this.story,
        onBattleEnd: (res) => {
          this.stepsSinceBattle = 0;
          this.physics?.clearInputs();
          if (res?.outcome === 'win' && res.isTrainer) {
            this.story.markTrainerDefeated(res.trainerName);
          }
          this.saveGame(false);
          this._renderPartyHud();
          this.ui?.refreshStoryUI();

          if (res?.outcome === 'caught' && res.enemy?.name) {
            this.showToast(`¡${res.enemy.name} atrapado!`, 2400);
          } else if (res?.leveledUp) {
            this.showToast('¡Tu Pokémon subió de nivel!', 2400);
          }
        },
      });

      this.ui = new SecondScreenUI({
        story: this.story,
        onFastTravel: (dest) => this.fastTravel(dest),
        onSettingsChange: (partial) => this.applyHDSettings(partial),
        onNoclipChange: (enabled) => this.setNoclip(enabled),
        onWarp: (warp) => this.handleWarp(warp),
        onReturnOverworld: () => this.returnToOverworld(),
        onSave: () => this.saveGame(true),
        onResetSave: () => this.resetSave(),
        onChooseStarterPrompt: () => this.openStarterPrompt(),
        onPartyUpdated: () => this._renderPartyHud(),
        onToast: (msg) => this.showToast(msg, 2000),
        onToggle: (open) => {
          if (open) {
            this.closeDialogue();
            this._hidePartyTooltip();
            this.physics?.clearInputs();
          }
        },
      });

      this.story.onChange(() => {
        this._renderPartyHud();
        this._updateStoryHudCounters();
        this.ui?.refreshStoryUI();
      });

      this.ui.setRomInfo(status);
      this.ui.setWorldData(worldData);
      this.ui.syncSettings(this.renderer.getHDSettings(), false);
      this._renderPartyHud();
      this._updateStoryHudCounters();

      this._setBootStatus(
        this.story.loadedFromSave
          ? 'Cargando partida guardada...'
          : 'Cargando Pueblo Arcilla (Habitación 2F)...'
      );
      await this._spawnInitialPlayer();
      this.npcManager?.syncChunks(this.streamer.getActiveChunks());

      this._bindGlobalEvents();
      this._exposeDebugHandle();

      this.ready = true;
      this.elBootOverlay?.classList.add('fade-out');
      setTimeout(() => this.elBootOverlay?.classList.add('hidden'), 300);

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
    const saved = this.story.loadedFromSave ? this.story.getState().savedPosition : null;
    if (saved && typeof saved.mx === 'number' && typeof saved.my === 'number') {
      try {
        const matId = saved.matrixId ?? 0;
        await this.streamer.loadMatrix(matId, saved.mx, saved.my);
        this.physics.teleportTo(saved.mx, saved.my, saved.tileX ?? 15, saved.tileY ?? 15, saved.facing || 'south');
        if (matId === 0) {
          this.lastOverworldPos = { mx: saved.mx, my: saved.my, tileX: saved.tileX ?? 15, tileY: saved.tileY ?? 15 };
        }
        this._refreshZoneHud();
        return;
      } catch (_) {
        // Fallback to default spawn
      }
    }

    const arcilla = this.status?.story_locations?.pueblo_arcilla || {};
    this.lastOverworldPos = {
      mx: arcilla.mx ?? 24,
      my: arcilla.my ?? 23,
      tileX: arcilla.tile_x ?? 15,
      tileY: arcilla.tile_y ?? 15,
      chunkId: arcilla.chunk_id ?? 0,
    };

    const house2f = this.status?.story_locations?.house_2f;
    if (house2f && typeof house2f.matrix_id === 'number') {
      const mx = house2f.mx ?? 0;
      const my = house2f.my ?? 0;
      const tx = house2f.tile_x ?? 5;
      const ty = house2f.tile_y ?? 5;
      await this.streamer.loadMatrix(house2f.matrix_id, mx, my);
      this.physics.teleportTo(mx, my, tx, ty, 'south');
      this._refreshZoneHud();
      return;
    }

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
      this.ui?.toggle('home');
    });

    this.elBtnHideHints?.addEventListener('click', () => {
      this.elHudControls?.classList.add('hidden');
    });

    this.elDialogueBox?.addEventListener('click', (e) => {
      if (e.target.closest('.dialogue-choice-btn')) return;
      this.advanceDialogue();
    });

    window.addEventListener('keydown', (e) => {
      const targetTag = e.target?.tagName;
      const isTyping = targetTag === 'INPUT' || targetTag === 'TEXTAREA';

      if (e.code === 'Escape') {
        if (this.battleUI?.isActive) return;
        e.preventDefault();
        if (this.dialogueOpen) {
          this.closeDialogue();
          return;
        }
        if (this.ui?.isOpen) {
          if (this.ui.activeTab !== 'home') {
            this.ui.setTab('home');
          } else {
            this.ui.close();
          }
          return;
        }
        this.ui?.open('home');
        return;
      }

      if (e.code === 'Tab') {
        if (this.battleUI?.isActive) return;
        e.preventDefault();
        this.closeDialogue();
        this.ui?.toggle('home');
        return;
      }

      if (isTyping) return;

      // Number keys 1-3 for dialogue choices when active
      if (this.dialogueOpen && this._hasActiveChoices()) {
        if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') {
          const idx = Number(e.code.slice(-1)) - 1;
          const choice = this._dialogueQueue?.choices?.[idx];
          if (choice) {
            e.preventDefault();
            this._handleDialogueChoice(choice.value);
            return;
          }
        }
      }

      // Quick shortcuts inside Home menu
      if (this.ui?.isOpen && this.ui.activeTab === 'home') {
        const mapKeys = {
          Digit1: 'team',
          Digit2: 'bag',
          Digit3: 'trainer',
          Digit4: 'pokedex',
          Digit5: 'zone',
          Digit6: 'graphics',
          KeyM: 'map',
          KeyH: 'help',
        };
        if (mapKeys[e.code]) {
          e.preventDefault();
          this.ui.setTab(mapKeys[e.code]);
          return;
        }
      }

      if (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter') {
        if (this.dialogueOpen) {
          e.preventDefault();
          if (!e.repeat && !this._hasActiveChoices()) {
            this.advanceDialogue();
          }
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

      if (e.code === 'KeyM' && !this.battleUI?.isActive) {
        e.preventDefault();
        if (this.ui?.isOpen && this.ui.activeTab === 'map') this.ui.close();
        else this.ui?.open('map');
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
          this._updateStoryHudCounters();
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
        return;
      }

      if (!this.ui?.isOpen && !this.battleUI?.isActive && !this.dialogueOpen) {
        this.physics?.setKey(e.code, true);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.physics?.setKey(e.code, false);
    });
  }

  /* ========================================================================
     Top-Left 6-Slot Party HUD & Hover Tooltip (PokeMMO Style)
     ======================================================================== */
  _renderPartyHud() {
    if (!this.elPartyBar) return;
    const party = this.story.getParty();
    this.elPartyBar.innerHTML = '';

    for (let i = 0; i < 6; i++) {
      const mon = party[i] || null;
      const slot = document.createElement('button');
      slot.type = 'button';

      if (!mon) {
        slot.className = 'party-slot empty';
        slot.disabled = true;
        slot.setAttribute('aria-label', `Ranura ${i + 1} vacía`);
        slot.innerHTML = EMPTY_SLOT_SVG;
      } else {
        const pct = Math.max(0, Math.min(100, Math.round((mon.hp / Math.max(1, mon.max_hp)) * 100)));
        const hpCls = pct <= 20 ? 'hp-low' : pct <= 50 ? 'hp-mid' : 'hp-high';
        slot.className = `party-slot filled${mon.hp <= 0 ? ' fainted' : ''}`;
        slot.setAttribute('aria-label', `${mon.name} Nv. ${mon.level}`);
        slot.innerHTML = `
          <img src="/api/sprites/${mon.species_id}/image.png?view=front&scale=1" alt="${escapeHtml(mon.name)}">
          <span class="party-slot-hp"><span class="party-slot-hp-fill ${hpCls}" style="width:${pct}%"></span></span>
        `;
        slot.addEventListener('mouseenter', () => this._showPartyTooltip(i));
        slot.addEventListener('mouseleave', () => this._hidePartyTooltip());
        slot.addEventListener('click', () => {
          this._hidePartyTooltip();
          this.ui?.open('team');
        });
      }
      this.elPartyBar.appendChild(slot);
    }

    if (this._hoveredPartyIdx >= 0 && party[this._hoveredPartyIdx]) {
      this._showPartyTooltip(this._hoveredPartyIdx);
    }
  }

  _showPartyTooltip(index) {
    if (!this.elPartyTooltip) return;
    const mon = this.story.getParty()[index];
    if (!mon) {
      this._hidePartyTooltip();
      return;
    }
    this._hoveredPartyIdx = index;

    const hpPct = Math.max(0, Math.min(100, Math.round((mon.hp / Math.max(1, mon.max_hp)) * 100)));
    const hpCls = hpPct <= 20 ? 'hp-low' : hpPct <= 50 ? 'hp-mid' : 'hp-high';
    const expPct = Math.max(0, Math.min(100, Math.round(((mon.exp || 0) / Math.max(1, mon.next_exp || 100)) * 100)));

    const typesHtml = (mon.types || [])
      .map((t) => `<span class="type-badge" style="background:${TYPE_COLORS[normType(t)] || '#475569'}">${escapeHtml(t)}</span>`)
      .join('');

    const movesHtml = (mon.moves || [])
      .slice(0, 4)
      .map((mv) => {
        const color = TYPE_COLORS[normType(mv.type_name)] || '#475569';
        return `
          <div class="ptip-move-row">
            <span class="type-badge" style="background:${color}">${escapeHtml(mv.type_name || 'Normal')}</span>
            <span class="ptip-move-name">${escapeHtml(mv.name)}</span>
            <span class="ptip-move-pp mono">${mv.pp ?? 0} / ${mv.max_pp ?? mv.pp ?? 0}</span>
          </div>
        `;
      })
      .join('');

    this.elPartyTooltip.innerHTML = `
      <div class="ptip-head">
        <div class="ptip-sprite-wrap">
          <img src="/api/sprites/${mon.species_id}/image.png?view=front&scale=2" alt="${escapeHtml(mon.name)}">
        </div>
        <div class="ptip-title-col">
          <div class="ptip-name-row">
            <span class="ptip-name">${escapeHtml(mon.name)}</span>
            <span class="ptip-lvl mono">Nv. ${mon.level}</span>
          </div>
          <div class="ptip-types">${typesHtml}</div>
        </div>
      </div>
      <div class="ptip-bars">
        <div class="ptip-bar-row">
          <span class="ptip-bar-label mono">PS</span>
          <div class="ptip-bar-track"><div class="ptip-bar-fill ${hpCls}" style="width:${hpPct}%"></div></div>
          <span class="ptip-bar-val mono">${mon.hp} / ${mon.max_hp}</span>
        </div>
        <div class="ptip-bar-row">
          <span class="ptip-bar-label mono">EXP</span>
          <div class="ptip-bar-track"><div class="ptip-bar-fill exp" style="width:${expPct}%"></div></div>
          <span class="ptip-bar-val mono">${expPct}%</span>
        </div>
      </div>
      <div class="ptip-section-title">MOVIMIENTOS</div>
      <div class="ptip-moves">${movesHtml}</div>
      <div class="ptip-meta-grid">
        <div>
          <span class="ptip-meta-k">Naturaleza</span>
          <span class="ptip-meta-v">${escapeHtml(mon.nature || 'Audaz')}</span>
        </div>
        <div>
          <span class="ptip-meta-k">Objeto Equipado</span>
          <span class="ptip-meta-v">${escapeHtml(mon.item || 'Ninguno')}</span>
        </div>
      </div>
    `;
    this.elPartyTooltip.classList.remove('hidden');
  }

  _hidePartyTooltip() {
    this._hoveredPartyIdx = -1;
    this.elPartyTooltip?.classList.add('hidden');
  }

  /* ========================================================================
     Minimalist Sandy-Cream Multi-Page Dialogue & Story Choices
     ======================================================================== */
  interactNpc() {
    if (!this.ready || this.isTransitioning || this.battleUI?.isActive || this.ui?.isOpen) {
      return null;
    }
    const playerState = this.physics?.getState();
    const res = this.npcManager?.interactFacing(playerState, this.streamer);
    if (!res) return null;

    const zoneInfo = this.streamer?.getCurrentZoneInfo(playerState.x, playerState.z);
    const npcChunk = this.streamer?.getChunkAtMatrix(res.npc.mx, res.npc.my);
    const rawNpcs = npcChunk?.events?.npcs || zoneInfo?.npcs || [];
    const rawNpc =
      rawNpcs.find((n) => n && n.id === res.npc.id && (n.local_x === res.npc.tx || n.sprite_id === res.npc.spriteId)) ||
      rawNpcs.find((n) => n && n.id === res.npc.id) ||
      null;
    const enrichedNpc = {
      ...res.npc,
      scriptId: rawNpc?.script_id ?? null,
      dialogues: Array.isArray(rawNpc?.dialogues) ? rawNpc.dialogues : [],
    };

    const seq = this.story.resolveInteraction({
      npc: enrichedNpc,
      text: res.text,
      zoneInfo,
    });
    this._activeDialogue = { ...res, npc: enrichedNpc, sequence: seq };
    this.openDialogueSequence(seq);
    return res;
  }

  openStarterPrompt() {
    this.openDialogueSequence({
      context: 'choose_starter',
      pages: [
        {
          speaker: 'Prof.ª Encina',
          text: 'Elige a tu primer compañero Pokémon para recorrer Teselia: Snivy (Planta), Tepig (Fuego) u Oshawott (Agua).',
        },
      ],
      choices: [
        { label: 'Snivy (Planta)', value: 'starter_snivy' },
        { label: 'Tepig (Fuego)', value: 'starter_tepig' },
        { label: 'Oshawott (Agua)', value: 'starter_oshawott' },
      ],
    });
  }

  openDialogueSequence(seq) {
    if (!seq || !Array.isArray(seq.pages) || !seq.pages.length) return;
    this.physics?.clearInputs();
    this._hidePartyTooltip();
    this.dialogueOpen = true;
    this._dialogueQueue = seq;
    this._dialoguePageIdx = 0;
    this._renderDialoguePage();
    this.elDialogueBox?.classList.remove('hidden');
  }

  _hasActiveChoices() {
    if (!this._dialogueQueue?.choices?.length) return false;
    return this._dialoguePageIdx >= this._dialogueQueue.pages.length - 1;
  }

  _renderDialoguePage() {
    if (!this._dialogueQueue || !this.elDialogueText) return;
    const page = this._dialogueQueue.pages[this._dialoguePageIdx];
    if (!page) {
      this.closeDialogue();
      return;
    }

    if (page.speaker) {
      this.elDialogueText.innerHTML = `<strong class="dialogue-speaker-inline">${escapeHtml(page.speaker)}:</strong>${escapeHtml(page.text)}`;
    } else {
      this.elDialogueText.textContent = page.text;
    }

    const showChoices = this._hasActiveChoices();
    if (this.elDialogueChoices) {
      this.elDialogueChoices.innerHTML = '';
      if (showChoices) {
        for (const ch of this._dialogueQueue.choices) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'dialogue-choice-btn';
          btn.textContent = ch.label;
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._handleDialogueChoice(ch.value);
          });
          this.elDialogueChoices.appendChild(btn);
        }
        this.elDialogueChoices.classList.remove('hidden');
      } else {
        this.elDialogueChoices.classList.add('hidden');
      }
    }

    this.elDialogueCaret?.classList.toggle('hidden', showChoices);
  }

  advanceDialogue() {
    if (!this.dialogueOpen) return;
    if (this._hasActiveChoices()) return;
    if (this._dialogueQueue && this._dialoguePageIdx < this._dialogueQueue.pages.length - 1) {
      this._dialoguePageIdx++;
      this._renderDialoguePage();
      return;
    }
    this.closeDialogue();
  }

  _handleDialogueChoice(value) {
    if (value.startsWith('starter_')) {
      const key = value.replace('starter_', '');
      const mon = this.chooseStarter(key);
      if (mon) {
        this.openDialogueSequence({
          context: 'bel_challenge',
          pages: [
            {
              speaker: 'Bel',
              text: `¡Has elegido a ${mon.name}! ¡Qué ilusión! ¿Qué te parece si estrenamos nuestros Pokémon con un combate amistoso ahora mismo?`,
            },
          ],
          choices: [
            { label: 'Sí, combatir con Bel', value: 'battle_bel' },
            { label: 'Explorar primero', value: 'skip_bel' },
          ],
        });
      }
      return;
    }

    if (value === 'battle_bel') {
      this.closeDialogue();
      this.battleUI?.start(this.story.getBelRivalEncounter());
      return;
    }

    if (value === 'battle_n') {
      this.closeDialogue();
      this.battleUI?.start(this.story.getNTerracotaEncounter());
      return;
    }

    if (value === 'heal_yes') {
      this.story.markHealedAtCenter();
      this.saveGame(false);
      this.openDialogueSequence({
        pages: [
          {
            speaker: 'Enfermera Joy',
            text: '¡Listo! Tus Pokémon están completamente recuperados. ¡Esperamos verte pronto!',
          },
        ],
      });
      return;
    }

    this.closeDialogue();
  }

  chooseStarter(starterKey) {
    const mon = this.story.chooseStarter(starterKey);
    if (mon) {
      this.battleUI?.setParty(this.story.getParty());
      this._renderPartyHud();
      this.ui?.refreshStoryUI();
      this.showToast(`¡${mon.name} se ha unido a tu equipo!`, 2400);
    }
    return mon;
  }

  closeDialogue() {
    if (!this.dialogueOpen && this.elDialogueBox?.classList.contains('hidden')) {
      return;
    }
    this.dialogueOpen = false;
    this._activeDialogue = null;
    this._dialogueQueue = null;
    this._dialoguePageIdx = 0;
    this.elDialogueBox?.classList.add('hidden');
    this.elDialogueChoices?.classList.add('hidden');
  }

  saveGame(showFeedback = true) {
    const st = this.physics?.getState();
    const pos = st
      ? {
          matrixId: this.streamer?.getActiveMatrixId() ?? 0,
          mx: st.mx,
          my: st.my,
          tileX: st.tileX,
          tileY: st.tileY,
          facing: st.facing || 'south',
        }
      : null;
    const ok = this.story.save(pos);
    if (showFeedback) {
      this.showToast(ok ? 'Partida guardada correctamente.' : 'No se pudo guardar la partida.', 2000);
    }
    return ok;
  }

  async resetSave() {
    this.story.reset();
    this.battleUI?.setParty(this.story.getParty());
    this._renderPartyHud();
    this._updateStoryHudCounters();
    this.ui?.refreshStoryUI();
    this.ui?.close();
    this.closeDialogue();
    await this._spawnInitialPlayer();
    this.npcManager?.syncChunks(this.streamer.getActiveChunks());
    this.showToast('Partida reiniciada en Pueblo Arcilla (2F).', 2200);
  }

  applyHDSettings(partial) {
    if (!this.renderer) return;
    this.renderer.setHDSettings(partial);
    this._updateStoryHudCounters();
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

  _updateStoryHudCounters() {
    const seasonKey = this.renderer?.getHDSettings()?.season || 'spring';
    const seasonLabel = SEASON_LABELS[seasonKey] || 'Primavera';
    this._setHudText(this.elClock, 'clock', this.story.getClockString(seasonLabel));
    this._setHudText(this.elMoney, 'money', `$${this.story.getState().money ?? 3000}`);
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

    this.showToast(`Viaje rápido: ${label}`);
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

    // Shared Pokémon Center exit warps point to header 0 / dynamic return matrix
    if (currentMatrix === 13 && (destHeader === 0 || destHeader === undefined || destHeader === null)) {
      await this.returnToOverworld();
      return;
    }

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
    this._setHudText(this.elZoneScope, 'zoneScope', matId === 0 ? 'Exterior' : 'Interior');

    this.ui?.updatePlayerState(st, zoneInfo);
  }

  _loop(now) {
    this._rafId = requestAnimationFrame((t) => this._loop(t));

    const rawDt = Math.max(0, (now - this._lastFrameTime) / 1000);
    this._lastFrameTime = now;
    const clampedDt = Math.min(rawDt, 0.05);

    this.story.tickPlayTime(clampedDt);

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

    this._fpsFrames++;
    this._fpsAccum += Math.min(rawDt, 0.25);

    if (now - this._lastHudUpdateMs >= 100) {
      this._lastHudUpdateMs = now;

      if (playerState) {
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

      if (now - this._lastClockUpdateMs >= 10000) {
        this._lastClockUpdateMs = now;
        this._updateStoryHudCounters();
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
    const tile = this.streamer?.getTileAt(st.mx, st.my, st.tileX, st.tileY);
    const beh = tile?.behavior || 0;
    const isWaterTile = (beh >= 0x10 && beh <= 0x18) || (beh >= 0x94 && beh <= 0x97);
    const isSurf = st.isSurfing === true || isWaterTile;
    if (!st.inTallGrass && !isCave && !isSurf) return;

    if (this.stepsSinceBattle >= 3 && Math.random() < 0.14) {
      const terrain = isSurf ? 'surf' : (isCave ? 'cave' : 'grass');
      this.triggerWildEncounter(terrain);
    }
  }

  async triggerWildEncounter(terrain = 'grass') {
    if (this._encounterPending || this.battleUI?.isActive) return;
    this._encounterPending = true;
    this.closeDialogue();
    this._hidePartyTooltip();
    this.physics?.clearInputs();

    try {
      const st = this.physics?.getState();
      const zoneInfo = st ? this.streamer?.getCurrentZoneInfo(st.x, st.z) : null;
      const headerId = zoneInfo?.headerId ?? 317;
      const seasonMap = { spring: 0, summer: 1, autumn: 2, winter: 3 };
      const seasonIdx = seasonMap[this.renderer?.getHDSettings()?.season] ?? 0;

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
      story: this.story,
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
          story: this.story.getState(),
          errors: this.errors,
        };
      },
      interactNpc: () => this.interactNpc(),
      closeDialogue: () => this.closeDialogue(),
      openStarterPrompt: () => this.openStarterPrompt(),
      chooseStarter: (key) => this.chooseStarter(key),
      saveGame: () => this.saveGame(true),
      getStoryState: () => this.story.getState(),
      fastTravel: (dest) => this.fastTravel(dest),
      triggerWarp: (warp) => this.handleWarp(warp),
      returnToOverworld: () => this.returnToOverworld(),
      toggleSecondScreen: (tab = 'home') => this.ui?.toggle(tab),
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
