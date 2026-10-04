const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');

const taskRoutes = require('./routes/taskRoutes');
const timeLogRoutes = require('./routes/timeLogRoutes');
const messageRoutes = require('./routes/messageRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const sessionRoutes = require('./routes/sessionRoutes');
const voiceRoutes = require('./routes/voiceRoutes');
const noteRoutes = require('./routes/noteRoutes');
const financeRoutes = require('./routes/financeRoutes');
const newsRoutes = require('./routes/newsRoutes');
const leadRoutes = require('./routes/leadRoutes');
const contentRoutes = require('./routes/contentRoutes');
const businessRoutes = require('./routes/businessRoutes');
const aiRoutes = require('./routes/aiRoutes');
const authRoutes = require('./routes/authRoutes');
const errorHandler = require('./middleware/errorHandler');
const { requireAuth } = require('./middleware/auth');
const { corsOptions, originCheck, noStore } = require('./middleware/security');
const env = require('./config/env');

const app = express();

if (env.trustProxy) app.set('trust proxy', env.trustProxy);
app.disable('x-powered-by');

app.use(cors(corsOptions));
app.use(originCheck);
app.use('/api', noStore);

// Public: sign in / sign out. Everything else under /api needs a session --
// checked before any large body is parsed. See docs/phase-1a-auth.md.
app.use('/api/auth', authRoutes);
app.use('/api', requireAuth);

// Lead research posts pasted search results / directory pages, which can
// be well past body-parser's 100 KB default.
app.use(bodyParser.json({ limit: '1mb' }));

app.use('/api/tasks', taskRoutes);
app.use('/api/time-logs', timeLogRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/business', businessRoutes);
app.use('/api/ai', aiRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.use(errorHandler);

module.exports = app;
