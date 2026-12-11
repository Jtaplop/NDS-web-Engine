/**
 * PokéForge Runner — Playable Pokémon White Story Progression & Save Manager
 * Handles starters, party stats/EXP/level-ups, bag, Pokédex, money, chapters,
 * Spanish dialogue resolution, and localStorage persistence.
 * Zero external dependencies, zero Unicode emojis.
 */

export const SAVE_STORAGE_KEY = 'pokeforge_bw_save_v1';

const REAL_SPEAKERS = [
  'Bel',
  'Cheren',
  'Mamá',
  'Prof.ª Encina',
  'Prof. Encina',
  'Encina',
  'N',
  'Ghechis',
  'Enfermera Joy',
  'Millo',
  'Zeo',
  'Maíz',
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
    stats: { hp: 20, atk: 10, def: 12, spa: 11, spd: 12, spe: 13 },
    sprite_front_url: '/api/sprites/495/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/495/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Malicioso', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
      { name: 'Látigo Cepa', type_name: 'Planta', category_name: 'Físico', power: 45, accuracy: 100, pp: 25, max_pp: 25 },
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
    stats: { hp: 22, atk: 13, def: 10, spa: 11, spd: 10, spe: 10 },
    sprite_front_url: '/api/sprites/498/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/498/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Látigo', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
      { name: 'Ascuas', type_name: 'Fuego', category_name: 'Especial', power: 40, accuracy: 100, pp: 25, max_pp: 25 },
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
    stats: { hp: 21, atk: 11, def: 10, spa: 13, spd: 10, spe: 10 },
    sprite_front_url: '/api/sprites/501/image.png?view=front&scale=3',
    sprite_back_url: '/api/sprites/501/image.png?view=back&scale=3',
    moves: [
      { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100, pp: 35, max_pp: 35 },
      { name: 'Látigo', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 30, max_pp: 30 },
      { name: 'Pistola Agua', type_name: 'Agua', category_name: 'Especial', power: 40, accuracy: 100, pp: 25, max_pp: 25 },
    ],
  },
};

const NATURES = ['Audaz', 'Miedosa', 'Rara', 'Firme', 'Modesta', 'Alegre', 'Serena', 'Activa', 'Dócil', 'Cauta'];

const CHAPTER_OBJECTIVES = [
  'Elige tu Pokémon inicial (Snivy, Tepig u Oshawott) en Pueblo Arcilla.',
  'Habla con Mamá y visita el Laboratorio de la Prof.ª Encina.',
  'Explora la Ruta 1 hacia el norte y atrapa Pokémon salvajes.',
  'Llega a Pueblo Terracota, escucha a N y cura a tu equipo en el Centro Pokémon.',
  'Continúa por la Ruta 2 hacia Ciudad Gres y explora toda Teselia.',
];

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
        name: mv.name || 'Placaje',
        type_name: mv.type_name || mv.type || 'Normal',
        category_name: mv.category_name || mv.category || 'Físico',
        power: mv.power ?? 40,
        accuracy: mv.accuracy ?? 100,
        pp: mv.pp ?? mv.max_pp ?? 30,
        max_pp: mv.max_pp ?? mv.pp ?? 30,
      }))
    : [
        { name: 'Placaje', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100, pp: 35, max_pp: 35 },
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
  const text = String(rawText ?? '').trim();
  if (!text) return { speaker: null, text: '' };
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 22) {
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
    // Start with a ready Lv. 5 Tepig so quick explorers never softlock,
    // while starterChosen remains null so choosing Snivy/Tepig/Oshawott
    // cleanly sets the player's chosen starter!
    const defaultMon = cloneMon(STARTER_TEMPLATES.tepig);
    return {
      version: 1,
      playerName: 'Lucho',
      money: 3000,
      badges: 0,
      playTimeSeconds: 0,
      chapter: 0,
      starterChosen: null,
      flags: {
        receivedStarter: false,
        beatBel: false,
        talkedMom: false,
        visitedLab: false,
        metN: false,
        beatN: false,
        healedAtCenter: false,
      },
      bag: {
        pokeball: 10,
        potion: 5,
        superPotion: 2,
        pokedex: false,
        runningShoes: true,
        townMap: true,
      },
      party: [defaultMon],
      pokedex: {
        [defaultMon.species_id]: {
          species_id: defaultMon.species_id,
          name: defaultMon.name,
          types: [...defaultMon.types],
          caught: true,
        },
      },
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

  getObjective() {
    const ch = Math.max(0, Math.min(CHAPTER_OBJECTIVES.length - 1, this.state.chapter | 0));
    return CHAPTER_OBJECTIVES[ch];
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
    const tpl = STARTER_TEMPLATES[key];
    if (!tpl) return null;

    const chosen = cloneMon(tpl);
    if (!this.state.starterChosen && this.state.party.length <= 1) {
      this.state.party = [chosen];
    } else if (this.state.party.length < 6) {
      this.state.party.unshift(chosen);
    } else {
      this.state.party[0] = chosen;
    }

    this.state.starterChosen = key;
    this.state.flags.receivedStarter = true;
    this.state.chapter = Math.max(this.state.chapter, 1);
    this.registerPokedex(chosen, true);
    this.save();
    this._emit();
    return chosen;
  }

  getBelRivalEncounter() {
    // Bel picks the starter weak to the player's choice
    const weakMap = {
      snivy: 'oshawott',
      tepig: 'snivy',
      oshawott: 'tepig',
    };
    const belKey = weakMap[this.state.starterChosen] || 'snivy';
    const mon = cloneMon(STARTER_TEMPLATES[belKey]);
    return {
      ...mon,
      is_trainer: true,
      trainer_name: 'Bel',
      zone_name: 'Pueblo Arcilla',
      biome: 'indoor',
      prize_money: 500,
    };
  }

  getNTerracotaEncounter() {
    return {
      species_id: 509,
      name: 'Purrloin',
      level: 7,
      hp: 24,
      max_hp: 24,
      types: ['Siniestro'],
      nature: 'Activa',
      gender: 'male',
      catch_rate: 255,
      base_exp: 68,
      stats: { hp: 24, atk: 14, def: 11, spa: 13, spd: 11, spe: 16 },
      sprite_front_url: '/api/sprites/509/image.png?view=front&scale=3',
      sprite_back_url: '/api/sprites/509/image.png?view=back&scale=3',
      moves: [
        { name: 'Arañazo', type_name: 'Normal', category_name: 'Físico', power: 40, accuracy: 100, pp: 35, max_pp: 35 },
        { name: 'Gruñido', type_name: 'Normal', category_name: 'Estado', power: 0, accuracy: 100, pp: 40, max_pp: 40 },
        { name: 'Persecución', type_name: 'Siniestro', category_name: 'Físico', power: 40, accuracy: 100, pp: 20, max_pp: 20 },
      ],
      is_trainer: true,
      trainer_name: 'N',
      zone_name: 'Pueblo Terracota',
      biome: 'grass',
      prize_money: 700,
    };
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
      mon.level += 1;
      mon.next_exp = expForNextLevel(mon.level);
      const hpGain = 2 + (mon.level % 2);
      mon.max_hp += hpGain;
      mon.hp = Math.min(mon.max_hp, mon.hp + hpGain);
      if (mon.stats) {
        mon.stats.hp = mon.max_hp;
        mon.stats.atk += 2;
        mon.stats.def += 1;
        mon.stats.spa += 2;
        mon.stats.spd += 1;
        mon.stats.spe += 2;
      }
      leveledUp = true;
    }

    this._emit();
    return { gainedExp: gained, leveledUp, newLevel: mon.level };
  }

  onEnterZone(zoneInfo) {
    if (!zoneInfo) return;
    const zName = normStr(zoneInfo.locationName || '');
    let changed = false;

    if (zName.includes('ruta 1') && this.state.chapter < 2) {
      this.state.chapter = 2;
      changed = true;
    } else if (zName.includes('terracota') && this.state.chapter < 3) {
      this.state.chapter = 3;
      changed = true;
    } else if ((zName.includes('ruta 2') || zName.includes('gres')) && this.state.chapter < 4) {
      this.state.chapter = 4;
      changed = true;
    }

    if (changed) {
      this.save();
      this._emit();
    }
  }

  /**
   * Build a story-aware dialogue sequence for an NPC interaction.
   * Returns { pages: [{ speaker, text }], choices?: [...], context?: string }
   */
  resolveInteraction({ npc, text, zoneInfo }) {
    const zName = normStr(zoneInfo?.locationName || npc?.zoneName || '');
    const matId = zoneInfo?.matrixId ?? 0;

    // 1. Pokémon Center Nurse Joy healing (including shared Chunk #489 / Matrix #13 interiors)
    const isPokeCenter =
      zName.includes('centro pokemon') ||
      zName.includes('pokemon center') ||
      ((zoneInfo?.chunkId === 489 || matId === 13) && (npc?.spriteId === 78 || !text));
    if (isPokeCenter) {
      return {
        context: 'poke_center',
        pages: [
          {
            speaker: 'Enfermera Joy',
            text: '¡Bienvenido al Centro Pokémon! Podemos restaurar la salud de tu equipo en un instante. ¿Quieres que cure a tus Pokémon?',
          },
        ],
        choices: [
          { label: 'Sí, curar equipo', value: 'heal_yes' },
          { label: 'No, gracias', value: 'heal_no' },
        ],
      };
    }

    // 2. Starter selection in Pueblo Arcilla (or player's house interior)
    if (zName.includes('arcilla') && !this.state.flags.receivedStarter) {
      return {
        context: 'choose_starter',
        pages: [
          {
            speaker: 'Bel',
            text: '¡Por fin llegas! La Prof.ª Encina ha dejado una caja de regalo con tres Pokémon para nosotros.',
          },
          {
            speaker: 'Prof.ª Encina',
            text: 'Aquí tienes tres compañeros de Teselia: Snivy (Planta), Tepig (Fuego) y Oshawott (Agua). ¿Cuál eliges para comenzar tu aventura?',
          },
        ],
        choices: [
          { label: 'Snivy (Planta)', value: 'starter_snivy' },
          { label: 'Tepig (Fuego)', value: 'starter_tepig' },
          { label: 'Oshawott (Agua)', value: 'starter_oshawott' },
        ],
      };
    }

    // 3. Mom / Lab progression inside Pueblo Arcilla interiors
    if (zName.includes('arcilla') && matId !== 0 && !this.state.flags.talkedMom) {
      this.state.flags.talkedMom = true;
      this.state.money = Math.max(this.state.money, 3000);
      this.healParty();
      this.state.chapter = Math.max(this.state.chapter, 1);
      this.save();
      return {
        context: 'mom_heal',
        pages: [
          {
            speaker: 'Mamá',
            text: '¡Qué emoción verte empezar tu viaje por Teselia! He curado a tus Pokémon y guardado $3000 en tu bolsa.',
          },
          {
            speaker: 'Mamá',
            text: 'No olvides pasar por el Laboratorio de la Prof.ª Encina antes de salir hacia la Ruta 1.',
          },
        ],
      };
    }

    if ((zName.includes('laboratorio') || (zName.includes('arcilla') && !this.state.flags.visitedLab && this.state.flags.receivedStarter))) {
      this.state.flags.visitedLab = true;
      this.state.bag.pokedex = true;
      this.state.bag.pokeball = (this.state.bag.pokeball || 0) + 5;
      this.state.bag.potion = (this.state.bag.potion || 0) + 5;
      this.state.chapter = Math.max(this.state.chapter, 2);
      this.save();
      this._emit();
      return {
        context: 'lab_gift',
        pages: [
          {
            speaker: 'Prof.ª Encina',
            text: '¡Qué gran vínculo tienes ya con tu Pokémon! Te entrego la Pokédex de Teselia, 5 Poké Balls y 5 Pociones.',
          },
          {
            speaker: 'Prof.ª Encina',
            text: 'Sal hacia el norte por la Ruta 1 para encontrar Pokémon salvajes y llegar a Pueblo Terracota.',
          },
        ],
      };
    }

    // 4. Pueblo Terracota — N & Equipo Plasma story encounter
    if (zName.includes('terracota') && !this.state.flags.beatN) {
      this.state.flags.metN = true;
      this.state.chapter = Math.max(this.state.chapter, 3);
      this.save();
      return {
        context: 'terracota_n',
        pages: [
          {
            speaker: 'N',
            text: 'Tu Pokémon... acaba de decirme algo. Me llamo N. Quiero escuchar la voz de tus Pokémon en combate.',
          },
          {
            speaker: 'N',
            text: '¿Aceptas combatir contra mi Purrloin para demostrarme lo que sienten tus compañeros?',
          },
        ],
        choices: [
          { label: 'Sí, combatir con N', value: 'battle_n' },
          { label: 'Ahora no', value: 'skip_n' },
        ],
      };
    }

    // 5. Default clean dialogue from ROM (strip any fake speaker labels, preserve real names only)
    const parsed = parseRealSpeaker(text);
    return {
      context: 'npc',
      pages: [
        {
          speaker: parsed.speaker,
          text: parsed.text || '¡Buena suerte en tu viaje por Teselia!',
        },
      ],
    };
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
        party: Array.isArray(parsed.party) && parsed.party.length
          ? parsed.party.slice(0, 6).map((m, idx) => normalizePokemon(m, idx))
          : def.party,
        pokedex: parsed.pokedex && typeof parsed.pokedex === 'object' ? parsed.pokedex : def.pokedex,
      };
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
