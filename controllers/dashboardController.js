// One-call summary behind a workspace's dashboard page (the GTS Dashboard).
// Read-only: it reports whatever "Plan my day" last produced -- the one
// shared schedule, narrowed to this workspace's blocks -- and never
// recalculates it, same as GET /api/schedule/today. Later steps (leads,
// content, SEO) add their own sections to this response rather than new
// round trips from the page.

const Task = require('../models/Task');
const Goal = require('../models/Goal');
const Capacity = require('../models/Capacity');
const Schedule = require('../models/Schedule');
const { rankTasks, WEIGHT_MAP } = require('../services/priorityEngine');
const { STALE_GOAL_DAYS } = require('../services/patternObserver');
const scheduleService = require('../services/planner/scheduleService');
const { buildGtsSnapshot } = require('../services/gts/snapshot');
const { getProfile } = require('../services/gts/businessContext');
const { todayDateString, shiftDateString, localDateString } = require('../utils/today');
const { normalizeWorkspace, workspaceFilter } = require('../utils/workspace');

const DAY_MS = 24 * 60 * 60 * 1000;

function blockMinutes(blocks) {
  return blocks.reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
}

exports.getDashboard = async (req, res, next) => {
  try {
    const workspace = normalizeWorkspace(req.query.workspace);
    const inWorkspace = workspaceFilter(workspace);
    const today = todayDateString();

    const [schedule, capacity, activeGoals, pendingTasks, recentlyDone] = await Promise.all([
      Schedule.findOne({ date: today }),
      Capacity.findOne({ date: today }),
      Goal.find({ status: 'active' }),
      Task.find({ status: 'pending', ...inWorkspace }),
      // updatedAt stands in for completion time, as it does elsewhere. Eight
      // days is a superset of "this week"; local dates trim it exactly below.
      Task.find({ status: 'done', updatedAt: { $gte: new Date(Date.now() - 8 * DAY_MS) }, ...inWorkspace }),
    ]);

    // Blocks stay in the shared plan's order; a block whose task was deleted
    // since planning has workspace null and drops out here.
    let scheduleSummary = { generatedAt: null, plannedMinutes: 0, blocks: [], unscheduled: [] };
    if (schedule) {
      const withTitles = await scheduleService.withTaskTitles(schedule);
      scheduleSummary = {
        generatedAt: withTitles.generatedAt,
        plannedMinutes: blockMinutes(withTitles.blocks), // every workspace -- the day's total
        blocks: withTitles.blocks.filter((b) => b.workspace === workspace),
        unscheduled: withTitles.unscheduled.filter((u) => u.workspace === workspace),
      };
    }

    // Same score the planner ranks by. Fixed commitments are appointments,
    // not work to prioritize -- the planner splits them out the same way.
    // All active goals feed the weights, since a task may link across.
    const goalsById = new Map(activeGoals.map((g) => [String(g._id), g]));
    const flexible = pendingTasks.filter((t) => !(t.fixedStart && t.fixedEnd));
    const pending = rankTasks(flexible, goalsById, null).map((r) => ({ task: r.task, score: r.score }));

    const weekStart = shiftDateString(today, -6);
    const doneDates = recentlyDone.map((t) => localDateString(t.updatedAt));
    const completed = {
      today: doneDates.filter((d) => d === today).length,
      week: doneDates.filter((d) => d >= weekStart).length,
    };

    // Progress counts every task linked to the goal, whichever workspace the
    // task itself sits in.
    const goals = activeGoals
      .filter((g) => g.workspace === workspace)
      .sort((a, b) => WEIGHT_MAP[b.weight] - WEIGHT_MAP[a.weight]);
    const goalTasks = await Task.find(
      { goalId: { $in: goals.map((g) => g._id) }, status: { $ne: 'template' } },
      'goalId status'
    );
    const staleBefore = Date.now() - STALE_GOAL_DAYS * DAY_MS;
    const goalSummaries = goals.map((goal) => {
      const linked = goalTasks.filter((t) => String(t.goalId) === String(goal._id));
      return {
        goal,
        total: linked.length,
        done: linked.filter((t) => t.status === 'done').length,
        stale: new Date(goal.lastTouchedAt).getTime() < staleBefore,
      };
    });

    const payload = {
      workspace,
      date: today,
      capacityHours: capacity ? capacity.hours : null,
      schedule: scheduleSummary,
      pending,
      completed,
      goals: goalSummaries,
    };
    // GTS also gets its business sections: sales pipeline + funnel, content
    // pipeline, product SEO, and whether the business profile is filled in.
    if (workspace === 'gts') {
      const [snapshot, profile] = await Promise.all([buildGtsSnapshot(), getProfile()]);
      Object.assign(payload, snapshot, { profileSaved: profile.saved, currency: profile.currency });
    }
    res.json(payload);
  } catch (err) {
    next(err);
  }
};
