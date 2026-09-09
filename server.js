require('dotenv').config();
const app = require('./app');
const connectDB = require('./config/db');
const { initScheduler } = require('./jobs');

const PORT = process.env.PORT || 3000;

async function start() {
  await connectDB();
  initScheduler();

  app.listen(PORT, () => {
    console.log(`Personal AI assistant backend running on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
