import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

/** Module specifiers of a file's runtime (non-type-only) static imports and
 *  re-exports. A clause-level `import type` / `export type` is erased and
 *  never loads its module, so it is skipped; per-specifier `type` imports are
 *  kept (under verbatimModuleSyntax the import statement survives), and so are
 *  side-effect imports (`import './x.js'`). Dynamic `import('…')` specifiers
 *  are collected apart. */
export function runtimeSpecifiers(filePath: string): { staticSpecifiers: string[]; dynamicSpecifiers: string[] } {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf-8'), ts.ScriptTarget.ES2022, true);
  const staticSpecifiers: string[] = [];
  const dynamicSpecifiers: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) staticSpecifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) staticSpecifiers.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0];
      if (arg !== undefined && ts.isStringLiteral(arg)) dynamicSpecifiers.push(arg.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { staticSpecifiers, dynamicSpecifiers };
}

/** The file a relative specifier loads from `fromFile`: its `.js` written as
 *  the `.ts` or `.tsx` source, or a folder's `index.ts`. */
export function resolveRelative(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, join(base, 'index.ts')];
  const found = candidates.find(c => existsSync(c));
  if (found === undefined) throw new Error(`cannot resolve ${specifier} from ${fromFile}`);
  return found;
}

/** Every module `entry` can load at run time (absolute paths, `entry`
 *  included), following relative static imports, and every specifier that is
 *  not a relative path, static or dynamic: a package or a Node built-in. */
export function walkImportGraph(entry: string): { files: Set<string>; bareSpecifiers: Set<string> } {
  const files = new Set<string>();
  const bareSpecifiers = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    const { staticSpecifiers, dynamicSpecifiers } = runtimeSpecifiers(file);
    for (const specifier of staticSpecifiers) {
      if (specifier.startsWith('.')) queue.push(resolveRelative(file, specifier));
      else bareSpecifiers.add(specifier);
    }
    for (const specifier of dynamicSpecifiers) {
      if (!specifier.startsWith('.')) bareSpecifiers.add(specifier);
    }
  }
  return { files, bareSpecifiers };
}
