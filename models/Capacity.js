const mongoose = require('mongoose');

// One capacity entry per day, set from the frontend ("I have 3 hours today").
// Read by the priority engine to filter today's ranked task list.
const capacitySchema = new mongoose.Schema(
  {
    date: { type: String, required: true, unique: true }, // 'YYYY-MM-DD'
    hours: { type: Number, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Capacity', capacitySchema);
