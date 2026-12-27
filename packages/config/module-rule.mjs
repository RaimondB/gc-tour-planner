// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The module rule (docs/adr/0060-modules-without-circles.md): modules don't
// import each other in a circle, and the base never imports a feature. The unit
// tests of web, API and shared run `assertModuleRule`; `pnpm modules <folder>`
// prints `describeReach`. Both take TypeScript from the caller, so this package
// needs no dependency for it.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * A module is a folder in `src`, or in `src/features`. Files directly in `src`
 * are the top: they may import everything, and no module may import them.
 *
 * - `base`: modules that import no other module than each other
 * - `skip`: folders in `src` that aren't checked, besides tests and `bench`
 * - `tests`: folders outside `src` whose mocks are checked too
 * - `combiner`: what combines modules there, for the advice in a message
 */
export const PACKAGES = {
  web: { src: 'apps/web/src', base: ['lib'], skip: [], tests: [], combiner: 'a page' },
  api: {
    src: 'apps/api/src',
    base: ['config', 'database', 'queues'],
    skip: ['scripts'],
    tests: ['apps/api/test'],
    combiner: 'a service',
  },
  shared: { src: 'packages/shared/src', base: [], skip: [], tests: [], combiner: 'code' },
};

/** The calls of `vi` that take the path of a file. */
const MOCK_CALLS = ['mock', 'doMock', 'importActual'];

const SHARED = '@gctp/shared';
const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx'];
const MAX_SHOWN = 3;

const slashes = (path) => path.split(sep).join('/');
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function codeFilesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map(slashes)
    .filter((f) => CODE.test(f))
    .sort();
}

/** `features/tours/a/b.ts` → `features/tours`, `lib/x.ts` → `lib`, `App.tsx` → null. */
function moduleOf(file) {
  const parts = file.split('/');
  if (parts.length === 1) return null;
  return parts.slice(0, parts[0] === 'features' ? 2 : 1).join('/');
}

function isSkipped(file, { skip }) {
  const folders = file.split('/').slice(0, -1);
  return TEST.test(file) || folders.includes('bench') || skip.includes(folders[0]);
}

/** The file a relative import means, or null. `./x.js` can be `x.ts` on disk. */
function follow(fromFile, specifier) {
  const path = resolve(dirname(fromFile), specifier.replace(/\?.*$/, ''));
  const bare = path.replace(/\.([cm]?)jsx?$/, '');
  const candidates = [
    ...(bare === path ? [] : EXTENSIONS.map((e) => bare + e)),
    path.replace(/\.([cm])js$/, '.$1ts'),
    path,
    ...EXTENSIONS.map((e) => path + e),
    ...EXTENSIONS.map((e) => join(path, `index${e}`)),
  ];
  return candidates.find(isFile) ?? null;
}

/**
 * Every import, re-export, import type and `import()` in a file, and every path
 * given to one of `MOCK_CALLS`. `specifier` is null when it isn't a plain
 * text; `names` are the names taken from it, null for all or unknown.
 */
function readFile(ts, file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const imports = [];
  const mocks = [];
  const add = (list, node, text, names = null) =>
    list.push({
      specifier: text && ts.isStringLiteralLike(text) ? text.text : null,
      names,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    });
  const namesIn = (list) => list?.elements?.map((e) => (e.propertyName ?? e.name).text) ?? null;
  const isImportCall = (node) =>
    ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const names = namesIn(node.importClause?.namedBindings);
      add(imports, node, node.moduleSpecifier, names);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      add(imports, node, node.moduleSpecifier, namesIn(node.exportClause));
    } else if (ts.isImportTypeNode(node)) {
      add(imports, node, node.argument.literal);
    } else if (ts.isExternalModuleReference(node)) {
      add(imports, node, node.expression);
    } else if (isImportCall(node)) {
      add(imports, node, node.arguments[0]);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'vi' &&
      MOCK_CALLS.includes(node.expression.name.text)
    ) {
      const [path] = node.arguments;
      add(mocks, node, path && isImportCall(path) ? path.arguments[0] : path);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, mocks };
}

/** Reads a package: its modules, who imports whom, and what can't be followed. */
function readPackage(ts, settings, root) {
  const src = join(root, settings.src);
  const all = codeFilesIn(src);
  const files = all.filter((f) => !isSkipped(f, settings));
  const modules = new Set(files.map(moduleOf).filter((m) => m !== null));
  const problems = [];
  /** Imports between modules, and from the top (`fromModule` null). */
  const uses = [];
  /** Imports of the shared package. */
  const shared = [];

  if (files.length === 0)
    problems.push(
      `No source files in ${settings.src}. If the folder moved, change PACKAGES in packages/config/module-rule.mjs.`,
    );
  else
    for (const name of settings.base)
      if (!modules.has(name))
        problems.push(
          `${settings.src}/${name} has no source files, but it is on the list of base modules. If it moved, change PACKAGES in packages/config/module-rule.mjs.`,
        );

  for (const file of files) {
    const fromModule = moduleOf(file);
    for (const { specifier, names, line } of readFile(ts, join(src, file)).imports) {
      const where = `${settings.src}/${file}:${line}`;
      if (specifier === null) {
        problems.push(
          `${where} has an import() whose path isn't a plain text, so the module check can't follow it. Write the path out.`,
        );
        continue;
      }
      if (/^@gctp\/(web|api)(\/|$)/.test(specifier)) {
        problems.push(
          `${where} imports "${specifier}". Nothing imports an app by name. Within an app, use a relative path; move code that packages share to packages/shared.`,
        );
        continue;
      }
      if (specifier === SHARED || specifier.startsWith(`${SHARED}/`)) {
        if (settings.src === PACKAGES.shared.src)
          problems.push(
            `${where} imports its own package by name, which hides it from the module check. Use a relative path.`,
          );
        shared.push({
          fromModule,
          file,
          folder: specifier.slice(SHARED.length + 1) || null,
          names,
        });
        continue;
      }
      if (!/^(\.\.?(\/|$)|\/)/.test(specifier)) continue; // another package

      const target = follow(join(src, file), specifier);
      if (target === null) {
        problems.push(
          `${where} imports "${specifier}", which the module check can't find. Correct the path.`,
        );
        continue;
      }
      const to = slashes(relative(src, target));
      if (!CODE.test(to)) continue; // a stylesheet or image
      if (to.startsWith('../')) {
        problems.push(
          `${where} imports "${specifier}", which is outside ${settings.src}. Code that packages share goes in packages/shared.`,
        );
      } else if (isSkipped(to, settings)) {
        problems.push(
          `${where} imports "${specifier}", a test, bench or script file. The module check doesn't read those, so it could miss a circle. Move what is needed to a normal file.`,
        );
      } else {
        const toModule = moduleOf(to);
        if (fromModule !== null && toModule === null)
          problems.push(
            `${where} imports ${to}. Files directly in ${settings.src} are the top: they use the modules, no module uses them. Move what is needed to a module.`,
          );
        else if (fromModule !== toModule) uses.push({ fromModule, toModule, file, line, to });
      }
    }
  }
  return { settings, all, modules, uses, shared, problems };
}

/** Everything reachable from `starts` with `next`, in steps: [[starts], [one step], …]. */
function steps(starts, next) {
  const seen = new Set(starts);
  const rounds = [[...starts]];
  for (;;) {
    const round = [];
    for (const from of rounds.at(-1))
      for (const to of next(from))
        if (!seen.has(to)) {
          seen.add(to);
          round.push(to);
        }
    if (round.length === 0) return rounds;
    rounds.push(round);
  }
}

/** The shortest way from a module back to itself, such as [a, b, a], or null. */
function shortestCircle(start, next) {
  const queue = [[start]];
  const seen = new Set();
  for (const path of queue)
    for (const to of next(path.at(-1))) {
      if (to === start) return [...path, to];
      if (seen.has(to)) continue;
      seen.add(to);
      queue.push([...path, to]);
    }
  return null;
}

/** One circle, the shortest, for each group of modules that are tied together. */
function findCircles(modules, next) {
  const circles = [];
  const done = new Set();
  for (const start of [...modules].sort()) {
    if (done.has(start) || !shortestCircle(start, next)) continue;
    const group = steps([start], next)
      .flat()
      .filter((m) => steps([m], next).flat().includes(start));
    for (const m of group) done.add(m);
    const [shortest] = group
      .map((m) => shortestCircle(m, next))
      .sort((a, b) => a.length - b.length);
    circles.push({ path: shortest, group: group.sort() });
  }
  return circles;
}

function circleMessage({ path, group }, { settings, uses }) {
  const lines = [`Modules import each other in a circle: ${path.join(' → ')}`];
  for (let i = 0; i + 1 < path.length; i++) {
    const found = uses.filter((u) => u.fromModule === path[i] && u.toModule === path[i + 1]);
    for (const { file, line, to } of found.slice(0, MAX_SHOWN))
      lines.push(`  ${settings.src}/${file}:${line} imports ${to}`);
    if (found.length > MAX_SHOWN)
      lines.push(`  … and ${found.length - MAX_SHOWN} more from ${path[i]} to ${path[i + 1]}`);
  }
  if (group.length > path.length - 1)
    lines.push(`  Tied together by this or other circles: ${group.join(', ')}`);
  const base = settings.base.length
    ? `a base module (${settings.base.join(', ')})`
    : 'a module that both import';
  lines.push(
    `  Remove one of these imports, type-only ones too: move what both sides need to ${base}, or give ${settings.combiner} that combines modules its own folder. Why: docs/adr/0060-modules-without-circles.md`,
  );
  return lines.join('\n');
}

/** Everything in a package that breaks the module rule, as messages. */
export function moduleProblems(ts, settings, root = ROOT) {
  const pkg = readPackage(ts, settings, root);
  const problems = [...pkg.problems];
  const isBase = (m) => settings.base.includes(m);
  const baseUsesFeature = (u) => isBase(u.fromModule) && !isBase(u.toModule);

  for (const { fromModule, file, line, to } of pkg.uses.filter(baseUsesFeature))
    problems.push(
      `${settings.src}/${file}:${line} imports ${to}. ${fromModule} is a base module and never imports a feature, type-only imports included. Move what it needs to ${fromModule}, or move this file to the feature.`,
    );

  // Without the imports reported above: most features use the base, so each of
  // those would also tie them all together in a circle.
  const allowed = pkg.uses.filter((u) => !baseUsesFeature(u));
  const next = (from) =>
    new Set(allowed.filter((u) => u.fromModule === from).map((u) => u.toModule));
  for (const circle of findCircles(pkg.modules, next)) problems.push(circleMessage(circle, pkg));

  // A mock of a path that doesn't exist does nothing: the test silently runs
  // the real file.
  const mockCall = new RegExp(`\\bvi\\s*\\.\\s*(${MOCK_CALLS.join('|')})\\b`);
  const withMocks = [
    ...pkg.all.map((f) => `${settings.src}/${f}`),
    ...settings.tests.flatMap((dir) => codeFilesIn(join(root, dir)).map((f) => `${dir}/${f}`)),
  ];
  for (const file of withMocks) {
    const path = join(root, file);
    if (!mockCall.test(readFileSync(path, 'utf8'))) continue;
    for (const { specifier, line } of readFile(ts, path).mocks)
      if (specifier?.startsWith('.') && follow(path, specifier) === null)
        problems.push(
          `${file}:${line} mocks or loads "${specifier}", which doesn't exist. A mock of it does nothing: the test runs the real file. Correct the path.`,
        );
  }
  return problems;
}

/** For the unit test of a package: throws when `name` breaks the module rule. */
export function assertModuleRule(ts, name) {
  const problems = moduleProblems(ts, PACKAGES[name]);
  if (problems.length > 0) throw new Error(problems.join('\n\n'));
}

/** Which modules of `pkg` use `starts`, directly or through others. */
function usersOf(pkg, starts) {
  const next = (to) =>
    new Set(
      pkg.uses.filter((u) => u.toModule === to && u.fromModule !== null).map((u) => u.fromModule),
    );
  return steps(starts, next).slice(1);
}

function topFilesOf(pkg, modules) {
  const files = pkg.uses
    .filter((u) => u.fromModule === null && modules.includes(u.toModule))
    .map((u) => u.file);
  return [...new Set(files)].sort();
}

/** `Tours` → `tours`, from the `export * as` lines of the shared package. */
function sharedNames(ts, root) {
  const src = join(root, PACKAGES.shared.src);
  const index = join(src, 'index.ts');
  const names = new Map();
  if (!isFile(index)) return names;
  const source = ts.createSourceFile(index, readFileSync(index, 'utf8'), ts.ScriptTarget.Latest);
  for (const s of source.statements)
    if (
      ts.isExportDeclaration(s) &&
      s.moduleSpecifier &&
      s.exportClause &&
      ts.isNamespaceExport(s.exportClause)
    ) {
      const target = follow(index, s.moduleSpecifier.text);
      if (target) names.set(s.exportClause.name.text, moduleOf(slashes(relative(src, target))));
    }
  return names;
}

const listed = (items) => [...items].sort().join(', ') || 'nothing';

/**
 * Which modules a change in `folder` can reach, as text for a person. Returns
 * `{ text }`, or `{ error }` when the folder isn't in a module.
 */
export function describeReach(ts, folder, root = ROOT) {
  const path = slashes(relative(root, resolve(root, folder)));
  const settings = Object.values(PACKAGES).find(
    ({ src }) => path === src || path.startsWith(`${src}/`),
  );
  if (!settings)
    return {
      error: `${folder} is not in web, API or shared. Give a folder in ${Object.values(PACKAGES)
        .map(({ src }) => src)
        .join(', ')}, seen from the root of the repo.`,
    };

  const pkg = readPackage(ts, settings, root);
  const inSrc = path.slice(settings.src.length + 1);
  const name = isFile(join(root, path)) ? moduleOf(inSrc) : moduleOf(`${inSrc}/file`);
  if (!existsSync(join(root, path)) || !pkg.modules.has(name))
    return {
      error: `${folder} is not a module, or in one. The modules in ${settings.src}: ${listed(pkg.modules)}`,
    };

  const [direct = [], ...others] = usersOf(pkg, [name]);
  const reached = [name, ...direct, ...others.flat()];
  const lines = [
    `A change in ${settings.src}/${name} can reach:`,
    `  directly: ${listed(direct)}`,
    `  through those: ${listed(others.flat())}`,
  ];
  const top = topFilesOf(pkg, reached);
  if (top.length > 0) lines.push(`  top files: ${listed(top)}`);

  if (settings === PACKAGES.shared) {
    const names = sharedNames(ts, root);
    const isReached = ({ folder: sub, names: taken }) =>
      sub !== null
        ? reached.includes(sub.split('/')[0])
        : (taken ?? [null]).some((n) => !names.has(n) || reached.includes(names.get(n)));
    for (const app of [PACKAGES.web, PACKAGES.api]) {
      const user = readPackage(ts, app, root);
      const hits = user.shared.filter(isReached);
      const first = [...new Set(hits.map((h) => h.fromModule))].filter((m) => m !== null);
      const later = usersOf(user, first).flat();
      const files = [
        ...hits.filter((h) => h.fromModule === null).map((h) => h.file),
        ...topFilesOf(user, [...first, ...later]),
      ];
      lines.push(
        `${app.src}:`,
        `  directly: ${listed(first)}`,
        `  through those: ${listed(later)}`,
      );
      if (files.length > 0) lines.push(`  top files: ${listed(new Set(files))}`);
    }
  }
  lines.push("Not seen here: calls from web to the API, and writes to another module's tables.");
  return { text: lines.join('\n') };
}
