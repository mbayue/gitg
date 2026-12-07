import { describe, expect, it } from 'bun:test';
import type { ImportReference } from '../index';
import { file, loadTestEngine } from './fixtures';

const APP_SOURCE = [
  'package com.example.app;',
  '',
  'import com.example.util.Strings;',
  'import static com.example.util.Strings.join;',
  'import static com.example.util.Strings.*;',
  'import com.example.util.*;',
  'import java.util.List;',
  'import org.junit.jupiter.api.Test;',
  'import com.example.missing.Gone;',
  '',
  'public final class App {}',
  '',
].join('\n');

function resolutions(
  references: readonly ImportReference[],
): Array<[string, number, string, string]> {
  return references.map((ref) => {
    const resolution = ref.resolution;
    const target =
      resolution.kind === 'file'
        ? resolution.targetPath
        : resolution.kind === 'directory'
          ? `dir:${resolution.targetPath}`
          : resolution.kind === 'external'
            ? `external:${resolution.packageName}`
            : resolution.kind;
    return [ref.specifier, ref.line, target, resolution.kind];
  });
}

function fromApp(references: readonly ImportReference[]): readonly ImportReference[] {
  return references.filter((ref) => ref.fromPath === 'src/main/java/com/example/app/App.java');
}

function entityBomb(levels: number): string {
  const declarations = ['<!ENTITY e0 "0123456789abcdef">'];
  for (let index = 1; index <= levels; index += 1) {
    declarations.push(`<!ENTITY e${index} "${`&e${index - 1};`.repeat(10)}">`);
  }
  return [
    '<?xml version="1.0"?>',
    `<!DOCTYPE project [${declarations.join('')}]>`,
    `<project><artifactId>&e${levels};</artifactId></project>`,
  ].join('');
}

describe('Maven pom.xml dependencies', () => {
  it('records a single dependency child as a groupId:artifactId Dependency', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        [
          '<project xmlns="http://maven.apache.org/POM/4.0.0">',
          '  <modelVersion>4.0.0</modelVersion>',
          '  <groupId>com.example</groupId>',
          '  <artifactId>app</artifactId>',
          '  <version>1.0.0</version>',
          '  <dependencies>',
          '    <dependency>',
          '      <groupId>org.slf4j</groupId>',
          '      <artifactId>slf4j-api</artifactId>',
          '      <version>2.0.13</version>',
          '    </dependency>',
          '  </dependencies>',
          '</project>',
        ].join('\n'),
      ),
    ]);

    expect(result.dependencies).toEqual([
      {
        ecosystem: 'maven',
        name: 'org.slf4j:slf4j-api',
        versionSpec: '2.0.13',
        kind: 'prod',
        manifestPath: 'pom.xml',
        packageRootPath: '',
      },
    ]);
    expect(result.packages).toEqual([
      {
        ecosystem: 'maven',
        manager: 'maven',
        name: 'com.example:app',
        rootPath: '',
        manifestPath: 'pom.xml',
      },
    ]);
  });

  it('records many dependency children with their scopes mapped to Dependency kinds', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        [
          '<project>',
          '  <groupId>com.example</groupId>',
          '  <artifactId>app</artifactId>',
          '  <dependencies>',
          '    <dependency>',
          '      <groupId>org.slf4j</groupId>',
          '      <artifactId>slf4j-api</artifactId>',
          '      <version>2.0.13</version>',
          '    </dependency>',
          '    <dependency>',
          '      <groupId>org.junit.jupiter</groupId>',
          '      <artifactId>junit-jupiter</artifactId>',
          '      <version>5.10.0</version>',
          '      <scope>test</scope>',
          '    </dependency>',
          '    <dependency>',
          '      <groupId>jakarta.servlet</groupId>',
          '      <artifactId>jakarta.servlet-api</artifactId>',
          '      <version>6.0.0</version>',
          '      <scope>provided</scope>',
          '    </dependency>',
          '    <dependency>',
          '      <groupId>com.example</groupId>',
          '      <artifactId>optional-lib</artifactId>',
          '      <version>1.0.0</version>',
          '      <optional>true</optional>',
          '    </dependency>',
          '  </dependencies>',
          '</project>',
        ].join('\n'),
      ),
    ]);

    expect(
      result.dependencies.map((dependency) => [
        dependency.name,
        dependency.versionSpec ?? null,
        dependency.kind,
        dependency.scope ?? null,
      ]),
    ).toEqual([
      ['com.example:optional-lib', '1.0.0', 'optional', null],
      ['jakarta.servlet:jakarta.servlet-api', '6.0.0', 'prod', 'provided'],
      ['org.junit.jupiter:junit-jupiter', '5.10.0', 'dev', 'test'],
      ['org.slf4j:slf4j-api', '2.0.13', 'prod', null],
    ]);
    expect(result.dependencies.every((dependency) => dependency.ecosystem === 'maven')).toBe(true);
  });

  it('round-trips prototype-like artifact names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        [
          '<project>',
          '  <groupId>__proto__</groupId>',
          '  <artifactId>constructor</artifactId>',
          '  <modules><module>prototype</module></modules>',
          '  <dependencies>',
          '    <dependency><groupId>__proto__</groupId><artifactId>prototype</artifactId></dependency>',
          '  </dependencies>',
          '</project>',
        ].join('\n'),
      ),
      file('prototype/pom.xml', '<project><artifactId>prototype</artifactId></project>'),
    ]);

    expect(result.packages.map((pkg) => [pkg.name ?? null, pkg.rootPath])).toEqual([
      ['__proto__:constructor', ''],
      ['prototype', 'prototype'],
    ]);
    expect(result.dependencies.map((dependency) => dependency.name)).toEqual([
      '__proto__:prototype',
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Maven modules', () => {
  it('turns a single <module> child into one named Package from its own pom', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        '<project><artifactId>parent</artifactId><modules><module>core</module></modules></project>',
      ),
      file('core/pom.xml', '<project><artifactId>core-module</artifactId></project>'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'maven',
        manager: 'maven',
        name: 'parent',
        rootPath: '',
        manifestPath: 'pom.xml',
      },
      {
        ecosystem: 'maven',
        manager: 'maven',
        name: 'core-module',
        rootPath: 'core',
        manifestPath: 'core/pom.xml',
      },
    ]);
  });

  it('turns many <module> children into Packages with relative roots and artifact names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        [
          '<project>',
          '  <artifactId>parent</artifactId>',
          '  <modules>',
          '    <module>core</module>',
          '    <module>services/api</module>',
          '  </modules>',
          '</project>',
        ].join('\n'),
      ),
      file('core/pom.xml', '<project><artifactId>core</artifactId></project>'),
      file('services/api/pom.xml', '<project><artifactId>api</artifactId></project>'),
    ]);

    expect(
      result.packages.map((pkg) => [pkg.name ?? null, pkg.rootPath, pkg.manifestPath]),
    ).toEqual([
      ['parent', '', 'pom.xml'],
      ['core', 'core', 'core/pom.xml'],
      ['api', 'services/api', 'services/api/pom.xml'],
    ]);
  });

  it('does not create a Package for a module whose pom.xml is not in the snapshot', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pom.xml',
        '<project><artifactId>parent</artifactId><modules><module>nope</module></modules></project>',
      ),
    ]);

    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['']);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'pom.xml',
      'manifest_malformed',
    ]);
  });
});

describe('malformed Maven manifests', () => {
  it('turns malformed XML into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('pom.xml', '<project><a></project>')]);

    expect(
      result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    ).toContainEqual(['pom.xml', 'manifest_malformed']);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['pom.xml']);
    expect(result.packages).toEqual([]);
  });

  it('turns an entity-expansion bomb into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('pom.xml', entityBomb(8))]);

    expect(
      result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    ).toContainEqual(['pom.xml', 'manifest_malformed']);
    expect(result.dependencies).toEqual([]);
  });

  it('turns an over-deep XML document into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const depth = 50_000;
    const deep = `<project>${'<a>'.repeat(depth)}${'</a>'.repeat(depth)}</project>`;
    const result = await engine.parseSnapshot([file('pom.xml', deep)]);

    expect(
      result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    ).toContainEqual(['pom.xml', 'manifest_malformed']);
  });
});

describe('Java ImportReference extraction', () => {
  it('records single-type, static, and wildcard declarations but not the package line', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/main/java/com/example/app/App.java', APP_SOURCE),
    ]);

    expect(result.importReferences.map((ref) => [ref.specifier, ref.line, ref.typeOnly])).toEqual([
      ['com.example.util.Strings', 3, false],
      ['com.example.util.Strings.join', 4, false],
      ['com.example.util.Strings', 5, false],
      ['com.example.util', 6, false],
      ['java.util.List', 7, false],
      ['org.junit.jupiter.api.Test', 8, false],
      ['com.example.missing.Gone', 9, false],
    ]);
    expect(result.fileMetrics.find((metric) => metric.path.endsWith('App.java'))?.importCount).toBe(
      6,
    );
  });
});

describe('Java source roots', () => {
  it('caps discovered source roots at 100, dedupes them, and sets truncated with a diagnostic', async () => {
    const engine = await loadTestEngine();
    const files = [
      file(
        'm000/src/main/java/com/example/app/App.java',
        'package com.example.app;\n\nimport com.example.util.Strings;\n',
      ),
      file('m000/src/main/java/com/example/util/Strings.java', 'package com.example.util;\n'),
    ];
    for (let index = 0; index < 150; index += 1) {
      const module = `m${String(index).padStart(3, '0')}`;
      files.push(
        file(
          `${module}/src/main/java/com/example/app/App${index}.java`,
          'package com.example.app;\n',
        ),
      );
    }

    const result = await engine.parseSnapshot(files);

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      null,
      'source_roots_capped',
    ]);
    const reference = result.importReferences.find(
      (ref) => ref.fromPath === 'm000/src/main/java/com/example/app/App.java',
    );
    expect(reference?.resolution).toEqual({
      kind: 'file',
      targetPath: 'm000/src/main/java/com/example/util/Strings.java',
    });
  });

  it('does not spend source-root slots on files that share a root', async () => {
    const engine = await loadTestEngine();
    const files = [];
    for (let index = 0; index < 150; index += 1) {
      files.push(
        file(`shared/src/main/java/com/example/app/App${index}.java`, 'package com.example.app;\n'),
      );
    }

    const result = await engine.parseSnapshot(files);

    expect(result.truncated).toBe(false);
    expect(result.diagnostics.map((diag) => diag.code)).not.toContain('source_roots_capped');
  });
});

describe('Java nested types and type-on-demand imports', () => {
  it('falls back to the class file for a type-on-demand import with no package directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'src/main/java/pkg/App.java',
        'package pkg;\n\nimport pkg.Outer.*;\n\npublic final class App {}\n',
      ),
      file(
        'src/main/java/pkg/Outer.java',
        'package pkg;\n\npublic final class Outer { public static final class Inner {} }\n',
      ),
    ]);

    const reference = result.importReferences.find(
      (ref) => ref.fromPath === 'src/main/java/pkg/App.java' && ref.specifier === 'pkg.Outer',
    );
    expect(reference?.resolution).toEqual({
      kind: 'file',
      targetPath: 'src/main/java/pkg/Outer.java',
    });
  });

  it('resolves nested types by the longest matching class-file prefix', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'src/main/java/pkg/App.java',
        [
          'package pkg;',
          '',
          'import pkg.Outer.Inner;',
          'import static pkg.Outer.Inner.X;',
          '',
          'public final class App {}',
          '',
        ].join('\n'),
      ),
      file(
        'src/main/java/pkg/Outer.java',
        'package pkg;\n\npublic final class Outer { public static final class Inner { public static int X; } }\n',
      ),
    ]);

    expect(
      resolutions(
        result.importReferences.filter((ref) => ref.fromPath === 'src/main/java/pkg/App.java'),
      ),
    ).toEqual([
      ['pkg.Outer.Inner', 3, 'src/main/java/pkg/Outer.java', 'file'],
      ['pkg.Outer.Inner.X', 4, 'src/main/java/pkg/Outer.java', 'file'],
    ]);
  });
});

describe('Java import resolution', () => {
  it('resolves single-type and static imports to class files, wildcards to directories, and others external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/main/java/com/example/app/App.java', APP_SOURCE),
      file('src/main/java/com/example/util/Strings.java', 'package com.example.util;\n'),
    ]);

    expect(resolutions(fromApp(result.importReferences))).toEqual([
      ['com.example.util.Strings', 3, 'src/main/java/com/example/util/Strings.java', 'file'],
      ['com.example.util.Strings.join', 4, 'src/main/java/com/example/util/Strings.java', 'file'],
      ['com.example.util.Strings', 5, 'src/main/java/com/example/util/Strings.java', 'file'],
      ['com.example.util', 6, 'dir:src/main/java/com/example/util', 'directory'],
      ['java.util.List', 7, 'external:java.util', 'external'],
      ['org.junit.jupiter.api.Test', 8, 'external:org.junit.jupiter.api', 'external'],
      ['com.example.missing.Gone', 9, 'external:com.example.missing', 'external'],
    ]);
  });

  it('resolves imports under the source root implied by the package declaration', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'custom/com/example/app/App.java',
        [
          'package com.example.app;',
          '',
          'import com.example.util.Strings;',
          'import static com.example.util.Strings.join;',
          '',
          'public final class App {}',
          '',
        ].join('\n'),
      ),
      file(
        'custom/com/example/util/Strings.java',
        'package com.example.util;\n\npublic final class Strings { static void join() {} }\n',
      ),
    ]);

    expect(
      resolutions(
        result.importReferences.filter((ref) => ref.fromPath === 'custom/com/example/app/App.java'),
      ),
    ).toEqual([
      ['com.example.util.Strings', 3, 'custom/com/example/util/Strings.java', 'file'],
      ['com.example.util.Strings.join', 4, 'custom/com/example/util/Strings.java', 'file'],
    ]);
  });

  it('resolves a test import to a class file under src/test/java', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'src/test/java/com/example/app/AppTest.java',
        [
          'package com.example.app;',
          '',
          'import com.example.util.TestHelpers;',
          '',
          'class AppTest {}',
          '',
        ].join('\n'),
      ),
      file('src/test/java/com/example/util/TestHelpers.java', 'package com.example.util;\n'),
    ]);

    const reference = result.importReferences.find(
      (ref) => ref.fromPath === 'src/test/java/com/example/app/AppTest.java' && ref.line === 3,
    );
    expect(reference?.resolution).toEqual({
      kind: 'file',
      targetPath: 'src/test/java/com/example/util/TestHelpers.java',
    });
  });

  it('resolves a prefixed standard source root in a multi-module repository', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'service/src/main/java/com/example/app/App.java',
        'package com.example.app;\n\nimport com.example.util.Strings;\n',
      ),
      file('service/src/main/java/com/example/util/Strings.java', 'package com.example.util;\n'),
    ]);

    const reference = result.importReferences.find(
      (ref) => ref.fromPath === 'service/src/main/java/com/example/app/App.java' && ref.line === 3,
    );
    expect(reference?.resolution).toEqual({
      kind: 'file',
      targetPath: 'service/src/main/java/com/example/util/Strings.java',
    });
  });
});
