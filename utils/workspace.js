// Personal vs GTS (the business). A workspace scopes what you see and what
// the assistant is given as context -- it is NOT a scheduling boundary: the
// planner deliberately ignores it, so tasks from both workspaces compete for
// the same day's capacity in one schedule.

const WORKSPACES = ['personal', 'gts'];
const DEFAULT_WORKSPACE = 'personal';
const WORKSPACE_LABELS = { personal: 'Personal', gts: 'GTS' };

function normalizeWorkspace(value) {
  const ws = String(value || '').trim().toLowerCase();
  return WORKSPACES.includes(ws) ? ws : DEFAULT_WORKSPACE;
}

// Tasks/goals created before workspaces existed have no `workspace` field at
// all. `null` inside $in also matches a missing field, so those records count
// as personal without needing a migration.
function workspaceFilter(workspace) {
  const ws = normalizeWorkspace(workspace);
  return ws === DEFAULT_WORKSPACE ? { workspace: { $in: [DEFAULT_WORKSPACE, null] } } : { workspace: ws };
}

module.exports = { WORKSPACES, DEFAULT_WORKSPACE, WORKSPACE_LABELS, normalizeWorkspace, workspaceFilter };
