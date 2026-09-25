const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');

const goalRoutes = require('./routes/goalRoutes');
const taskRoutes = require('./routes/taskRoutes');
const messageRoutes = require('./routes/messageRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const capacityRoutes = require('./routes/capacityRoutes');
const sessionRoutes = require('./routes/sessionRoutes');
const voiceRoutes = require('./routes/voiceRoutes');
const scheduleRoutes = require('./routes/scheduleRoutes');
const noteRoutes = require('./routes/noteRoutes');
const financeRoutes = require('./routes/financeRoutes');
const newsRoutes = require('./routes/newsRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const errorHandler = require('./middleware/errorHandler');

const app = express();

app.use(cors());
app.use(bodyParser.json());

app.use('/api/goals', goalRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/capacity', capacityRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/schedule', scheduleRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.use(errorHandler);

module.exports = app;
