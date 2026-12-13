import type { InvokeEntry } from '@costgoblin/core/api';

/** A bridged method, as the preload builds it from a channel map entry. The
 *  `never` result makes it assignable to the method it stands for, whatever
 *  that resolves to: the IPC boundary is as unchecked as it always was, and
 *  the map's `satisfies ChannelMap<…>` is what checks each entry against its
 *  method. */
export type BridgedMethod = (...args: unknown[]) => Promise<never>;

/** How the preload calls the main process: its `invoke`, which counts the
 *  call as in flight and times it. */
export type Invoke = (channel: string, ...args: unknown[]) => Promise<never>;

/** One method: invoke its channel with exactly `entry.args` arguments, the
 *  ones the caller left out as `undefined` (as a hand-written bridge passing
 *  each declared parameter did), and none past them. */
function bridgedMethod(invoke: Invoke, entry: InvokeEntry): BridgedMethod {
  return (...args: unknown[]) => invoke(entry.channel, ...Array.from({ length: entry.args }, (_, i) => args[i]));
}

/** True when `methods` holds every key of `map`: what lets `bridge` return
 *  its methods keyed by the map's own keys without a cast. */
function coversKeys<K extends string, V>(
  methods: Readonly<Record<string, V>>,
  map: Readonly<Record<K, unknown>>,
): methods is Readonly<Record<string, V>> & Readonly<Record<K, V>> {
  return Object.keys(map).every(key => Object.hasOwn(methods, key));
}

/** The methods a channel map describes, each one an `invoke` of its channel. */
export function bridge<K extends string>(invoke: Invoke, map: Readonly<Record<K, InvokeEntry>>): Readonly<Record<K, BridgedMethod>> {
  const methods: Record<string, BridgedMethod> = {};
  for (const [name, entry] of Object.entries<InvokeEntry>(map)) methods[name] = bridgedMethod(invoke, entry);
  if (!coversKeys(methods, map)) throw new Error('A channel map method was not bridged');
  return methods;
}
