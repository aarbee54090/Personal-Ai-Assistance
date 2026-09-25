// AI calls behind the GTS features (lead extraction, content plans, SEO).
// Same multi-provider router as chat, and the news pipeline's tolerant JSON
// parser. Unlike news (background, deliberately spaced out) these run when
// the user presses a button, so there's no artificial wait -- the router's
// own key rotation handles rate limits.

const { route } = require('../ai/aiRouter');
const { extractJson } = require('../news/aiJson');
const { httpError } = require('./sanitize');

async function askJson(systemPrompt, userPrompt, label) {
  let reply;
  try {
    reply = await route('text', {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    });
  } catch (err) {
    console.error(`[gts:${label}] AI call failed:`, err.message);
    throw httpError(502, 'The AI service is unavailable right now — try again in a minute.');
  }
  console.log(`[gts:${label}] answered by ${reply.provider}/${reply.model} (${reply.text.length} chars)`);
  try {
    return extractJson(reply.text);
  } catch (err) {
    console.error(`[gts:${label}] unusable AI reply:`, reply.text.slice(0, 500));
    throw httpError(502, "The AI's answer couldn't be read — try again.");
  }
}

// A short factual description of a real product photo, used as input for
// SEO copy and alt text. Optional: null when no vision provider answers.
async function describeImage(imageUrl, productName) {
  try {
    const { provider, model, text } = await route('vision', {
      messages: [
        {
          role: 'user',
          content: `This is a photo of a sportswear product called "${productName}". In 2-3 plain sentences, describe only what is visible: garment type, colours, design elements, any printed text or numbers, and the view (front/back/model shot). No marketing language, no guesses about fabric.`,
        },
      ],
      imageUrl,
    });
    console.log(`[gts:vision] answered by ${provider}/${model}`);
    return text.replace(/\s+/g, ' ').trim().slice(0, 600) || null;
  } catch (err) {
    console.error('[gts:vision] no description:', err.message);
    return null;
  }
}

module.exports = { askJson, describeImage };
