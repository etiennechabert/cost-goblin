import type { CreateWorkspaceSource, WorkspacesInfo } from '../types/api.js';
import type { ChannelMap } from './channel-map.js';

/** Workspaces: list, create, rename, delete, switch, and the end of setup. */
export interface WorkspacesApi {
  /** Enumerate workspaces and which one is active. */
  getWorkspaces(): Promise<WorkspacesInfo>;
  /** Create a workspace from the given source. `switchTo` relaunches into it
   *  on success (the promise then never settles meaningfully). */
  createWorkspace(name: string, source: CreateWorkspaceSource, switchTo: boolean): Promise<WorkspacesInfo>;
  /** Rename a workspace. Renaming the active one relaunches the app. */
  renameWorkspace(from: string, to: string): Promise<WorkspacesInfo>;
  /** Delete a workspace and ALL its synced data/config. Rejects the active
   *  workspace and the last remaining one. */
  deleteWorkspace(name: string): Promise<WorkspacesInfo>;
  /** Persist the workspace as last-used and relaunch into it. */
  switchWorkspace(name: string): Promise<void>;
  /** Finish the setup wizard: optionally claim a name for the initial
   *  'default' workspace (renamed just before restart), then relaunch with
   *  the post-setup flag. Pass null to keep the current name. */
  completeSetup(workspaceName: string | null): Promise<void>;
}

export const workspacesChannels = {
  getWorkspaces: { channel: 'workspaces:list', args: 0 },
  createWorkspace: { channel: 'workspaces:create', args: 3 },
  renameWorkspace: { channel: 'workspaces:rename', args: 2 },
  deleteWorkspace: { channel: 'workspaces:delete', args: 1 },
  switchWorkspace: { channel: 'workspaces:switch', args: 1 },
  completeSetup: { channel: 'workspaces:complete-setup', args: 1 },
} satisfies ChannelMap<WorkspacesApi>;
