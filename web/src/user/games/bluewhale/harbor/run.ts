import {
  cards,
  cardIds,
  isBoss,
  isMajor,
  modes,
  watchSeconds,
  type BossId,
  type Card,
  type CargoId,
  type ContractKind,
  type EnemyId,
  type Mode,
} from './content';
import type { Hazard } from './attacks';
import type { Point, ViewSize } from './camera';
import type { ArcadeCue } from './effects';

export type { Point } from './camera';
export const hitGrace = 0.77;
export const impactDuration = 0.34;
export type Choice = Card | 'repair' | 'boost' | 'haul';
export const supplies = {
  repair: {
    name: '紧急维修',
    tag: '补给',
    glyph: '✚',
    detail: '当场抢修 45 点生命。「船板敲敲补补，还能再战三百回合！」',
  },
  boost: {
    name: '热插拔芯片',
    tag: '补给',
    glyph: 'ϟ',
    detail: '本航次基础伤害再涨 8%。「带电硬怼一块算力条，猛就完事了！」',
  },
  haul: {
    name: '金色货单',
    tag: '补给',
    glyph: '◇',
    detail: '当场入账 600 分。「顺手签收一单加急件，夜班绩效稳了！」',
  },
};

export const choiceInfo = (id: Choice) =>
  id in supplies ? supplies[id as keyof typeof supplies] : cards[id as Card];
export interface Foe extends Point {
  id: number;
  kind: EnemyId;
  hp: number;
  maxHp: number;
  age: number;
  seed: number;
  flash: number;
  next: number;
  tuning: { tier: number };
}
export interface Shot extends Point {
  id: number;
  vx: number;
  vy: number;
  whale: boolean;
}
export interface Drop extends Point {
  id: number;
  value: number;
}
export interface Cargo extends Point {
  id: number;
  kind: CargoId;
}
export interface Effect extends Point {
  kind: 'arc' | 'burst' | 'text' | 'wake' | 'shock' | 'net' | 'callout';
  tx: number;
  ty: number;
  text: string;
  color: string;
  life: number;
  length: number;
}
export interface HarborContract extends Point {
  kind: ContractKind;
  radius: number;
  hold: number;
  goal: number;
  ttl: number;
}

// All writable combat state belongs to the shared simulation. The renderer keeps
// stable entity objects for interpolation and projects labels from its last frame.
export class Run {
  declare mode: Mode;
  declare phase: 'play' | 'pick' | 'won' | 'lost' | 'returned';
  player: Point = { x: 0, y: 0 };
  declare heading: Point;
  declare dashFrom: Point;
  declare viewport: ViewSize;
  ranks = Object.fromEntries(cardIds.map((id) => [id, 0])) as Record<Card, number>;
  foes: Foe[] = [];
  shots: Shot[] = [];
  drops: Drop[] = [];
  cargo: Cargo[] = [];
  effects: Effect[] = [];
  hazards: Hazard[] = [];
  declare contract?: HarborContract;
  declare winner?: BossId;
  declare bossesDown: number;
  declare elitesDown: number;
  declare dodges: number;
  declare hp: number;
  declare maxHp: number;
  declare time: number;
  declare xp: number;
  declare level: number;
  declare kills: number;
  declare score: number;
  declare facing: number;
  declare moving: boolean;
  declare hurt: number;
  declare impactLeft: number;
  declare impactAngle: number;
  declare impactGuarded: boolean;
  declare hpLost: number;
  declare chargeGlow: number;
  declare pulse: number;
  declare angle: number;
  declare dashLeft: number;
  declare dashCharges: number;
  declare dashRecharge: number;
  declare overdrive: number;
  declare thinkMeter: number;
  declare thinkLeft: number;
  declare lootNotice: string;
  declare lootTime: number;
  declare banner: string;
  declare bannerTime: number;
  declare choices: Choice[];
  declare nextOrder: number;
  declare needed: number;
  declare power: number;
  sounds = new Set<ArcadeCue>();
  private localMessage?: { text: string; expires: number };
  get route() {
    return modes[this.mode];
  }
  get majors() {
    return this.foes.filter((f) => f.hp > 0 && isMajor(f.kind));
  }
  get leadFoe() {
    const majors = this.majors;
    return majors.find((f) => isBoss(f.kind)) ?? majors[0];
  }
  get hasBoss() {
    return this.foes.some((f) => f.hp > 0 && isBoss(f.kind));
  }
  get stage() {
    if (this.nextOrder > 0) {
      const tally = '首领 ' + this.bossesDown + '/' + this.route.watches;
      if (this.mode === 'express') return tally;
      const watch =
        this.leadFoe?.tuning.tier ??
        Math.min(this.route.watches, 1 + Math.floor(this.time / watchSeconds));
      return '第' + watch + '班 · ' + tally;
    }
    return this.time >= this.route.normal3
      ? '幻觉回流'
      : this.time >= this.route.normal2
        ? '限流潮汐'
        : '外港引航';
  }
  get ringRadius() {
    return 44 + this.ranks.radius * 12;
  }
  get dashCooldown() {
    return 4.2 - 0.6 * this.ranks.reflux;
  }
  get maxCharges() {
    return 1 + this.ranks.twin;
  }
  ringPositions(center = this.player, angle = this.angle) {
    return this.rings(center, angle, this.ranks.orbit, this.ringRadius);
  }
  innerRingPositions(center = this.player, angle = this.angle) {
    return this.ranks.paged && this.ranks.orbit
      ? this.rings(center, -angle * 1.45, Math.max(2, this.ranks.orbit), this.ringRadius * 0.56)
      : [];
  }
  private rings(center: Point, angle: number, count: number, radius: number) {
    return Array.from({ length: count }, (_, i) => ({
      x: center.x + Math.cos(angle + (2 * Math.PI * i) / count) * radius,
      y: center.y + Math.sin(angle + (2 * Math.PI * i) / count) * radius,
    }));
  }
  message(text: string, seconds = 3) {
    this.localMessage = { text, expires: this.time + seconds };
    this.showLocalMessage();
  }
  showLocalMessage() {
    if (this.localMessage && this.localMessage.expires > this.time) {
      this.banner = this.localMessage.text;
      this.bannerTime = this.localMessage.expires - this.time;
    } else {
      this.localMessage = undefined;
    }
  }
}
