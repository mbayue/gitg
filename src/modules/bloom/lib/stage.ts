import { type Area, arrangeGarden, type Spot } from './arrange';
import { type Bloom, linkCount } from './bloom';
import {
  type BloomTheme,
  type Curve,
  clamp,
  drawImports,
  drawPetals,
  drawSeeds,
  drawStem,
  type FlowerView,
  HEART,
  importCurve,
  mix,
  petalFills,
  pointOnCurve,
  seenAngle,
  smooth,
  traceCurve,
  wrapAngle,
} from './draw';
import { type Flower, type Petal, TAU } from './flower';
import { LabelBoard, type LabelSide, type LabelStyle } from './labels';
import { type Neighbour, neighboursOf } from './neighbours';
import type { GardenFlower, Place } from './places';

/** What the stage shows. It works out by itself how to get there from what it showed before. */
export interface Scene {
  readonly place: Place;
  readonly file: number | null;
  /** Files found by a search; everything else steps back. */
  readonly found: ReadonlySet<number> | null;
}

/** A name cut shorter than this says too little to show. */
const SHORTEST_NAME = 110;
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
  bornAt: number;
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
const FULL_LENS = 4.5;
const FRAME_SAMPLES = 240;

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Draws a `Bloom` and answers the pointer. It owns the canvas and every
 * animation; React only tells it what to show. Nothing here is reachable with a
 * keyboard, so each event must have a counterpart in the page.
 */
export class Stage {
  readonly #ctx: CanvasRenderingContext2D;
  readonly #fills: readonly CanvasGradient[];
  readonly #pictures = new Map<GardenFlower, Picture>();
  readonly #doorPictures = new Map<GardenFlower, Picture>();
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
    this.#fills = petalFills(ctx);
  }

  destroy(): void {
    this.#destroyed = true;
    cancelAnimationFrame(this.#request);
    this.#request = 0;
    for (const picture of this.#pictures.values()) {
      picture.canvas.width = 0;
      picture.canvas.height = 0;
    }
    for (const picture of this.#doorPictures.values()) {
      picture.canvas.width = 0;
      picture.canvas.height = 0;
    }
    if (this.#open?.seeds != null) {
      this.#open.seeds.canvas.width = 0;
      this.#open.seeds.canvas.height = 0;
    }
    this.#pictures.clear();
    this.#doorPictures.clear();
    this.#lift.clear();
    this.#open = null;
    this.#travel = null;
    this.#litCache = null;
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
    this.#scene = scene;
    if (before?.place !== scene.place) this.#go(before?.place ?? null, scene.place);
    // The flower turns under a pointer that has not moved, which is not pointing.
    if (before?.file !== scene.file) this.#pointer = null;
    this.refresh();
  }

  setPointer(point: Point | null): void {
    if (this.#destroyed) return;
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
    if (scene === null || this.#travel !== null) return;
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
  } {
    const open = this.#open;
    const view = open?.circle == null ? null : this.#viewOf(open, 1);
    const petals =
      open === null || view === null
        ? []
        : open.flower.petals.map((petal) => {
            const { angle } = seenAngle(view, petal.angle);
            const reach = view.radius * (HEART + 0.6 * petal.length * 0.6);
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
    if (from !== null && entered !== undefined && this.#size !== null) {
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
    if (from !== null && left !== undefined && this.#size !== null) {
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
      bornAt: grown ? Number.NEGATIVE_INFINITY : now,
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
    if (open === null) {
      const { garden } = this.#scene?.place ?? {};
      if (garden == null) return true;
      return garden.flowers.every((flower) => this.#pictures.has(flower));
    }
    return this.#still || performance.now() - open.bornAt > 1300;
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

    let waiting = false;
    if (this.#travel !== null) waiting = this.#drawTravel(this.#travel, theme, startedAt, elapsed);
    else if (scene.place.garden !== null) waiting = this.#drawPlace(scene.place, theme, startedAt);
    else if (this.#open !== null) this.#drawOpen(this.#open, scene, theme, startedAt, elapsed);

    this.#frames += 1;
    this.#frameTimes.push(performance.now() - startedAt);
    if (this.#frameTimes.length > FRAME_SAMPLES) this.#frameTimes.shift();
    // Standing still costs nothing: with reduced motion only a change draws again.
    if (!this.#still || waiting) this.refresh();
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
    this.#labelGarden(place, theme);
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
    const lit = this.#litFlowers(place);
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
        alpha: shown * Math.min(1, grown * 2) * (lit === null || lit.has(index) ? 1 : 0.28),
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
    if (camera.only === null) this.#drawTies(garden.ties, theme, seconds, lit !== null);

    let budget = PICTURE_BUDGET_MS;
    let waiting = false;
    garden.flowers.forEach((flower, index) => {
      const standing = this.#standing[index];
      const spot = spots[index];
      if (standing === undefined || spot === undefined || standing.alpha < 0.01) return;
      const before = performance.now();
      const picture = this.#pictureOf(flower, spot.radius, theme, budget > 0);
      budget -= performance.now() - before;
      if (picture === null) {
        waiting = true;
        return;
      }
      ctx.globalAlpha = standing.alpha;
      this.#stamp(picture, standing, standing.sway * 0.045);
    });
    ctx.globalAlpha = 1;
    return waiting;
  }

  #litFlowers(place: Place): ReadonlySet<number> | null {
    const { garden } = place;
    const found = this.#scene?.found ?? null;
    if (garden === null || found === null) return null;
    if (this.#litCache?.place === place && this.#litCache.found === found) {
      return this.#litCache.lit;
    }
    const lit = new Set<number>();
    for (const file of found) lit.add(garden.flowerOf[file] ?? -1);
    this.#litCache = { place, found, lit };
    return lit;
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
    for (const { from, to, count } of ties.slice(0, 46)) {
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
   * A garden flower, drawn once and then reused. Returns the picture it has when
   * there is no time left to draw a better one, and `null` when it has none.
   */
  #pictureOf(
    flower: GardenFlower,
    radius: number,
    theme: BloomTheme,
    mayDraw: boolean,
    cache: Map<GardenFlower, Picture> = this.#pictures,
  ): HTMLCanvasElement | null {
    const ratio = this.#size?.ratio ?? 1;
    // Rounded, so a small change of size reuses the picture.
    const key = [theme.dark, Math.round((radius * ratio) / 12)].join();
    const known = cache.get(flower);
    if (known?.key === key) return known.canvas;
    if (!mayDraw) return known?.canvas ?? null;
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
      alpha: () => 1,
    };
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (drawn.petals.length > 0) {
      ctx.fillStyle = theme.paper;
      ctx.beginPath();
      ctx.arc(centre, centre, radius * 0.42, 0, TAU);
      ctx.fill();
      drawImports(ctx, drawn, view, theme, 0.34);
    }
    drawSeeds(ctx, drawn, view, theme, 1);
    drawPetals(ctx, drawn, view, petalFills(ctx), ratio);
    cache.set(flower, { canvas, key });
    return canvas;
  }

  #seedsOf(open: OpenFlower, theme: BloomTheme): HTMLCanvasElement | null {
    const ratio = this.#size?.ratio ?? 1;
    const { radius } = open.circle ?? this.#circleFor(open.place);
    const key = [theme.dark, Math.round((radius * ratio) / 12)].join();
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
    drawSeeds(ctx, open.flower, { x: centre, y: centre, radius, turn: 0 }, theme, 1);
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

  #labelGarden(place: Place, theme: BloomTheme): void {
    const size = this.#size;
    if (size === null || place.garden === null) return;
    const board = this.#board(theme, size);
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
    place.garden.flowers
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
          name,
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
    const target = this.#circleFor(open.place);
    open.circle ??= target;
    const focus = scene.file === null ? null : (open.flower.petalOf.get(scene.file) ?? null);
    this.#aim(open, focus, elapsed);

    const door = this.#pointer === null ? null : this.#doorAt(this.#pointer);
    const pointed = this.#pointer === null || door !== null ? null : this.#petalAt(this.#pointer);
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
    if (open.place.parent !== null) {
      drawStem(ctx, theme, size.height, { ...open.circle, bend: 1, alpha: 1, lean: 0 });
    }
    const view = this.#viewOf(open, 1);
    const light = this.#lightOf(open, focus);
    this.#drawDoorLines(open, view, focus, theme, scene.file);
    this.#drawPetalsOf(open, theme, 1, open.circle, elapsed, { focus, now, light });
    this.#labelOpen(open, scene, focus, theme, now, hot, light);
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
      wanted = FULL_LENS;
    } else if (focus !== null) {
      open.lensAngle +=
        wrapAngle(focus.angle + open.turn - open.lensAngle) * this.#ease(elapsed, 140);
      wanted = FULL_LENS;
    }
    // A few petals are wide enough already.
    wanted *= Math.min(1, open.flower.petals.length / 90);
    open.lens += (wanted - open.lens) * this.#ease(elapsed, 130);
  }

  /** Highlights the open file, its connected/found petals, or dims the rest. */
  #lightOf(open: OpenFlower, focus: Petal | null): ((petal: Petal) => PetalLight) | null {
    const scene = this.#scene;
    if (scene === null) return null;
    if (scene.file !== null) {
      const near = new Set([
        ...(this.bloom.imports[scene.file] ?? []),
        ...(this.bloom.importedBy[scene.file] ?? []),
      ]);
      return (petal) => (petal === focus ? 'focus' : near.has(petal.file) ? 'near' : 'dim');
    }
    const { found } = scene;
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
      readonly focus: Petal | null;
      readonly now: number;
      readonly light: ((petal: Petal) => PetalLight) | null;
    },
  ): void {
    const ctx = this.#ctx;
    const { flower } = open;
    const now = detail?.now ?? performance.now();
    const age = now - open.bornAt;
    const light = detail?.light ?? null;
    for (const petal of flower.petals) {
      const level = light === null ? 'near' : light(petal);
      let openness = level === 'focus' ? 1.12 : level === 'near' ? 1 : 0.42;
      let shown = level === 'dim' ? 0.3 : 1;
      if (petal === this.#hovered) {
        openness = Math.max(openness, 0.7) * 1.12;
        shown = 1;
      }
      // Petals come up one after another, around the flower.
      const grown = this.#still ? 1 : clamp((age - (petal.angle / TAU) * 900) / 260, 0, 1);
      const isOpen = open.openness[petal.index] ?? 0;
      const isShown = open.alpha[petal.index] ?? 1;
      open.openness[petal.index] =
        isOpen + (openness * grown - isOpen) * this.#ease(elapsed, grown < 1 ? 90 : 150);
      open.alpha[petal.index] = isShown + (shown - isShown) * this.#ease(elapsed, 130);
    }

    const view = this.#viewOf(open, alpha, circle);
    if (open.place.parent !== null) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = theme.paper;
      ctx.beginPath();
      ctx.arc(view.x, view.y, view.radius * HEART, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    const woven = this.#still ? 1 : clamp((age - 300) / 900, 0, 1);
    drawImports(ctx, flower, view, theme, woven * alpha * (light === null ? 0.42 : 0.1));
    const scattered = this.#still ? 1 : clamp(age / 900, 0, 1);
    ctx.globalAlpha = alpha * (light === null ? scattered : 0.25);
    const seeds = this.#seedsOf(open, theme);
    if (seeds !== null) this.#stamp(seeds, circle, open.turn, SEED_REACH);
    ctx.globalAlpha = 1;
    if (detail !== undefined) this.#drawStrongImports(open, view, detail.focus, theme, now);
    drawPetals(ctx, flower, view, this.#fills, this.#size?.ratio ?? 1);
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
    const ctx = this.#ctx;
    const other = focus === null || this.#hovered === focus ? null : this.#hovered;
    const isPicked = petal.imports.concat(petal.importedBy).some((linked) => linked === other);
    const strokes = (
      curves: readonly Curve[],
      color: string,
      width: number,
      alpha: number,
    ): void => {
      if (curves.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (const curve of curves) traceCurve(ctx, curve);
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (this.#still || alpha < 0.5) return;
      // A dot runs from the importing file to the imported one.
      ctx.fillStyle = color;
      ctx.beginPath();
      curves.slice(0, 120).forEach((curve, index) => {
        const dot = pointOnCurve(curve, (now / 1700 + index * 0.381966) % 1);
        ctx.moveTo(dot.x + width * 1.7, dot.y);
        ctx.arc(dot.x, dot.y, width * 1.7, 0, TAU);
      });
      ctx.fill();
    };
    const draw = (all: readonly Petal[], out: boolean, color: string, width: number): void => {
      const curveTo = (linked: Petal): Curve =>
        out
          ? importCurve(open.flower, view, petal, linked)
          : importCurve(open.flower, view, linked, petal);
      if (isPicked) {
        strokes(all.filter((linked) => linked !== other).map(curveTo), color, width * 0.6, 0.25);
        strokes(all.filter((linked) => linked === other).map(curveTo), color, width * 1.9, 1);
      } else strokes(all.map(curveTo), color, width, all.length > 60 ? 0.5 : 0.85);
    };
    draw(petal.importedBy, false, theme.incoming, 1.7);
    draw(petal.imports, true, theme.outgoing, 2.6);
  }

  // Flowers next door

  #neighbours(open: OpenFlower, file: number | null): readonly Neighbour[] {
    const size = this.#size;
    if (open.place.parent === null || size === null || size.compact) return [];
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

    this.#doors.forEach((door, index) => {
      const garden = door.neighbour.flower;
      const picture = this.#pictureOf(garden, 60, theme, true, this.#doorPictures);
      const radius = door.radius * (door.neighbour === hot ? 1.12 : 1);
      if (picture !== null) {
        const sway = this.#still ? 0 : Math.sin((now / 1000) * 0.9 + index) * 0.06;
        this.#stamp(picture, { ...door, radius }, sway);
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
        `${NUMBER_FORMAT.format(count)} ${count === 1 ? 'import' : 'imports'}`,
        door.x,
        door.y + door.radius + 25,
        { ...style, weight: 500 },
      );
    });

    // Names stop before the column of neighbours (each label spans up to DOOR_COLUMN_WIDTH).
    const column = Math.min(...this.#doors.map((door) => door.x)) - 64;
    /** Text at the tip of a petal, on the side the petal points to. */
    const atTip = (
      name: string,
      longest: number,
      angle: number,
      length: number,
      style: LabelStyle,
    ): void => {
      const cos = Math.cos(angle);
      const side: LabelSide = cos > 0.3 ? 'right' : cos < -0.3 ? 'left' : 'middle';
      const x = view.x + cos * length;
      const room = side === 'right' ? column - x : side === 'middle' ? (column - x) * 2 : longest;
      if (!style.always && room < Math.min(longest, SHORTEST_NAME)) return;
      const text = board.fit(name, style.always ? longest : Math.min(longest, room), style);
      board.write(text, x, view.y + Math.sin(angle) * (length + style.size), style, side);
    };
    const labelPetal = (petal: Petal, style: LabelStyle): void => {
      const name = this.bloom.files[petal.file]?.label ?? '';
      const length = start + reach * petal.length * (open.openness[petal.index] ?? 1) + 9;
      atTip(name, 260, seenAngle(view, petal.angle).angle, length, style);
    };
    const pill: LabelStyle = { size: 16, weight: 700, pill: true, always: true };
    if (focus !== null) labelPetal(focus, pill);
    if (this.#hovered !== null && this.#hovered !== focus) labelPetal(this.#hovered, pill);

    if (light !== null) {
      const imported = new Set(scene.file === null ? [] : this.bloom.imports[scene.file]);
      const first = (petal: Petal): number => (imported.has(petal.file) ? 1 : 0);
      flower.petals
        .filter((petal) => petal !== focus && petal !== this.#hovered && light(petal) !== 'dim')
        .sort(
          (a, b) =>
            first(b) - first(a) || linkCount(this.bloom, b.file) - linkCount(this.bloom, a.file),
        )
        .slice(0, size.compact ? 6 : 16)
        .forEach((petal) => {
          labelPetal(petal, { size: size.compact ? 13 : 14, weight: 600 });
        });
      return;
    }
    [...flower.groups]
      .sort((a, b) => b.count - a.count)
      .slice(0, size.compact ? 7 : 20)
      .forEach((group) => {
        const style: LabelStyle = { size: size.compact ? 13 : 16, weight: 600 };
        const angle = seenAngle(view, group.middle).angle;
        atTip(group.name, 240, angle, start + reach * group.longest + 12, style);
      });
  }
}

/** A garden flower and the same flower opened start out turned the same way. */
const pictureTurn = (place: Pick<Place, 'species'>): number =>
  place.species < 0 ? -0.4 : -0.4 + place.species * 0.7;
