import { describe, expect, it } from 'vitest';
import { SeveralSourcesError, soleSource, workspaceSource } from '../config/workspace-source.js';
import { asBucketPath, asProviderName } from '../types/branded.js';
import type { ProviderConfig } from '../types/config.js';

function aws(name: string): ProviderConfig {
  return {
    name: asProviderName(name),
    type: 'aws',
    credentialsProfile: 'default',
    sync: { daily: { bucket: asBucketPath('s3://bucket/daily/'), retentionDays: 365 }, intervalMinutes: 60 },
  };
}

describe('workspaceSource', () => {
  it('tells no source, one source and several apart', () => {
    const only = aws('aws-main');
    expect(workspaceSource([])).toEqual({ kind: 'none' });
    expect(workspaceSource([only])).toEqual({ kind: 'one', provider: only });
    expect(workspaceSource([only, aws('aws-other')])).toEqual({ kind: 'several', names: ['aws-main', 'aws-other'] });
  });

  it('gives the sole source, and none for a workspace that lists several', () => {
    const only = aws('aws-main');
    expect(soleSource([only])).toBe(only);
    expect(soleSource([])).toBeNull();
    expect(soleSource([only, aws('aws-other')])).toBeNull();
  });
});

describe('SeveralSourcesError', () => {
  it('names the sources and says how to recreate the workspace', () => {
    const error = new SeveralSourcesError(['aws-main', 'gcp-main']);
    expect(error.name).toBe('SeveralSourcesError');
    expect(error.names).toEqual(['aws-main', 'gcp-main']);
    expect(error.message).toBe(
      'This workspace reads 2 billing sources (aws-main, gcp-main), and a workspace now reads one. Recreate it as one workspace per source: in Settings → Data & Sync, use Add Source for each of them, then delete this workspace.',
    );
  });
});
