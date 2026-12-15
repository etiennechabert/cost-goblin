// Writes costgoblin.com's plugin pages: docs/plugins/index.html, and one
// docs/plugins/<id>/index.html per plugin of the app's manifest. It also
// writes the home page's plugin grid, between the plugin-grid markers of
// docs/index.html. Each page's
// name, default, dependencies and billing sources come from packages/core
// (the manifest and the source capabilities, with the app's own reason for a
// source that can't feed it); the rest of its words come from
// plugin-pages-content.mjs.
//
//   npx tsx scripts/build/site/plugin-pages.mjs
//
// The pages are committed: GitHub Pages serves docs/ as it is.
// scripts/ci/site-plugin-pages.test.mjs renders them again and fails when the
// committed files differ, so run this after changing the manifest, a source's
// capabilities or the content file.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_IDS, PLUGINS, SOURCE_CAPABILITIES, unmetRequirement, workspaceCapabilities } from '../../../packages/core/src/browser.ts';
import { BENEFITS, BUILT_IN, PLUGIN_PAGES } from './plugin-pages-content.mjs';

const SITE = 'https://costgoblin.com';
const REPO = 'https://github.com/etiennechabert/cost-goblin';

/** The billing sources, as the site names them, in the order it lists them. */
const SOURCE_NAMES = { aws: 'AWS', gcp: 'Google Cloud', focus: 'FOCUS 1.2 files' };
const SOURCE_NOTES = { focus: 'Azure, or any other vendor&rsquo;s export' };
/** The billing sources as the home grid's group labels name them. */
const GROUP_SOURCE_NAMES = { aws: 'AWS', gcp: 'Google Cloud', focus: 'Azure and other FOCUS files' };

/** Escapes text for HTML. The content file's strings are HTML already. */
function text(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A content string (HTML already, entities and all) put in a double-quoted
 *  attribute: only a quote would end it early. */
function attr(html) {
  return String(html).replaceAll('"', '&quot;');
}

function pagePath(id) {
  return `/plugins/${id}/`;
}

function sourceTypes() {
  const types = Object.keys(SOURCE_CAPABILITIES);
  const order = Object.keys(SOURCE_NAMES);
  for (const type of types) {
    if (!order.includes(type)) throw new Error(`plugin-pages.mjs has no name for the source type '${type}': add it to SOURCE_NAMES`);
    if (GROUP_SOURCE_NAMES[type] === undefined) throw new Error(`plugin-pages.mjs has no group label for the source type '${type}': add it to GROUP_SOURCE_NAMES`);
  }
  return order.filter((type) => types.includes(type));
}

/** For each source type, null when it feeds the plugin, else the app's reason. */
function sourceSupport(plugin) {
  return sourceTypes().map((type) => ({ type, reason: unmetRequirement(plugin.requires, workspaceCapabilities([type])) }));
}

function dependantsOf(id) {
  return PLUGIN_IDS.filter((other) => (PLUGINS[other].dependsOn ?? []).includes(id));
}

const STAR_ICON = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

function head({ title, description, path, image, imageAlt, breadcrumb }) {
  const url = `${SITE}${path}`;
  const crumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumb.map((crumb, i) => ({ '@type': 'ListItem', position: i + 1, name: crumb.name, item: `${SITE}${crumb.path}` })),
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <meta name="description" content="${attr(description)}">
  <link rel="canonical" href="${url}">
  <meta property="og:title" content="${attr(title)}">
  <meta property="og:description" content="${attr(description)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${url}">
  <meta property="og:site_name" content="CostGoblin">
  <meta property="og:image" content="${SITE}/screenshots/${image}">
  <meta property="og:image:alt" content="${attr(imageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" type="image/png" href="/favicon.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <script type="application/ld+json">
  ${JSON.stringify(crumbs)}
  </script>
  <link rel="preconnect" href="https://fonts.bunny.net" crossorigin>
  <link href="https://fonts.bunny.net/css?family=dm-mono:400,500|outfit:300,400,500,600,700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/plugin-pages.css">
</head>
<body>
  <nav class="site-nav">
    <div class="inner">
      <a href="/" class="nav-logo">CostGoblin</a>
      <div class="nav-links">
        <a href="/#why">Why</a>
        <a href="/plugins/"${path === '/plugins/' ? ' aria-current="page"' : ''}${path.startsWith('/plugins/') ? ' class="is-active"' : ''}>Plugins</a>
        <a href="/#download">Download</a>
        <a href="/#get-started">Setup</a>
        <a href="/#roadmap">Roadmap</a>
        <a href="${REPO}" target="_blank" rel="noopener" class="gh-star">${STAR_ICON} Star</a>
      </div>
    </div>
  </nav>
`;
}

function breadcrumbNav(breadcrumb) {
  const items = breadcrumb.map((crumb, i) => (i === breadcrumb.length - 1
    ? `<li><span aria-current="page">${text(crumb.name)}</span></li>`
    : `<li><a href="${crumb.path}">${text(crumb.name)}</a></li>`));
  return `    <nav class="crumbs" aria-label="Breadcrumb"><ol>${items.join('')}</ol></nav>\n`;
}

const FOOTER = `  <footer>
    <div class="inner">
      <div class="left">&copy; 2026 CostGoblin</div>
      <div class="right">
        <a href="/plugins/">Plugins</a>
        <a href="/imprint.html">Imprint</a>
        <a href="/privacy.html">Privacy</a>
        <a href="/code-signing.html">Code Signing</a>
        <a href="${REPO}" target="_blank" rel="noopener">GitHub</a>
      </div>
    </div>
  </footer>
</body>
</html>
`;

function closingCta() {
  return `    <section class="closing-cta">
      <h2>Free, open source, and your billing data stays on your laptop</h2>
      <p>CostGoblin syncs your billing exports to your machine and queries them with DuckDB. No servers, no SaaS fees, no cross-account role.</p>
      <div class="cta-row">
        <a href="/#download" class="btn-primary">${DOWNLOAD_ICON} Download CostGoblin</a>
        <a href="/#get-started" class="btn-secondary">Connect your billing data</a>
      </div>
    </section>
`;
}

/** The chip saying how the plugin starts in a workspace. */
function defaultChip(plugin) {
  if (plugin.alwaysOn === true) return '<span class="chip chip-on">Always on</span>';
  return plugin.defaultOn ? '<span class="chip chip-on">On by default</span>' : '<span class="chip">Off by default</span>';
}

function sourceChips(plugin) {
  return sourceSupport(plugin).map(({ type, reason }) => (reason === null
    ? `<span class="chip chip-source">${SOURCE_NAMES[type]}</span>`
    : `<span class="chip chip-missing"><span class="visually-hidden">Not on </span>${SOURCE_NAMES[type]}</span>`)).join('');
}

function shot(s, eager) {
  return `<a href="/screenshots/${s.src}" class="shot"><img src="/screenshots/${s.src}" alt="${attr(s.alt)}" width="${s.width}" height="${s.height}" loading="${eager ? 'eager' : 'lazy'}"></a>`;
}

/** The benefits list, as the home page and /plugins/ show it. */
function benefitsList(animate) {
  return `<ul class="plugins-benefits"${animate ? ' data-animate' : ''}>
${BENEFITS.map((b) => `        <li><strong>${b.title}</strong> ${b.text}</li>`).join('\n')}
      </ul>`;
}

/** A plugin's card. In a grouped list the group says which sources feed it,
 *  so only its default is a chip; elsewhere (related plugins) the sources are. */
function pluginCard(id, { grouped = false } = {}) {
  const plugin = PLUGINS[id];
  const page = PLUGIN_PAGES[id];
  const tone = sourceGroup(plugin).tone;
  const chips = grouped ? (plugin.alwaysOn !== true && !plugin.defaultOn ? defaultChip(plugin) : '') : `${defaultChip(plugin)}${sourceChips(plugin)}`;
  return `<a class="plugin-card tone-${tone}" href="${pagePath(id)}">
          <h3>${text(plugin.label)}</h3>
          <p class="plugin-card-headline">${page.headline}</p>${chips === '' ? '' : `\n          <div class="chips">${chips}</div>`}
        </a>`;
}

/** The plugins whose tools the AI assistant's page lists beside its own. */
function toolsOfOthers() {
  return PLUGIN_IDS.filter((id) => id !== 'ai-assistant' && PLUGIN_PAGES[id].tools.length > 0);
}

function renderPluginPage(id) {
  const plugin = PLUGINS[id];
  const page = PLUGIN_PAGES[id];
  const path = pagePath(id);
  const breadcrumb = [{ name: 'Home', path: '/' }, { name: 'Plugins', path: '/plugins/' }, { name: plugin.label, path }];
  const image = page.shots[0] ?? { src: 'og-image.png', alt: 'CostGoblin&rsquo;s cost overview dashboard: daily spend by service, with account, region and service breakdowns' };
  let html = head({ title: `${page.title} | CostGoblin`, description: page.metaDescription, path, image: image.src, imageAlt: image.alt, breadcrumb });
  html += '  <main class="container">\n';
  html += breadcrumbNav(breadcrumb);

  html += `    <header class="plugin-hero">
      <div class="section-label tone-${sourceGroup(plugin).tone}">${text(plugin.label)} plugin &middot; ${sourceGroup(plugin).label}</div>
      <h1>${page.headline}</h1>
      <p class="lede">${page.lede}</p>
      <div class="chips">${defaultChip(plugin)}${(plugin.dependsOn ?? []).map((dep) => `<a class="chip" href="${pagePath(dep)}">Needs ${text(PLUGINS[dep].label)}</a>`).join('')}${sourceChips(plugin)}</div>
      <div class="cta-row">
        <a href="/#download" class="btn-primary">${DOWNLOAD_ICON} Download CostGoblin</a>
      </div>
    </header>
`;

  if (page.shots.length > 0) {
    html += `    <div class="shots">\n      ${page.shots.map((s, i) => shot(s, i === 0)).join('\n      ')}\n    </div>\n`;
  }

  html += `    <div class="plugin-body">
      <section>
        <h2>Questions it answers</h2>
        <ul class="questions">
${page.questions.map((q) => `          <li>${q}</li>`).join('\n')}
        </ul>
      </section>

      <section>
        <h2>How it works</h2>
${page.how.map((p) => `        <p>${p}</p>`).join('\n')}
      </section>

      <section>
        <h2>Billing sources</h2>
        <table class="sources">
          <tbody>
${sourceSupport(plugin).map(({ type, reason }) => `            <tr${reason === null ? '' : ' class="is-missing"'}>
              <th scope="row">${SOURCE_NAMES[type]}${SOURCE_NOTES[type] === undefined ? '' : `<span class="source-note">${SOURCE_NOTES[type]}</span>`}</th>
              <td>${reason === null ? 'Available' : `Not available. ${text(reason)}`}</td>
            </tr>`).join('\n')}
          </tbody>
        </table>
      </section>
`;

  if (id === 'ai-assistant') {
    html += `
      <section>
        <h2>Its tools</h2>
        <ul class="tools">
${page.tools.map((tool) => `          <li><code>${tool}</code></li>`).join('\n')}
        </ul>
        <p>And the tools of the other plugins that are on in the workspace:</p>
        <ul class="tools tools-by-plugin">
${toolsOfOthers().map((other) => `          <li><a href="${pagePath(other)}">${text(PLUGINS[other].label)}</a>: ${PLUGIN_PAGES[other].tools.map((tool) => `<code>${tool}</code>`).join(', ')}</li>`).join('\n')}
        </ul>
      </section>
`;
  } else if (page.tools.length > 0) {
    html += `
      <section>
        <h2>AI assistant tools</h2>
        <p>With the <a href="${pagePath('ai-assistant')}">AI assistant</a> plugin on, an assistant connected to CostGoblin can use:</p>
        <ul class="tools">
${page.tools.map((tool) => `          <li><code>${tool}</code></li>`).join('\n')}
        </ul>
      </section>
`;
  }

  const settingsLines = [];
  // A plugin some billing sources can't feed is on, or can be, only in a
  // workspace on the others: elsewhere Settings greys it out.
  const fed = sourceSupport(plugin).filter((s) => s.reason === null).map((s) => SOURCE_NAMES[s.type]);
  const where = fed.length === sourceTypes().length ? '' : ` on ${fed.join(' or ')}`;
  if (plugin.alwaysOn === true) settingsLines.push(`${text(plugin.label)} is the home page, so it is always on.`);
  // Not every plugin has a page, widgets and AI tools (Forecast has no page,
  // Digest no tools), so this names none of them.
  else if (plugin.defaultOn) settingsLines.push(`${text(plugin.label)} is on in a new workspace${where}. Switch it off in <strong>Settings &rsaquo; Plugins</strong> and what it adds to the app leaves with it, and it does no work after a sync. Nothing is deleted: switch it back on and it is all there.`);
  else settingsLines.push(`${text(plugin.label)} is off until you switch it on in <strong>Settings &rsaquo; Plugins</strong>, workspace by workspace.`);
  if (plugin.alwaysOn !== true && where !== '') {
    settingsLines.push('In a workspace on another billing source its switch is greyed out, with the reason the table above gives.');
  }
  for (const dep of plugin.dependsOn ?? []) {
    settingsLines.push(`It needs <a href="${pagePath(dep)}">${text(PLUGINS[dep].label)}</a>: switching it on switches ${text(PLUGINS[dep].label)} on too.`);
  }
  for (const dependant of dependantsOf(id)) {
    settingsLines.push(`<a href="${pagePath(dependant)}">${text(PLUGINS[dependant].label)}</a> needs it, and waits while it is off.`);
  }
  html += `
      <section>
        <h2>In Settings &rsaquo; Plugins</h2>
${settingsLines.map((line) => `        <p>${line}</p>`).join('\n')}
      </section>
    </div>

    <section class="related">
      <h2>Related plugins</h2>
      <div class="plugin-grid">
        ${page.related.map((other) => pluginCard(other)).join('\n        ')}
      </div>
      <p class="all-plugins"><a href="/plugins/">See all ${PLUGIN_IDS.length} plugins</a></p>
    </section>

${closingCta()}  </main>

${FOOTER}`;
  return html;
}

function renderIndexPage() {
  const path = '/plugins/';
  const breadcrumb = [{ name: 'Home', path: '/' }, { name: 'Plugins', path }];
  // Written out to read as a sentence, so a plugin the manifest adds or
  // renames has to be named here by hand.
  const description = 'Every CostGoblin analysis page is a plugin: dashboards, explorer, trends, digest, forecast, budgets, baselines, tags, commitments, findings and an AI assistant.';
  for (const id of PLUGIN_IDS) {
    if (!description.toLowerCase().includes(PLUGINS[id].label.toLowerCase())) {
      throw new Error(`The plugins index's description doesn't name '${PLUGINS[id].label}': update renderIndexPage()`);
    }
  }
  let html = head({
    title: 'Plugins: the parts of CostGoblin, one switch each | CostGoblin',
    description,
    path,
    image: 'og-image.png',
    imageAlt: 'CostGoblin&rsquo;s cost overview dashboard: daily spend by service, with account, region and service breakdowns',
    breadcrumb,
  });
  html += `  <main class="container">
${breadcrumbNav(breadcrumb)}    <header class="plugin-hero">
      <div class="section-label">Plugin architecture</div>
      <h1>Cloud cost visibility, one plugin at a time</h1>
      <p class="lede">Every analysis page in CostGoblin is a plugin, and all of them read one local DuckDB copy of your bill. Keep the ones you need in <strong>Settings &rsaquo; Plugins</strong>, workspace by workspace.</p>
      <div class="cta-row">
        <a href="/#download" class="btn-primary">${DOWNLOAD_ICON} Download CostGoblin</a>
        <a href="/#plugins" class="btn-secondary">See them on the home page</a>
      </div>
    </header>

      ${benefitsList(false)}

${gridItems().map((group) => `    <section class="index-group">
      <h2 class="index-group-label tone-${group.tone}">${group.label}</h2>
      <div class="plugin-grid">
        ${group.items.map((item) => (PLUGIN_IDS.includes(item.id)
    ? pluginCard(item.id, { grouped: true })
    : `<a class="plugin-card tone-${group.tone}" href="/${item.href}">
          <h3>${item.label}</h3>
          <p class="plugin-card-headline">${item.headline}</p>
        </a>`)).join('\n        ')}
      </div>
    </section>
`).join('\n')}
${closingCta()}  </main>

${FOOTER}`;
  return html;
}

// --- The home page's plugin grid ---

const GRID_START = '<!-- plugin-grid:start -->';
const GRID_END = '<!-- plugin-grid:end -->';

/** The always-on group: the parts every workspace has (the billing sources,
 *  dimensions) and the plugins it can't switch off, in the order they read. */
const ALWAYS_ON = { key: 'always', label: 'Always on', rank: 0, tone: 'core' };
const ALWAYS_ON_ORDER = ['sources', 'dashboards', 'dimensions'];

/** The group a plugin's card goes in: always on, then the plugins every
 *  billing source can feed, then the vendor-specific ones, widest first. */
function sourceGroup(plugin) {
  if (plugin.alwaysOn === true) return ALWAYS_ON;
  const fed = sourceSupport(plugin).filter((s) => s.reason === null).map((s) => s.type);
  if (fed.length === 0) throw new Error(`No billing source can feed the plugin '${plugin.id}': its card would say nothing true`);
  if (fed.length === sourceTypes().length) return { key: 'all', label: 'Every billing source', rank: 1, tone: 'all' };
  const names = fed.map((type) => GROUP_SOURCE_NAMES[type]);
  // One vendor's group takes that vendor's color; a group several feed, a shared one.
  const tone = fed.length === 1 ? `source-${fed[0]}` : 'vendors';
  return { key: fed.join('+'), label: names.length === 1 ? `${names[0]} only` : names.join(', '), rank: 1 + sourceTypes().length - fed.length, tone };
}

/** The terminal the AI assistant's card previews: the first tools, then a count of the rest. */
function assistantTerminal() {
  const shown = [
    ['get_cost_overview', 'Total spend, top services, dimensions'],
    ['query_costs', 'Breakdown by any dimension'],
    ['query_trends', 'Period-over-period changes'],
    ['query_daily_costs', 'Time series by group'],
    ['get_spend_forecast', 'Where the month will end'],
    ['get_budgets', 'Budgets against the forecast'],
    ['run_sql', 'Ad-hoc SQL with a ready-made costs table'],
  ];
  const all = PLUGIN_IDS.flatMap((id) => PLUGIN_PAGES[id].tools);
  // A renamed or retired tool would otherwise stay on the home page, under a
  // count of "more tools" that no longer adds up.
  for (const [tool] of shown) {
    if (!all.includes(tool)) throw new Error(`The AI assistant's preview names '${tool}', which no plugin page lists: update assistantTerminal()`);
  }
  const total = all.length;
  return `<div class="showcase-terminal">
              <div class="terminal-bar">
                <span class="terminal-dot red"></span>
                <span class="terminal-dot yellow"></span>
                <span class="terminal-dot green"></span>
                <span class="terminal-title">costgoblin-mcp</span>
              </div>
              <div class="terminal-body">
                <div class="terminal-prompt">$ <span>mcp list-tools</span></div>
${shown.map(([tool, desc]) => `                <div class="terminal-line"><span class="t-tool">${tool}</span> <span class="t-desc">${desc}</span></div>`).join('\n')}
                <div class="t-more">...and ${total - shown.length} more tools</div>
              </div>
            </div>`;
}

/** What the Baselines card previews until there is a screenshot of it: a
 *  daily cost inside its band, drifting above it at the end. */
function baselineChart() {
  const costs = [470, 455, 480, 462, 490, 474, 458, 485, 468, 476, 460, 488, 472, 466, 481, 470, 463, 492, 478, 469, 484, 520, 575, 610, 640, 655, 668, 672];
  const x = (i) => 120 + (i * 1200) / (costs.length - 1);
  const y = (cost) => 760 - (cost - 300) * 1.4;
  const points = costs.map((cost, i) => `${Math.round(x(i))},${Math.round(y(cost))}`).join(' ');
  const upper = Math.round(y(500));
  const lower = Math.round(y(450));
  return `<svg viewBox="0 0 1440 900" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A baseline chart: a daily cost stays inside its normal band for weeks, then climbs above the upper edge">
              <rect width="1440" height="900" fill="#0a0a0a"/>
              <text x="120" y="130" fill="#e2e8e2" font-family="Outfit, sans-serif" font-size="44" font-weight="600">Amazon RDS, production</text>
              <text x="120" y="182" fill="#8fa08f" font-family="DM Mono, monospace" font-size="26">Over its band: about $5,000 a month above the floor</text>
              <rect x="120" y="${upper}" width="1200" height="${lower - upper}" fill="rgba(16, 185, 129, 0.1)"/>
              <line x1="120" x2="1320" y1="${upper}" y2="${upper}" stroke="#10b981" stroke-width="2" stroke-dasharray="10 8"/>
              <line x1="120" x2="1320" y1="${lower}" y2="${lower}" stroke="#10b981" stroke-width="2" stroke-dasharray="10 8"/>
              <text x="1330" y="${upper + 8}" fill="#758575" font-family="DM Mono, monospace" font-size="22">upper</text>
              <text x="1330" y="${lower + 8}" fill="#758575" font-family="DM Mono, monospace" font-size="22">floor</text>
              <polyline points="${points}" fill="none" stroke="#e2e8e2" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
              <circle cx="${Math.round(x(costs.length - 1))}" cy="${Math.round(y(costs.at(-1)))}" r="11" fill="#d4a843"/>
            </svg>`;
}

/** One item of the grid: a plugin, or a built-in part. */
function gridItems() {
  const plugins = PLUGIN_IDS.map((id) => {
    const plugin = PLUGINS[id];
    const page = PLUGIN_PAGES[id];
    const chips = [];
    if (plugin.alwaysOn !== true && !plugin.defaultOn) chips.push('Off by default');
    let visual;
    if (page.shots[0] !== undefined) visual = { kind: 'shot', shot: page.shots[0] };
    else if (id === 'ai-assistant') visual = { kind: 'html', html: assistantTerminal() };
    else if (id === 'baselines') visual = { kind: 'html', html: baselineChart() };
    else throw new Error(`plugin-pages.mjs has no preview for '${id}': give it a screenshot in plugin-pages-content.mjs`);
    return {
      id,
      label: text(plugin.label),
      headline: page.headline,
      href: pagePath(id),
      anchors: page.anchors,
      chips,
      group: sourceGroup(plugin),
      visual,
      caption: `<strong>${text(plugin.label)}.</strong> ${page.lede} <a href="${pagePath(id)}">Read more</a>`,
    };
  });
  const builtIn = BUILT_IN.map((part) => ({
    id: part.id,
    label: part.label,
    headline: part.headline,
    href: part.href,
    anchors: part.anchors,
    chips: [],
    group: ALWAYS_ON,
    visual: { kind: 'shot', shot: part.shot },
    caption: `<strong>${part.label}.</strong> ${part.blurb} <a href="${part.href}">How to set it up</a>`,
  }));
  // Grouped: always on first, then by the billing sources that feed them.
  const groups = new Map();
  for (const item of [...plugins, ...builtIn]) {
    const group = groups.get(item.group.key) ?? { ...item.group, items: [] };
    group.items.push(item);
    groups.set(item.group.key, group);
  }
  const always = groups.get(ALWAYS_ON.key);
  if (always !== undefined) {
    const at = (item) => (ALWAYS_ON_ORDER.includes(item.id) ? ALWAYS_ON_ORDER.indexOf(item.id) : ALWAYS_ON_ORDER.length);
    always.items.sort((a, b) => at(a) - at(b));
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank);
}

function gridCard(item, active, tone) {
  const anchors = item.anchors.map((anchor) => `<span id="${anchor}" class="pgrid-anchor"></span>`).join('');
  const chips = item.chips.map((chip) => `<span class="pgrid-chip">${chip}</span>`).join('');
  return `          <a class="pgrid-card tone-${tone}${active ? ' is-active' : ''}" href="${item.href}" data-preview="${item.id}">${anchors}
            <span class="pgrid-name">${item.label}</span>
            <span class="pgrid-headline">${item.headline}</span>${chips}
          </a>`;
}

function gridShot(item, active) {
  const visual = item.visual.kind === 'shot'
    ? `<img src="/screenshots/${item.visual.shot.src}" alt="${attr(item.visual.shot.alt)}" width="${item.visual.shot.width}" height="${item.visual.shot.height}" loading="lazy">`
    : item.visual.html;
  return `        <figure class="pgrid-shot${active ? ' is-active' : ''}" data-preview="${item.id}">
          <a class="pgrid-frame" href="${item.href}" tabindex="-1" aria-hidden="true">
            ${visual}
          </a>
          <figcaption>${item.caption}</figcaption>
        </figure>`;
}

/** The grid, as it goes between the markers in docs/index.html. */
export function renderHomeGrid() {
  const groups = gridItems();
  const all = groups.flatMap((group) => group.items);
  const cards = groups.map((group) => `          <div class="pgrid-group-label tone-${group.tone}">${group.label}</div>
${group.items.map((item) => gridCard(item, item === all[0], group.tone)).join('\n')}`);
  return `${GRID_START}
      <!-- Written by scripts/build/site/plugin-pages.mjs: edit that file or
           plugin-pages-content.mjs, then run it, rather than this block. -->
      ${benefitsList(true)}

      <div class="pgrid" data-animate>
        <div class="pgrid-cards">
${cards.join('\n')}
        </div>
        <div class="pgrid-preview">
${all.map((item, i) => gridShot(item, i === 0)).join('\n')}
        </div>
      </div>
      ${GRID_END}`;
}

/** `indexHtml` (docs/index.html) with the grid written between its markers. */
export function homeWithGrid(indexHtml) {
  const start = indexHtml.indexOf(GRID_START);
  const end = indexHtml.indexOf(GRID_END);
  if (start === -1 || end < start) throw new Error('docs/index.html has lost its plugin-grid markers');
  return indexHtml.slice(0, start) + renderHomeGrid() + indexHtml.slice(end + GRID_END.length);
}

/** Every page, keyed by its path under docs/. */
export function renderPluginPages() {
  for (const id of PLUGIN_IDS) {
    if (PLUGIN_PAGES[id] === undefined) throw new Error(`plugin-pages-content.mjs has no page for the plugin '${id}'`);
  }
  for (const id of Object.keys(PLUGIN_PAGES)) {
    if (!PLUGIN_IDS.includes(id)) throw new Error(`plugin-pages-content.mjs has a page for '${id}', which is no plugin`);
  }
  const pages = new Map([['plugins/index.html', renderIndexPage()]]);
  for (const id of PLUGIN_IDS) pages.set(`plugins/${id}/index.html`, renderPluginPage(id));
  return pages;
}

/** Whether this file is the script node was asked to run. Compared as real
 *  paths: Node resolves the symlinks in the module's URL but not in argv[1],
 *  so a checkout reached through a symlink would skip the write. An argv[1]
 *  that names no file (a REPL, `node -`) is not this script, and must not
 *  make importing it throw. */
function isMain() {
  const entry = process.argv[1];
  if (entry === undefined || !existsSync(entry)) return false;
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
}

if (isMain()) {
  const docs = fileURLToPath(new URL('../../../docs/', import.meta.url));
  const rendered = renderPluginPages();
  // Rendered before anything is written, so a page that fails to render (a
  // lost marker in docs/index.html) leaves the site as it was.
  const home = join(docs, 'index.html');
  const homeHtml = homeWithGrid(readFileSync(home, 'utf-8'));
  // docs/plugins holds nothing but these pages (the test checks it), so the
  // page of a plugin that left the manifest goes with it.
  const pluginsDir = join(docs, 'plugins');
  const kept = new Set([...rendered.keys()].map((file) => file.split('/')[1]));
  for (const entry of existsSync(pluginsDir) ? readdirSync(pluginsDir, { withFileTypes: true }) : []) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && !kept.has(entry.name)) rmSync(join(pluginsDir, entry.name), { recursive: true });
  }
  for (const [file, html] of rendered) {
    const target = join(docs, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html);
  }
  writeFileSync(home, homeHtml);
  process.stdout.write(`Wrote ${PLUGIN_IDS.length + 1} plugin pages to docs/plugins/, and the plugin grid of docs/index.html\n`);
}
