// Runs the Android project's Gradle with what it needs found for it: a JDK 21 or newer (Capacitor 8
// compiles for Java 21) and the Android SDK. After an assemble the APK is copied to
// dist/Machina-<version>[-debug].apk.
//   node scripts/gradle.js assembleDebug
//   node scripts/gradle.js assembleRelease      (signing: see README.md)
//   node scripts/gradle.js assembleDebug -PsongTitles   (dist/Machina-<version>-titles-debug.apk:
//       the lock screen's music pill can name the song; no phone installs it from a file, see below)
// JAVA_HOME and ANDROID_HOME are used when they are set and good enough; otherwise the usual places
// are searched (~/.jdks, Android Studio's bundled runtime, the SDK in its default folders).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const MOBILE = path.join(__dirname, '..');
const ANDROID = path.join(MOBILE, 'android');
const WIN = process.platform === 'win32';
const exe = (name) => (WIN ? `${name}.exe` : name);

function parseVersion(text) {
  const m = /version "(\d+)/.exec(text);
  return m ? Number(m[1]) : 0;
}

// `java -version` prints to stderr.
function versionOf(home) {
  const java = path.join(home, 'bin', exe('java'));
  if (!fs.existsSync(java) || !fs.existsSync(path.join(home, 'bin', exe('javac')))) return 0;
  const r = spawnSync(java, ['-version'], { encoding: 'utf8' });
  return parseVersion(`${r.stderr || ''}${r.stdout || ''}`);
}

function findJdk() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  const jdks = path.join(os.homedir(), '.jdks');
  if (fs.existsSync(jdks)) for (const d of fs.readdirSync(jdks).sort().reverse()) candidates.push(path.join(jdks, d));
  if (WIN) {
    for (const base of ['C:\\Program Files\\Android\\Android Studio\\jbr', 'C:\\Program Files\\Microsoft', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Java']) {
      if (!fs.existsSync(base)) continue;
      if (fs.existsSync(path.join(base, 'bin'))) candidates.push(base);
      else for (const d of fs.readdirSync(base)) candidates.push(path.join(base, d));
    }
  } else {
    candidates.push('/Applications/Android Studio.app/Contents/jbr/Contents/Home', '/usr/lib/jvm/java-21-openjdk-amd64', '/opt/homebrew/opt/openjdk@21');
  }
  for (const home of candidates) if (versionOf(home) >= 21) return home;
  return null;
}

function findSdk() {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT];
  if (WIN) candidates.push(path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'));
  candidates.push(path.join(os.homedir(), 'Android', 'Sdk'), path.join(os.homedir(), 'Library', 'Android', 'sdk'));
  return candidates.find((d) => d && fs.existsSync(path.join(d, 'platforms'))) || null;
}

const jdk = findJdk();
if (!jdk) {
  console.error('gradle: no JDK 21 or newer found. Install one (for example Microsoft Build of OpenJDK 21) and set JAVA_HOME.');
  process.exit(1);
}
const sdk = findSdk();
if (!sdk) {
  console.error('gradle: no Android SDK found. Install Android Studio, or set ANDROID_HOME.');
  process.exit(1);
}
const local = path.join(ANDROID, 'local.properties');
const sdkLine = `sdk.dir=${sdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}`;
if (!fs.existsSync(local) || !fs.readFileSync(local, 'utf8').includes('sdk.dir=')) fs.writeFileSync(local, `${sdkLine}\n`);

const args = process.argv.slice(2);
if (!args.length) args.push('assembleDebug');
console.log(`gradle: JDK ${versionOf(jdk)} at ${jdk}, SDK at ${sdk}`);
// Windows runs .bat files only through the shell: one command line, every part quoted.
const quote = (s) => `"${String(s).replace(/"/g, '')}"`;
// (sh runs gradlew even where a Windows checkout left it without its executable bit.)
const run = spawnSync(WIN ? [path.join(ANDROID, 'gradlew.bat'), ...args].map(quote).join(' ') : 'sh', WIN ? [] : ['gradlew', ...args], {
  cwd: ANDROID,
  stdio: 'inherit',
  shell: WIN,
  env: { ...process.env, JAVA_HOME: jdk, ANDROID_HOME: sdk, PATH: `${path.join(jdk, 'bin')}${path.delimiter}${process.env.PATH}` },
});
if (run.status !== 0) process.exit(run.status || 1);

// Google Play Protect refuses to install an APK from a file (a browser's download, a chat, a file
// manager) when its manifest declares a notification listener, an accessibility service or the
// reading of SMS: "App blocked to protect your device", with no way to install anyway. 1.3.4 had
// a notification listener for the song's name and a realme 12 Pro+ refused it. An APK that
// declares one of them is copied out only when it was asked for (-PsongTitles), with "titles" in
// its name; any other build stops here, before somebody is sent a file their phone won't take.
const BLOCKED = ['android.permission.BIND_NOTIFICATION_LISTENER_SERVICE', 'android.permission.BIND_ACCESSIBILITY_SERVICE', 'android.permission.RECEIVE_SMS', 'android.permission.READ_SMS'];

// What of BLOCKED the APK's own manifest names; null where no aapt2 is there to read it.
function blockedIn(apk) {
  const tools = path.join(sdk, 'build-tools');
  const aapt = !fs.existsSync(tools) ? null : fs.readdirSync(tools).sort().reverse().map((v) => path.join(tools, v, exe('aapt2'))).find((p) => fs.existsSync(p));
  if (!aapt) return null;
  const r = spawnSync(aapt, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) return null;
  return BLOCKED.filter((name) => r.stdout.includes(`"${name}"`));
}

// The APK, under a name that says what it is.
const titles = args.some((a) => a === '-PsongTitles' || a.startsWith('-PsongTitles='));
const version = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8')).version;
for (const [task, dir, suffix] of [['assembleDebug', 'debug', '-debug'], ['assembleRelease', 'release', '']]) {
  if (!args.includes(task)) continue;
  const outDir = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', dir);
  if (!fs.existsSync(outDir)) continue;
  const apk = fs.readdirSync(outDir).find((f) => f.endsWith('.apk'));
  if (!apk) continue;
  const blocked = blockedIn(path.join(outDir, apk));
  if (blocked === null) console.warn('gradle: no aapt2 in the SDK\'s build-tools, so the APK\'s manifest was not checked for what Play Protect blocks.');
  else if (blocked.length && !titles) {
    console.error(`gradle: this APK declares ${blocked.join(', ')}. Google Play Protect refuses to install such an APK from a file. Nothing was copied to dist.`);
    process.exit(1);
  } else if (blocked.length) console.warn(`gradle: this APK declares ${blocked.join(', ')}: Google Play Protect refuses to install it from a file. It is for a store.`);
  const target = path.join(MOBILE, 'dist', `Machina-${version}${titles ? '-titles' : ''}${suffix}${apk.includes('unsigned') ? '-unsigned' : ''}.apk`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(outDir, apk), target);
  console.log(`gradle: ${path.relative(MOBILE, target)} (${(fs.statSync(target).size / 1e6).toFixed(1)} MB)`);
}
