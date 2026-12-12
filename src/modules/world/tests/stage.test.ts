import { describe, expect, it } from 'bun:test';
import { createParser } from '@openuidev/react-lang';
import { answerLibrary } from '@/modules/answer';
import {
  findIslandLoose,
  resolveStage,
  stageDirectionsFromResult,
  WORLD_CAMERA_GLIDE_MS,
  WORLD_SCENE_SUMMARY,
  type WorldFocusDirection,
  type WorldScene,
  type WorldStageDirection,
} from '@/modules/world';
import { ZOD_WORLD } from './fixtures';

const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');

function directions(program: string): WorldStageDirection[] {
  return stageDirectionsFromResult(parser.parse(program));
}

function focus(subject: string, direction?: WorldFocusDirection): WorldStageDirection {
  return { kind: 'focus', subject, direction: direction ?? 'island' };
}

const ZOD = 'package:packages/zod';
const MINI = 'package:packages/mini';

function keyOf(world: typeof ZOD_WORLD, label: string): string {
  const island = world.islands.find((entry) => entry.label === label);
  if (island === undefined) throw new Error(`missing fixture island ${label}`);
  return island.key;
}

describe('loose Island names', () => {
  it('matches by label regardless of case', () => {
    expect(findIslandLoose(ZOD_WORLD, 'ZOD')?.key).toBe(ZOD);
    expect(findIslandLoose(ZOD_WORLD, '  @Zod/Mini ')?.key).toBe(MINI);
  });

  it('matches a path and its last segment', () => {
    expect(findIslandLoose(ZOD_WORLD, 'packages/zod')?.key).toBe(ZOD);
    expect(findIslandLoose(ZOD_WORLD, 'packages/mini')?.key).toBe(MINI);
    expect(findIslandLoose(ZOD_WORLD, 'mini')?.key).toBe(MINI);
    expect(findIslandLoose(ZOD_WORLD, 'repository root')?.key).toBe('repo:colinhacks/zod');
  });

  it('matches a partial name, preferring the longer label', () => {
    expect(findIslandLoose(ZOD_WORLD, 'integration')?.key).toBe(
      keyOf(ZOD_WORLD, '@zod/integration'),
    );
    expect(findIslandLoose(ZOD_WORLD, 'the zod package')?.key).toBe(ZOD);
  });

  it('returns nothing for an unknown name', () => {
    expect(findIslandLoose(ZOD_WORLD, 'vue')).toBeUndefined();
    expect(findIslandLoose(ZOD_WORLD, '   ')).toBeUndefined();
  });
});

describe('stage direction resolution', () => {
  it('lights exactly the dependents of an Island and the Bridges into it', () => {
    const stage = resolveStage(ZOD_WORLD, [focus('zod', 'dependents')]);

    expect(stage.directed).toBe(true);
    const dependents = ZOD_WORLD.bridges
      .filter((bridge) => bridge.to === ZOD)
      .map((bridge) => bridge.from);
    expect(dependents).toHaveLength(7);
    expect([...stage.scene.focus].sort()).toEqual([ZOD, ...dependents].sort());
    expect(stage.scene.litBridges.size).toBe(7);
    expect(stage.scene.dim).toBe(true);
    expect(stage.scene.fog.size).toBe(0);
    expect(stage.badges.get(ZOD)).toBe('7 dependents');
    for (const key of dependents) expect(stage.badges.get(key)).toBe('depends');
  });

  it('lights what an Island depends on and the Bridges out of it', () => {
    const integration = keyOf(ZOD_WORLD, '@zod/integration');
    const stage = resolveStage(ZOD_WORLD, [focus('integration', 'dependencies')]);
    const outgoing = ZOD_WORLD.bridges.filter((bridge) => bridge.from === integration);

    expect(outgoing).toHaveLength(2);
    expect([...stage.scene.focus].sort()).toEqual(
      [integration, ...outgoing.map((bridge) => bridge.to)].sort(),
    );
    expect(stage.scene.litBridges.size).toBe(2);
    expect(stage.badges.get(integration)).toBe('2 dependencies');
    for (const bridge of outgoing) expect(stage.badges.get(bridge.to)).toBe('used');
  });

  it('lights the largest Islands with their file counts', () => {
    const stage = resolveStage(ZOD_WORLD, [focus('largest', 'largest')]);

    expect(stage.scene.focus.size).toBe(3);
    expect(stage.scene.focus.has(ZOD)).toBe(true);
    expect(stage.scene.focus.has('repo:colinhacks/zod')).toBe(true);
    expect(stage.scene.dim).toBe(true);
    expect(stage.badges.get(ZOD)).toBe('3 files');
    expect(stage.badges.get('repo:colinhacks/zod')).toBe('3 files');
  });

  it('lights one named Island alone', () => {
    const stage = resolveStage(ZOD_WORLD, [focus('@zod/docs', 'island')]);

    expect([...stage.scene.focus]).toEqual([keyOf(ZOD_WORLD, '@zod/docs')]);
    expect(stage.scene.dim).toBe(true);
    expect(stage.scene.litBridges.size).toBe(0);
    expect(stage.badges.get(keyOf(ZOD_WORLD, '@zod/docs'))).toBe('1 file');
  });

  it('hazes exactly the Islands that hold diagnostics', () => {
    const stage = resolveStage(ZOD_WORLD, [{ kind: 'haze', what: 'diagnostics' }]);
    const hazed = ZOD_WORLD.diagnosticsByIsland.filter((entry) => entry.count > 0);

    expect(stage.directed).toBe(true);
    expect([...stage.scene.fog].sort()).toEqual(hazed.map((entry) => entry.island).sort());
    expect([...stage.scene.focus].sort()).toEqual(hazed.map((entry) => entry.island).sort());
    expect(stage.scene.dim).toBe(true);
    for (const entry of hazed) {
      const label = entry.count === 1 ? '1 issue' : `${entry.count} issues`;
      expect(stage.badges.get(entry.island)).toBe(label);
    }
  });

  it('keeps the camera still when a Focus subject matches no Island', () => {
    const base: WorldScene = { ...WORLD_SCENE_SUMMARY, dim: true, focus: new Set([ZOD]) };
    const stage = resolveStage(ZOD_WORLD, [focus('vue', 'dependents')], base);

    expect(stage.directed).toBe(false);
    expect(stage.scene).toBe(base);
    expect(stage.badges.size).toBe(0);
    expect(stage.misses).toEqual(['vue']);
  });

  it('leaves the World as it was without stage directions', () => {
    const base: WorldScene = { ...WORLD_SCENE_SUMMARY, dim: true, focus: new Set([ZOD]) };
    const stage = resolveStage(ZOD_WORLD, [], base);

    expect(stage.directed).toBe(false);
    expect(stage.scene).toBe(base);
    expect(stage.misses).toEqual([]);
  });

  it('treats a Haze with no diagnostics as a no-op', () => {
    const clean = { ...ZOD_WORLD, diagnosticsByIsland: [] };
    const base: WorldScene = { ...WORLD_SCENE_SUMMARY, dim: true, focus: new Set([ZOD]) };
    const stage = resolveStage(clean, [{ kind: 'haze', what: 'diagnostics' }], base);

    expect(stage.directed).toBe(false);
    expect(stage.scene).toBe(base);
  });

  it('keeps the camera glide inside the motion budget', () => {
    expect(WORLD_CAMERA_GLIDE_MS).toBeLessThanOrEqual(700);
  });
});

describe('reading stage directions from a program', () => {
  it('reads Focus and Haze in declaration order', () => {
    const program = [
      'root = Stack([focus, haze])',
      'focus = Focus("zod", "dependents")',
      'haze = Haze("diagnostics")',
    ].join('\n');
    expect(directions(program)).toEqual([
      { kind: 'focus', subject: 'zod', direction: 'dependents' },
      { kind: 'haze', what: 'diagnostics' },
    ]);
  });

  it('defaults a bare Focus to the Island, and the word largest to the size question', () => {
    const program = ['root = Stack([a, b])', 'a = Focus("zod")', 'b = Focus("largest")'].join('\n');
    expect(directions(program)).toEqual([
      { kind: 'focus', subject: 'zod', direction: 'island' },
      { kind: 'focus', subject: 'largest', direction: 'largest' },
    ]);
  });

  it('drops invalid and unknown stage directions with the rest of the invalid components', () => {
    const program = [
      'root = Stack([bad, weather, note])',
      'bad = Focus("zod", "sideways")',
      'weather = Weather("rain")',
      'note = Note("Still here")',
    ].join('\n');
    expect(directions(program)).toEqual([]);
  });

  it('finds stage directions nested inside a Stack of components', () => {
    expect(directions('root = Stack([Focus("zod", "island")])')).toEqual([
      { kind: 'focus', subject: 'zod', direction: 'island' },
    ]);
  });

  it('ignores a program with no stage directions', () => {
    expect(directions('root = Stack([Heading("Files")])')).toEqual([]);
    expect(stageDirectionsFromResult(null)).toEqual([]);
  });
});
