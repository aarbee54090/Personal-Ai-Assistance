// Creates the one account, or changes its password. There is no signup page:
// this script is the only way in.
//
// Run from backend/ (uses MONGO_URI from .env -- for production, point
// MONGO_URI at the production database):
//   node scripts/create-user.js --email you@example.com [--name "Your Name"]
//   node scripts/create-user.js --email you@example.com --reset-password
//
// The password is typed at a hidden prompt (run it in PowerShell, cmd or
// Windows Terminal), or read from stdin when piped:
//   node scripts/create-user.js --email you@example.com < password.txt
// It is never taken as a command-line argument, which would leave it in
// shell history and the process list.

require('dotenv').config();
const mongoose = require('mongoose');
const { createInitialUser, resetPassword, MIN_PASSWORD_LENGTH } = require('../services/auth/accounts');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
    };
    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          return resolve(value);
        }
        if (ch === '\u0003') {
          cleanup();
          return reject(new Error('Cancelled.'));
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    }
    stdin.on('data', onData);
  });
}

async function readPipedPassword() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.split(/\r?\n/)[0]; // first line, spaces kept
}

async function readPassword() {
  if (!process.stdin.isTTY) return readPipedPassword();
  console.log(`Password: at least ${MIN_PASSWORD_LENGTH} characters. A long passphrase is best.`);
  const password = await promptHidden('Password: ');
  const again = await promptHidden('Repeat password: ');
  if (password !== again) throw new Error('The passwords do not match.');
  return password;
}

async function main() {
  const email = arg('email');
  if (typeof email !== 'string') {
    throw new Error('Usage: node scripts/create-user.js --email you@example.com [--name "Your Name"] [--reset-password]');
  }
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set (backend/.env).');

  const password = await readPassword();
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.model('User').init(); // unique email index
  console.log(`Database: ${mongoose.connection.name}`);

  if (arg('reset-password')) {
    const { user, signedOut } = await resetPassword({ email, password });
    console.log(`Password changed for ${user.email}. Signed out ${signedOut} session(s).`);
  } else {
    const name = arg('name');
    const user = await createInitialUser({ email, name: typeof name === 'string' ? name : '', password });
    console.log(`Account created: ${user.email}. You can sign in now.`);
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
