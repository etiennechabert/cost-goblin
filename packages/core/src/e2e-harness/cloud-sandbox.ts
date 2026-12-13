/**
 * Cuts the Electron processes the e2e suites spawn off from the cloud
 * credentials of the machine running them.
 *
 * The suites used to launch the app with a bare `...process.env`. In CI that
 * is harmless — the runner holds no cloud credentials, so every availability
 * check fails fast and the app falls back to the local fixture inventory. On a
 * developer machine the same launch picked up the developer's gcloud
 * Application Default Credentials and AWS profiles, and the app issued REAL
 * Cloud Storage / S3 requests for the fixture buckets as that developer. The
 * visible symptom was the GCP provider card stuck on "Checking Cloud
 * Storage..." while a real request ran; the real problem is that a test run
 * can reach a real cloud account at all.
 *
 * `cloudSandboxEnv` builds the launch env instead: it drops every inherited
 * variable a provider's SDK or CLI reads credentials, profiles, projects or
 * endpoints from, then pins each discovery location inside a throwaway sandbox
 * directory that holds no credentials. The rules are each provider type's
 * `sandbox` (`sources/<type>/index.ts`), keyed on the provider type union in
 * `SOURCES`: adding a provider to `ProviderConfig` fails core's type-check
 * there until its SDK's discovery is covered.
 *
 * Scope is AMBIENT discovery — environment variables, the default credential
 * file locations, metadata services. Credentials a config under test names
 * explicitly (a GCP `keyFile`) are used as named; the fixture configs name
 * none, so pointing a launch at a real config means accepting that.
 *
 * Checked against the SDKs and CLIs the app ships (google-auth-library 11,
 * gcp-metadata 9, @google-cloud/storage 8, @aws-sdk credential-provider-node
 * 3, the gcloud CLI):
 *
 * - `GOOGLE_APPLICATION_CREDENTIALS` must be SET, not merely unset. Unset (or
 *   empty), google-auth-library falls through to the well-known ADC file in
 *   `CLOUDSDK_CONFIG` (pinned below, so the sandbox's empty one), and finding
 *   none there is NO_ADC_FOUND, which @google-cloud/storage answers by
 *   retrying anonymously. Pointing it at a missing file makes ADC reject
 *   before that lookup happens. (`CLOUDSDK_CONFIG` also locates the SDK's
 *   `certificate_config.json`, read only for a credential file that asks for
 *   it.)
 *   Trade-off: the app then sees "The file at … does not exist", which it does
 *   not classify as a credential error, instead of the NO_ADC_FOUND a
 *   signed-out user gets. That is deliberate — on NO_ADC_FOUND,
 *   @google-cloud/storage retries the request anonymously, so the run would
 *   still reach storage.googleapis.com. Test the signed-out UX below e2e.
 *   The "Signed in as" panel resolves the same file the same way
 *   (`adcCredentialsLocation`), so under the sandbox it reports "not signed
 *   in" and never makes its account lookup.
 * - `METADATA_SERVER_DETECTION=none` stops gcp-metadata's availability ping to
 *   the GCE metadata server, so a check fails immediately offline.
 * - `CLOUDSDK_CONFIG` moves the gcloud CLI's user config and credential store
 *   (the `gcloud storage rsync` downloads, the wizard's `gcloud projects list`,
 *   the "Signed in as" panel's `gcloud config` reads, google-auth-library's
 *   `gcloud config config-helper` probe). It does not
 *   cover installation-scope properties (`<sdk_root>/properties`) or gcloud's
 *   own GCE metadata fallback, so `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE` points at a
 *   missing file — it outranks every other gcloud credential source,
 *   installation scope and the app's keyFile override included, so any
 *   invocation fails fast — and the remaining gcloud pins keep the CLI off the
 *   metadata server and dl.google.com.
 * - `AWS_CONFIG_FILE` / `AWS_SHARED_CREDENTIALS_FILE` gate every profile-based
 *   AWS provider (SSO, ini, credential_process, `aws login`), in the SDK and in
 *   the aws CLI alike. The SSO token cache path is not configurable, but it is
 *   only reached through a profile in the config file, which does not exist.
 *   `AWS_LOGIN_CACHE_DIRECTORY` is pinned as well, and
 *   `AWS_EC2_METADATA_DISABLED=true` stops the default chain probing the EC2
 *   instance metadata service at its end.
 *
 * Pure: no I/O. The e2e helpers create the directories and own the cleanup.
 *
 * Lives under `packages/core/src` rather than `e2e/` for the same reason as
 * `e2e-coverage/`: `e2e/` is outside every `npm run check` gate, and this is
 * the one piece of the harness whose silent breakage leaks credentials.
 */

import { join } from 'node:path';
import { PROVIDER_TYPES, sourceDefinition } from '../sources/registry.js';

/** Every type's sandbox rule, in registry order. */
const PROVIDERS = PROVIDER_TYPES.map(type => sourceDefinition(type).sandbox);

/** Whether a provider's SDK or CLI reads this variable for credentials,
 *  profiles, projects or endpoints — i.e. whether it must never be inherited. */
export function isCloudEnvVar(name: string): boolean {
  const upper = name.toUpperCase();
  return PROVIDERS.some(provider =>
    provider.prefixes.some(prefix => upper.startsWith(prefix))
    || provider.names.some(exact => upper === exact));
}

/** Every pin, across providers: the only cloud variables a sandboxed launch
 *  carries, and their values. */
export function cloudSandboxPins(sandboxDir: string): Readonly<Record<string, string>> {
  const pins: Record<string, string> = {};
  for (const provider of PROVIDERS) Object.assign(pins, provider.pins((...segments) => join(sandboxDir, ...segments)));
  return pins;
}

/** Directories to create (empty) before a launch: gcloud expects its config
 *  dir to exist. Every other pinned location must stay absent. */
export function cloudSandboxDirs(sandboxDir: string): string[] {
  return PROVIDERS.flatMap(provider => provider.dirs.map(segments => join(sandboxDir, ...segments)));
}

/** `inherited` minus every cloud variable, plus the sandbox pins. Unset
 *  (`undefined`) entries are dropped, so the result is a plain launch env. */
export function cloudSandboxEnv(
  inherited: Readonly<Record<string, string | undefined>>,
  sandboxDir: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value === undefined || isCloudEnvVar(name)) continue;
    env[name] = value;
  }
  return { ...env, ...cloudSandboxPins(sandboxDir) };
}

/** Every way `env` departs from a launch sandboxed into `sandboxDir`: a cloud
 *  variable that is not a pin (inherited, or re-added by a caller), or a pin
 *  that is missing or overridden. Empty means the process can only find the
 *  sandbox's (absent) credentials.
 *
 *  Messages name variables, never their values: they are printed exactly when
 *  the sandbox has regressed, which is when a value is a live secret. */
export function cloudSandboxViolations(
  env: Readonly<Record<string, string | undefined>>,
  sandboxDir: string,
): string[] {
  const pins = cloudSandboxPins(sandboxDir);
  const violations: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !isCloudEnvVar(name) || Object.hasOwn(pins, name)) continue;
    violations.push(`${name} must not reach the app`);
  }
  for (const [name, expected] of Object.entries(pins)) {
    const actual = env[name];
    if (actual !== expected) {
      violations.push(`${name} must be ${JSON.stringify(expected)} (${actual === undefined ? 'unset' : 'overridden'})`);
    }
  }
  return violations;
}

/** Of the sandbox's entries (paths relative to it, either separator), those
 *  holding credentials, as each type's rule recognizes them: anything under
 *  `aws/` — every AWS pin lives there and must stay absent — and any gcloud
 *  credential store, which is where a sign-in completed during a run would
 *  land. */
export function cloudSandboxCredentialStores(entries: readonly string[]): string[] {
  return entries.filter(entry => {
    const segments = entry.split(/[\\/]/);
    return PROVIDERS.some(provider => provider.holdsCredentials(segments));
  });
}
