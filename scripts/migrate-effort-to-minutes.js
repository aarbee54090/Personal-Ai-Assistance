// One-time backfill: old `effort` (hours, per aiEstimationService's original
// prompt and priorityEngine's Capacity.hours comparison) -> `effortMinutes`.
// Leaves the old `effort` field in place on each document -- it's unused by
// the app now but kept for audit/rollback rather than deleted outright.
//
// Run from backend/: node scripts/migrate-effort-to-minutes.js [--dry-run]

require('dotenv').config();
const mongoose = require('mongoose');

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const tasks = mongoose.connection.db.collection('tasks');

  const candidates = await tasks
    .find({ effort: { $exists: true, $ne: null }, effortMinutes: { $in: [null, undefined] } })
    .toArray();

  console.log(`${DRY_RUN ? '[dry run] ' : ''}${candidates.length} task(s) to backfill`);

  for (const t of candidates) {
    const effortMinutes = Math.round(t.effort * 60);
    console.log(`  ${t.title}: effort=${t.effort} -> effortMinutes=${effortMinutes}`);
    if (!DRY_RUN) {
      await tasks.updateOne({ _id: t._id }, { $set: { effortMinutes } });
    }
  }

  console.log(DRY_RUN ? 'Dry run complete, no writes made.' : 'Backfill complete.');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
