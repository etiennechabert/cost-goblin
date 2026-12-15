import { describe, expect, it } from 'vitest';
import { AWS_ONLY_COMMITMENTS_NOTE, COMMITMENTS_REQUIREMENT, GCP_COMMITMENTS_NOTE } from '../commitments/requirement.js';
import { SAVINGS_REQUIREMENT } from '../savings/requirement.js';
import { partlyMetRequirement, SOURCE_CAPABILITIES, unmetRequirement, workspaceCapabilities, type Requirement } from '../sources/capabilities.js';

describe('SOURCE_CAPABILITIES', () => {
  it('gives AWS commitment lines and the Cost Optimization Hub export', () => {
    expect([...SOURCE_CAPABILITIES.aws].sort()).toEqual(['commitmentLines', 'recommendationsExport']);
  });

  it('gives Google Cloud neither: its committed use discounts are credits', () => {
    expect([...SOURCE_CAPABILITIES.gcp]).toEqual([]);
  });

  it('gives a FOCUS folder neither: commitments are read from AWS lines only', () => {
    expect([...SOURCE_CAPABILITIES.focus]).toEqual([]);
  });
});

describe('workspaceCapabilities', () => {
  it('is the source\'s own capabilities for a workspace with one source', () => {
    const ws = workspaceCapabilities(['gcp']);
    expect(ws.sources).toEqual(['gcp']);
    expect([...ws.provided]).toEqual([]);
  });

  it('is the union for a legacy workspace that mixes sources, each source once', () => {
    const ws = workspaceCapabilities(['aws', 'gcp', 'aws']);
    expect(ws.sources).toEqual(['aws', 'gcp']);
    expect([...ws.provided].sort()).toEqual(['commitmentLines', 'recommendationsExport']);
  });

  it('provides nothing for a workspace with no source', () => {
    expect([...workspaceCapabilities([]).provided]).toEqual([]);
  });
});

describe('unmetRequirement', () => {
  it('is met with no requirement', () => {
    expect(unmetRequirement(undefined, workspaceCapabilities(['gcp']))).toBeNull();
  });

  it('is met when every capability is provided, by one source of a mixed workspace too', () => {
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['aws']))).toBeNull();
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['gcp', 'aws']))).toBeNull();
    expect(unmetRequirement(SAVINGS_REQUIREMENT, workspaceCapabilities(['aws']))).toBeNull();
  });

  it('gives Google Cloud\'s own sentence for commitments', () => {
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['gcp']))).toBe(GCP_COMMITMENTS_NOTE);
  });

  it('gives the plugin\'s reason when a capability is missing', () => {
    expect(unmetRequirement(SAVINGS_REQUIREMENT, workspaceCapabilities(['focus']))).toMatch(/Cost Optimization Hub/);
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['focus']))).toBe(AWS_ONLY_COMMITMENTS_NOTE);
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities([]))).toBe(AWS_ONLY_COMMITMENTS_NOTE);
  });

  it('gives both sentences for commitments to a legacy workspace mixing Google Cloud with a FOCUS folder', () => {
    expect(unmetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['gcp', 'focus']))).toBe(`${GCP_COMMITMENTS_NOTE} ${AWS_ONLY_COMMITMENTS_NOTE}`);
    expect(partlyMetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['aws', 'focus', 'gcp']))).toBe(`${GCP_COMMITMENTS_NOTE} ${AWS_ONLY_COMMITMENTS_NOTE}`);
  });
});

describe('a requirement of several capabilities', () => {
  const both: Requirement = { capabilities: ['commitmentLines', 'recommendationsExport'], reason: () => 'needs both' };

  it('is met only by a source that provides them all, not by two that split them', () => {
    expect(unmetRequirement(both, workspaceCapabilities(['aws']))).toBeNull();
    expect(unmetRequirement(both, workspaceCapabilities(['focus', 'gcp']))).toBe('needs both');
    expect(partlyMetRequirement(both, workspaceCapabilities(['aws', 'focus']))).toBe('needs both');
  });
});

describe('partlyMetRequirement', () => {
  it('gives the reason for the sources that lack it when another source provides it', () => {
    expect(partlyMetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['aws', 'gcp']))).toBe(GCP_COMMITMENTS_NOTE);
  });

  it('gives the AWS-only reason for a FOCUS folder beside an AWS source', () => {
    expect(partlyMetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['aws', 'focus']))).toBe(AWS_ONLY_COMMITMENTS_NOTE);
  });

  it('is null when every source provides it', () => {
    expect(partlyMetRequirement(SAVINGS_REQUIREMENT, workspaceCapabilities(['aws']))).toBeNull();
  });

  it('is null when no source provides it, which unmetRequirement reports', () => {
    expect(partlyMetRequirement(COMMITMENTS_REQUIREMENT, workspaceCapabilities(['gcp']))).toBeNull();
  });
});
