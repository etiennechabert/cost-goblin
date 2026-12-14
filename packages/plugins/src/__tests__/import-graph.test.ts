import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runtimeSpecifiers } from '@costgoblin/core/testing';

// The host packages import the plugins (the page registry, the handler list,
// the MCP toolsets, the CostApi channel map), and a plugin imports the host
// packages back through their plugin kits. Both are fine as long as no module
// a plugin loads at run time leads back into packages/plugins: that would be
// an import cycle, and an ES module cycle hands one side a binding that is
// not initialised yet (a TDZ error at start-up, or `undefined` in a registry).
// This walks every module each plugin layer can load and checks that none of
// those outside packages/plugins imports a plugin.

const REPO = join(import.meta.dirname, '..', '..', '..', '..');
const PLUGINS_DIR = join(REPO, 'packages', 'plugins');
const LAYER_ENTRIES = ['api.ts', 'core/index.ts', 'ui/index.ts', 'main/index.ts', 'mcp/index.ts'];

type ExportTarget = string | { readonly import?: string };

function isExportMap(value: unknown): value is Readonly<Record<string, ExportTarget>> {
  return typeof value === 'object' && value !== null;
}

function exportsOf(pkg: string): Readonly<Record<string, ExportTarget>> {
  const json: unknown = JSON.parse(readFileSync(join(REPO, 'packages', pkg, 'package.json'), 'utf-8'));
  if (typeof json !== 'object' || json === null || !('exports' in json) || !isExportMap(json.exports)) return {};
  return json.exports;
}

function targetPath(target: ExportTarget): string | undefined {
  return typeof target === 'string' ? target : target.import;
}

/** The file a `@costgoblin/<pkg>[/<subpath>]` specifier loads, through the
 *  package's `exports` (exact keys and one-`*` patterns). */
function resolveWorkspace(specifier: string): string {
  const [, pkg = '', sub = ''] = /^@costgoblin\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];
  const key = `.${sub}`;
  for (const [pattern, target] of Object.entries(exportsOf(pkg))) {
    const path = targetPath(target);
    if (path === undefined) continue;
    if (pattern === key) return join(REPO, 'packages', pkg, path);
    const star = pattern.indexOf('*');
    if (star === -1) continue;
    const [head, tail] = [pattern.slice(0, star), pattern.slice(star + 1)];
    if (key.startsWith(head) && key.endsWith(tail) && key.length >= head.length + tail.length) {
      return join(REPO, 'packages', pkg, path.replace('*', key.slice(head.length, key.length - tail.length)));
    }
  }
  throw new Error(`${specifier} is not exported by @costgoblin/${pkg}`);
}

function resolveRelative(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, join(base, 'index.ts')];
  const found = candidates.find(c => existsSync(c));
  if (found === undefined) throw new Error(`cannot resolve ${specifier} from ${fromFile}`);
  return found;
}

/** The modules a file loads at run time, in this repository. */
function localImports(file: string): string[] {
  return runtimeSpecifiers(file).staticSpecifiers.flatMap(specifier => {
    if (specifier.startsWith('.')) return [resolveRelative(file, specifier)];
    if (specifier.startsWith('@costgoblin/')) return [resolveWorkspace(specifier)];
    return [];
  });
}

const isPluginFile = (file: string): boolean => file.startsWith(`${PLUGINS_DIR}/`);
const repoPath = (file: string): string => relative(REPO, file);

/** Every module `entry` loads, and each host module's imports of a plugin. */
function walk(entry: string): { files: Set<string>; backEdges: string[] } {
  const files = new Set<string>();
  const backEdges: string[] = [];
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const imported of localImports(file)) {
      if (!isPluginFile(file) && isPluginFile(imported)) backEdges.push(`${repoPath(file)} -> ${repoPath(imported)}`);
      queue.push(imported);
    }
  }
  return { files, backEdges };
}

const plugins = readdirSync(join(PLUGINS_DIR, 'src'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name !== '__tests__')
  .map(entry => entry.name);

const entries = plugins.flatMap(plugin => LAYER_ENTRIES
  .map(layer => join(PLUGINS_DIR, 'src', plugin, layer))
  .filter(file => existsSync(file)));

describe('the modules a plugin loads', () => {
  it('finds each plugin layer (the walk is not vacuous)', () => {
    expect(plugins).toContain('tags');
    expect(entries.map(repoPath)).toContain('packages/plugins/src/tags/ui/index.ts');
    const { files } = walk(join(PLUGINS_DIR, 'src', 'tags', 'ui', 'index.ts'));
    expect([...files].map(repoPath)).toContain('packages/ui/src/plugin-kit.ts');
  });

  it.each(entries.map(entry => [repoPath(entry), entry]))('%s never leads back into packages/plugins', (_name, entry) => {
    expect(walk(entry).backEdges).toEqual([]);
  });
});
