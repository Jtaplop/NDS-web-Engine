import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as THREE from '../web/vendor/three-diorama.js';
import { MaterialFactory } from '../web/engine/render/MaterialFactory.js';
import { CameraRig } from '../web/engine/render/CameraRig.js';
import { RenderEngine } from '../web/engine/render/RenderEngine.js';
import { OverworldSpriteSystem } from '../web/engine/render/OverworldSpriteSystem.js';
import { OverworldPhysics, doorwayStepPose } from '../web/engine/physics.js';
import { HALF_CHUNK, TILE_SIZE } from '../web/engine/streamer.js';
import { RunnerApp } from '../web/main.js';
import { BattleUI, describeMoveEffect, resolveBiome } from '../web/ui/battle.js';
import { BattlePresentation, drawMoveEffect } from '../web/ui/battlePresentation.js';
import { drawBattleScenery } from '../web/ui/battleScenery.js';

let images;
function canvas(context = {}) {
  const ctx = {
    fillRect() {}, clearRect() {}, drawImage() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    getImageData: () => ({ data: new Uint8ClampedArray([10, 20, 30, 0, 40, 50, 60, 255]) }),
    ...context,
  };
  return { getContext: () => ctx };
}

beforeEach(() => {
  images = [];
  globalThis.Image = class {
    constructor() { this.width = 2; this.height = 1; images.push(this); }
  };
  globalThis.document = { createElement: () => canvas(), getElementById: () => null, querySelectorAll: () => [] };
});

function retryClock(t) {
  const queue = new Map();
  let id = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    assert.ok(ms > 0 && ms <= 500);
    queue.set(++id, fn);
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (key) => queue.delete(key));
  return { queue, tick() {
    assert.equal(queue.size, 1);
    const [[key, fn]] = queue;
    queue.delete(key);
    fn();
  } };
}

test('chunk and building batches obey the discarded ROM face in both material styles', () => {
  for (const visualStyle of ['native', 'diorama']) {
    const factory = new MaterialFactory(1, { visualStyle });
    for (const [mode, bits, side] of [['back', 2, THREE.FrontSide], ['front', 1, THREE.BackSide], ['none', 3, THREE.DoubleSide]]) {
      for (const batch of [{ cull_mode: mode, cull_bits: 0 }, { cull_bits: bits }]) {
        for (const isInterior of [false, true]) {
          const entry = factory.createBatchEntry(batch, null, { isInterior });
          assert.equal(entry.material.side, side);
          factory.releaseBatchEntry(entry);
        }
      }
    }
    const legacy = factory.createBatchEntry({}, null);
    assert.equal(legacy.material.side, THREE.DoubleSide);
    factory.releaseBatchEntry(legacy);
    factory.dispose();
  }
});

test('binary foliage masks retain depth and nearest sampling, graded texture and polygon alpha blend', () => {
  const factory = new MaterialFactory();
  for (const [mode, alpha, blended] of [['cutout', 1, false], [undefined, 1, false],
    ['opaque', 30 / 31, true], ['translucent', 1, true]]) {
    const entry = factory.createBatchEntry({ alpha, cull_mode: 'back' }, { url: '/texture', alpha_mode: mode });
    images.at(-1).onload();
    assert.equal(entry.material.side, THREE.FrontSide);
    assert.equal(entry.material.transparent, blended);
    assert.equal(entry.material.depthWrite, !blended);
    assert.ok(entry.material.alphaTest > 0);
    assert.equal(entry.material.opacity, alpha);
    assert.equal(entry.material.map.magFilter, THREE.NearestFilter);
    assert.equal(entry.material.map.minFilter, THREE.NearestFilter);
    assert.equal(entry.material.map.generateMipmaps, false);
    factory.releaseBatchEntry(entry);
  }
  factory.dispose();
});

test('shared map texture retries twice, replaces the placeholder and drops evicted waiters', (t) => {
  const clock = retryClock(t);
  const factory = new MaterialFactory();
  const make = () => factory.createBatchEntry({}, { url: '/leaves.png', alpha_mode: 'cutout' });
  const evicted = make(), kept = make();
  const placeholder = kept.material.map;
  assert.equal(images.length, 1);
  images[0].onerror();
  factory.releaseBatchEntry(evicted);
  clock.tick();
  images[1].onerror();
  clock.tick();
  images[2].onload();
  assert.deepEqual(images.map((img) => img.src), Array(3).fill('/leaves.png'));
  assert.equal(evicted.material.map, placeholder);
  assert.notEqual(kept.material.map, placeholder);
  assert.equal(kept.material.map.image, images[2]);
  const later = make();
  assert.equal(later.material.map, kept.material.map);
  factory.releaseBatchEntry(kept);
  factory.releaseBatchEntry(later);
  assert.equal(factory.getLoadedTextureCount(), 0);
  factory.dispose();
});

test('texture retries stop on exhaustion, last release and renderer disposal', (t) => {
  const clock = retryClock(t);
  const factory = new MaterialFactory();
  const make = () => factory.createBatchEntry({}, { url: '/fence.png' });
  const entry = make();
  for (let i = 0; i < 3; i++) {
    images[i].onerror();
    if (i < 2) clock.tick();
  }
  assert.equal(clock.queue.size, 0);
  assert.equal(factory.getLoadedTextureCount(), 0);
  factory.releaseBatchEntry(entry);
  const reloaded = make();
  images[3].onerror();
  factory.releaseBatchEntry(reloaded);
  assert.equal(clock.queue.size, 0);
  make();
  images[4].onerror();
  factory.dispose();
  assert.equal(clock.queue.size, 0);
});

test('the rigid field and room presets preserve player scale and switch to ROM run poses only in motion', () => {
  const rig = new CameraRig(), sprites = new OverworldSpriteSystem(new THREE.Group());
  const player = { x: 8, y: 0, z: 16, facing: 'west', isRunning: true, isMoving: false, stepProgress: 0.5 };
  const npc = { key: 'rival', spriteId: 7, x: 1, y: 0, z: 2 };
  const advance = (inside) => {
    rig.update(1 / 60, player, { inInterior: inside });
    sprites.update(1 / 60, player, [npc], [], 0, rig.getPitch());
  };
  advance(false);
  const outsidePitch = rig.getPitch(), outsideDist = rig.camera.position.distanceTo(rig.target);
  assert.deepEqual(images.map((img) => img.src), ['/api/overworld-sprites/0/sheet.png', '/api/overworld-sprites/7/sheet.png']);
  images.forEach((img) => img.onload());
  const walking = sprites._playerEntity.mesh.material;
  player.isMoving = true;
  advance(true);
  assert.ok(rig.getPitch() > outsidePitch);
  assert.ok(rig.camera.position.distanceTo(rig.target) < outsideDist);
  assert.ok(Math.cos(rig.getPitch() + sprites._playerEntity.mesh.rotation.x) > 0.9);
  assert.equal(images[2].src, '/api/overworld-sprites/0/sheet.png?running=1');
  assert.equal(sprites._playerEntity.mesh.material, walking, 'keep walking artwork until the run sheet is ready');
  images[2].onload();
  advance(true);
  assert.equal(sprites._playerEntity.mesh.material.map.image, images[2]);
  assert.equal(sprites._playerEntity.lastRow, 2);
  assert.equal(sprites._playerEntity.lastCol, 1);
  player.isSurfing = true;
  advance(false);
  assert.equal(sprites._playerEntity.mesh.material, walking);
  player.isSurfing = false;
  player.isRunning = false;
  advance(false);
  assert.equal(sprites._playerEntity.mesh.material, walking);
  assert.equal(images.length, 3);
  sprites.dispose();
  rig.dispose();
});

function testWorld(tileAt, warps = []) {
  const chunk = { ready: true, events: { warps }, getTile: tileAt };
  return {
    getMatrixCell: () => ({ chunk_id: 4 }), getChunkAtMatrix: () => chunk,
    getTileAt: (_mx, _my, x, y) => tileAt(x, y),
    matrixTileToWorld: (_mx, _my, x, y) => ({ x: (x + 0.5) * TILE_SIZE - HALF_CHUNK, z: (y + 0.5) * TILE_SIZE - HALF_CHUNK }),
    getCurrentZoneInfo: () => ({ matrixId: 0, headerId: 317 }),
    getActiveChunks: () => [chunk], updateFocus() {},
  };
}

test('warp destinations preserve ROM facing, side gates and the open side of undirected stairs', async (t) => {
  const warp = { dest_chunk_id: 4, dest_matrix_id: 0, dest_matrix_x: 0, dest_matrix_y: 0, dest_local_x: 8, dest_local_y: 6 };
  const world = testWorld((x, y) => ({ walkable: x === 9 && y === 6 }));
  const physics = new OverworldPhysics(world);
  assert.equal(physics.getWarpArrivalFacing({ ...warp, dest_facing: 'west', dest_contact_direction: 2 }, true, 'north'), 'west');
  assert.equal(physics.getWarpArrivalFacing({ ...warp, dest_contact_direction: 1 }, false, 'east'), 'north');
  assert.equal(physics.getWarpArrivalFacing({ ...warp, dest_matrix_id: 40 }, true, 'south'), 'east');
  world.getTileAt = () => ({ walkable: true });
  world.isInteriorMode = () => true;
  let loaded = false;
  world.loadMatrix = async () => { loaded = true; };
  physics.facing = 'north';
  const app = Object.assign(Object.create(RunnerApp.prototype), {
    physics, streamer: world, closeDialogue() {}, _refreshZoneHud() {}, _canTravel: () => true,
  });
  t.mock.method(globalThis, 'setTimeout', (fn) => queueMicrotask(fn));
  const transit = app.handleWarp(warp);
  assert.equal(app.isTransitioning, true);
  assert.equal(loaded, false);
  const before = { ...physics.getState() };
  const pose = doorwayStepPose(before, app._doorStep.facing, 1);
  assert.ok(pose.z < before.z && pose.isMoving);
  assert.deepEqual(physics.getState(), before);
  await transit;
  assert.equal(loaded, true);
  assert.equal(physics.facing, 'south');
  assert.deepEqual([physics.tileX, physics.tileY], [8, 6]);
  assert.equal(app._doorStep, null);
});

test('one rustle per landed grass tile, at its ground height, expires after 250 ms', () => {
  const world = testWorld((x) => ({ walkable: true, elevation: 0, ground_y: 8, behavior: x === 5 ? 2 : 0 }));
  const engine = new RenderEngine(null, world);
  engine._initSharedAssets();
  const physics = new OverworldPhysics(world, { onGrassRustle: (_tile, state) => engine.spawnGrassRustle(state) });
  physics.teleportTo(0, 0, 4, 5, 'east');
  physics.setKey('ArrowRight', true);
  physics.stepFixed();
  physics.clearInputs();
  assert.equal(engine._rustles.length, 0);
  for (let i = 0; i < 15; i++) physics.stepFixed();
  assert.equal(engine._rustles.length, 1);
  const { tuft } = engine._rustles[0];
  assert.deepEqual(tuft.position.toArray(), [physics.x, 8.5, physics.z]);
  assert.equal(tuft.children.length, 3);
  const blade = tuft.children[0], startX = blade.position.x;
  assert.equal(blade.material.map.magFilter, THREE.NearestFilter);
  engine._updateGrassRustles(0.125);
  assert.notEqual(blade.position.x, startX);
  engine._updateGrassRustles(0.125);
  assert.equal(engine._rustles.length, 0);
  assert.equal(tuft.parent, null);
  physics.setKey('ArrowRight', true);
  for (let i = 0; i < 15; i++) physics.stepFixed();
  assert.equal(engine._rustles.length, 0);
  engine.dispose();
});

test('encounter terrain, location and trainer biome select distinct pixel scenery and platforms', () => {
  assert.equal(resolveBiome({ terrain: 'surf', zone_name: 'Ruta 1' }), 'water');
  assert.equal(resolveBiome({ terrain: 'grass', zone_name: 'Cueva Electrorroca' }), 'cave');
  assert.equal(resolveBiome({ biome: 'indoor', zone_name: 'Pueblo Arcilla' }), 'indoor');
  assert.equal(resolveBiome({ zone_name: 'Pueblo Terracota' }), 'town');
  assert.equal(resolveBiome({ zone_name: 'Ruta 2' }), 'grass');
  const scenes = new Set(), bases = new Set();
  function paletteCanvas(colors) {
    return canvas({ fillRect(...coords) {
      assert.ok(coords.every(Number.isInteger));
      colors.add(this.fillStyle);
    } });
  }
  for (const biome of ['water', 'grass', 'cave', 'indoor', 'town']) {
    const colors = new Set(), platform = new Set();
    drawBattleScenery(biome, paletteCanvas(colors), [paletteCanvas(platform)]);
    assert.ok(colors.size >= 8 && platform.size >= 4);
    scenes.add([...colors].join());
    bases.add([...platform].join());
  }
  assert.equal(scenes.size, 5);
  assert.equal(bases.size, 5);
});

test('move VFX use ROM category and type and put stat arrows on the affected side', () => {
  const beam = describeMoveEffect('enemy', { power: 40, type_name: 'Eléctrico', category: 2 });
  const slash = describeMoveEffect('player', { power: 35, type_name: 'Planta', category_name: 'Físico' });
  const down = describeMoveEffect('enemy', { id: 45, power: 0 });
  const up = describeMoveEffect('enemy', { name: 'Rizo Defensa' });
  assert.equal(beam.kind, 'beam');
  assert.deepEqual(describeMoveEffect('enemy', { type: 12, type_name: 'Électrik', category: 2 }), beam);
  assert.equal(beam.target, 'player');
  assert.equal(slash.kind, 'slash');
  assert.equal(slash.target, 'enemy');
  assert.notEqual(slash.color, beam.color);
  assert.deepEqual([up.kind, up.target, down.kind, down.target], ['buff', 'enemy', 'debuff', 'player']);
  assert.equal(describeMoveEffect('player', { target: 7, stat_changes: [{ stat: 'def_', stages: -1 }] }).target, 'player');
  const frames = [];
  for (const effect of [beam, slash, up, down]) {
    const pixels = [];
    drawMoveEffect({ fillRect(...args) {
      assert.ok(args.every(Number.isInteger));
      pixels.push([this.fillStyle, ...args]);
    } }, effect, { x: 5, y: 70 }, { x: 95, y: 25 }, 0.5);
    assert.ok(pixels.some(([color]) => color === effect.color));
    frames.push(pixels.map(([, x, y]) => [x, y]).join());
  }
  assert.equal(new Set(frames).size, 4);
});

function battleSurface() {
  const elements = new Map();
  const pixels = [];
  const plane = Object.assign(canvas({ fillRect(...args) { pixels.push([this.fillStyle, ...args]); } }), {
    width: 320, height: 180, getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 }),
  });
  elements.set('battle-effects', plane);
  elements.set('battle-scenery', canvas());
  for (const side of ['player', 'enemy']) {
    const shadow = { getBoundingClientRect: () => ({
      left: side === 'player' ? 160 : 640, top: side === 'player' ? 370 : 220, width: 80, height: 10,
    }) };
    elements.set('battle-actor-' + side, { dataset: {}, querySelector: () => shadow, getBoundingClientRect: shadow.getBoundingClientRect });
    elements.set('battle-' + side + '-sprite', { offsetWidth: 288, complete: true, addEventListener() {} });
    elements.set('battle-' + side + '-trainer', { complete: true, parentElement: shadow });
    elements.set('battle-platform-' + side, canvas());
  }
  const fx = new BattlePresentation({ getElementById: (id) => elements.get(id), createElement: () => canvas() });
  return { fx, pixels };
}

test('transparent ROM padding is excluded from foot position, contact shadow and hit height', () => {
  const { fx } = battleSurface();
  const rgba = new Uint8ClampedArray(96 * 96 * 4);
  for (let y = 30; y <= 66; y++) {
    for (let x = 28; x <= 67; x++) rgba[(y * 96 + x) * 4 + 3] = 255;
  }
  fx.probeCtx.getImageData = () => ({ data: rgba });
  const properties = {};
  fx.actors.enemy.style = { setProperty: (name, value) => { properties[name] = value; } };
  fx._groundSprite('enemy');
  assert.deepEqual(properties, { '--body-height': 37, '--bottom-pad': 29, '--center-x': 48, '--footprint': 30 });
  const foot = fx._point('enemy', true), hit = fx._point('enemy');
  assert.equal(foot.x, hit.x);
  assert.equal(foot.y - hit.y, 37 / 2);
});

test('wild and trainer entrances, throws, faint and capture follow ordered visible poses', async (t) => {
  const { fx, pixels } = battleSurface();
  const poses = [], calls = [], beats = [];
  const setPose = fx._pose.bind(fx);
  t.mock.method(fx, '_pose', (side, pose) => { poses.push(side + '/' + pose); setPose(side, pose); });
  t.mock.method(fx, '_play', async (ms, paint) => {
    const frames = [];
    for (const t of [0.12, 0.35, 0.8]) {
      pixels.length = 0;
      paint?.(t);
      frames.push(JSON.stringify(pixels));
    }
    beats.push({ ms, frames });
    return true;
  });
  await fx.intro('grass', false, 0, 1, (side) => calls.push(side));
  assert.deepEqual(calls, ['player']);
  assert.ok(poses.includes('enemy/wild'));
  assert.ok(!poses.includes('enemy/throw'));
  assert.deepEqual(poses.slice(-3), ['player/throw', 'player/release', 'player/idle']);
  poses.length = calls.length = 0;
  await fx.intro('indoor', true, 134, 4, (side) => calls.push(side));
  assert.deepEqual(calls, ['enemy', 'player']);
  assert.ok(fx.trainers.enemy.src.includes('/134/') && fx.trainers.player.src.includes('/4/'));
  assert.deepEqual(poses.slice(2), ['enemy/trainer', 'player/trainer', 'enemy/throw', 'enemy/release',
    'enemy/idle', 'player/throw', 'player/release', 'player/idle']);
  poses.length = 0;
  await fx.withdraw('enemy', true);
  await fx.sendOut('enemy');
  assert.deepEqual(poses, ['enemy/faint', 'enemy/waiting', 'enemy/waiting', 'enemy/release', 'enemy/idle']);
  poses.length = beats.length = 0;
  await fx.capture(true);
  assert.deepEqual(poses, ['enemy/recall', 'enemy/waiting']);
  assert.equal(beats.length, 4, 'throw, absorption, shakes, sparkle');
  assert.ok(beats.every(({ frames }) => new Set(frames).size > 1));
  assert.ok(pixels.some(([color]) => color === '#ffdb62'));
  poses.length = 0;
  await fx.capture(false);
  assert.deepEqual(poses, ['enemy/recall', 'enemy/waiting', 'enemy/release', 'enemy/idle']);
});

test('closing during a trainer entrance cancels its pending frame before another battle starts', async (t) => {
  const { fx } = battleSurface();
  const frames = new Map();
  let id = 0;
  globalThis.requestAnimationFrame = (cb) => { frames.set(++id, cb); return id; };
  globalThis.cancelAnimationFrame = (key) => frames.delete(key);
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  const mon = { name: 'Snivy', hp: 20, max_hp: 20, moves: [] };
  const ui = new BattleUI();
  ui.presentation = fx;
  ui.setParty([mon]);
  ui.start({ is_trainer: true, trainer_name: 'Bel', party: [mon] });
  await Promise.resolve();
  assert.equal(ui.busy, true);
  assert.equal(frames.size, 1);
  ui.close();
  ui.start(mon);
  await new Promise(setImmediate);
  assert.equal(frames.size, 1);
  assert.equal(ui.busy, true);
  assert.equal(fx.actors.enemy.dataset.pose, 'waiting');
  for (let i = 0; i < 5 && frames.size; i++) {
    const [[key, cb]] = frames;
    frames.delete(key);
    cb(performance.now() + 2000);
    await new Promise(setImmediate);
    if (i === 0) assert.equal(fx.actors.enemy.dataset.pose, 'wild');
  }
  assert.equal(ui.busy, false);
  assert.equal(fx.actors.player.dataset.pose, 'idle');
  assert.equal(fx.actors.enemy.dataset.pose, 'idle');
  ui.close();
});

test('turn resolution animates successful hits, status, KOs and replacements without hits on misses', async (t) => {
  const ui = new BattleUI();
  const impact = { name: 'Ascuas', type_name: 'Fuego', category_name: 'Especial', power: 40, pp: 10 };
  const growl = { name: 'Gruñido', power: 0, pp: 10 };
  const mon = { name: 'Tepig', level: 5, hp: 20, max_hp: 20, moves: [impact, growl] };
  ui.setParty([mon]);
  ui.start({ is_trainer: true, trainer_name: 'Bel', party: [{ ...mon, hp: 1 }, mon] });
  t.mock.method(Math, 'random', () => 0.7);
  t.mock.method(ui, '_pause', async () => true);
  const events = [];
  t.mock.method(ui.presentation, 'attack', async (side, { kind, target }) => { events.push([side, kind, target]); return true; });
  t.mock.method(ui.presentation, 'withdraw', async (side, faint) => { events.push([side, faint]); return true; });
  t.mock.method(ui.presentation, 'sendOut', async (side) => { events.push([side, 'send']); return true; });
  await ui._executeMove('player', { ...impact, accuracy: 1 });
  assert.deepEqual(events, []);
  await ui._executeMove('player', growl);
  await ui._executeMove('player', impact);
  assert.deepEqual(events, [['player', 'debuff', 'enemy'], ['player', 'beam', 'enemy'], ['enemy', true], ['enemy', 'send']]);
  assert.equal(ui.enemy, ui.enemyParty[1]);
  ui.close();
});
