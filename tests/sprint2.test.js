import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { RunnerApp } from '../web/main.js';
import { StoryManager, SAVE_STORAGE_KEY, normalizePokemon } from '../web/engine/story.js';
import { OverworldPhysics } from '../web/engine/physics.js';
import { NpcManager } from '../web/engine/entities.js';
import { BattleUI } from '../web/ui/battle.js';
import { SecondScreenUI } from '../web/ui/second_screen.js';

const bedroom = { chunkId: 505, headerId: 391, matrixId: 40 };
const downstairs = { chunkId: 504, headerId: 390 };
const arcilla = { chunkId: 0, headerId: 389 };
const lab = { chunkId: 506, headerId: 396 };
const route1 = { chunkId: 3, headerId: 317 };
const terracota = { chunkId: 5, headerId: 397 };
const center = { chunkId: 489, headerId: 398, matrixId: 13 };
const route2 = { chunkId: 6, headerId: 319 };
const gres = { chunkId: 11, headerId: 6 };
const belTrigger = { script_id: 2, matrix_x: 24, matrix_y: 19, local_x: 16, local_y: 5, width: 6, height: 1 };
const plazaTrigger = { script_id: 10, matrix_x: 24, matrix_y: 20, local_x: 19, local_y: 17, width: 6, height: 1 };

beforeEach((t) => {
  globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
  globalThis.window = { addEventListener() {} };
  const saves = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => saves.get(key) ?? null,
    setItem: (key, value) => saves.set(key, value),
    removeItem: (key) => saves.delete(key),
  } });
  t.mock.method(globalThis, 'setTimeout', (fn) => { queueMicrotask(fn); return 0; });
  t.mock.method(Math, 'random', () => 0.55);
});

function talk(story, zoneInfo, spriteId, scriptId, dialogues = []) {
  return story.resolveInteraction({ zoneInfo, npc: { spriteId, scriptId, dialogues }, text: 'Hola.' });
}

function finishDialogue(app) {
  while (app.dialogueOpen) {
    assert.equal(app._hasActiveChoices(), false, 'A choice must be made before continuing');
    app.advanceDialogue();
  }
}

function checkHealed(mon) {
  assert.equal(mon.hp, mon.max_hp);
  assert.ok(mon.moves.every((move) => move.pp === move.max_pp));
}

async function win(app) {
  assert.ok(app.battleUI.isActive);
  for (let turn = 0; turn < 60 && app.battleUI.isActive; turn++) await app.battleUI.useMove(0);
  assert.equal(app.battleUI.isActive, false);
}

for (const [starter, bel, cheren] of [
  ['snivy', 'Oshawott', 'Tepig'], ['tepig', 'Snivy', 'Oshawott'], ['oshawott', 'Tepig', 'Snivy'],
]) {
  test(`Chapter 0–4 through the dialogue and battle controllers with ${starter}`, async () => {
    const app = new RunnerApp();
    const story = app.story;
    const { flags, bag } = story.getState();
    let zone = bedroom;
    app.streamer = { getCurrentZoneInfo: () => zone };
    const step = (dest) => { zone = dest; app._onPlayerStep({}); };
    const speak = (where, sprite, script) => app.openDialogueSequence(talk(story, where, sprite, script));
    app.battleUI = new BattleUI({ story, onBattleEnd: (res) => app._onBattleEnd(res) });

    assert.deepEqual(story.getParty(), []);
    assert.equal(story.state.money, 0);
    assert.deepEqual([bag.pokeball, bag.potion], [0, 0]);
    assert.ok(Object.values(flags).every((flag) => flag === false));
    for (const future of [route1, terracota, center, route2, gres]) step(future);
    for (const [where, sprite, script] of [[downstairs, 147, 2], [lab, 105, 2], [terracota, 103, 2000]]) {
      assert.equal(talk(story, where, sprite, script).context, 'npc');
    }
    assert.equal(story.state.chapter, 0);
    assert.ok(story.getStepBlock(505, 505, 8, 2));
    for (const [sprite, script] of [[197, 12], [199, 14], [197, 9], [208, 12], [7, 7], [134, 8]]) {
      const line = '¡Es un trofeo del Metro Batalla!';
      const seq = talk(story, bedroom, sprite, script, [line]);
      assert.equal(seq.context, 'npc');
      assert.equal(seq.pages[0].text, line);
    }

    speak(bedroom, 208, 9);
    assert.equal(app._dialogueQueue.choices.length, 3);
    app._handleDialogueChoice('starter_' + starter);
    const mon = story.getParty()[0];
    assert.equal(mon.level, 5);
    assert.equal(story.chooseStarter(starter), null);
    assert.equal(story.getTrainerEncounter('beatCheren2F'), null);
    finishDialogue(app);
    assert.equal(app.battleUI.enemy.name, bel);
    assert.equal(app.battleUI.enemy.level, 5);
    app.battleUI.close({ outcome: 'blackout' });
    assert.equal(flags.beatBel2F, false);
    app.openDialogueSequence(story.getStepBlock(505, 505, 8, 2));
    finishDialogue(app);
    mon.hp--;
    await win(app);
    checkHealed(mon);
    assert.ok(flags.beatBel2F);
    assert.ok(story.getStepBlock(505, 504, 2, 2));
    const reloaded = new StoryManager();
    assert.equal(reloaded.nextEvent, 'beatCheren2F');
    assert.equal(reloaded.onEnterZone(bedroom).battleId, 'beatCheren2F');
    finishDialogue(app);
    assert.equal(app.battleUI.enemy.name, cheren);
    assert.equal(app.battleUI.enemy.level, 5);
    mon.hp--;
    await win(app);
    checkHealed(mon);
    finishDialogue(app);
    assert.equal(story.state.chapter, 1);
    assert.equal(story.getStepBlock(505, 505, 8, 2), null);

    mon.hp = 1;
    mon.moves[0].pp = 0;
    const winnings = story.state.money;
    speak(downstairs, 147, 2);
    checkHealed(mon);
    assert.equal(story.state.money, winnings + 3000);
    assert.equal(bag.videomisor, true);
    assert.match(story.getObjective(), /laboratorio/);
    finishDialogue(app);
    speak(downstairs, 147, 2);
    assert.equal(story.state.money, winnings + 3000);
    finishDialogue(app);
    step(arcilla);
    assert.equal(flags.hasTownMap, false);
    speak(lab, 105, 2);
    assert.equal(story.state.chapter, 2);
    assert.equal(flags.hasPokedex, true);
    assert.equal(flags.hasTownMap, false);
    assert.deepEqual([bag.pokeball, bag.potion], [0, 0]);
    finishDialogue(app);
    step(arcilla);
    assert.equal(flags.hasTownMap, true);
    finishDialogue(app);
    step(route1);
    assert.equal(app._dialogueQueue.pages[0].speaker, 'Prof.ª Encina');
    assert.deepEqual([bag.pokeball, bag.potion], [5, 5]);
    finishDialogue(app);
    step({ chunkId: 4, headerId: 317 });
    assert.deepEqual([bag.pokeball, bag.potion], [5, 5]);

    step(terracota);
    assert.equal(story.state.chapter, 3);
    assert.match(story.getObjective(), /Centro Pokémon/);
    finishDialogue(app);
    assert.equal(talk(story, terracota, 103, 2000).battleId, undefined);
    speak({ ...center, headerId: 8 }, 78, 2100);
    app._handleDialogueChoice('heal_yes');
    assert.equal(flags.healedTerracota, false);
    finishDialogue(app);
    mon.hp = 1;
    mon.moves[0].pp = 0;
    speak(center, 78, 2100);
    app._handleDialogueChoice('heal_no');
    assert.equal(mon.hp, 1);
    speak(center, 78, 2100);
    app._handleDialogueChoice('heal_yes');
    checkHealed(mon);
    finishDialogue(app);
    assert.equal(flags.healedTerracota, true);
    for (const [sprite, script] of [[20, 2000], [7, 2000], [98, 5]]) {
      assert.equal(talk(story, terracota, sprite, script).context, 'npc');
    }
    assert.ok(story.getStepBlock(5, 514, 15, 4));
    assert.equal(talk(story, terracota, 103, 2000).battleId, 'beatNTerracota');
    step({ ...terracota, mx: 24, my: 20, tileX: 20, tileY: 17, triggers: [plazaTrigger] });
    assert.equal(app._dialogueQueue.pages[0].speaker, 'Ghechis');
    finishDialogue(app);
    assert.equal(app.battleUI.trainerName, 'N');
    assert.deepEqual([app.battleUI.enemy.name, app.battleUI.enemy.level], ['Purrloin', 7]);
    await win(app);
    assert.equal(story.state.chapter, 4);
    assert.equal(flags.hasRunningShoes, false);

    step(route2);
    assert.equal(flags.hasRunningShoes, true);
    finishDialogue(app);
    step(route2);
    assert.equal(app.dialogueOpen, false);
    assert.equal(story.getStepBlock(8, 10, 16, 31)?.battleId, 'beatBelRuta2');
    step(gres);
    assert.equal(flags.reachedGres, false);
    step({ chunkId: 8, headerId: 319, mx: 24, my: 19, tileX: 21, tileY: 5, triggers: [belTrigger] });
    finishDialogue(app);
    assert.deepEqual(app.battleUI.enemyParty.map((m) => [m.name, m.level]), [['Lillipup', 6], [bel, 7]]);
    await win(app);
    assert.equal(story.getStepBlock(8, 10, 16, 31), null);
    step(gres);
    const restored = new StoryManager();
    assert.equal(restored.state.chapter, 4);
    assert.deepEqual(restored.state.flags, flags);
    assert.ok(Object.values(flags).every(Boolean));
    assert.equal(restored.getObjective(), 'Explora Ciudad Gres.');
    assert.deepEqual(restored.state.bag, bag);
  });
}

test('a fresh game spawns on 2F and a saved game returns to its exact header and tile', async () => {
  const app = new RunnerApp();
  const loads = [], arrivals = [];
  app.streamer = { loadMatrix: async (...args) => loads.push(args) };
  app.physics = { teleportTo: (...args) => arrivals.push(args) };
  app._refreshZoneHud = () => {};
  await app._spawnInitialPlayer();
  assert.deepEqual(loads[0], [40, 0, 0, 391]);
  assert.deepEqual(arrivals[0], [0, 0, 5, 5, 'south']);
  app.story.save({ matrixId: 13, activeHeaderId: 398, mx: 0, my: 0, tileX: 7, tileY: 12, facing: 'north' });
  app.story = new StoryManager();
  await app._spawnInitialPlayer();
  assert.deepEqual(loads[1], [13, 0, 0, 398]);
  assert.deepEqual(arrivals[1], [0, 0, 7, 12, 'north']);
});

test('ROM actor identity, stair collision before the warp, and both Shift keys', () => {
  const app = new RunnerApp();
  const tile = { walkable: true, elevation: 0 };
  const objects = [
    { id: 2, local_x: 5, local_y: 8, sprite_id: 208, script_id: 9, dialogues: ['Caja.'] },
    { id: 5, local_x: 4, local_y: 8, sprite_id: 197, script_id: 12, dialogues: ['¡Es un trofeo del Metro Batalla!'] },
  ];
  const warp = { dest_chunk_id: 504, local_x: 9, local_y: 2 };
  const chunk = { ready: true, key: '2F', mx: 0, my: 0, chunkId: 505, isInterior: true,
    events: { npcs: objects, warps: [warp] }, data: { events: { header_id: 391 } } };
  app.streamer = {
    getMatrixCell: () => ({ chunk_id: 505 }), getChunkAtMatrix: () => chunk, getTileAt: () => tile,
    getCurrentZoneInfo: () => bedroom, updateFocus() {}, matrixTileToWorld: () => ({ x: 0, z: 0 }),
    getActiveMatrixId: () => 40, getHeaderIdAtMatrix: () => 391,
  };
  app.npcManager = new NpcManager(app.streamer);
  app.npcManager.syncChunks([chunk]);
  let warps = 0;
  const physics = app.physics = new OverworldPhysics(app.streamer, {
    canRun: () => app.story.state.flags.hasRunningShoes,
    canEnterTile: ({ tileX, tileY }) => app._canTravel(505, tileX, tileY),
    onWarp: () => warps++,
  });
  app.ready = true;
  physics.teleportTo(0, 0, 4, 7, 'south');
  app.interactNpc();
  assert.equal(app._dialogueQueue.pages[0].text, objects[1].dialogues[0]);
  finishDialogue(app);
  physics.teleportTo(0, 0, 5, 7, 'south');
  app.interactNpc();
  assert.equal(app._dialogueQueue.context, 'choose_starter');
  app.closeDialogue();
  physics.teleportTo(0, 0, 7, 2, 'east');
  physics.setKey('ArrowRight', true);
  physics.setKey('ShiftLeft', true);
  physics.stepFixed();
  assert.equal(physics.getState().isRunning, false);
  assert.equal(physics._moveActive, false);
  assert.equal(physics.tileX, 7);
  finishDialogue(app);
  physics.teleportTo(0, 0, 8, 2, 'east');
  physics._tryStartStep('east');
  assert.equal(warps, 0);
  finishDialogue(app);
  Object.assign(app.story.state.flags, { receivedStarter: true, beatBel2F: true, beatCheren2F: true });
  physics._tryStartStep('east');
  assert.equal(warps, 1);
  for (const key of ['ShiftLeft', 'ShiftRight']) {
    physics.clearInputs();
    physics.setKey(key, true);
    app.story.state.flags.hasRunningShoes = false;
    assert.equal(physics.stepFixed().isRunning, false);
    app.story.state.flags.hasRunningShoes = true;
    assert.equal(physics.stepFixed().isRunning, true);
  }
});

function combatant(name, stats, moves) {
  return normalizePokemon({ name, level: 10, stats: { hp: 80, atk: 20, def_: 20, spa: 20, spd: 20, spe: 20, ...stats }, moves });
}
const hit = { name: 'Placaje', power: 50, pp: 35 };
const growl = { name: 'Gruñido', category_name: 'Estado', power: 0, pp: 40 };

test('status messages, stage limits, physical/special damage, misses and switch resets', async () => {
  const battle = new BattleUI();
  const player = combatant('Snivy', {}, [growl, hit]);
  const reserve = combatant('Patrat', {}, [hit]);
  battle.setParty([player, reserve]);
  battle.start(combatant('Tepig', {}, [growl]));
  const enemy = battle.enemy;
  const base = battle._calcDamage(player, enemy, hit).damage;
  for (const name of ['Látigo', 'Malicioso']) {
    assert.equal(battle._applyStatMove(player, enemy, { name }), '¡Bajó la Defensa de Tepig!');
  }
  assert.equal(battle._effectiveStat(enemy, 'def_'), 10);
  assert.ok(battle._calcDamage(player, enemy, hit).damage > base);
  assert.match(battle._applyStatMove(enemy, player, growl), /¡Bajó el Ataque de Snivy!/);
  assert.match(battle._applyStatMove(player, enemy, { name: 'Rizo Defensa' }), /¡Subió la Defensa de Snivy!/);
  assert.equal(battle._effectiveStat(player, 'def_'), 30);
  const special = { ...hit, category_name: 'Especial' };
  assert.equal(battle._calcDamage(player, enemy, special).damage, base);
  const boost = (stat, stages) => ({ target: 7, stat_changes: [{ stat, stages }] });
  battle._applyStatMove(player, enemy, boost('spa', 2));
  assert.ok(battle._calcDamage(player, enemy, special).damage > base);
  battle._applyStatMove(enemy, player, boost('spd', 2));
  assert.equal(battle._calcDamage(player, enemy, special).damage, base);
  for (let i = 0; i < 8; i++) {
    battle._applyStatMove(player, enemy, boost('spe', 2));
    battle._applyStatMove(player, enemy, { name: 'Látigo' });
  }
  assert.equal(battle._effectiveStat(player, 'spe'), 80);
  assert.equal(battle._effectiveStat(enemy, 'def_'), 5);
  assert.match(battle._applyStatMove(player, enemy, { name: 'Látigo' }), /no puede bajar más/);
  assert.match(battle._applyStatMove(player, enemy, boost('spe', 2)), /no puede subir más/);
  const before = battle._effectiveStat(enemy, 'atk');
  await battle._executeMove('player', { ...growl, accuracy: 10 });
  assert.match(battle.lastLog, /falló/);
  assert.equal(battle._effectiveStat(enemy, 'atk'), before);
  await battle.switchPokemon(1);
  assert.equal(battle._effectiveStat(player, 'spe'), 20);
  assert.equal(battle._effectiveStat(reserve, 'atk'), 13);
  battle.close();
  battle.start(combatant('Tepig', {}, [hit]));
  assert.equal(battle._effectiveStat(reserve, 'atk'), 20);
});

test('turn order uses priority, staged Speed, both tie outcomes and cancels a fainted actor', async (t) => {
  const battle = new BattleUI();
  const player = combatant('Lento', { spe: 10 }, [hit]);
  const reserve = combatant('Relevo', {}, [hit]);
  battle.setParty([player, reserve]);
  battle.start(combatant('Veloz', { spe: 20 }, [hit]));
  assert.equal(battle._playerMovesFirst(hit, hit), false);
  assert.equal(battle._playerMovesFirst({ ...hit, priority: 1 }, hit), true);
  battle._applyStatMove(player, battle.enemy, { target: 7, stat_changes: [{ stat: 'spe', stages: 4 }] });
  assert.equal(battle._playerMovesFirst(hit, hit), true);
  assert.equal(battle._playerMovesFirst(hit, { ...hit, priority: 1 }), false);
  battle._applyStatMove(player, battle.enemy, { target: 7, stat_changes: [{ stat: 'spe', stages: -2 }] });
  const rng = t.mock.method(Math, 'random', () => 0.4999);
  assert.equal(battle._playerMovesFirst(hit, hit), true);
  rng.mock.mockImplementation(() => 0.5);
  assert.equal(battle._playerMovesFirst(hit, hit), false);
  player.hp = 1;
  battle.enemy.moves[0].priority = 1;
  await battle.useMove(0);
  assert.equal(battle.activePlayer, reserve);
  assert.equal(battle.enemy.hp, battle.enemy.max_hp);
  assert.equal(player.moves[0].pp, 35);
  assert.equal(reserve.moves[0].pp, 35);
  assert.equal(battle.enemy.moves[0].pp, 34);
  assert.equal(battle.turn, 2);
});

test('a faster status move affects the slower attack in the same turn', async () => {
  const battle = new BattleUI();
  const player = combatant('Atacante', { spe: 10 }, [hit]);
  battle.setParty([player]);
  battle.start(combatant('Rival', { spe: 20 }, [growl]));
  const hp = battle.enemy.hp;
  const move = player.moves[0];
  const neutralDamage = battle._calcDamage(player, battle.enemy, move).damage;
  await battle.useMove(0);
  assert.ok(hp - battle.enemy.hp < neutralDamage);
  assert.equal(hp - battle.enemy.hp, battle._calcDamage(player, battle.enemy, move).damage);
  assert.equal(battle.enemy.moves[0].pp, 39);
});

test('one to six enemy party dots, sequential send-outs, per-KO EXP and a single prize', async () => {
  for (let count = 1; count <= 6; count++) {
    const story = new StoryManager();
    story.reset();
    const p = story.chooseStarter('snivy');
    p.moves[0].priority = 1;
    const results = [];
    const battle = new BattleUI({ story, onBattleEnd: (r) => results.push(r) });
    battle.elEnemyDots = { innerHTML: '' };
    const party = Array.from({ length: count }, (_, i) => ({
      ...combatant('Rival ' + i, { hp: 1 }, [hit]), species_id: 10 + i, base_exp: 6,
    }));
    battle.start({ is_trainer: true, trainer_name: 'Bel', battle_id: 'rematch', prize_money: 700, party });
    for (let i = 0; i < count; i++) {
      assert.equal(battle.enemy.name, 'Rival ' + i);
      assert.equal(battle.elEnemyDots.innerHTML.match(/party-dot alive/g)?.length, count - i);
      assert.equal(battle.elEnemyDots.innerHTML.match(/party-dot fainted/g)?.length || 0, i);
      assert.equal(results.length, 0);
      assert.equal(story.state.money, 0);
      assert.equal(story.getPokedexCounts().seen, i + 2);
      await battle.useMove(0);
      assert.equal(p.exp, (i + 1) * 12);
      assert.equal(battle.enemyParty[i].moves[0].pp, 35);
    }
    assert.equal(results.length, 1);
    assert.equal(results[0].outcome, 'win');
    assert.equal(results[0].battleId, 'rematch');
    assert.equal(story.state.money, 700);
    assert.equal(battle.elEnemyDots.innerHTML.match(/party-dot fainted/g).length, count);
    assert.equal(p.hp, p.max_hp);
  }
});

test('grass and surf roll the cached header/season ROM rate per eligible step', async (t) => {
  const app = new RunnerApp();
  app.story.chooseStarter('tepig');
  const step = (surf = false) => app._onPlayerStep({ inTallGrass: !surf, isSurfing: surf });
  let zone = route1;
  let season = 'spring';
  app.streamer = { getCurrentZoneInfo: () => zone };
  app.renderer = { getHDSettings: () => ({ season }) };
  const requests = [];
  let deliver;
  t.mock.method(globalThis, 'fetch', (url) => {
    requests.push(url);
    return new Promise((resolve) => { deliver = (data) => resolve({ ok: true, json: async () => data }); });
  });
  const battles = [];
  app.triggerWildEncounter = (...args) => battles.push(args);
  step();
  assert.deepEqual(requests, []);
  app.story.state.flags.didCatchLesson = true;
  app.stepsSinceBattle = 0;
  step();
  assert.deepEqual(requests, ['/api/encounters/317?season=0']);
  deliver({ rates: { grass: 8, surf: 3 } });
  await new Promise(setImmediate);
  const rng = t.mock.method(Math, 'random', () => 0.0799);
  step();
  assert.deepEqual(battles, []);
  step();
  assert.deepEqual(battles, [['grass', 317, 0]]);
  rng.mock.mockImplementation(() => 0.08);
  step();
  rng.mock.mockImplementation(() => 0.03);
  step(true);
  assert.equal(battles.length, 1);
  rng.mock.mockImplementation(() => 0.0299);
  step(true);
  assert.deepEqual(battles[1], ['surf', 317, 0]);
  season = 'winter';
  step();
  step();
  assert.equal(requests.length, 2);
  assert.equal(requests[1], '/api/encounters/317?season=3');
  zone = route2;
  deliver({ rates: { grass: 100, surf: 100 } });
  await new Promise(setImmediate);
  assert.equal(battles.length, 2, 'completing a request must never start a battle');
  step(true);
  deliver({ rates: { grass: 8, surf: 0 } });
  await new Promise(setImmediate);
  rng.mock.mockImplementation(() => 0);
  step(true);
  assert.equal(battles.length, 2);
});

test('v1 save migration uses earned events, preserves inventory and ignores map-only chapter jumps', () => {
  localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify({
    version: 1, chapter: 4, money: 3000, party: [], flags: {}, bag: { pokeball: 5, potion: 2, runningShoes: true, townMap: true },
  }));
  const fresh = new StoryManager();
  assert.equal(fresh.state.chapter, 0);
  assert.equal(fresh.state.money, 0);
  assert.equal(fresh.state.bag.pokeball, 0);
  const p = fresh.chooseStarter('oshawott');
  p.moves[0].priority = -1;
  localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify({
    version: 1, chapter: 4, money: 3175, party: [p], starterChosen: 'oshawott',
    flags: { receivedStarter: true, talkedMom: true, visitedLab: true, beatBel: true },
    bag: { pokeball: 2, potion: 1, pokedex: true, runningShoes: true, townMap: true },
  }));
  const story = new StoryManager();
  assert.equal(story.state.chapter, 2);
  assert.equal(story.state.bag.runningShoes, false);
  story.onEnterZone(route1);
  assert.equal(story.state.bag.pokeball, 2);
  assert.equal(story.state.bag.potion, 1);
  assert.equal(story.state.money, 3175);
  assert.equal(story.getParty()[0].moves[0].priority, -1);
  assert.equal(JSON.parse(localStorage.getItem(SAVE_STORAGE_KEY)).version, 2);
});

test('the Map and Pokédex menu shortcuts respect their own key items', () => {
  const story = new StoryManager();
  const menu = new SecondScreenUI({ story });
  menu.open('map');
  assert.equal(menu.isOpen, false);
  assert.equal(menu.setTab('pokedex'), false);
  story.state.flags.hasPokedex = true;
  assert.equal(menu.setTab('pokedex'), true);
  assert.equal(menu.setTab('map'), false);
  story.state.flags.hasTownMap = true;
  assert.equal(menu.setTab('map'), true);
});
