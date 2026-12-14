import { describe, expect, it } from 'vitest';
import { swapProviderCredentialsProfile } from '../main/config-upsert.js';

/** The provider-entry name matching of swapProviderCredentialsProfile,
 *  including entries a hand edit left malformed. */

const awsPayer = { name: 'aws-payer', type: 'aws', credentialsProfile: 'payer', sync: { daily: { bucket: 's3://b/daily/', retentionDays: 365 } } };

describe('swapProviderCredentialsProfile on unnamed or malformed entries', () => {
  it('names a nameless GCP first provider as "" when refusing to give it an AWS profile', () => {
    expect(() => swapProviderCredentialsProfile({ providers: [{ type: 'gcp' }] }, 'billing'))
      .toThrow('Provider "" is a GCP provider');
  });

  it('finds the named provider past malformed entries', () => {
    const result = swapProviderCredentialsProfile({ providers: ['junk', { name: 7 }, awsPayer] }, 'billing-v2', 'aws-payer');

    expect(result['providers']).toEqual(['junk', { name: 7 }, { ...awsPayer, credentialsProfile: 'billing-v2' }]);
  });
});
