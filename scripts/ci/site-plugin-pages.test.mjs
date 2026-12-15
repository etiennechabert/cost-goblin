// costgoblin.com's plugin pages (docs/plugins/) are what
// scripts/build/site/plugin-pages.mjs writes from the app's plugin manifest
// and plugin-pages-content.mjs: a manifest change, or a content change, that
// nobody re-rendered fails here. The pages also stay findable and whole: each
// has its own title and description of a length search results show, a
// canonical URL, links that lead somewhere, the screenshots it names, and the
// AI tools it lists are the ones its plugin registers. The sitemap and the home
// page link to every one of them.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { PLUGIN_IDS } from '../../packages/core/src/browser.ts';
import { PLUGIN_PAGES } from '../build/site/plugin-pages-content.mjs';
import { homeWithGrid, renderPluginPages } from '../build/site/plugin-pages.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const docs = join(repoRoot, 'docs');
const rendered = renderPluginPages();

/** Every file under `dir`, as a `/`-separated path relative to `base`. Dotfiles
 *  (a Finder `.DS_Store`, which git ignores) are left out: the generator writes
 *  none, and one on disk would otherwise fail the pre-commit hook. */
function filesUnder(dir, base = docs) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...filesUnder(path, base));
    else files.push(relative(base, path).split(sep).join('/'));
  }
  return files;
}

/** The text of an HTML attribute value or element, its entities read. */
function plainText(html) {
  return new JSDOM(`<p>${html}</p>`).window.document.querySelector('p').textContent;
}

const pages = [...rendered].map(([file, html]) => ({ file, document: new JSDOM(html).window.document }));
const homepage = new JSDOM(readFileSync(join(docs, 'index.html'), 'utf-8')).window.document;

/** Whether a site-absolute link (`/plugins/x/`, `/privacy.html`, `/#download`) reaches a file, and an id in it. */
function resolves(href) {
  const [path, anchor] = href.split('#');
  const file = path.endsWith('/') ? `${path}index.html` : path;
  const target = join(docs, file.slice(1));
  if (!existsSync(target)) return false;
  if (anchor === undefined || anchor === '') return true;
  const document = file === '/index.html' ? homepage : new JSDOM(readFileSync(target, 'utf-8')).window.document;
  return document.getElementById(anchor) !== null;
}

describe('costgoblin.com plugin pages', () => {
  it('are committed as the generator renders them, with nothing else under docs/plugins', () => {
    expect(filesUnder(join(docs, 'plugins')).sort()).toEqual([...rendered.keys()].sort());
    for (const [file, html] of rendered) {
      // Run `npx tsx scripts/build/site/plugin-pages.mjs` when this fails.
      expect(readFileSync(join(docs, file), 'utf-8'), file).toBe(html);
    }
  });

  it('give every plugin of the manifest a page, and no other', () => {
    expect(Object.keys(PLUGIN_PAGES).sort()).toEqual([...PLUGIN_IDS].sort());
    for (const id of PLUGIN_IDS) expect(rendered.has(`plugins/${id}/index.html`), id).toBe(true);
  });

  it('each have their own title and description, of a length search results show', () => {
    const titles = pages.map(({ document }) => document.title);
    expect(new Set(titles).size).toBe(titles.length);
    const descriptions = pages.map(({ document }) => document.querySelector('meta[name="description"]').getAttribute('content'));
    expect(new Set(descriptions).size).toBe(descriptions.length);
    for (const [i, { file }] of pages.entries()) {
      expect(titles[i].length, `${file} title`).toBeLessThanOrEqual(70);
      expect(descriptions[i].length, `${file} description`).toBeGreaterThanOrEqual(110);
      expect(descriptions[i].length, `${file} description`).toBeLessThanOrEqual(160);
    }
  });

  it('name their own URL as canonical, have one h1, and say where they sit', () => {
    for (const { file, document } of pages) {
      const path = `/${file.replace(/index\.html$/, '')}`;
      expect(document.querySelector('link[rel="canonical"]').getAttribute('href'), file).toBe(`https://costgoblin.com${path}`);
      expect(document.querySelectorAll('h1').length, file).toBe(1);
      const crumbs = JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent);
      expect(crumbs['@type'], file).toBe('BreadcrumbList');
      expect(crumbs.itemListElement.at(-1).item, file).toBe(`https://costgoblin.com${path}`);
    }
  });

  it('carry the home page\'s nav: the same links, in the same order', () => {
    const labels = (document) => [...document.querySelectorAll('nav .nav-links a')].map((a) => a.textContent.trim());
    const home = labels(homepage);
    expect(home.length).toBeGreaterThan(0);
    for (const { file, document } of pages) expect(labels(document), file).toEqual(home);
  });

  it('link only to pages, files and anchors that exist', () => {
    for (const { file, document } of pages) {
      const links = [...document.querySelectorAll('a[href^="/"], link[href^="/"], img[src^="/"]')]
        .map((el) => el.getAttribute('href') ?? el.getAttribute('src'));
      expect(links.length, file).toBeGreaterThan(0);
      for (const href of links) expect(resolves(href), `${file} links ${href}`).toBe(true);
      const ogImage = document.querySelector('meta[property="og:image"]').getAttribute('content');
      expect(resolves(ogImage.replace('https://costgoblin.com', '')), `${file} og:image`).toBe(true);
    }
  });

  it('list exactly the AI tools their plugin registers, and relate only to other plugins', () => {
    for (const [id, page] of Object.entries(PLUGIN_PAGES)) {
      const dirs = id === 'ai-assistant' ? ['packages/plugins/src/ai-assistant', 'packages/mcp/src'] : [`packages/plugins/src/${id}`];
      const sources = dirs.flatMap((dir) => filesUnder(join(repoRoot, dir), repoRoot).filter((f) => f.endsWith('.ts') && !f.includes('__tests__')))
        .map((f) => readFileSync(join(repoRoot, f), 'utf-8'))
        .join('\n');
      // Every tool, both ways: a tool a plugin adds later belongs on its page,
      // and in the AI assistant page's list of the other plugins' tools.
      const registered = [...sources.matchAll(/defineTool\(\{\s*name: '([a-z0-9_]+)'/g)].map((m) => m[1]).sort();
      // Every call read: one the pattern misses (a name with other characters,
      // a definition that doesn't open on its name) would be missing from both
      // sides of the comparison below, and from the page, without a failure.
      expect(registered.length, `${id}: a defineTool call whose name this test can't read`).toBe(sources.match(/\bdefineTool\(/g)?.length ?? 0);
      expect([...page.tools].sort(), `${id}'s tools`).toEqual(registered);
      expect(page.related.length, id).toBeGreaterThan(0);
      for (const other of page.related) {
        expect(PLUGIN_IDS, `${id} relates to ${other}`).toContain(other);
        expect(other, id).not.toBe(id);
      }
      for (const shot of page.shots) expect(existsSync(join(docs, 'screenshots', shot.src)), `${id}: ${shot.src}`).toBe(true);
      expect(plainText(page.metaDescription), id).not.toMatch(/[<>]/);
    }
  });

  it('are in the sitemap and linked from the home page', () => {
    const sitemap = readFileSync(join(docs, 'sitemap.xml'), 'utf-8');
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    // Both ways: the generator deletes the page of a plugin that left the
    // manifest, and the sitemap must not keep sending crawlers to it.
    const pluginLocs = locs.filter((loc) => loc.startsWith('https://costgoblin.com/plugins/'));
    const pageUrls = [...rendered.keys()].map((file) => `https://costgoblin.com/${file.replace(/index\.html$/, '')}`);
    expect(pluginLocs.sort()).toEqual(pageUrls.sort());
    for (const id of PLUGIN_IDS) {
      expect(homepage.querySelector(`.pgrid-card[data-preview="${id}"]`)?.getAttribute('href'), id).toBe(`/plugins/${id}/`);
    }
    expect(homepage.querySelector('#plugins a[href="/plugins/"]')).not.toBeNull();
  });

  it('put the home page\'s plugin grid in as the generator renders it, with links and images that exist', () => {
    const index = readFileSync(join(docs, 'index.html'), 'utf-8');
    // Run `npx tsx scripts/build/site/plugin-pages.mjs` when this fails.
    expect(homeWithGrid(index)).toBe(index);
    const grid = homepage.querySelector('.pgrid');
    // In-page anchors (#get-started) are site-anchors.test.mjs's: it checks
    // every one on the home page.
    const links = [...grid.querySelectorAll('a[href], img[src]')]
      .map((el) => el.getAttribute('href') ?? el.getAttribute('src'))
      .filter((href) => !href.startsWith('#'));
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(resolves(href), href).toBe(true);
  });
});
