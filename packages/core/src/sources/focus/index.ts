import type { Capability, SourceDefinition } from '../definition.js';
import { specCasedPricingCategory } from '../projection-sql.js';
import { validateFocusProvider } from './config.js';

/** A folder on this computer holding FOCUS 1.2 files from any vendor, read
 *  as the user with no credential. */
export const focusSource = {
  type: 'focus',
  validate: validateFocusProvider,
  projection: {
    revision: 0,
    optionalColumns: [],
    // FOCUS defines no exchange-rate column, and a folder's files can be any
    // vendor's: its amounts stay as billed.
    usdRateColumn: null,
    // Any vendor's files: the rewrite's rules are read off AWS's sentences,
    // and would cut into a description written another way.
    rewritesChargeDescription: false,
    columnExprs: prefix => ({
      region: `COALESCE(${prefix}RegionId, '')`,
      // Any vendor's files: none is known to write FOCUS's casing, and
      // reading it case-insensitively costs a vendor that does nothing.
      pricingCategory: specCasedPricingCategory(prefix),
    }),
  },
  // Any vendor's files, so only the two AWS columns the rewrite has no
  // source for: it fills x_ServiceCode with the service name and leaves
  // x_Operation NULL unless the files carry one.
  absentDimensions: new Set(['service_code', 'operation']),
  // `CommitmentDiscount*` are FOCUS columns a vendor (an Azure export) writes
  // and the canonicalizer keeps. Where the files carry no `x_Operation`, the
  // coverage split matches usage on service and pricing unit alone. No
  // recommendations export.
  capabilities: new Set<Capability>(['commitmentLines']),
  // No SDK, no CLI, no credential lookup to block.
  sandbox: { prefixes: [], names: [], pins: () => ({}), dirs: [], holdsCredentials: () => false },
  bundle: {
    credentialYaml: () => ({}),
    toShared: p => ({ name: p.name, type: 'focus', sync: p.sync }),
    // The bundle's folder is a path on the sender's computer. A provider of
    // the same name already here keeps its own folder and window; one that is
    // new arrives with the sender's path, for the receiver to point at their
    // copy of the files.
    fromShared: (p, { existing }) => {
      const local = existing.find(e => e.type === 'focus' && e.name === p.name);
      return local?.type === 'focus' ? local : { name: p.name, type: 'focus', sync: p.sync };
    },
  },
  // One tier, and its "bucket" is the folder: rows of any grain are read
  // into `raw/daily-*`.
  tierBucket: (provider, tier) => {
    if (tier !== 'daily') {
      throw new Error(`Provider "${provider.name}" is a folder of FOCUS files, which has a daily tier only`);
    }
    return provider.sync.daily.bucket;
  },
  auth: () => ({ kind: 'focus-folder' }),
  authKind: 'focus-folder',
} satisfies SourceDefinition<'focus'>;
