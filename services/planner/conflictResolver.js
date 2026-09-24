// Pure diff between two block lists (by taskId), so a caller can say
// "I've moved your 11:00 website block" instead of silently replacing the
// whole schedule. Deliberately has no side effects and no DB access --
// rescheduler.js is the orchestrator that calls this.

function keyFor(block) {
  return String(block.taskId);
}

function samePlacement(a, b) {
  return new Date(a.start).getTime() === new Date(b.start).getTime() && new Date(a.end).getTime() === new Date(b.end).getTime();
}

function diffSchedules(previousBlocks, newBlocks) {
  const prevByTask = new Map(previousBlocks.map((b) => [keyFor(b), b]));
  const newByTask = new Map(newBlocks.map((b) => [keyFor(b), b]));

  const moved = [];
  const unchanged = [];
  const droppedFromSchedule = [];
  const newlyScheduled = [];

  for (const [taskId, prevBlock] of prevByTask) {
    const newBlock = newByTask.get(taskId);
    if (!newBlock) {
      droppedFromSchedule.push({ taskId, from: { start: prevBlock.start, end: prevBlock.end } });
    } else if (samePlacement(prevBlock, newBlock)) {
      unchanged.push({ taskId, start: newBlock.start, end: newBlock.end });
    } else {
      moved.push({
        taskId,
        from: { start: prevBlock.start, end: prevBlock.end },
        to: { start: newBlock.start, end: newBlock.end },
      });
    }
  }

  for (const [taskId, newBlock] of newByTask) {
    if (!prevByTask.has(taskId)) {
      newlyScheduled.push({ taskId, to: { start: newBlock.start, end: newBlock.end } });
    }
  }

  return { moved, unchanged, droppedFromSchedule, newlyScheduled };
}

module.exports = { diffSchedules };
