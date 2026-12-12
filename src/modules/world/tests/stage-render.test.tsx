import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorldView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary } from '@/modules/answer';
import { resolveStage, stageDirectionsFromResult } from '@/modules/world';
import { VIEW, WORLD, ZOD_WORLD } from './fixtures';

/**
 * Golden programs through the one Renderer the World uses: the cards come out
 * of the program, and the stage directions come out of the same parsed tree.
 * Every count below is read from the fixture World, never written in a label.
 */

const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');

function Program({
  program,
  world,
}: {
  readonly program: string;
  readonly world: WorldView;
}): ReactElement {
  return (
    <AnswerFactsProvider view={VIEW} ask={() => undefined} world={world}>
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

function render(program: string, world: WorldView): string {
  return renderToStaticMarkup(<Program program={program} world={world} />);
}

function stageFor(program: string, world: WorldView) {
  return resolveStage(world, stageDirectionsFromResult(parser.parse(program)));
}

function dataRows(html: string): number {
  // Tappable rows carry attributes; the header row is not a data row.
  return Math.max(0, (html.match(/<tr(?:\s[^>]*)?>/g) ?? []).length - 1);
}

const ZOD = 'package:packages/zod';

describe('golden stage programs', () => {
  it('Focus("zod", dependents) lights the seven dependents and matches the card rows', () => {
    const program = [
      'root = Stack([focus, title, rows])',
      'focus = Focus("zod", "dependents")',
      'title = Heading("Who depends on it")',
      'rows = BridgeTable("zod", "in")',
    ].join('\n');

    const stage = stageFor(program, ZOD_WORLD);
    const html = render(program, ZOD_WORLD);

    expect(stage.directed).toBe(true);
    expect([...stage.scene.focus].sort()).toEqual(
      [ZOD, ...ZOD_WORLD.bridges.filter((bridge) => bridge.to === ZOD).map((b) => b.from)].sort(),
    );
    expect(stage.scene.litBridges.size).toBe(7);
    expect(stage.scene.dim).toBe(true);
    expect(stage.badges.get(ZOD)).toBe('7 dependents');
    expect(html).toContain('Bridges of zod');
    expect(dataRows(html)).toBe(7);
    expect(stage.scene.focus.size).toBe(dataRows(html) + 1);
  });

  it('Focus(largest) lights the largest Islands and badges the file counts the card shows', () => {
    const program = [
      'root = Stack([focus, title, rows])',
      'focus = Focus("largest", "largest")',
      'title = Heading("Largest islands")',
      'rows = IslandTable()',
    ].join('\n');

    const stage = stageFor(program, WORLD);
    const html = render(program, WORLD);

    expect(stage.scene.focus.size).toBe(WORLD.islands.length);
    expect(stage.badges.size).toBe(WORLD.islands.length);
    expect(dataRows(html)).toBe(stage.badges.size);
    for (const badge of stage.badges.values()) {
      const count = badge.replace(' files', '');
      expect(html).toContain(`>${count}</td>`);
    }
    expect(html).toContain('Largest islands');
  });

  it('Haze(diagnostics) hazes the Islands the World records diagnostics on', () => {
    const program = [
      'root = Stack([haze, title, groups])',
      'haze = Haze("diagnostics")',
      'title = Heading("Parsing diagnostics")',
      'groups = DiagnosticGroups()',
    ].join('\n');

    const stage = stageFor(program, ZOD_WORLD);
    const html = render(program, ZOD_WORLD);
    const hazed = ZOD_WORLD.diagnosticsByIsland.filter((entry) => entry.count > 0);

    expect([...stage.scene.fog].sort()).toEqual(hazed.map((entry) => entry.island).sort());
    expect(stage.scene.dim).toBe(true);
    for (const entry of hazed) {
      const badge = entry.count === 1 ? '1 issue' : `${entry.count} issues`;
      expect(stage.badges.get(entry.island)).toBe(badge);
    }
    expect(html).toContain('Parsing diagnostics');
  });

  it('drops a Focus with an invalid direction and still renders the rest of the card', () => {
    const program = [
      'root = Stack([focus, note])',
      'focus = Focus("zod", "sideways")',
      'note = Note("Still here")',
    ].join('\n');

    expect(parser.parse(program).meta.errors.length).toBeGreaterThan(0);
    expect(stageFor(program, ZOD_WORLD).directed).toBe(false);
    const html = render(program, ZOD_WORLD);
    expect(html).toContain('Still here');
    expect(html).not.toContain('sideways');
  });

  it('drops an unknown stage component without breaking the page', () => {
    const program = [
      'root = Stack([weather, note])',
      'weather = Weather("rain")',
      'note = Note("Still here")',
    ].join('\n');

    expect(parser.parse(program).meta.errors.length).toBeGreaterThan(0);
    expect(stageFor(program, ZOD_WORLD).directed).toBe(false);
    expect(render(program, ZOD_WORLD)).toContain('Still here');
  });

  it('renders a program with no stage directions and leaves the scene untouched', () => {
    const program = [
      'root = Stack([title, rows])',
      'title = Heading("Islands")',
      'rows = IslandTable()',
    ].join('\n');

    const stage = stageFor(program, ZOD_WORLD);

    expect(stage.directed).toBe(false);
    expect(stage.scene.focus.size).toBe(0);
    expect(stage.badges.size).toBe(0);
    expect(render(program, ZOD_WORLD)).toContain('Islands');
  });
});
