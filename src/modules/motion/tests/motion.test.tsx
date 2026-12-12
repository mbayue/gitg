import { afterEach, describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CountUp,
  cappedStagger,
  MotionEntrance,
  MotionList,
  MotionListItem,
  MotionReveal,
  prefersReducedMotion,
} from '@/modules/motion';

/** A `matchMedia` that reports the given reduced-motion preference. */
function installReducedMotion(reduce: boolean): void {
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduce : false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

afterEach(() => {
  delete (globalThis as { matchMedia?: unknown }).matchMedia;
});

describe('motion preference', () => {
  it('reads the reduced-motion signal, defaulting to motion on', () => {
    expect(prefersReducedMotion()).toBe(false);
    installReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
  });
});

describe('entrance primitives', () => {
  it('render the final state immediately under reduced motion', () => {
    installReducedMotion(true);

    const markup = renderToStaticMarkup(
      <MotionEntrance stagger={0.05}>
        <MotionReveal className="first">One</MotionReveal>
        <MotionReveal className="second">Two</MotionReveal>
      </MotionEntrance>,
    );

    expect(markup).toContain('One');
    expect(markup).toContain('Two');
    // No hidden offset, no opacity animation: the content is simply there.
    expect(markup).not.toContain('opacity');
    expect(markup).not.toContain('translateY');
  });

  it('start hidden and rise when motion is allowed', () => {
    installReducedMotion(false);

    const markup = renderToStaticMarkup(
      <MotionEntrance>
        <MotionReveal>One</MotionReveal>
      </MotionEntrance>,
    );

    expect(markup).toContain('translateY(12px)');
    expect(markup).toContain('opacity:0.001');
  });
});

describe('count-up', () => {
  it('shows the final number immediately under reduced motion', () => {
    installReducedMotion(true);

    expect(renderToStaticMarkup(<CountUp value={1234} />)).toContain('1,234');
  });

  it('starts from zero when motion is allowed', () => {
    installReducedMotion(false);

    expect(renderToStaticMarkup(<CountUp value={1234} />)).toContain('>0<');
  });
});

describe('list reorder', () => {
  it('renders the same order as a labelled list, without drag under reduced motion', () => {
    installReducedMotion(true);

    const markup = renderToStaticMarkup(
      <MotionList values={['a', 'b']} onReorder={() => undefined} label="Packages">
        <MotionListItem value="a">Alpha</MotionListItem>
        <MotionListItem value="b">Beta</MotionListItem>
      </MotionList>,
    );

    expect(markup).toContain('aria-label="Packages"');
    expect(markup.indexOf('Alpha')).toBeLessThan(markup.indexOf('Beta'));
    // No drag affordance at all: the rows are plain list items.
    expect(markup).not.toContain('touch-action');
  });

  it('is draggable when motion is allowed', () => {
    installReducedMotion(false);

    const markup = renderToStaticMarkup(
      <MotionList values={['a']} onReorder={() => undefined} label="Packages">
        <MotionListItem value="a">Alpha</MotionListItem>
      </MotionList>,
    );

    expect(markup).toContain('draggable="false"');
    expect(markup).toContain('touch-action:pan-x');
  });
});

describe('table stagger', () => {
  it('keeps the per-row delay for short tables and caps the total for long ones', () => {
    expect(cappedStagger(0.04, 5)).toBe(0.04);
    expect(cappedStagger(0.04, 100) * 100).toBeCloseTo(0.6, 5);
    expect(cappedStagger(0.04, 0)).toBe(0.04);
  });
});
