import type { Area } from './arrange';
import type { BloomTheme } from './draw';
import { clamp } from './draw';

const FAMILY = "'Figtree Variable', Figtree, sans-serif";

export interface LabelStyle {
  readonly size: number;
  readonly weight: 500 | 600 | 700;
  /** Ink pill with paper text, for what a person points at or has open. */
  readonly pill?: boolean;
  /** Drawn even where it covers another label. */
  readonly always?: boolean;
}

/** `left` and `right` end at the point, `middle` is centred on it. */
export type LabelSide = 'left' | 'right' | 'middle';

export interface LabelPlace {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** Left, top, right, bottom. */
type Box = readonly [number, number, number, number];

/** Writes labels on the canvas, and skips the ones that would cover another. */
export class LabelBoard {
  readonly #taken: Box[] = [];
  readonly #deferred: (() => void)[] = [];

  constructor(
    private readonly ctx: CanvasRenderingContext2D,
    private readonly theme: BloomTheme,
    private readonly bounds: Area,
  ) {
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 1;
  }

  #coveredBy(box: Box): Box | undefined {
    return this.#taken.find(
      (other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1],
    );
  }

  #setFont(style: LabelStyle): void {
    this.ctx.font = `${style.weight} ${style.size}px ${FAMILY}`;
  }

  /** Shortens a name from its end until it fits (code-point safe, binary search). */
  fit(text: string, width: number, style: LabelStyle): string {
    this.#setFont(style);
    if (this.ctx.measureText(text).width <= width) return text;
    const chars = [...text];
    if (chars.length <= 4) return text;
    let low = 4;
    let high = chars.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = `${chars.slice(0, mid).join('')}…`;
      if (this.ctx.measureText(candidate).width <= width) low = mid;
      else high = mid - 1;
    }
    return `${chars.slice(0, low).join('')}…`;
  }

  /** Returns where the label ended up, or `null` when there was no room for it. */
  write(
    text: string,
    x: number,
    y: number,
    style: LabelStyle,
    side: LabelSide = 'middle',
    defer = false,
  ): LabelPlace | null {
    const { ctx, bounds } = this;
    this.#setFont(style);
    const padding = style.pill ? 10 : 2;
    const height = style.pill ? style.size + 14 : style.size + 4;
    const width = ctx.measureText(text).width + padding * 2;
    const start = side === 'middle' ? x - width / 2 : side === 'left' ? x - width : x;
    const left = clamp(start, bounds.x, Math.max(bounds.x, bounds.x + bounds.width - width));
    const top = bounds.y + height / 2;
    const bottom = bounds.y + bounds.height - height / 2;
    const boxAt = (at: number): Box => [
      left - 3,
      at - height / 2,
      left + width + 3,
      at + height / 2,
    ];
    let middle = clamp(y, top, bottom);
    let covered = this.#coveredBy(boxAt(middle));
    if (covered !== undefined && style.pill) {
      // Two pills are both wanted, so the later one goes just above or below.
      const above = covered[1] - height / 2 - 2;
      const below = covered[3] + height / 2 + 2;
      const [near, far] = middle - above < below - middle ? [above, below] : [below, above];
      const free = [near, far].find(
        (at) => at >= top && at <= bottom && this.#coveredBy(boxAt(at)) === undefined,
      );
      if (free !== undefined) {
        middle = free;
        covered = undefined;
      }
    }
    const box = boxAt(middle);
    if (covered !== undefined && !style.always) return null;
    const place = {
      left,
      right: left + width,
      top: middle - height / 2,
      bottom: middle + height / 2,
    };
    this.#taken.push(box);
    if (defer) this.#deferred.push(() => this.#paint(text, place, style));
    else this.#paint(text, place, style);
    return place;
  }

  /** Paint reserved labels above connector lines. */
  flush(): void {
    for (const paint of this.#deferred) paint();
    this.#deferred.length = 0;
  }

  #paint(text: string, { left, right, top, bottom }: LabelPlace, style: LabelStyle): void {
    const { ctx, theme } = this;
    this.#setFont(style);
    const middle = (top + bottom) / 2;
    if (style.pill) {
      ctx.fillStyle = theme.ink;
      ctx.beginPath();
      ctx.roundRect(left, top, right - left, bottom - top, (bottom - top) / 2);
      ctx.fill();
      ctx.fillStyle = theme.paper;
      ctx.fillText(text, left + 10, middle + 1);
      return;
    }
    // An outline in the paper colour keeps the text readable over petals.
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = theme.paper;
    ctx.strokeText(text, left + 2, middle);
    ctx.fillStyle = theme.ink;
    ctx.fillText(text, left + 2, middle);
  }
}
