/** How the preload bridges one `CostApi` method onto `ipcRenderer.invoke`:
 *  the channel its main-process handler is registered on, and how many of
 *  the call's arguments to pass on. That is every parameter the method
 *  declares, optional ones included (an omitted one goes across as
 *  `undefined`), and never more: a method handed straight to `onClick` must
 *  not try to clone the click event across the bridge. */
export interface InvokeEntry<N extends number = number> {
  readonly channel: string;
  readonly args: N;
}

/** The entry a method takes: its argument count is the length of its
 *  parameter list with the optional ones made required, so the compiler
 *  checks every `args`. A method that returns no promise (a subscription)
 *  maps to `never` and must be listed as bridge-only. */
type EntryFor<F> = F extends (...args: infer A) => Promise<unknown> ? InvokeEntry<Required<A>['length']> : never;

/** A plugin's channel map: one `InvokeEntry` per method of its slice of
 *  `CostApi`, except the `BridgeOnly` ones the preload writes by hand
 *  (subscriptions, and calls that are more than one invoke). */
export type ChannelMap<Api, BridgeOnly extends keyof Api = never> = {
  readonly [K in Exclude<keyof Api, BridgeOnly>]: EntryFor<Api[K]>;
};

/** The channels a bridge-only method uses. `invokes` are handler channels it
 *  calls, which the test that matches the bridge to the main process's
 *  handlers checks. `events` are the ones main pushes on and it listens to:
 *  no handler registry lists those, so main sends on the same exported
 *  constant the preload listens on. */
export interface BridgeOnlyEntry {
  readonly invokes: readonly string[];
  readonly events: readonly string[];
}

export type BridgeOnlyChannels<Api, BridgeOnly extends keyof Api> = {
  readonly [K in BridgeOnly]: BridgeOnlyEntry;
};
