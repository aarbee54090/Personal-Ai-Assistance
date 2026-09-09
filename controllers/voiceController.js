const { transcribeAudio } = require('../services/ai/transcriptionService');

// Text-to-speech runs entirely client-side now (kokoro-js, in the browser)
// -- no server-side /speak endpoint needed. Only transcription (which
// needs a secret Groq API key) has to go through the backend.

exports.transcribe = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No audio file uploaded (field name: audio)' });
    const text = await transcribeAudio(req.file.buffer, req.file.originalname);
    res.json({ text });
  } catch (err) {
    next(err);
  }
};
