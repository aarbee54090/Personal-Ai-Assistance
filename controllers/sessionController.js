const Message = require('../models/Message');
const Notification = require('../models/Notification');

// Sessions aren't a separate collection -- they're derived from the
// sessionId already stamped on every Message. Listing them is an
// aggregation: group by sessionId, get first/last message time and count.
exports.list = async (req, res, next) => {
  try {
    const sessions = await Message.aggregate([
      {
        $group: {
          _id: '$sessionId',
          startedAt: { $min: '$createdAt' },
          lastMessageAt: { $max: '$createdAt' },
          messageCount: { $sum: 1 },
          preview: { $first: '$rawText' },
        },
      },
      { $sort: { lastMessageAt: -1 } },
    ]);

    res.json(
      sessions.map((s) => ({
        sessionId: s._id,
        startedAt: s.startedAt,
        lastMessageAt: s.lastMessageAt,
        messageCount: s.messageCount,
        preview: s.preview,
      }))
    );
  } catch (err) {
    next(err);
  }
};

// Deletes every Message and session-scoped Notification for one session.
// System notifications (sessionId: null) are untouched -- they're not
// tied to any single conversation.
exports.deleteSession = async (req, res, next) => {
  try {
    const { sessionId } = req.params;
    await Promise.all([
      Message.deleteMany({ sessionId }),
      Notification.deleteMany({ sessionId }),
    ]);
    res.json({ status: 'deleted', sessionId });
  } catch (err) {
    next(err);
  }
};
