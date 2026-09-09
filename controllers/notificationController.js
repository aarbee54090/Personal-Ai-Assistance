const Notification = require('../models/Notification');

exports.list = async (req, res, next) => {
  try {
    const { unreadOnly, sessionId } = req.query;
    const filter = {};
    if (unreadOnly === 'true') filter.read = false;
    // System notifications (sessionId: null) show up in every session's
    // feed; session-scoped ones (assistant_reply/clarification) only in
    // their own session.
    if (sessionId) filter.$or = [{ sessionId }, { sessionId: null }];

    const notifications = await Notification.find(filter).sort({ createdAt: -1 }).limit(200);
    res.json(notifications);
  } catch (err) {
    next(err);
  }
};

exports.markRead = async (req, res, next) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { read: true },
      { new: true }
    );
    res.json(notification);
  } catch (err) {
    next(err);
  }
};

exports.markAllRead = async (req, res, next) => {
  try {
    await Notification.updateMany({ read: false }, { $set: { read: true } });
    res.json({ status: 'ok' });
  } catch (err) {
    next(err);
  }
};
