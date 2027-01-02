import { type Area, arrangeGarden, type Spot } from './arrange';
import { type Bloom, linkCount } from './bloom';
import {
  type BloomTheme,
  type Curve,
  clamp,
  drawFallen,
  drawImports,
  drawPetals,
  drawSeeds,
  drawStem,
  type FlowerView,
  HEART,
  importCurve,
  mix,
  petalFills,
  petalSize,
  pointOnCurve,
  seedPoint,
  seenAngle,
  smooth,
  traceCurve,
  wrapAngle,
} from './draw';
import { type Flower, type Petal, TAU } from './flower';
import { LabelBoard, type LabelSide, type LabelSpot, type LabelStyle } from './labels';
import { type Neighbour, neighboursOf } from './neighbours';
import { FADED, type PetalDye } from './paint';
import { swatch } from './palette';
import type { GardenFlower, Place } from './places';
import {
  flowersOutside,
  type GardenReach,
  gardenReach,
  isLit,
  type Reach,
  type ReachTie,
  type Spread,
} from './reach';
import { type Box, endOfPath, isCrossed } from './room';

/**
 * Flowers that only set the mood for the words beside them: they have no names,
 * and nothing in them can be opened.
 */
export interface Mood {
  /** How far a petal is open. `around` goes from 0 to 1, clockwise from the top. */
  readonly open: (around: number, index: number) => number;
  readonly isFaded: boolean;
}

/** What the stage shows. It works out by itself how to get there from what it showed before. */
export interface Scene {
  readonly place: Place;
  readonly file: number | null;
  /** Files found by a search; everything else steps back. */
  readonly found: ReadonlySet<number> | null;
  /** Files that a person chose to light up, petal by petal and also in a garden. */
  readonly picked: ReadonlySet<number> | null;
  /**
   * Files that are gone, as petals on the ground. Each has a file that grew next to it, to
   * lie under its flower, or `null`.
   */
  readonly fallen: readonly (number | null)[];
  /** What a change to the open file reaches, instead of its own imports. */
  readonly spread: Spread | null;
  /** `null` gives petals the colours of their flower. */
  readonly dye: PetalDye | null;
  readonly mood: Mood | null;
}

/** Space reserved on desktop for the column of neighbouring flowers and their labels. */
const DOOR_COLUMN_WIDTH = 112;
const NUMBER_FORMAT = new Intl.NumberFormat();

type PetalLight = 'focus' | 'near' | 'dim';
/** The canvas covers more than the free area, so stems and labels can run past it. */
export interface StageSize {
  readonly width: number;
  readonly height: number;
  readonly ratio: number;
  readonly area: Area;
  readonly compact: boolean;
}

export interface StageEvents {
  readonly onOpenFlower: (garden: Place, flower: GardenFlower) => void;
  readonly onOpenFile: (file: number) => void;
  /** The petal under the pointer changed; `null` when there is none. */
  readonly onPointFile: (file: number | null) => void;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

interface Circle extends Point {
  readonly radius: number;
}

interface Travel {
  readonly garden: Place;
  readonly flower: GardenFlower;
  readonly startedAt: number;
  /** Where the flower is, or ends up, when it is the open one. */
  readonly open: Circle;
  readonly back: boolean;
  /** A garden inside a garden: the flower opens into more flowers. */
  readonly nested: boolean;
}

interface OpenFlower {
  readonly place: Place;
  readonly flower: Flower;
  readonly openness: Float32Array;
  readonly alpha: Float32Array;
  readonly neighbours: Map<number | null, readonly Neighbour[]>;
  /** The flowers next door that a change reaches as well. */
  outside: { readonly of: Spread['route'] | Reach; readonly all: readonly Neighbour[] } | null;
  bornAt: number;
  /** Every petal is as far open as it will be. */
  isAtRest: boolean;
  turn: number;
  lens: number;
  lensAngle: number;
  circle: Circle | null;
  /** A repository can have thousands of seeds, so they are drawn once as well. */
  seeds: Picture | null;
}

interface Picture {
  readonly canvas: HTMLCanvasElement;
  readonly key: string;
}

interface StandingFlower extends Circle {
  readonly sway: number;
  readonly grown: number;
  readonly alpha: number;
}

const TRAVEL_MS = 760;
/** Time spent drawing garden pictures in one frame; the rest wait for the next. */
const PICTURE_BUDGET_MS = 9;
/** Room around a picture for the tips of its petals. */
const PICTURE_MARGIN = 1.03;
/** How far seeds reach, as a share of the radius. */
const SEED_REACH = 0.78;
/** Radius of the ring around the seed of the open file, in pixels. */
const SEED_MARK = 9;
const FULL_LENS = 4.5;
/** How far a petal opens, as a share of its length. */
const OPENNESS: Readonly<Record<PetalLight, number>> = { focus: 1.12, near: 1, dim: 0.42 };
/** Room kept around the close-up of an open file: above, for its name below, and for names beside. */
const CLOSE_UP_TOP = 8;
const CLOSE_UP_NAME = 40;
const CLOSE_UP_SIDE = 40;
const FRAME_SAMPLES = 240;
/** Dots on the lines inside one flower; more of them look like noise. */
const MAX_DOTS = 48;
/** Ways between flowers that stay bold when a change takes more than this; the rest fade. */
const BOLD_TIES = 10;
/** Between the names of a route that stand in one column. */
const TAG_GAP = 32;
/** Lines between flowers drawn at once. */
const MAX_TIES = 46;
/** Radians a garden flower turns at the end of its sway. */
const SWAY_TURN = 0.045;
/** How long a flower takes to grow, and how close to its goal a petal counts as there. */
const GROWN_MS = 1300;
const AT_REST = 0.002;
/** How strongly anything shows that a search or a change does not touch. */
const GHOST = { dark: 0.28, light: 0.15 };
const ghostOf = (theme: BloomTheme): number => (theme.dark ? GHOST.dark : GHOST.light);

/** More petals on the ground than this cannot be told apart; the page has every name. */
const MAX_FALLEN = 60;
/** How far below the free area fallen petals lie, where there is nothing else. */
const GROUND = { wide: 14, compact: -4 };

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Draws a `Bloom` and answers the pointer. It owns the canvas and every
 * animation; React only tells it what to show. Nothing here is reachable with a
 * keyboard, so each event must have a counterpart in the page.
 */
export class Stage {
  readonly #ctx: CanvasRenderingContext2D;
  readonly #fills: Readonly<Record<'light' | 'dark', readonly CanvasGradient[]>>;
  readonly #pictures = new Map<GardenFlower, Picture>();
  readonly #doorPictures = new Map<GardenFlower, Picture>();
  /** Flowers with only some petals lit: what a change has reached, or what was picked. */
  readonly #spreadPictures = new Map<GardenFlower, Picture>();
  #gardenReach: { place: Place; reach: Reach; seen: GardenReach } | null = null;
  #gardenPick: {
    readonly place: Place;
    readonly picked: ReadonlySet<number>;
    readonly prepared: GardenSpread;
  } | null = null;
  /** Counts the picks, so that two of them never share a picture. */
  #picks = 0;
  readonly #gardenSpreads = new WeakMap<Place, { spread: Spread; prepared: GardenSpread }>();
  #routeSegments = 0;
  readonly #spots = new WeakMap<Place, { key: string; spots: readonly Spot[] }>();
  readonly #frameTimes: number[] = [];
  #litCache: {
    readonly place: Place;
    readonly found: ReadonlySet<number> | null;
    readonly lit: ReadonlySet<number> | null;
  } | null = null;
  #destroyed = false;
  #frames = 0;
  #scene: Scene | null = null;
  #closeUp: {
    open: OpenFlower;
    file: number;
    size: StageSize;
    spread: Spread | null;
    circle: Circle;
  } | null = null;
  #markedSeeds: number[] = [];
  #size: StageSize | null = null;
  #theme: BloomTheme | null = null;
  #still = false;
  #travel: Travel | null = null;
  #open: OpenFlower | null = null;
  #sproutedAt = 0;
  #pointer: Point | null = null;
  #hovered: Petal | null = null;
  /** A file somebody points at outside the canvas, such as an import in the code. */
  #marked: number | null = null;
  #pointedFile: number | null = null;
  #hoveredFlower: GardenFlower | null = null;
  readonly #lift = new Map<GardenFlower, number>();
  #standing: readonly StandingFlower[] = [];
  #doors: readonly (Circle & { readonly neighbour: Neighbour })[] = [];
  #lastFrameAt = 0;
  #request = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly bloom: Bloom,
    private readonly events: () => StageEvents,
  ) {
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('This browser cannot draw on a canvas');
    this.#ctx = ctx;
    this.#fills = { light: petalFills(ctx, false), dark: petalFills(ctx, true) };
  }

  destroy(): void {
    this.#destroyed = true;
    cancelAnimationFrame(this.#request);
    this.#request = 0;
    const caches = [this.#pictures, this.#doorPictures, this.#spreadPictures];
    for (const picture of caches.flatMap((cache) => [...cache.values()])) {
      picture.canvas.width = 0;
      picture.canvas.height = 0;
    }
    if (this.#open?.seeds != null) {
      this.#open.seeds.canvas.width = 0;
      this.#open.seeds.canvas.height = 0;
    }
    for (const cache of caches) cache.clear();
    this.#lift.clear();
    this.#open = null;
    this.#travel = null;
    this.#litCache = null;
    this.#gardenReach = null;
  }

  /** Draws again soon. Animated scenes keep themselves going. */
  refresh(): void {
    if (this.#destroyed || this.#request !== 0) return;
    this.#request = requestAnimationFrame((time) => {
      this.#request = 0;
      if (!this.#destroyed) this.#frame(time);
    });
  }

  resize(size: StageSize): void {
    if (this.#destroyed) return;
    this.#size = size;
    this.canvas.width = Math.max(0, Math.round(size.width * size.ratio));
    this.canvas.height = Math.max(0, Math.round(size.height * size.ratio));
    if (this.#travel?.back) this.#open = null;
    this.#travel = null;
    if (this.#open !== null) this.#open.circle = null;
    this.refresh();
  }

  setTheme(theme: BloomTheme): void {
    if (this.#destroyed) return;
    this.#theme = theme;
    this.refresh();
  }

  /** Reduced motion: every change lands at once, and nothing moves while it is on. */
  setStill(still: boolean): void {
    if (this.#destroyed) return;
    this.#still = still;
    this.refresh();
  }

  show(scene: Scene): void {
    if (this.#destroyed) return;
    const before = this.#scene;
    this.#scene = scene.mood?.isFaded === true ? { ...scene, dye: FADED } : scene;
    if (before?.place !== scene.place) this.#go(before?.place ?? null, scene.place);
    // The flower turns under a pointer that has not moved, which is not pointing.
    if (before?.file !== scene.file) this.#pointer = null;
    this.#raiseReached(before?.spread ?? null, scene);
    this.refresh();
  }

  /** A flower nods when a change gets further into it. */
  #raiseReached(before: Spread | null, { place, spread }: Scene): void {
    if (this.#still || place.garden === null || spread === null || spread.route !== null) return;
    if (before?.reach !== spread.reach || before.upTo >= spread.upTo) return;
    const { flowers } = this.#reachIn(place, spread.reach);
    for (const flower of place.garden.flowers) {
      if ((flowers[flower.index]?.atStep[spread.upTo] ?? 0) > 0) this.#lift.set(flower, 1);
    }
  }

  setPointer(point: Point | null): void {
    // Flowers that only set the mood do not answer: a petal that opens would tell the wrong progress.
    if (this.#destroyed || this.#scene?.mood != null) return;
    this.#pointer = point;
    this.refresh();
  }

  /** Lights up a file's petal, or the flower next door that holds it. */
  setMarked(file: number | null): void {
    if (this.#destroyed) return;
    this.#marked = file;
    this.refresh();
  }

  /** Opens whatever is under the point. */
  tap(point: Point): void {
    const scene = this.#scene;
    if (scene === null || scene.mood !== null || this.#travel !== null) return;
    if (scene.place.garden !== null) {
      const flower = this.#flowerAt(point);
      if (flower !== null) this.events().onOpenFlower(scene.place, flower);
      return;
    }
    const door = this.#doorAt(point);
    if (door !== null) {
      this.events().onOpenFlower(door.garden, door.flower);
      return;
    }
    const petal = this.#petalAt(point);
    if (petal !== null) this.events().onOpenFile(petal.file);
  }

  /** For tests and measurements: where things are, and how long frames took. */
  probe(): {
    readonly settled: boolean;
    /** Frames drawn so far, and how long the latest ones took. */
    readonly frames: number;
    readonly frameTimes: readonly number[];
    readonly flowers: readonly Point[];
    readonly petals: readonly (Point & { readonly file: number })[];
    /** The file whose petal is lit up. */
    readonly lit: number | null;
    /** Files whose seed has a ring around it. */
    readonly markedSeeds: readonly number[];
    /** Files here that stand out: a change reaches them, or they are on a route, or picked. */
    readonly reached: readonly number[];
    readonly routeSegments: number;
  } {
    const { place, spread, picked } = this.#scene ?? {};
    const open = this.#open;
    const view = open?.circle == null ? null : this.#viewOf(open, 1);
    const petals =
      open === null || view === null
        ? []
        : open.flower.petals.map((petal) => {
            const { angle } = seenAngle(view, petal.angle);
            const isOpen = Math.max(OPENNESS.dim, Math.min(1, open?.openness[petal.index] ?? 1));
            const reach = view.radius * (HEART + (1 - HEART) * petal.length * isOpen * 0.6);
            return {
              file: petal.file,
              x: view.x + Math.cos(angle) * reach,
              y: view.y + Math.sin(angle) * reach,
            };
          });
    return {
      settled: this.#travel === null && this.#isSettled(),
      frames: this.#frames,
      frameTimes: this.#frameTimes,
      flowers: this.#standing.map(({ x, y }) => ({ x, y })),
      petals,
      lit: this.#hovered?.file ?? null,
      markedSeeds: this.#markedSeeds,
      reached:
        place?.files.filter((file) =>
          spread == null ? (picked?.has(file) ?? false) : isLit(spread, file),
        ) ?? [],
      routeSegments: this.#routeSegments,
    };
  }

  // Moving between places

  #go(from: Place | null, to: Place): void {
    this.#hovered = null;
    this.#hoveredFlower = null;
    this.#pointer = null;
    this.#tellPointed(null);
    const now = performance.now();
    const step = to.trail.at(-1);
    const entered =
      from !== null && to.parent === from ? from.garden?.flowers[step ?? -1] : undefined;
    if (!this.#still && from !== null && entered !== undefined && this.#size !== null) {
      const nested = to.garden !== null;
      const { area } = this.#size;
      const open = nested
        ? {
            x: area.x + area.width / 2,
            y: area.y + area.height / 2,
            radius: Math.min(area.width, area.height) * 0.62,
          }
        : this.#circleFor(to);
      this.#travel = { garden: from, flower: entered, startedAt: now, open, back: false, nested };
      this.#standing = [];
      this.#openPlace(to, now, !nested);
      return;
    }
    const left =
      from !== null && from.parent === to && from.garden === null
        ? to.garden?.flowers[from.trail.at(-1) ?? -1]
        : undefined;
    if (!this.#still && from !== null && left !== undefined && this.#size !== null) {
      const open = this.#open?.circle ?? this.#circleFor(from);
      this.#travel = {
        garden: to,
        flower: left,
        startedAt: now,
        open,
        back: true,
        nested: false,
      };
      this.#sproutedAt = 0;
      return;
    }
    this.#travel = null;
    this.#openPlace(to, now, false);
  }

  #openPlace(place: Place, now: number, grown: boolean): void {
    if (place.garden !== null) {
      this.#open = null;
      this.#sproutedAt = now;
      return;
    }
    const flower = this.bloom.flower(place);
    this.#open = {
      place,
      flower,
      openness: new Float32Array(flower.petals.length).fill(grown ? 1 : 0),
      alpha: new Float32Array(flower.petals.length).fill(1),
      neighbours: new Map(),
      outside: null,
      bornAt: grown ? Number.NEGATIVE_INFINITY : now,
      isAtRest: false,
      turn: pictureTurn(place),
      lens: 0,
      lensAngle: 0,
      circle: null,
      seeds: null,
    };
  }

  // Where things stand

  #circleFor(place: Place): Circle {
    const size = this.#size;
    if (size === null) return { x: 0, y: 0, radius: 1 };
    const { area, compact } = size;
    if (this.#scene?.mood != null) {
      // The petals keep clear of the edges, and the stem has something to stand on.
      const radius = Math.min(area.width / 2 - 12, area.height * (compact ? 0.42 : 0.4));
      return {
        x: area.x + area.width / 2,
        y: area.y + area.height * (compact ? 0.45 : 0.46),
        radius: Math.max(40, radius),
      };
    }
    if (compact) {
      return {
        x: area.x + area.width / 2,
        y: area.y + area.height * 0.48,
        radius: Math.min(area.width, area.height) * 0.4,
      };
    }
    // Neighbouring flowers stand at the right edge.
    const side = place.parent === null ? 6 : DOOR_COLUMN_WIDTH;
    const width = area.width - side;
    return {
      x: area.x + width / 2,
      y: area.y + area.height / 2,
      radius: Math.max(60, Math.min(width / 2 - 34, area.height / 2 - 36)),
    };
  }

  /**
   * An open file folds the petals it is not tied to, so on a small screen the
   * flower grows into the room they leave, down to the file's name.
   */
  #closeUpOf(
    open: OpenFlower,
    file: number,
    focus: Petal | null,
    light: ((petal: Petal) => PetalLight) | null,
  ): Circle {
    const size = this.#size;
    const usual = this.#circleFor(open.place);
    const spread = this.#scene?.spread ?? null;
    const cached = this.#closeUp;
    if (
      cached?.open === open &&
      cached.file === file &&
      cached.size === size &&
      cached.spread === spread
    )
      return cached.circle;
    if (size === null || light === null) return usual;
    const { area } = size;
    const view: FlowerView = {
      ...this.#viewOf(open, 1, { x: 0, y: 0, radius: 1 }),
      // A seed is in the heart, and does not turn the flower.
      turn: focus === null ? open.turn : Math.PI / 2 - focus.angle,
      lens: focus === null ? 0 : lensOf(open.flower),
      lensAngle: Math.PI / 2,
    };
    const core = coreOf(open.flower);
    let up = core;
    let down = core;
    let aside = core;
    for (const petal of open.flower.petals) {
      const { angle } = seenAngle(view, petal.angle);
      const tip = HEART + (1 - HEART) * petal.length * OPENNESS[light(petal)];
      up = Math.max(up, -Math.sin(angle) * tip);
      down = Math.max(down, Math.sin(angle) * tip);
      aside = Math.max(aside, Math.abs(Math.cos(angle)) * tip);
    }
    const height = area.height - CLOSE_UP_TOP - CLOSE_UP_NAME;
    const radius = clamp(
      Math.min(height / (up + down), (area.width / 2 - CLOSE_UP_SIDE) / aside),
      usual.radius * 0.8,
      usual.radius * 2,
    );
    const spare = Math.max(0, height - radius * (up + down));
    const circle = {
      x: area.x + area.width / 2,
      y: area.y + CLOSE_UP_TOP + spare / 2 + radius * up,
      radius,
    };
    this.#closeUp = { open, file, size, spread, circle };
    return circle;
  }

  #spotsOf(place: Place): readonly Spot[] {
    if (place.garden === null || this.#size === null) return [];
    const { area, compact } = this.#size;
    const key = [area.x, area.y, area.width, area.height].join();
    const known = this.#spots.get(place);
    if (known?.key === key) return known.spots;
    const spots = arrangeGarden(place.garden, area, compact ? 13 : 22);
    this.#spots.set(place, { key, spots });
    return spots;
  }

  #flowerAt(point: Point): GardenFlower | null {
    let nearest: GardenFlower | null = null;
    let best = 1.04;
    this.#standing.forEach((standing, index) => {
      const reach = distance(point, standing) / standing.radius;
      if (reach >= best) return;
      best = reach;
      nearest = this.#scene?.place.garden?.flowers[index] ?? null;
    });
    return nearest;
  }

  #doorAt(point: Point): Neighbour | null {
    const door = this.#doors.find(
      (item) => Math.abs(point.x - item.x) < 56 && point.y > item.y - 38 && point.y < item.y + 62,
    );
    return door?.neighbour ?? null;
  }

  #angleAt(point: Point): number | null {
    const circle = this.#open?.circle;
    if (circle == null) return null;
    const reach = distance(point, circle) / circle.radius;
    if (reach < 0.33 || reach > 1.12) return null;
    return Math.atan2(point.y - circle.y, point.x - circle.x);
  }

  #petalAt(point: Point): Petal | null {
    const open = this.#open;
    const angle = this.#angleAt(point);
    if (open === null || angle === null) return null;
    const view = this.#viewOf(open, 1);
    let nearest: Petal | null = null;
    let best = 0.12 + open.flower.step / 2;
    for (const petal of open.flower.petals) {
      const offset = Math.abs(wrapAngle(seenAngle(view, petal.angle).angle - angle));
      if (offset >= best) continue;
      best = offset;
      nearest = petal;
    }
    return nearest;
  }

  #viewOf(open: OpenFlower, alpha: number, circle = open.circle): FlowerView {
    const { x, y, radius } = circle ?? this.#circleFor(open.place);
    return {
      x,
      y,
      radius,
      turn: open.turn,
      lens: open.lens,
      lensAngle: open.lensAngle,
      openness: (petal) => open.openness[petal.index] ?? 1,
      alpha: (petal) => (open.alpha[petal.index] ?? 1) * alpha,
    };
  }

  // Drawing

  #isSettled(): boolean {
    const open = this.#open;
    if (this.#travel !== null) return false;
    if (this.#still && this.#request !== 0) return false;
    if (open === null) {
      const { garden } = this.#scene?.place ?? {};
      if (garden == null) return true;
      return garden.flowers.every(
        (flower) => this.#pictures.has(flower) || this.#spreadPictures.has(flower),
      );
    }
    return this.#still || performance.now() - open.bornAt > GROWN_MS;
  }

  #towards(from: Circle, to: Circle, elapsed: number): Circle {
    const share = this.#ease(elapsed, 260);
    return {
      x: mix(from.x, to.x, share),
      y: mix(from.y, to.y, share),
      radius: mix(from.radius, to.radius, share),
    };
  }

  #ease(elapsed: number, ms: number): number {
    return this.#still ? 1 : 1 - Math.exp(-elapsed / ms);
  }

  #frame(time: number): void {
    const size = this.#size;
    const theme = this.#theme;
    const scene = this.#scene;
    if (size === null || theme === null || scene === null || size.width <= 0 || size.height <= 0) {
      return;
    }
    const startedAt = performance.now();
    const elapsed = clamp(time - this.#lastFrameAt, 0, 60);
    this.#lastFrameAt = time;
    const ctx = this.#ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
    this.#routeSegments = 0;
    this.#markedSeeds = [];

    if (this.#travel === null) this.#drawGround(scene, theme, size);
    let waiting = false;
    if (this.#travel !== null) waiting = this.#drawTravel(this.#travel, theme, startedAt, elapsed);
    else if (scene.place.garden !== null) waiting = this.#drawPlace(scene.place, theme, startedAt);
    else if (this.#open !== null) this.#drawOpen(this.#open, scene, theme, startedAt, elapsed);

    this.#frames += 1;
    this.#frameTimes.push(performance.now() - startedAt);
    if (this.#frameTimes.length > FRAME_SAMPLES) this.#frameTimes.shift();
    // Standing still costs nothing: with reduced motion only a change draws again. The same
    // goes for a flower that only sets the mood, once it has grown.
    const isAtRest =
      this.#still ||
      (scene.mood !== null && this.#travel === null && this.#open?.isAtRest === true);
    if (!isAtRest || waiting) this.refresh();
  }

  /** The files that are gone, under the flower they were in. */
  #drawGround({ place, fallen }: Scene, theme: BloomTheme, { area, compact }: StageSize): void {
    if (fallen.length === 0) return;
    const spots = place.garden === null ? [] : this.#spotsOf(place);
    const y = area.y + area.height + (compact ? GROUND.compact : GROUND.wide);
    const length = compact ? 16 : 24;
    fallen.slice(0, MAX_FALLEN).forEach((near, index) => {
      const spot = spots[place.garden?.flowerOf[near ?? -1] ?? -1];
      const middle = spot?.x ?? area.x + area.width / 2;
      const reach = spot?.radius ?? Math.min(area.width, area.height) * 0.42;
      // No two of a small number lie on top of each other, and most lie close to the stem.
      const share = ((index + 0.5) * 0.618034) % 1;
      const aside = Math.sign(share - 0.5) * Math.abs(share * 2 - 1) ** 1.4 * reach;
      const x = clamp(middle + aside, area.x + length, area.x + area.width - length);
      const up = ((index * 0.754878) % 1) * length * (1 - Math.abs(aside / reach));
      drawFallen(this.#ctx, theme, { x, y: y - up, length }, index);
    });
  }

  /** Between a garden and one of its flowers. Returns whether pictures are still missing. */
  #drawTravel(travel: Travel, theme: BloomTheme, now: number, elapsed: number): boolean {
    const size = this.#size;
    const spot = this.#spotsOf(travel.garden)[travel.flower.index];
    if (size === null || spot === undefined) {
      this.#travel = null;
      return true;
    }
    const share = this.#still ? 1 : clamp((now - travel.startedAt) / TRAVEL_MS, 0, 1);
    const near = travel.back ? 1 - smooth(share) : smooth(share);
    const scale = (travel.open.radius / spot.radius) ** near;
    const x = mix(spot.x, travel.open.x, near);
    const y = mix(spot.y, travel.open.y, near);
    const waiting = this.#drawGarden(travel.garden, theme, now, {
      scale,
      x: x - spot.x * scale,
      y: y - spot.y * scale,
      others: clamp(1 - near * 1.9, 0, 1),
      only: travel.flower,
    });
    if (travel.nested) {
      if (near > 0.7) {
        this.#ctx.globalAlpha = (near - 0.7) / 0.3;
        this.#ctx.fillStyle = theme.paper;
        this.#ctx.fillRect(0, 0, size.width, size.height);
        this.#ctx.globalAlpha = 1;
      }
    } else if (this.#open !== null && near > 0.45) {
      const alpha = clamp((near - 0.45) / 0.45, 0, 1);
      const circle = { x, y, radius: spot.radius * scale };
      drawStem(this.#ctx, theme, size.height, { ...circle, bend: 1, alpha, lean: 0 });
      this.#drawPetalsOf(this.#open, theme, alpha, circle, elapsed);
    }
    if (share < 1) return waiting;
    this.#travel = null;
    if (travel.back) this.#open = null;
    else if (travel.nested) this.#sproutedAt = now;
    else if (this.#open !== null) this.#open.circle = travel.open;
    return true;
  }

  #drawPlace(place: Place, theme: BloomTheme, now: number): boolean {
    this.#hoveredFlower = this.#pointer === null ? null : this.#flowerAt(this.#pointer);
    this.canvas.style.cursor = this.#hoveredFlower === null ? '' : 'pointer';
    const waiting = this.#drawGarden(place, theme, now, {
      scale: 1,
      x: 0,
      y: 0,
      others: 1,
      only: null,
    });
    if (this.#scene?.mood == null) this.#labelGarden(place, theme, now);
    return waiting;
  }

  /** The flowers of a garden. Returns whether some pictures did not fit in this frame. */
  #drawGarden(
    place: Place,
    theme: BloomTheme,
    now: number,
    camera: {
      readonly scale: number;
      readonly x: number;
      readonly y: number;
      readonly others: number;
      readonly only: GardenFlower | null;
    },
  ): boolean {
    const { garden } = place;
    const size = this.#size;
    if (garden === null || size === null) return false;
    const ctx = this.#ctx;
    const spots = this.#spotsOf(place);
    const seconds = this.#still ? 0 : now / 1000;
    const spread = this.#scene?.spread ?? null;
    const prepared = this.#litIn(place);
    const lit = prepared?.lit ?? this.#litFlowers(place);
    this.#standing = garden.flowers.map((flower, index): StandingFlower => {
      const spot = spots[index] ?? { x: 0, y: 0, radius: 1 };
      const age =
        this.#still || camera.only !== null ? 1 : (now - this.#sproutedAt - index * 55) / 520;
      const grown = smooth(clamp(age, 0, 1));
      const raised = this.#lift.get(flower) ?? 0;
      const lift =
        raised + ((this.#hoveredFlower === flower ? 1 : 0) - raised) * (this.#still ? 1 : 0.18);
      this.#lift.set(flower, lift);
      const sway = this.#still ? 0 : Math.sin(seconds * 0.9 + index * 1.3);
      const shown = flower === camera.only ? 1 : camera.others;
      return {
        x: spot.x * camera.scale + camera.x + sway * 3 * camera.scale,
        y: (spot.y + (1 - grown) * 60) * camera.scale + camera.y,
        radius: spot.radius * camera.scale * (0.12 + 0.88 * grown) * (1 + 0.05 * lift),
        sway,
        grown,
        alpha:
          shown * Math.min(1, grown * 2) * (lit === null || lit.has(index) ? 1 : ghostOf(theme)),
      };
    });
    this.#standing.forEach((standing, index) => {
      if (standing.alpha < 0.01 || garden.flowers[index] === camera.only) return;
      drawStem(ctx, theme, size.height, {
        ...standing,
        bend: index + place.trail.length,
        lean: standing.sway * 0.05,
      });
    });
    if (camera.only === null) {
      if (spread === null) this.#drawTies(garden.ties, theme, seconds, lit !== null);
      else if (prepared !== null) this.#drawReachTies(prepared.ties, theme, seconds);
    }

    let budget = PICTURE_BUDGET_MS;
    let waiting = false;
    garden.flowers.forEach((flower, index) => {
      const standing = this.#standing[index];
      const spot = spots[index];
      if (standing === undefined || spot === undefined || standing.alpha < 0.01) return;
      const before = performance.now();
      const tint = prepared?.tints.get(index) ?? null;
      const picture =
        tint === null
          ? this.#pictureOf(flower, spot.radius, theme, budget > 0)
          : this.#pictureOf(flower, spot.radius, theme, budget > 0, this.#spreadPictures, tint);
      budget -= performance.now() - before;
      if (picture === null) {
        waiting = true;
        return;
      }
      if (picture.stale) waiting = true;
      ctx.globalAlpha = standing.alpha;
      this.#stamp(picture.canvas, standing, standing.sway * SWAY_TURN);
    });
    ctx.globalAlpha = 1;
    return waiting;
  }

  #litFlowers(place: Place): ReadonlySet<number> | null {
    const { garden } = place;
    const { found = null } = this.#scene ?? {};
    if (garden === null) return null;
    if (found === null) return null;
    if (this.#litCache?.place === place && this.#litCache.found === found) {
      return this.#litCache.lit;
    }
    const lit = new Set<number>();
    for (const file of found) lit.add(garden.flowerOf[file] ?? -1);
    this.#litCache = { place, found, lit };
    return lit;
  }

  #reachIn(place: Place, reach: Reach): GardenReach {
    const known = this.#gardenReach;
    if (known?.place === place && known.reach === reach) return known.seen;
    const seen = gardenReach(place, reach);
    this.#gardenReach = { place, reach, seen };
    return seen;
  }

  /** Which petals of a garden are lit, when not all of them are. */
  #litIn(place: Place): GardenSpread | null {
    const { spread = null, picked = null } = this.#scene ?? {};
    if (spread !== null) return this.#gardenSpread(place, spread);
    if (picked === null) return null;
    const known = this.#gardenPick;
    if (known?.place === place && known.picked === picked) return known.prepared;
    const counts = new Map<number, number>();
    for (const file of picked) {
      const index = place.garden?.flowerOf[file] ?? -1;
      if (index >= 0) counts.set(index, (counts.get(index) ?? 0) + 1);
    }
    this.#picks += 1;
    const tint: Tint = { key: `pick ${this.#picks}`, isBright: (file) => picked.has(file) };
    const lit = new Set(counts.keys());
    const tints = new Map([...lit].map((index) => [index, tint]));
    const prepared = { lit, tints, counts, ties: [] };
    this.#gardenPick = { place, picked, prepared };
    return prepared;
  }

  /** Prepare membership, labels and visible ties once per change of route or step. */
  #gardenSpread(place: Place, spread: Spread): GardenSpread {
    const known = this.#gardenSpreads.get(place);
    if (known?.spread === spread) return known.prepared;
    const { reach, upTo, route } = spread;
    const garden = place.garden;
    const lit = new Set<number>();
    const tints = new Map<number, Tint>();
    const counts = new Map<number, number>();
    const ties: ReachTie[] = [];
    const isBright = (file: number): boolean => isLit(spread, file);
    if (garden !== null && route !== null) {
      const filesByFlower = new Map<number, number[]>();
      for (const file of route.files) {
        const index = garden.flowerOf[file] ?? -1;
        if (index < 0) continue;
        const files = filesByFlower.get(index);
        if (files === undefined) filesByFlower.set(index, [file]);
        else files.push(file);
      }
      for (const [index, files] of filesByFlower) {
        lit.add(index);
        tints.set(index, { key: `route ${files.join('-')}`, isBright });
      }
      const anchor = route.folder?.anchor;
      if (anchor !== undefined) lit.add(garden.flowerOf[anchor] ?? -1);
    } else if (garden !== null) {
      const seen = this.#reachIn(place, reach);
      for (const { index } of garden.flowers) {
        const reached = seen.flowers[index]?.through(upTo);
        if (reached === undefined) continue;
        lit.add(index);
        tints.set(index, { key: `${reach.origin} ${reached.step}`, isBright });
        counts.set(index, reached.count);
      }
      for (const tie of seen.ties) {
        if (tie.step > upTo) continue;
        ties.push(tie);
        if (ties.length === MAX_TIES) break;
      }
    }
    const prepared = { lit, tints, counts, ties };
    this.#gardenSpreads.set(place, { spread, prepared });
    return prepared;
  }

  /** The ways a change takes from flower to flower, each from the step it is first used in. */
  #drawReachTies(ties: readonly ReachTie[], theme: BloomTheme, seconds: number): void {
    const ctx = this.#ctx;
    const hovered = this.#hoveredFlower?.index ?? -1;
    ctx.strokeStyle = theme.incoming;
    ctx.fillStyle = theme.incoming;
    const shown = ties.map((tie, rank) => ({
      ...tie,
      isFaint: hovered < 0 ? rank >= BOLD_TIES : tie.from !== hovered && tie.to !== hovered,
    }));
    // The faint ones first, so the bold ones cross over them.
    for (const { from, to, count, isFaint } of shown.reverse()) {
      const a = this.#standing[from];
      const b = this.#standing[to];
      if (a === undefined || b === undefined) continue;
      const curve = archOf(a, b);
      ctx.globalAlpha = (isFaint ? 0.2 : 0.85) * Math.min(a.grown, b.grown);
      ctx.lineWidth = isFaint ? 1.2 : clamp(Math.log2(1 + count) * 0.75, 1.6, 6);
      ctx.beginPath();
      traceCurve(ctx, curve);
      ctx.stroke();
      if (isFaint || this.#still) continue;
      const dot = pointOnCurve(curve, (seconds / 2.2 + to * 0.381966) % 1);
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, 3.4, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** Where a file is in a garden: at its petal, or in the heart of its flower. */
  #petalInGarden(place: Place, file: number): (Point & { readonly index: number }) | null {
    const index = place.garden?.flowerOf[file] ?? -1;
    const flower = place.garden?.flowers[index];
    const standing = this.#standing[index];
    if (flower === undefined || standing === undefined) return null;
    const drawn = this.bloom.flower(flower);
    const turn = pictureTurn(flower) + standing.sway * SWAY_TURN;
    const petal = drawn.petalOf.get(file);
    if (petal === undefined) {
      const point = seedPoint(drawn, { ...standing, turn }, file);
      return point === null ? null : { ...point, index };
    }
    const angle = petal.angle + turn;
    const reach = standing.radius * (HEART + (1 - HEART) * petal.length * 0.7);
    return {
      index,
      x: standing.x + Math.cos(angle) * reach,
      y: standing.y + Math.sin(angle) * reach,
    };
  }

  #folderInGarden(
    place: Place,
    route: NonNullable<Spread['route']>,
  ): (Point & { readonly index: number }) | null {
    if (route.folder === undefined) return null;
    const index = place.garden?.flowerOf[route.folder.anchor ?? route.files[0] ?? -1] ?? -1;
    const standing = this.#standing[index];
    return standing === undefined ? null : { index, x: standing.x, y: standing.y };
  }

  #routePoint(open: OpenFlower, view: FlowerView, file: number): Point | null {
    const petal = open.flower.petalOf.get(file);
    if (petal === undefined) return seedPoint(open.flower, view, file);
    const { angle } = seenAngle(view, petal.angle);
    const long = view.radius * (HEART + (1 - HEART) * petal.length * 0.75);
    return { x: view.x + Math.cos(angle) * long, y: view.y + Math.sin(angle) * long };
  }

  #folderInFlower(
    open: OpenFlower,
    view: FlowerView,
    route: NonNullable<Spread['route']>,
  ): Point | null {
    if (route.folder === undefined) return null;
    const anchor = route.folder.anchor ?? route.files[0];
    return anchor !== undefined && this.#routePoint(open, view, anchor) !== null
      ? { x: view.x, y: view.y }
      : null;
  }

  /** A route from petal to petal, over the flowers it crosses, with every file named. */
  #drawGardenRoute(
    place: Place,
    route: NonNullable<Spread['route']>,
    theme: BloomTheme,
    board: LabelBoard,
    seconds: number,
  ): void {
    const size = this.#size;
    if (size === null) return;
    const { files, joined } = route;
    const points = files.map((file) => this.#petalInGarden(place, file));
    const folder = this.#folderInGarden(place, route);
    if (joined) {
      const curves = points.flatMap((to, step) => {
        const from = step === 0 ? folder : points[step - 1];
        return from == null || to === null ? [] : [archOf(from, to)];
      });
      this.#drawRoute(curves, theme, seconds);
    }
    const { area } = size;
    // Names stand beside each flower, where there is more room.
    const byFlower = Map.groupBy(
      [
        ...(folder === null ? [] : [{ ...folder, step: -1 }]),
        ...routeLabelSteps(files.length, size.compact).flatMap((step) => {
          const point = points[step];
          return point == null ? [] : [{ ...point, step }];
        }),
      ],
      ({ index }) => index,
    );
    for (const [index, stops] of byFlower) {
      const flower = this.#standing[index];
      if (flower === undefined) continue;
      const side: LabelSide = flower.x > area.x + area.width / 2 ? 'left' : 'right';
      const x = flower.x + (side === 'left' ? -1 : 1) * (flower.radius + 16);
      const middle = stops.reduce((sum, { y }) => sum + y, 0) / stops.length;
      const top = middle - ((stops.length - 1) * TAG_GAP) / 2;
      stops
        .sort((a, b) => a.y - b.y)
        .forEach((stop, row) => {
          this.#writeStop(board, route, stop, { x, y: top + row * TAG_GAP }, side, theme);
        });
    }
    board.flush();
  }

  /** The files of a route inside one flower, with their names away from the petals. */
  #labelStops(
    board: LabelBoard,
    route: NonNullable<Spread['route']>,
    open: OpenFlower,
    view: FlowerView,
    theme: BloomTheme,
  ): void {
    const size = this.#size;
    if (size === null) return;
    const { area, compact } = size;
    const stops = routeLabelSteps(route.files.length, compact).flatMap((step) => {
      const point = this.#routePoint(open, view, route.files[step] ?? -1);
      return point === null ? [] : [{ ...point, step }];
    });
    const folder = this.#folderInFlower(open, view, route);
    if (folder !== null) stops.push({ ...folder, step: -1 });
    const { left = [], right = [] } = Object.groupBy(stops, ({ x }) =>
      x < view.x ? 'left' : 'right',
    );
    for (const [side, column] of [
      ['left', left],
      ['right', right],
    ] as const) {
      column.sort((a, b) => a.y - b.y);
      const top = Math.min(...column.map(({ y }) => y));
      const bottom = Math.max(...column.map(({ y }) => y));
      const upper = Math.ceil(column.length / 2);
      column.forEach((stop, row) => {
        // On a phone the open petal points down, so both sides of the flower are free. Next to
        // a wide panel it points left: names go above and below the petals there.
        const y = compact
          ? Math.min(view.y + view.radius, bottom) - (column.length - 1 - row) * TAG_GAP
          : row < upper
            ? top - (upper - row) * TAG_GAP
            : bottom + (row - upper + 1) * TAG_GAP;
        const x = side === 'left' ? area.x + 2 : area.x + area.width - 2;
        const at = compact || side === 'left' ? x : Math.min(x, view.x + view.radius);
        this.#writeStop(
          board,
          route,
          stop,
          { x: at, y },
          side === 'left' ? 'right' : 'left',
          theme,
        );
      });
    }
    board.flush();
  }

  /** The numbered name of one file of a route, tied to its petal by a thin line. */
  #writeStop(
    board: LabelBoard,
    { files, joined, folder }: NonNullable<Spread['route']>,
    stop: Point & { readonly step: number },
    tag: Point,
    side: LabelSide,
    theme: BloomTheme,
  ): void {
    const compact = this.#size?.compact === true;
    const style: LabelStyle = { size: compact ? 13 : 14, weight: 700, pill: true };
    const name =
      stop.step < 0
        ? `${folder?.path ?? ''}/`
        : (this.bloom.files[files[stop.step] ?? -1]?.label ?? '');
    const text = board.fit(
      joined && stop.step >= 0 ? `${stop.step + 1} ${name}` : name,
      compact ? 140 : 240,
      style,
    );
    const box = board.write(text, tag.x, tag.y, style, side, true);
    const ctx = this.#ctx;
    if (box !== null) {
      const from = {
        x: clamp(stop.x, box.left + 12, box.right - 12),
        y: clamp(stop.y, box.top, box.bottom),
      };
      if (from.y > box.top && from.y < box.bottom) {
        from.x = stop.x < from.x ? box.left : box.right;
      }
      ctx.lineCap = 'round';
      for (const [color, width] of [
        [theme.paper, 5],
        [theme.ink, 1.6],
      ] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(stop.x, stop.y);
        ctx.stroke();
      }
    }
    ctx.fillStyle = theme.ink;
    ctx.beginPath();
    ctx.arc(stop.x, stop.y, 4.5, 0, TAU);
    ctx.fill();
  }

  /** The line of a route, with one dot that runs along all of it. */
  #drawRoute(curves: readonly Curve[], theme: BloomTheme, seconds: number): void {
    if (curves.length === 0) return;
    const ctx = this.#ctx;
    ctx.lineCap = 'round';
    for (const [color, width] of [
      [theme.paper, 7],
      [theme.incoming, 3.2],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const curve of curves) traceCurve(ctx, curve);
      ctx.stroke();
    }
    this.#routeSegments += curves.length;
    const along = this.#still ? -1 : (seconds / 1.1) % curves.length;
    const curve = curves[Math.floor(along)];
    if (curve === undefined) return;
    const dot = pointOnCurve(curve, along % 1);
    ctx.fillStyle = theme.incoming;
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 6, 0, TAU);
    ctx.fill();
  }

  #drawTies(
    ties: readonly { readonly from: number; readonly to: number; readonly count: number }[],
    theme: BloomTheme,
    seconds: number,
    faint: boolean,
  ): void {
    const ctx = this.#ctx;
    const hovered = this.#hoveredFlower?.index ?? -1;
    ctx.strokeStyle = theme.ink;
    ctx.fillStyle = theme.ink;
    for (const { from, to, count } of ties.slice(0, MAX_TIES)) {
      const a = this.#standing[from];
      const b = this.#standing[to];
      if (a === undefined || b === undefined) continue;
      if (hovered >= 0 && from !== hovered && to !== hovered) continue;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - distance(a, b) * 0.16 };
      ctx.globalAlpha = (hovered >= 0 ? 0.75 : faint ? 0.06 : 0.2) * Math.min(a.grown, b.grown);
      ctx.lineWidth = clamp(Math.log2(1 + count) * 0.75, 0.8, 7);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(middle.x, middle.y, b.x, b.y);
      ctx.stroke();
      if (hovered < 0 || this.#still) continue;
      for (let dot = 0; dot < Math.min(5, 1 + count / 12); dot += 1) {
        const share = (seconds / 2.2 + dot * 0.23) % 1;
        const rest = 1 - share;
        ctx.beginPath();
        ctx.arc(
          rest * rest * a.x + 2 * share * rest * middle.x + share * share * b.x,
          rest * rest * a.y + 2 * share * rest * middle.y + share * share * b.y,
          3.4,
          0,
          TAU,
        );
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * A garden flower, drawn once and then reused. Returns a stale picture when
   * there is no time left to draw a fresh one, and `null` when it has none.
   */
  #pictureOf(
    flower: GardenFlower,
    radius: number,
    theme: BloomTheme,
    mayDraw: boolean,
    cache: Map<GardenFlower, Picture> = this.#pictures,
    tint: Tint | null = null,
  ): { readonly canvas: HTMLCanvasElement; readonly stale: boolean } | null {
    const ratio = this.#size?.ratio ?? 1;
    // Rounded, so a small change of size reuses the picture.
    const dye = this.#scene?.dye ?? null;
    const key = [theme.dark, dye?.key, Math.round((radius * ratio) / 12), tint?.key].join();
    const known = cache.get(flower);
    if (known?.key === key) return { canvas: known.canvas, stale: false };
    if (!mayDraw) return known === undefined ? null : { canvas: known.canvas, stale: true };
    const side = Math.ceil(radius * PICTURE_MARGIN * 2 * ratio);
    if (side <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return null;
    const drawn = this.bloom.flower(flower);
    const centre = side / 2 / ratio;
    const view: FlowerView = {
      x: centre,
      y: centre,
      radius,
      turn: pictureTurn(flower),
      lens: 0,
      lensAngle: 0,
      openness: () => 1,
      alpha: (petal) => (tint === null || tint.isBright(petal.file) ? 1 : ghostOf(theme)),
    };
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (drawn.petals.length > 0) {
      ctx.fillStyle = theme.paper;
      ctx.beginPath();
      ctx.arc(centre, centre, radius * 0.42, 0, TAU);
      ctx.fill();
      drawImports(ctx, drawn, view, theme, dye, tint === null ? 0.34 : 0.1);
    }
    drawSeeds(ctx, drawn, view, theme, dye, tint === null ? 1 : ghostOf(theme));
    if (tint !== null) drawSeeds(ctx, drawn, view, theme, dye, 1, tint.isBright);
    drawPetals(ctx, drawn, view, petalFills(ctx, theme.dark), dye, ratio);
    cache.set(flower, { canvas, key });
    return { canvas, stale: false };
  }

  #seedsOf(open: OpenFlower, theme: BloomTheme): HTMLCanvasElement | null {
    const ratio = this.#size?.ratio ?? 1;
    const { radius } = open.circle ?? this.#circleFor(open.place);
    const dye = this.#scene?.dye ?? null;
    const key = [theme.dark, dye?.key, Math.round((radius * ratio) / 12)].join();
    if (open.seeds?.key === key) return open.seeds.canvas;
    const side = Math.ceil(radius * SEED_REACH * 2 * ratio);
    if (side <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return null;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const centre = side / 2 / ratio;
    drawSeeds(ctx, open.flower, { x: centre, y: centre, radius, turn: 0 }, theme, dye, 1);
    open.seeds = { canvas, key };
    return canvas;
  }

  #stamp(
    picture: HTMLCanvasElement,
    circle: Circle,
    turn: number,
    margin: number = PICTURE_MARGIN,
  ): void {
    const ctx = this.#ctx;
    const reach = circle.radius * margin;
    ctx.save();
    ctx.translate(circle.x, circle.y);
    ctx.rotate(turn);
    ctx.drawImage(picture, -reach, -reach, reach * 2, reach * 2);
    ctx.restore();
  }

  #labelGarden(place: Place, theme: BloomTheme, now: number): void {
    const size = this.#size;
    if (size === null || place.garden === null) return;
    const board = this.#board(theme, size);
    const spread = this.#scene?.spread ?? null;
    const route = spread?.route ?? null;
    if (route !== null) this.#drawGardenRoute(place, route, theme, board, now / 1000);
    const hovered = this.#hoveredFlower;
    const over = hovered === null ? undefined : this.#standing[hovered.index];
    if (hovered !== null && over !== undefined) {
      const files = hovered.files.length;
      board.write(
        `${hovered.title}, ${NUMBER_FORMAT.format(files)} ${files === 1 ? 'file' : 'files'}`,
        over.x,
        over.y + over.radius + 14,
        { size: 16, weight: 700, pill: true, always: true },
      );
    }
    const origin = route === null && spread !== null ? (this.#scene?.file ?? null) : null;
    const start = origin === null ? null : this.#petalInGarden(place, origin);
    if (origin !== null && start !== null) {
      this.#ctx.fillStyle = theme.ink;
      this.#ctx.beginPath();
      this.#ctx.arc(start.x, start.y, 4.5, 0, TAU);
      this.#ctx.fill();
      const name = this.bloom.files[origin]?.label ?? '';
      board.write(name, start.x, start.y - 20, { size: 15, weight: 700, pill: true, always: true });
    }
    const prepared = this.#litIn(place);
    const lit = prepared?.lit ?? null;
    /** How many files of the flower are picked, or reached by a change so far. */
    const countOf = ({ index }: GardenFlower): string => {
      const reached = prepared?.counts.get(index) ?? 0;
      return reached === 0 ? '' : ` ${NUMBER_FORMAT.format(reached)}`;
    };
    place.garden.flowers
      .filter(({ index }) => lit === null || lit.has(index))
      .map((flower) => ({ flower, standing: this.#standing[flower.index] }))
      .filter(({ flower, standing }) => flower !== hovered && (standing?.grown ?? 0) > 0.8)
      .sort((a, b) => (b.standing?.radius ?? 0) - (a.standing?.radius ?? 0))
      .slice(0, size.compact ? 9 : 40)
      .forEach(({ flower, standing }) => {
        if (standing === undefined) return;
        const style: LabelStyle = {
          size: size.compact ? 13 : standing.radius > 80 ? 17 : 14,
          weight: 600,
        };
        const name = board.fit(flower.name, Math.max(120, standing.radius * 2.4), style);
        board.write(
          name + countOf(flower),
          standing.x,
          standing.y + standing.radius + (size.compact ? 7 : 11),
          style,
        );
      });
  }

  #board(theme: BloomTheme, { area, width, height, compact }: StageSize): LabelBoard {
    const left = compact ? 6 : area.x;
    return new LabelBoard(this.#ctx, theme, {
      x: left,
      y: area.y - 4,
      width: width - left - 6,
      height: (compact ? area.y + area.height : height) - area.y - 4,
    });
  }

  /** The flower a person is inside. */
  #drawOpen(open: OpenFlower, scene: Scene, theme: BloomTheme, now: number, elapsed: number): void {
    const size = this.#size;
    if (size === null) return;
    const focus = scene.file === null ? null : (open.flower.petalOf.get(scene.file) ?? null);
    const light = this.#lightOf(open, focus);
    const target =
      size.compact && isHere(open.flower, scene.file) && scene.spread?.route == null
        ? this.#closeUpOf(open, scene.file, focus, light)
        : this.#circleFor(open.place);
    open.circle = this.#towards(open.circle ?? target, target, elapsed);
    this.#aim(open, focus, elapsed);

    const door = this.#pointer === null ? null : this.#doorAt(this.#pointer);
    const pointed = this.#pointer === null || door !== null ? null : this.#petalAt(this.#pointer);
    const isQuiet = scene.mood !== null;
    this.canvas.style.cursor = pointed !== null || door !== null ? 'pointer' : '';
    this.#tellPointed(pointed?.file ?? null);
    const marked = this.#marked;
    this.#hovered = pointed ?? (marked === null ? null : (open.flower.petalOf.get(marked) ?? null));
    const hot =
      door ??
      (marked === null || this.#hovered !== null
        ? null
        : (this.#doors.find(
            ({ neighbour: { garden, flower } }) => garden.garden?.flowerOf[marked] === flower.index,
          )?.neighbour ?? null));

    const ctx = this.#ctx;
    if (open.place.parent !== null || isQuiet) {
      drawStem(ctx, theme, size.height, { ...open.circle, bend: 1, alpha: 1, lean: 0 });
    }
    const view = this.#viewOf(open, 1);
    this.#drawDoorLines(open, view, focus, theme, scene.file);
    this.#drawPetalsOf(open, theme, 1, open.circle, elapsed, { focus, now, light });
    if (!isQuiet) this.#labelOpen(open, scene, focus, theme, now, hot, light);
  }

  #tellPointed(file: number | null): void {
    if (file === this.#pointedFile) return;
    this.#pointedFile = file;
    this.events().onPointFile(file);
  }

  /** Turns the open file towards its panel, and spreads the petals under the pointer. */
  #aim(open: OpenFlower, focus: Petal | null, elapsed: number): void {
    if (focus !== null) {
      const facing = this.#size?.compact === true ? Math.PI / 2 : Math.PI;
      open.turn += wrapAngle(facing - focus.angle - open.turn) * this.#ease(elapsed, 320);
    }
    const pointed = this.#pointer === null ? null : this.#angleAt(this.#pointer);
    let wanted = 0;
    if (pointed !== null) {
      open.lensAngle = pointed;
      wanted = lensOf(open.flower);
    } else if (focus !== null) {
      open.lensAngle +=
        wrapAngle(focus.angle + open.turn - open.lensAngle) * this.#ease(elapsed, 140);
      wanted = lensOf(open.flower);
    }
    open.lens += (wanted - open.lens) * this.#ease(elapsed, 130);
  }

  /** Highlights the open file, its connected/found petals, or dims the rest. */
  #lightOf(open: OpenFlower, focus: Petal | null): ((petal: Petal) => PetalLight) | null {
    const scene = this.#scene;
    if (scene === null) return null;
    const { spread } = scene;
    if (spread !== null) {
      const ends = [spread.route?.files[0], spread.route?.files.at(-1)];
      return (petal) =>
        petal === focus || ends.includes(petal.file)
          ? 'focus'
          : isLit(spread, petal.file)
            ? 'near'
            : 'dim';
    }
    if (scene.file !== null) {
      const near = new Set([
        ...(this.bloom.imports[scene.file] ?? []),
        ...(this.bloom.importedBy[scene.file] ?? []),
      ]);
      return (petal) => (petal === focus ? 'focus' : near.has(petal.file) ? 'near' : 'dim');
    }
    const { found, picked } = scene;
    if (picked !== null) return (petal) => (picked.has(petal.file) ? 'near' : 'dim');
    if (found === null || !open.flower.petals.some((petal) => found.has(petal.file))) return null;
    return (petal) => (found.has(petal.file) ? 'near' : 'dim');
  }

  #drawPetalsOf(
    open: OpenFlower,
    theme: BloomTheme,
    alpha: number,
    circle: Circle,
    elapsed: number,
    detail?: {
      readonly light: ((petal: Petal) => PetalLight) | null;
      readonly focus: Petal | null;
      readonly now: number;
    },
  ): void {
    const ctx = this.#ctx;
    const { flower } = open;
    const dye = this.#scene?.dye ?? null;
    const now = detail?.now ?? performance.now();
    const age = now - open.bornAt;
    const focused = this.#scene?.file ?? null;
    const light =
      detail !== undefined
        ? detail.light
        : this.#scene?.spread == null && this.#scene?.picked == null
          ? null
          : this.#lightOf(open, focused === null ? null : (flower.petalOf.get(focused) ?? null));
    const mood = this.#scene?.mood ?? null;
    let farthest = 0;
    for (const petal of flower.petals) {
      const level = light === null ? 'near' : light(petal);
      let openness =
        mood === null
          ? OPENNESS[level]
          : mood.open(aroundFromTop(petal.angle + open.turn), petal.index);
      let shown = level === 'dim' ? (this.#scene?.picked == null ? 0.3 : ghostOf(theme)) : 1;
      if (petal === this.#hovered) {
        openness = Math.max(openness, 0.7) * 1.12;
        shown = 1;
      }
      // Petals come up one after another, around the flower.
      const grown = this.#still ? 1 : clamp((age - (petal.angle / TAU) * 900) / 260, 0, 1);
      const isOpen = open.openness[petal.index] ?? 0;
      const isShown = open.alpha[petal.index] ?? 1;
      const opened =
        isOpen + (openness * grown - isOpen) * this.#ease(elapsed, grown < 1 ? 90 : 150);
      open.openness[petal.index] = opened;
      farthest = Math.max(farthest, Math.abs(openness - opened));
      open.alpha[petal.index] = isShown + (shown - isShown) * this.#ease(elapsed, 130);
    }
    open.isAtRest = age > GROWN_MS && farthest < AT_REST;

    const view = this.#viewOf(open, alpha, circle);
    if (open.place.parent !== null || this.#scene?.mood != null) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = theme.paper;
      ctx.beginPath();
      ctx.arc(view.x, view.y, view.radius * HEART, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    const woven = this.#still ? 1 : clamp((age - 300) / 900, 0, 1);
    drawImports(ctx, flower, view, theme, dye, woven * alpha * (light === null ? 0.42 : 0.1));
    const scattered = this.#still ? 1 : clamp(age / 900, 0, 1);
    ctx.globalAlpha = alpha * (light === null ? scattered : 0.25);
    const seeds = this.#seedsOf(open, theme);
    if (seeds !== null) this.#stamp(seeds, circle, open.turn, SEED_REACH);
    ctx.globalAlpha = 1;
    const picked = this.#scene?.picked ?? null;
    if (picked !== null) {
      drawSeeds(ctx, flower, view, theme, dye, alpha * scattered, (file) => picked.has(file));
    }
    const spread = this.#scene?.spread ?? null;
    if (spread !== null) this.#drawSpread(open, view, spread, theme, alpha, now);
    else if (detail !== undefined) this.#drawStrongImports(open, view, detail.focus, theme, now);
    drawPetals(
      ctx,
      flower,
      view,
      this.#fills[theme.dark ? 'dark' : 'light'],
      dye,
      this.#size?.ratio ?? 1,
    );
  }

  /** The way a change has taken inside this flower, or the part of a route that is in it. */
  #drawSpread(
    open: OpenFlower,
    view: FlowerView,
    spread: Spread,
    theme: BloomTheme,
    alpha: number,
    now: number,
  ): void {
    const { petalOf, petals } = open.flower;
    const { reach, route } = spread;
    const between = (from: Petal | undefined, to: Petal | undefined): Curve[] =>
      from === undefined || to === undefined ? [] : [importCurve(open.flower, view, from, to)];
    if (route !== null) {
      if (!route.joined) return;
      let from = this.#folderInFlower(open, view, route);
      let previous: Petal | undefined;
      const curves: Curve[] = [];
      for (const file of route.files) {
        const petal = petalOf.get(file);
        const to = this.#routePoint(open, view, file);
        if (from !== null && to !== null) {
          curves.push(
            previous && petal ? importCurve(open.flower, view, previous, petal) : archOf(from, to),
          );
        }
        from = to;
        previous = petal;
      }
      if (curves.length > 0) this.#drawRoute(curves, theme, now / 1000);
      return;
    }
    const lines = petals.flatMap((petal) => {
      const step = reach.stepOf[petal.file] ?? -1;
      if (step < 1 || step > spread.upTo) return [];
      const from = reach.reachedFrom(petal.file).find((file) => petalOf.has(file));
      return between(from === undefined ? undefined : petalOf.get(from), petal);
    });
    this.#stroke(
      lines,
      theme.incoming,
      1.7,
      alpha * clamp(40 / lines.length, 0.24, 0.85),
      now,
      true,
    );
  }

  /** Curves in one colour. With dots, some run from start to end. */
  #stroke(
    curves: readonly Curve[],
    color: string,
    width: number,
    alpha: number,
    now: number,
    hasDots = alpha >= 0.5,
  ): void {
    if (curves.length === 0) return;
    const ctx = this.#ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    for (const curve of curves) traceCurve(ctx, curve);
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (this.#still || !hasDots) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    const every = Math.ceil(curves.length / MAX_DOTS);
    curves.forEach((curve, index) => {
      if (index % every > 0) return;
      const dot = pointOnCurve(curve, (now / 1700 + index * 0.381966) % 1);
      ctx.moveTo(dot.x + width * 1.7, dot.y);
      ctx.arc(dot.x, dot.y, width * 1.7, 0, TAU);
    });
    ctx.fill();
  }

  /**
   * Imports in and out of the open file, or of the petal under the pointer. With
   * both, the ones between the two stand out.
   */
  #drawStrongImports(
    open: OpenFlower,
    view: FlowerView,
    focus: Petal | null,
    theme: BloomTheme,
    now: number,
  ): void {
    const petal = focus ?? this.#hovered;
    if (petal === null) return;
    const other = focus === null || this.#hovered === focus ? null : this.#hovered;
    const isPicked = petal.imports.concat(petal.importedBy).some((linked) => linked === other);
    const draw = (all: readonly Petal[], out: boolean, color: string, width: number): void => {
      const curveTo = (linked: Petal): Curve =>
        out
          ? importCurve(open.flower, view, petal, linked)
          : importCurve(open.flower, view, linked, petal);
      if (isPicked) {
        this.#stroke(
          all.filter((linked) => linked !== other).map(curveTo),
          color,
          width * 0.6,
          0.25,
          now,
        );
        this.#stroke(
          all.filter((linked) => linked === other).map(curveTo),
          color,
          width * 1.9,
          1,
          now,
        );
      } else this.#stroke(all.map(curveTo), color, width, all.length > 60 ? 0.5 : 0.85, now);
    };
    draw(petal.importedBy, false, theme.incoming, 1.7);
    draw(petal.imports, true, theme.outgoing, 2.6);
  }

  // Flowers next door

  #neighbours(open: OpenFlower, file: number | null): readonly Neighbour[] {
    const size = this.#size;
    if (open.place.parent === null || size === null || size.compact) return [];
    const spread = this.#scene?.spread ?? null;
    if (spread !== null) {
      const { route, reach } = spread;
      if (open.outside?.of !== (route ?? reach)) {
        const files = route?.files ?? reach.steps.flat();
        open.outside = { of: route ?? reach, all: flowersOutside(open.place, files) };
      }
      return open.outside.all;
    }
    const known = open.neighbours.get(file);
    if (known !== undefined) return known;
    const all = neighboursOf(this.bloom, open.place, file);
    open.neighbours.set(file, all);
    return all;
  }

  /** Lines to the neighbouring flowers, which stand at the right edge as doors. */
  #drawDoorLines(
    open: OpenFlower,
    view: FlowerView,
    focus: Petal | null,
    theme: BloomTheme,
    file: number | null,
  ): void {
    const size = this.#size;
    if (size === null) return;
    const { area } = size;
    const most = Math.max(3, Math.floor((area.height - 100) / DOOR_COLUMN_WIDTH));
    const neighbours = this.#neighbours(open, file).slice(0, most);
    const gap = Math.min(118, (area.height - 60) / Math.max(1, neighbours.length));
    this.#doors = neighbours.map((neighbour, index) => ({
      neighbour,
      x: area.x + area.width - 52,
      y: area.y + area.height / 2 + (index - (neighbours.length - 1) / 2) * gap - 8,
      // Leaves room for the two lines of text under each one.
      radius: clamp((gap - 36) / 2, 16, 34),
    }));
    const ctx = this.#ctx;
    const line = (door: Point, from: Point, color: string, width: number, shift: number): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.bezierCurveTo(
        view.x + view.radius * 0.9,
        from.y + shift,
        door.x - 84,
        door.y + shift,
        door.x,
        door.y + shift,
      );
      ctx.stroke();
    };
    for (const door of this.#doors) {
      const { incoming, outgoing } = door.neighbour;
      if (focus === null) {
        ctx.globalAlpha = 0.3;
        line(door, view, theme.ink, clamp(Math.log2(1 + incoming + outgoing), 1, 7), 0);
        continue;
      }
      ctx.globalAlpha = 0.9;
      const { angle } = seenAngle(view, focus.angle);
      const from = {
        x: view.x + Math.cos(angle) * view.radius * 0.39,
        y: view.y + Math.sin(angle) * view.radius * 0.39,
      };
      const width = (count: number): number => clamp(Math.log2(1 + count) * 1.2, 1.5, 6);
      if (incoming > 0) line(door, from, theme.incoming, width(incoming), -5);
      if (outgoing > 0) line(door, from, theme.outgoing, width(outgoing), 5);
    }
    ctx.globalAlpha = 1;
  }

  /** The name of the open file under the whole flower, where it covers no petal. */
  #nameBelow(
    board: LabelBoard,
    { flower, openness }: OpenFlower,
    view: FlowerView,
    file: number,
    style: LabelStyle,
  ): void {
    const text = board.fit(this.bloom.files[file]?.label ?? '', 260, style);
    const lowest = flower.petals.reduce((low, petal) => {
      const tip = HEART + (1 - HEART) * petal.length * (openness[petal.index] ?? 1);
      return Math.max(low, Math.sin(seenAngle(view, petal.angle).angle) * tip);
    }, coreOf(flower));
    board.write(text, view.x, view.y + view.radius * lowest + 22, style);
  }

  /** The seed of a file without imports, large enough to find among the others. */
  #drawSeedMark(open: OpenFlower, view: FlowerView, file: number, theme: BloomTheme): Point | null {
    const spot = seedPoint(open.flower, view, file);
    if (spot === null) return null;
    this.#markedSeeds.push(file);
    const ctx = this.#ctx;
    ctx.fillStyle = theme.paper;
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, SEED_MARK, 0, TAU);
    ctx.fill();
    ctx.stroke();
    const dye = this.#scene?.dye ?? null;
    ctx.fillStyle = dye === null ? theme.seed : swatch(dye.indexOf(file), theme.dark);
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, SEED_MARK * 0.55, 0, TAU);
    ctx.fill();
    return spot;
  }

  #labelOpen(
    open: OpenFlower,
    scene: Scene,
    focus: Petal | null,
    theme: BloomTheme,
    now: number,
    hot: Neighbour | null,
    light: ((petal: Petal) => PetalLight) | null,
  ): void {
    const size = this.#size;
    const circle = open.circle;
    if (size === null || circle === null) return;
    const board = this.#board(theme, size);
    const view = this.#viewOf(open, 1);
    const { flower } = open;
    const start = view.radius * HEART;
    const reach = view.radius - start;

    const what = scene.spread === null ? 'import' : 'file';
    this.#doors.forEach((door, index) => {
      const garden = door.neighbour.flower;
      const picture = this.#pictureOf(garden, 60, theme, true, this.#doorPictures);
      const radius = door.radius * (door.neighbour === hot ? 1.12 : 1);
      if (picture !== null) {
        const sway = this.#still ? 0 : Math.sin((now / 1000) * 0.9 + index) * 0.06;
        this.#stamp(picture.canvas, { ...door, radius }, sway);
      }
      const style: LabelStyle = { size: 13, weight: 600, always: true };
      const count = door.neighbour.incoming + door.neighbour.outgoing;
      board.write(
        board.fit(garden.name, DOOR_COLUMN_WIDTH, style),
        door.x,
        door.y + door.radius + 9,
        style,
      );
      board.write(
        `${NUMBER_FORMAT.format(count)} ${what}${count === 1 ? '' : 's'}`,
        door.x,
        door.y + door.radius + 25,
        { ...style, weight: 500 },
      );
    });

    // Names stop before the column of neighbours (each label spans up to DOOR_COLUMN_WIDTH).
    const column = Math.min(...this.#doors.map((door) => door.x)) - 64;
    /** A point past the tip of a petal, on the side the petal points to. */
    const spotAt = (angle: number, length: number, size: number): LabelSpot => {
      const cos = Math.cos(angle);
      return {
        x: view.x + cos * length,
        y: view.y + Math.sin(angle) * (length + size),
        side: cos > 0.3 ? 'right' : cos < -0.3 ? 'left' : 'middle',
      };
    };
    const labelPetal = (petal: Petal, style: LabelStyle): void => {
      const name = this.bloom.files[petal.file]?.label ?? '';
      const length = start + reach * petal.length * (open.openness[petal.index] ?? 1) + 9;
      const { x, y, side } = spotAt(seenAngle(view, petal.angle).angle, length, style.size);
      board.write(board.fit(name, 260, style), x, y, style, side);
    };
    // Names stand beside the petals, faded ones too, so that none of them is cut in two.
    const petals = flower.petals.map((petal) => {
      const { angle, length, width } = petalSize(flower, view, petal);
      const at = (distance: number): Point => ({
        x: view.x + Math.cos(angle) * distance,
        y: view.y + Math.sin(angle) * distance,
      });
      // Petals are narrow at their ends, so the names can come close there.
      const margin = Math.min(width * 0.3, length / 2);
      return {
        petal,
        angle,
        tip: start + length,
        from: at(start),
        to: at(start + length * 0.97 - margin),
        margin,
      };
    });
    const ground = size.area.y + size.area.height;
    /** Whether a name there hides petals or neighbours, or goes behind what is under the picture. */
    const isCovering = (box: Box): boolean =>
      box[2] > column ||
      box[3] > ground ||
      petals.some((petal) => isCrossed(box, petal.from, petal.to, petal.margin));
    const pill: LabelStyle = { size: 16, weight: 700, pill: true, always: true };
    /** The open file's name past its petal, or above or below where there is no room for it. */
    const nameFocus = (petal: Petal): boolean => {
      const own = petals.find((entry) => entry.petal === petal);
      if (own === undefined) return false;
      const name = board.fit(this.bloom.files[petal.file]?.label ?? '', 260, pill);
      const ahead = spotAt(own.angle, own.tip + 9, pill.size);
      const away = own.margin + 22;
      const spots = [0, -away, away].map((more) => ({ ...ahead, y: ahead.y + more }));
      return board.writeBeside([name], spots, pill, isCovering, 120);
    };
    const nameSeed = (file: number, { x, y }: Point): void => {
      const name = board.fit(this.bloom.files[file]?.label ?? '', 260, pill);
      board.write(name, x, y - SEED_MARK - 21, pill);
    };
    const route = scene.spread?.route ?? null;
    if (route !== null) this.#labelStops(board, route, open, view, theme);
    if (isHere(flower, scene.file) && route === null) {
      const seed = this.#drawSeedMark(open, view, scene.file, theme);
      if (size.compact) this.#nameBelow(board, open, view, scene.file, pill);
      else if (focus !== null && !nameFocus(focus)) labelPetal(focus, pill);
      else if (seed !== null) nameSeed(scene.file, seed);
    }
    const marked = this.#marked;
    if (marked !== null && marked !== scene.file && flower.seedOf.has(marked)) {
      const seed = this.#drawSeedMark(open, view, marked, theme);
      if (seed !== null) nameSeed(marked, seed);
    }
    if (this.#hovered !== null && this.#hovered !== focus) labelPetal(this.#hovered, pill);
    if (route !== null) return;

    const besideGroup = (
      name: string,
      angle: number,
      length: number,
      style: LabelStyle,
    ): boolean => {
      const whole = board.fit(name, 240, style);
      const end = board.fit(endOfPath(name), 240, style);
      // A path that is too long loses its start, because its end tells the folders apart.
      const texts = whole === name ? [whole, end] : [end];
      const ahead = [0, 12, 24, 36].map((more) => spotAt(angle, length + more, style.size));
      const tip = spotAt(angle, length, 0);
      // Above or below the tip, where the edge of the picture is too near.
      const aside = [20, -20, 32, -32].map((more) => ({ ...tip, y: tip.y + more }));
      return board.writeBeside(texts, [...ahead, ...aside], style, isCovering);
    };
    const besidePetals = (name: string, petal: Petal, style: LabelStyle): boolean => {
      const own = petals.find((entry) => entry.petal === petal);
      if (own === undefined) return false;
      const { angle, tip } = own;
      const beyond = spotAt(angle, tip + 9, style.size);
      // A name past the tip of a longer petal would look like the name of that one.
      const x = view.x + Math.cos(angle) * tip;
      const y = view.y + Math.sin(angle) * tip;
      const spots: readonly LabelSpot[] = [
        beyond,
        { x: x - 8, y, side: 'left' },
        { x: x + 8, y, side: 'right' },
      ];
      return board.writeBeside([board.fit(name, 260, style)], spots, style, isCovering);
    };

    if (light !== null) {
      const imported = new Set(scene.file === null ? [] : this.bloom.imports[scene.file]);
      const first = (petal: Petal): number => (imported.has(petal.file) ? 1 : 0);
      const bright = flower.petals
        .filter((petal) => petal !== focus && petal !== this.#hovered && light(petal) !== 'dim')
        .sort(
          (a, b) =>
            first(b) - first(a) || linkCount(this.bloom, b.file) - linkCount(this.bloom, a.file),
        );
      // A name without room leaves its turn to the next one.
      let names = size.compact ? 7 : 22;
      for (const petal of bright.slice(0, names * 4)) {
        if (names === 0) break;
        const name = this.bloom.files[petal.file]?.label ?? '';
        if (besidePetals(name, petal, { size: size.compact ? 13 : 14, weight: 600 })) names -= 1;
      }
      return;
    }
    let names = size.compact ? 9 : 20;
    for (const group of [...flower.groups].sort((a, b) => b.count - a.count)) {
      if (names === 0) break;
      const style: LabelStyle = { size: size.compact ? 13 : 16, weight: 600 };
      const angle = seenAngle(view, group.middle).angle;
      if (besideGroup(group.name, angle, start + reach * group.longest + 12, style)) names -= 1;
    }
  }
}

interface Tint {
  readonly key: string;
  readonly isBright: (file: number) => boolean;
}

interface GardenSpread {
  readonly lit: ReadonlySet<number>;
  readonly tints: ReadonlyMap<number, Tint>;
  readonly counts: ReadonlyMap<number, number>;
  readonly ties: readonly ReachTie[];
}

/** Long routes keep the endpoints and sample intermediate labels to fit the picture. */
function routeLabelSteps(length: number, compact: boolean): number[] {
  if (length === 0) return [];
  const maxLabels = compact ? 8 : 16;
  const stride = Math.max(1, Math.ceil((length - 1) / (maxLabels - 1)));
  const steps: number[] = [];
  for (let step = 0; step < length - 1; step += stride) steps.push(step);
  steps.push(length - 1);
  return steps;
}

/** A curve between two points in a garden, bending up like the lines between flowers do. */
function archOf(from: Point, to: Point): Curve {
  const bend = distance(from, to) * 0.16;
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - bend };
  const near = (end: Point): Point => ({
    x: mix(end.x, middle.x, 2 / 3),
    y: mix(end.y, middle.y, 2 / 3),
  });
  const a = near(from);
  const b = near(to);
  return [from.x, from.y, a.x, a.y, b.x, b.y, to.x, to.y];
}

/** Which part of a full turn from the top an angle is at. */
const aroundFromTop = (angle: number): number => (wrapAngle(angle - Math.PI / 2) + Math.PI) / TAU;

/** How far the middle of a flower reaches: one without petals is all seeds. */
const coreOf = (flower: Flower): number => (flower.petals.length === 0 ? SEED_REACH : HEART);

const isHere = (flower: Flower, file: number | null): file is number =>
  file !== null && (flower.petalOf.has(file) || flower.seedOf.has(file));

/** A few petals are wide enough already. */
const lensOf = (flower: Flower): number => FULL_LENS * Math.min(1, flower.petals.length / 90);

/** A garden flower and the same flower opened start out turned the same way. */
export const pictureTurn = (place: Pick<Place, 'species'>): number =>
  place.species < 0 ? -0.4 : -0.4 + place.species * 0.7;
