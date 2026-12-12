/**
 * PokéForge Runner — PokeMMO-Style Floating Tab Menu & Stylized Teselia World Map
 * Zero external dependencies, zero Unicode emojis, pure ES6 module.
 */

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

const VIEW_TITLES = {
  home: 'Menú Principal',
  team: 'Equipo Pokémon',
  bag: 'Mochila',
  trainer: 'Personaje e Historia',
  pokedex: 'Pokédex de Teselia',
  map: 'Mapa de Teselia',
  graphics: 'Ajustes',
  help: 'Ayuda y Controles',
};

const MAP_WIDTH = 580;
const MAP_HEIGHT = 440;

const TESELIA_MAP_NODES = [
  {
    id: 'pueblo_arcilla',
    name: 'Pueblo Arcilla',
    shortLabel: 'Arcilla',
    type: 'town',
    typeLabel: 'Pueblo Inicial',
    x: 0.85,
    y: 0.86,
    labelPos: 'left',
    matrixId: 0,
    mx: 24,
    my: 23,
    headerId: 389,
    aliases: ['pueblo arcilla'],
  },
  {
    id: 'ruta_1',
    name: 'Ruta 1',
    shortLabel: 'R1',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.85,
    y: 0.76,
    matrixId: 0,
    mx: 24,
    my: 22,
    headerId: 317,
    aliases: ['ruta 1'],
  },
  {
    id: 'pueblo_terracota',
    name: 'Pueblo Terracota',
    shortLabel: 'Terracota',
    type: 'town',
    typeLabel: 'Pueblo',
    x: 0.85,
    y: 0.66,
    labelPos: 'left',
    matrixId: 0,
    mx: 24,
    my: 20,
    headerId: 397,
    aliases: ['pueblo terracota', 'acceso terracota'],
  },
  {
    id: 'ruta_2',
    name: 'Ruta 2',
    shortLabel: 'R2',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.84,
    y: 0.56,
    matrixId: 0,
    mx: 23,
    my: 19,
    headerId: 319,
    aliases: ['ruta 2'],
  },
  {
    id: 'ciudad_gres',
    name: 'Ciudad Gres',
    shortLabel: 'Gres',
    type: 'city',
    typeLabel: 'Ciudad Principal',
    x: 0.82,
    y: 0.47,
    labelPos: 'right',
    matrixId: 0,
    mx: 23,
    my: 18,
    headerId: 6,
    aliases: ['ciudad gres'],
  },
  {
    id: 'ruta_3',
    name: 'Ruta 3',
    shortLabel: 'R3',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.72,
    y: 0.50,
    matrixId: 0,
    mx: 21,
    my: 17,
    headerId: 321,
    aliases: ['ruta 3'],
  },
  {
    id: 'ciudad_esmalte',
    name: 'Ciudad Esmalte',
    shortLabel: 'Esmalte',
    type: 'city',
    typeLabel: 'Ciudad Principal',
    x: 0.63,
    y: 0.54,
    labelPos: 'top',
    matrixId: 0,
    mx: 19,
    my: 18,
    headerId: 16,
    aliases: ['ciudad esmalte'],
  },
  {
    id: 'bosque_azulejo',
    name: 'Bosque Azulejo',
    shortLabel: 'Bosque Azulejo',
    type: 'cave',
    typeLabel: 'Bosque / Exterior',
    x: 0.59,
    y: 0.64,
    labelPos: 'right',
    matrixId: 0,
    mx: 18,
    my: 18,
    headerId: 154,
    aliases: ['bosque azulejo'],
  },
  {
    id: 'puente_saeta',
    name: 'Puente Saeta',
    shortLabel: 'P. Saeta',
    type: 'bridge',
    typeLabel: 'Puente Emblemático',
    x: 0.53,
    y: 0.69,
    labelPos: 'bottom',
    matrixId: 133,
    mx: 0,
    my: 0,
    headerId: 249,
    aliases: ['puente saeta'],
  },
  {
    id: 'ciudad_porcelana',
    name: 'Ciudad Porcelana',
    shortLabel: 'Porcelana',
    type: 'city',
    typeLabel: 'Metrópoli Portuaria',
    x: 0.44,
    y: 0.76,
    labelPos: 'bottom',
    matrixId: 8,
    mx: 0,
    my: 0,
    headerId: 37,
    aliases: ['ciudad porcelana', 'acceso porcelana'],
  },
  {
    id: 'isla_libertad',
    name: 'Isla Libertad',
    shortLabel: 'I. Libertad',
    type: 'cave',
    typeLabel: 'Isla Especial',
    x: 0.25,
    y: 0.81,
    labelPos: 'bottom',
    matrixId: 0,
    mx: 9,
    my: 23,
    headerId: 235,
    aliases: ['isla libertad'],
  },
  {
    id: 'ruta_4',
    name: 'Ruta 4',
    shortLabel: 'R4',
    type: 'route',
    typeLabel: 'Ruta Desértica',
    x: 0.44,
    y: 0.60,
    matrixId: 0,
    mx: 13,
    my: 15,
    headerId: 326,
    aliases: ['ruta 4', 'zona desierto'],
  },
  {
    id: 'ciudad_mayolica',
    name: 'Ciudad Mayólica',
    shortLabel: 'Mayólica',
    type: 'city',
    typeLabel: 'Ciudad Principal',
    x: 0.44,
    y: 0.44,
    labelPos: 'top',
    matrixId: 0,
    mx: 12,
    my: 13,
    headerId: 62,
    aliases: ['ciudad mayolica'],
  },
  {
    id: 'ruta_5',
    name: 'Ruta 5',
    shortLabel: 'R5',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.34,
    y: 0.44,
    matrixId: 0,
    mx: 10,
    my: 13,
    headerId: 329,
    aliases: ['ruta 5'],
  },
  {
    id: 'puente_fayenza',
    name: 'Puente de Fayenza',
    shortLabel: 'P. Fayenza',
    type: 'bridge',
    typeLabel: 'Puente Levadizo',
    x: 0.24,
    y: 0.44,
    labelPos: 'bottom',
    matrixId: 106,
    mx: 1,
    my: 1,
    headerId: 253,
    aliases: ['puente de fayenza'],
  },
  {
    id: 'ciudad_fayenza',
    name: 'Ciudad Fayenza',
    shortLabel: 'Fayenza',
    type: 'city',
    typeLabel: 'Ciudad Portuaria',
    x: 0.14,
    y: 0.44,
    labelPos: 'bottom',
    matrixId: 0,
    mx: 5,
    my: 12,
    headerId: 96,
    aliases: ['ciudad fayenza', 'alm. frigorificos'],
  },
  {
    id: 'ruta_6',
    name: 'Ruta 6',
    shortLabel: 'R6',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.11,
    y: 0.35,
    matrixId: 0,
    mx: 3,
    my: 11,
    headerId: 331,
    aliases: ['ruta 6'],
  },
  {
    id: 'cueva_electrorroca',
    name: 'Cueva Electrorroca',
    shortLabel: 'Electrorroca',
    type: 'cave',
    typeLabel: 'Cueva Eléctrica',
    x: 0.10,
    y: 0.27,
    labelPos: 'right',
    matrixId: 23,
    mx: 0,
    my: 0,
    headerId: 195,
    aliases: ['cueva electrorroca'],
  },
  {
    id: 'ciudad_loza',
    name: 'Ciudad Loza',
    shortLabel: 'Loza',
    type: 'city',
    typeLabel: 'Ciudad Aérea',
    x: 0.11,
    y: 0.18,
    labelPos: 'right',
    matrixId: 0,
    mx: 2,
    my: 8,
    headerId: 107,
    aliases: ['ciudad loza'],
  },
  {
    id: 'ruta_7',
    name: 'Ruta 7',
    shortLabel: 'R7',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.18,
    y: 0.13,
    matrixId: 0,
    mx: 3,
    my: 7,
    headerId: 337,
    aliases: ['ruta 7'],
  },
  {
    id: 'ciudad_teja',
    name: 'Ciudad Teja',
    shortLabel: 'Teja',
    type: 'city',
    typeLabel: 'Ciudad de los Pantanos',
    x: 0.26,
    y: 0.13,
    labelPos: 'bottom',
    matrixId: 0,
    mx: 5,
    my: 5,
    headerId: 113,
    aliases: ['ciudad teja', 'monte tuerca', 'torre duodraco'],
  },
  {
    id: 'ruta_8',
    name: 'Ruta 8',
    shortLabel: 'R8',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.34,
    y: 0.13,
    matrixId: 0,
    mx: 6,
    my: 5,
    headerId: 345,
    aliases: ['ruta 8'],
  },
  {
    id: 'puente_tubo',
    name: 'Puente Tubo',
    shortLabel: 'P. Tubo',
    type: 'bridge',
    typeLabel: 'Puente Ferroviario',
    x: 0.42,
    y: 0.13,
    labelPos: 'bottom',
    matrixId: 135,
    mx: 1,
    my: 0,
    headerId: 263,
    aliases: ['puente tubo', 'puente progreso'],
  },
  {
    id: 'ruta_9',
    name: 'Ruta 9',
    shortLabel: 'R9',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.50,
    y: 0.13,
    matrixId: 0,
    mx: 10,
    my: 5,
    headerId: 348,
    aliases: ['ruta 9'],
  },
  {
    id: 'ciudad_caolin',
    name: 'Ciudad Caolín',
    shortLabel: 'Caolín',
    type: 'city',
    typeLabel: 'Ciudad de los Dragones',
    x: 0.58,
    y: 0.13,
    labelPos: 'bottom',
    matrixId: 0,
    mx: 12,
    my: 4,
    headerId: 120,
    aliases: ['ciudad caolin'],
  },
  {
    id: 'ruta_10',
    name: 'Ruta 10',
    shortLabel: 'R10',
    type: 'route',
    typeLabel: 'Ruta de Montaña',
    x: 0.58,
    y: 0.06,
    matrixId: 0,
    mx: 13,
    my: 3,
    headerId: 355,
    aliases: ['ruta 10'],
  },
  {
    id: 'liga_pokemon',
    name: 'Liga Pokémon',
    shortLabel: 'Liga Pokémon',
    type: 'cave',
    typeLabel: 'Alto Mando y Campeón',
    x: 0.46,
    y: 0.055,
    labelPos: 'left',
    matrixId: 211,
    mx: 0,
    my: 0,
    headerId: 138,
    aliases: ['liga pokemon', 'calle victoria'],
  },
  {
    id: 'ruta_11',
    name: 'Ruta 11',
    shortLabel: 'R11',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.67,
    y: 0.13,
    matrixId: 0,
    mx: 14,
    my: 5,
    headerId: 365,
    aliases: ['ruta 11', 'puente villa'],
  },
  {
    id: 'ruta_12',
    name: 'Ruta 12',
    shortLabel: 'R12',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.77,
    y: 0.14,
    matrixId: 0,
    mx: 18,
    my: 5,
    headerId: 368,
    aliases: ['ruta 12'],
  },
  {
    id: 'pueblo_ladrillo',
    name: 'Pueblo Ladrillo',
    shortLabel: 'Ladrillo',
    type: 'town',
    typeLabel: 'Pueblo del Norte',
    x: 0.86,
    y: 0.16,
    labelPos: 'left',
    matrixId: 0,
    mx: 20,
    my: 5,
    headerId: 406,
    aliases: ['pueblo ladrillo', 'boquete gigante'],
  },
  {
    id: 'ruta_13',
    name: 'Ruta 13',
    shortLabel: 'R13',
    type: 'route',
    typeLabel: 'Ruta Costera',
    x: 0.90,
    y: 0.25,
    matrixId: 0,
    mx: 21,
    my: 5,
    headerId: 370,
    aliases: ['ruta 13'],
  },
  {
    id: 'pueblo_arenisca',
    name: 'Pueblo Arenisca',
    shortLabel: 'Arenisca',
    type: 'town',
    typeLabel: 'Villa Costera',
    x: 0.86,
    y: 0.34,
    labelPos: 'left',
    matrixId: 0,
    mx: 22,
    my: 9,
    headerId: 412,
    aliases: ['pueblo arenisca', 'bahia arenisca'],
  },
  {
    id: 'ruta_14',
    name: 'Ruta 14',
    shortLabel: 'R14',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.75,
    y: 0.36,
    matrixId: 0,
    mx: 22,
    my: 10,
    headerId: 374,
    aliases: ['ruta 14'],
  },
  {
    id: 'ruta_15',
    name: 'Ruta 15',
    shortLabel: 'R15',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.65,
    y: 0.39,
    matrixId: 0,
    mx: 18,
    my: 13,
    headerId: 378,
    aliases: ['ruta 15'],
  },
  {
    id: 'ruta_16',
    name: 'Ruta 16',
    shortLabel: 'R16',
    type: 'route',
    typeLabel: 'Ruta',
    x: 0.55,
    y: 0.42,
    matrixId: 0,
    mx: 14,
    my: 13,
    headerId: 383,
    aliases: ['ruta 16'],
  },
];

const TESELIA_MAP_EDGES = [
  ['pueblo_arcilla', 'ruta_1', 'road'],
  ['ruta_1', 'pueblo_terracota', 'road'],
  ['pueblo_terracota', 'ruta_2', 'road'],
  ['ruta_2', 'ciudad_gres', 'road'],
  ['ciudad_gres', 'ruta_3', 'road'],
  ['ruta_3', 'ciudad_esmalte', 'road'],
  ['ciudad_esmalte', 'bosque_azulejo', 'road'],
  ['ciudad_esmalte', 'puente_saeta', 'bridge'],
  ['puente_saeta', 'ciudad_porcelana', 'bridge'],
  ['ciudad_porcelana', 'isla_libertad', 'sea'],
  ['ciudad_porcelana', 'ruta_4', 'road'],
  ['ruta_4', 'ciudad_mayolica', 'road'],
  ['ciudad_mayolica', 'ruta_5', 'road'],
  ['ruta_5', 'puente_fayenza', 'bridge'],
  ['puente_fayenza', 'ciudad_fayenza', 'bridge'],
  ['ciudad_fayenza', 'ruta_6', 'road'],
  ['ruta_6', 'cueva_electrorroca', 'road'],
  ['cueva_electrorroca', 'ciudad_loza', 'road'],
  ['ciudad_loza', 'ruta_7', 'road'],
  ['ruta_7', 'ciudad_teja', 'road'],
  ['ciudad_teja', 'ruta_8', 'road'],
  ['ruta_8', 'puente_tubo', 'bridge'],
  ['puente_tubo', 'ruta_9', 'bridge'],
  ['ruta_9', 'ciudad_caolin', 'road'],
  ['ciudad_caolin', 'ruta_10', 'road'],
  ['ruta_10', 'liga_pokemon', 'road'],
  ['ciudad_caolin', 'ruta_11', 'road'],
  ['ruta_11', 'ruta_12', 'road'],
  ['ruta_12', 'pueblo_ladrillo', 'road'],
  ['pueblo_ladrillo', 'ruta_13', 'road'],
  ['ruta_13', 'pueblo_arenisca', 'road'],
  ['pueblo_arenisca', 'ruta_14', 'road'],
  ['ruta_14', 'ruta_15', 'road'],
  ['ruta_15', 'ruta_16', 'road'],
  ['ruta_16', 'ciudad_mayolica', 'road'],
];

const TESELIA_NODES_BY_ID = new Map(TESELIA_MAP_NODES.map((n) => [n.id, n]));

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeStr(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function findMapNode(locationName, headerId) {
  const name = normalizeStr(locationName);
  const words = ' ' + name.replace(/[^a-z0-9.]+/g, ' ') + ' ';
  return TESELIA_MAP_NODES.find((node) => headerId != null && node.headerId === headerId)
    || TESELIA_MAP_NODES.find((node) => node.aliases?.includes(name))
    || TESELIA_MAP_NODES.find((node) => node.aliases?.some((alias) => words.includes(' ' + alias + ' ')));
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class SecondScreenUI {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.story = callbacks.story || null;
    this.isOpen = false;
    this.activeTab = 'home';

    this.playerState = { mx: 0, my: 0, tileX: 16, tileY: 16, matrixId: 0 };
    this.currentZoneInfo = null;
    this.hoverNode = null;
    this.seasonLabel = 'Primavera';
    this._mapAnimRaf = 0;

    this._cacheElements();
    this._setupMapCanvasHiDpi();
    this._bindEvents();
    this._setupDragging();
  }

  _cacheElements() {
    this.elPopup = document.getElementById('ds-bottom-popup');
    this.elDragHandle = document.getElementById('ds-drag-handle');
    this.elRomLabel = document.getElementById('ds-rom-label');
    this.elBtnClose = document.getElementById('btn-close-ds');
    this.elBtnBackHome = document.getElementById('btn-pm-back-home');
    this.elSubviewBar = document.getElementById('pm-subview-bar');
    this.elSubviewTitle = document.getElementById('pm-subview-title');

    // Header info
    this.elLocationName = document.getElementById('pm-location-name');
    this.elLocationScope = document.getElementById('pm-location-scope');
    this.elClockSeason = document.getElementById('pm-clock-season');
    this.elMoney = document.getElementById('pm-money');

    // Home info & actions
    this.elHomeTeamSub = document.getElementById('pm-home-team-sub');
    this.elHomeBagSub = document.getElementById('pm-home-bag-sub');
    this.elHomeDexSub = document.getElementById('pm-home-dex-sub');
    this.elHomeMapSub = document.getElementById('pm-home-map-sub');
    this.elObjectiveText = document.getElementById('pm-objective-text');
    this.elBtnSave = document.getElementById('btn-pm-save');
    this.elBtnExit = document.getElementById('btn-pm-exit');
    this.elBtnResetSave = document.getElementById('btn-reset-save');

    this.elPanels = Array.from(document.querySelectorAll('.ds-panel'));
    this.elMenuButtons = Array.from(document.querySelectorAll('[data-open-view]'));

    // Map
    this.elMapCanvas = document.getElementById('world-map-canvas');
    this.mapCtx = this.elMapCanvas ? this.elMapCanvas.getContext('2d') : null;
    this.elMapTooltip = document.getElementById('map-tooltip');

    // Graphics / Settings
    this.elCtrlTod = document.getElementById('ctrl-time-of-day');
    this.elCtrlSeason = document.getElementById('ctrl-season');
    this.elCtrlCamera = document.getElementById('ctrl-camera');
    this.elCtrlZoom = document.getElementById('ctrl-zoom');
    this.elCtrlZoomVal = document.getElementById('ctrl-zoom-val');
    this.elOptBuildings = document.getElementById('opt-buildings');
    this.elOptWater = document.getElementById('opt-water');
    this.elOptFog = document.getElementById('opt-fog');

    // Team / Bag / Trainer / Pokedex
    this.elTeamGrid = document.getElementById('team-grid');
    this.elTeamCount = document.getElementById('team-count-badge');
    this.elBagGrid = document.getElementById('bag-grid');
    this.elBagMoneyBadge = document.getElementById('bag-money-badge');
    this.elTrainerWrap = document.getElementById('trainer-card-wrap');
    this.elPokedexGrid = document.getElementById('pokedex-grid');
    this.elPokedexCount = document.getElementById('pokedex-count-badge');
  }

  _setupMapCanvasHiDpi() {
    if (!this.elMapCanvas || !this.mapCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._mapDpr = dpr;
    this.elMapCanvas.width = Math.round(MAP_WIDTH * dpr);
    this.elMapCanvas.height = Math.round(MAP_HEIGHT * dpr);
  }

  _bindEvents() {
    this.elBtnClose?.addEventListener('click', () => {
      if (this.activeTab !== 'home') {
        this.setTab('home');
      } else {
        this.close();
      }
    });
    this.elBtnExit?.addEventListener('click', () => this.close());
    this.elBtnBackHome?.addEventListener('click', () => this.setTab('home'));

    this.elBtnSave?.addEventListener('click', () => {
      this.callbacks.onSave?.();
    });

    this.elBtnResetSave?.addEventListener('click', () => {
      this.callbacks.onResetSave?.();
    });

    for (const btn of this.elMenuButtons) {
      btn.addEventListener('click', () => {
        this.setTab(btn.dataset.openView);
      });
    }

    // Segmented controls
    this._bindSegmented(this.elCtrlTod, (val) => {
      this.callbacks.onSettingsChange?.({ timeOfDay: val });
    });
    this._bindSegmented(this.elCtrlSeason, (val) => {
      this.callbacks.onSettingsChange?.({ season: val });
    });
    this._bindSegmented(this.elCtrlCamera, (val) => {
      this.callbacks.onSettingsChange?.({ cameraMode: val });
    });

    // Zoom slider
    this.elCtrlZoom?.addEventListener('input', () => {
      const zoom = parseFloat(this.elCtrlZoom.value);
      if (this.elCtrlZoomVal) {
        this.elCtrlZoomVal.textContent = `${zoom.toFixed(2)}x`;
      }
      this.callbacks.onSettingsChange?.({ cameraZoom: zoom });
    });

    // Toggles
    this.elOptBuildings?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ showBuildings: this.elOptBuildings.checked });
    });
    this.elOptWater?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ animatedWater: this.elOptWater.checked });
    });
    this.elOptFog?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ enableFog: this.elOptFog.checked });
    });
    if (this.elMapCanvas) {
      this.elMapCanvas.addEventListener('mousemove', (e) => this._onMapMouseMove(e));
      this.elMapCanvas.addEventListener('mouseleave', () => {
        this.hoverNode = null;
        this.elMapTooltip?.classList.add('hidden');
        this.drawWorldMap();
      });
    }
  }

  _bindSegmented(container, onChange) {
    if (!container) return;
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      for (const b of container.querySelectorAll('.seg-btn')) {
        b.classList.toggle('active', b === btn);
      }
      onChange(btn.dataset.value);
    });
  }

  _setupDragging() {
    if (!this.elPopup || !this.elDragHandle) return;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    this.elDragHandle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = this.elPopup.getBoundingClientRect();
      this.elPopup.style.transform = 'none';
      this.elPopup.style.left = `${rect.left}px`;
      this.elPopup.style.top = `${rect.top}px`;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const rect = this.elPopup.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      this.elPopup.style.left = `${Math.min(maxLeft, Math.max(8, origLeft + dx))}px`;
      this.elPopup.style.top = `${Math.min(maxTop, Math.max(8, origTop + dy))}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }

  setStory(story) {
    this.story = story;
    this.refreshStoryUI();
  }

  open(tab = 'home') {
    if (!this.setTab(tab || 'home')) return;
    this.isOpen = true;
    this.refreshStoryUI();
    this.elPopup?.classList.remove('hidden');
    if (this.activeTab === 'map') {
      this._startMapAnimation();
    }
    this.callbacks.onToggle?.(true);
  }

  close() {
    this.isOpen = false;
    this._stopMapAnimation();
    this.elPopup?.classList.add('hidden');
    this.elMapTooltip?.classList.add('hidden');
    this.callbacks.onToggle?.(false);
  }

  toggle(tab = 'home') {
    if (this.isOpen) this.close();
    else this.open(tab);
  }

  _viewLocked(tabId) {
    const flags = this.story?.getState().flags;
    return (tabId === 'pokedex' && !flags?.hasPokedex) || (tabId === 'map' && !flags?.hasTownMap);
  }

  setTab(tabId) {
    if (!tabId) return false;
    if (this._viewLocked(tabId)) {
      this.callbacks.onToast?.(tabId === 'map' ? 'Aún no tienes el Mapa de Teselia.' : 'Aún no tienes la Pokédex.');
      return false;
    }
    const resolved = tabId === 'options' ? 'graphics' : tabId;
    this.activeTab = resolved;

    for (const panel of this.elPanels) {
      panel.classList.toggle('active', panel.dataset.panel === resolved);
    }

    const isHome = resolved === 'home';
    this.elSubviewBar?.classList.toggle('hidden', isHome);
    if (this.elSubviewTitle) {
      this.elSubviewTitle.textContent = VIEW_TITLES[resolved] || resolved;
    }

    if (resolved === 'map') {
      this.drawWorldMap();
      if (this.isOpen) this._startMapAnimation();
    } else {
      this._stopMapAnimation();
    }
    if (resolved === 'team') this._renderTeamSubview();
    if (resolved === 'bag') this._renderBagSubview();
    if (resolved === 'trainer') this._renderTrainerSubview();
    if (resolved === 'pokedex') this._renderPokedexSubview();
    return true;
  }

  _startMapAnimation() {
    if (this._mapAnimRaf) return;
    const tick = (now) => {
      if (!this.isOpen || this.activeTab !== 'map') {
        this._mapAnimRaf = 0;
        return;
      }
      this.drawWorldMap(now);
      this._mapAnimRaf = requestAnimationFrame(tick);
    };
    this._mapAnimRaf = requestAnimationFrame(tick);
  }

  _stopMapAnimation() {
    if (this._mapAnimRaf) {
      cancelAnimationFrame(this._mapAnimRaf);
      this._mapAnimRaf = 0;
    }
  }

  refreshStoryUI() {
    if (!this.story) return;
    const st = this.story.getState();
    const dex = this.story.getPokedexCounts();
    const moneyText = `$${st.money ?? 0}`;
    for (const button of this.elMenuButtons) {
      button.disabled = this._viewLocked(button.dataset.openView);
    }

    if (this.elMoney) this.elMoney.textContent = moneyText;
    if (this.elBagMoneyBadge) this.elBagMoneyBadge.textContent = moneyText;
    if (this.elClockSeason) {
      this.elClockSeason.textContent = this.story.getClockString(this.seasonLabel);
    }
    if (this.elHomeTeamSub) {
      this.elHomeTeamSub.textContent = `${st.party.length} / 6 Pokémon`;
    }
    if (this.elHomeBagSub) {
      const totalItems = (st.bag.pokeball || 0) + (st.bag.potion || 0) + (st.bag.superPotion || 0);
      this.elHomeBagSub.textContent = `${totalItems} objetos en bolsa`;
    }
    if (this.elHomeDexSub) {
      this.elHomeDexSub.textContent = st.flags.hasPokedex ? `${dex.caught} atrapados · ${dex.seen} vistos` : 'Pendiente de recibir';
    }
    if (this.elHomeMapSub) {
      this.elHomeMapSub.textContent = st.flags.hasTownMap ? 'Teselia' : 'Pendiente de recibir';
    }
    if (this.elObjectiveText) {
      this.elObjectiveText.textContent = this.story.getObjective();
    }
    if (this.activeTab === 'team') this._renderTeamSubview();
    if (this.activeTab === 'bag') this._renderBagSubview();
    if (this.activeTab === 'trainer') this._renderTrainerSubview();
    if (this.activeTab === 'pokedex') this._renderPokedexSubview();
  }

  setRomInfo(statusData) {
    if (!statusData) return;
    if (!this.elRomLabel) return;
    const title = statusData.rom_title || statusData.title || 'Pokémon NDS';
    const code = statusData.game_code || statusData.code || '';
    this.elRomLabel.textContent = code ? `${title} (${code})` : title;
  }

  updatePlayerState(playerState, zoneInfo) {
    let posChanged = false;
    if (playerState) {
      const nextMatrixId = zoneInfo?.matrixId ?? playerState.matrixId ?? this.playerState.matrixId;
      posChanged =
        this.playerState.mx !== playerState.mx ||
        this.playerState.my !== playerState.my ||
        this.playerState.tileX !== playerState.tileX ||
        this.playerState.tileY !== playerState.tileY ||
        this.playerState.matrixId !== nextMatrixId;
      this.playerState = { ...this.playerState, ...playerState, matrixId: nextMatrixId };
    }

    let zoneChanged = false;
    if (zoneInfo) {
      zoneChanged =
        !this.currentZoneInfo ||
        this.currentZoneInfo.chunkId !== zoneInfo.chunkId ||
        this.currentZoneInfo.matrixId !== zoneInfo.matrixId ||
        this.currentZoneInfo.headerId !== zoneInfo.headerId;
      this.currentZoneInfo = zoneInfo;

      const inInterior = (zoneInfo.matrixId ?? 0) !== 0;
      if (this.elLocationName) this.elLocationName.textContent = zoneInfo.locationName || 'Teselia';
      if (this.elLocationScope) this.elLocationScope.textContent = inInterior ? 'Interior' : 'Exterior';
    }

    if (this.isOpen && this.activeTab === 'map' && (posChanged || zoneChanged)) {
      this.drawWorldMap();
    }
  }

  syncSettings(settings) {
    if (!settings) return;
    const seasonNames = { spring: 'Primavera', summer: 'Verano', autumn: 'Otoño', winter: 'Invierno' };
    this.seasonLabel = seasonNames[settings.season] || 'Primavera';
    if (this.elClockSeason && this.story) {
      this.elClockSeason.textContent = this.story.getClockString(this.seasonLabel);
    }

    const setSeg = (container, value) => {
      if (!container || value === undefined) return;
      for (const btn of container.querySelectorAll('.seg-btn')) {
        btn.classList.toggle('active', btn.dataset.value === value);
      }
    };

    setSeg(this.elCtrlTod, settings.timeOfDay);
    setSeg(this.elCtrlSeason, settings.season);
    setSeg(this.elCtrlCamera, settings.cameraMode);

    if (this.elCtrlZoom && typeof settings.cameraZoom === 'number') {
      this.elCtrlZoom.value = String(settings.cameraZoom);
      if (this.elCtrlZoomVal) this.elCtrlZoomVal.textContent = `${settings.cameraZoom.toFixed(2)}x`;
    }

    if (this.elOptBuildings && settings.showBuildings !== undefined) this.elOptBuildings.checked = Boolean(settings.showBuildings);
    if (this.elOptWater && settings.animatedWater !== undefined) this.elOptWater.checked = Boolean(settings.animatedWater);
    if (this.elOptFog && settings.enableFog !== undefined) this.elOptFog.checked = Boolean(settings.enableFog);
  }

  setTeamData(sampleData) {
    if (this.story && this.story.getParty().length) {
      this._renderTeamSubview();
      return;
    }
    const list = Array.isArray(sampleData)
      ? sampleData
      : sampleData?.party || sampleData?.team || sampleData?.pokemon || [];
    this._renderPartyList(list);
  }

  _renderTeamSubview() {
    const list = this.story ? this.story.getParty() : [];
    this._renderPartyList(list);
  }

  _renderPartyList(list) {
    if (!this.elTeamGrid) return;
    if (this.elTeamCount) this.elTeamCount.textContent = `${list.length} / 6`;

    if (!list.length) {
      this.elTeamGrid.innerHTML = '<div class="empty-state">Aún no tienes Pokémon en tu equipo.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    list.forEach((mon, idx) => {
      const id = mon.species_id ?? mon.id ?? 498;
      const name = mon.name || `Pokémon #${id}`;
      const level = mon.level ?? 5;
      const maxHp = mon.max_hp ?? mon.stats?.hp ?? 20;
      const curHp = mon.hp ?? maxHp;
      const hpPct = Math.max(0, Math.min(100, Math.round((curHp / Math.max(1, maxHp)) * 100)));
      const hpClass = hpPct <= 20 ? 'hp-low' : hpPct <= 50 ? 'hp-mid' : 'hp-high';
      const spriteUrl = mon.sprite_front_url || `/api/sprites/${id}/image.png?view=front&scale=2`;
      const types = Array.isArray(mon.types) ? mon.types : [];

      const card = document.createElement('div');
      card.className = `pokemon-card${idx === 0 ? ' is-lead' : ''}`;

      const typesHtml = types
        .map((t) => {
          const label = typeof t === 'string' ? t : t?.name || '';
          const color = TYPE_COLORS[normalizeStr(label)] || '#475569';
          return `<span class="type-badge" style="background:${color}">${escapeHtml(label)}</span>`;
        })
        .join('');

      card.innerHTML = `
        <div class="pokemon-sprite-box">
          <img src="${escapeHtml(spriteUrl)}" alt="${escapeHtml(name)}" loading="lazy">
        </div>
        <div class="pokemon-info">
          <div class="pokemon-top-row">
            <span class="pokemon-name">${escapeHtml(name)}</span>
            <span class="pokemon-level mono">Nv. ${escapeHtml(level)}</span>
          </div>
          <div class="pokemon-types">${typesHtml}</div>
          <div class="hp-bar-track">
            <div class="hp-bar-fill ${hpClass}" style="width:${hpPct}%"></div>
          </div>
          <div class="hp-text mono">
            <span>PS ${curHp} / ${maxHp}</span>
            <span>${escapeHtml(mon.nature || 'Audaz')}</span>
          </div>
          <div class="pokemon-card-actions">
            ${idx > 0 ? '<button type="button" class="mini-btn btn-make-lead">Hacer líder</button>' : '<span class="mini-btn">Líder</span>'}
            ${curHp < maxHp ? '<button type="button" class="mini-btn btn-heal-mon">Usar Poción</button>' : ''}
          </div>
        </div>
      `;

      card.querySelector('.btn-make-lead')?.addEventListener('click', () => {
        this.story?.swapPartyLead(idx);
        this.callbacks.onPartyUpdated?.();
        this._renderTeamSubview();
      });

      card.querySelector('.btn-heal-mon')?.addEventListener('click', () => {
        const res = this.story?.useItemOnParty('potion', idx);
        if (res?.message) this.callbacks.onToast?.(res.message);
        this.callbacks.onPartyUpdated?.();
        this._renderTeamSubview();
      });

      frag.appendChild(card);
    });

    this.elTeamGrid.innerHTML = '';
    this.elTeamGrid.appendChild(frag);
  }

  _renderBagSubview() {
    if (!this.elBagGrid || !this.story) return;
    const bag = this.story.getState().bag || {};
    const items = [
      { key: 'pokeball', name: 'Poké Ball', desc: 'Para atrapar Pokémon salvajes en combate.', qty: bag.pokeball || 0, usable: false },
      { key: 'potion', name: 'Poción', desc: 'Restaura 20 PS a un Pokémon herido.', qty: bag.potion || 0, usable: true },
      { key: 'superPotion', name: 'Superpoción', desc: 'Restaura 50 PS a un Pokémon herido.', qty: bag.superPotion || 0, usable: true },
      { key: 'pokedex', name: 'Pokédex', desc: 'Enciclopedia electrónica de Teselia.', qty: bag.pokedex ? 1 : 0, keyItem: true },
      { key: 'videomisor', name: 'Videomisor', desc: 'Permite hacer videollamadas.', qty: bag.videomisor, keyItem: true },
      { key: 'runningShoes', name: 'Deportivas', desc: 'Mantén Shift para correr más rápido.', qty: bag.runningShoes, keyItem: true },
      { key: 'townMap', name: 'Mapa de Teselia', desc: 'Muestra tu ubicación y las rutas de Teselia.', qty: bag.townMap, keyItem: true },
    ];

    const frag = document.createDocumentFragment();
    for (const item of items) {
      if (item.keyItem && !item.qty) continue;
      const card = document.createElement('div');
      card.className = 'bag-item-card';
      card.innerHTML = `
        <div class="bag-item-info">
          <span class="bag-item-title">${escapeHtml(item.name)}</span>
          <span class="bag-item-desc">${escapeHtml(item.desc)}</span>
        </div>
        <div class="bag-item-right">
          <span class="bag-qty-pill mono">${item.keyItem ? 'Clave' : `x${item.qty}`}</span>
          ${item.usable && item.qty > 0 ? '<button type="button" class="mini-btn btn-use-bag">Usar</button>' : ''}
        </div>
      `;
      card.querySelector('.btn-use-bag')?.addEventListener('click', () => {
        const party = this.story.getParty();
        const hurtIdx = party.findIndex((m) => m.hp < m.max_hp);
        const targetIdx = hurtIdx >= 0 ? hurtIdx : 0;
        const res = this.story.useItemOnParty(item.key, targetIdx);
        if (res?.message) this.callbacks.onToast?.(res.message);
        this.callbacks.onPartyUpdated?.();
        this._renderBagSubview();
      });
      frag.appendChild(card);
    }
    this.elBagGrid.innerHTML = '';
    this.elBagGrid.appendChild(frag);
  }

  _renderTrainerSubview() {
    if (!this.elTrainerWrap || !this.story) return;
    const st = this.story.getState();
    const dex = this.story.getPokedexCounts();

    const chapters = this.story.getProgress();

    this.elTrainerWrap.innerHTML = `
      <div class="trainer-profile-card">
        <div class="trainer-head">
          <div class="trainer-avatar">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
          </div>
          <div>
            <div class="trainer-name">${escapeHtml(st.playerName || 'Lucho')}</div>
            <div class="trainer-sub">Entrenador de Teselia</div>
          </div>
        </div>
        <div class="trainer-stats-list">
          <div class="trainer-stat-row"><span>Dinero</span><span class="mono">$${st.money ?? 0}</span></div>
          <div class="trainer-stat-row"><span>Medallas</span><span class="mono">${st.badges ?? 0} / 8</span></div>
          <div class="trainer-stat-row"><span>Pokédex</span><span class="mono">${st.flags.hasPokedex ? `${dex.caught} atrapados` : 'Pendiente de recibir'}</span></div>
          <div class="trainer-stat-row"><span>Tiempo de juego</span><span class="mono">${this.story.formatPlayTime()}</span></div>
          <div class="trainer-stat-row"><span>Capítulo</span><span class="mono">${Math.min(5, (st.chapter || 0) + 1)} / 5</span></div>
        </div>
      </div>
      <div class="trainer-story-card">
        <div class="section-heading"><span>Objetivo Actual</span></div>
        <div class="pm-objective-text" style="white-space:normal;">${escapeHtml(this.story.getObjective())}</div>
        <div class="section-heading" style="margin-top:6px;"><span>Progreso de la Historia</span></div>
        <div class="story-steps">
          ${chapters
            .map(
              (c) => `
            <div class="story-step-row${c.done ? ' done' : ''}">
              <span class="story-dot"></span>
              <span>${escapeHtml(c.label)}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>
    `;
  }

  _renderPokedexSubview() {
    if (!this.elPokedexGrid || !this.story) return;
    const { seen, caught, entries } = this.story.getPokedexCounts();
    if (this.elPokedexCount) {
      this.elPokedexCount.textContent = `Vistos: ${seen} · Atrapados: ${caught}`;
    }

    if (!entries.length) {
      this.elPokedexGrid.innerHTML = '<div class="empty-state">Aún no has avistado ningún Pokémon.</div>';
      return;
    }

    this.elPokedexGrid.innerHTML = entries
      .map((e) => {
        const typesHtml = (e.types || [])
          .map((t) => `<span class="type-badge" style="background:${TYPE_COLORS[normalizeStr(t)] || '#475569'}">${escapeHtml(t)}</span>`)
          .join('');
        return `
          <div class="dex-card">
            <img src="/api/sprites/${e.species_id}/image.png?view=front&scale=2" alt="${escapeHtml(e.name)}" loading="lazy">
            <div class="dex-info">
              <span class="dex-num mono">#${String(e.species_id).padStart(3, '0')}</span>
              <span class="dex-name">${escapeHtml(e.name)}</span>
              <div class="pokemon-types">${typesHtml}</div>
              <span class="dex-status">${e.caught ? 'Atrapado' : 'Avistado'}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  _resolveCurrentPlayerNodeId() {
    const zone = this.currentZoneInfo;
    if (!zone) return null;
    const currentNode = findMapNode(zone.locationName, zone.headerId);
    if (currentNode) return currentNode.id;

    if (zone.matrixId !== 0) {
      for (const warp of zone.warps || []) {
        if (warp.dest_matrix_id !== 0 || warp.dest_chunk_id == null) continue;
        const exterior = findMapNode(warp.dest_location_name, warp.dest_header_id);
        if (exterior) return exterior.id;
      }
      return null;
    }

    let nearest = null;
    let nearestDistance = 3.5;
    for (const node of TESELIA_MAP_NODES) {
      if (node.matrixId !== 0 || typeof node.mx !== 'number') continue;
      const distance = Math.hypot(node.mx - this.playerState.mx, node.my - this.playerState.my);
      if (distance <= nearestDistance) {
        nearestDistance = distance;
        nearest = node;
      }
    }
    return nearest?.id ?? null;
  }

  _drawUnovaBackdrop(ctx, w, h) {
    // Deep ocean gradient
    const oceanGrad = ctx.createLinearGradient(0, 0, w * 0.4, h);
    oceanGrad.addColorStop(0, '#122742');
    oceanGrad.addColorStop(0.55, '#173255');
    oceanGrad.addColorStop(1, '#1B3B62');
    ctx.fillStyle = oceanGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle sea chart grid
    ctx.strokeStyle = 'rgba(148, 197, 248, 0.05)';
    ctx.lineWidth = 1;
    for (let x = 48; x < w; x += 58) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 44; y < h; y += 54) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Main Unova landmass polygon with smooth natural coastline
    const traceMainland = () => {
      ctx.beginPath();
      ctx.moveTo(w * 0.08, h * 0.14);
      ctx.quadraticCurveTo(w * 0.16, h * 0.07, w * 0.30, h * 0.07);
      ctx.quadraticCurveTo(w * 0.44, h * 0.02, w * 0.62, h * 0.04);
      ctx.quadraticCurveTo(w * 0.78, h * 0.06, w * 0.89, h * 0.12);
      ctx.quadraticCurveTo(w * 0.94, h * 0.22, w * 0.92, h * 0.35);
      // Eastern bay indentation above Striaton
      ctx.quadraticCurveTo(w * 0.84, h * 0.40, w * 0.87, h * 0.47);
      // Southeast starter peninsula down to Nuvema
      ctx.quadraticCurveTo(w * 0.90, h * 0.68, w * 0.90, h * 0.88);
      ctx.quadraticCurveTo(w * 0.86, h * 0.94, w * 0.78, h * 0.89);
      ctx.quadraticCurveTo(w * 0.73, h * 0.74, w * 0.66, h * 0.66);
      // Pinwheel / Nacrene coast toward Skyarrow bay
      ctx.quadraticCurveTo(w * 0.59, h * 0.70, w * 0.56, h * 0.61);
      ctx.quadraticCurveTo(w * 0.52, h * 0.52, w * 0.48, h * 0.57);
      // Central Castelia Peninsula protruding south into Castelia Bay
      ctx.quadraticCurveTo(w * 0.49, h * 0.79, w * 0.44, h * 0.81);
      ctx.quadraticCurveTo(w * 0.39, h * 0.79, w * 0.38, h * 0.59);
      // Western bay toward Driftveil Drawbridge
      ctx.quadraticCurveTo(w * 0.31, h * 0.52, w * 0.20, h * 0.50);
      ctx.quadraticCurveTo(w * 0.08, h * 0.49, w * 0.06, h * 0.36);
      ctx.quadraticCurveTo(w * 0.05, h * 0.22, w * 0.08, h * 0.14);
      ctx.closePath();
    };

    // Soft coastal turquoise outer glow
    ctx.save();
    traceMainland();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.lineWidth = 10;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.strokeStyle = 'rgba(125, 211, 252, 0.36)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Rich natural terrain fill
    const landGrad = ctx.createLinearGradient(0, 0, w, h);
    landGrad.addColorStop(0, '#274c45');
    landGrad.addColorStop(0.5, '#21453c');
    landGrad.addColorStop(1, '#1b3b34');
    ctx.fillStyle = landGrad;
    ctx.fill();

    // Clip to mainland for subtle biome patches (desert, mountains, highlands)
    ctx.clip();

    // Central Desert Resort warm sand glow (around Route 4)
    const desertGrad = ctx.createRadialGradient(w * 0.43, h * 0.58, 6, w * 0.43, h * 0.58, 62);
    desertGrad.addColorStop(0, 'rgba(217, 169, 98, 0.28)');
    desertGrad.addColorStop(1, 'rgba(217, 169, 98, 0)');
    ctx.fillStyle = desertGrad;
    ctx.fillRect(0, 0, w, h);

    // Western Mountains subtle slate highlight (Mistralton / Chargestone)
    const westMtn = ctx.createRadialGradient(w * 0.12, h * 0.26, 10, w * 0.12, h * 0.26, 85);
    westMtn.addColorStop(0, 'rgba(148, 163, 184, 0.20)');
    westMtn.addColorStop(1, 'rgba(148, 163, 184, 0)');
    ctx.fillStyle = westMtn;
    ctx.fillRect(0, 0, w, h);

    // Northern Victory Road / League highlands
    const northPeak = ctx.createRadialGradient(w * 0.48, h * 0.08, 10, w * 0.48, h * 0.08, 95);
    northPeak.addColorStop(0, 'rgba(167, 139, 250, 0.16)');
    northPeak.addColorStop(1, 'rgba(167, 139, 250, 0)');
    ctx.fillStyle = northPeak;
    ctx.fillRect(0, 0, w, h);

    // Crisp inner coastline rim
    traceMainland();
    ctx.strokeStyle = 'rgba(167, 243, 208, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // Liberty Garden island in southwest bay
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(w * 0.25, h * 0.81, 18, 11, -0.18, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = '#244b41';
    ctx.fill();
    ctx.strokeStyle = 'rgba(167, 243, 208, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // Subtle compass rose in bottom-left ocean
    const cx = 34;
    const cy = h - 32;
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - 16);
    ctx.lineTo(cx, cy + 16);
    ctx.moveTo(cx - 16, cy);
    ctx.lineTo(cx + 16, cy);
    ctx.stroke();
    ctx.font = '700 8px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('N', cx, cy - 17);
    ctx.restore();
  }

  _drawConnectedRoutes(ctx, w, h) {
    for (const [fromId, toId, kind] of TESELIA_MAP_EDGES) {
      const a = TESELIA_NODES_BY_ID.get(fromId);
      const b = TESELIA_NODES_BY_ID.get(toId);
      if (!a || !b) continue;
      const ax = a.x * w;
      const ay = a.y * h;
      const bx = b.x * w;
      const by = b.y * h;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (kind === 'sea') {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo(w * 0.34, h * 0.82, bx, by);
        ctx.stroke();
      } else if (kind === 'bridge') {
        // Bridge casing + bright cyan bridge deck
        ctx.strokeStyle = '#0c1f33';
        ctx.lineWidth = 6.5;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      } else {
        // Road casing + warm stone-sand inner road
        ctx.strokeStyle = 'rgba(11, 24, 28, 0.82)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _drawMapNodes(ctx, w, h, currentNodeId, nowMs) {
    // Draw route pills first, then towns/caves/bridges, then major cities on top
    const order = { route: 0, cave: 1, bridge: 2, town: 3, city: 4 };
    const sorted = [...TESELIA_MAP_NODES].sort((a, b) => (order[a.type] ?? 0) - (order[b.type] ?? 0));

    const pulse = 0.5 + 0.5 * Math.sin((nowMs || performance.now()) * 0.0055);

    for (const node of sorted) {
      const nx = node.x * w;
      const ny = node.y * h;
      const isHover = this.hoverNode?.id === node.id;
      const isCurrent = currentNodeId === node.id;

      // Live pulsing gold ring around the player's current location
      if (isCurrent) {
        const ringR = (node.type === 'route' ? 14 : 13) + pulse * 5;
        ctx.save();
        ctx.beginPath();
        ctx.arc(nx, ny, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(250, 204, 21, ${0.88 - pulse * 0.45})`;
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(nx, ny, ringR - 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.16)';
        ctx.fill();
        ctx.restore();
      }

      if (node.type === 'route') {
        // Compact route pill on path
        ctx.save();
        ctx.font = '700 8.5px "Segoe UI", sans-serif';
        const textW = ctx.measureText(node.shortLabel).width;
        const pw = Math.max(20, textW + 9);
        const ph = 13;
        drawRoundedRectPath(ctx, nx - pw / 2, ny - ph / 2, pw, ph, 5);
        ctx.fillStyle = isHover ? '#10b981' : isCurrent ? '#ca8a04' : '#14332d';
        ctx.fill();
        ctx.strokeStyle = isHover ? '#ffffff' : isCurrent ? '#fde047' : '#34d399';
        ctx.lineWidth = isHover ? 1.6 : 1.1;
        ctx.stroke();

        ctx.fillStyle = '#f0fdf4';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(node.shortLabel, nx, ny + 0.5);
        ctx.restore();
        continue;
      }

      if (node.type === 'cave' || node.type === 'bridge') {
        // Diamond node (soft violet/amber for caves/special, cyan-amber for bridges)
        const r = (node.id === 'liga_pokemon' ? 7.5 : 6.5) + (isHover ? 1.8 : 0);
        ctx.save();
        ctx.translate(nx, ny);
        ctx.rotate(Math.PI / 4);
        ctx.beginPath();
        ctx.rect(-r, -r, r * 2, r * 2);
        ctx.fillStyle = node.type === 'bridge' ? '#0ea5e9' : node.id === 'liga_pokemon' ? '#f59e0b' : '#a855f7';
        ctx.fill();
        ctx.strokeStyle = isCurrent ? '#fde047' : '#ffffff';
        ctx.lineWidth = isHover || isCurrent ? 2 : 1.4;
        ctx.stroke();
        ctx.restore();
      } else if (node.type === 'town') {
        // Warm emerald/sand town node
        const r = 6 + (isHover ? 1.8 : 0);
        ctx.save();
        ctx.beginPath();
        ctx.arc(nx, ny, r, 0, Math.PI * 2);
        ctx.fillStyle = '#10b981';
        ctx.fill();
        ctx.strokeStyle = isCurrent ? '#fde047' : '#fef3c7';
        ctx.lineWidth = isHover || isCurrent ? 2.2 : 1.6;
        ctx.stroke();
        ctx.restore();
      } else {
        // Major City: crisp blue/coral circular node with white ring
        const r = 7.5 + (isHover ? 2 : 0);
        ctx.save();
        ctx.beginPath();
        ctx.arc(nx, ny, r, 0, Math.PI * 2);
        ctx.fillStyle = node.id === 'ciudad_porcelana' ? '#f97316' : '#3b82f6';
        ctx.fill();
        ctx.strokeStyle = isCurrent ? '#fde047' : '#ffffff';
        ctx.lineWidth = isHover || isCurrent ? 2.5 : 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(nx, ny, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.restore();
      }

      // Clean city / town / landmark label
      this._drawNodeLabel(ctx, node, nx, ny, isHover, isCurrent);
    }
  }

  _drawNodeLabel(ctx, node, nx, ny, isHover, isCurrent) {
    ctx.save();
    const isMajor = node.type === 'city' || node.id === 'liga_pokemon';
    ctx.font = isMajor ? '700 10px "Segoe UI", sans-serif' : '600 9px "Segoe UI", sans-serif';
    const text = node.shortLabel;
    const tw = ctx.measureText(text).width;
    const padX = 5;
    const bw = tw + padX * 2;
    const bh = 14;

    let lx = nx;
    let ly = ny;
    const pos = node.labelPos || 'bottom';
    if (pos === 'top') {
      ly = ny - 16;
    } else if (pos === 'bottom') {
      ly = ny + 16;
    } else if (pos === 'left') {
      lx = nx - bw / 2 - 11;
    } else if (pos === 'right') {
      lx = nx + bw / 2 + 11;
    }

    drawRoundedRectPath(ctx, lx - bw / 2, ly - bh / 2, bw, bh, 4);
    ctx.fillStyle = isHover
      ? 'rgba(14, 116, 144, 0.94)'
      : isCurrent
        ? 'rgba(113, 63, 18, 0.92)'
        : 'rgba(12, 20, 34, 0.84)';
    ctx.fill();
    ctx.strokeStyle = isHover
      ? '#38bdf8'
      : isCurrent
        ? '#facc15'
        : 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = isCurrent ? '#fef08a' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx, ly + 0.5);
    ctx.restore();
  }

  drawWorldMap(nowMs = performance.now()) {
    if (!this.mapCtx || !this.elMapCanvas) return;
    const ctx = this.mapCtx;
    const dpr = this._mapDpr || 1;
    const w = MAP_WIDTH;
    const h = MAP_HEIGHT;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    this._drawUnovaBackdrop(ctx, w, h);
    this._drawConnectedRoutes(ctx, w, h);

    const currentNodeId = this._resolveCurrentPlayerNodeId();
    this._drawMapNodes(ctx, w, h, currentNodeId, nowMs);

    ctx.restore();
  }

  _eventToMapPos(e) {
    const rect = this.elMapCanvas.getBoundingClientRect();
    const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT) || 1;
    const left = rect.left + (rect.width - MAP_WIDTH * scale) / 2;
    const top = rect.top + (rect.height - MAP_HEIGHT * scale) / 2;
    return { x: (e.clientX - left) / scale, y: (e.clientY - top) / scale };
  }

  _hitTestMapNode(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const node of TESELIA_MAP_NODES) {
      const nx = node.x * MAP_WIDTH;
      const ny = node.y * MAP_HEIGHT;
      const hitRadius = node.type === 'route' ? 14 : 17;
      const dist = Math.hypot(x - nx, y - ny);
      const priorityBias = node.type === 'route' ? 3 : 0;
      if (dist <= hitRadius && dist + priorityBias < bestDist) {
        bestDist = dist + priorityBias;
        best = node;
      }
    }
    return best;
  }

  _onMapMouseMove(e) {
    const { x, y } = this._eventToMapPos(e);
    const node = this._hitTestMapNode(x, y);
    this.hoverNode = node;

    if (node && this.elMapTooltip) {
      this.elMapTooltip.innerHTML = `
        <span class="map-tip-name">${escapeHtml(node.name)}</span>
        <span class="map-tip-meta">${escapeHtml(node.typeLabel)}</span>
      `;
      this.elMapTooltip.classList.remove('hidden');
      const wrapRect = this.elMapCanvas.parentElement.getBoundingClientRect();
      const left = Math.max(8, Math.min(wrapRect.width - this.elMapTooltip.offsetWidth - 8, e.clientX - wrapRect.left + 12));
      const top = Math.max(8, e.clientY - wrapRect.top - 42);
      this.elMapTooltip.style.left = `${left}px`;
      this.elMapTooltip.style.top = `${top}px`;
    } else {
      this.elMapTooltip?.classList.add('hidden');
    }

    this.drawWorldMap();
  }
}
