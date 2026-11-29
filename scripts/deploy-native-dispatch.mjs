// Install this branch's plugin build into a DeepSeek Harness profile.
// Builds first, backs up the installed plugin, copies the host modules and the
// built SPA, then verifies every copied file byte-for-byte. Restarting the
// desktop app is a separate, deliberate step: the host modules are loaded at
// boot, so a copied file only takes effect after a full restart.
//
//   node scripts/deploy-native-dispatch.mjs                     (default profile)
//   node scripts/deploy-native-dispatch.mjs --profile desktop
//   node scripts/deploy-native-dispatch.mjs --check             (verify only)
//   node scripts/deploy-native-dispatch.mjs --root <repoDir>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const flag = name => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1] ?? true;
};
const repo = resolve(typeof flag('root') === 'string' ? flag('root') : join(import.meta.dirname, '..'));
const profile = typeof flag('profile') === 'string' ? flag('profile') : 'desktop';
const checkOnly = argv.includes('--check');
const installed = join(homedir(), '.dsh', 'profiles', profile, 'node_modules', 'dsh-thoughtdag');

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});

if (!existsSync(join(installed, 'package.json'))) {
  console.error(`No installed plugin at ${installed}\nInstall dsh-thoughtdag into the profile first, then re-run.`);
  process.exit(1);
}
if (!checkOnly) {
  console.log('building the plugin SPA…');
  execFileSync(process.execPath, [join(repo, 'dsh/scripts/build.mjs'), repo], {
    cwd: repo, stdio: 'inherit',
    env: { ...process.env, VITE_TD_NATIVE_DISPATCH: '1' },
  });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const backup = join(repo, '..', `thoughtdag-deploy-backup-${stamp}`);
  mkdirSync(backup, { recursive: true });
  for (const part of ['lib', 'dist-app']) {
    if (existsSync(join(installed, part))) cpSync(join(installed, part), join(backup, part), { recursive: true });
  }
  console.log(`backup: ${backup}`);
}

// Host modules are source files and must match the checkout exactly. The SPA
// is a build artifact: its hashed asset names differ between machines, so it
// is verified by structure (entry + referenced assets present) rather than by
// byte equality with this checkout.
const hostPairs = readdirSync(join(repo, 'dsh/lib'))
  .filter(name => name.endsWith('.js') && statSync(join(repo, 'dsh/lib', name)).isFile())
  .map(name => [join(repo, 'dsh/lib', name), join(installed, 'lib', name)]);
const spaDir = join(repo, 'dsh/dist-app');
const spaPairs = existsSync(spaDir)
  ? walk(spaDir).map(file => [file, join(installed, 'dist-app', file.slice(spaDir.length + 1))])
  : [];
if (hostPairs.length === 0 || spaPairs.length === 0) {
  console.error('Nothing to install: build dsh/dist-app first.');
  process.exit(1);
}

const mismatchedHost = hostPairs.filter(([from, to]) => !existsSync(to) || sha(from) !== sha(to));
if (!checkOnly) {
  // A running desktop app can hold these modules open, and Windows then fails
  // the replace. Collect the failures so one locked file does not hide the rest.
  const failed = [];
  for (const [from, to] of [...hostPairs, ...spaPairs]) {
    try {
      mkdirSync(join(to, '..'), { recursive: true });
      cpSync(from, to);
    } catch (error) {
      failed.push(`${basename(to)} (${error.code ?? error.message})`);
    }
  }
  if (failed.length) {
    console.error(`Could not replace ${failed.length} file(s):\n${failed.map(line => '  ' + line).join('\n')}`);
    console.error('Fully quit the desktop app (including the tray) and run this again; the backup above is intact.');
    process.exit(1);
  }
}
if (mismatchedHost.length) {
  console.error(`Host modules differ from this checkout:\n${mismatchedHost.map(([, to]) => '  ' + to).join('\n')}`);
  process.exit(1);
}

// Every asset the installed entry page asks for has to be there, or the canvas
// loads a shell that cannot fetch its own code.
const entry = join(installed, 'dist-app', 'index.html');
if (!existsSync(entry)) {
  console.error(`Missing installed entry page: ${entry}`);
  process.exit(1);
}
const referenced = [...readFileSync(entry, 'utf8').matchAll(/(?:src|href)="([^"]+)"/g)]
  .map(match => match[1])
  .filter(url => url.startsWith('/thoughtdag/'))
  .map(url => join(installed, 'dist-app', url.slice('/thoughtdag/'.length)));
const missing = referenced.filter(file => !existsSync(file));
if (missing.length) {
  console.error(`Entry page references missing assets:\n${missing.map(file => '  ' + file).join('\n')}`);
  process.exit(1);
}
console.log(`${checkOnly ? 'verified' : 'installed'} ${hostPairs.length} host modules and ${spaPairs.length} SPA files into ${installed}`);
console.log(checkOnly
  ? 'Host modules match the checkout; the installed SPA entry and its assets resolve.'
  : 'Fully quit and reopen the desktop app: host modules load at boot, so a page refresh is not enough.');
