import { describe, expect, it } from 'bun:test';
import { file, loadTestEngine } from './fixtures';

describe('Cargo.toml dependencies', () => {
  it('records all four dependency table kinds with kind and versionSpec', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Cargo.toml',
        [
          '[package]',
          'name = "app"',
          '',
          '[dependencies]',
          'serde = "1.0"',
          'log = { version = "0.4", features = ["std"] }',
          'local = { path = "../local" }',
          'inherited = { workspace = true }',
          '',
          '[dev-dependencies]',
          'tester = "0.9"',
          '',
          '[build-dependencies]',
          'cc = "1.2"',
          '',
          "[target.'cfg(windows)'.dependencies]",
          'winapi = "0.3"',
          '',
          '[target.x86_64-unknown-linux-gnu.dev-dependencies]',
          'gdb = "1.0"',
          '',
        ].join('\n'),
      ),
    ]);

    expect(result.dependencies.map((dep) => [dep.name, dep.versionSpec ?? null, dep.kind])).toEqual(
      [
        ['cc', '1.2', 'build'],
        ['gdb', '1.0', 'dev'],
        ['inherited', null, 'prod'],
        ['local', null, 'prod'],
        ['log', '0.4', 'prod'],
        ['serde', '1.0', 'prod'],
        ['tester', '0.9', 'dev'],
        ['winapi', '0.3', 'prod'],
      ],
    );
    expect(result.dependencies.every((dep) => dep.ecosystem === 'cargo')).toBe(true);
    expect(result.dependencies.every((dep) => dep.manifestPath === 'Cargo.toml')).toBe(true);
    expect(result.dependencies.every((dep) => dep.packageRootPath === '')).toBe(true);
  });

  it('records a renamed dependency under its package name, not the table key', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Cargo.toml',
        [
          '[package]',
          'name = "app"',
          '',
          '[dependencies]',
          'local_alias = { package = "real-crate", version = "1.2" }',
          '',
        ].join('\n'),
      ),
    ]);

    expect(result.dependencies.map((dep) => [dep.name, dep.versionSpec ?? null])).toEqual([
      ['real-crate', '1.2'],
    ]);
  });

  it('scopes a member manifest dependency to the member package root', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n'),
      file('crates/a/Cargo.toml', '[package]\nname = "a-crate"\n\n[dependencies]\nanyhow = "1"\n'),
      file('crates/a/src/lib.rs', 'pub fn a() {}\n'),
    ]);

    const dependency = result.dependencies.find((dep) => dep.name === 'anyhow');
    expect(dependency).toMatchObject({
      ecosystem: 'cargo',
      kind: 'prod',
      manifestPath: 'crates/a/Cargo.toml',
      packageRootPath: 'crates/a',
      versionSpec: '1',
    });
  });
});

describe('Cargo workspace packages', () => {
  it('expands members globs minus exclude into Packages and drops unclaimed manifests', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/legacy"]\n'),
      file('crates/a/Cargo.toml', '[package]\nname = "a-crate"\n'),
      file('crates/b/Cargo.toml', '[package]\nname = "b-crate"\n'),
      file('crates/legacy/Cargo.toml', '[package]\nname = "legacy"\n'),
      file('crates/a/src/lib.rs', 'pub fn a() {}\n'),
      file('fixtures/nested/Cargo.toml', '[package]\nname = "fixture"\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        rootPath: '',
        manifestPath: 'Cargo.toml',
      },
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'a-crate',
        rootPath: 'crates/a',
        manifestPath: 'crates/a/Cargo.toml',
      },
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'b-crate',
        rootPath: 'crates/b',
        manifestPath: 'crates/b/Cargo.toml',
      },
    ]);
  });

  it('reports one root Package for a single-crate repository', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[package]\nname = "app"\nversion = "0.1.0"\n'),
      file('src/main.rs', 'fn main() {}\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'app',
        rootPath: '',
        manifestPath: 'Cargo.toml',
      },
    ]);
  });

  it('adds no Package for a member whose Cargo.toml failed to parse and diagnoses the declarer', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n'),
      file('crates/broken/Cargo.toml', '[dependencies\nserde = "1"\n'),
      file('crates/good/Cargo.toml', '[package]\nname = "good"\n'),
    ]);

    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['', 'crates/good']);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'Cargo.toml',
      'manifest_malformed',
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'crates/broken/Cargo.toml',
      'manifest_malformed',
    ]);
  });

  it('treats a !-prefixed member as a literal glob that matches nothing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["crates/*", "!crates/legacy"]\n'),
      file('crates/a/Cargo.toml', '[package]\nname = "a"\n'),
      file('crates/legacy/Cargo.toml', '[package]\nname = "legacy"\n'),
      file('crates/a/src/lib.rs', ''),
    ]);

    // Cargo has no `!` exclusion in members, so the legacy crate still matches `crates/*`.
    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['', 'crates/a', 'crates/legacy']);
  });

  it('matches a nested workspace members and exclude globs relative to its own directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('rust/Cargo.toml', '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/legacy"]\n'),
      file('rust/crates/a/Cargo.toml', '[package]\nname = "a-crate"\n'),
      file('rust/crates/legacy/Cargo.toml', '[package]\nname = "legacy"\n'),
      file('rust/crates/a/src/lib.rs', 'pub fn a() {}\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'a-crate',
        rootPath: 'rust/crates/a',
        manifestPath: 'rust/crates/a/Cargo.toml',
      },
    ]);
  });

  it('adds a Package for a nested manifest with both [workspace] and [package]', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'rust/Cargo.toml',
        '[workspace]\nmembers = ["crates/*"]\n\n[package]\nname = "umbrella"\n',
      ),
      file('rust/crates/cli/Cargo.toml', '[package]\nname = "cli"\n'),
      file('rust/src/lib.rs', 'pub fn root() {}\n'),
      file('rust/crates/cli/src/main.rs', 'use umbrella::root;\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'umbrella',
        rootPath: 'rust',
        manifestPath: 'rust/Cargo.toml',
      },
      {
        ecosystem: 'cargo',
        manager: 'cargo',
        name: 'cli',
        rootPath: 'rust/crates/cli',
        manifestPath: 'rust/crates/cli/Cargo.toml',
      },
    ]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'workspace',
      packageRootPath: 'rust',
      targetPath: 'rust/src/lib.rs',
    });
  });
});

describe('Rust ImportReferences', () => {
  const files = [
    file(
      'src/main.rs',
      [
        'mod foo;',
        'mod bar;',
        'mod net;',
        '',
        'use crate::foo::Item;',
        'use crate::bar::deep::Item;',
        'use crate::net::http::Client;',
        'use super::foo::Other;',
        'use self::net::http::Status;',
        'use crate::missing::Thing;',
        'use serde::Deserialize;',
        'use std::collections::HashMap;',
        'use crate::{foo, bar::deep as deep_alias};',
        'use ::abs::path;',
        'extern crate log;',
        'use std::io::{self, Write};',
        '',
      ].join('\n'),
    ),
    file('src/foo.rs', 'pub struct Item;\n'),
    file('src/bar/mod.rs', 'pub mod deep {}\n'),
    file('src/net/mod.rs', 'mod http;\n'),
    file('src/net/http.rs', 'use crate::foo::Shared;\n'),
  ];

  it('extracts mod declarations, use trees, and extern crate with line numbers', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(files);

    expect(
      result.importReferences
        .filter((ref) => ref.fromPath === 'src/main.rs')
        .map((ref) => [ref.specifier, ref.line, ref.typeOnly]),
    ).toEqual([
      ['foo', 1, false],
      ['bar', 2, false],
      ['net', 3, false],
      ['crate::foo::Item', 5, false],
      ['crate::bar::deep::Item', 6, false],
      ['crate::net::http::Client', 7, false],
      ['super::foo::Other', 8, false],
      ['self::net::http::Status', 9, false],
      ['crate::missing::Thing', 10, false],
      ['serde::Deserialize', 11, false],
      ['std::collections::HashMap', 12, false],
      ['crate::bar::deep', 13, false],
      ['crate::foo', 13, false],
      ['::abs::path', 14, false],
      ['log', 15, false],
      ['std::io::Write', 16, false],
      ['std::io::self', 16, false],
    ]);
    expect(result.importReferences.filter((ref) => ref.fromPath === 'src/net/mod.rs')).toEqual([
      {
        fromPath: 'src/net/mod.rs',
        specifier: 'http',
        line: 1,
        typeOnly: false,
        resolution: { kind: 'file', targetPath: 'src/net/http.rs' },
      },
    ]);
  });

  it('resolves mod declarations to foo.rs and foo/mod.rs layouts', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(files);

    const resolutions = new Map(
      result.importReferences
        .filter((ref) => ref.fromPath === 'src/main.rs')
        .map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('foo')).toEqual({ kind: 'file', targetPath: 'src/foo.rs' });
    expect(resolutions.get('bar')).toEqual({ kind: 'file', targetPath: 'src/bar/mod.rs' });
    expect(resolutions.get('net')).toEqual({ kind: 'file', targetPath: 'src/net/mod.rs' });
  });

  it('resolves crate, super, and self paths to the longest existing module file', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(files);

    const resolutions = new Map(
      result.importReferences
        .filter((ref) => ref.fromPath === 'src/main.rs')
        .map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('crate::foo::Item')).toEqual({ kind: 'file', targetPath: 'src/foo.rs' });
    expect(resolutions.get('crate::bar::deep::Item')).toEqual({
      kind: 'file',
      targetPath: 'src/bar/mod.rs',
    });
    expect(resolutions.get('crate::net::http::Client')).toEqual({
      kind: 'file',
      targetPath: 'src/net/http.rs',
    });
    expect(resolutions.get('super::foo::Other')).toEqual({ kind: 'unresolved' });
    expect(resolutions.get('self::net::http::Status')).toEqual({
      kind: 'file',
      targetPath: 'src/net/http.rs',
    });
    expect(resolutions.get('crate::missing::Thing')).toEqual({ kind: 'unresolved' });
    expect(resolutions.get('crate::foo')).toEqual({ kind: 'file', targetPath: 'src/foo.rs' });
    expect(resolutions.get('crate::bar::deep')).toEqual({
      kind: 'file',
      targetPath: 'src/bar/mod.rs',
    });

    const nested = result.importReferences.find(
      (ref) => ref.fromPath === 'src/net/http.rs' && ref.specifier === 'crate::foo::Shared',
    );
    expect(nested?.resolution).toEqual({ kind: 'file', targetPath: 'src/foo.rs' });

    const metric = result.fileMetrics.find((entry) => entry.path === 'src/main.rs');
    expect(metric?.importCount).toBe(17);
  });

  it('marks use of a workspace member crate workspace and other crates external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n'),
      file('crates/util/Cargo.toml', '[package]\nname = "gitg-util"\n'),
      file('crates/util/src/lib.rs', 'pub fn helper() {}\n'),
      file('crates/cli/Cargo.toml', '[package]\nname = "cli"\n'),
      file(
        'crates/cli/src/main.rs',
        'use gitg_util::helper;\nuse serde::Serialize;\nuse std::io;\n',
      ),
    ]);

    expect(result.importReferences.map((ref) => [ref.specifier, ref.resolution])).toEqual([
      [
        'gitg_util::helper',
        { kind: 'workspace', packageRootPath: 'crates/util', targetPath: 'crates/util/src/lib.rs' },
      ],
      ['serde::Serialize', { kind: 'external', packageName: 'serde' }],
      ['std::io', { kind: 'external', packageName: 'std' }],
    ]);
  });
});

describe('Rust module path rules (2018)', () => {
  it('resolves mod declarations beside a plain file to the file-named directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/a.rs', 'mod b;\n'),
      file('src/a/b.rs', 'pub fn b() {}\n'),
      file('src/c.rs', 'mod d;\n'),
      file('src/c/d/mod.rs', 'pub fn d() {}\n'),
    ]);

    expect(result.importReferences.map((ref) => [ref.specifier, ref.resolution])).toEqual([
      ['b', { kind: 'file', targetPath: 'src/a/b.rs' }],
      ['d', { kind: 'file', targetPath: 'src/c/d/mod.rs' }],
    ]);
  });

  it('resolves mod declarations in mod.rs, lib.rs, and main.rs to the same folder', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/lib.rs', 'mod root;\n'),
      file('src/root/mod.rs', 'mod nested;\n'),
      file('src/root/nested.rs', ''),
    ]);

    expect(result.importReferences.map((ref) => [ref.specifier, ref.resolution])).toEqual([
      ['root', { kind: 'file', targetPath: 'src/root/mod.rs' }],
      ['nested', { kind: 'file', targetPath: 'src/root/nested.rs' }],
    ]);
  });

  it('resolves self from the current module and repeatable super from its parents', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/a/mod.rs', 'use self::c::X;\nuse crate::d::Y;\n'),
      file('src/a/deep/mod.rs', 'use super::c::W;\nuse super::super::d::Z;\nuse self::e::V;\n'),
      file('src/a/c.rs', ''),
      file('src/a/deep/e.rs', ''),
      file('src/d.rs', ''),
      file('src/lib.rs', 'mod a;\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('self::c::X')).toEqual({ kind: 'file', targetPath: 'src/a/c.rs' });
    expect(resolutions.get('crate::d::Y')).toEqual({ kind: 'file', targetPath: 'src/d.rs' });
    expect(resolutions.get('super::c::W')).toEqual({ kind: 'file', targetPath: 'src/a/c.rs' });
    expect(resolutions.get('super::super::d::Z')).toEqual({ kind: 'file', targetPath: 'src/d.rs' });
    expect(resolutions.get('self::e::V')).toEqual({ kind: 'file', targetPath: 'src/a/deep/e.rs' });
  });

  it('resolves crate, self, and super glob uses to the base module file', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/lib.rs', 'mod a;\nmod b;\n'),
      file('src/a.rs', 'use super::*;\nuse self::*;\n'),
      file('src/b/mod.rs', 'use super::*;\n'),
      file('src/b/inner.rs', 'use super::*;\nuse crate::*;\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map(
        (ref) => [`${ref.fromPath}:${ref.specifier}`, ref.resolution] as const,
      ),
    );
    expect(resolutions.get('src/a.rs:super::*')).toEqual({
      kind: 'file',
      targetPath: 'src/lib.rs',
    });
    expect(resolutions.get('src/a.rs:self::*')).toEqual({ kind: 'file', targetPath: 'src/a.rs' });
    expect(resolutions.get('src/b/mod.rs:super::*')).toEqual({
      kind: 'file',
      targetPath: 'src/lib.rs',
    });
    expect(resolutions.get('src/b/inner.rs:super::*')).toEqual({
      kind: 'file',
      targetPath: 'src/b/mod.rs',
    });
    expect(resolutions.get('src/b/inner.rs:crate::*')).toEqual({
      kind: 'file',
      targetPath: 'src/lib.rs',
    });
  });
});

describe('Rust inline modules', () => {
  it('resolves a mod declaration inside an inline module to the inline module directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/lib.rs', 'mod a {\n    mod b;\n    use self::b::Item;\n}\n'),
      file('src/a/b.rs', 'pub struct Item;\n'),
      file('src/b.rs', 'pub fn wrong() {}\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('b')).toEqual({ kind: 'file', targetPath: 'src/a/b.rs' });
    expect(resolutions.get('self::b::Item')).toEqual({
      kind: 'file',
      targetPath: 'src/a/b.rs',
    });
  });

  it('resolves a #[path] module attribute relative to the declaring file directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/lib.rs', '#[path = "custom.rs"]\nmod foo;\n'),
      file('src/custom.rs', 'pub fn custom() {}\n'),
    ]);

    const reference = result.importReferences.find((ref) => ref.specifier === 'foo');
    expect(reference?.resolution).toEqual({ kind: 'file', targetPath: 'src/custom.rs' });
  });

  it('resolves a #[path] module inside inline modules against the inline directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'src/lib.rs',
        'mod a {\n    mod b {\n        #[path = "custom.rs"]\n        mod foo;\n    }\n}\n',
      ),
      file('src/a/b/custom.rs', 'pub fn custom() {}\n'),
      file('src/custom.rs', 'pub fn decoy() {}\n'),
    ]);

    const reference = result.importReferences.find((ref) => ref.specifier === 'foo');
    expect(reference?.resolution).toEqual({ kind: 'file', targetPath: 'src/a/b/custom.rs' });
  });
});

describe('Rust extraction bounds', () => {
  it('extracts 500 use lines under 1,000 nested braces in bounded time', async () => {
    const engine = await loadTestEngine();
    const uses = Array.from({ length: 500 }, (_unused, index) => `use a::b${index};`).join('\n');
    const content = `fn f() {\n${'{'.repeat(1_000)}\n${uses}\n${'}'.repeat(1_000)}\n}\n`;

    const start = performance.now();
    const result = await engine.parseSnapshot([file('src/deep.rs', content)]);
    const elapsed = performance.now() - start;

    expect(result.importReferences).toHaveLength(500);
    expect(elapsed).toBeLessThan(3_000);
  });
});

describe('Cargo dependency aliases', () => {
  it('resolves a renamed path dependency through its declared alias', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["a", "b"]\n'),
      file(
        'a/Cargo.toml',
        '[package]\nname = "a"\n\n[dependencies]\nalias = { package = "b", path = "../b" }\n',
      ),
      file('b/Cargo.toml', '[package]\nname = "b"\n'),
      file('a/src/lib.rs', 'pub fn a() {}\n\nuse alias::thing;\nuse b::thing;\n'),
      file('b/src/lib.rs', 'pub fn thing() {}\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('b::thing')).toEqual({
      kind: 'workspace',
      packageRootPath: 'b',
      targetPath: 'b/src/lib.rs',
    });
    expect(resolutions.get('alias::thing')).toEqual({
      kind: 'workspace',
      packageRootPath: 'b',
      targetPath: 'b/src/lib.rs',
    });
  });

  it('resolves an alias from the importing crate only', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["a", "b", "c", "d"]\n'),
      file(
        'a/Cargo.toml',
        '[package]\nname = "a"\n\n[dependencies]\nx = { package = "b", path = "../b" }\n',
      ),
      file(
        'c/Cargo.toml',
        '[package]\nname = "c"\n\n[dependencies]\nx = { package = "d", path = "../d" }\n',
      ),
      file('b/Cargo.toml', '[package]\nname = "b"\n'),
      file('d/Cargo.toml', '[package]\nname = "d"\n'),
      file('a/src/lib.rs', 'use x::t;\n'),
      file('b/src/lib.rs', 'pub fn t() {}\n'),
      file('c/src/lib.rs', 'use x::t;\n'),
      file('d/src/lib.rs', 'pub fn t() {}\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map(
        (ref) => [`${ref.fromPath}:${ref.specifier}`, ref.resolution] as const,
      ),
    );
    expect(resolutions.get('a/src/lib.rs:x::t')).toEqual({
      kind: 'workspace',
      packageRootPath: 'b',
      targetPath: 'b/src/lib.rs',
    });
    expect(resolutions.get('c/src/lib.rs:x::t')).toEqual({
      kind: 'workspace',
      packageRootPath: 'd',
      targetPath: 'd/src/lib.rs',
    });
  });
});

describe('Cargo target roots', () => {
  it('treats src/bin, examples, tests, and benches entry files as crate roots', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[package]\nname = "app"\n'),
      file('src/lib.rs', 'pub fn lib() {}\n'),
      file('src/bin/cli.rs', 'mod foo;\n'),
      file('src/bin/foo.rs', 'pub fn foo() {}\n'),
      file('examples/demo.rs', 'mod helper;\n'),
      file('examples/helper.rs', 'pub fn helper() {}\n'),
      file('tests/integration.rs', 'mod support;\n'),
      file('tests/support.rs', 'pub fn support() {}\n'),
      file('benches/bench.rs', 'mod util;\n'),
      file('benches/util.rs', 'pub fn util() {}\n'),
    ]);

    const resolutions = new Map(
      result.importReferences.map(
        (ref) => [`${ref.fromPath}:${ref.specifier}`, ref.resolution] as const,
      ),
    );
    expect(resolutions.get('src/bin/cli.rs:foo')).toEqual({
      kind: 'file',
      targetPath: 'src/bin/foo.rs',
    });
    expect(resolutions.get('examples/demo.rs:helper')).toEqual({
      kind: 'file',
      targetPath: 'examples/helper.rs',
    });
    expect(resolutions.get('tests/integration.rs:support')).toEqual({
      kind: 'file',
      targetPath: 'tests/support.rs',
    });
    expect(resolutions.get('benches/bench.rs:util')).toEqual({
      kind: 'file',
      targetPath: 'benches/util.rs',
    });
  });

  it('treats src/tests as an ordinary module, not a crate root', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[package]\nname = "app"\n'),
      file('src/lib.rs', 'pub fn lib() {}\n'),
      file('src/util.rs', 'pub fn util() {}\n'),
      file('src/tests/foo.rs', 'use crate::util::util;\nmod bar;\n'),
      file('src/tests/foo/bar.rs', 'pub fn bar() {}\n'),
    ]);

    const resolutions = new Map(
      result.importReferences
        .filter((ref) => ref.fromPath === 'src/tests/foo.rs')
        .map((ref) => [ref.specifier, ref.resolution] as const),
    );
    expect(resolutions.get('crate::util::util')).toEqual({
      kind: 'file',
      targetPath: 'src/util.rs',
    });
    expect(resolutions.get('bar')).toEqual({
      kind: 'file',
      targetPath: 'src/tests/foo/bar.rs',
    });
  });
});

describe('Cargo path dependencies as workspace members', () => {
  it('adds a Package for a path dependency outside the members globs', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["a"]\n'),
      file('a/Cargo.toml', '[package]\nname = "a"\n\n[dependencies]\nc = { path = "../c" }\n'),
      file('a/src/lib.rs', 'pub fn a() {}\n\nuse c::x;\n'),
      file('c/Cargo.toml', '[package]\nname = "c"\n'),
      file('c/src/lib.rs', 'pub fn x() {}\n'),
    ]);

    expect(result.packages.map((pkg) => [pkg.name ?? null, pkg.rootPath])).toEqual([
      [null, ''],
      ['a', 'a'],
      ['c', 'c'],
    ]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'workspace',
      packageRootPath: 'c',
      targetPath: 'c/src/lib.rs',
    });
  });

  it('promotes path dependencies only from workspace members, transitively', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[workspace]\nmembers = ["a"]\n'),
      file('a/Cargo.toml', '[package]\nname = "a"\n\n[dependencies]\nb = { path = "../b" }\n'),
      file('b/Cargo.toml', '[package]\nname = "b"\n\n[dependencies]\nc = { path = "../c" }\n'),
      file('c/Cargo.toml', '[package]\nname = "c"\n'),
      file('x/Cargo.toml', '[package]\nname = "x"\n\n[dependencies]\ny = { path = "../y" }\n'),
      file('y/Cargo.toml', '[package]\nname = "y"\n'),
    ]);

    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['', 'a', 'b', 'c']);
  });

  it('does not add a path dependency as a Package without a [workspace]', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Cargo.toml',
        '[package]\nname = "app"\n\n[dependencies]\nlib2 = { path = "vendor/lib2" }\n',
      ),
      file('src/lib.rs', 'pub fn app() {}\n\nuse lib2::x;\n'),
      file('vendor/lib2/Cargo.toml', '[package]\nname = "lib2"\n'),
      file('vendor/lib2/src/lib.rs', 'pub fn x() {}\n'),
    ]);

    expect(result.packages.map((pkg) => [pkg.name ?? null, pkg.rootPath])).toEqual([['app', '']]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'external',
      packageName: 'lib2',
    });
  });

  it('does not map an absolute path dependency into the repository', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Cargo.toml',
        [
          '[workspace]',
          'members = []',
          '',
          '[package]',
          'name = "app"',
          '',
          '[dependencies]',
          'lib2 = { path = "/vendor/lib2" }',
          'win = { path = "C:/vendor/win" }',
          '',
        ].join('\n'),
      ),
      file('src/lib.rs', 'use lib2::x;\nuse win::y;\n'),
      file('vendor/lib2/Cargo.toml', '[package]\nname = "lib2"\n'),
      file('C:/vendor/win/Cargo.toml', '[package]\nname = "win"\n'),
    ]);

    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['']);
    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'external', packageName: 'lib2' },
      { kind: 'external', packageName: 'win' },
    ]);
  });
});

describe('Cargo manifest safety', () => {
  it('round-trips prototype-like crate and dependency names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Cargo.toml',
        [
          '[package]',
          'name = "__proto__"',
          '',
          '[dependencies]',
          '__proto__ = "1.0"',
          'constructor = "2.0"',
          'prototype = "3.0"',
          '',
        ].join('\n'),
      ),
      file('src/main.rs', 'use constructor::Trait;\n'),
    ]);

    expect(result.packages.map((pkg) => pkg.name)).toEqual(['__proto__']);
    expect(result.dependencies.map((dep) => [dep.name, dep.versionSpec])).toEqual([
      ['__proto__', '1.0'],
      ['constructor', '2.0'],
      ['prototype', '3.0'],
    ]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'external',
      packageName: 'constructor',
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('turns malformed Cargo.toml into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Cargo.toml', '[dependencies\nserde = "1.0"\n'),
      file('deep/Cargo.toml', '['.repeat(100_000)),
      file('src/main.rs', 'fn main() {}\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'Cargo.toml',
      'manifest_malformed',
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'deep/Cargo.toml',
      'manifest_malformed',
    ]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual([
      'Cargo.toml',
      'deep/Cargo.toml',
      'src/main.rs',
    ]);
    expect(result.dependencies).toEqual([]);
  });

  it('caps workspace globs at 200 patterns and 256 characters each', async () => {
    const engine = await loadTestEngine();
    const members = Array.from({ length: 201 }, (_, index) => `"crates/member-${index}"`).join(
      ', ',
    );
    const result = await engine.parseSnapshot([
      file('Cargo.toml', `[workspace]\nmembers = [${members}]\n`),
      file('long/Cargo.toml', `[workspace]\nmembers = ["${'a'.repeat(257)}"]\n`),
    ]);

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'Cargo.toml',
      'workspace_globs_capped',
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'long/Cargo.toml',
      'workspace_globs_capped',
    ]);
  });
});
