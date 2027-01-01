import {
  type CSSProperties,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type Bloom,
  findFiles,
  isQuery,
  type Paint,
  type Reach,
  type ReachFinder,
  type Route,
} from '@/modules/bloom';
import { type BloomActions, count, FileRows, MORE_ROWS, PathText, PetalMark } from './bloom-panel';

/** Let short spreads take their time, without skipping steps in long ones. */
const stepTime = (steps: number): number => Math.max(40, Math.min(700, 4_200 / steps));

export interface Wave {
  /** Steps the change has taken so far. */
  readonly upTo: number;
  readonly isMoving: boolean;
  /** The step whose files are listed. */
  readonly picked: number;
  readonly moveTo: (step: number) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly replay: () => void;
}

/**
 * Lets a change spread one step at a time while `reach` is on the screen.
 * With reduced motion it has always spread as far as it goes.
 */
export function useWave(reach: Reach | null, isStill: boolean): Wave {
  const [state, setState] = useState<WaveState & { of: Reach | null }>({ of: null, ...START });
  const steps = reach?.steps.length ?? 0;
  const known = state.of === reach ? state : START;
  const upTo = isStill && known.isMoving ? steps : known.at;
  const isMoving = known.isMoving && upTo < steps;
  useEffect(() => {
    if (reach === null || !isMoving) return undefined;
    const timer = setTimeout(
      () =>
        setState({
          of: reach,
          at: upTo + 1,
          isMoving: true,
          picked: known.picked,
        }),
      stepTime(steps),
    );
    return () => clearTimeout(timer);
  }, [reach, isMoving, upTo, steps, known.picked]);
  return {
    upTo,
    isMoving,
    picked: known.picked,
    moveTo: (step) => setState({ of: reach, at: step, isMoving: false, picked: step }),
    pause: () => setState({ of: reach, at: upTo, isMoving: false, picked: known.picked }),
    resume: () => setState({ of: reach, at: upTo, isMoving: true, picked: known.picked }),
    replay: () => setState({ of: reach, ...START, picked: known.picked }),
  };
}

interface WaveState {
  readonly at: number;
  readonly isMoving: boolean;
  readonly picked: number;
}

const START: WaveState = { at: 0, isMoving: true, picked: 1 };

export interface ReachActions {
  /** Shows how a change gets to a file, or that it does not. */
  readonly openRoute: (to: number) => void;
  /** Shows how a change to another file gets to the open one. */
  readonly openReverse: (from: number) => void;
  readonly closeRoute: () => void;
  /** Goes back to the picture that holds everything in reach. */
  readonly seeAll: (() => void) | null;
}

export interface ReachView {
  readonly reach: Reach;
  readonly finder: ReachFinder;
  readonly wave: Wave;
  readonly isStill: boolean;
  /** The other end of the route on the screen. */
  readonly target: number | null;
  readonly routes: readonly Route[];
  readonly routeIndex: number;
  readonly showRoute: (index: number) => void;
  readonly actions: ReachActions;
}

interface Shared {
  readonly bloom: Bloom;
  readonly paint: Paint;
  readonly actions: BloomActions;
  readonly view: ReachView;
  /** Path of the folder that changes, or `null` for the open file. */
  readonly folder: string | null;
  /** Everything that is different from another commit changes, not one file or folder. */
  readonly isComparison: boolean;
}

/** The `Blast radius` of the open file or folder, step by step, and the routes through it. */
export function ReachPanel(props: Shared): ReactNode {
  const { target } = props.view;
  // The button that opened or closed a route is gone afterwards.
  const leadRef = useRef<HTMLParagraphElement | null>(null);
  const shownTarget = useRef(target);
  useEffect(() => {
    if (shownTarget.current === target) return;
    shownTarget.current = target;
    leadRef.current?.focus({ preventScroll: true });
    leadRef.current?.scrollIntoView({ block: 'nearest' });
  }, [target]);
  const { seeAll } = props.view.actions;
  return (
    <>
      <p ref={leadRef} tabIndex={-1} className="reach-lead">
        {target === null ? <ReachWords {...props} /> : <RouteWords {...props} target={target} />}
      </p>
      {seeAll !== null && (
        <button type="button" className="bloom-link bloom-back" onClick={seeAll}>
          {target === null ? 'See everything it reaches' : 'See both ends'}
        </button>
      )}
      {target === null ? <RouteField {...props} /> : <RouteSteps {...props} target={target} />}
    </>
  );
}

function FileName({ bloom, file }: { readonly bloom: Bloom; readonly file: number }): ReactNode {
  return (
    <span translate="no" title={bloom.files[file]?.path}>
      <PathText text={bloom.files[file]?.label ?? ''} />
    </span>
  );
}

/** What changes, as the start of a sentence. */
function Change({ bloom, view, folder, isComparison }: Shared): ReactNode {
  const { seeds } = view.reach;
  if (isComparison) return <>What changed in {count(seeds.length, 'file')}</>;
  return folder === null ? (
    <>
      A change to <FileName bloom={bloom} file={seeds[0] ?? -1} />
    </>
  ) : (
    <>
      A change in{' '}
      <span translate="no">
        <PathText text={`${folder}/`} />
      </span>
    </>
  );
}

function ReachWords(props: Shared): ReactNode {
  const { reach } = props.view;
  const steps = reach.steps.length;
  const change = <Change {...props} />;
  if (reach.count === 0) {
    return (
      <>
        {change} reaches no other file here, because no other file imports{' '}
        {props.folder !== null ? 'from it' : reach.seeds.length === 1 ? 'it' : 'them'}.
      </>
    );
  }
  return (
    <>
      {change} can reach <strong>{count(reach.count, 'other file')}</strong>
      {steps === 1 ? ' directly.' : `, the furthest in ${count(steps, 'step')}.`}
    </>
  );
}

/** Every step as a bar to press, and the files of the one that is pressed. */
function Steps(props: Shared): ReactNode {
  const { bloom, paint, actions, view } = props;
  const { reach, wave, isStill } = view;
  const { picked } = wave;
  const files = reach.steps[picked - 1] ?? [];
  const most = Math.max(...reach.steps.map((step) => step.length));
  return (
    <>
      <fieldset className="reach-steps">
        <legend className="sr-only">Steps away</legend>
        {reach.steps.map((step, index) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: the index is the step itself.
            key={index}
            type="button"
            className="reach-step"
            aria-pressed={picked === index + 1}
            aria-label={`${count(index + 1, 'step')} away, ${count(step.length, 'file')}`}
            data-reached={index < wave.upTo ? '' : undefined}
            onClick={() => wave.moveTo(index + 1)}
          >
            <span
              aria-hidden="true"
              className="reach-bar"
              style={{ '--share': Math.sqrt(step.length / most) } as CSSProperties}
            />
            <span className="reach-count">{step.length.toLocaleString()}</span>
          </button>
        ))}
      </fieldset>
      <div className="reach-row">
        <h2 className="bloom-heading">{count(picked, 'step')} away</h2>
        {isStill ? (
          wave.upTo < reach.steps.length && (
            <button
              type="button"
              className="bloom-link"
              onClick={() => wave.moveTo(reach.steps.length)}
            >
              Show every step
            </button>
          )
        ) : (
          <button
            type="button"
            className="bloom-link"
            onClick={
              wave.isMoving
                ? wave.pause
                : wave.upTo < reach.steps.length
                  ? wave.resume
                  : wave.replay
            }
          >
            {wave.isMoving
              ? 'Pause spread'
              : wave.upTo < reach.steps.length
                ? 'Resume spread'
                : 'Play again'}
          </button>
        )}
      </div>
      <p className="bloom-small">{stepWords(reach, picked, props)}</p>
      <FileRows
        key={picked}
        {...{ bloom, paint, actions }}
        files={files}
        first={MORE_ROWS}
        moreLabel="Show more"
        action={{
          text: 'Route',
          label: (name) => `Route to ${name}`,
          onUse: view.actions.openRoute,
        }}
      />
    </>
  );
}

const importing = (files: number): string =>
  `${count(files, 'file')} ${files === 1 ? 'imports' : 'import'}`;

function stepWords(reach: Reach, step: number, { folder, isComparison }: Shared): string {
  const files = reach.steps[step - 1]?.length ?? 0;
  if (step > 1) return `${importing(files)} a file that is ${count(step - 1, 'step')} away.`;
  if (folder !== null) return `${importing(files)} from it.`;
  if (isComparison) return `${importing(files)} a changed file, or a folder that has one.`;
  const byFolder = files - reach.direct;
  if (byFolder <= 0) return `${importing(files)} it.`;
  return reach.direct === 0
    ? `${importing(files)} a folder it is in, not the file itself.`
    : `${importing(reach.direct)} it, and ${byFolder.toLocaleString()} ${
        byFolder === 1 ? 'imports' : 'import'
      } a folder it is in.`;
}

/** Asks for the route to any file, also to one that a change does not reach. The steps are below it. */
function RouteField(props: Shared): ReactNode {
  const { bloom, paint, actions, view } = props;
  const { stepOf } = view.reach;
  const [text, setText] = useState('');
  const query = useDeferredValue(text);
  const files = useMemo(
    () =>
      isQuery(query) ? findFiles(bloom, query).files.filter((file) => stepOf[file] !== 0) : null,
    [bloom, query, stepOf],
  );
  return (
    <>
      <search className="reach-find">
        <label htmlFor="reach-find" className="sr-only">
          Route to another file
        </label>
        <form
          className="bloom-field"
          onSubmit={(event) => {
            event.preventDefault();
            const first = findFiles(bloom, text).files.find((file) => stepOf[file] !== 0);
            if (first !== undefined) view.actions.openRoute(first);
          }}
        >
          <input
            id="reach-find"
            name="route"
            type="search"
            value={text}
            placeholder="Route to another file…"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || text === '') return;
              event.preventDefault();
              setText('');
            }}
          />
        </form>
      </search>
      <p role="status" className={files?.length === 0 ? 'mt-2' : 'sr-only'}>
        {files === null
          ? ''
          : files.length === 0
            ? 'No other file matches.'
            : count(files.length, 'file matches', 'files match')}
      </p>
      {files === null
        ? view.reach.count > 0 && <Steps {...props} />
        : files.length > 0 && (
            <FileRows
              key={query}
              {...{ bloom, paint }}
              actions={{ ...actions, openFile: view.actions.openRoute }}
              files={files}
              moreLabel={`Show all ${count(files.length, 'file')}`}
              endOf={(file) => {
                const step = stepOf[file] ?? -1;
                return step < 0 ? 'no route' : count(step, 'step');
              }}
            />
          )}
    </>
  );
}

function RouteWords({ target, ...props }: Shared & { readonly target: number }): ReactNode {
  const { bloom, view, folder, isComparison } = props;
  const end = <FileName bloom={bloom} file={target} />;
  const change = <Change {...props} />;
  const steps = view.reach.stepOf[target] ?? -1;
  return steps < 1 ? (
    <>
      <strong>No route.</strong> {change} cannot reach {end}: it does not import{' '}
      {isComparison ? 'any of them' : folder === null ? 'that file' : 'that folder'}, not even
      through other files.
    </>
  ) : (
    <>
      {change} reaches {end} in <strong>{count(steps, 'step')}</strong>.
    </>
  );
}

function RouteSteps(props: Shared & { readonly target: number }): ReactNode {
  const { bloom, paint, actions, view, target } = props;
  // Only a file can be the other end of a route.
  const canReverse = props.folder === null && !props.isComparison;
  const { finder, routes, routeIndex, showRoute } = view;
  const route = routes[routeIndex];
  const [origin = -1] = view.reach.seeds;
  const back = useMemo(() => {
    const key = bloom.files[target]?.key;
    if (route !== undefined || !canReverse || key === undefined) return -1;
    return finder.reachOf(key)?.stepOf[origin] ?? -1;
  }, [bloom, finder, route, canReverse, target, origin]);
  return (
    <>
      {route === undefined
        ? back > 0 && (
            <p className="mt-2">
              The other way round there is one: a change to <FileName bloom={bloom} file={target} />{' '}
              reaches <FileName bloom={bloom} file={origin} /> in {count(back, 'step')}.{' '}
              <button
                type="button"
                className="bloom-inline"
                onClick={() => view.actions.openReverse(target)}
              >
                Show that route
              </button>
            </p>
          )
        : null}
      {route !== undefined && (
        <ol aria-label="Route" className="reach-route">
          {route.files.map((file, index) => {
            const before = route.files[index - 1];
            const through = route.folders[index];
            const entry = bloom.files[file];
            return (
              <li key={file}>
                <button
                  type="button"
                  className="bloom-row"
                  title={entry?.path}
                  onClick={() => actions.openFile(file)}
                  onPointerEnter={() => actions.pointAt(file)}
                  onPointerLeave={() => actions.pointAt(null)}
                  onFocus={() => actions.pointAt(file)}
                  onBlur={() => actions.pointAt(null)}
                >
                  <span aria-hidden="true" className="reach-number">
                    {index + 1}
                  </span>
                  <span className="bloom-row-name">
                    <FileName bloom={bloom} file={file} />
                    <span className="reach-why">
                      {through != null ? (
                        <>
                          imports the folder <span translate="no">{through}</span>
                        </>
                      ) : before === undefined ? (
                        'the change starts here'
                      ) : (
                        <>
                          imports <FileName bloom={bloom} file={before} />
                        </>
                      )}
                    </span>
                  </span>
                  <PetalMark file={file} paint={paint} />
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {routes.length > 1 && (
        <div className="reach-row">
          <p className="bloom-small" role="status">
            Route {routeIndex + 1} of {routes.length}, all as short
          </p>
          <button
            type="button"
            className="bloom-link"
            onClick={() => showRoute((routeIndex + 1) % routes.length)}
          >
            Next route
          </button>
        </div>
      )}
      <button type="button" className="bloom-link bloom-back" onClick={view.actions.closeRoute}>
        Back to the blast radius
      </button>
    </>
  );
}
