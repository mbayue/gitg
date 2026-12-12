// @ts-check
// Deep-module enforcement for dependency-cruiser (ADR-0001).
//
// Each feature slice under `server/modules/<name>/` and pure engine under
// `server/engines/<name>/` is a DEEP MODULE: its public surface is its root
// entry-point files (e.g., `index.ts`), and anything in a subfolder (`lib/`,
// `tests/`, etc.) is private.

/** @param {string} root */
function deepModuleRules(root) {
  const internals = `^${root}/[^/]+/[^/]+/`;
  const tag = root.replace(/\//g, '-');

  return [
    {
      name: `${tag}-entrypoint-boundary-from-app`,
      comment:
        "App/root code may import a module's entry points (its root files), but nothing inside its subfolders.",
      severity: 'error',
      from: { pathNot: `^${root}/` },
      to: { path: internals },
    },
    {
      name: `${tag}-entrypoint-boundary-across-modules`,
      comment:
        "A module's own files import each other freely, but may reach OTHER modules only through their entry points, never their internals.",
      severity: 'error',
      from: { path: `^${root}/([^/]+)/`, pathNot: `^${root}/[^/]+/tests/` },
      to: {
        path: internals,
        pathNot: `^${root}/$1/`,
      },
    },
    {
      name: `${tag}-tests-through-entrypoints`,
      comment:
        "A module's tests exercise it through its entry points like everyone else: they may import any module's entry points and their own tests/ fixtures, but never any module's internals, not even their own.",
      severity: 'error',
      from: { path: `^${root}/([^/]+)/tests/` },
      to: {
        path: internals,
        pathNot: `^${root}/$1/tests/`,
      },
    },
    {
      name: `${tag}-tests-folder-is-private`,
      comment:
        "A module's tests/ folder is reachable only from tests: nothing else may import fixtures.",
      severity: 'error',
      from: { pathNot: `^${root}/[^/]+/tests/` },
      to: { path: `^${root}/[^/]+/tests/` },
    },
  ];
}

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...deepModuleRules('server/modules'),
    ...deepModuleRules('server/engines'),
    ...deepModuleRules('src/modules'),
    {
      name: 'db-entrypoint-boundary',
      comment:
        'Code outside server/db/ must import server/db through its public index.ts entrypoint (ADR-0001).',
      severity: 'error',
      from: { pathNot: '^server/db/' },
      to: {
        path: '^server/db/',
        pathNot: '^server/db/index\\.ts$',
      },
    },
    {
      name: 'engines-isomorphic',
      comment:
        'Engine implementations stay pure and isomorphic: no Node/Bun runtime built-ins (tests may import bun:test).',
      severity: 'error',
      from: { path: '^server/engines/', pathNot: '^server/engines/[^/]+/tests/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'engines-no-bun-runtime',
      comment: 'Engine implementations must not import the Bun runtime or its built-in modules.',
      severity: 'error',
      from: { path: '^server/engines/', pathNot: '^server/engines/[^/]+/tests/' },
      to: { path: '^bun' },
    },
    {
      name: 'frontend-no-server-values',
      comment:
        'The browser bundle may import the server only as a type: a value import would pull server code into the client.',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^server/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'frontend-no-node-runtime',
      comment: 'Browser code must not import Node/Bun runtime built-ins.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/[^/]+/[^/]+/tests/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'frontend-no-bun-runtime',
      comment: 'Browser code must not import the Bun runtime or its built-in modules.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/[^/]+/[^/]+/tests/' },
      to: { path: '^bun' },
    },
    {
      name: 'no-circular',
      comment: 'No dependency cycles across server/.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    parser: 'swc',
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
  },
};
