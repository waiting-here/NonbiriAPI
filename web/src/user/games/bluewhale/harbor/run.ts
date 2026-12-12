import {
  cards,
  cardIds,
  elapsedSeconds,
  secondsLeft,
  isBoss,
  isMajor,
  modes,
  type MajorId,
  type BossId,
  type Card,
  type CargoId,
  type ContractKind,
  type EnemyId,
  type Mode,
} from './content';
import type { InkPool } from './ink';
import type { Hazard } from './attacks';
import type { Point, ViewSize } from './camera';
import type { Mailbag } from './mail';
import type { ShieldWave } from './shield-wave-art';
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
    detail: '当场回 45 血。船医递来一卷电工胶带，保修到下个浪头。',
  },
  boost: {
    name: '热插拔芯片',
    tag: '补给',
    glyph: 'ϟ',
    detail: '本航次基础伤害 +8%。新芯片刚插上，宿舍跳闸了。',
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
export type BuildId = 'salvo' | 'circuit' | 'wake';
export const trialBuilds = {
  salvo: {
    name: '弹幕',
    title: '弹幕倾泻',
    tag: '远程火力',
    glyph: '»',
    quip: '五连发金弹正面糊脸，站远点照样把首领血条当拉面嗦！',
    starter: [
      'chain',
      'volley',
      'volley',
      'pierce',
      'volley',
      'fp8',
      'fp8',
      'clock',
      'volley',
      'fp8',
      'clock',
    ],
    order: ['volley', 'fp8', 'clock', 'echo', 'openweight', 'pierce'],
  },
  circuit: {
    name: '环链',
    title: '环链电网',
    tag: '走位刮削',
    glyph: '◎',
    quip: '外圈电弧自动索敌、贴身刀环高速修脚，专治多动症恶霸！',
    starter: [
      'orbit',
      'orbit',
      'chain',
      'orbit',
      'volley',
      'radius',
      'chain',
      'radius',
      'fp8',
      'chain',
      'fp8',
    ],
    order: ['orbit', 'chain', 'radius', 'paged', 'route', 'fp8', 'volley'],
  },
  wake: {
    name: '冲刺',
    title: '穿浪破阵',
    tag: '擦弹暴击',
    glyph: '✶',
    quip: '自带 HBM 防弹钢板，穿红圈白嫖算力，一尾巴把首领撞懵！',
    starter: [
      'jets',
      'reflux',
      'wake',
      'jets',
      'wake',
      'breaker',
      'reflux',
      'trawl',
      'volley',
      'volley',
      'hull',
    ],
    order: ['jets', 'wake', 'reflux', 'breaker', 'trawl', 'twin', 'hull', 'volley', 'fp8'],
  },
} as const;
export interface EscortBeacon extends Point {
  index: number;
  name: string;
  radius: number;
  status: 'pending' | 'docking' | 'rescued' | 'missed';
}
export interface BoatThreat {
  id: number;
  owner: number;
  from: Point;
  warning: number;
  left: number;
  kind: 'ram' | 'elite' | 'boss';
}
export interface EscortState {
  boat: Point & {
    hp: number;
    maxHp: number;
    heading: number;
    flash: number;
    shield: number;
    maxShield: number;
    overload: number;
    disruptLeft: number;
  };
  beacons: EscortBeacon[];
  pier: Point & { name: string; radius: number };
  leg: number;
  legSpeed: number;
  phase: 'sailing' | 'docking' | 'arrived';
  windowLeft: number;
  windowMax: number;
  boarded: number;
  boardGoal: number;
  rescued: number;
  threats: BoatThreat[];
  ramIn: number;
  patrolIn: number;
  blockadeSpawned: boolean;
  failReason?: 'empty' | 'sunk';
}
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
  exposed: number;
  shield: number;
  frenzy: number;
  committed: number;
  lunge: boolean;
  boatHunter: boolean;
  flashShieldLeft: number;
  waveState: number;
  mail?: Mailbag;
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
  tier: number;
}
export interface Cargo extends Point {
  id: number;
  kind: CargoId;
  expiresIn: number;
}
export interface Effect extends Point {
  kind: 'arc' | 'burst' | 'text' | 'wake' | 'shock' | 'net' | 'callout' | 'bark' | 'mailSpeech';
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
  declare phase: 'play' | 'loadout' | 'intermission' | 'pick' | 'won' | 'lost' | 'returned';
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
  challenge = 0;
  dangerZone = -1;
  warningZone = -1;
  declare anchor: Point | null;
  declare cablePull: { from: Point; to: Point; start: number; duration: number } | null;
  declare cableCut: boolean;
  declare canCutCable: boolean;
  declare venting: number;
  declare steamBarkUntil: number;
  shieldWaves: ShieldWave[] = [];
  mailFish?: Foe;
  get canDash() {
    return this.phase === 'play' && !this.cablePull && this.dashCharges > 0 && this.dashLeft === 0;
  }
  voices: { kind: MajorId; text: string }[] = [];
  lineup: Pick<Foe, 'id' | 'kind'>[] = [];
  declare escort?: EscortState;
  inkPools: InkPool[] = [];
  darkInk: number[] = [];
  lightInk: number[] = [];
  inkLoad = 0;
  inkStatus = '';
  scoreReward = { gain: 0, until: 0 };
  declare nextArrival: number;
  declare nextRole: string;
  declare nextBoss?: BossId;
  declare pendingUpgrades: number;
  declare difficulty: number;
  get rivalSlots() {
    return this.lineup.length ? this.lineup : this.majors;
  }
  get hasInk() {
    return !!(this.darkInk.length || this.inkPools.length || this.inkLoad);
  }
  get canDive() {
    return this.mode === 'voyage' && this.phase === 'won' && this.bossesDown === 4;
  }
  declare resultScore: number;
  get cleared() {
    return this.bossesDown;
  }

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
  get powerText() {
    const value = this.power;
    if (value < 1e12) return value.toLocaleString('zh-CN');
    if (value < Number.MAX_VALUE) return value.toExponential(2);
    const r = this.ranks;
    const log =
      Math.log10(96 + this.kills * 0.8 + this.score * 0.012 + this.dodges * 18) +
      (this.level - 1) * Math.log10(1.39) +
      Math.log10(1 + 0.15 * (r.echo + r.route + r.paged + r.offpeak + 2 * r.openweight));
    return (10 ** (log - Math.floor(log))).toFixed(2) + 'e+' + Math.floor(log);
  }
  get stage() {
    if (this.mode === 'bossrush') {
      const idx = Math.min(10, this.bossesDown + 1);
      return '第 ' + idx + '/10 战 · 首领连战';
    }
    if (this.mode === 'escort' && this.escort) {
      const e = this.escort;
      const prefix = '已救 ' + e.rescued + '/3';
      if (e.phase === 'docking') {
        return (
          prefix +
          ' · 接人 ' +
          elapsedSeconds(e.boarded) +
          '/' +
          e.boardGoal +
          's（剩 ' +
          secondsLeft(e.windowLeft) +
          's）'
        );
      }
      const dest = e.leg < 3 ? e.beacons[e.leg].name.slice(0, 4) : '内湾码头';
      return prefix + ' · 驶向' + dest;
    }
    const watch =
      this.mode === 'endless'
        ? '深潜 ' + (this.cleared + 1) + ' 班'
        : '第 ' + (this.cleared + 1) + ' 班';
    const lead = this.leadFoe;
    if (lead) return watch + (isBoss(lead.kind) ? ' · 首领战' : ' · 精英战');
    return (
      watch +
      ' · ' +
      (this.nextRole === 'elite' ? '精英' : '首领') +
      ' ' +
      secondsLeft(this.nextArrival - this.time) +
      ' 秒'
    );
  }
  get ringRadius() {
    return 44 + this.ranks.radius * 12 + this.ranks.magnet * 6;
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
