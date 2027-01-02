import { type Flower, type Petal, TAU } from './flower';
import type { PetalDye, PetalMark } from './paint';
import { colorIndex, petalColors, swatch } from './palette';

/** The `--bloom-*` tokens the canvas draws with. */
export interface BloomTheme {
  readonly dark: boolean;
  readonly paper: string;
  readonly ink: string;
  readonly seed: string;
  readonly incoming: string;
  readonly outgoing: string;
  readonly stem: string;
  readonly leaf: string;
  /** A petal on the ground, dry and brown. */
  readonly fallen: string;
}

/** How one flower is drawn right now. */
export interface FlowerView {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Radians the whole flower is turned. */
  readonly turn: number;
  /** Petals near `lensAngle` spread out by this much; 0 draws the flower as it is. */
  readonly lens: number;
  readonly lensAngle: number;
  readonly openness: (petal: Petal) => number;
  readonly alpha: (petal: Petal) => number;
}

/** Petals start here and end at the radius; imports cross the middle. */
export const HEART = 0.4;

const LENS_WIDTH = 0.62;
const GOLDEN_ANGLE = 2.39996;

export const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));
export const mix = (from: number, to: number, share: number): number => from + (to - from) * share;
export const smooth = (share: number): number => share * share * (3 - 2 * share);

/** The same angle between -π and π. */
export function wrapAngle(angle: number): number {
  const turned = (angle + Math.PI) % TAU;
  return (turned < 0 ? turned + TAU : turned) - Math.PI;
}

interface Shapes {
  readonly petals: readonly Path2D[];
  readonly rib: Path2D;
  readonly marks: Readonly<Record<PetalMark, Path2D>>;
  readonly leaf: Path2D;
}

let shapes: Shapes | null = null;

/** Unit shapes along the x axis, scaled to each petal when drawn. */
function getShapes(): Shapes {
  shapes ??= {
    petals: [
      new Path2D('M0 0C.25-.1.45-.52.78-.48C.93-.44 1-.2 1 0C1 .2.93.44.78.48C.45.52.25.1 0 0Z'),
      new Path2D('M0 0C.2-.3.45-.62.68-.4Q.86-.22 1 0Q.86.22.68.4C.45.62.2.3 0 0Z'),
      new Path2D('M0 0C.3-.06.5-.5.86-.52Q1.05-.36.93 0Q1.05.36.86.52C.5.5.3.06 0 0Z'),
    ],
    rib: new Path2D('M.05 0Q.5-.05.86 0Q.5.05.05 0Z'),
    marks: {
      line: new Path2D('M.3 0Q.6-.13.9 0Q.6.13.3 0Z'),
      dots: new Path2D(
        'M.4 0L.48-.16L.56 0L.48.16ZM.58 0L.66-.16L.74 0L.66.16ZM.76 0L.84-.16L.92 0L.84.16Z',
      ),
    },
    leaf: new Path2D('M0 0C.25-.42.7-.36 1-.05C.7.16.3.2 0 0Z'),
  };
  return shapes;
}

const MARK_COLOR = 'rgba(60, 10, 0, 0.85)';

/** Which colour a petal has: of its file, or of its place in the flower. */
const indexOf = (flower: Flower, petal: Petal, dye: PetalDye | null): number =>
  dye === null ? colorIndex(flower.species, petal.group) : dye.indexOf(petal.file);

export function petalFills(
  ctx: CanvasRenderingContext2D,
  dark: boolean,
): readonly CanvasGradient[] {
  return petalColors(dark).map(([base, tip]) => {
    const gradient = ctx.createLinearGradient(0, 0, 1, 0);
    gradient.addColorStop(0, base);
    gradient.addColorStop(0.45, base);
    gradient.addColorStop(1, tip);
    return gradient;
  });
}

/** Where a petal points once the flower is turned and spread, and how much wider it is. */
export function seenAngle(view: FlowerView, angle: number): { angle: number; scale: number } {
  const turned = angle + view.turn;
  if (view.lens < 0.01) return { angle: turned, scale: 1 };
  const offset = wrapAngle(turned - view.lensAngle);
  const share = Math.abs(offset) / LENS_WIDTH;
  if (share >= 1) return { angle: turned, scale: 1 };
  const spread = view.lens * share + 1;
  return {
    angle: view.lensAngle + (Math.sign(offset) * LENS_WIDTH * (view.lens + 1) * share) / spread,
    scale: (view.lens + 1) / (spread * spread),
  };
}

/** Where a petal points, and how long and wide it is drawn. */
export function petalSize(
  flower: Flower,
  view: FlowerView,
  petal: Petal,
): { readonly angle: number; readonly length: number; readonly width: number } {
  const start = view.radius * HEART;
  const { angle, scale } = seenAngle(view, petal.angle);
  const length = (view.radius - start) * petal.length * view.openness(petal);
  const width = clamp(
    flower.step * (start + length * 0.75) * 2.7 * scale ** 0.8,
    view.radius * 0.018,
    view.radius * (flower.petals.length < 24 ? 0.3 : 0.13),
  );
  return { angle, length, width };
}

export function drawPetals(
  ctx: CanvasRenderingContext2D,
  flower: Flower,
  view: FlowerView,
  fills: readonly CanvasGradient[],
  dye: PetalDye | null,
  ratio: number,
): void {
  const { petals: outlines, rib, marks } = getShapes();
  const outline = outlines[flower.species < 0 ? 0 : flower.species % outlines.length];
  if (outline === undefined) return;
  const start = view.radius * HEART;
  for (const petal of flower.drawOrder) {
    if (view.openness(petal) < 0.02) continue;
    const { angle, length, width } = petalSize(flower, view, petal);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    ctx.globalAlpha = view.alpha(petal);
    ctx.setTransform(
      ratio * cos * length,
      ratio * sin * length,
      -ratio * sin * width,
      ratio * cos * width,
      ratio * (view.x + cos * start),
      ratio * (view.y + sin * start),
    );
    ctx.fillStyle = fills[indexOf(flower, petal, dye)] ?? '';
    ctx.fill(outline);
    if (view.radius > 60) {
      const mark = dye?.markOf?.(petal.file) ?? null;
      if (mark === null) {
        ctx.fillStyle = 'rgba(40, 0, 25, 0.28)';
        ctx.fill(rib);
      } else {
        // On a wide petal a mark as wide as the petal would not look like a line.
        const slim = Math.min(1, (length * 0.5) / width);
        ctx.scale(1, slim);
        ctx.fillStyle = MARK_COLOR;
        ctx.fill(marks[mark]);
      }
    }
  }
  ctx.globalAlpha = 1;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

export type Curve = readonly [number, number, number, number, number, number, number, number];

/** An import inside a flower: from petal to petal, bending through the heart. */
export function importCurve(flower: Flower, view: FlowerView, from: Petal, to: Petal): Curve {
  const rim = view.radius * 0.392;
  const pull = view.radius * 0.17;
  const a = seenAngle(view, from.angle).angle;
  const b = seenAngle(view, to.angle).angle;
  const groupA = (flower.groups[from.group]?.middle ?? 0) + view.turn;
  const groupB = (flower.groups[to.group]?.middle ?? 0) + view.turn;
  return [
    view.x + Math.cos(a) * rim,
    view.y + Math.sin(a) * rim,
    view.x + Math.cos(groupA) * pull,
    view.y + Math.sin(groupA) * pull,
    view.x + Math.cos(groupB) * pull,
    view.y + Math.sin(groupB) * pull,
    view.x + Math.cos(b) * rim,
    view.y + Math.sin(b) * rim,
  ];
}

export function traceCurve(ctx: CanvasPath, curve: Curve): void {
  ctx.moveTo(curve[0], curve[1]);
  ctx.bezierCurveTo(curve[2], curve[3], curve[4], curve[5], curve[6], curve[7]);
}

export function pointOnCurve(curve: Curve, share: number): { x: number; y: number } {
  const rest = 1 - share;
  const at = (axis: 0 | 1): number =>
    rest ** 3 * curve[axis] +
    3 * rest * rest * share * (axis === 0 ? curve[2] : curve[3]) +
    3 * rest * share * share * (axis === 0 ? curve[4] : curve[5]) +
    share ** 3 * (axis === 0 ? curve[6] : curve[7]);
  return { x: at(0), y: at(1) };
}

/** Caps background import curves drawn per frame so dense graphs stay responsive. */
const MAX_DRAWN_IMPORTS = 4_000;

/** Every import of the flower, faint, in the colour of the petal it starts from. */
export function drawImports(
  ctx: CanvasRenderingContext2D,
  flower: Flower,
  view: FlowerView,
  theme: BloomTheme,
  dye: PetalDye | null,
  alpha: number,
): void {
  if (alpha <= 0) return;
  ctx.lineCap = 'round';
  // Browsers paint a line of one screen pixel on top of itself where it crosses, so faint
  // lines in a small flower would add up to strong ones.
  ctx.lineWidth = Math.max(alpha > 0.1 ? 0.5 : 0.7, view.radius * 0.0022);
  ctx.globalAlpha = alpha;
  const paths = new Map<number, Path2D>();
  let drawn = 0;
  for (const petal of flower.petals) {
    if (drawn >= MAX_DRAWN_IMPORTS) break;
    const color = indexOf(flower, petal, dye);
    const path = paths.get(color) ?? new Path2D();
    paths.set(color, path);
    for (const target of petal.imports) {
      if (drawn >= MAX_DRAWN_IMPORTS) break;
      traceCurve(path, importCurve(flower, view, petal, target));
      drawn += 1;
    }
  }
  for (const [color, path] of paths) {
    ctx.strokeStyle = swatch(color, theme.dark);
    ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

type SeedView = Pick<FlowerView, 'x' | 'y' | 'radius' | 'turn'>;

function seedSpread(flower: Flower, radius: number): number {
  const seeds = flower.seeds.length;
  return (
    radius *
    (flower.petals.length > 0
      ? 0.15 + 0.13 * Math.min(1, seeds / 500)
      : 0.5 + 0.2 * Math.min(1, seeds / 60))
  );
}

function seedSpot(view: SeedView, index: number, seeds: number, spread: number) {
  const angle = index * GOLDEN_ANGLE + view.turn;
  const distance = spread * Math.sqrt((index + 0.5) / seeds);
  return { x: view.x + Math.cos(angle) * distance, y: view.y + Math.sin(angle) * distance };
}

/** The same seed position used to paint the flower. */
export function seedPoint(flower: Flower, view: SeedView, file: number) {
  const index = flower.seedOf.get(file);
  return index === undefined
    ? null
    : seedSpot(view, index, flower.seeds.length, seedSpread(flower, view.radius));
}

/** Files without imports, scattered in the heart. A flower of only seeds is a dandelion. */
export function drawSeeds(
  ctx: CanvasRenderingContext2D,
  flower: Flower,
  view: SeedView,
  theme: BloomTheme,
  dye: PetalDye | null,
  alpha: number,
  /** Draws just these seeds, larger, over the ones that step back. */
  isPicked?: (file: number) => boolean,
): void {
  const petals = flower.petals.length;
  const seeds = flower.seeds.length;
  if (isPicked === undefined && petals > 0 && petals < 14) {
    // So few petals would look loose without something to hold them.
    ctx.globalAlpha = alpha * 0.2;
    ctx.fillStyle = theme.ink;
    ctx.beginPath();
    ctx.arc(view.x, view.y, view.radius * 0.43, 0, TAU);
    ctx.fill();
  }
  if (seeds > 0) {
    const spread = seedSpread(flower, view.radius);
    const size =
      clamp(
        (spread / Math.sqrt(seeds + 1)) * 0.62,
        0.7,
        view.radius * (petals > 0 ? 0.012 : 0.05),
      ) * (isPicked === undefined ? 1 : 1.4);
    const colors = new Map<string, { x: number; y: number }[]>();
    flower.seeds.forEach((file, index) => {
      if (isPicked?.(file) === false) return;
      const color = dye === null ? theme.seed : swatch(dye.indexOf(file), theme.dark);
      const spots = colors.get(color) ?? [];
      spots.push(seedSpot(view, index, seeds, spread));
      colors.set(color, spots);
    });
    for (const [color, spots] of colors) {
      if (petals === 0) {
        ctx.globalAlpha = alpha * 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.5, view.radius * 0.008);
        ctx.beginPath();
        for (const spot of spots) {
          ctx.moveTo(view.x, view.y);
          ctx.lineTo(spot.x, spot.y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const spot of spots) {
        ctx.moveTo(spot.x + size, spot.y);
        ctx.arc(spot.x, spot.y, size, 0, TAU);
      }
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** Radians a fallen petal can lie off level, to either side. */
const FALLEN_TILT = 0.7;

/** A petal that lies on the ground, for a file that is gone. `seed` picks how it fell. */
export function drawFallen(
  ctx: CanvasRenderingContext2D,
  theme: BloomTheme,
  { x, y, length }: { readonly x: number; readonly y: number; readonly length: number },
  seed: number,
): void {
  const outline = getShapes().petals[seed % 3];
  if (outline === undefined) return;
  const turn = Math.sin(seed * 12.9) * FALLEN_TILT + (seed % 2) * Math.PI;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(length, length * 0.5);
  ctx.translate(-0.5, 0);
  ctx.fillStyle = theme.fallen;
  ctx.fill(outline);
  ctx.fillStyle = theme.ink;
  ctx.globalAlpha *= 0.45;
  ctx.fill(getShapes().rib);
  ctx.restore();
}

export interface StemPlace {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Picks the bend, so neighbours do not grow in parallel. */
  readonly bend: number;
  readonly alpha: number;
  readonly lean: number;
}

/** A stem from a flower to the bottom edge, with leaves when there is room. */
export function drawStem(
  ctx: CanvasRenderingContext2D,
  theme: BloomTheme,
  height: number,
  stem: StemPlace,
): void {
  const { x, y, radius, bend, alpha, lean } = stem;
  const footY = height + 20;
  if (footY <= y) return;
  const footX = x + Math.sin(bend * 2.1) * 46;
  const midX = (x + footX) / 2 + Math.cos(bend * 1.7) * 26;
  const midY = (y + footY) / 2;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = theme.stem;
  ctx.lineWidth = clamp(radius * 0.055, 2, 9);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + (midX - x) * 0.5 * Math.min(1, radius / (footY - y)), y + radius * 0.5);
  ctx.quadraticCurveTo(midX, midY, footX, footY);
  ctx.stroke();
  if (footY - y - radius > 60) {
    ctx.fillStyle = theme.leaf;
    const size = clamp(radius * 0.55, 16, 60);
    for (const [share, side] of [
      [0.62, 1],
      [0.78, -1],
    ] as const) {
      const rest = 1 - share;
      const leafX = rest * rest * x + 2 * rest * share * midX + share * share * footX;
      const leafY = rest * rest * y + 2 * rest * share * midY + share * share * footY;
      if (leafY < y + radius + 14) continue;
      ctx.save();
      ctx.translate(leafX, leafY);
      ctx.rotate(side > 0 ? -0.5 + lean : Math.PI + 0.5 + lean);
      ctx.scale(size, size * side);
      ctx.fill(getShapes().leaf);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
}
