import type {
  AnalysisPackage,
  AnalysisView,
  WorldBridge,
  WorldIsland,
  WorldView,
} from '@/api/contracts';
import {
  islandQuestionKind,
  packageLabel,
  type QuestionKind,
  questionFor,
  type WorldLevel,
} from '@/modules/answer';
import type { WorldScene } from './engine';

/**
 * The fixed question menu. gitg writes these `Answer program`s itself from
 * stored facts, so a chip, a row tap or an Island tap costs no model call and
 * can never invent a number. The model only chooses a template for typed
 * questions; the kind and the wording live in the Answer library.
 */

export type WorldQuestionKind = QuestionKind;

export interface WorldQuestionTemplate {
  readonly kind: QuestionKind;
  /** The Island a question is about; absent for `largest` and `diagnostics`. */
  readonly island?: WorldIsland;
}

/** The template an Island tap asks: what it depends on, or what it contains. */
export function templateForIsland(island: WorldIsland): WorldQuestionTemplate {
  return { kind: islandQuestionKind(island), island };
}

export function questionForTemplate(
  template: WorldQuestionTemplate,
  level: WorldLevel = 'folders',
): string {
  return questionFor(template.kind, template.island?.label, level);
}

/** The `AnalysisPackage` an Island stands for, if the stored analysis names one. */
export function packageForIsland(
  view: AnalysisView,
  island: WorldIsland,
): AnalysisPackage | undefined {
  return view.packages?.find((pkg) => pkg.rootPath === island.path);
}

/**
 * Builds the OpenUI Lang program for one template. Every digit in the answer
 * comes from a component reading the stored analysis; the strings here only
 * name an Island.
 */
export function programForTemplate(view: AnalysisView, template: WorldQuestionTemplate): string {
  const island = template.island;
  const label = JSON.stringify(island?.label ?? 'repository root');

  switch (template.kind) {
    case 'dependencies': {
      // The root Island can stand for several ecosystems' Packages, so it shows
      // every declared dependency rather than one Package's rows.
      const pkg =
        island === undefined || island.kind === 'root' ? undefined : packageForIsland(view, island);
      if (island?.kind === 'root') {
        return program([
          ['h', 'Heading("Declared dependencies")'],
          ['b', `BridgeTable(${label}, "out")`],
          ['t', 'DependencyTable()'],
        ]);
      }
      if (pkg === undefined) {
        return program([
          ['h', 'Heading("Bridges out of the island")'],
          ['t', `BridgeTable(${label}, "out")`],
        ]);
      }
      // `packageLabel` keeps the owning name the table filters by in step with
      // the summary's own row label.
      const name = JSON.stringify(packageLabel(pkg));
      return program([
        ['h', 'Heading("Declared dependencies")'],
        ['b', `BridgeTable(${label}, "out")`],
        ['t', `DependencyTable(null, null, null, ${name})`],
      ]);
    }
    case 'dependents':
      return program([
        ['h', 'Heading("Who depends on it")'],
        ['t', `BridgeTable(${label}, "in")`],
      ]);
    case 'contains':
      return program([
        ['h', 'Heading("Inside the island")'],
        ['t', `IslandTable(${label})`],
      ]);
    case 'largest':
      return program([
        ['h', 'Heading("Largest islands")'],
        ['t', 'IslandTable()'],
      ]);
    case 'imports':
      return program([
        ['h', 'Heading("Bridges between islands")'],
        ['t', 'BridgeTable()'],
      ]);
    case 'diagnostics':
      return program([
        ['h', 'Heading("Parsing diagnostics")'],
        ['t', 'DiagnosticGroups()'],
      ]);
  }
}

/** `root = Stack([...])` plus one line per component, in declaration order. */
function program(components: ReadonlyArray<readonly [string, string]>): string {
  const names = components.map(([name]) => name).join(', ');
  const lines = components.map(([name, value]) => `${name} = ${value}`);
  return [`root = Stack([${names}])`, ...lines].join('\n');
}

/** Incoming bridge count per Island, used to pick the most depended-on Island. */
export function mostDependedOn(world: WorldView): WorldIsland | undefined {
  const incoming = new Map<string, number>();
  for (const bridge of world.bridges) {
    incoming.set(bridge.to, (incoming.get(bridge.to) ?? 0) + 1);
  }
  return [...world.islands].sort(
    (left, right) =>
      (incoming.get(right.key) ?? 0) - (incoming.get(left.key) ?? 0) ||
      right.files - left.files ||
      left.key.localeCompare(right.key),
  )[0];
}

/**
 * The four starters for this World, chosen deterministically from its data.
 * A package World leads with the most depended-on Package; a folder World asks
 * which folders import each other most. Every one is a fixed template, so
 * tapping it costs no model call.
 */
export function starterTemplates(world: WorldView): WorldQuestionTemplate[] {
  const islands = [...world.islands].sort(
    (left, right) => right.files - left.files || left.key.localeCompare(right.key),
  );
  const largest = islands[0];
  const dependedOn = mostDependedOn(world);
  const templates: WorldQuestionTemplate[] = [];

  if (world.level === 'packages') {
    if (dependedOn !== undefined) templates.push({ kind: 'dependents', island: dependedOn });
    templates.push({ kind: 'largest' });
  } else {
    templates.push({ kind: 'largest' });
    templates.push({ kind: 'imports' });
  }
  templates.push({ kind: 'diagnostics' });
  if (largest !== undefined) templates.push(templateForIsland(largest));

  const seen = new Set<string>();
  return templates.filter((template) => {
    const question = questionForTemplate(template, world.level);
    if (seen.has(question)) return false;
    seen.add(question);
    return true;
  });
}

/** The bridge to lead with: heaviest first, then the earliest in the World. */
function heaviestBridge(
  world: WorldView,
): { readonly bridge: WorldBridge; readonly index: number } | undefined {
  const [first] = world.bridges;
  if (first === undefined) return undefined;
  let best = { bridge: first, index: 0 };
  for (let index = 1; index < world.bridges.length; index += 1) {
    const bridge = world.bridges[index];
    if (bridge === undefined) continue;
    const heavier =
      bridge.weight > best.bridge.weight ||
      (bridge.weight === best.bridge.weight &&
        (bridge.from.localeCompare(best.bridge.from) < 0 ||
          (bridge.from === best.bridge.from && bridge.to.localeCompare(best.bridge.to) < 0)));
    if (heavier) best = { bridge, index };
  }
  return best;
}

/**
 * The stage directions a fixed template implies: which Islands to light, which
 * Bridges to glow, and whether the rest should dim. Ticket #62 turns the model's
 * `Focus`/`Haze` into the same shape.
 */
export function sceneForTemplate(world: WorldView, template: WorldQuestionTemplate): WorldScene {
  const focus = new Set<string>();
  const fog = new Set<string>();
  const litBridges = new Set<number>();
  const island = template.island;

  switch (template.kind) {
    case 'dependencies':
    case 'dependents': {
      if (island === undefined) break;
      focus.add(island.key);
      world.bridges.forEach((bridge, index) => {
        const matches =
          template.kind === 'dependencies' ? bridge.from === island.key : bridge.to === island.key;
        if (!matches) return;
        focus.add(template.kind === 'dependencies' ? bridge.to : bridge.from);
        litBridges.add(index);
      });
      break;
    }
    case 'contains':
      if (island !== undefined) focus.add(island.key);
      break;
    case 'imports': {
      const heaviest = heaviestBridge(world);
      if (heaviest === undefined) break;
      focus.add(heaviest.bridge.from);
      focus.add(heaviest.bridge.to);
      litBridges.add(heaviest.index);
      break;
    }
    case 'largest': {
      const largest = [...world.islands]
        .sort((left, right) => right.files - left.files || left.key.localeCompare(right.key))
        .slice(0, 3);
      for (const entry of largest) focus.add(entry.key);
      break;
    }
    case 'diagnostics': {
      for (const entry of world.diagnosticsByIsland) {
        if (entry.count === 0) continue;
        focus.add(entry.island);
        fog.add(entry.island);
      }
      break;
    }
  }

  return { focus, dim: focus.size > 0, fog, litBridges };
}
