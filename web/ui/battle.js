/**
 * PokéForge Runner — Interactive Turn-Based Wild Battle System (Gen 5)
 * Uses real ROM species, stats, types, moves, catch rates, and sprites.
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

// Gen 5 17-type effectiveness chart (keys normalized without accents)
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

export class BattleUI {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.isActive = false;
    this.busy = false;
    this.submenu = 'root'; // 'root' | 'moves' | 'bag' | 'party'
    this.turn = 0;
    this.lastLog = '';

    this.party = [];
    this.activePartyIndex = 0;
    this.enemy = null;
    this.potions = 5;
    this.pokeballs = 10;

    this._cacheElements();
    this._bindEvents();
  }

  _cacheElements() {
    this.elOverlay = document.getElementById('battle-overlay');
    this.elZoneLabel = document.getElementById('battle-zone-label');

    // Enemy
    this.elEnemyName = document.getElementById('battle-enemy-name');
    this.elEnemyLevel = document.getElementById('battle-enemy-level');
    this.elEnemyTypes = document.getElementById('battle-enemy-types');
    this.elEnemyHpFill = document.getElementById('battle-enemy-hp-fill');
    this.elEnemyHpText = document.getElementById('battle-enemy-hp-text');
    this.elEnemySprite = document.getElementById('battle-enemy-sprite');
    this.elPokeballAnim = document.getElementById('battle-pokeball-anim');

    // Player
    this.elPlayerName = document.getElementById('battle-player-name');
    this.elPlayerLevel = document.getElementById('battle-player-level');
    this.elPlayerTypes = document.getElementById('battle-player-types');
    this.elPlayerHpFill = document.getElementById('battle-player-hp-fill');
    this.elPlayerHpText = document.getElementById('battle-player-hp-text');
    this.elPlayerSprite = document.getElementById('battle-player-sprite');

    // Dialogue & Menus
    this.elLogText = document.getElementById('battle-log-text');
    this.elMenuRoot = document.getElementById('battle-menu-root');
    this.elMenuMoves = document.getElementById('battle-menu-moves');
    this.elMenuBag = document.getElementById('battle-menu-bag');
    this.elMenuParty = document.getElementById('battle-menu-party');

    this.elMovesGrid = document.getElementById('battle-moves-grid');
    this.elPartyGrid = document.getElementById('battle-party-grid');
    this.elBallsCount = document.getElementById('battle-balls-count');
    this.elPotionsCount = document.getElementById('battle-potions-count');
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

    for (const backBtn of document.querySelectorAll('.battle-back-btn')) {
      backBtn.addEventListener('click', () => {
        if (!this.busy) this._setSubmenu('root');
      });
    }
  }

  setParty(partyList) {
    if (!Array.isArray(partyList)) return;
    this.party = partyList.map((m) => ({
      ...m,
      hp: m.hp ?? m.max_hp ?? m.stats?.hp ?? 20,
      max_hp: m.max_hp ?? m.stats?.hp ?? 20,
      moves: (m.moves || []).map((mv) => ({ ...mv })),
    }));
    const healthyIdx = this.party.findIndex((p) => (p.hp ?? 0) > 0);
    this.activePartyIndex = healthyIdx >= 0 ? healthyIdx : 0;
  }

  get activePlayer() {
    return this.party[this.activePartyIndex] || this.party[0] || null;
  }

  start(wildData) {
    if (!wildData) return;
    // Ensure at least one healthy Pokémon (auto-heal party if all fainted)
    if (!this.party.length) return;
    let healthyIdx = this.party.findIndex((p) => (p.hp ?? 0) > 0);
    if (healthyIdx < 0) {
      for (const p of this.party) p.hp = p.max_hp;
      healthyIdx = 0;
    }
    this.activePartyIndex = healthyIdx;

    this.enemy = {
      ...wildData,
      hp: wildData.hp ?? wildData.max_hp ?? 20,
      max_hp: wildData.max_hp ?? 20,
      moves: (wildData.moves || []).map((mv) => ({ ...mv })),
    };

    this.isActive = true;
    this.busy = false;
    this.turn = 1;

    if (this.elZoneLabel) {
      this.elZoneLabel.textContent = wildData.zone_name || 'Teselia';
    }
    this.elPokeballAnim?.classList.add('hidden');
    this.elEnemySprite?.classList.remove('captured');

    this._renderEnemy();
    this._renderPlayer();
    this._renderMoves();
    this._renderParty();
    this._renderBag();
    this._setSubmenu('root');
    this._setLog(`¡Un ${this.enemy.name} salvaje (Nv. ${this.enemy.level}) apareció!`);

    this.elOverlay?.classList.remove('hidden');
  }

  close(result = { outcome: 'ended' }) {
    this.isActive = false;
    this.busy = false;
    this.elOverlay?.classList.add('hidden');
    this.callbacks.onBattleEnd?.(result);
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

  _renderTypeBadges(container, types) {
    if (!container) return;
    const list = Array.isArray(types) ? types : [];
    container.innerHTML = list
      .map((t) => {
        const label = typeof t === 'string' ? t : t?.name || '';
        const color = TYPE_COLORS[normType(label)] || '#475569';
        return `<span class="type-badge" style="background:${color}">${escapeHtml(label)}</span>`;
      })
      .join('');
  }

  _renderEnemy() {
    const e = this.enemy;
    if (!e) return;
    if (this.elEnemyName) this.elEnemyName.textContent = e.name;
    if (this.elEnemyLevel) this.elEnemyLevel.textContent = `Nv. ${e.level}`;
    this._renderTypeBadges(this.elEnemyTypes, e.types);

    const pct = Math.max(0, Math.min(100, Math.round((e.hp / Math.max(1, e.max_hp)) * 100)));
    if (this.elEnemyHpFill) {
      this.elEnemyHpFill.style.width = `${pct}%`;
      this.elEnemyHpFill.className = `battle-hp-fill ${hpColorClass(pct)}`;
    }
    if (this.elEnemyHpText) {
      this.elEnemyHpText.textContent = `${e.hp} / ${e.max_hp}`;
    }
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
    this._renderTypeBadges(this.elPlayerTypes, p.types);

    const pct = Math.max(0, Math.min(100, Math.round((p.hp / Math.max(1, p.max_hp)) * 100)));
    if (this.elPlayerHpFill) {
      this.elPlayerHpFill.style.width = `${pct}%`;
      this.elPlayerHpFill.className = `battle-hp-fill ${hpColorClass(pct)}`;
    }
    if (this.elPlayerHpText) {
      this.elPlayerHpText.textContent = `${p.hp} / ${p.max_hp}`;
    }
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

  _calcDamage(attacker, defender, move) {
    const power = move.power || 0;
    if (power <= 0) {
      return { damage: 0, effectiveness: 1, crit: false, missed: false };
    }
    const acc = move.accuracy || 100;
    if (acc < 100 && Math.random() * 100 > acc) {
      return { damage: 0, effectiveness: 1, crit: false, missed: true };
    }

    const cat = String(move.category_name || move.category || '').toLowerCase();
    const isSpecial = cat.includes('esp') || cat === 'special';
    const atk = isSpecial ? (attacker.stats?.spa ?? 15) : (attacker.stats?.atk ?? 15);
    const def = isSpecial ? (defender.stats?.spd ?? 15) : (defender.stats?.def_ ?? defender.stats?.def ?? 15);

    const level = attacker.level ?? 5;
    let dmg = Math.floor(((2 * level / 5 + 2) * power * (atk / Math.max(1, def))) / 50) + 2;

    // STAB
    const moveType = normType(move.type_name);
    const atkTypes = (attacker.types || []).map(normType);
    if (atkTypes.includes(moveType)) {
      dmg *= 1.5;
    }

    // Gen 5 Type Effectiveness
    let effectiveness = 1;
    const chartRow = TYPE_CHART[moveType] || {};
    for (const dt of (defender.types || [])) {
      const mult = chartRow[normType(dt)];
      if (mult !== undefined) effectiveness *= mult;
    }
    dmg *= effectiveness;

    // Critical (6.25% chance -> 2x in Gen 5)
    const crit = Math.random() < 0.0625;
    if (crit) dmg *= 2;

    // Random factor 0.85..1.00
    dmg *= 0.85 + Math.random() * 0.15;

    const finalDmg = effectiveness === 0 ? 0 : Math.max(1, Math.floor(dmg));
    return { damage: finalDmg, effectiveness, crit, missed: false };
  }

  async _shakeSprite(el) {
    if (!el) return;
    el.classList.remove('hit-shake');
    void el.offsetWidth;
    el.classList.add('hit-shake');
    await sleep(320);
    el.classList.remove('hit-shake');
  }

  async _enemyTurn() {
    if (!this.isActive || !this.enemy || this.enemy.hp <= 0) return;
    const p = this.activePlayer;
    if (!p || p.hp <= 0) return;

    const moves = this.enemy.moves?.length ? this.enemy.moves : [{ name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100 }];
    const mv = moves[Math.floor(Math.random() * moves.length)];
    const res = this._calcDamage(this.enemy, p, mv);

    if (res.missed) {
      this._setLog(`¡El ${this.enemy.name} salvaje usó ${mv.name}, pero falló!`);
      await sleep(750);
      return;
    }

    if (res.damage > 0) {
      p.hp = Math.max(0, p.hp - res.damage);
      this._renderPlayer();
      this._renderParty();
      let msg = `¡${this.enemy.name} salvaje usó ${mv.name}!`;
      if (res.effectiveness > 1) msg += ' ¡Es muy eficaz!';
      else if (res.effectiveness > 0 && res.effectiveness < 1) msg += ' No es muy eficaz...';
      if (res.crit) msg += ' ¡Golpe crítico!';
      this._setLog(msg);
      await this._shakeSprite(this.elPlayerSprite);
    } else {
      this._setLog(`¡${this.enemy.name} salvaje usó ${mv.name}!`);
      await sleep(600);
    }

    if (p.hp <= 0) {
      this._setLog(`¡${p.name} se debilitó!`);
      await sleep(800);
      const nextIdx = this.party.findIndex((m) => m.hp > 0);
      if (nextIdx >= 0) {
        this.activePartyIndex = nextIdx;
        this._renderPlayer();
        this._renderMoves();
        this._renderParty();
        this._setLog(`¡Adelante, ${this.activePlayer.name}!`);
        await sleep(650);
      } else {
        this._setLog('¡No te quedan Pokémon! Volviendo al Centro más cercano...');
        await sleep(1000);
        this.close({ outcome: 'blackout' });
      }
    }
  }

  async useMove(moveIndex) {
    if (!this.isActive || this.busy || !this.enemy) return;
    const p = this.activePlayer;
    const move = p?.moves?.[moveIndex];
    if (!move || (move.pp ?? 1) <= 0) return;

    this.busy = true;
    this._setSubmenu('root');
    if (typeof move.pp === 'number' && move.pp > 0) move.pp--;
    this._renderMoves();

    const res = this._calcDamage(p, this.enemy, move);
    if (res.missed) {
      this._setLog(`¡${p.name} usó ${move.name}, pero falló!`);
      await sleep(750);
    } else if (res.damage > 0) {
      this.enemy.hp = Math.max(0, this.enemy.hp - res.damage);
      this._renderEnemy();
      let msg = `¡${p.name} usó ${move.name}!`;
      if (res.effectiveness === 0) msg += ` No afecta a ${this.enemy.name}...`;
      else if (res.effectiveness > 1) msg += ' ¡Es muy eficaz!';
      else if (res.effectiveness < 1) msg += ' No es muy eficaz...';
      if (res.crit) msg += ' ¡Golpe crítico!';
      this._setLog(msg);
      await this._shakeSprite(this.elEnemySprite);
    } else {
      this._setLog(`¡${p.name} usó ${move.name}!`);
      await sleep(600);
    }

    if (this.enemy.hp <= 0) {
      this._setLog(`¡${this.enemy.name} salvaje se debilitó! (+${this.enemy.base_exp ?? 45} Exp.)`);
      await sleep(950);
      this.close({ outcome: 'win', enemy: this.enemy });
      return;
    }

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async throwBall() {
    if (!this.isActive || this.busy || !this.enemy) return;
    if (this.pokeballs <= 0) {
      this._setLog('¡No te quedan Poké Balls!');
      return;
    }

    this.busy = true;
    this._setSubmenu('root');
    this.pokeballs--;
    this._renderBag();

    this._setLog(`¡Has lanzado una Poké Ball!`);
    this.elEnemySprite?.classList.add('captured');
    this.elPokeballAnim?.classList.remove('hidden');
    await sleep(950);

    // Gen 5 catch formula
    const maxHp = Math.max(1, this.enemy.max_hp);
    const curHp = Math.max(1, this.enemy.hp);
    const rate = Math.max(3, this.enemy.catch_rate ?? 120);
    const a = ((3 * maxHp - 2 * curHp) * rate) / (3 * maxHp);
    const prob = Math.min(0.98, Math.max(0.18, a / 255));
    const caught = Math.random() < prob;

    if (caught) {
      this._setLog(`¡Ya está! ¡${this.enemy.name} salvaje ha sido atrapado!`);
      if (this.party.length < 6) {
        this.party.push({
          ...this.enemy,
          slot: this.party.length + 1,
        });
      }
      await sleep(1050);
      this.close({ outcome: 'caught', enemy: this.enemy });
      return;
    }

    this.elPokeballAnim?.classList.add('hidden');
    this.elEnemySprite?.classList.remove('captured');
    this._setLog(`¡Oh, no! ¡${this.enemy.name} salvaje se escapó de la Poké Ball!`);
    await sleep(750);

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async usePotion() {
    if (!this.isActive || this.busy) return;
    const p = this.activePlayer;
    if (!p || this.potions <= 0) return;
    if (p.hp >= p.max_hp) {
      this._setLog(`¡Los PS de ${p.name} ya están al máximo!`);
      return;
    }

    this.busy = true;
    this._setSubmenu('root');
    this.potions--;
    this._renderBag();

    p.hp = Math.min(p.max_hp, p.hp + 20);
    this._renderPlayer();
    this._renderParty();
    this._setLog(`¡Usaste Poción! ${p.name} recuperó PS.`);
    await sleep(750);

    await this._enemyTurn();
    if (this.isActive) {
      this.turn++;
      this.busy = false;
    }
  }

  async switchPokemon(idx) {
    if (!this.isActive || this.busy) return;
    const next = this.party[idx];
    if (!next || next.hp <= 0 || idx === this.activePartyIndex) return;

    this.busy = true;
    this._setSubmenu('root');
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
    this.busy = true;
    this._setSubmenu('root');
    this._setLog('¡Escapaste sin problemas!');
    await sleep(550);
    this.close({ outcome: 'ran' });
  }

  getState() {
    return {
      active: this.isActive,
      busy: this.busy,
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
    };
  }
}
