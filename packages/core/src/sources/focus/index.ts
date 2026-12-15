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
  // None. Commitments reads AWS savings plan and reservation lines only, so a
  // folder of any vendor's files doesn't offer it, even one whose files carry
  // `CommitmentDiscount*` columns (an Azure export): each vendor's commitments
  // follow their own rules. No recommendations export either.
  capabilities: new Set<Capability>(),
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
