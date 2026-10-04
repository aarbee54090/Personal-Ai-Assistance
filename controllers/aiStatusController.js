const statusService = require('../services/ai/statusService');

// Providers, keys (masked), models, limits and what's working -- see
// services/ai/statusService.js.
exports.getStatus = (req, res) => {
  res.json(statusService.getStatus());
};

// Asks every provider about every key; returns the refreshed status.
exports.checkKeys = async (req, res, next) => {
  try {
    res.json(await statusService.checkKeys());
  } catch (err) {
    next(err);
  }
};

// { provider, type, model }: one tiny prompt to that model.
exports.testModel = async (req, res, next) => {
  try {
    const { provider, type = 'text', model } = req.body || {};
    res.json(await statusService.testModel(String(provider || ''), String(type), String(model || '')));
  } catch (err) {
    next(err);
  }
};

// One tiny prompt through the normal fallback chain.
exports.testChain = async (req, res, next) => {
  try {
    res.json(await statusService.testChain());
  } catch (err) {
    next(err);
  }
};
