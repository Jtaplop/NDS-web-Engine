/**
 * PokéForge Runner — Main Application Entry & Game Loop
 * Coordinates WorldStreamer, OverworldPhysics, RenderEngine, StoryManager,
 * Top-Left Party HUD with Hover Tooltip, Minimalist Dialogue, PokeMMO Tab Menu, and BattleUI.
 */

import { WorldStreamer } from './engine/streamer.js';
import { doorwayStepPose, OverworldPhysics, FIXED_DT, MAX_SUB_STEPS } from './engine/physics.js';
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

export class RunnerApp {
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
    this._encounterRates = new Map();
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
        canRun: () => this.story.getState().flags.hasRunningShoes,
        canEnterTile: ({ mx, my, tileX, tileY }) =>
          this._canTravel(this.streamer.getMatrixCell(mx, my)?.chunk_id, tileX, tileY),
        onWarp: (warp) => this.handleWarp(warp),
        onZoneChange: (zoneInfo) => {
          if (zoneInfo?.locationName) {
            this.showToast(zoneInfo.locationName, 1600);
          }
          const scene = this.story.onEnterZone(zoneInfo);
          if (scene) this.openDialogueSequence(scene);
          if (zoneInfo.matrixId === 0 && this.story.getState().flags.didCatchLesson && zoneInfo.headerId != null) {
            this._getEncounterRates(zoneInfo.headerId, this._seasonIndex());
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
        onGrassRustle: (_tile, state) => this.renderer.spawnGrassRustle?.(state),
      });

      this.battleUI = new BattleUI({
        story: this.story,
        playerSpriteId: status?.player_sprite_id ?? 0,
        onBattleEnd: (result) => this._onBattleEnd(result),
      });

      this.ui = new SecondScreenUI({
        story: this.story,
        onSettingsChange: (partial) => this.applyHDSettings(partial),
        onSave: () => this.saveGame(true),
        onResetSave: () => this.resetSave(),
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
      this.ui.syncSettings(this.renderer.getHDSettings());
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
        await this.streamer.loadMatrix(matId, saved.mx, saved.my, saved.activeHeaderId);
        this.physics.teleportTo(saved.mx, saved.my, saved.tileX ?? 15, saved.tileY ?? 15, saved.facing || 'south');
        this._refreshZoneHud();
        return;
      } catch (_) {
        // Fallback to default spawn
      }
    }

    const house = this.status?.story_locations?.house_2f || {};
    const mx = house.mx ?? 0;
    const my = house.my ?? 0;
    await this.streamer.loadMatrix(house.matrix_id ?? 40, mx, my, house.header_id ?? 391);
    this.physics.teleportTo(mx, my, house.tile_x ?? 5, house.tile_y ?? 5, 'south');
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
      if (!this.isTransitioning && !this.dialogueOpen && !this._encounterPending && !this.battleUI?.isActive) {
        this.ui?.toggle('home');
      }
    });

    this.elBtnHideHints?.addEventListener('click', () => {
      this.elHudControls?.classList.add('hidden');
    });

    this.elDialogueBox?.addEventListener('click', (e) => {
      if (e.target.closest('.dialogue-choice-btn')) return;
      this.advanceDialogue();
    });

    window.addEventListener('keydown', (e) => {
      if (this.isTransitioning || this._encounterPending) return;
      const targetTag = e.target?.tagName;
      const isTyping = targetTag === 'INPUT' || targetTag === 'TEXTAREA';

      if (this._dialogueQueue?.battleId && (e.code === 'Escape' || e.code === 'Tab')) {
        e.preventDefault();
        return;
      }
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
        if (!this.ui?.isOpen && !this.battleUI?.isActive) {
          e.preventDefault();
          if (!e.repeat) this.interactNpc();
          return;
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
          this.ui?.syncSettings(this.renderer.getHDSettings());
          this.showToast(`Cámara: ${CAMERA_LABELS[mode] || mode}`);
        }
        return;
      }

      if (e.code === 'KeyT') {
        const tod = this.renderer?.cycleTimeOfDay();
        if (tod) {
          this._updateStoryHudCounters();
          this.ui?.syncSettings(this.renderer.getHDSettings());
          this.showToast(`Hora del día: ${TOD_LABELS[tod] || tod}`);
        }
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
          if (this.dialogueOpen || this.isTransitioning || this._encounterPending || this.battleUI?.isActive) return;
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
    if (!this.ready || this.isTransitioning || this._encounterPending || this.dialogueOpen || this.battleUI?.isActive || this.ui?.isOpen) {
      return null;
    }
    const playerState = this.physics?.getState();
    const res = this.npcManager?.interactFacing(playerState, this.streamer);
    if (!res) return null;

    const zoneInfo = this.streamer?.getCurrentZoneInfo(playerState.x, playerState.z);
    const seq = this.story.resolveInteraction({
      npc: res.npc,
      text: res.text,
      zoneInfo: { ...zoneInfo, chunkId: res.npc.chunkId, headerId: res.npc.headerId ?? zoneInfo?.headerId },
    });
    this._activeDialogue = { ...res, sequence: seq };
    this.openDialogueSequence(seq);
    return res;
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
    if (seq.context !== 'npc') this.saveGame(false);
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
    const battleId = this._dialogueQueue?.battleId;
    this.closeDialogue();
    if (battleId) this.battleUI?.start(this.story.getTrainerEncounter(battleId));
  }

  _handleDialogueChoice(value) {
    if (!this._hasActiveChoices() || !this._dialogueQueue.choices.some((choice) => choice.value === value)) return;
    if (value.startsWith('starter_')) {
      const key = value.replace('starter_', '');
      const mon = this.chooseStarter(key);
      if (mon) {
        this.openDialogueSequence(this.story.trainerChallenge('beatBel2F'));
      }
      return;
    }

    if (value === 'heal_yes') {
      this.story.markHealedAtCenter(this._dialogueQueue.zoneInfo);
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

  _onBattleEnd(result) {
    this.stepsSinceBattle = 0;
    this.physics?.clearInputs();
    if (result.outcome === 'win' && result.battleId) {
      const scene = this.story.markTrainerDefeated(result.battleId);
      if (scene) this.openDialogueSequence(scene);
    }
    this.saveGame(false);
    this._renderPartyHud();
    this.ui?.refreshStoryUI();
    if (result.outcome === 'caught') this.showToast(`¡${result.enemy.name} atrapado!`, 2400);
    else if (result.leveledUp) this.showToast('¡Tu Pokémon subió de nivel!', 2400);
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
    if (this.isTransitioning) return false;
    const st = this.physics?.getState();
    const pos = st
      ? {
          matrixId: this.streamer?.getActiveMatrixId() ?? 0,
          activeHeaderId: this.streamer?.getHeaderIdAtMatrix(st.mx, st.my) ?? null,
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
    this.ui?.syncSettings(this.renderer.getHDSettings());
  }

  _updateStoryHudCounters() {
    const seasonKey = this.renderer?.getHDSettings()?.season || 'spring';
    const seasonLabel = SEASON_LABELS[seasonKey] || 'Primavera';
    this._setHudText(this.elClock, 'clock', this.story.getClockString(seasonLabel));
    this._setHudText(this.elMoney, 'money', `$${this.story.getState().money ?? 0}`);
  }

  async _withWarpFade(fn, facing) {
    if (this.isTransitioning) return;
    this.isTransitioning = true;
    this.closeDialogue();
    this.physics?.clearInputs();
    this._doorStep = { facing, start: performance.now() };
    try {
      await sleep(90);
      this.elWarpFade?.classList.add('active');
      await sleep(200);
      this._doorStep = null;
      await fn();
      this.npcManager?.syncChunks(this.streamer.getActiveChunks());
      this._accumulator = 0;
    } finally {
      this._doorStep = null;
      await sleep(90);
      this.elWarpFade?.classList.remove('active');
      this.isTransitioning = false;
      this._refreshZoneHud();
      if (this.dialogueOpen) this.saveGame(false);
    }
  }

  _canTravel(toChunk, tileX, tileY) {
    const { mx, my } = this.physics;
    const fromChunk = this.streamer.getMatrixCell(mx, my)?.chunk_id;
    const scene = this.story.getStepBlock(fromChunk, toChunk, tileX, tileY);
    if (scene) this.openDialogueSequence(scene);
    return !scene;
  }

  async handleWarp(warp) {
    if (warp?.dest_chunk_id == null || this.isTransitioning) return;
    if (!this._canTravel(warp.dest_chunk_id, warp.dest_local_x, warp.dest_local_y)) return;
    const {
      dest_header_id: activeHeaderId,
      dest_matrix_id: matrixId,
      dest_matrix_x: mx,
      dest_matrix_y: my,
      dest_local_x: tileX,
      dest_local_y: tileY,
    } = warp;
    const incoming = this.physics.getState().facing;
    const fromInterior = this.streamer.isInteriorMode();

    try {
      await this._withWarpFade(async () => {
        await this.streamer.loadMatrix(matrixId, mx, my, activeHeaderId);
        const facing = this.physics.getWarpArrivalFacing(warp, fromInterior, incoming);
        this.physics.teleportTo(mx, my, tileX, tileY, facing);
      }, incoming);
    } catch (err) {
      this.errors.push(err?.message || String(err));
      this.showToast('No se pudo cargar el destino.');
    }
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

    if (!this.isTransitioning && !this._encounterPending && !this.battleUI?.isActive && this.physics && this.renderer) {
      this._accumulator += clampedDt;
      const yaw = this.renderer.getCameraYaw ? this.renderer.getCameraYaw() : 0;
      let subSteps = 0;
      while (this._accumulator >= FIXED_DT && subSteps < MAX_SUB_STEPS && !this.isTransitioning) {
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
    if (this.renderer && playerState && !this.battleUI?.isActive) {
      const pose = this._doorStep
        ? doorwayStepPose(playerState, this._doorStep.facing, (now - this._doorStep.start) / 150)
        : playerState;
      this.renderer.render(Math.max(0.001, clampedDt), pose, npcStates);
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

  _seasonIndex() {
    return { spring: 0, summer: 1, autumn: 2, winter: 3 }[this.renderer?.getHDSettings()?.season] ?? 0;
  }

  _getEncounterRates(headerId, season) {
    const key = `${headerId}:${season}`;
    if (!this._encounterRates.has(key)) {
      this._encounterRates.set(key, null);
      fetchJson(`/api/encounters/${headerId}?season=${season}`).then((data) => {
        // The API uses Ruta 1 as its last resort for maps without an encounter table.
        const borrowedRoute1 = data.is_fallback && data.resolved_header_id === 317 && headerId !== 317;
        this._encounterRates.set(key, borrowedRoute1 ? {} : data.rates);
      }).catch(() => this._encounterRates.delete(key));
    }
    return this._encounterRates.get(key);
  }

  _onPlayerStep(st) {
    if (this.isTransitioning || this.dialogueOpen || this._encounterPending || this.battleUI?.isActive || this.ui?.isOpen) return;
    const zone = this.streamer.getCurrentZoneInfo(st.x, st.z);
    const scene = this.story.onStep(zone);
    if (scene) {
      this.openDialogueSequence(scene);
      return;
    }
    this.stepsSinceBattle++;
    if (!this.story.getState().flags.didCatchLesson || !this.story.getParty().length || zone.headerId == null) return;
    const isCave = /cueva|monte|calle victoria/i.test(zone.locationName);
    if (!st.isSurfing && !st.inTallGrass && !isCave) return;
    const terrain = st.isSurfing ? 'surf' : 'grass'; // Caves also use the ROM's grass table.
    const season = this._seasonIndex();
    const rates = this._getEncounterRates(zone.headerId, season);
    if (this.stepsSinceBattle >= 3 && rates?.[terrain] > 0 && Math.random() * 100 < rates[terrain]) {
      this.triggerWildEncounter(terrain, zone.headerId, season);
    }
  }

  async triggerWildEncounter(terrain, headerId, seasonIdx) {
    if (this._encounterPending || this.battleUI?.isActive || headerId == null) return;
    this._encounterPending = true;
    this.closeDialogue();
    this._hidePartyTooltip();
    this.physics?.clearInputs();

    try {
      this.elEncounterFlash?.classList.add('active');
      const [wildData] = await Promise.all([fetchJson(
        `/api/battle/wild?header_id=${encodeURIComponent(headerId)}&terrain=${encodeURIComponent(terrain)}&season=${seasonIdx}`
      ), sleep(120)]);
      this.elEncounterFlash?.classList.remove('active');
      await sleep(90);
      this.elEncounterFlash?.classList.add('active');

      await sleep(110);
      this.elEncounterFlash?.classList.remove('active');

      this.stepsSinceBattle = 0;
      this.battleUI?.start({ ...wildData, terrain });
      return wildData;
    } catch (err) {
      this.elEncounterFlash?.classList.remove('active');
      this.errors.push(err?.message || String(err));
      return null;
    } finally {
      this._encounterPending = false;
    }
  }
}

if (typeof document !== 'undefined') new RunnerApp().boot();
