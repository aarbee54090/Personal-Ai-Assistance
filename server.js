require('dotenv').config();
const app = require('./app');
const connectDB = require('./config/db');
const env = require('./config/env');
const User = require('./models/User');
const { initScheduler } = require('./jobs');
const { migrateLegacyTasks } = require('./services/tasks/migrateLegacyTasks');

const PORT = process.env.PORT || 3000;

async function start() {
  // Production settings that would leave the API open or break sign-in.
  const problems = env.productionConfigProblems();
  if (problems.length) {
    throw new Error(`Refusing to start in production:\n  - ${problems.join('\n  - ')}`);
  }

  await connectDB();
  if (!(await User.estimatedDocumentCount())) {
    console.warn('No account exists yet, so nobody can sign in. Create it with: node scripts/create-user.js --email you@example.com');
  }
  // Tasks from before daily/weekly tasks existed are converted once; after
  // that this finds nothing to do.
  const { converted } = await migrateLegacyTasks();
  if (converted) console.log(`Converted ${converted} older task(s) to daily/weekly tasks.`);
  initScheduler();

  app.listen(PORT, () => {
    console.log(`Personal AI assistant backend running on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
