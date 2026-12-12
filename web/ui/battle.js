/**
 * PokéForge Runner — PokeMMO-Style Animated Turn-Based Battle System (Gen 5)
 * Uses real ROM species, stats, types, moves, catch rates, and sprites.
 * Supports Wild Battles, Trainer Battles, EXP & Level Ups, and Biome Arenas.
 * Zero external dependencies, zero Unicode emojis.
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

const TYPE_CHART = {
  normal: { roca: 0.5, fantasma: 0, acero: 0.5 },
  fuego: { fuego: 0.5, agua: 0.5, planta: 2, hielo: 2, bicho: 2, roca: 0.5, dragon: 0.5, acero: 2 },
  agua: { fuego: 2, agua: 0.5, planta: 0.5, tierra: 2, roca: 2, dragon: 0.5 },
  planta: { fuego: 0.5, agua: 2, planta: 0.5, veneno: 0.5, tierra: 2, volador: 0.5, bicho: 0.5, roca: 2, dragon: 0.5, acero: 0.5 },
  electrico: { agua: 2, planta: 0.5, electrico: 0.5, tierra: 0, volador: 2, dragon: 0.5 },
  hielo: { fuego: 0.5, agua: 0.5, planta: 2, hielo: 0.5, tierra: 2, volador: 2, dragon: 2, acero: 0.5 },
  lucha: { normal: 2, hielo: 2, veneno: 0.5, volador: 0.5, psiquico: 0.5, bicho: 0.5, roca: 2, fantasma: 0, siniestro: 2, acero: 2 },
  veneno: { planta: 2, veneno: 0.5, tierra: 0.5, roca: 0.5, fantasma: 0.5, acero: 0 },
  tierra: { fuego: 2, planta: 0.5, electrico: 2, veneno: 2, volador: 0, bicho: 0.5, roca: 2, acero: 2 },
  volador: { planta: 2, electrico: 0.5, lucha: 2, bicho: 2, roca: 0.5, acero: 0.5 },
  psiquico: { lucha: 2, veneno: 2, psiquico: 0.5, siniestro: 0, acero: 0.5 },
  bicho: { fuego: 0.5, planta: 2, lucha: 0.5, veneno: 0.5, volador: 0.5, psiquico: 2, fantasma: 0.5, siniestro: 2, acero: 0.5 },
  roca: { fuego: 2, hielo: 2, lucha: 0.5, tierra: 0.5, volador: 2, bicho: 2, acero: 0.5 },
  fantasma: { normal: 0, psiquico: 2, fantasma: 2, siniestro: 0.5, acero: 0.5 },
  dragon: { dragon: 2, acero: 0.5 },
  siniestro: { lucha: 0.5, psiquico: 2, fantasma: 2, siniestro: 0.5, acero: 0.5 },
  acero: { fuego: 0.5, agua: 0.5, electrico: 0.5, hielo: 2, roca: 2, acero: 0.5 },
};

const TYPE_ALIAS = {
  grass: 'planta',
  fire: 'fuego',
  water: 'agua',
  electric: 'electrico',
  ice: 'hielo',
  fighting: 'lucha',
  poison: 'veneno',
  ground: 'tierra',
  flying: 'volador',
  psychic: 'psiquico',
  bug: 'bicho',
  rock: 'roca',
  ghost: 'fantasma',
  dark: 'siniestro',
  steel: 'acero',
};

const GENDER_SVG = {
  male: '<svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="14" r="5"></circle><path d="M19 5l-5.4 5.4"></path><path d="M15 5h4v4"></path></svg>',
  female: '<svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="5"></circle><path d="M12 14v7"></path><path d="M9 18h6"></path></svg>',
};

const STAT_LABELS = {
  atk: 'el Ataque', def_: 'la Defensa', spa: 'el Ataque Especial', spd: 'la Defensa Especial', spe: 'la Velocidad',
};

// Starter templates and older saves can contain just the move name.
const OPENING_STAT_MOVES = [
  { id: 39, names: ['látigo', 'tail whip'], stat: 'def_', stages: -1 },
  { id: 43, names: ['malicioso', 'leer'], stat: 'def_', stages: -1 },
  { id: 45, names: ['gruñido', 'growl'], stat: 'atk', stages: -1 },
  { id: 111, names: ['rizo defensa', 'defense curl'], stat: 'def_', stages: 1 },
];

function normType(t) {
  const s = String(t ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  return TYPE_ALIAS[s] || s;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function hpColorClass(pct) {
  if (pct <= 20) return 'hp-low';
  if (pct <= 50) return 'hp-mid';
  return 'hp-high';
}

function resolveBiome(wildData) {
  if (wildData?.biome) return wildData.biome;
  const zn = String(wildData?.zone_name || '').toLowerCase();
  if (zn.includes('cueva') || zn.includes('monte') || zn.includes('victoria')) return 'cave';
  if (zn.includes('casa') || zn.includes('lab') || zn.includes('centro') || zn.includes('gimnasio')) return 'indoor';
  if (zn.includes('mar') || zn.includes('bahia') || zn.includes('puente') || zn.includes('playa')) return 'water';
  return 'grass';
}

export class BattleUI {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.story = callbacks.story || null;
    this.isActive = false;
    this.busy = false;
    this.submenu = 'root';
    this.turn = 0;
    this.lastLog = '';

    this.party = [];
    this.activePartyIndex = 0;
    this.enemy = null;
    this.enemyParty = [];
    this.statStages = new WeakMap();
    this.isTrainerBattle = false;
    this.trainerName = '';
    this.potions = 0;
    this.superPotions = 0;
    this.pokeballs = 0;

    this._cacheElements();
    this._bindEvents();
  }

  _cacheElements() {
    this.elOverlay = document.getElementById('battle-overlay');
    this.elZoneLabel = document.getElementById('battle-zone-label');

    // Enemy
    this.elEnemyName = document.getElementById('battle-enemy-name');
    this.elEnemyGender = document.getElementById('battle-enemy-gender');
    this.elEnemyLevel = document.getElementById('battle-enemy-level');
    this.elEnemyHpFill = document.getElementById('battle-enemy-hp-fill');
    this.elEnemyHpText = document.getElementById('battle-enemy-hp-text');
    this.elEnemyDots = document.getElementById('battle-enemy-dots');
    this.elEnemySprite = document.getElementById('battle-enemy-sprite');
    this.elEnemyFx = document.getElementById('battle-enemy-fx');
    this.elPokeballAnim = document.getElementById('battle-pokeball-anim');
    this.elCaptureStars = document.getElementById('battle-capture-stars');

    // Player
    this.elPlayerName = document.getElementById('battle-player-name');
    this.elPlayerGender = document.getElementById('battle-player-gender');
    this.elPlayerLevel = document.getElementById('battle-player-level');
    this.elPlayerHpFill = document.getElementById('battle-player-hp-fill');
    this.elPlayerHpText = document.getElementById('battle-player-hp-text');
    this.elPlayerExpFill = document.getElementById('battle-player-exp-fill');
    this.elPlayerDots = document.getElementById('battle-player-dots');
    this.elPlayerSprite = document.getElementById('battle-player-sprite');
    this.elPlayerFx = document.getElementById('battle-player-fx');

    // Dialogue & Menus
    this.elLogText = document.getElementById('battle-log-text');
    this.elMenuRoot = document.getElementById('battle-menu-root');
    this.elMenuMoves = document.getElementById('battle-menu-moves');
    this.elMenuBag = document.getElementById('battle-menu-bag');
    this.elMenuParty = document.getElementById('battle-menu-party');

    this.elMovesGrid = document.getElementById('battle-moves-grid');
    this.elPartyGrid = document.getElementById('battle-party-grid');
    this.elBagSub = document.getElementById('battle-bag-sub');
    this.elBallsCount = document.getElementById('battle-balls-count');
    this.elPotionsCount = document.getElementById('battle-potions-count');
    this.elSuperPotionsCount = document.getElementById('battle-superpotions-count');
  }

  _bindEvents() {
    document.getElementById('btn-battle-fight')?.addEventListener('click', () => {
      if (!this.busy) this._setSubmenu('moves');
    });
    document.getElementById('btn-battle-bag')?.addEventListener('click', () => {
      if (!this.busy) this._setSubmenu('bag');
    });
    document.getElementById('btn-battle-party')?.addEventListener('click', () => {
      if (!this.busy) this._setSubmenu('party');
    });
    document.getElementById('btn-battle-run')?.addEventListener('click', () => {
      if (!this.busy) this.run();
    });

    document.getElementById('btn-use-pokeball')?.addEventListener('click', () => {
      if (!this.busy) this.throwBall();
    });
    document.getElementById('btn-use-potion')?.addEventListener('click', () => {
      if (!this.busy) this.usePotion();
    });
    document.getElementById('btn-use-superpotion')?.addEventListener('click', () => {
      if (!this.busy) this.useSuperPotion();
    });

    for (const backBtn of document.querySelectorAll('.battle-back-btn')) {
      backBtn.addEventListener('click', () => {
        if (!this.busy) this._setSubmenu('root');
      });
    }
  }

  setStory(story) {
    this.story = story;
    if (story) {
      this._syncFromStory();
    }
  }

  _syncFromStory() {
    if (!this.story) return;
    const st = this.story.getState();
    this.party = st.party || this.party;
    this.pokeballs = st.bag?.pokeball ?? this.pokeballs;
    this.potions = st.bag?.potion ?? this.potions;
    this.superPotions = st.bag?.superPotion ?? this.superPotions;
  }

  _syncBagToStory() {
    if (!this.story) return;
    const bag = this.story.getState().bag;
    if (bag) {
      bag.pokeball = this.pokeballs;
      bag.potion = this.potions;
      bag.superPotion = this.superPotions;
    }
  }

  setParty(partyList) {
    if (!Array.isArray(partyList)) return;
    this.party = partyList;
    const healthyIdx = this.party.findIndex((p) => (p.hp ?? 0) > 0);
    this.activePartyIndex = healthyIdx >= 0 ? healthyIdx : 0;
  }

  get activePlayer() {
    return this.party[this.activePartyIndex] || this.party[0] || null;
  }

  start(wildData) {
    if (!wildData || this.isActive) return;
    this._syncFromStory();
    if (!this.party.length) return;

    let healthyIdx = this.party.findIndex((p) => (p.hp ?? 0) > 0);
    if (healthyIdx < 0) {
      for (const p of this.party) p.hp = p.max_hp;
      healthyIdx = 0;
    }
    this.activePartyIndex = healthyIdx;

    this.isTrainerBattle = Boolean(wildData.is_trainer);
    this.trainerName = wildData.trainer_name || '';

    this.battleId = wildData.battle_id;
    this.prizeMoney = wildData.prize_money || 0;
    this.leveledUp = false;
    this.statStages = new WeakMap();
    const roster = this.isTrainerBattle && Array.isArray(wildData.party) ? wildData.party : [wildData];
    this.enemyParty = roster.slice(0, 6).map((mon) => ({
      ...mon,
      hp: mon.hp ?? mon.max_hp ?? mon.stats?.hp ?? 20,
      max_hp: mon.max_hp ?? mon.stats?.hp ?? mon.hp ?? 20,
      gender: mon.gender || ((mon.species_id ?? 1) % 2 === 0 ? 'female' : 'male'),
      moves: (mon.moves || []).map((mv) => ({ ...mv })),
    }));
    this.enemy = this.enemyParty.find((mon) => mon.hp > 0);
    if (!this.enemy) return;

    this.story?.registerPokedex(this.enemy, false);

    this.isActive = true;
    this.busy = false;
    this.turn = 1;

    if (this.elOverlay) {
      this.elOverlay.dataset.biome = resolveBiome(wildData);
    }
    if (this.elZoneLabel) {
      this.elZoneLabel.textContent = this.isTrainerBattle
        ? `Combate · ${this.trainerName}`
        : wildData.zone_name || 'Teselia';
    }

    this.elPokeballAnim?.classList.add('hidden');
    this.elPokeballAnim?.classList.remove('ball-throw', 'ball-wobble');
    this.elCaptureStars?.classList.add('hidden');
    this.elEnemySprite?.classList.remove('captured');

    this._renderEnemy();
    this._renderPlayer();
    this._renderMoves();
    this._renderParty();
    this._renderBag();
    this._setSubmenu('root');

    if (this.isTrainerBattle) {
      this._setLog(`¡${this.trainerName} te desafía y saca a ${this.enemy.name} (Nv. ${this.enemy.level})!`);
    } else {
      this._setLog(`¡Un ${this.enemy.name} salvaje (Nv. ${this.enemy.level}) apareció!`);
    }

    this.elOverlay?.classList.remove('hidden');
  }

  close(result = { outcome: 'ended' }) {
    if (!this.isActive) return;
    this.isActive = false;
    this.busy = false;
    this._syncBagToStory();
    this.elOverlay?.classList.add('hidden');
    this.callbacks.onBattleEnd?.({ ...result, isTrainer: this.isTrainerBattle, trainerName: this.trainerName, battleId: this.battleId });
  }

  _setSubmenu(mode) {
    this.submenu = mode;
    this.elMenuRoot?.classList.toggle('hidden', mode !== 'root');
    this.elMenuMoves?.classList.toggle('hidden', mode !== 'moves');
    this.elMenuBag?.classList.toggle('hidden', mode !== 'bag');
    this.elMenuParty?.classList.toggle('hidden', mode !== 'party');
  }

  _setLog(text) {
    this.lastLog = text;
    if (this.elLogText) this.elLogText.textContent = text;
  }

  _renderDots(container, count, statuses) {
    if (!container) return;
    let html = '';
    for (let i = 0; i < 6; i++) {
      let cls = 'party-dot';
      if (i < count) {
        cls += statuses[i] ? ' alive' : ' fainted';
      }
      html += `<span class="${cls}"></span>`;
    }
    container.innerHTML = html;
  }

  _renderEnemy() {
    const e = this.enemy;
    if (!e) return;
    if (this.elEnemyName) this.elEnemyName.textContent = e.name;
    if (this.elEnemyLevel) this.elEnemyLevel.textContent = `Nv. ${e.level}`;
    if (this.elEnemyGender) {
      const g = e.gender === 'female' ? 'female' : 'male';
      this.elEnemyGender.className = `battle-gender ${g}`;
      this.elEnemyGender.innerHTML = GENDER_SVG[g];
    }

    const pct = Math.max(0, Math.min(100, Math.round((e.hp / Math.max(1, e.max_hp)) * 100)));
    if (this.elEnemyHpFill) {
      this.elEnemyHpFill.style.width = `${pct}%`;
      this.elEnemyHpFill.className = `battle-hp-fill ${hpColorClass(pct)}`;
    }
    if (this.elEnemyHpText) {
      this.elEnemyHpText.textContent = `${e.hp} / ${e.max_hp}`;
    }
    this._renderDots(this.elEnemyDots, this.enemyParty.length, this.enemyParty.map((mon) => mon.hp > 0));

    if (this.elEnemySprite) {
      const url = e.sprite_front_url || `/api/sprites/${e.species_id}/image.png?view=front&scale=3`;
      if (this.elEnemySprite.getAttribute('src') !== url) {
        this.elEnemySprite.src = url;
      }
      this.elEnemySprite.alt = e.name;
    }
  }

  _renderPlayer() {
    const p = this.activePlayer;
    if (!p) return;
    if (this.elPlayerName) this.elPlayerName.textContent = p.name;
    if (this.elPlayerLevel) this.elPlayerLevel.textContent = `Nv. ${p.level}`;
    if (this.elPlayerGender) {
      const g = p.gender === 'female' ? 'female' : 'male';
      this.elPlayerGender.className = `battle-gender ${g}`;
      this.elPlayerGender.innerHTML = GENDER_SVG[g];
    }

    const pct = Math.max(0, Math.min(100, Math.round((p.hp / Math.max(1, p.max_hp)) * 100)));
    if (this.elPlayerHpFill) {
      this.elPlayerHpFill.style.width = `${pct}%`;
      this.elPlayerHpFill.className = `battle-hp-fill ${hpColorClass(pct)}`;
    }
    if (this.elPlayerHpText) {
      this.elPlayerHpText.textContent = `${p.hp} / ${p.max_hp}`;
    }
    const expPct = Math.max(0, Math.min(100, Math.round(((p.exp || 0) / Math.max(1, p.next_exp || 100)) * 100)));
    if (this.elPlayerExpFill) {
      this.elPlayerExpFill.style.width = `${expPct}%`;
    }

    this._renderDots(
      this.elPlayerDots,
      this.party.length,
      this.party.map((m) => (m.hp ?? 0) > 0)
    );

    if (this.elPlayerSprite) {
      const url = p.sprite_back_url || `/api/sprites/${p.species_id}/image.png?view=back&scale=3`;
      if (this.elPlayerSprite.getAttribute('src') !== url) {
        this.elPlayerSprite.src = url;
      }
      this.elPlayerSprite.alt = p.name;
    }
  }

  _renderMoves() {
    if (!this.elMovesGrid) return;
    const p = this.activePlayer;
    const moves = p?.moves || [];
    this.elMovesGrid.innerHTML = '';

    moves.slice(0, 4).forEach((mv, idx) => {
      const tColor = TYPE_COLORS[normType(mv.type_name)] || '#475569';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'battle-move-btn';
      btn.disabled = (mv.pp ?? 1) <= 0;
      btn.innerHTML = `
        <div class="move-btn-top">
          <span class="move-name">${escapeHtml(mv.name)}</span>
          <span class="type-badge" style="background:${tColor}">${escapeHtml(mv.type_name || 'Normal')}</span>
        </div>
        <div class="move-btn-meta mono">
          <span>${escapeHtml(mv.category_name || 'Físico')} · Pot ${mv.power || '--'}</span>
          <span>PP ${mv.pp ?? 0}/${mv.max_pp ?? mv.pp ?? 0}</span>
        </div>
      `;
      btn.addEventListener('click', () => {
        if (!this.busy) this.useMove(idx);
      });
      this.elMovesGrid.appendChild(btn);
    });
  }

  _renderBag() {
    if (this.elBallsCount) this.elBallsCount.textContent = `x${this.pokeballs}`;
    if (this.elPotionsCount) this.elPotionsCount.textContent = `x${this.potions}`;
    if (this.elSuperPotionsCount) this.elSuperPotionsCount.textContent = `x${this.superPotions}`;
    const total = this.pokeballs + this.potions + this.superPotions;
    if (this.elBagSub) this.elBagSub.textContent = `${total} objetos restantes`;
  }

  _renderParty() {
    if (!this.elPartyGrid) return;
    this.elPartyGrid.innerHTML = '';
    this.party.forEach((mon, idx) => {
      const pct = Math.max(0, Math.min(100, Math.round((mon.hp / Math.max(1, mon.max_hp)) * 100)));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `battle-party-btn${idx === this.activePartyIndex ? ' active' : ''}`;
      btn.disabled = mon.hp <= 0 || idx === this.activePartyIndex;
      btn.innerHTML = `
        <img src="${escapeHtml(mon.sprite_front_url || `/api/sprites/${mon.species_id}/image.png?view=front&scale=2`)}" alt="${escapeHtml(mon.name)}">
        <div class="party-btn-info">
          <div class="party-btn-top">
            <span>${escapeHtml(mon.name)}</span>
            <span class="mono">Nv.${mon.level}</span>
          </div>
          <div class="hp-bar-track"><div class="battle-hp-fill ${hpColorClass(pct)}" style="width:${pct}%"></div></div>
          <span class="mono party-hp-num">${mon.hp}/${mon.max_hp} PS</span>
        </div>
      `;
      btn.addEventListener('click', () => {
        if (!this.busy) this.switchPokemon(idx);
      });
      this.elPartyGrid.appendChild(btn);
    });
  }

  _effectiveStat(mon, stat, minStage = -6, maxStage = 6) {
    const base = mon.stats?.[stat] ?? (stat === 'def_' ? mon.stats?.def : undefined) ?? 15;
    const stage = Math.max(minStage, Math.min(maxStage, this.statStages.get(mon)?.[stat] ?? 0));
    const multiplier = stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage);
    return Math.max(1, Math.floor(base * multiplier));
  }

  _playerMovesFirst(playerMove, enemyMove) {
    const priority = (playerMove.priority ?? 0) - (enemyMove.priority ?? 0);
    if (priority !== 0) return priority > 0;
    const speed = this._effectiveStat(this.activePlayer, 'spe') - this._effectiveStat(this.enemy, 'spe');
    return speed === 0 ? Math.random() < 0.5 : speed > 0;
  }

  _applyStatMove(attacker, defender, move) {
    let changes = move.stat_changes;
    let targetsSelf = [6, 7, 12].includes(move.target);
    if (!changes) {
      const name = (move.name || '').toLowerCase();
      const legacy = OPENING_STAT_MOVES.find((m) => m.id === move.id || m.names.includes(name));
      if (!legacy) return '¡Pero falló!';
      changes = [legacy];
      targetsSelf = legacy.id === 111;
    }
    const target = targetsSelf ? attacker : defender;
    const stages = this.statStages.get(target) || {};
    const messages = [];
    for (const change of changes) {
      const label = STAT_LABELS[change.stat];
      if (!label || !change.stages) continue;
      const before = stages[change.stat] ?? 0;
      const after = Math.max(-6, Math.min(6, before + change.stages));
      stages[change.stat] = after;
      if (after === before) {
        const subject = label[0].toUpperCase() + label.slice(1);
        messages.push(`¡${subject} de ${target.name} no puede ${change.stages > 0 ? 'subir' : 'bajar'} más!`);
      } else {
        const verb = after > before ? 'Subió' : 'Bajó';
        const degree = Math.abs(after - before) > 1 ? ' mucho' : '';
        messages.push(`¡${verb}${degree} ${label} de ${target.name}!`);
      }
    }
    this.statStages.set(target, stages);
    return messages.join(' ') || '¡Pero falló!';
  }

  _calcDamage(attacker, defender, move) {
    const acc = move.accuracy || 100;
    if (acc < 100 && Math.random() * 100 >= acc) {
      return { damage: 0, effectiveness: 1, crit: false, missed: true };
    }
    const power = move.power || 0;
    if (power <= 0) return { damage: 0, effectiveness: 1, crit: false, missed: false };

    const cat = String(move.category_name || move.category || '').toLowerCase();
    const isSpecial = cat.includes('esp') || cat === 'special' || move.category === 2;
    const crit = Math.random() < 0.0625;
    const atk = this._effectiveStat(attacker, isSpecial ? 'spa' : 'atk', crit ? 0 : -6);
    const def = this._effectiveStat(defender, isSpecial ? 'spd' : 'def_', -6, crit ? 0 : 6);

    const levelFactor = Math.floor(2 * (attacker.level ?? 5) / 5) + 2;
    let dmg = Math.floor(levelFactor * power * atk / def / 50) + 2;

    const moveType = normType(move.type_name);
    const atkTypes = (attacker.types || []).map(normType);
    if (atkTypes.includes(moveType)) {
      dmg *= 1.5;
    }

    let effectiveness = 1;
    const chartRow = TYPE_CHART[moveType] || {};
    for (const dt of (defender.types || [])) {
      const mult = chartRow[normType(dt)];
      if (mult !== undefined) effectiveness *= mult;
    }
    dmg *= effectiveness;

    if (crit) dmg *= 2;

    dmg *= 0.85 + Math.random() * 0.15;

    const finalDmg = effectiveness === 0 ? 0 : Math.max(1, Math.floor(dmg));
    return { damage: finalDmg, effectiveness, crit, missed: false };
  }

  async _playAttackChoreography(attackerSide) {
    const atkEl = attackerSide === 'player' ? this.elPlayerSprite : this.elEnemySprite;
    const defEl = attackerSide === 'player' ? this.elEnemySprite : this.elPlayerSprite;
    const fxEl = attackerSide === 'player' ? this.elEnemyFx : this.elPlayerFx;
    const lungeCls = attackerSide === 'player' ? 'attack-lunge-player' : 'attack-lunge-enemy';

    if (atkEl) {
      atkEl.classList.remove('sprite-idle-player', 'sprite-idle-enemy', lungeCls);
      void atkEl.offsetWidth;
      atkEl.classList.add(lungeCls);
    }
    await sleep(160);

    if (fxEl) {
      fxEl.classList.remove('hidden');
      void fxEl.offsetWidth;
    }
    if (defEl) {
      defEl.classList.remove('hit-shake');
      void defEl.offsetWidth;
      defEl.classList.add('hit-shake');
    }

    await sleep(320);

    if (atkEl) {
      atkEl.classList.remove(lungeCls);
      atkEl.classList.add(attackerSide === 'player' ? 'sprite-idle-player' : 'sprite-idle-enemy');
    }
    if (defEl) defEl.classList.remove('hit-shake');
    if (fxEl) fxEl.classList.add('hidden');
  }

  _chooseEnemyMove() {
    const usable = this.enemy.moves.filter((move) => (move.pp ?? 1) > 0);
    return usable[Math.floor(Math.random() * usable.length)] ||
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 50, accuracy: 100 };
  }

  async _executeMove(side, move) {
    const playerAttacks = side === 'player';
    const attacker = playerAttacks ? this.activePlayer : this.enemy;
    const defender = playerAttacks ? this.enemy : this.activePlayer;
    if (typeof move.pp === 'number') move.pp--;
    if (playerAttacks) this._renderMoves();
    const result = this._calcDamage(attacker, defender, move);
    const name = playerAttacks ? attacker.name : `${attacker.name} ${this.isTrainerBattle ? 'rival' : 'salvaje'}`;
    let msg = `¡${name} usó ${move.name}!`;
    if (result.missed) msg += ' ¡Pero falló!';
    else if (!move.power) msg += ' ' + this._applyStatMove(attacker, defender, move);
    else if (result.effectiveness === 0) msg += ` No afecta a ${defender.name}...`;
    else if (result.effectiveness > 1) msg += ' ¡Es muy eficaz!';
    else if (result.effectiveness < 1) msg += ' No es muy eficaz...';
    if (result.crit && result.damage) msg += ' ¡Golpe crítico!';
    this._setLog(msg);
    if (!result.damage) {
      await sleep(750);
      return false;
    }

    await this._playAttackChoreography(side);
    defender.hp = Math.max(0, defender.hp - result.damage);
    if (playerAttacks) this._renderEnemy();
    else {
      this._renderPlayer();
      this._renderParty();
    }
    await sleep(260);
    if (defender.hp > 0) return false;
    if (playerAttacks) await this._enemyFainted();
    else await this._playerFainted();
    return true;
  }

  async _enemyFainted() {
    const p = this.activePlayer;
    const exp = Math.round(((this.enemy.base_exp ?? 55) * (this.enemy.level ?? 5)) / 5);
    const gain = this.story?.awardExp(this.activePartyIndex, exp) || { gainedExp: exp };
    this.leveledUp ||= Boolean(gain.leveledUp);
    this._renderPlayer();
    this._renderParty();
    this._renderMoves();
    let msg = `¡${this.enemy.name} se debilitó! ${p.name} ganó ${gain.gainedExp} Exp.`;
    if (gain.leveledUp) msg += ` ¡Subió al Nv. ${gain.newLevel}!`;
    const next = this.enemyParty.find((mon) => mon.hp > 0);
    if (next) {
      this._setLog(msg);
      await sleep(850);
      this.enemy = next;
      this.story?.registerPokedex(next, false);
      this._renderEnemy();
      this._setLog(`¡${this.trainerName} saca a ${next.name}!`);
      await sleep(650);
      return;
    }
    if (this.isTrainerBattle) {
      msg += ` ¡Venciste a ${this.trainerName}!`;
      if (this.prizeMoney && this.story) {
        this.story.getState().money += this.prizeMoney;
        msg += ` (+$${this.prizeMoney})`;
      }
    }
    this._setLog(msg);
    await sleep(1150);
    this.close({ outcome: 'win', enemy: this.enemy, leveledUp: this.leveledUp });
  }

  async _playerFainted() {
    const p = this.activePlayer;
    this.statStages.delete(p);
    this._setLog(`¡${p.name} se debilitó!`);
    await sleep(800);
    const next = this.party.findIndex((mon) => mon.hp > 0);
    if (next >= 0) {
      this.activePartyIndex = next;
      this._renderPlayer();
      this._renderMoves();
      this._renderParty();
      this._setLog(`¡Adelante, ${this.activePlayer.name}!`);
      await sleep(650);
    } else {
      this._setLog('¡No te quedan Pokémon! Tu equipo va a descansar...');
      await sleep(1000);
      this.story?.healParty();
      this.close({ outcome: 'blackout' });
    }
  }

  async _enemyTurn() {
    await this._executeMove('enemy', this._chooseEnemyMove());
  }

  async useMove(moveIndex) {
    if (!this.isActive || this.busy) return;
    const move = this.activePlayer?.moves?.[moveIndex];
    if (!move || (move.pp ?? 1) <= 0) return;
    this.busy = true;
    this._setSubmenu('root');
    const enemyMove = this._chooseEnemyMove();
    const actions = [['player', move], ['enemy', enemyMove]];
    if (!this._playerMovesFirst(move, enemyMove)) actions.reverse();
    for (const [side, selected] of actions) {
      // A replacement has no queued action, even if the original actor selected a move.
      if (await this._executeMove(side, selected)) break;
    }
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async throwBall() {
    if (!this.isActive || this.busy || !this.enemy) return;
    if (this.isTrainerBattle) {
      this._setLog('¡No puedes atrapar el Pokémon de otro entrenador!');
      return;
    }
    if (this.pokeballs <= 0) {
      this._setLog('¡No te quedan Poké Balls!');
      return;
    }

    this.busy = true;
    this._setSubmenu('root');
    this.pokeballs--;
    this._syncBagToStory();
    this._renderBag();

    this._setLog('¡Has lanzado una Poké Ball!');
    if (this.elPokeballAnim) {
      this.elPokeballAnim.classList.remove('hidden', 'ball-throw', 'ball-wobble');
      void this.elPokeballAnim.offsetWidth;
      this.elPokeballAnim.classList.add('ball-throw');
    }
    await sleep(500);
    this.elEnemySprite?.classList.add('captured');

    if (this.elPokeballAnim) {
      this.elPokeballAnim.classList.remove('ball-throw');
      void this.elPokeballAnim.offsetWidth;
      this.elPokeballAnim.classList.add('ball-wobble');
    }
    await sleep(1400);

    const maxHp = Math.max(1, this.enemy.max_hp);
    const curHp = Math.max(1, this.enemy.hp);
    const rate = Math.max(3, this.enemy.catch_rate ?? 120);
    const a = ((3 * maxHp - 2 * curHp) * rate) / (3 * maxHp);
    const prob = Math.min(0.98, Math.max(0.22, a / 255));
    const caught = Math.random() < prob;

    if (caught) {
      this.elPokeballAnim?.classList.remove('ball-wobble');
      this.elCaptureStars?.classList.remove('hidden');
      this._setLog(`¡Ya está! ¡${this.enemy.name} salvaje ha sido atrapado!`);
      this.story?.registerPokedex(this.enemy, true);
      if (this.party.length < 6) {
        this.party.push({
          ...this.enemy,
          exp: 0,
          next_exp: (this.enemy.level ?? 5) * (this.enemy.level ?? 5) * 5,
          nature: this.enemy.nature || 'Audaz',
          item: 'Ninguno',
        });
      }
      await sleep(1050);
      this.close({ outcome: 'caught', enemy: this.enemy });
      return;
    }

    this.elPokeballAnim?.classList.add('hidden');
    this.elPokeballAnim?.classList.remove('ball-wobble');
    this.elEnemySprite?.classList.remove('captured');
    this._setLog(`¡Oh, no! ¡${this.enemy.name} salvaje se escapó de la Poké Ball!`);
    await sleep(750);

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async _useHealItem(type, amount, label) {
    if (!this.isActive || this.busy) return;
    const p = this.activePlayer;
    const count = type === 'super' ? this.superPotions : this.potions;
    if (!p || count <= 0) {
      this._setLog(`¡No te quedan ${label}s!`);
      return;
    }
    if (p.hp >= p.max_hp) {
      this._setLog(`¡Los PS de ${p.name} ya están al máximo!`);
      return;
    }

    this.busy = true;
    this._setSubmenu('root');
    if (type === 'super') this.superPotions--;
    else this.potions--;
    this._syncBagToStory();
    this._renderBag();

    p.hp = Math.min(p.max_hp, p.hp + amount);
    this._renderPlayer();
    this._renderParty();
    this._setLog(`¡Usaste ${label}! ${p.name} recuperó PS.`);
    await sleep(750);

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async usePotion() {
    return this._useHealItem('normal', 20, 'Poción');
  }

  async useSuperPotion() {
    return this._useHealItem('super', 50, 'Superpoción');
  }

  async switchPokemon(idx) {
    if (!this.isActive || this.busy) return;
    const next = this.party[idx];
    if (!next || next.hp <= 0 || idx === this.activePartyIndex) return;

    this.busy = true;
    this._setSubmenu('root');
    this.statStages.delete(this.activePlayer);
    this.activePartyIndex = idx;
    this._renderPlayer();
    this._renderMoves();
    this._renderParty();
    this._setLog(`¡Adelante, ${next.name}!`);
    await sleep(700);

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async run() {
    if (!this.isActive || this.busy) return;
    if (this.isTrainerBattle) {
      this._setLog('¡No puedes huir de un combate contra un entrenador!');
      return;
    }
    this.busy = true;
    this._setSubmenu('root');
    this._setLog('¡Escapaste sin problemas!');
    await sleep(520);
    this.close({ outcome: 'ran' });
  }

  getState() {
    return {
      active: this.isActive,
      busy: this.busy,
      isTrainerBattle: this.isTrainerBattle,
      trainerName: this.trainerName,
      submenu: this.submenu,
      turn: this.turn,
      lastLog: this.lastLog,
      enemy: this.enemy
        ? {
            species_id: this.enemy.species_id,
            name: this.enemy.name,
            level: this.enemy.level,
            hp: this.enemy.hp,
            max_hp: this.enemy.max_hp,
          }
        : null,
      playerActive: this.activePlayer
        ? {
            species_id: this.activePlayer.species_id,
            name: this.activePlayer.name,
            level: this.activePlayer.level,
            hp: this.activePlayer.hp,
            max_hp: this.activePlayer.max_hp,
          }
        : null,
      partyCount: this.party.length,
      pokeballs: this.pokeballs,
      potions: this.potions,
      superPotions: this.superPotions,
    };
  }
}
