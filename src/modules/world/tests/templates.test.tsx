import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorldView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary } from '@/modules/answer';
import {
  mostDependedOn,
  programForTemplate,
  questionForTemplate,
  resolveStage,
  stageForTemplate,
  starterTemplates,
  templateForIsland,
  type WorldQuestionTemplate,
} from '@/modules/world';
import { VIEW, WORLD, ZOD_WORLD } from './fixtures';

/** A single-package repository: folders joined by weighted import bridges. */
const FOLDER_WORLD: WorldView = {
  level: 'folders',
  islands: [
    {
      key: 'folder:test',
      label: 'test',
      kind: 'folder',
      path: 'test',
      files: 180,
      subfolders: [],
    },
    {
      key: 'folder:example',
      label: 'example',
      kind: 'folder',
      path: 'example',
      files: 47,
      subfolders: [],
    },
    {
      key: 'folder:src',
      label: 'src',
      kind: 'folder',
      path: 'src',
      files: 40,
      subfolders: [{ path: 'src/lib', label: 'lib', files: 30 }],
    },
  ],
  bridges: [
    { from: 'folder:test', to: 'folder:src', weight: 178 },
    { from: 'folder:example', to: 'folder:src', weight: 40 },
  ],
  diagnosticsByIsland: [],
  truncated: false,
};

function render(program: string, world: WorldView = WORLD): string {
  return renderToStaticMarkup(<Program program={program} world={world} />);
}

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

function parseErrors(program: string): number {
  const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
  return parser.parse(program).meta.errors.length;
}

const ROOT = WORLD.islands[1];
const MINI = WORLD.islands[0];
if (ROOT === undefined || MINI === undefined) throw new Error('fixture is missing islands');

function programFor(template: WorldQuestionTemplate): string {
  return programForTemplate(VIEW, template);
}

describe('the fixed question menu', () => {
  it('taps a package island for what it depends on, and a folder for what it contains', () => {
    expect(templateForIsland(ROOT).kind).toBe('dependencies');
    expect(templateForIsland({ ...MINI, kind: 'folder' }).kind).toBe('contains');
    expect(questionForTemplate({ kind: 'dependencies', island: ROOT })).toBe(
      'What does repository root depend on?',
    );
  });

  it('writes a dependencies program that renders the island bridge and its declared rows', () => {
    const program = programFor({ kind: 'dependencies', island: ROOT });
    expect(parseErrors(program)).toBe(0);

    const html = render(program);
    expect(html).toContain('Declared dependencies');
    expect(html).toContain('Bridges of repository root');
    expect(html).toContain('react');
  });

  it('writes a dependents program naming the island tapped', () => {
    const program = programFor({ kind: 'dependents', island: MINI });
    expect(parseErrors(program)).toBe(0);

    const html = render(program);
    expect(html).toContain('Bridges of @zod/mini');
    expect(html).toContain('repository root');
  });

  it('writes a contains program with the island sub-folders', () => {
    const program = programFor({ kind: 'contains', island: ROOT });
    expect(parseErrors(program)).toBe(0);

    const html = render(program);
    expect(html).toContain('Sub-folders of repository root');
    expect(html).toContain('src');
    expect(html).toContain('18');
  });

  it('writes the largest and diagnostics programs gitg answers itself', () => {
    const largest = programFor({ kind: 'largest' });
    const diagnostics = programFor({ kind: 'diagnostics' });

    expect(parseErrors(largest)).toBe(0);
    expect(parseErrors(diagnostics)).toBe(0);
    expect(render(largest)).toContain('Islands');
    expect(render(largest)).toContain('21');
    expect(render(diagnostics)).toContain('Parsing diagnostics');
  });

  it('pairs stage directions with the world cards in one program', () => {
    const program = [
      'root = Stack([focus, haze, islands, bridges])',
      'focus = Focus("repository root", "dependencies")',
      'haze = Haze("diagnostics")',
      'islands = IslandTable()',
      'bridges = BridgeTable("repository root", "both")',
    ].join('\n');

    expect(parseErrors(program)).toBe(0);
    const html = render(program);
    // Stage directions render nothing harmful; the cards still show facts.
    expect(html).not.toContain('Focus');
    expect(html).not.toContain('Haze');
    expect(html).toContain('Islands');
    expect(html).toContain('Bridges of repository root');
  });

  it('picks four deterministic starters with the most depended-on island first', () => {
    const starters = starterTemplates(WORLD);
    expect(mostDependedOn(WORLD)?.key).toBe(MINI.key);
    expect(starters.map((template) => questionForTemplate(template, 'packages'))).toEqual([
      'Who depends on @zod/mini?',
      'Where do the most files live?',
      'What went wrong during parsing?',
      'What does repository root depend on?',
    ]);

    for (const template of starters) {
      expect(parseErrors(programFor(template))).toBe(0);
    }
  });
});

describe('the folder World starters', () => {
  it('asks where files live, which folders import each other, diagnostics and the largest folder', () => {
    const starters = starterTemplates(FOLDER_WORLD);

    expect(starters.map((template) => questionForTemplate(template, 'folders'))).toEqual([
      'Where do the most files live?',
      'Which folders import each other most?',
      'What went wrong during parsing?',
      'What does test contain?',
    ]);
    for (const template of starters) {
      expect(parseErrors(programFor(template))).toBe(0);
    }
  });
});

describe('the badges on a gitg-written answer', () => {
  it('counts dependents and marks each dependent exactly as a model direction would', () => {
    const { badges } = stageForTemplate(VIEW, WORLD, { kind: 'dependents', island: MINI });

    expect(badges.get(MINI.key)).toBe('1 dependent');
    expect(badges.get(ROOT.key)).toBe('depends');
  });

  it('counts the declared dependencies the card shows, and marks partners as used', () => {
    const root = stageForTemplate(VIEW, WORLD, { kind: 'dependencies', island: ROOT });
    const mini = stageForTemplate(VIEW, WORLD, { kind: 'dependencies', island: MINI });

    // The root card lists every declared dependency; a package card only its own.
    expect(root.badges.get(ROOT.key)).toBe('2 dependencies');
    expect(mini.badges.get(MINI.key)).toBe('1 dependency');
  });

  it('shows the file counts of the largest Islands and the issue counts of diagnostics', () => {
    const largest = stageForTemplate(VIEW, WORLD, { kind: 'largest' });
    const diagnostics = stageForTemplate(VIEW, WORLD, { kind: 'diagnostics' });

    expect(largest.badges.get(ROOT.key)).toBe('21 files');
    expect(largest.badges.get(MINI.key)).toBe('5 files');
    expect(diagnostics.badges.get(ROOT.key)).toBe('1 issue');
  });

  it('keeps the resolver dogfooded: a template badge equals resolveStage for the same focus', () => {
    const template = stageForTemplate(VIEW, ZOD_WORLD, {
      kind: 'dependents',
      island: ZOD_WORLD.islands[0],
    });
    const direct = resolveStage(ZOD_WORLD, [
      { kind: 'focus', subject: 'zod', direction: 'dependents' },
    ]);

    expect([...template.badges]).toEqual([...direct.badges]);
    expect([...template.scene.focus].sort()).toEqual([...direct.scene.focus].sort());
  });
});

describe('the imports most template', () => {
  it('writes a program that lists the bridges, heaviest first', () => {
    const program = programFor({ kind: 'imports' });
    expect(parseErrors(program)).toBe(0);

    const html = render(program, FOLDER_WORLD);
    expect(html).toContain('Bridges between islands');
    expect(html).toContain('2 bridges.');
    expect(html).toContain('Imports');
    expect(html.indexOf('>test<')).toBeLessThan(html.indexOf('>example<'));
    expect(html).toContain('178');
  });

  it('stages the heaviest bridge: its two islands and its lane', () => {
    const { scene, badges } = stageForTemplate(VIEW, FOLDER_WORLD, { kind: 'imports' });

    expect([...scene.focus].sort()).toEqual(['folder:src', 'folder:test']);
    expect([...scene.litBridges]).toEqual([0]);
    expect(scene.dim).toBe(true);
    expect(scene.fog.size).toBe(0);
    expect(badges.size).toBe(0);
  });

  it('leaves the camera still when the World has no bridges', () => {
    const { scene } = stageForTemplate(VIEW, { ...FOLDER_WORLD, bridges: [] }, { kind: 'imports' });

    expect(scene.focus.size).toBe(0);
    expect(scene.dim).toBe(false);
    expect(scene.litBridges.size).toBe(0);
  });
});
