/** Counts what commits changed. Pure: where the commits come from is not known here. */

/** The newest commits that are named for each file. */
export const LATEST_COMMITS = 5;
const MAX_TITLE_LENGTH = 200;
const MAX_NAME_LENGTH = 80;
/** More of a name or an address is not read. */
const MAX_SIGN_LENGTH = 1_000;
const LAST_SECOND = Date.parse('9999-12-31T23:59:59Z') / 1000;

/** Anybody can write any date into a commit, also one that `Date` does not know. */
export const secondInRange = (at: number): number => Math.min(Math.max(0, at), LAST_SECOND);

/** One commit as Git tells it. The email address is only used to tell people apart. */
export interface GitCommit {
  readonly sha: string;
  /** When it was added to the history, in seconds. */
  readonly at: number;
  readonly name: string;
  readonly email: string;
  readonly title: string;
  readonly files: readonly string[];
}

export interface FileHistory {
  readonly path: string;
  /** How many commits changed it. */
  readonly commits: number;
  /** How many people made them. */
  readonly people: number;
  /** The newest of them, as places in `latest` of the whole history. */
  readonly latest: readonly number[];
}

export interface CommitSummary {
  readonly sha: string;
  readonly title: string;
  readonly author: string;
  readonly committedAt: string;
}

export interface HistoryCounts {
  readonly commits: number;
  readonly people: number;
  /** Only files that were changed, by path. */
  readonly files: readonly FileHistory[];
  /** Every commit that a file names as one of its newest. */
  readonly latest: readonly CommitSummary[];
}

/**
 * Not `react@19.2.0`, `@types/node` or `logo@2x.png`, which titles are full of. Every part has
 * a longest length, as in a real address, so that no title takes long to search.
 */
const EMAIL_ADDRESS =
  /(?:[^\s<>()[\]"'`,;:@]|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}])){1,64}@(?!v?\d+\.\d|\d+x\.(?:avif|gif|jpe?g|png|svg|webp)\b)(?:[\p{L}\p{M}\p{N}_-]{1,63}\.){1,8}(?:xn--[a-z\d-]{1,59}|\p{L}[\p{L}\p{M}]{1,62})(?![\p{L}\p{M}\p{N}])/giu;

/** One line without control characters and addresses, and not longer than anybody reads. */
function oneLine(text: string, maxLength: number): string {
  const clean = text
    .slice(0, maxLength * 4)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\s]+/gu, ' ')
    .replace(EMAIL_ADDRESS, '[email]')
    .trim();
  const letters = [...clean];
  return letters.length <= maxLength ? clean : `${letters.slice(0, maxLength - 1).join('')}…`;
}

/** Some people have their email address as their name, and that is never shown. */
function shownName(name: string): string {
  const withoutAddress = name
    .slice(0, MAX_SIGN_LENGTH)
    .replace(/<[^>]*>/g, ' ')
    .replace(/@\S*/g, '');
  return oneLine(withoutAddress, MAX_NAME_LENGTH) || 'Unknown';
}

const GITHUB_NOREPLY = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/;

/**
 * Tells people apart. Somebody who commits with two addresses under one name, or with two
 * names from one address, is one person. So is everybody who left both empty.
 */
class People {
  readonly #parents: number[] = [];
  /** By a short number, because a name can become much longer when it is normalized. */
  readonly #known = new Map<number | bigint, number>();

  #parentOf = (person: number): number => this.#parents[person] ?? person;

  /** Halves the way each time, so that a long chain of names is only walked once. */
  #rootOf(person: number): number {
    let at = person;
    while (this.#parentOf(at) !== at) {
      const next = this.#parentOf(this.#parentOf(at));
      this.#parents[at] = next;
      at = next;
    }
    return at;
  }

  meet(name: string, email: string): number {
    const address = email.slice(0, MAX_SIGN_LENGTH).trim().toLowerCase();
    const written = [
      `name:${name.slice(0, MAX_SIGN_LENGTH).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()}`,
      `mail:${GITHUB_NOREPLY.exec(address)?.[1] ?? address}`,
    ].filter((sign) => sign.length > 'name:'.length);
    const signs = (written.length === 0 ? ['nobody'] : written).map((sign) => Bun.hash(sign));
    const met = signs.flatMap((sign) => this.#known.get(sign) ?? []);
    const person = met[0] ?? this.#parents.push(this.#parents.length) - 1;
    const root = this.#rootOf(person);
    for (const other of met) this.#parents[this.#rootOf(other)] = root;
    for (const sign of signs) this.#known.set(sign, root);
    return root;
  }

  count(people: Iterable<number>): number {
    const roots = new Set<number>();
    for (const person of people) roots.add(this.#rootOf(person));
    return roots.size;
  }
}

/** Takes commits one by one, newest first, so that a long history is never held whole. */
export function createHistoryCounter(isShown: (path: string) => boolean): {
  readonly add: (commit: GitCommit) => void;
  readonly finish: () => HistoryCounts;
} {
  const people = new People();
  const everybody = new Set<number>();
  const files = new Map<string, { commits: number; people: Set<number>; latest: number[] }>();
  const latest: CommitSummary[] = [];
  let commits = 0;

  return {
    add({ sha, at, name, email, title, files: changed }) {
      commits += 1;
      const person = people.meet(name, email);
      everybody.add(person);
      let place: number | null = null;
      for (const path of new Set(changed)) {
        if (!isShown(path)) continue;
        const file = files.get(path) ?? { commits: 0, people: new Set(), latest: [] };
        files.set(path, file);
        file.commits += 1;
        file.people.add(person);
        if (file.latest.length === LATEST_COMMITS) continue;
        if (place === null) {
          place = latest.length;
          latest.push({
            sha,
            title: oneLine(title, MAX_TITLE_LENGTH),
            author: shownName(name),
            committedAt: new Date(secondInRange(at) * 1000).toISOString(),
          });
        }
        file.latest.push(place);
      }
    },
    finish: () => ({
      commits,
      people: people.count(everybody),
      latest,
      files: [...files]
        .map(([path, file]) => ({
          path,
          commits: file.commits,
          people: people.count(file.people),
          latest: file.latest,
        }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    }),
  };
}
