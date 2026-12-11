/**
 * Secondary Screen (Nintendo DS Bottom Touch Screen) Floating Pop-up UI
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
  eléctrico: '#eab308',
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
  psíquico: '#ec4899',
  psiquico: '#ec4899',
  psychic: '#ec4899',
  bicho: '#84cc16',
  bug: '#84cc16',
  roca: '#a16207',
  rock: '#a16207',
  fantasma: '#6366f1',
  ghost: '#6366f1',
  dragón: '#4f46e5',
  dragon: '#4f46e5',
  siniestro: '#475569',
  dark: '#475569',
  acero: '#64748b',
  steel: '#64748b',
};

const FAST_TRAVEL_TARGETS = [
  'Pueblo Arcilla',
  'Ruta 1',
  'Pueblo Terracota',
  'Ciudad Gres',
  'Ciudad Porcelana',
  'Ciudad Mayólica',
  'Ruta 13',
  'Cueva Electrorroca',
];

const PREVIEW_CHAR_COLORS = {
  b: '#e59a3c', // building
  d: '#f43f5e', // door / warp
  a: '#0ea5e9', // water
  g: '#22c55e', // tall grass
  l: '#a16207', // ledge
  w: '#647d6b', // walkable ground/path
  '.': '#1b2b34', // blocked / trees / border
};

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

export class SecondScreenUI {
  /**
   * @param {Object} callbacks
   * @param {(dest: Object) => void} callbacks.onFastTravel
   * @param {(settings: Object) => void} callbacks.onSettingsChange
   * @param {(enabled: boolean) => void} callbacks.onNoclipChange
   * @param {(warp: Object) => void} callbacks.onWarp
   * @param {() => void} callbacks.onReturnOverworld
   * @param {(open: boolean) => void} [callbacks.onToggle]
   */
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.isOpen = false;
    this.activeTab = 'map';

    this.worldData = null;
    this.zonesByHeader = new Map();
    this.matrixGrid = null; // 2D array [y][x] -> cell object or chunkId
    this.matrixWidth = 29;
    this.matrixHeight = 27;
    this.cellSize = 18;

    this.playerState = { mx: 0, my: 0, tileX: 16, tileY: 16, matrixId: 0 };
    this.currentZoneInfo = null;
    this.hoverCell = null;

    this._cacheElements();
    this._bindEvents();
    this._setupDragging();
  }

  _cacheElements() {
    this.elPopup = document.getElementById('ds-bottom-popup');
    this.elDragHandle = document.getElementById('ds-drag-handle');
    this.elRomLabel = document.getElementById('ds-rom-label');
    this.elBtnClose = document.getElementById('btn-close-ds');
    this.elTabs = Array.from(document.querySelectorAll('.ds-tab'));
    this.elPanels = Array.from(document.querySelectorAll('.ds-panel'));

    // Map tab
    this.elMapCanvas = document.getElementById('world-map-canvas');
    this.mapCtx = this.elMapCanvas ? this.elMapCanvas.getContext('2d') : null;
    this.elMapTooltip = document.getElementById('map-tooltip');
    this.elPresets = document.getElementById('fast-travel-presets');
    this.elReturnOverworld = document.getElementById('btn-return-overworld');
    this.elZoneSearch = document.getElementById('zone-search-input');
    this.elZoneResults = document.getElementById('zone-search-results');

    // Graphics tab
    this.elCtrlVisualStyle = document.getElementById('ctrl-visual-style');
    this.elCtrlTod = document.getElementById('ctrl-time-of-day');
    this.elCtrlSeason = document.getElementById('ctrl-season');
    this.elCtrlCamera = document.getElementById('ctrl-camera');
    this.elCtrlZoom = document.getElementById('ctrl-zoom');
    this.elCtrlZoomVal = document.getElementById('ctrl-zoom-val');
    this.elOptCharacters3D = document.getElementById('opt-characters3d');
    this.elOptBloom = document.getElementById('opt-bloom');
    this.elOptTiltShift = document.getElementById('opt-tiltshift');
    this.elOptBuildings = document.getElementById('opt-buildings');
    this.elOptShadows = document.getElementById('opt-shadows');
    this.elOptWater = document.getElementById('opt-water');
    this.elOptFog = document.getElementById('opt-fog');
    this.elOptCollisions = document.getElementById('opt-collisions');
    this.elOptNoclip = document.getElementById('opt-noclip');

    // Team tab
    this.elTeamGrid = document.getElementById('team-grid');
    this.elTeamCount = document.getElementById('team-count-badge');

    // Zone & Warps tab
    this.elZoneMetaGrid = document.getElementById('zone-meta-grid');
    this.elWarpsList = document.getElementById('zone-warps-list');
    this.elWarpsCount = document.getElementById('warps-count');
    this.elNpcsList = document.getElementById('zone-npcs-list');
    this.elNpcsCount = document.getElementById('npcs-count');
  }

  _bindEvents() {
    this.elBtnClose?.addEventListener('click', () => this.close());

    for (const tabBtn of this.elTabs) {
      tabBtn.addEventListener('click', () => {
        this.setTab(tabBtn.dataset.tab);
      });
    }

    // Segmented controls
    this._bindSegmented(this.elCtrlVisualStyle, (val) => {
      this.callbacks.onSettingsChange?.({ visualStyle: val });
    });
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
    this.elOptCharacters3D?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ characters3D: this.elOptCharacters3D.checked });
    });
    this.elOptBloom?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ enableBloom: this.elOptBloom.checked });
    });
    this.elOptTiltShift?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ enableTiltShift: this.elOptTiltShift.checked });
    });
    this.elOptBuildings?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ showBuildings: this.elOptBuildings.checked });
    });
    this.elOptShadows?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ enableShadows: this.elOptShadows.checked });
    });
    this.elOptWater?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ animatedWater: this.elOptWater.checked });
    });
    this.elOptFog?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ enableFog: this.elOptFog.checked });
    });
    this.elOptCollisions?.addEventListener('change', () => {
      this.callbacks.onSettingsChange?.({ showCollisionOverlay: this.elOptCollisions.checked });
    });
    this.elOptNoclip?.addEventListener('change', () => {
      this.callbacks.onNoclipChange?.(this.elOptNoclip.checked);
    });

    // Return to overworld
    this.elReturnOverworld?.addEventListener('click', () => {
      this.callbacks.onReturnOverworld?.();
    });

    // Zone search
    this.elZoneSearch?.addEventListener('input', () => {
      this._renderZoneSearchList(this.elZoneSearch.value);
    });

    // Interactive world map canvas
    if (this.elMapCanvas) {
      this.elMapCanvas.addEventListener('mousemove', (e) => this._onMapMouseMove(e));
      this.elMapCanvas.addEventListener('mouseleave', () => {
        this.hoverCell = null;
        this.elMapTooltip?.classList.add('hidden');
        this.drawWorldMap();
      });
      this.elMapCanvas.addEventListener('click', (e) => this._onMapClick(e));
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
      const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + dx));
      const nextTop = Math.min(maxTop, Math.max(8, origTop + dy));
      this.elPopup.style.left = `${nextLeft}px`;
      this.elPopup.style.top = `${nextTop}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }

  open(tab = null) {
    if (tab) this.setTab(tab);
    this.isOpen = true;
    this.elPopup?.classList.remove('hidden');
    if (this.activeTab === 'map') {
      this.drawWorldMap();
    }
    this.callbacks.onToggle?.(true);
  }

  close() {
    this.isOpen = false;
    this.elPopup?.classList.add('hidden');
    this.elMapTooltip?.classList.add('hidden');
    this.callbacks.onToggle?.(false);
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  setTab(tabId) {
    if (!tabId) return;
    this.activeTab = tabId;
    for (const btn of this.elTabs) {
      const active = btn.dataset.tab === tabId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const panel of this.elPanels) {
      panel.classList.toggle('active', panel.dataset.panel === tabId);
    }
    if (tabId === 'map') {
      this.drawWorldMap();
    }
  }

  setRomInfo(statusData) {
    if (!statusData) return;
    if (Array.isArray(statusData.featured_places) && statusData.featured_places.length > 0) {
      this.featuredPlaces = statusData.featured_places;
      if (this.worldData) {
        this._buildFastTravelPresets();
      }
    }
    if (!this.elRomLabel) return;
    const title = statusData.rom_title || statusData.title || 'Pokémon NDS';
    const code = statusData.game_code || statusData.code || '';
    const profile = statusData.profile?.name || statusData.profile_name || '';
    const parts = [title];
    if (code) parts.push(`(${code})`);
    if (profile) parts.push(`· ${profile}`);
    this.elRomLabel.textContent = parts.join(' ');
  }

  setWorldData(worldData) {
    this.worldData = worldData;
    this.zonesByHeader.clear();

    const zones = worldData?.zones || [];
    for (const z of zones) {
      const hid = z.header_id ?? z.id;
      if (hid !== undefined && hid !== null) {
        this.zonesByHeader.set(hid, z);
      }
    }

    // Parse Matrix 0 dimensions & flat cells array [{x, y, chunk_id, header_id, location_name, ...}]
    const mat = worldData?.matrix || worldData?.matrix0 || worldData || {};
    this.matrixWidth = mat.width || worldData?.width || 29;
    this.matrixHeight = mat.height || worldData?.height || 27;

    // Build a fast 2D grid [y][x] from flat cells or 2D array
    this.matrixGrid = Array.from({ length: this.matrixHeight }, () =>
      new Array(this.matrixWidth).fill(null)
    );

    const rawCells = Array.isArray(mat.cells)
      ? mat.cells
      : Array.isArray(worldData?.cells)
        ? worldData.cells
        : null;

    if (rawCells) {
      if (Array.isArray(rawCells[0])) {
        this.matrixGrid = rawCells;
      } else {
        for (const c of rawCells) {
          if (c && typeof c.x === 'number' && typeof c.y === 'number') {
            if (c.y >= 0 && c.y < this.matrixHeight && c.x >= 0 && c.x < this.matrixWidth) {
              this.matrixGrid[c.y][c.x] = c;
            }
          }
        }
      }
    }

    if (this.elMapCanvas) {
      this.cellSize = 16;
      this.elMapCanvas.width = this.matrixWidth * this.cellSize;
      this.elMapCanvas.height = this.matrixHeight * this.cellSize;
    }

    this._buildFastTravelPresets();
    this._renderZoneSearchList('');
    this.drawWorldMap();
  }

  _getCellInfo(mx, my) {
    if (!this.matrixGrid || my < 0 || my >= this.matrixHeight || mx < 0 || mx >= this.matrixWidth) {
      return null;
    }
    const row = this.matrixGrid[my];
    if (!row) return null;
    const raw = row[mx];
    if (raw === null || raw === undefined || raw === -1 || raw === 65535) return null;

    if (typeof raw === 'number') {
      const headerRow = this.worldData?.matrix?.headers?.[my] || this.worldData?.headers?.[my];
      const headerId = headerRow ? headerRow[mx] : null;
      const zone = headerId !== null && headerId !== undefined ? this.zonesByHeader.get(headerId) : null;
      return {
        mx,
        my,
        chunkId: raw,
        headerId,
        name: zone?.location_name || zone?.name || `Chunk #${raw}`,
        category: zone?.category || 'overworld',
      };
    }

    const chunkId = raw.chunk_id ?? raw.chunkId ?? raw.map_id ?? raw.id;
    if (chunkId === null || chunkId === undefined || chunkId < 0 || chunkId === 65535) return null;
    const headerId = raw.header_id ?? raw.headerId ?? null;
    const zone = headerId !== null ? this.zonesByHeader.get(headerId) : null;
    return {
      mx,
      my,
      chunkId,
      headerId,
      name: raw.location_name || raw.name || zone?.location_name || zone?.name || `Chunk #${chunkId}`,
      category: raw.category || zone?.category || 'overworld',
    };
  }

  _buildFastTravelPresets() {
    if (!this.elPresets) return;
    this.elPresets.innerHTML = '';

    // Prefer backend-verified featured_places (walkable coordinates in towns, caves, grass routes)
    if (Array.isArray(this.featuredPlaces) && this.featuredPlaces.length > 0) {
      for (const fp of this.featuredPlaces) {
        const label = fp.name || fp.location_name || 'Destino';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-btn';
        btn.textContent = label;
        btn.title = `Teletransportar a ${label}`;
        btn.addEventListener('click', () => {
          this.callbacks.onFastTravel?.({
            label,
            name: label,
            matrixId: fp.matrix_id ?? 0,
            mx: fp.mx ?? fp.matrix_x ?? 0,
            my: fp.my ?? fp.matrix_y ?? 0,
            tileX: fp.tile_x ?? 16,
            tileY: fp.tile_y ?? 16,
            chunkId: fp.chunk_id ?? null,
            headerId: fp.header_id ?? null,
          });
        });
        this.elPresets.appendChild(btn);
      }
      return;
    }

    const found = [];
    const seen = new Set();

    // Try to match each famous Unova location in Matrix 0 cells first, then in zones
    for (const targetName of FAST_TRAVEL_TARGETS) {
      const normTarget = normalizeStr(targetName);
      let match = null;

      // Search Matrix 0 cells
      for (let y = 0; y < this.matrixHeight && !match; y++) {
        for (let x = 0; x < this.matrixWidth && !match; x++) {
          const cell = this._getCellInfo(x, y);
          if (!cell) continue;
          if (normalizeStr(cell.name).includes(normTarget)) {
            match = {
              label: targetName,
              matrixId: 0,
              mx: x,
              my: y,
              chunkId: cell.chunkId,
              headerId: cell.headerId,
              name: cell.name,
            };
          }
        }
      }

      // Fallback: search all zones (for caves / interiors like Cueva Electrorroca)
      if (!match && this.worldData?.zones) {
        const z = this.worldData.zones.find((item) =>
          normalizeStr(item.location_name || item.name).includes(normTarget)
        );
        if (z) {
          match = {
            label: targetName,
            matrixId: z.matrix_id ?? 0,
            mx: z.mx ?? 0,
            my: z.my ?? 0,
            chunkId: z.chunk_id ?? z.first_chunk_id ?? null,
            headerId: z.header_id ?? z.id ?? null,
            name: z.location_name || z.name || targetName,
          };
        }
      }

      if (match && !seen.has(match.label)) {
        seen.add(match.label);
        found.push(match);
      }
    }

    // If very few matched (e.g. English ROM names), pick distinct Matrix 0 region labels
    if (found.length < 4 && Array.isArray(this.worldData?.region_labels)) {
      for (const lbl of this.worldData.region_labels.slice(0, 8)) {
        const name = lbl.location_name || lbl.name || lbl.label;
        if (!name || seen.has(name)) continue;
        const mx = Math.round(lbl.cx ?? lbl.x ?? lbl.mx ?? 0);
        const my = Math.round(lbl.cy ?? lbl.y ?? lbl.my ?? 0);
        const cell = this._getCellInfo(mx, my);
        if (cell) {
          seen.add(name);
          found.push({
            label: name,
            matrixId: 0,
            mx,
            my,
            chunkId: lbl.chunk_id ?? cell.chunkId,
            headerId: lbl.header_id ?? cell.headerId,
            name,
          });
        }
      }
    }

    for (const item of found) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.textContent = item.label;
      btn.title = `Teletransportar a ${item.name}`;
      btn.addEventListener('click', () => {
        this.callbacks.onFastTravel?.(item);
      });
      this.elPresets.appendChild(btn);
    }
  }

  _renderZoneSearchList(query) {
    if (!this.elZoneResults) return;
    const zones = this.worldData?.zones || [];
    const normQ = normalizeStr(query.trim());

    const filtered = [];
    for (const z of zones) {
      const name = z.location_name || z.name || `Zona #${z.header_id ?? z.id}`;
      if (normQ && !normalizeStr(name).includes(normQ) && !String(z.header_id ?? z.id).includes(normQ)) {
        continue;
      }
      filtered.push(z);
      if (filtered.length >= 60) break;
    }

    if (filtered.length === 0) {
      this.elZoneResults.innerHTML = '<div class="empty-state">Sin zonas coincidentes</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const z of filtered) {
      const name = z.location_name || z.name || `Zona #${z.header_id ?? z.id}`;
      const matId = z.matrix_id ?? 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'zone-item-btn';
      btn.innerHTML = `
        <span class="zone-item-name">${escapeHtml(name)}</span>
        <span class="zone-item-meta mono">M${matId}</span>
      `;
      btn.addEventListener('click', () => {
        this.callbacks.onFastTravel?.({
          matrixId: matId,
          headerId: z.header_id ?? z.id ?? null,
          chunkId: z.chunk_id ?? z.first_chunk_id ?? null,
          mx: z.mx ?? null,
          my: z.my ?? null,
          name,
          zone: z,
        });
      });
      frag.appendChild(btn);
    }
    this.elZoneResults.innerHTML = '';
    this.elZoneResults.appendChild(frag);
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
      this.playerState = {
        ...this.playerState,
        ...playerState,
        matrixId: nextMatrixId,
      };
    }

    let zoneChanged = false;
    if (zoneInfo) {
      zoneChanged =
        !this.currentZoneInfo ||
        this.currentZoneInfo.chunkId !== zoneInfo.chunkId ||
        this.currentZoneInfo.matrixId !== zoneInfo.matrixId ||
        this.currentZoneInfo.headerId !== zoneInfo.headerId;
      this.currentZoneInfo = zoneInfo;

      // Show "Return to Overworld" button if inside an interior/non-zero matrix
      const inInterior = (zoneInfo.matrixId ?? 0) !== 0;
      this.elReturnOverworld?.classList.toggle('hidden', !inInterior);

      if (zoneChanged) {
        this._renderZoneTab(zoneInfo);
      }
    }

    if (this.isOpen && this.activeTab === 'map' && (posChanged || zoneChanged)) {
      this.drawWorldMap();
    }
  }

  syncSettings(settings, noclip = false) {
    if (!settings) return;

    const setSeg = (container, value) => {
      if (!container || value === undefined) return;
      for (const btn of container.querySelectorAll('.seg-btn')) {
        btn.classList.toggle('active', btn.dataset.value === value);
      }
    };

    setSeg(this.elCtrlVisualStyle, settings.visualStyle);
    setSeg(this.elCtrlTod, settings.timeOfDay);
    setSeg(this.elCtrlSeason, settings.season);
    setSeg(this.elCtrlCamera, settings.cameraMode);

    if (this.elCtrlZoom && typeof settings.cameraZoom === 'number') {
      this.elCtrlZoom.value = String(settings.cameraZoom);
      if (this.elCtrlZoomVal) {
        this.elCtrlZoomVal.textContent = `${settings.cameraZoom.toFixed(2)}x`;
      }
    }

    if (this.elOptCharacters3D && settings.characters3D !== undefined) {
      this.elOptCharacters3D.checked = Boolean(settings.characters3D);
    }
    if (this.elOptBloom && settings.enableBloom !== undefined) {
      this.elOptBloom.checked = Boolean(settings.enableBloom);
    }
    if (this.elOptTiltShift && settings.enableTiltShift !== undefined) {
      this.elOptTiltShift.checked = Boolean(settings.enableTiltShift);
    }
    if (this.elOptBuildings && settings.showBuildings !== undefined) {
      this.elOptBuildings.checked = Boolean(settings.showBuildings);
    }
    if (this.elOptShadows && settings.enableShadows !== undefined) {
      this.elOptShadows.checked = Boolean(settings.enableShadows);
    }
    if (this.elOptWater && settings.animatedWater !== undefined) {
      this.elOptWater.checked = Boolean(settings.animatedWater);
    }
    if (this.elOptFog && settings.enableFog !== undefined) {
      this.elOptFog.checked = Boolean(settings.enableFog);
    }
    if (this.elOptCollisions && settings.showCollisionOverlay !== undefined) {
      this.elOptCollisions.checked = Boolean(settings.showCollisionOverlay);
    }
    if (this.elOptNoclip) {
      this.elOptNoclip.checked = Boolean(noclip);
    }
  }

  setTeamData(sampleData) {
    if (!this.elTeamGrid) return;
    const list = Array.isArray(sampleData)
      ? sampleData
      : sampleData?.party || sampleData?.team || sampleData?.pokemon || [];

    if (this.elTeamCount) {
      this.elTeamCount.textContent = `${list.length} / 6`;
    }

    if (!list.length) {
      this.elTeamGrid.innerHTML = '<div class="empty-state">No hay Pokémon de muestra disponibles.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const mon of list) {
      const id = mon.species_id ?? mon.id ?? mon.national_id ?? 1;
      const name = mon.name || mon.species_name || `Pokémon #${id}`;
      const level = mon.level ?? 5;
      const maxHp = mon.max_hp ?? mon.stats?.hp ?? mon.hp ?? 20;
      const curHp = mon.current_hp ?? mon.cur_hp ?? mon.hp ?? maxHp;
      const hpPct = Math.max(0, Math.min(100, Math.round((curHp / Math.max(1, maxHp)) * 100)));
      const spriteUrl = mon.sprite_url || mon.sprite || `/api/sprites/${id}/image.png`;
      const types = Array.isArray(mon.types)
        ? mon.types
        : [mon.type1, mon.type2].filter(Boolean);

      const card = document.createElement('div');
      card.className = 'pokemon-card';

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
          <div class="hp-bar-wrap">
            <div class="hp-bar-track">
              <div class="hp-bar-fill" style="width:${hpPct}%"></div>
            </div>
            <div class="hp-text mono">
              <span>PS</span>
              <span>${curHp} / ${maxHp}</span>
            </div>
          </div>
        </div>
      `;
      frag.appendChild(card);
    }

    this.elTeamGrid.innerHTML = '';
    this.elTeamGrid.appendChild(frag);
  }

  _renderZoneTab(zoneInfo) {
    if (!zoneInfo) return;

    const warps = zoneInfo.warps || [];
    const npcs = zoneInfo.npcs || [];
    const buildings = zoneInfo.buildings || [];

    if (this.elZoneMetaGrid) {
      const kvs = [
        { k: 'Zona', v: zoneInfo.locationName || 'Desconocida' },
        { k: 'Chunk', v: zoneInfo.chunkId !== null && zoneInfo.chunkId !== undefined ? `#${zoneInfo.chunkId}` : 'N/A' },
        { k: 'Matriz', v: `Matrix ${zoneInfo.matrixId ?? 0}` },
        { k: 'Celda', v: `(${zoneInfo.mx ?? 0}, ${zoneInfo.my ?? 0})` },
        { k: 'Header ID', v: zoneInfo.headerId !== null && zoneInfo.headerId !== undefined ? `#${zoneInfo.headerId}` : 'N/A' },
        { k: 'Edificios 3D', v: `${buildings.length}` },
        { k: 'Warps', v: `${warps.length}` },
        { k: 'NPCs', v: `${npcs.length}` },
      ];
      this.elZoneMetaGrid.innerHTML = kvs
        .map(
          (item) => `
          <div class="meta-kv">
            <div class="meta-k">${escapeHtml(item.k)}</div>
            <div class="meta-v mono" title="${escapeHtml(item.v)}">${escapeHtml(item.v)}</div>
          </div>`
        )
        .join('');
    }

    // Warps list
    if (this.elWarpsCount) this.elWarpsCount.textContent = String(warps.length);
    if (this.elWarpsList) {
      if (!warps.length) {
        this.elWarpsList.innerHTML = '<div class="empty-state">No hay warps registrados en esta zona.</div>';
      } else {
        const frag = document.createDocumentFragment();
        warps.forEach((w, idx) => {
          const destHeader = w.dest_header_id ?? w.dest_header ?? w.dest_map ?? w.target_header;
          const destZone = destHeader !== undefined && destHeader !== null ? this.zonesByHeader.get(destHeader) : null;
          const destName =
            w.dest_location_name ||
            w.dest_name ||
            destZone?.location_name ||
            destZone?.name ||
            (destHeader !== undefined ? `Zona #${destHeader}` : `Warp #${idx + 1}`);
          const wx = w.local_x ?? w.x ?? w.tile_x ?? '?';
          const wy = w.local_y ?? w.y ?? w.z ?? w.tile_y ?? '?';
          const destMat = w.dest_matrix_id ?? destZone?.matrix_id ?? '?';

          const row = document.createElement('div');
          row.className = 'entity-row';
          row.innerHTML = `
            <div class="entity-main">
              <span class="entity-title">${escapeHtml(destName)}</span>
              <span class="entity-sub mono">Tile (${wx}, ${wy}) · M${destMat} · H#${destHeader ?? '?'}</span>
            </div>
            <button type="button" class="warp-enter-btn">Entrar</button>
          `;
          row.querySelector('.warp-enter-btn')?.addEventListener('click', () => {
            this.callbacks.onWarp?.(w);
          });
          frag.appendChild(row);
        });
        this.elWarpsList.innerHTML = '';
        this.elWarpsList.appendChild(frag);
      }
    }

    // NPCs list
    if (this.elNpcsCount) this.elNpcsCount.textContent = String(npcs.length);
    if (this.elNpcsList) {
      if (!npcs.length) {
        this.elNpcsList.innerHTML = '<div class="empty-state">No hay NPCs registrados en esta zona.</div>';
      } else {
        const frag = document.createDocumentFragment();
        npcs.forEach((npc, idx) => {
          const nx = npc.local_x ?? npc.x ?? npc.tile_x ?? '?';
          const ny = npc.local_y ?? npc.y ?? npc.z ?? npc.tile_y ?? '?';
          const spriteId = npc.sprite_id ?? npc.overworld_id ?? npc.gfx_id ?? '?';
          const facing = npc.facing ?? npc.direction ?? 'south';

          const row = document.createElement('div');
          row.className = 'entity-row';
          row.innerHTML = `
            <div class="entity-main">
              <span class="entity-title">NPC #${npc.id ?? idx + 1} · Sprite ${escapeHtml(spriteId)}</span>
              <span class="entity-sub mono">Tile (${nx}, ${ny}) · Dir: ${escapeHtml(facing)}</span>
            </div>
          `;
          frag.appendChild(row);
        });
        this.elNpcsList.innerHTML = '';
        this.elNpcsList.appendChild(frag);
      }
    }
  }

  drawWorldMap() {
    if (!this.mapCtx || !this.elMapCanvas) return;
    const ctx = this.mapCtx;
    const cs = this.cellSize;
    const w = this.elMapCanvas.width;
    const h = this.elMapCanvas.height;

    // Background water/ocean
    ctx.fillStyle = '#091526';
    ctx.fillRect(0, 0, w, h);

    const previews = this.worldData?.chunk_previews || {};

    for (let y = 0; y < this.matrixHeight; y++) {
      for (let x = 0; x < this.matrixWidth; x++) {
        const cell = this._getCellInfo(x, y);
        const px = x * cs;
        const py = y * cs;

        if (!cell) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.02)';
          ctx.fillRect(px + 1, py + 1, cs - 2, cs - 2);
          continue;
        }

        // Render 8x8 64-char chunk_preview string (from core/maps.py) if available
        const preview = previews[String(cell.chunkId)] ?? previews[cell.chunkId];
        if (typeof preview === 'string' && preview.length === 64) {
          const sub = cs / 8;
          for (let sy = 0; sy < 8; sy++) {
            for (let sx = 0; sx < 8; sx++) {
              const ch = preview[sy * 8 + sx];
              ctx.fillStyle = PREVIEW_CHAR_COLORS[ch] || '#1b2b34';
              ctx.fillRect(px + sx * sub, py + sy * sub, Math.ceil(sub), Math.ceil(sub));
            }
          }
        } else {
          const lname = normalizeStr(cell.name);
          let fill = '#1e5b4c';
          if (lname.includes('ciudad') || lname.includes('pueblo') || lname.includes('city') || lname.includes('town')) {
            fill = '#b45309';
          } else if (lname.includes('ruta') || lname.includes('route')) {
            fill = '#15803d';
          } else if (lname.includes('puente') || lname.includes('bridge')) {
            fill = '#0369a1';
          } else if (lname.includes('cueva') || lname.includes('monte') || lname.includes('torre')) {
            fill = '#6d28d9';
          }
          ctx.fillStyle = fill;
          ctx.fillRect(px + 1, py + 1, cs - 2, cs - 2);
        }

        // Subtle cell border
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 0.5;
        ctx.strokeRect(px + 0.5, py + 0.5, cs - 1, cs - 1);
      }
    }

    // Draw region labels (for towns/cities & multi-cell landmarks)
    const labels = this.worldData?.region_labels || [];
    if (labels.length) {
      ctx.font = '600 8.5px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const lbl of labels) {
        const name = lbl.location_name || lbl.name || lbl.label;
        if (!name) continue;
        // Prioritize cities/towns/important landmarks so map stays clean and legible
        const cat = normalizeStr(lbl.category || '');
        const lname = normalizeStr(name);
        const isMajor =
          cat === 'town' ||
          cat === 'city' ||
          lname.includes('pueblo') ||
          lname.includes('ciudad') ||
          lname.includes('puente') ||
          (lbl.cell_count ?? 1) >= 4;
        if (!isMajor) continue;
        const lx = ((lbl.cx ?? lbl.x ?? lbl.mx ?? 0) + 0.5) * cs;
        const ly = ((lbl.cy ?? lbl.y ?? lbl.my ?? 0) + 0.5) * cs;
        const shortName = name.replace(/^Ciudad\s+/i, '').replace(/^Pueblo\s+/i, '');
        const tw = ctx.measureText(shortName).width + 6;
        ctx.fillStyle = 'rgba(6, 10, 20, 0.78)';
        ctx.fillRect(lx - tw / 2, ly - 5.5, tw, 11);
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(shortName, lx, ly);
      }
    }

    // Hover highlight
    if (this.hoverCell) {
      const hx = this.hoverCell.mx * cs;
      const hy = this.hoverCell.my * cs;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(hx + 1, hy + 1, cs - 2, cs - 2);
    }

    // Player live marker (on Matrix 0)
    if ((this.playerState.matrixId ?? 0) === 0) {
      const fracX = (this.playerState.tileX ?? 16) / 32;
      const fracY = (this.playerState.tileY ?? 16) / 32;
      const px = (this.playerState.mx + fracX) * cs;
      const py = (this.playerState.my + fracY) * cs;

      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  _eventToMatrixCell(e) {
    const rect = this.elMapCanvas.getBoundingClientRect();
    const scaleX = this.elMapCanvas.width / rect.width;
    const scaleY = this.elMapCanvas.height / rect.height;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;
    const mx = Math.floor(cx / this.cellSize);
    const my = Math.floor(cy / this.cellSize);
    return { mx, my };
  }

  _onMapMouseMove(e) {
    const { mx, my } = this._eventToMatrixCell(e);
    const cell = this._getCellInfo(mx, my);
    this.hoverCell = cell;

    if (cell && this.elMapTooltip) {
      this.elMapTooltip.textContent = `${cell.name} · (${mx}, ${my}) · Chunk #${cell.chunkId}`;
      this.elMapTooltip.classList.remove('hidden');
      const wrapRect = this.elMapCanvas.parentElement.getBoundingClientRect();
      const left = Math.min(wrapRect.width - 190, Math.max(8, e.clientX - wrapRect.left + 12));
      const top = Math.max(8, e.clientY - wrapRect.top - 28);
      this.elMapTooltip.style.left = `${left}px`;
      this.elMapTooltip.style.top = `${top}px`;
    } else {
      this.elMapTooltip?.classList.add('hidden');
    }

    this.drawWorldMap();
  }

  _onMapClick(e) {
    const { mx, my } = this._eventToMatrixCell(e);
    const cell = this._getCellInfo(mx, my);
    if (!cell) return;
    this.callbacks.onFastTravel?.({
      matrixId: 0,
      mx: cell.mx,
      my: cell.my,
      chunkId: cell.chunkId,
      headerId: cell.headerId,
      name: cell.name,
    });
  }
}
