/**
 * PokéForge Runner — Playable Pokémon White Story Progression & Save Manager
 * Handles starters, party stats/EXP/level-ups, bag, Pokédex, money, chapters,
 * Spanish dialogue resolution from a/0/5/7 ScriptsStore, and localStorage persistence.
 * Zero external dependencies, zero Unicode emojis.
 */

export const SAVE_STORAGE_KEY = 'pokeforge_bw_save_v1';

// The first unfinished scene owns the objective and is the only one allowed to advance.
const OPENING = [
  { flag: 'receivedStarter', objective: 'Abre la caja de regalo en tu habitación y elige tu Pokémon inicial.' },
  { flag: 'beatBel2F', objective: 'Combate con Bel en tu habitación.' },
  { flag: 'beatCheren2F', objective: 'Combate con Cheren antes de bajar las escaleras.', chapter: 1 },
  { flag: 'talkedMom1F', objective: 'Baja a la planta baja y habla con Mamá.' },
  { flag: 'gotPokedex', objective: 'Visita el laboratorio de Pueblo Arcilla y habla con la Prof.ª Encina.', chapter: 2 },
  { flag: 'hasTownMap', objective: 'Sal del laboratorio y reúnete con Mamá antes de ir a la Ruta 1.' },
  { flag: 'didCatchLesson', objective: 'Aprende a capturar Pokémon con la Prof.ª Encina en la Ruta 1.' },
  { flag: 'visitedTerracota', objective: 'Sigue la Ruta 1 hasta Pueblo Terracota.', chapter: 3 },
  { flag: 'healedTerracota', objective: 'Visita el Centro Pokémon de Pueblo Terracota y pide a la enfermera que cure a tu equipo.' },
  { flag: 'beatNTerracota', objective: 'Acércate al Equipo Plasma en la plaza de Pueblo Terracota y combate con N.', chapter: 4 },
  { flag: 'gotRunningShoes', objective: 'Ve a la Ruta 2 para reunirte con Mamá.' },
  { flag: 'beatBelRuta2', objective: 'Sigue la Ruta 2 y combate con Bel antes de entrar en Ciudad Gres.' },
  { flag: 'reachedGres', objective: 'Entra en Ciudad Gres.' },
];

const TRAINER_SCENES = {
  beatBel2F: {
    trainer: 'Bel', spriteId: 134, zone: 'Pueblo Arcilla', biome: 'indoor', prize: 500,
    pages: [{ speaker: 'Bel', text: '¡Yo también tengo un Pokémon! ¡Vamos a estrenarnos en un combate!' }],
  },
  beatCheren2F: {
    trainer: 'Cheren', spriteId: 7, zone: 'Pueblo Arcilla', biome: 'indoor', prize: 500,
    pages: [{ speaker: 'Cheren', text: 'Ya he curado a los Pokémon. Ahora me toca a mí. ¿Preparado?' }],
  },
  beatNTerracota: {
    trainer: 'N', spriteId: 103, zone: 'Pueblo Terracota', biome: 'town', prize: 700,
    pages: [
      { speaker: 'Ghechis', text: 'Me llamo Ghechis. Ghechis, del Equipo Plasma. Hoy me gustaría hablarles a todos ustedes sobre la liberación de los Pokémon.' },
      { speaker: 'N', text: 'Tu Pokémon... ¡acaba de hablar! Me llamo N. Quiero volver a oír la voz de tu Pokémon. ¡Combatamos!' },
    ],
  },
  beatBelRuta2: {
    trainer: 'Bel', spriteId: 134, zone: 'Ruta 2', biome: 'grass', prize: 700,
    pages: [{ speaker: 'Bel', text: '¡Venga, vamos a echar un combate! ¡Verás como el nuevo Pokémon que he capturado se ha hecho más fuerte!' }],
  },
};

function inZone(zone, headerId, ...chunks) {
  return zone?.headerId != null ? zone.headerId === headerId : chunks.includes(zone?.chunkId);
}

function atTrigger(zone, scriptId) {
  return zone.triggers?.some((t) => t.script_id === scriptId &&
    (t.matrix_x == null || (t.matrix_x === zone.mx && t.matrix_y === zone.my)) &&
    zone.tileX >= t.local_x && zone.tileX < t.local_x + t.width &&
    zone.tileY >= t.local_y && zone.tileY < t.local_y + t.height);
}

const REAL_SPEAKERS = [
  'Bel',
  'Cheren',
  'Mamá',
  'Prof.ª Encina',
  'Prof. Encina',
  'Carrasco Encina',
  'Encina',
  'N',
  'Ghechis',
  'Enfermera Joy',
  'Millo',
  'Zeo',
  'Maíz',
  'Aloe',
  'Camus',
  'Camila',
  'Yakón',
  'Gerania',
  'Junco',
  'Lirio',
  'Iris',
  'Mirto',
  'Equipo Plasma',
  'Recluta Plasma',
];

const STARTER_TEMPLATES = {
  snivy: {
    species_id: 495,
    name: 'Snivy',
    level: 5,
    hp: 20,
    max_hp: 20,
    exp: 0,
    next_exp: 125,
    types: ['Planta'],
    nature: 'Miedosa',
    item: 'Ninguno',
    gender: 'male',
    catch_rate: 45,
    base_exp: 62,
    stats: { hp: 20, atk: 10, def: 11, spa: 10, spd: 11, spe: 12 },
    sprite_front_url: '/api/sprites/495/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/495/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 50, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Malicioso', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
    ],
  },
  tepig: {
    species_id: 498,
    name: 'Tepig',
    level: 5,
    hp: 22,
    max_hp: 22,
    exp: 0,
    next_exp: 125,
    types: ['Fuego'],
    nature: 'Audaz',
    item: 'Ninguno',
    gender: 'male',
    catch_rate: 45,
    base_exp: 62,
    stats: { hp: 22, atk: 12, def: 10, spa: 10, spd: 10, spe: 10 },
    sprite_front_url: '/api/sprites/498/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/498/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 50, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Látigo', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
    ],
  },
  oshawott: {
    species_id: 501,
    name: 'Oshawott',
    level: 5,
    hp: 21,
    max_hp: 21,
    exp: 0,
    next_exp: 125,
    types: ['Agua'],
    nature: 'Rara',
    item: 'Ninguno',
    gender: 'male',
    catch_rate: 45,
    base_exp: 62,
    stats: { hp: 21, atk: 11, def: 10, spa: 12, spd: 10, spe: 10 },
    sprite_front_url: '/api/sprites/501/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/501/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 50, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Látigo', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
    ],
  },
};

const NATURES = ['Audaz', 'Miedosa', 'Rara', 'Firme', 'Modesta', 'Alegre', 'Serena', 'Activa', 'Dócil', 'Cauta'];

const LEVEL_SEVEN_MOVES = {
  495: { name: 'Látigo Cepa', type_name: 'Planta', category_name: 'Físico', power: 35, pp: 15 },
  498: { name: 'Ascuas', type_name: 'Fuego', category_name: 'Especial', power: 40, pp: 25 },
  501: { name: 'Pistola Agua', type_name: 'Agua', category_name: 'Especial', power: 40, pp: 25 },
};

function growOneLevel(mon) {
  mon.level++;
  mon.next_exp = expForNextLevel(mon.level);
  const hpGain = 2 + (mon.level % 2);
  mon.max_hp += hpGain;
  mon.hp = Math.min(mon.max_hp, mon.hp + hpGain);
  if (mon.stats) {
    mon.stats.hp = mon.max_hp;
    mon.stats.atk += 2;
    if (mon.stats.def_ != null) mon.stats.def_++;
    else mon.stats.def++;
    mon.stats.spa += 2;
    mon.stats.spd++;
    mon.stats.spe += 2;
  }
  const learned = LEVEL_SEVEN_MOVES[mon.species_id];
  if (mon.level === 7 && learned && mon.moves.length < 4 && !mon.moves.some((m) => m.name === learned.name)) {
    mon.moves.push({ ...learned, max_pp: learned.pp, accuracy: 100 });
  }
}

function cloneMon(mon) {
  return {
    ...mon,
    types: Array.isArray(mon.types) ? [...mon.types] : ['Normal'],
    stats: { ...(mon.stats || { hp: mon.max_hp || 20, atk: 12, def: 12, spa: 12, spd: 12, spe: 12 }) },
    moves: (mon.moves || []).map((mv) => ({
      ...mv,
      pp: mv.pp ?? mv.max_pp ?? 25,
      max_pp: mv.max_pp ?? mv.pp ?? 25,
    })),
  };
}

function normStr(str) {
  return String(str ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function cleanScriptLine(raw) {
  return String(raw ?? '')
    .replace(/\{CMD:[^}]+\}/g, '')
    .replace(/[\f\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function expForNextLevel(level) {
  const lv = Math.max(1, level | 0);
  return Math.max(35, lv * lv * 5);
}

export function normalizePokemon(raw, index = 0) {
  if (!raw) return cloneMon(STARTER_TEMPLATES.tepig);
  const id = raw.species_id ?? raw.id ?? raw.national_id ?? 498;
  const level = raw.level ?? 5;
  const maxHp = raw.max_hp ?? raw.stats?.hp ?? raw.hp ?? 20;
  const curHp = raw.hp ?? raw.current_hp ?? raw.cur_hp ?? maxHp;
  const types = Array.isArray(raw.types) && raw.types.length
    ? raw.types.map((t) => (typeof t === 'string' ? t : t?.name || 'Normal'))
    : [raw.type1, raw.type2].filter(Boolean);
  const moves = Array.isArray(raw.moves) && raw.moves.length
    ? raw.moves.map((mv) => ({
        ...mv,
        name: mv.name || 'Placaje',
        type_name: mv.type_name || mv.type || 'Normal',
        category_name: mv.category_name || mv.category || 'Físico',
        power: mv.power ?? 40,
        accuracy: mv.accuracy ?? 100,
        pp: mv.pp ?? mv.max_pp ?? 30,
        max_pp: mv.max_pp ?? mv.pp ?? 30,
      }))
    : [
        { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 50, accuracy: 100, pp: 35, max_pp: 35 },
      ];

  return {
    species_id: id,
    name: raw.name || raw.species_name || `Pokémon #${id}`,
    level,
    hp: Math.max(0, Math.min(maxHp, curHp)),
    max_hp: maxHp,
    exp: raw.exp ?? 0,
    next_exp: raw.next_exp ?? expForNextLevel(level),
    types: types.length ? types : ['Normal'],
    nature: raw.nature || NATURES[(id + index) % NATURES.length],
    item: raw.item || 'Ninguno',
    gender: raw.gender || (id % 3 === 0 ? 'female' : 'male'),
    catch_rate: raw.catch_rate ?? 120,
    base_exp: raw.base_exp ?? 55,
    stats: {
      hp: raw.stats?.hp ?? maxHp,
      atk: raw.stats?.atk ?? 12,
      def: raw.stats?.def ?? raw.stats?.def_ ?? 11,
      spa: raw.stats?.spa ?? 12,
      spd: raw.stats?.spd ?? 11,
      spe: raw.stats?.spe ?? 11,
    },
    sprite_front_url: raw.sprite_front_url || `/api/sprites/${id}/image.png?view=front&scale=3`,
    sprite_back_url: raw.sprite_back_url || `/api/sprites/${id}/image.png?view=back&scale=3`,
    moves,
  };
}

/**
 * Extract an explicit real character name prefix from raw ROM text if present.
 * Never invents generic labels like "Habitante de Teselia" or "#9".
 */
export function parseRealSpeaker(rawText) {
  const text = cleanScriptLine(rawText);
  if (!text) return { speaker: null, text: '' };
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 24) {
    const candidate = text.slice(0, colonIdx).trim();
    const normCand = normStr(candidate);
    const match = REAL_SPEAKERS.find((s) => normStr(s) === normCand);
    if (match) {
      return {
        speaker: match,
        text: text.slice(colonIdx + 1).trim(),
      };
    }
  }
  return { speaker: null, text };
}

export class StoryManager {
  constructor() {
    this.state = this._createDefaultState();
    this.loadedFromSave = false;
    this._listeners = new Set();
    this.load();
  }

  _createDefaultState() {
    return {
      version: 2,
      playerName: 'Lucho',
      money: 0,
      badges: 0,
      playTimeSeconds: 0,
      chapter: 0,
      starterChosen: null,
      flags: {
        ...Object.fromEntries(OPENING.map(({ flag }) => [flag, false])),
        hasRunningShoes: false,
        hasPokedex: false,
      },
      bag: {
        pokeball: 0,
        potion: 0,
        superPotion: 0,
        pokedex: false,
        runningShoes: false,
        townMap: false,
        videomisor: false,
      },
      party: [],
      pokedex: {},
      savedPosition: null,
      lastSavedAt: null,
    };
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) {
      try {
        fn(this.state);
      } catch (_) {
        // Ignore subscriber error
      }
    }
  }

  getState() {
    return this.state;
  }

  getParty() {
    return this.state.party;
  }

  get nextEvent() {
    return OPENING.find(({ flag }) => !this.state.flags[flag])?.flag;
  }

  getObjective() {
    return OPENING.find(({ flag }) => !this.state.flags[flag])?.objective || 'Explora Ciudad Gres.';
  }

  getProgress() {
    return OPENING.map(({ flag, objective }) => ({ label: objective, done: this.state.flags[flag] }));
  }

  _syncProgress() {
    const { flags, bag } = this.state;
    flags.hasPokedex = bag.pokedex = flags.gotPokedex;
    flags.hasRunningShoes = bag.runningShoes = flags.gotRunningShoes;
    bag.townMap = flags.hasTownMap;
    bag.videomisor = flags.talkedMom1F;
    this.state.chapter = 0;
    for (const step of OPENING) {
      if (!flags[step.flag]) break;
      if (step.chapter) this.state.chapter = step.chapter;
    }
  }

  _complete(flag) {
    this.state.flags[flag] = true;
    this._syncProgress();
    this.save();
    this._emit();
  }

  getClockString(seasonLabel = 'Primavera') {
    const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const now = new Date();
    const day = days[now.getDay()];
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `${day} ${hh}:${mm} · ${seasonLabel}`;
  }

  tickPlayTime(dtSeconds) {
    if (dtSeconds > 0 && dtSeconds < 5) {
      this.state.playTimeSeconds += dtSeconds;
    }
  }

  formatPlayTime() {
    const total = Math.floor(this.state.playTimeSeconds || 0);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  registerPokedex(mon, caught = false) {
    if (!mon || !mon.species_id) return;
    const prev = this.state.pokedex[mon.species_id];
    this.state.pokedex[mon.species_id] = {
      species_id: mon.species_id,
      name: mon.name || prev?.name || `Pokémon #${mon.species_id}`,
      types: Array.isArray(mon.types) && mon.types.length ? [...mon.types] : prev?.types || ['Normal'],
      caught: Boolean(prev?.caught || caught),
    };
  }

  getPokedexCounts() {
    const entries = Object.values(this.state.pokedex || {});
    const seen = entries.length;
    const caught = entries.filter((e) => e.caught).length;
    return { seen, caught, entries: entries.sort((a, b) => a.species_id - b.species_id) };
  }

  chooseStarter(starterKey) {
    const key = normStr(starterKey);
    if (this.nextEvent !== 'receivedStarter' || !Object.hasOwn(STARTER_TEMPLATES, key)) return null;
    const chosen = cloneMon(STARTER_TEMPLATES[key]);
    this.state.party = [chosen, ...this.state.party.slice(0, 5)];
    this.state.starterChosen = key;
    this.registerPokedex(chosen, true);
    this._complete('receivedStarter');
    return chosen;
  }

  trainerChallenge(battleId) {
    const scene = TRAINER_SCENES[battleId];
    if (!scene || this.nextEvent !== battleId) return null;
    return { context: 'trainer_challenge', battleId, pages: scene.pages };
  }

  getTrainerEncounter(battleId) {
    const scene = TRAINER_SCENES[battleId];
    if (!scene || this.nextEvent !== battleId) return null;
    const party = [];
    if (battleId === 'beatNTerracota') {
      party.push(normalizePokemon({
        species_id: 509, name: 'Purrloin', level: 7, types: ['Siniestro'], base_exp: 56,
        stats: { hp: 23, atk: 13, def: 11, spa: 13, spd: 11, spe: 15 },
        moves: [
          { name: 'Arañazo', power: 40, pp: 35 },
          { name: 'Gruñido', category_name: 'Estado', power: 0, pp: 40 },
        ],
      }));
    } else {
      const weak = { snivy: 'oshawott', tepig: 'snivy', oshawott: 'tepig' };
      const strong = { snivy: 'tepig', tepig: 'oshawott', oshawott: 'snivy' };
      const matchup = battleId === 'beatCheren2F' ? strong : weak;
      const rival = cloneMon(STARTER_TEMPLATES[matchup[this.state.starterChosen]]);
      if (battleId === 'beatBelRuta2') {
        party.push(normalizePokemon({
          species_id: 506, name: 'Lillipup', level: 6, types: ['Normal'], base_exp: 55,
          stats: { hp: 22, atk: 13, def: 11, spa: 8, spd: 11, spe: 12 },
          moves: [
            { name: 'Placaje', power: 50, pp: 35 },
            { name: 'Malicioso', category_name: 'Estado', power: 0, pp: 30 },
          ],
        }));
        while (rival.level < 7) growOneLevel(rival);
      }
      party.push(rival);
    }
    return {
      battle_id: battleId, is_trainer: true, trainer_name: scene.trainer, trainer_sprite_id: scene.spriteId,
      zone_name: scene.zone, biome: scene.biome, prize_money: scene.prize, party,
    };
  }

  markTrainerDefeated(battleId) {
    if (!TRAINER_SCENES[battleId] || this.nextEvent !== battleId) return null;
    const bedroom = battleId === 'beatBel2F' || battleId === 'beatCheren2F';
    if (bedroom) this.healParty();
    this._complete(battleId);
    if (battleId === 'beatBel2F') return this.trainerChallenge('beatCheren2F');
    if (battleId === 'beatCheren2F') return {
      pages: [{ speaker: 'Cheren', text: '¡Qué combate! Ya he curado a tu equipo. Bajemos a pedirle perdón a tu madre por el ruido.' }],
    };
    return null;
  }

  markHealedAtCenter(zone) {
    this.healParty();
    if (zone?.headerId === 398 && this.nextEvent === 'healedTerracota') {
      this._complete('healedTerracota');
    } else {
      this.save();
    }
  }

  setParty(partyList) {
    if (!Array.isArray(partyList) || !partyList.length) return;
    this.state.party = partyList.slice(0, 6).map((m, idx) => normalizePokemon(m, idx));
    for (const m of this.state.party) {
      this.registerPokedex(m, true);
    }
    this._emit();
  }

  swapPartyLead(index) {
    if (index <= 0 || index >= this.state.party.length) return false;
    const tmp = this.state.party[0];
    this.state.party[0] = this.state.party[index];
    this.state.party[index] = tmp;
    this.save();
    this._emit();
    return true;
  }

  healParty() {
    for (const mon of this.state.party) {
      mon.hp = mon.max_hp;
      for (const mv of mon.moves || []) {
        mv.pp = mv.max_pp ?? mv.pp ?? 25;
      }
    }
    this._emit();
  }

  useItemOnParty(itemKey, partyIndex = 0) {
    const mon = this.state.party[partyIndex];
    if (!mon) return { ok: false, message: 'No hay Pokémon en esa ranura.' };
    if (itemKey === 'potion') {
      if ((this.state.bag.potion || 0) <= 0) return { ok: false, message: 'No te quedan Pociones.' };
      if (mon.hp >= mon.max_hp) return { ok: false, message: `${mon.name} ya tiene los PS al máximo.` };
      this.state.bag.potion--;
      mon.hp = Math.min(mon.max_hp, mon.hp + 20);
      this.save();
      this._emit();
      return { ok: true, message: `${mon.name} recuperó 20 PS con una Poción.` };
    }
    if (itemKey === 'superPotion') {
      if ((this.state.bag.superPotion || 0) <= 0) return { ok: false, message: 'No te quedan Superpociones.' };
      if (mon.hp >= mon.max_hp) return { ok: false, message: `${mon.name} ya tiene los PS al máximo.` };
      this.state.bag.superPotion--;
      mon.hp = Math.min(mon.max_hp, mon.hp + 50);
      this.save();
      this._emit();
      return { ok: true, message: `${mon.name} recuperó 50 PS con una Superpoción.` };
    }
    return { ok: false, message: 'Este objeto no se puede usar aquí.' };
  }

  awardExp(partyIndex, amount) {
    const mon = this.state.party[partyIndex] || this.state.party[0];
    if (!mon || amount <= 0) return { gainedExp: 0, leveledUp: false, newLevel: mon?.level ?? 5 };

    const gained = Math.max(12, Math.floor(amount));
    mon.exp = (mon.exp || 0) + gained;
    mon.next_exp = mon.next_exp || expForNextLevel(mon.level);

    let leveledUp = false;
    while (mon.exp >= mon.next_exp && mon.level < 100) {
      mon.exp -= mon.next_exp;
      growOneLevel(mon);
      leveledUp = true;
    }

    this._emit();
    return { gainedExp: gained, leveledUp, newLevel: mon.level };
  }

  getStepBlock(fromChunk, toChunk, tileX, tileY) {
    const f = this.state.flags;
    const bedroomExit = (toChunk === 505 && tileY === 2 && (tileX === 8 || tileX === 9)) ||
      (fromChunk === 505 && toChunk === 504);
    if (bedroomExit && !(f.receivedStarter && f.beatBel2F && f.beatCheren2F)) {
      return this.trainerChallenge(this.nextEvent) || { pages: [{ speaker: 'Cheren', text: this.getObjective() }] };
    }
    if (fromChunk === 0 && [1, 2, 3, 4].includes(toChunk) && !f.hasTownMap) {
      return { pages: [{ speaker: 'Cheren', text: this.getObjective() }] };
    }
    const leavingTown = fromChunk === 5 && (toChunk === 514 || [6, 7, 8].includes(toChunk));
    const enteringRoute2 = fromChunk === 514 && toChunk === 6;
    if ((leavingTown || enteringRoute2) && !f.beatNTerracota) {
      return { pages: [{ text: this.getObjective() }] };
    }
    if ([6, 7, 8].includes(fromChunk) && [9, 10, 11].includes(toChunk) && !f.beatBelRuta2) {
      return this.trainerChallenge('beatBelRuta2') || { pages: [{ text: this.getObjective() }] };
    }
    return null;
  }

  _giveTownMap() {
    this._complete('hasTownMap');
    return { pages: [{ speaker: 'Mamá', text: '¡Así que vais a completar la Pokédex! Quiero que llevéis estos Mapas. Toma, este es el tuyo. ¡Buen viaje!' }] };
  }

  onEnterZone(zone) {
    if (!zone) return null;
    const next = this.nextEvent;
    if (inZone(zone, 391, 505) && (next === 'beatBel2F' || next === 'beatCheren2F')) {
      return this.trainerChallenge(next);
    }
    if (next === 'hasTownMap' && inZone(zone, 389, 0)) return this._giveTownMap();
    if (next === 'didCatchLesson' && inZone(zone, 317, 3, 4)) {
      this.state.bag.pokeball += 5;
      this.state.bag.potion += 5;
      this._complete(next);
      return { pages: [
        { speaker: 'Prof.ª Encina', text: '¡Lo primero de todo es hacer disminuir los PS del Pokémon! Un Pokémon lleno de energía es muy difícil de capturar. Después, lánzale una Poké Ball.' },
        { speaker: 'Prof.ª Encina', text: '¡Aquí tenéis vuestras primeras Poké Balls! Toma 5 Poké Balls y 5 Pociones. Os estaré esperando en Pueblo Terracota, al final de este camino.' },
      ] };
    }
    if (next === 'visitedTerracota' && inZone(zone, 397, 5)) {
      this._complete(next);
      return { pages: [{ speaker: 'Prof.ª Encina', text: '¡Ven conmigo al Centro Pokémon! La enfermera se encargará de que tus Pokémon se recuperen.' }] };
    }
    if (next === 'gotRunningShoes' && inZone(zone, 319, 6, 7, 8)) {
      this._complete(next);
      return { pages: [
        { text: '¡El Videomisor está sonando!' },
        { speaker: 'Mamá', text: '¡Por fin te pillo! Aquí tienes otro regalito de tu madre. ¡Son unas Deportivas! Mantén pulsado Shift para correr. ¡Disfruta del viaje!' },
      ] };
    }
    if (next === 'reachedGres' && inZone(zone, 6, 9, 10, 11)) this._complete(next);
    return null;
  }

  onStep(zone) {
    const entry = this.onEnterZone(zone);
    if (entry || !zone) return entry;
    if (inZone(zone, 397, 5) && atTrigger(zone, 10)) return this.trainerChallenge('beatNTerracota');
    if (inZone(zone, 319, 6, 7, 8) && atTrigger(zone, 2)) return this.trainerChallenge('beatBelRuta2');
    return null;
  }

  resolveInteraction({ npc, text, zoneInfo }) {
    const sprite = npc?.spriteId;
    const script = npc?.scriptId;
    const next = this.nextEvent;
    if (inZone(zoneInfo, 391, 505)) {
      if (next === 'receivedStarter' && sprite === 208 && script === 9) {
        return {
          context: 'choose_starter',
          pages: [{ speaker: 'Bel', text: 'Los Pokémon han llegado a tu casa. ¡Tú debes elegir primero!' }],
          choices: [
            { label: 'Snivy (Planta)', value: 'starter_snivy' },
            { label: 'Tepig (Fuego)', value: 'starter_tepig' },
            { label: 'Oshawott (Agua)', value: 'starter_oshawott' },
          ],
        };
      }
      if (sprite === 134 && script === 8 && next === 'beatBel2F') return this.trainerChallenge(next);
      if (sprite === 7 && script === 7 && next === 'beatCheren2F') return this.trainerChallenge(next);
    }
    if (inZone(zoneInfo, 390, 504) && sprite === 147 && script === 2 && this.state.flags.beatCheren2F) {
      this.healParty();
      if (next === 'hasTownMap') return this._giveTownMap();
      if (next === 'talkedMom1F') {
        this.state.money += 3000;
        this._complete(next);
        return { pages: [
          { speaker: 'Mamá', text: '¡Tu Pokémon se ha recuperado! Si vas a salir, que no se te olvide el Videomisor. Toma también $3000 para el viaje.' },
          { speaker: 'Mamá', text: 'Tú también vas a darle las gracias a la Prof.ª Encina, ¿verdad? Ve con cuidado.' },
        ] };
      }
      this.save();
      return { pages: [{ speaker: 'Mamá', text: 'Descansad un poco. ¡Tu equipo ya está recuperado!' }] };
    }
    if (next === 'hasTownMap' && inZone(zoneInfo, 389, 0) && sprite === 147) return this._giveTownMap();
    if (next === 'gotPokedex' && inZone(zoneInfo, 396, 506) && sprite === 105 && script === 2) {
      this._complete(next);
      return { pages: [
        { speaker: 'Prof.ª Encina', text: '¡La Pokédex! Todos los Pokémon con los que os hayáis encontrado se quedarán registrados en la Pokédex automáticamente.' },
        { speaker: 'Prof.ª Encina', text: 'Lleva esta Pokédex contigo. ¡Nos vemos en la Ruta 1!' },
      ] };
    }
    if ((zoneInfo?.chunkId === 489 || zoneInfo?.matrixId === 13 || zoneInfo?.headerId === 398) && sprite === 78 && script === 2100) {
      return {
        context: 'poke_center', zoneInfo,
        pages: [{ speaker: 'Enfermera Joy', text: '¡Bienvenido al Centro Pokémon! ¿Quieres que cure a tus Pokémon?' }],
        choices: [{ label: 'Sí, curar equipo', value: 'heal_yes' }, { label: 'No, gracias', value: 'heal_no' }],
      };
    }
    if (inZone(zoneInfo, 397, 5) && [98, 99, 100, 103].includes(sprite) && script === 2000) {
      if (next === 'beatNTerracota') return this.trainerChallenge(next);
      if (sprite === 103 && this.state.flags.beatNTerracota) {
        return { pages: [{ speaker: 'N', text: 'Pude escuchar lo que siente tu Pokémon... Seguiré buscando mi propia verdad.' }] };
      }
    }
    const pages = (npc?.dialogues || []).map(parseRealSpeaker).filter((page) => page.text);
    if (!pages.length) pages.push(parseRealSpeaker(text || '¡Buena suerte en tu viaje por Teselia!'));
    return { context: 'npc', pages };
  }

  save(position = null) {
    if (position) {
      this.state.savedPosition = { ...position };
    }
    this.state.lastSavedAt = Date.now();
    try {
      localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(this.state));
      return true;
    } catch (_) {
      return false;
    }
  }

  load() {
    try {
      const raw = localStorage.getItem(SAVE_STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return false;

      const def = this._createDefaultState();
      this.state = {
        ...def,
        ...parsed,
        flags: { ...def.flags, ...(parsed.flags || {}) },
        bag: { ...def.bag, ...(parsed.bag || {}) },
        party: Array.isArray(parsed.party)
          ? parsed.party.slice(0, 6).map((m, idx) => normalizePokemon(m, idx))
          : def.party,
        pokedex: parsed.pokedex && typeof parsed.pokedex === 'object' ? parsed.pokedex : def.pokedex,
      };
      if ((parsed.version ?? 1) < 2) {
        // V1 awarded the lesson supplies in the lab and could advance chapter just by walking.
        const old = parsed.flags || {};
        const starter = Object.hasOwn(STARTER_TEMPLATES, parsed.starterChosen) && this.state.party.length > 0;
        const leftBedroom = starter && Boolean(old.talkedMom || old.visitedLab);
        const lab = leftBedroom && Boolean(old.visitedLab);
        this.state.flags = {
          ...def.flags,
          receivedStarter: starter,
          beatBel2F: starter && (Boolean(old.beatBel) || leftBedroom),
          beatCheren2F: leftBedroom,
          talkedMom1F: leftBedroom,
          gotPokedex: lab,
          hasTownMap: lab,
          didCatchLesson: lab,
          visitedTerracota: lab && Boolean(old.healedAtCenter || old.beatN),
          healedTerracota: lab && Boolean(old.healedAtCenter),
          beatNTerracota: lab && Boolean(old.beatN),
        };
        if (!starter && !this.state.party.length) {
          this.state.money = 0;
          this.state.bag = { ...def.bag };
        }
      }
      this.state.version = def.version;
      this._syncProgress();
      if (parsed.version !== def.version) this.save();
      this.loadedFromSave = true;
      this._emit();
      return true;
    } catch (_) {
      return false;
    }
  }

  reset() {
    try {
      localStorage.removeItem(SAVE_STORAGE_KEY);
    } catch (_) {
      // ignore
    }
    this.state = this._createDefaultState();
    this.loadedFromSave = false;
    this._emit();
  }
}
