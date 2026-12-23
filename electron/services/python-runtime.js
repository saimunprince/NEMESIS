// ═══════════════════════════════════════════════════════════════
//  Bundled Python — the one CPython every bundled venv runs on
//
//  Packaged app:  resources/python-runtime/python   (scripts/setup-python-runtime.js)
//  Dev machine:   <repo>/python-runtime/python
//
//  voice-runtime/ (Jarvis Voice engine) and computer-runtime/ (computer-use
//  sidecar) are relocatable venvs built on it. A venv's pyvenv.cfg stores the
//  interpreter's folder (`home`) as an ABSOLUTE path — the build machine's —
//  so on first boot it is rewritten to wherever the app was installed. If the
//  install folder refuses that write, venvLaunch() starts the interpreter
//  directly instead, so the app never depends on writing into its own folder.
//
//  (Until Nov 2026 this interpreter lived inside hermes-runtime/. Hermes was
//  removed from Jarvis; the interpreter stays on its own.)
// ═══════════════════════════════════════════════════════════════

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const isWindows = process.platform === 'win32';
const { current } = require('../platform');
const { pythonStateDirs, insideAppBundle } = require('../platform/python-dirs');

/** python-runtime/ ka root (jis mein python/ hai), ya null. */
function findPythonRuntimeRoot() {
    const candidates = [
        process.resourcesPath ? path.join(process.resourcesPath, 'python-runtime') : null,
        path.join(__dirname, '..', '..', 'python-runtime'),
    ];
    for (const dir of candidates) {
        try {
            if (dir && fs.existsSync(path.join(dir, 'python'))) return dir;
        } catch { /* parha nahi gaya — agla */ }
    }
    return null;
}

/** Interpreter ka folder (`home`): Windows par python/ (python.exe wahin), Mac/Linux par python/bin. */
function pythonHomeDir() {
    const root = findPythonRuntimeRoot();
    if (!root) return null;
    return isWindows ? path.join(root, 'python') : path.join(root, 'python', 'bin');
}

/** Windows par raaste ke chhote/bare huroof ek hi hain; baqi jagah bilkul barabar. */
function samePath(a, b) {
    const x = path.resolve(a);
    const y = path.resolve(b);
    return isWindows ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * Venv ka pyvenv.cfg `home` bundled Python par lagao.
 *
 * Lautata hai:
 *   'ok'        `home` pehle se sahi tha, ya ab likh diya gaya — venv chal sakta hai.
 *   'readonly'  `home` purana hai aur install folder likhne nahi deta (Program Files,
 *               Controlled Folder Access, read-only file…).
 *   'broken'    bundled Python ya pyvenv.cfg hi nahi — files gayab hain.
 *
 * File UTF-8 mein likhi jati hai, kyunke Python (venv redirector, getpath, site.py)
 * usay UTF-8 hi parhta hai. Pehle yahan 'ascii' tha: jis user ke Windows naam mein
 * English ke ilawa koi harf ho (maslan Urdu), us ka raasta bigar kar likha jata aur
 * Jarvis Voice chal hi nahi sakti thi.
 *
 * @param {string} venvRoot  wo folder jis mein venv/ hai (voice-runtime / computer-runtime)
 * @param {string} label     log ke liye
 */
function relocateVenvStatus(venvRoot, label) {
    const cfgPath = path.join(venvRoot, 'venv', 'pyvenv.cfg');
    const home = pythonHomeDir();
    if (!home) return 'broken';
    let cfg;
    try { cfg = fs.readFileSync(cfgPath, 'utf8'); } catch { return 'broken'; }
    const current = /^home\s*=\s*(.*)$/m.exec(cfg);
    if (current && samePath(current[1].trim(), home)) return 'ok';
    // Replacer function, string nahi: folder ke naam mein "$&" ya "$'" ho to
    // replace() unhein pattern samajh kar raasta bigaar deta.
    const next = current
        ? cfg.replace(/^home\s*=\s*.*$/m, () => `home = ${home}`)
        : `home = ${home}\n${cfg}`;
    try {
        fs.writeFileSync(cfgPath, next, 'utf8');
        console.log(`[${label}] pyvenv.cfg home →`, home);
        return 'ok';
    } catch (err) {
        console.warn(`[${label}] pyvenv.cfg could not be written (${err.code || err.message}).`);
        return 'readonly';
    }
}

// Jis venv ka pyvenv.cfg is session mein likha na ja saka, uska faisla yaad: har
// status poll par dobara nakaam likhai aur log ki line nahi.
const launcherFallbacks = new Map();

/**
 * Where the stand-in venvs live (Linux and macOS): the user's state folder, never the app's own
 * (platform/python-dirs.js: ~/.local/state/jarvis/venvs on Linux, ~/Library/Application
 * Support/jarvis/runtimes on macOS).
 */
function standInBase(env = process.env, desc = current()) {
    return pythonStateDirs({ desc, env, home: os.homedir() }).venvs;
}

/** Make `link` point at `target` (a symlink), replacing whatever was there. */
function pointAt(link, target) {
    try { if (fs.readlinkSync(link) === target) return; } catch { /* not there, or not a link */ }
    fs.rmSync(link, { recursive: true, force: true });
    fs.symlinkSync(target, link);
}

/**
 * Linux and macOS, when the shipped venv cannot be used as it is.
 *
 * There a venv's `bin/python` is a link to the interpreter by its full path on the machine that
 * built it, and an installed copy (an AppImage is mounted read-only, at a new path each start)
 * cannot be repaired in place. Python decides it is in a venv from the `pyvenv.cfg` beside the
 * path it was started by, so a small stand-in is made where the user may write:
 *
 *   <state>/jarvis/venvs/<name>/bin/python  → the bundled interpreter
 *   <state>/jarvis/venvs/<name>/lib         → the shipped venv's lib (its site-packages)
 *   <state>/jarvis/venvs/<name>/pyvenv.cfg  home = the bundled interpreter's folder
 *
 * Three small entries, rewritten when the app moved. Returns the stand-in's python, or throws.
 */
function standInVenv(venvRoot, home, { base = standInBase() } = {}) {
    const interpreter = ['python3', 'python'].map((n) => path.join(home, n)).find((f) => fs.existsSync(f));
    if (!interpreter) throw new Error(`no interpreter in ${home}`);
    const lib = path.join(venvRoot, 'venv', 'lib');
    if (!fs.existsSync(lib)) throw new Error(`${lib} is missing`);
    // One folder per installed copy (a deb in /opt and a tar.gz in the home folder must not repoint each other's lib).
    const where = path.resolve(venvRoot);
    const dir = path.join(base, `${path.basename(where)}-${require('crypto').createHash('sha256').update(where).digest('hex').slice(0, 8)}`);
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    pointAt(path.join(dir, 'bin', 'python'), interpreter);
    pointAt(path.join(dir, 'lib'), lib);
    const cfg = `home = ${home}\ninclude-system-site-packages = false\n`;
    const cfgPath = path.join(dir, 'pyvenv.cfg');
    let have = '';
    try { have = fs.readFileSync(cfgPath, 'utf8'); } catch { /* first time */ }
    if (have !== cfg) fs.writeFileSync(cfgPath, cfg, 'utf8');
    return path.join(dir, 'bin', 'python');
}

/**
 * Bundled venv (voice-runtime / computer-runtime) ka Python KAISE chalana hai.
 *
 *   mode 'venv'      Aam raasta, har per-user install: <venv>\Scripts\python.exe, jab
 *                    pyvenv.cfg ka `home` bundled interpreter par ho (relocateVenvStatus).
 *   mode 'launcher'  pyvenv.cfg purana hai aur install folder usay theek nahi karne
 *                    deta. Venv ka redirector (Scripts\python.exe) purane `home` par
 *                    "No Python at …" keh kar mar jata — Jarvis Voice ka "missing
 *                    from this copy" isi se aata tha. Is liye bundled interpreter ko
 *                    seedha chalao aur venv ka pata __PYVENV_LAUNCHER__ se do: yahi
 *                    hand-off CPython ka apna venv redirector aur multiprocessing
 *                    (bpo-35797) karte hain. Python `home` ki jagah asal exe se apna
 *                    stdlib dhoondta hai, site.py venv ki site-packages (.pth samet)
 *                    lagata hai, aur startup par variable khud environment se hata
 *                    deta hai — aage ke processes tak nahi jata. Kuch likha nahi jata.
 *                    Sirf Windows (redirector wahin hai).
 *   mode 'standin'   Linux / macOS: the venv's own python link is broken (built on another
 *                    machine) or its pyvenv.cfg cannot be rewritten (read-only install, AppImage).
 *                    A stand-in venv in the user's state folder is used: see standInVenv().
 *
 * Python ko hamesha `pythonSpawnEnv()` wale environment ke saath chalao.
 *
 * @returns {{ python: string|null, env: Record<string,string>, mode: 'venv'|'launcher'|null, venvPython: string, problem: string|null }}
 */
function venvLaunch(venvRoot, label) {
    const venvPython = path.join(venvRoot, 'venv', isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python');
    const none = (problem) => ({ python: null, env: {}, mode: null, venvPython, problem });
    if (!isWindows) return posixLaunch(venvRoot, label, venvPython, none);
    if (!fs.existsSync(venvPython)) return none(`${venvPython} not found`);

    const home = pythonHomeDir();
    // Windows par interpreter ki file bhi dekho: folder ho magar python.exe gayab
    // (antivirus) to redirector "No Python at …" se marta, aur woh "files gayab"
    // ki jagah engine ki nakaami lagti.
    const base = home && isWindows ? path.join(home, 'python.exe') : null;
    if (!home || (base && !fs.existsSync(base))) return none('bundled Python (python-runtime) not found');

    const key = path.resolve(venvRoot).toLowerCase();
    const remembered = launcherFallbacks.get(key);
    if (remembered) return { ...remembered, env: { ...remembered.env } };

    const status = relocateVenvStatus(venvRoot, label);
    if (status === 'ok') return { python: venvPython, env: {}, mode: 'venv', venvPython, problem: null };
    if (status === 'broken') return none(`${path.join(venvRoot, 'venv', 'pyvenv.cfg')} could not be read`);
    if (!base) return none('pyvenv.cfg is out of date and the install folder is not writable');

    const spec = { python: base, env: { __PYVENV_LAUNCHER__: venvPython }, mode: 'launcher', venvPython, problem: null };
    launcherFallbacks.set(key, spec);
    console.warn(`[${label}] Install folder is not writable — the venv runs straight from the bundled Python (__PYVENV_LAUNCHER__).`);
    return { ...spec, env: { ...spec.env } };
}

/** venvLaunch() for Linux and macOS: the venv as shipped when it works here, else a stand-in. */
function posixLaunch(venvRoot, label, venvPython, none) {
    const home = pythonHomeDir();
    if (!home) return none('bundled Python (python-runtime) not found');
    // existsSync follows the link: false when it points at the build machine's interpreter.
    // Inside a macOS .app nothing is rewritten (it would break the bundle's signature): stand-in.
    if (fs.existsSync(venvPython) && !insideAppBundle(venvRoot) && relocateVenvStatus(venvRoot, label) === 'ok') {
        return { python: venvPython, env: {}, mode: 'venv', venvPython, problem: null };
    }
    const key = path.resolve(venvRoot);
    const remembered = launcherFallbacks.get(key);
    if (remembered) return { ...remembered, env: {} };
    try {
        const python = standInVenv(venvRoot, home);
        const spec = { python, env: {}, mode: 'standin', venvPython, problem: null };
        launcherFallbacks.set(key, spec);
        console.log(`[${label}] using a stand-in venv at ${path.dirname(path.dirname(python))}`);
        return { ...spec };
    } catch (err) {
        return none(`the Python environment could not be set up (${err.code || err.message})`);
    }
}

/**
 * Bundled Python ka environment: `baseEnv` ki copy, kisi purane __PYVENV_LAUNCHER__
 * ke baghair, upar se `launch.env`. Purana variable reh jaye to seedha chalaya gaya
 * interpreter khud ko kisi aur venv ka samajh leta.
 */
function pythonSpawnEnv(baseEnv, launch, { desc = current() } = {}) {
    const env = { ...baseEnv };
    delete env.__PYVENV_LAUNCHER__;
    // macOS: .pyc files go to ~/Library/Caches, never next to the modules inside the signed .app
    // (platform/python-dirs.js). null on Windows and Linux: unchanged there.
    const cache = pythonStateDirs({ desc, env: baseEnv || {}, home: os.homedir() }).pycache;
    if (cache && !env.PYTHONPYCACHEPREFIX) env.PYTHONPYCACHEPREFIX = cache;
    return { ...env, ...((launch && launch.env) || {}) };
}

module.exports = { venvLaunch, pythonSpawnEnv, standInVenv, standInBase };
