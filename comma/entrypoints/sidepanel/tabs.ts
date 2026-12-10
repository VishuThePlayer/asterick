import { reopen, type AgentTab } from '../../lib/agent-tabs';

export type TabView = AgentTab & { open: boolean; current: boolean };

/** The tab an owner is working in, or else the one it used last. */
export const tabOf = (tabs: TabView[], owner: string) => {
  const own = tabs.filter(tab => tab.runId === owner);
  return own.find(tab => tab.current) ?? own[0];
};

/** Bring the tab to the front (opening it again if it was closed). */
export const showTab = (tab: TabView) => void reopen(tab.key, { focus: true });
