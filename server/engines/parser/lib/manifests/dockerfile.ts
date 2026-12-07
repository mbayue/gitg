import { baseName, directorySegments } from '../paths';
import type { ParseRun } from '../run';

export function isDockerfilePath(path: string): boolean {
  const name = baseName(path).toLowerCase();
  return name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile');
}

export function parseDockerfile(path: string, content: string, run: ParseRun): void {
  const directory = directorySegments(path).join('/');
  if (directory === '') {
    run.addPackage({ ecosystem: 'docker', manager: 'docker', rootPath: '', manifestPath: path });
  }
  const stages = new Set<string>();

  for (const instruction of logicalLines(content, escapeDirective(content))) {
    const tokens = instruction.split(/\s+/).filter((token) => token !== '');
    if (tokens[0]?.toUpperCase() !== 'FROM') continue;

    const args = tokens.slice(1).filter((token) => !token.startsWith('--'));
    const image = args[0];
    if (image === undefined) continue;

    // A stage alias only shadows a later reference; `FROM ubuntu AS ubuntu`
    // still records the base image because no earlier stage owns the name.
    const isEarlierStage = stages.has(image.toLowerCase());
    if (args.length >= 3 && args[1]?.toUpperCase() === 'AS' && args[2] !== undefined) {
      stages.add(args[2].toLowerCase());
    }
    if (isEarlierStage || image.toLowerCase() === 'scratch') continue;
    if (image.includes('$')) continue;

    const reference = splitImageReference(image);
    if (reference === undefined) continue;
    run.addDependency({
      ecosystem: 'docker',
      name: reference.name,
      ...(reference.versionSpec === undefined ? {} : { versionSpec: reference.versionSpec }),
      kind: 'build',
      manifestPath: path,
      packageRootPath: directory,
    });
  }
}

interface Heredoc {
  readonly word: string;
  readonly stripTabs: boolean;
}

/** A leading `# escape=<char>` parser directive sets the continuation character. */
function escapeDirective(content: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line === '') break;
    const match = /^#\s*escape\s*=\s*(.)\s*$/i.exec(line);
    if (match) {
      const char = match[1];
      if (char === '\\' || char === '`') return char;
      continue;
    }
    if (line.startsWith('#')) continue;
    break;
  }
  return '\\';
}

/** The heredoc terminators a single instruction opens, in the order they are read. */
function heredocOpeners(instruction: string): Heredoc[] {
  const openers: Heredoc[] = [];
  for (const match of instruction.matchAll(/<<(-?)(?:"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
    const word = match[2] ?? match[3] ?? match[4];
    if (word === undefined || word === '') continue;
    openers.push({ word, stripTabs: match[1] === '-' });
  }
  return openers;
}

function logicalLines(content: string, continuation: string): string[] {
  const lines: string[] = [];
  let pending = '';
  const heredocs: Heredoc[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const heredoc = heredocs[0];
    if (heredoc !== undefined) {
      // Heredoc bodies are literal: skip everything up to the terminator line.
      const candidate = heredoc.stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
      if (candidate === heredoc.word) heredocs.shift();
      continue;
    }
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.endsWith(continuation)) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    const instruction = pending + line;
    pending = '';
    lines.push(instruction);
    heredocs.push(...heredocOpeners(instruction));
  }
  if (pending !== '') lines.push(pending);
  return lines;
}

function splitImageReference(
  image: string,
): { readonly name: string; readonly versionSpec?: string } | undefined {
  const slash = image.lastIndexOf('/');
  const separator = image.slice(slash + 1).search(/[:@]/);
  if (separator < 0) return image === '' ? undefined : { name: image };

  const nameEnd = slash + 1 + separator;
  const name = image.slice(0, nameEnd);
  if (name === '') return undefined;
  const versionSpec = image.slice(nameEnd + 1);
  return versionSpec === '' ? { name } : { name, versionSpec };
}
