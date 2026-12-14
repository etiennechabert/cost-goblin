import { Activity } from 'lucide-react';
import { WhatChanged } from '../../views/what-changed.js';
import type { DigestTarget } from '../../views/what-changed.js';
import type { PageDefinition } from '../page.js';

/** The period to open on, from a clicked notification. `opened` re-keys the
 *  page when a notification names a period while it is already open, so it
 *  moves there. */
export interface DigestPageState {
  readonly target: DigestTarget;
  readonly opened: number;
}

export const digestPage: PageDefinition<'digest', DigestPageState> = {
  id: 'digest',
  plugin: 'digest',
  label: 'Digest',
  description: 'Unusual days and the biggest moves',
  Icon: Activity,
  // New findings wait on the page until it is opened.
  hasNews: (nav) => nav.digestUnseen > 0,
  render: ({ state, onEntityClick, rollupStatus }) => (
    <WhatChanged key={state?.opened ?? 0} target={state?.target} onEntityClick={onEntityClick} rollupStatus={rollupStatus} />
  ),
};
