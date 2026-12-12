import { drawBattleScenery } from './battleScenery.js';

const SIDES = ['enemy', 'player'];
const BALL = ['  ddd  ', ' drrrd ', 'drlrrrd', 'dddwddd', 'dwwdwwd', ' dwwwd ', '  ddd  '];
const INK = { d: '#353547', r: '#d64b43', l: '#ff9980', w: '#fff2d5' };

function dot(ctx, color, x, y, w = 1, h = w) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
}

function ball(ctx, point, tilt = 0) {
  BALL.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = INK[row[x]];
      if (color) dot(ctx, color, point.x + x - 3 + (3 - y) * tilt, point.y + y - 3);
    }
  });
}

function projectile(from, to, t, arc = 0) {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t - 4 * arc * t * (1 - t),
  };
}

function spark(ctx, x, y, size, color) {
  dot(ctx, color, x - size, y, size * 2 + 1, 1);
  dot(ctx, color, x, y - size, 1, size * 2 + 1);
  dot(ctx, '#fffbe8', x, y);
}

function burst(ctx, target, t, color) {
  const radius = 2 + t * 16;
  if (t < 0.35) spark(ctx, target.x, target.y, 6, '#fffbe8');
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    spark(ctx, target.x + Math.cos(angle) * radius, target.y + Math.sin(angle) * radius,
      t < 0.65 ? 2 : 1, color);
  }
}

// Paint on a low-resolution transparent plane shared by both battle positions.
export function drawMoveEffect(ctx, { kind, color }, from, target, t) {
  if (kind === 'beam') {
    if (t > 0.62) burst(ctx, target, (t - 0.62) / 0.38, color);
    const head = Math.min(1, t / 0.72), tail = Math.max(0, (t - 0.28) / 0.72);
    const length = Math.max(1, Math.ceil(Math.hypot(target.x - from.x, target.y - from.y)));
    for (let i = Math.ceil(tail * length); i <= head * length; i++) {
      const p = projectile(from, target, i / length);
      dot(ctx, color, p.x - 1, p.y - 2, 3, 5);
      dot(ctx, '#fff6cf', p.x, p.y);
    }
  } else if (kind === 'slash') {
    const sign = from.x < target.x ? 1 : -1;
    for (let i = Math.round(t * 12); i <= Math.min(16, Math.round(t * 26) + 3); i++) {
      dot(ctx, color, target.x + (i - 8) * sign, target.y + 7 - i, 3, 3);
      dot(ctx, '#fffbe8', target.x + (i - 8) * sign, target.y + 7 - i, 2, 1);
    }
    if (t > 0.35) burst(ctx, target, (t - 0.35) / 0.65, color);
  } else {
    const rise = kind === 'buff' ? -1 : 1;
    for (let i = 0; i < 5; i++) {
      const phase = (t + i * 0.18) % 1;
      const x = target.x + (i - 2) * 4, y = target.y + rise * (phase - 0.5) * 28;
      dot(ctx, color, x, y, 2, 2);
      dot(ctx, color, x - 2, y - 2 * rise, 2, 2);
      dot(ctx, color, x + 2, y - 2 * rise, 2, 2);
      dot(ctx, '#fffbe8', x, y);
    }
  }
}

export class BattlePresentation {
  constructor(doc) {
    this.effects = doc.getElementById('battle-effects');
    if (!this.effects) return;
    this.ctx = this.effects.getContext('2d');
    this.backdrop = doc.getElementById('battle-scenery');
    this.actors = {};
    this.sprites = {};
    this.trainers = {};
    this.shadows = {};
    this.platforms = [];
    this.bodyHeight = { player: 40, enemy: 40 };
    // ROM sprites are centered on a 96x96 cell, with species-specific padding.
    this.probe = doc.createElement('canvas');
    this.probe.width = this.probe.height = 96;
    this.probeCtx = this.probe.getContext('2d', { willReadFrequently: true });
    for (const side of SIDES) {
      this.actors[side] = doc.getElementById(`battle-actor-${side}`);
      this.sprites[side] = doc.getElementById(`battle-${side}-sprite`);
      this.trainers[side] = doc.getElementById(`battle-${side}-trainer`);
      this.shadows[side] = this.actors[side].querySelector('.battle-shadow');
      this.platforms.push(doc.getElementById(`battle-platform-${side}`));
      this.sprites[side].addEventListener('load', () => this._groundSprite(side));
    }
  }

  _groundSprite(side) {
    const ctx = this.probeCtx;
    ctx.clearRect(0, 0, 96, 96);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.sprites[side], 0, 0, 96, 96);
    const rgba = ctx.getImageData(0, 0, 96, 96).data;
    let left = 96, right = -1, top = 96, bottom = -1;
    for (let i = 3; i < rgba.length; i += 4) {
      if (!rgba[i]) continue;
      const pixel = (i - 3) / 4, x = pixel % 96, y = Math.floor(pixel / 96);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (bottom < top) return;
    this.bodyHeight[side] = bottom - top + 1;
    const style = this.actors[side].style;
    style.setProperty('--body-height', this.bodyHeight[side]);
    style.setProperty('--bottom-pad', 95 - bottom);
    style.setProperty('--center-x', Math.round((left + right + 1) / 2));
    style.setProperty('--footprint', Math.max(12, Math.round((right - left + 1) * 0.76)));
  }

  _pose(side, pose) {
    this.actors[side].dataset.pose = pose;
  }

  _point(side, ground = false) {
    const plane = this.effects.getBoundingClientRect();
    const scale = Math.max(2, Math.round(plane.height / 192));
    const w = Math.ceil(plane.width / scale), h = Math.ceil(plane.height / scale);
    if (this.effects.width !== w || this.effects.height !== h) {
      this.effects.width = w;
      this.effects.height = h;
    }
    const shadow = this.shadows[side].getBoundingClientRect();
    const actor = this.actors[side].getBoundingClientRect();
    const body = ground ? 0 : this.bodyHeight[side] * this.sprites[side].offsetWidth / 96 / 2;
    return {
      x: (actor.left + actor.width / 2 - plane.left) * w / plane.width,
      y: (shadow.top + shadow.height / 2 - body - plane.top) * h / plane.height,
    };
  }

  // Only one beat plays at a time. Closing a battle settles its pending beat immediately.
  _play(ms, paint, ready) {
    return new Promise((resolve) => {
      const start = performance.now();
      let frame;
      this.cancelBeat = () => {
        cancelAnimationFrame(frame);
        resolve(false);
      };
      const tick = (now) => {
        const t = Math.max(0, Math.min(1, (now - start) / ms));
        this.ctx.clearRect(0, 0, this.effects.width, this.effects.height);
        if (t >= 1 || ready?.()) {
          this.cancelBeat = null;
          resolve(true);
        } else {
          paint?.(t);
          frame = requestAnimationFrame(tick);
        }
      };
      frame = requestAnimationFrame(tick);
    });
  }

  stop() {
    this.cancelBeat?.();
    this.cancelBeat = null;
    if (this.effects) this.ctx.clearRect(0, 0, this.effects.width, this.effects.height);
  }

  async intro(biome, trainer, trainerId, playerId, onSendOut) {
    drawBattleScenery(biome, this.backdrop, this.platforms);
    for (const side of SIDES) this._pose(side, 'waiting');
    this.trainers.player.src = `/api/overworld-sprites/${playerId}/sheet.png`;
    if (trainer) this.trainers.enemy.src = `/api/overworld-sprites/${trainerId}/sheet.png`;
    const images = [this.sprites.player, this.sprites.enemy, this.trainers.player];
    if (trainer) images.push(this.trainers.enemy);
    if (!await this._play(850, null, () => images.every((img) => img.complete))) return false;
    this._pose('enemy', trainer ? 'trainer' : 'wild');
    this._pose('player', 'trainer');
    if (!await this._play(460)) return false;
    if (trainer) {
      onSendOut('enemy');
      if (!await this.sendOut('enemy', true)) return false;
    } else this._pose('enemy', 'idle');
    onSendOut('player');
    return this.sendOut('player', true);
  }

  async sendOut(side, trainerPresent = false) {
    if (!this.effects) return true;
    const to = this._point(side);
    const from = { x: to.x + (side === 'player' ? -36 : 36), y: to.y + 6 };
    if (trainerPresent) {
      const hand = this.trainers[side].parentElement.getBoundingClientRect();
      const plane = this.effects.getBoundingClientRect();
      from.x = (hand.left + hand.width * (side === 'player' ? 0.72 : 0.28) - plane.left) * this.effects.width / plane.width;
      from.y = (hand.top + hand.height * 0.56 - plane.top) * this.effects.height / plane.height;
    }
    this._pose(side, trainerPresent ? 'throw' : 'waiting');
    if (!await this._play(310, (t) => ball(this.ctx, projectile(from, to, t, 17)))) return false;
    this._pose(side, 'release');
    if (!await this._play(280, (t) => burst(this.ctx, to, t, '#ffe69a'))) return false;
    this._pose(side, 'idle');
    return true;
  }

  async attack(side, effect) {
    if (!this.effects) return true;
    const from = this._point(side), to = this._point(effect.target);
    const damaging = effect.kind === 'slash' || effect.kind === 'beam';
    if (damaging) this._pose(side, effect.kind === 'slash' ? 'lunge' : 'charge');
    if (!await this._play(damaging ? 120 : 60)) return false;
    const hitTime = effect.kind === 'beam' ? 0.64 : 0.12;
    if (!await this._play(effect.kind === 'slash' ? 260 : 440, (t) => {
      if (damaging && t >= hitTime) this._pose(effect.target, 'hit');
      drawMoveEffect(this.ctx, effect, from, to, t);
    })) return false;
    this._pose(side, 'idle');
    this._pose(effect.target, 'idle');
    return true;
  }

  async withdraw(side, fainted) {
    if (!this.effects) return true;
    this._pose(side, fainted ? 'faint' : 'recall');
    if (!await this._play(fainted ? 380 : 200)) return false;
    this._pose(side, 'waiting');
    return true;
  }

  async capture(caught) {
    if (!this.effects) return true;
    const from = this._point('player'), target = this._point('enemy'), floor = this._point('enemy', true);
    floor.y -= 3;
    if (!await this._play(420, (t) => ball(this.ctx, projectile(from, target, t, 25)))) return false;
    this._pose('enemy', 'recall');
    if (!await this._play(240, (t) => {
      if (t < 0.6) burst(this.ctx, target, t / 0.6, '#ffdc96');
      ball(this.ctx, projectile(target, floor, t * t));
    })) return false;
    this._pose('enemy', 'waiting');
    const shakes = caught ? 3 : 2;
    if (!await this._play(420 * shakes, (t) => {
      const phase = (t * shakes) % 1;
      const tilt = phase < 0.58 ? Math.sin(phase * Math.PI * 2 / 0.58) * 0.5 : 0;
      ball(this.ctx, floor, tilt);
    })) return false;
    if (!caught) {
      this._pose('enemy', 'release');
      if (!await this._play(260, (t) => burst(this.ctx, target, t, '#fff1a4'))) return false;
      this._pose('enemy', 'idle');
      return true;
    }
    if (!await this._play(420, (t) => {
      ball(this.ctx, floor);
      for (const dx of [-1, 0, 1]) {
        spark(this.ctx, floor.x + dx * (5 + 11 * t), floor.y - 6 - t * (dx ? 8 : 14), t < 0.7 ? 2 : 1, '#ffdb62');
      }
    })) return false;
    ball(this.ctx, floor);
    return true;
  }
}
