import { app as electronApp } from 'electron';
import {
  buildConfigBundle,
  bundleConfigWithProfile,
  bundleSectionIds,
  loadConfig,
  costGoblinConfigToYaml,
  costScopeToYaml,
  dimensionsConfigToYaml,
  orgTreeToYaml,
  parseConfigBundle,
  SeveralSourcesError,
  viewsConfigToYaml,
  workspaceSource,
} from '@costgoblin/core';
import type { BundleSectionId, ConfigBundle, ConfigBundleSections, ProviderConfig } from '@costgoblin/core';
import { optionalSection, type BrokenSection } from './bundle-sections.js';
import type { AppContext } from './context.js';
import { replaceFile } from '../atomic-file.js';

/** The five YAML config file paths of one workspace. `IpcContext` satisfies
 *  this structurally for the active workspace; workspace creation builds one
 *  for the target workspace's config dir. */
export interface ConfigFilePaths {
  readonly configPath: string;
  readonly dimensionsPath: string;
  readonly orgTreePath: string;
  readonly viewsPath: string;
  readonly costScopePath: string;
}

/** Assemble a bundle from the org config on disk. Config and dimensions are
 *  mandatory; the other sections are left out when their file doesn't exist.
 *  An org tree or cost scope that exists but doesn't load fails the bundle,
 *  naming the file (BrokenSectionError): both change the numbers the
 *  receiver sees, so a bundle never goes out silently without them. A broken
 *  views.yaml only costs dashboards, so `brokenViews` decides: `fail` for an
 *  export or publish the user asked for, `skip` (and log) for the LAN data
 *  share, which shouldn't stop serving data over it. A workspace that lists
 *  several sources fails it with SeveralSourcesError: every import refuses
 *  such a bundle, and a publish would replace a working one in the bucket. */
export async function buildCurrentBundle(app: AppContext, options: { readonly brokenViews: BrokenSection }): Promise<ConfigBundle> {
  const config = await app.getConfig();
  const source = workspaceSource(config.providers);
  if (source.kind === 'several') throw new SeveralSourcesError(source.names);
  const dimensions = await app.getDimensions();
  const orgTree = await optionalSection(app.ctx.orgTreePath, app.getOrgTreeConfig, 'fail');
  const costScope = await optionalSection(app.ctx.costScopePath, app.getCostScope, 'fail');
  const views = await optionalSection(app.ctx.viewsPath, app.getViews, options.brokenViews);
  return buildConfigBundle({ config, dimensions, orgTree, costScope, views, appVersion: electronApp.getVersion() });
}

/** Copy whichever org config files exist into config/backups/<timestamp>/ so
 *  an import is always one folder-copy away from being undone. */
export async function backupExistingConfig(ctx: ConfigFilePaths): Promise<string | null> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const configDir = path.dirname(ctx.configPath);
  const candidates = [ctx.configPath, ctx.dimensionsPath, ctx.orgTreePath, ctx.costScopePath, ctx.viewsPath];
  const existing: string[] = [];
  for (const file of candidates) {
    try {
      await fs.access(file);
      existing.push(file);
    } catch {
      // not present — nothing to back up
    }
  }
  if (existing.length === 0) return null;
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const backupDir = path.join(configDir, 'backups', stamp);
  await fs.mkdir(backupDir, { recursive: true });
  for (const file of existing) {
    await fs.copyFile(file, path.join(backupDir, path.basename(file)));
  }
  return backupDir;
}

export interface AppliedBundle {
  readonly sections: ConfigBundleSections;
  readonly sectionIds: readonly BundleSectionId[];
  readonly backupDir: string | null;
}

/** Re-parse + re-validate a bundle (never trust an earlier preview) and write
 *  its sections to the config directory, backing up existing files first. The
 *  chosen AWS profile is injected into every provider. Does NOT clear caches —
 *  the caller decides when. */
/** The providers currently on disk, or none when there is no config yet (a
 *  first-run import). Never throws: a config too broken to parse must not
 *  block the import that is probably meant to replace it. */
async function readExistingProviders(ctx: ConfigFilePaths): Promise<readonly ProviderConfig[]> {
  return loadConfig(ctx.configPath).then(c => c.providers).catch(() => []);
}

export async function applyBundleSectionsToDisk(ctx: ConfigFilePaths, content: string, profile: string): Promise<AppliedBundle> {
  const parsed = parseConfigBundle(content);
  const { sections } = parsed.bundle;

  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { stringify } = await import('yaml');
  await fs.mkdir(path.dirname(ctx.configPath), { recursive: true });
  const backupDir = await backupExistingConfig(ctx);

  // Read the current providers first: applying a bundle rewrites
  // costgoblin.yaml, and a bundle carries no credentials, so a GCP provider's
  // keyFile / impersonateServiceAccount have to be carried across by name.
  const existingProviders = await readExistingProviders(ctx);
  const config = bundleConfigWithProfile(sections.config, profile, existingProviders);
  await replaceFile(ctx.configPath, stringify(costGoblinConfigToYaml(config)), { inPlaceFallback: false });
  await replaceFile(ctx.dimensionsPath, stringify(dimensionsConfigToYaml(sections.dimensions)), { inPlaceFallback: false });
  if (sections.orgTree !== undefined) {
    await replaceFile(ctx.orgTreePath, stringify(orgTreeToYaml(sections.orgTree)), { inPlaceFallback: false });
  }
  if (sections.costScope !== undefined) {
    await replaceFile(ctx.costScopePath, stringify(costScopeToYaml(sections.costScope)), { inPlaceFallback: false });
  }
  if (sections.views !== undefined) {
    await replaceFile(ctx.viewsPath, stringify(viewsConfigToYaml(sections.views)), { inPlaceFallback: false });
  }

  return { sections, sectionIds: bundleSectionIds(sections), backupDir };
}
