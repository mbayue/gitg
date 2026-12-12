import { type ParseResult, Renderer } from '@openuidev/react-lang';
import { useQuery } from '@tanstack/react-query';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisView, WorldView as WorldData, WorldIsland } from '@/api/contracts';
import {
  AnswerFactsProvider,
  answerLibrary,
  islandQuestionKind,
  type QuestionRequest,
  type StatMetric,
  statLabel,
  statValue,
} from '@/modules/answer';
import { ApiError, askAnalysis, getWorld, problemKind } from '@/modules/api';
import { useReducedMotion } from '@/modules/motion';
import type { SummaryModel } from '@/modules/summary';
import { useThemeStore } from '@/modules/theme';
import {
  createWorldEngine,
  layoutWorld,
  programForTemplate,
  questionForTemplate,
  resolveStage,
  stageDirectionsFromResult,
  stageForTemplate,
  starterTemplates,
  templateForIsland,
  WORLD_SCENE_SUMMARY,
  type WorldEngine,
  type WorldFrameInfo,
  type WorldQuestionTemplate,
  type WorldScene,
  type WorldStageDirection,
} from '@/modules/world';

/**
 * The World: the summary becomes a Sea chart of the repository. Every Answer
 * re-stages it and pins its facts in one card. Leaving returns to the unchanged
 * summary; nothing here writes a fact itself.
 */

const MAX_QUESTION_LENGTH = 300;
const SUMMARY_ID = 0;
const EMPTY_BADGES: ReadonlyMap<string, string> = new Map();

type AnswerStatus = 'ready' | 'streaming' | 'error' | 'cancelled';

interface WorldAnswer {
  readonly id: number;
  readonly question: string;
  readonly program: string | null;
  readonly status: AnswerStatus;
  readonly scene: WorldScene;
  readonly source: 'gitg' | 'model';
  /** The fixed template gitg answered, when gitg wrote this program. */
  readonly template?: WorldQuestionTemplate;
  /**
   * Badges already on screen when a model answer without stage directions was
   * asked. Such an answer leaves the World as it was, badges included.
   */
  readonly inheritedBadges?: ReadonlyMap<string, string>;
  readonly error?: string;
}

type NoticeKind = 'rate-limit' | 'unavailable';

interface Notice {
  readonly kind: NoticeKind;
  readonly message: string;
}

/** The directions parsed from one answer's program, tied to its history entry. */
interface StageState {
  readonly entry: number;
  readonly directions: readonly WorldStageDirection[];
}

const SUMMARY_ENTRY: WorldAnswer = {
  id: SUMMARY_ID,
  question: 'Summary',
  program: null,
  status: 'ready',
  scene: WORLD_SCENE_SUMMARY,
  source: 'gitg',
};

const SUMMARY_STATS: readonly StatMetric[] = ['files', 'packages', 'dependencies', 'diagnostics'];

const NO_DIRECTIONS: readonly WorldStageDirection[] = [];
const NO_MISSES: readonly string[] = [];

export function WorldView({
  view,
  model,
  onLeave,
}: {
  readonly view: AnalysisView;
  readonly model: SummaryModel;
  readonly onLeave: () => void;
}): ReactNode {
  const worldQuery = useQuery({
    queryKey: ['world', view.id],
    queryFn: ({ signal }) => getWorld(view.id, { signal }),
    retry: false,
    staleTime: 60_000,
  });
  const world = worldQuery.data?.data;

  const [entries, setEntries] = useState<readonly WorldAnswer[]>([SUMMARY_ENTRY]);
  const [current, setCurrent] = useState(SUMMARY_ID);
  const [stage, setStage] = useState<StageState>({ entry: SUMMARY_ID, directions: [] });
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [live, setLive] = useState('');
  const [rendered, setRendered] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WorldEngine | null>(null);
  const labelsRef = useRef(new Map<string, HTMLButtonElement>());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const historyRef = useRef<HTMLElement | null>(null);
  const askClusterRef = useRef<HTMLDivElement | null>(null);
  /** Screen boxes a label must not cover: the card, history strip and ask bar. */
  const blockedRef = useRef<readonly DOMRect[]>([]);
  const controllersRef = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  const reducedMotion = useReducedMotion();
  const theme = useThemeStore((state) => state.theme);

  const items = useMemo(() => (world === undefined ? [] : layoutWorld(world)), [world]);
  const active = entries.find((entry) => entry.id === current) ?? SUMMARY_ENTRY;
  const starters = useMemo(() => (world === undefined ? [] : starterTemplates(world)), [world]);
  const directions = stage.entry === active.id ? stage.directions : NO_DIRECTIONS;
  // A template answer is staged by the same resolver as a model direction, so
  // its Island badges and counts match what a model-written answer would show.
  const templateStage = useMemo(
    () =>
      world === undefined || active.template === undefined
        ? null
        : stageForTemplate(view, world, active.template),
    [world, active.template, view],
  );
  const baseScene = templateStage?.scene ?? active.scene;
  const stagePlan = useMemo(
    () => (world === undefined ? null : resolveStage(world, directions, baseScene)),
    [world, directions, baseScene],
  );
  const activeScene = stagePlan?.scene ?? baseScene;
  const badges =
    directions.length === 0
      ? (templateStage?.badges ?? active.inheritedBadges ?? EMPTY_BADGES)
      : (stagePlan?.badges ?? EMPTY_BADGES);
  // The engine reads this when it mounts; later changes glide through setScene.
  const sceneRef = useRef<WorldScene>(activeScene);
  sceneRef.current = activeScene;

  const handleParseResult = useCallback((entryId: number, result: ParseResult | null): void => {
    const next = stageDirectionsFromResult(result);
    setStage((currentStage) =>
      currentStage.entry === entryId && sameDirections(currentStage.directions, next)
        ? currentStage
        : { entry: entryId, directions: next },
    );
  }, []);

  // The canvas fades in over the scene change; the card is readable at once.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setRendered(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onLeave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onLeave]);

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  // The card, history strip and ask bar change size as answers arrive; measuring
  // them here keeps the per-frame label placement free of layout reads.
  useEffect(() => {
    const targets = [cardRef.current, historyRef.current, askClusterRef.current].filter(
      (element): element is HTMLElement => element !== null,
    );
    const measure = (): void => {
      blockedRef.current = targets.map((element) => element.getBoundingClientRect());
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of targets) observer.observe(element);
    globalThis.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      globalThis.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (world === undefined || canvas === null) return undefined;

    const placeLabels = (frame: WorldFrameInfo): void => {
      const framed = new Set(frame.islands.map((island) => island.key));
      // An Island the camera no longer frames gets no label and leaves the tab
      // order, so nothing is clickable while hidden under the card.
      for (const [key, element] of labelsRef.current) {
        const visible = framed.has(key);
        element.hidden = !visible;
        if (visible) continue;
        element.classList.remove('world-label-dim', 'world-label-glow', 'world-label-fog');
      }

      for (const island of frame.islands) {
        const element = labelsRef.current.get(island.key);
        if (element === undefined) continue;
        const halfWidth = element.offsetWidth / 2;
        let x = Math.min(Math.max(island.x, halfWidth + 8), globalThis.innerWidth - halfWidth - 8);
        let y = Math.min(
          Math.max(island.y - island.r * 1.15, element.offsetHeight + 120),
          globalThis.innerHeight - 8,
        );
        // Keep the whole label clear of the card, the history strip and the ask
        // bar; move it beside or above the box it would cover.
        for (const rect of blockedRef.current) {
          const half = element.offsetWidth / 2;
          const overlaps =
            x + half + 6 > rect.left &&
            x - half - 6 < rect.right &&
            y + 6 > rect.top &&
            y - element.offsetHeight - 6 < rect.bottom;
          if (!overlaps) continue;
          if (rect.left > x && rect.left - half - 8 > 4) x = rect.left - half - 8;
          else y = Math.max(element.offsetHeight + 120, rect.top - 8);
        }
        element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
        element.classList.toggle('world-label-dim', island.dim);
        element.classList.toggle('world-label-glow', island.glow);
        element.classList.toggle('world-label-fog', island.fog);
      }
    };

    const engine = createWorldEngine({
      canvas,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      theme: useThemeStore.getState().theme,
      reducedMotion,
      layout: items,
      bridges: world.bridges,
      scene: sceneRef.current,
      onFrame: placeLabels,
    });
    engineRef.current = engine;
    engine.start();

    let resizeTimer: number | undefined;
    const onResize = (): void => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        engine.resize({ width: window.innerWidth, height: window.innerHeight });
      }, 120);
    };
    window.addEventListener('resize', onResize);

    return () => {
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      engine.stop();
      engineRef.current = null;
    };
    // `active.scene` is delivered by the effect below; recreating the engine on
    // every answer would restart the camera instead of gliding it.
  }, [world, items, reducedMotion]);

  useEffect(() => {
    engineRef.current?.setScene(activeScene);
  }, [activeScene]);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  const announce = useCallback((message: string): void => {
    setLive(message);
  }, []);

  function selectEntry(id: number): void {
    setCurrent(id);
    setNotice(null);
  }

  const addEntry = useCallback((entry: Omit<WorldAnswer, 'id'>): number => {
    const id = nextId.current;
    nextId.current += 1;
    setEntries((currentEntries) => [...currentEntries, { ...entry, id }]);
    setCurrent(id);
    setNotice(null);
    return id;
  }, []);

  const askTemplate = useCallback(
    (template: WorldQuestionTemplate): void => {
      if (world === undefined) return;
      const asked = questionForTemplate(template, world.level);
      addEntry({
        question: asked,
        program: programForTemplate(view, template),
        status: 'ready',
        scene: stageForTemplate(view, world, template).scene,
        source: 'gitg',
        template,
      });
      announce(`Answer ready for “${asked}”.`);
    },
    [addEntry, announce, view, world],
  );

  /**
   * A `FollowUps` chip resolves its Island by the World's own key; this maps it
   * back to the template registry and writes the program with no model call.
   */
  const askTemplateQuestion = useCallback(
    (question: QuestionRequest): void => {
      if (world === undefined) return;
      if (question.islandKey === undefined) {
        askTemplate({ kind: question.kind });
        return;
      }
      const island = world.islands.find((entry) => entry.key === question.islandKey);
      if (island === undefined) return;
      askTemplate({ kind: question.kind, island });
    },
    [askTemplate, world],
  );

  const askTyped = useCallback(
    async (
      raw: string,
      scene: WorldScene,
      inheritedBadges?: ReadonlyMap<string, string>,
      replaceId?: number,
    ): Promise<void> => {
      const trimmed = raw.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_LENGTH) return;

      const id = replaceId ?? nextId.current++;
      controllersRef.current.get(id)?.abort();
      const controller = new AbortController();
      controllersRef.current.set(id, controller);

      setNotice(null);
      if (replaceId === undefined) {
        setEntries((currentEntries) => [
          ...currentEntries,
          {
            id,
            question: trimmed,
            program: null,
            status: 'streaming',
            scene,
            source: 'model',
            ...(inheritedBadges === undefined || inheritedBadges.size === 0
              ? {}
              : { inheritedBadges }),
          },
        ]);
        setCurrent(id);
      } else {
        setEntries((currentEntries) =>
          currentEntries.map((entry) =>
            entry.id === id
              ? { ...entry, program: null, status: 'streaming', error: undefined }
              : entry,
          ),
        );
      }

      const update = (patch: Partial<WorldAnswer>): void => {
        setEntries((currentEntries) =>
          currentEntries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        );
      };

      try {
        const response = await askAnalysis(view.id, trimmed, { signal: controller.signal });
        const body = response.body;
        if (body === null) throw new Error('Ask returned no answer stream.');
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let program = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          program += decoder.decode(chunk.value, { stream: true });
          update({ program });
        }
        program += decoder.decode();
        update({ program, status: 'ready' });
        announce(`Answer ready for “${trimmed}”.`);
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
          announce(`Answer stopped for “${trimmed}”.`);
          return;
        }
        const failure = error instanceof ApiError ? globalNotice(error) : null;
        if (failure !== null) {
          setEntries((currentEntries) => currentEntries.filter((entry) => entry.id !== id));
          setNotice(failure);
          announce(failure.message);
          return;
        }
        update({
          status: 'error',
          error:
            error instanceof ApiError
              ? error.message
              : 'Ask could not finish that answer. Try the question again.',
        });
      } finally {
        if (controllersRef.current.get(id) === controller) controllersRef.current.delete(id);
      }
    },
    [announce, view.id],
  );

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (question.trim().length === 0) {
      announce('Type a question first.');
      return;
    }
    const asked = question;
    setQuestion('');
    void askTyped(asked, activeScene, badges);
  }

  const asked = useMemo(() => new Set(entries.map((entry) => entry.question)), [entries]);
  const nextQuestions = starters
    .map((template) => ({
      template,
      question: questionForTemplate(template, world?.level),
    }))
    .filter((starter) => !asked.has(starter.question))
    .slice(0, 3);
  const canSend = question.trim().length > 0;

  return (
    <section aria-label="Repository world" className="fixed inset-0 z-20 overflow-hidden">
      <h1 className="sr-only">{model.repository} repository world</h1>
      <canvas
        ref={canvasRef}
        data-testid="world"
        tabIndex={-1}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 h-full w-full [image-rendering:pixelated] motion-safe:transition-opacity motion-safe:duration-700 ${
          rendered ? 'opacity-100' : 'opacity-0'
        }`}
      />

      <div className="pointer-events-none absolute inset-0 z-[3]">
        {world?.islands.map((island) => (
          <IslandLabel
            key={island.key}
            island={island}
            badge={badges.get(island.key)}
            register={(element) => {
              if (element === null) labelsRef.current.delete(island.key);
              else labelsRef.current.set(island.key, element);
            }}
            onAsk={() => {
              if (world === undefined) return;
              askTemplate(templateForIsland(island));
            }}
          />
        ))}
      </div>

      <nav
        ref={historyRef}
        aria-label="Answer history"
        className="absolute inset-x-3 top-[68px] z-[6] flex gap-1.5 overflow-x-auto sm:inset-x-5 [scrollbar-width:none]"
      >
        <button
          type="button"
          onClick={onLeave}
          aria-label="Back to summary"
          className="min-h-11 flex-none rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3 text-[var(--fg)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
        >
          ← Back
        </button>
        {entries.map((entry, index) => (
          <button
            key={entry.id}
            type="button"
            onClick={() => (entry.id === SUMMARY_ID ? onLeave() : selectEntry(entry.id))}
            aria-current={entry.id === current ? 'true' : undefined}
            className={`min-h-11 flex-none rounded-full border px-3 text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2 ${
              entry.id === current
                ? 'border-[var(--accent)] bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                : 'border-[var(--pill-line)] bg-[var(--pill)] text-[var(--fg-muted)] hover:bg-[var(--pill-hover)]'
            }`}
          >
            <span className="mr-1.5 opacity-70 tabular-nums">v{index}</span>
            {entry.question}
          </button>
        ))}
      </nav>

      <section
        ref={cardRef}
        aria-label="Answer"
        className="absolute z-[6] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] p-4 text-[var(--card-ink)] shadow-[var(--shadow)] [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent] max-sm:inset-x-3 max-sm:bottom-[calc(150px+env(safe-area-inset-bottom))] max-sm:max-h-[30dvh] sm:top-[116px] sm:right-[22px] sm:max-h-[calc(100dvh-260px)] sm:w-[340px]"
      >
        <AnswerCard
          view={view}
          model={model}
          world={world}
          entry={active}
          notice={notice}
          misses={stagePlan?.misses ?? NO_MISSES}
          asked={asked}
          onStage={(result) => handleParseResult(active.id, result)}
          onRetry={(entry) => void askTyped(entry.question, entry.scene, undefined, entry.id)}
          onStop={(entry) => controllersRef.current.get(entry.id)?.abort()}
          onAsk={(asked) => void askTyped(asked, activeScene, badges)}
          onAskTemplate={askTemplateQuestion}
        />
      </section>

      <div
        ref={askClusterRef}
        className="absolute inset-x-0 bottom-0 z-[7] flex flex-col items-center gap-2 px-3 pb-[max(10px,env(safe-area-inset-bottom))]"
      >
        {nextQuestions.length > 0 ? (
          <section
            aria-label="Next questions"
            className="flex w-full max-w-[660px] flex-nowrap gap-1.5 overflow-x-auto [scrollbar-width:none] sm:flex-wrap sm:overflow-visible"
          >
            {nextQuestions.map((starter) => (
              <button
                key={starter.question}
                type="button"
                onClick={() => askTemplate(starter.template)}
                className="min-h-11 flex-none rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3 text-[var(--fg)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
              >
                {starter.question}
              </button>
            ))}
          </section>
        ) : null}
        <form
          onSubmit={onSubmit}
          className="flex w-full max-w-[660px] items-end gap-2 rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] p-1.5 shadow-[var(--shadow)]"
        >
          <label htmlFor="world-question" className="sr-only">
            Your question
          </label>
          <input
            id="world-question"
            ref={inputRef}
            name="question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder="Ask about this repository…"
            autoComplete="off"
            aria-describedby="world-ask-count"
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-3 text-[var(--card-ink)] text-body outline-none placeholder:text-[var(--card-muted)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
          />
          <button
            type="submit"
            disabled={!canSend}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 font-medium text-[var(--accent-ink)] transition-opacity duration-[140ms] ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2 disabled:opacity-50"
          >
            Send
          </button>
        </form>
        <p id="world-ask-count" className="w-full max-w-[660px] text-right text-xs tabular-nums">
          <span className="inline-block rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-2 py-0.5 text-[var(--fg)]">
            {question.length}/{MAX_QUESTION_LENGTH}
          </span>
        </p>
        <p id="world-announcer" aria-live="polite" aria-atomic="true" className="sr-only">
          {live}
        </p>
      </div>
    </section>
  );
}

function IslandLabel({
  island,
  badge,
  register,
  onAsk,
}: {
  readonly island: WorldIsland;
  readonly badge: string | undefined;
  readonly register: (element: HTMLButtonElement | null) => void;
  readonly onAsk: () => void;
}): ReactNode {
  const asksDependencies = islandQuestionKind(island) === 'dependencies';
  return (
    <button
      ref={register}
      type="button"
      onClick={onAsk}
      aria-label={`${island.label}: ask ${asksDependencies ? 'what it depends on' : 'what it contains'}`}
      style={{ transform: 'translate(-9999px, -9999px)' }}
      className="world-label pointer-events-auto absolute left-0 top-0 flex min-h-11 max-w-[42vw] flex-col items-center gap-1 rounded-lg px-2 py-1 text-center font-semibold text-[var(--fg)] text-sm motion-safe:transition-opacity motion-safe:duration-200 ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
    >
      <span className="break-words [overflow-wrap:anywhere]">{island.label}</span>
      {badge !== undefined ? (
        <span className="world-badge rounded-full border border-[var(--card-line)] bg-[var(--card)] px-2 py-0.5 font-semibold text-[11px] text-[var(--card-ink)] tabular-nums [text-shadow:none]">
          {badge}
        </span>
      ) : null}
    </button>
  );
}

function AnswerCard({
  view,
  model,
  world,
  entry,
  notice,
  misses,
  asked,
  onStage,
  onRetry,
  onStop,
  onAsk,
  onAskTemplate,
}: {
  readonly view: AnalysisView;
  readonly model: SummaryModel;
  readonly world: WorldData | undefined;
  readonly entry: WorldAnswer;
  readonly notice: Notice | null;
  readonly misses: readonly string[];
  readonly asked: ReadonlySet<string>;
  readonly onStage: (result: ParseResult | null) => void;
  readonly onRetry: (entry: WorldAnswer) => void;
  readonly onStop: (entry: WorldAnswer) => void;
  readonly onAsk: (question: string) => void;
  readonly onAskTemplate: (question: QuestionRequest) => void;
}): ReactNode {
  const streaming = entry.status === 'streaming';

  return (
    <div className="@container flex flex-col gap-3">
      {notice !== null ? (
        <p
          role="alert"
          className="rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3 py-2 text-[var(--warn)] text-sm"
        >
          {notice.message}
        </p>
      ) : null}

      {entry.id === SUMMARY_ID ? (
        <>
          <div>
            <h2 className="font-semibold text-[1.0625rem] tracking-[-0.01em] [overflow-wrap:anywhere]">
              {model.repository}
            </h2>
            <p className="text-[var(--card-muted)] text-sm">
              {world === undefined
                ? 'Drawing the world…'
                : world.level === 'packages'
                  ? 'An island is a package. A bridge is a workspace dependency.'
                  : 'An island is a folder. A bridge is imports between folders.'}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-x-4">
            {SUMMARY_STATS.map((metric) => (
              <div key={metric} className="border-[var(--card-line)] border-t py-2">
                <dt className="text-[var(--card-muted)] text-sm">{statLabel(metric)}</dt>
                <dd className="font-semibold text-[1.375rem] leading-tight tracking-[-0.02em] tabular-nums">
                  {formatCount(statValue(view, metric))}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[var(--card-muted)] text-xs">
              {entry.source === 'gitg' ? 'Written by gitg' : 'Written by the model'}
            </p>
            <h2 className="font-semibold text-[1.0625rem] tracking-[-0.01em] [overflow-wrap:anywhere]">
              {entry.question}
            </h2>
          </div>
          {streaming ? (
            <button
              type="button"
              onClick={() => onStop(entry)}
              aria-label={`Stop answering “${entry.question}”`}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-[var(--card-line)] px-3 text-[var(--card-muted)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
            >
              Stop
            </button>
          ) : null}
        </div>
      )}

      {streaming && (entry.program === null || entry.program.length === 0) ? (
        <p role="status" className="text-[var(--card-muted)] text-sm">
          Thinking…
        </p>
      ) : null}

      {entry.program !== null && entry.program.length > 0 ? (
        <AnswerFactsProvider
          view={view}
          ask={onAsk}
          askTemplate={onAskTemplate}
          world={world ?? null}
          asked={asked}
        >
          <Renderer
            response={entry.program}
            library={answerLibrary}
            isStreaming={streaming}
            onParseResult={onStage}
          />
        </AnswerFactsProvider>
      ) : null}

      {misses.length > 0 ? (
        <p role="status" className="text-[var(--card-muted)] text-sm [overflow-wrap:anywhere]">
          {missedStage(misses)}
        </p>
      ) : null}

      {entry.status === 'error' ? (
        <div role="alert" className="rounded-[var(--radius-sm)] bg-[var(--danger-soft)] px-3 py-2">
          <p className="text-[var(--danger)] text-sm">{entry.error}</p>
          <button
            type="button"
            onClick={() => onRetry(entry)}
            className="mt-1 inline-flex min-h-11 items-center font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
          >
            Try again
          </button>
        </div>
      ) : null}

      {entry.status === 'cancelled' ? (
        <div className="flex items-center gap-3">
          <p className="text-[var(--card-muted)] text-sm">Answer stopped.</p>
          <button
            type="button"
            onClick={() => onRetry(entry)}
            className="inline-flex min-h-11 items-center font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
          >
            Ask again
          </button>
        </div>
      ) : null}

      {entry.program !== null && entry.program.length > 0 && !streaming ? (
        <details className="text-[var(--card-muted)] text-xs">
          <summary className="inline-flex min-h-11 cursor-pointer items-center">
            Show the program
          </summary>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-[var(--radius-sm)] bg-[var(--accent-soft)] p-2 text-[var(--card-ink)]">
            {entry.program}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

/** Whether two parsed direction lists describe the same stage. */
function sameDirections(
  left: readonly WorldStageDirection[],
  right: readonly WorldStageDirection[],
): boolean {
  return (
    left.length === right.length &&
    left.every((direction, index) => JSON.stringify(direction) === JSON.stringify(right[index]))
  );
}

/** The card's explanation when a Focus subject matches no Island. */
function missedStage(misses: readonly string[]): string {
  const names = misses.map((name) => `“${name}”`).join(', ');
  return `No island matches ${names}, so the world stayed where it was.`;
}

function formatCount(value: number | null): ReactNode {
  return value === null ? (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not recorded</span>
    </>
  ) : (
    value.toLocaleString()
  );
}

function globalNotice(error: ApiError): Notice | null {
  const kind = problemKind(error.code, error.status);
  if (kind === 'rate-limit') {
    return { kind, message: rateLimitedMessage(error.retryAfterSeconds) };
  }
  if (kind === 'ask-unavailable') {
    return {
      kind: 'unavailable',
      message:
        'Ask is not available on this server right now. The rest of the summary still works.',
    };
  }
  return null;
}

/** The reset time: a relative wait plus the clock time it points at. */
function rateLimitedMessage(retryAfterSeconds: number | null): string {
  if (retryAfterSeconds === null) {
    return 'Ask has answered as many questions as it can right now. Try again shortly.';
  }
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  const resetAt = new Date(Date.now() + retryAfterSeconds * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Ask has answered as many questions as it can right now. It resets in about ${minutes} ${
    minutes === 1 ? 'minute' : 'minutes'
  }, around ${resetAt}.`;
}
