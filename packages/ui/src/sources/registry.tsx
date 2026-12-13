import type { ProviderConfig, ProviderConfigOf, ProviderType } from '@costgoblin/core/browser';

/** The UI half of one provider type: what the views show of a provider that
 *  differs by its type. The pure half is the core definition (`SOURCES`),
 *  the I/O half the desktop one. The setup wizard's steps per type are
 *  `views/setup-aws.tsx`, `views/setup-gcp.tsx` and
 *  `views/setup-focus-folder.tsx`. */
export interface UiSourceDefinition<K extends ProviderType> {
  readonly type: K;
  /** What a provider's first inventory says while it loads. */
  readonly inventoryLoadingLabel: string;
  /** What the provider reads with, shown beside its name on Data & Sync. */
  credentialsChip(provider: ProviderConfigOf<K>): React.JSX.Element;
}

type UiSourceRegistry = { readonly [K in ProviderType]: UiSourceDefinition<K> };

const CHIP = 'text-xs text-text-muted font-mono';

/** Every provider type's UI half. A new member of `ProviderType` fails to
 *  compile here, and only here in the UI package, until its entry exists. */
export const UI_SOURCES: UiSourceRegistry = {
  aws: {
    type: 'aws',
    inventoryLoadingLabel: 'Checking S3 for available data...',
    credentialsChip: provider => <span className={CHIP} title="AWS credentials profile">{provider.credentialsProfile}</span>,
  },
  gcp: {
    type: 'gcp',
    inventoryLoadingLabel: 'Checking Cloud Storage for available data...',
    credentialsChip: provider => (
      <span className={CHIP} title="GCP credentials">
        {provider.keyFile === undefined ? 'application default credentials' : 'service account key'}
      </span>
    ),
  },
  focus: {
    type: 'focus',
    inventoryLoadingLabel: 'Reading the folder for available data...',
    credentialsChip: () => <span className={CHIP} title="Read from a folder on this computer: no cloud credentials">folder on this computer</span>,
  },
};

function credentialsChipOf<K extends ProviderType>(type: K, provider: ProviderConfigOf<K>): React.JSX.Element {
  return UI_SOURCES[type].credentialsChip(provider);
}

/** What the provider reads with, beside its name: an AWS profile, how a GCP
 *  provider finds its credentials, or that a folder needs none. */
export function CredentialsChip({ provider }: Readonly<{ provider: ProviderConfig }>): React.JSX.Element {
  return credentialsChipOf(provider.type, provider);
}
