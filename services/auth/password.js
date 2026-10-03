// Password hashing with scrypt (built into Node -- no native module to
// build, no extra package). N=2^15, r=8, p=3 is one of OWASP's recommended
// scrypt settings. The parameters are stored with each hash, so they can be
// raised later without breaking existing passwords.
//
// Stored format: scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>

const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const KEY_BYTES = 64;
const SALT_BYTES = 16;
// scrypt needs 128 * N * r bytes (32 MiB here); Node's default cap is exactly that.
const MAX_MEMORY = 128 * 1024 * 1024;

// The same password typed on different keyboards/OSes can arrive as
// different Unicode sequences; normalize so it always hashes the same.
function normalize(password) {
  return String(password).normalize('NFKC');
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(normalize(password), salt, KEY_BYTES, { ...PARAMS, maxmem: MAX_MEMORY });
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

// false for a wrong password or a malformed stored hash -- never throws on
// either, so a bad record can't turn into a 500 that behaves differently.
async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || 128 * N * r > MAX_MEMORY || p > 16) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (!salt.length || expected.length !== KEY_BYTES) return false;
  let key;
  try {
    key = await scrypt(normalize(password), salt, KEY_BYTES, { N, r, p, maxmem: MAX_MEMORY });
  } catch {
    return false; // e.g. N not a power of two
  }
  return crypto.timingSafeEqual(key, expected);
}

// A real hash of a random password, made once and reused: checking a login
// for an email that doesn't exist costs the same scrypt run as a real one, so
// response time doesn't reveal which emails have an account.
let dummyHash = null;
async function dummyPasswordHash() {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
  return dummyHash;
}

module.exports = { hashPassword, verifyPassword, dummyPasswordHash, PARAMS };
