import { describe, expect, it } from 'vitest';
import { PROVIDER_TYPES, SOURCES } from '@costgoblin/core';
import type { ProviderAuth } from '@costgoblin/core';
import { DESKTOP_SOURCES, desktopSource, desktopSourceNamed, desktopSourceOfAuth } from '../main/sources/registry.js';

/** One auth of each kind, as `providerAuth` builds them. */
const AUTHS: readonly ProviderAuth[] = [
  { kind: 'aws-profile', profile: 'default' },
  { kind: 'gcp' },
  { kind: 'focus-folder' },
];

describe('DESKTOP_SOURCES', () => {
  it('has the core registry\'s types, each keyed on its own', () => {
    expect(Object.keys(DESKTOP_SOURCES)).toEqual(Object.keys(SOURCES));
    for (const type of PROVIDER_TYPES) expect(desktopSource(type).type).toBe(type);
  });

  it('finds the desktop half of the type each auth kind belongs to', () => {
    expect(AUTHS.map(auth => desktopSourceOfAuth(auth).type)).toEqual(['aws', 'gcp', 'focus']);
  });

  it('refuses a type that arrives as loose data and names no source', () => {
    expect(desktopSourceNamed('gcp')?.type).toBe('gcp');
    expect(desktopSourceNamed('azure')).toBeUndefined();
    expect(desktopSourceNamed('constructor')).toBeUndefined();
  });

  it('leaves every failure of a local folder as it is', () => {
    const err = new Error('ExpiredToken: the folder /Users/me/exports could not be read');
    expect(desktopSource('focus').friendlyError(err, { kind: 'focus-folder' })).toBe(err);
  });
});
