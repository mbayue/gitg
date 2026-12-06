import type { ParseRun } from '../run';

/**
 * The root `Package` for a Python repository. A root `pyproject.toml` wins over
 * a root `requirements.txt`; nested manifests never become `Package`s.
 */
export function finalizePythonManifests(run: ParseRun): void {
  const pyproject = run.pythonRootManifests.find((manifest) => manifest.kind === 'pyproject');
  const manifest =
    pyproject ?? run.pythonRootManifests.find((candidate) => candidate.kind === 'requirements');
  if (manifest === undefined) return;

  run.addPackage({
    ecosystem: 'pip',
    manager: 'pip',
    ...(manifest.name === undefined ? {} : { name: manifest.name }),
    rootPath: '',
    manifestPath: manifest.path,
  });
}
