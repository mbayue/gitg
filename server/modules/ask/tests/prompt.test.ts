import { describe, expect, it } from 'bun:test';
import { createParser } from '@openuidev/lang-core';
import { askSystemPrompt } from '@server/modules/ask';
import { answerLibrarySpec } from '@shared/answer-library.spec';

/**
 * The cloud prompt is generated from the committed spec, so these tests check
 * that the rules the model reads teach stage directions and fixed templates,
 * and that the committed wire shape accepts the programs those rules produce.
 */

const CONFIG_HEADER = ']]>openui:config\n';

interface CloudConfig {
  readonly chatLibrary: { readonly root: string; readonly schema: unknown };
  readonly systemPromptOptions: {
    readonly preamble?: string;
    readonly additionalRules?: readonly string[];
    readonly examples?: readonly string[];
  };
}

/** The managed config block OpenUI Cloud reads out of the system prompt. */
function cloudConfig(prompt: string): CloudConfig {
  const start = prompt.indexOf(CONFIG_HEADER);
  expect(start).toBeGreaterThanOrEqual(0);
  const line = prompt.slice(start + CONFIG_HEADER.length).split('\n')[0];
  return JSON.parse(line ?? '');
}

function promptText(): string {
  const config = cloudConfig(askSystemPrompt());
  return [
    config.systemPromptOptions.preamble,
    ...(config.systemPromptOptions.additionalRules ?? []),
  ].join('\n');
}

function parseErrors(program: string): number {
  const schema = answerLibrarySpec.schema as unknown as Parameters<typeof createParser>[0];
  return createParser(schema, 'Stack').parse(program).meta.errors.length;
}

describe('the Ask system prompt', () => {
  it('ships the committed library spec unchanged', () => {
    const config = cloudConfig(askSystemPrompt());

    expect(config.chatLibrary.root).toBe(answerLibrarySpec.root);
    expect(config.chatLibrary.schema).toEqual(answerLibrarySpec.schema);
    expect(config.systemPromptOptions).toEqual(answerLibrarySpec.promptOptions);
  });

  it('teaches stage directions that name what to show, never where', () => {
    const text = promptText();

    expect(text).toContain('The Sigma graph is already on screen');
    expect(text).toContain('FocusGraph points it at one slice');
    expect(text).toContain('hubs, the blast radius of a named file');
    expect(text).toContain('never where to draw it');
    expect(text).toContain('leaves the graph as it is');
  });

  it('teaches the graph cards and zero-call row taps', () => {
    const text = promptText();

    expect(text).toContain('HubFilesTable');
    expect(text).toContain('ImportersTable');
    expect(text).toContain('BlastRadiusTable');
    expect(text).toContain('CommunityTable');
    expect(text).toContain('FileKindBreakdown');
    expect(text).toContain('Every row tap flies the graph without another model call');
  });

  it('teaches fixed question templates and forbids free text', () => {
    const text = promptText();

    expect(text).toContain('FollowUps takes fixed question templates, never free text');
    expect(text).toContain(
      'hubs, communities, file-kinds, packages, shared-deps, diagnostics, blast-radius, importers or package-deps',
    );
    expect(text).toContain('Copy a target name only from the question');
  });

  it('keeps every committed example valid against the committed schema', () => {
    for (const example of answerLibrarySpec.promptOptions.examples ?? []) {
      expect(parseErrors(example)).toBe(0);
    }
  });

  it('accepts a golden stage-direction and template program', () => {
    const program = [
      'root = Stack([focus, hubs, impact, groups, kinds, next])',
      'focus = FocusGraph("hubs")',
      'hubs = HubFilesTable()',
      'impact = BlastRadiusTable("src/a.ts")',
      'groups = CommunityTable()',
      'kinds = FileKindBreakdown()',
      'next = FollowUps([{kind: "blast-radius", target: "src/a.ts"}, {kind: "hubs"}])',
    ].join('\n');

    expect(parseErrors(program)).toBe(0);
  });

  it('keeps free-text follow-ups out of the committed wire shape', () => {
    const program = 'root = Stack([next])\nnext = FollowUps(["How many packages are there?"])';

    expect(parseErrors(program)).toBeGreaterThan(0);
  });
});
