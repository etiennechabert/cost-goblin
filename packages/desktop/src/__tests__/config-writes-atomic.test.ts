import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// The user's config files (costgoblin.yaml, dimensions.yaml, org-tree.yaml,
// cost-scope.yaml, views.yaml) are replaced through `replaceFile`, which
// renames a finished temp file over them. Written in place, a crash or power
// cut mid-save leaves a truncated file, and its loader then refuses it until
// someone repairs it by hand. A first write that only creates the file
// (`flag: 'wx'`) can't truncate one and is allowed.

const REPO = join(import.meta.dirname, '..', '..', '..', '..');
const ROOTS = [join(REPO, 'packages', 'desktop', 'src', 'main'), join(REPO, 'packages', 'plugins', 'src')];
const CONFIG_PATHS = ['configPath', 'dimensionsPath', 'orgTreePath', 'costScopePath', 'viewsPath'];
// Any receiver chain, or none: `ctx.viewsPath`, `app.ctx.viewsPath`, a
// destructured `viewsPath`.
const IN_PLACE_WRITE = new RegExp(String.raw`writeFile(?:Sync)?\(\s*(?:\w+\.)*(?:${CONFIG_PATHS.join('|')})\b[^;]*;`, 'g');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('config file writes', () => {
  it('replace the user config files, never write over them in place', () => {
    const inPlace = ROOTS.flatMap(sourceFiles).flatMap(file =>
      [...readFileSync(file, 'utf-8').matchAll(IN_PLACE_WRITE)]
        .map(m => m[0])
        .filter(call => !call.includes("flag: 'wx'"))
        .map(call => `${relative(REPO, file)}: ${call}`),
    );
    expect(inPlace).toEqual([]);
  });

  it.each([
    'await fs.writeFile(ctx.viewsPath, yaml);',
    'await writeFile(app.ctx.costScopePath, yaml);',
    'writeFileSync(configPath, yaml);',
  ])('finds the in-place write in %s', (source) => {
    expect([...source.matchAll(IN_PLACE_WRITE)]).toHaveLength(1);
  });
});
