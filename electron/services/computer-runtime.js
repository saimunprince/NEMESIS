// ═══════════════════════════════════════════════════════════════
//  Jarvis Computer runtime — screen ke HUD ka Python
//
//  Screen ka glow + HUD (jarvis-computer/overlay_hud.py, computer-overlay.js)
//  is venv ke Python par chalta hai. Engines ke process tree maarna
//  (killProcessTree) bhi yahin hai.
//
//  Packaged app:  resources/computer-runtime/venv   (tools/setup-runtimes.js)
//  Dev machine:   wahi folder repo ke andar (pnpm engines:setup), ya
//                 JARVIS_COMPUTER_PYTHON.
//
//  venv bundled CPython (python-runtime/) par bana hai. Us ka pyvenv.cfg
//  `home` absolute path hai — pehli dafa chalne par python-runtime.js usay
//  theek karta hai.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const { venvLaunch } = require('./python-runtime');

const isWindows = process.platform === 'win32';
const REPO_ROOT = path.join(__dirname, '..', '..');

function candidates(list) {
    for (const p of list) {
        try {
            if (p && fs.existsSync(p)) return p;
        } catch { /* agla */ }
    }
    return null;
}

/** Bundled computer-runtime ka root (ya null). */
function findComputerRuntimeRoot() {
    return candidates([
        process.resourcesPath ? path.join(process.resourcesPath, 'computer-runtime') : null,
        path.join(REPO_ROOT, 'computer-runtime'),
    ]);
}

/**
 * HUD ka Python KAISE chalana hai (python-runtime.js venvLaunch):
 * { python, env, mode, problem } — `python` null = nahi mila.
 * Spawn hamesha `pythonSpawnEnv(baseEnv, launch)` ke environment ke saath.
 */
function resolveLaunch() {
    const override = process.env.JARVIS_COMPUTER_PYTHON;
    if (override && fs.existsSync(override)) {
        return { python: override, env: {}, mode: 'override', problem: null };
    }
    const root = findComputerRuntimeRoot();
    const bundled = root ? venvLaunch(root, 'Computer Runtime') : null;
    if (bundled && bundled.python) return bundled;
    return { python: null, env: {}, mode: null, problem: bundled ? bundled.problem : 'computer-runtime folder not found' };
}

/** overlay_hud.py — packaged mein resources ke andar, dev mein repo mein. */
function resolveOverlayScript() {
    return candidates([
        process.resourcesPath ? path.join(process.resourcesPath, 'jarvis-computer', 'overlay_hud.py') : null,
        path.join(REPO_ROOT, 'jarvis-computer', 'overlay_hud.py'),
    ]);
}

/**
 * Poora process TREE maaro — sirf wo pid nahi jo hum ne spawn kiya.
 *
 * Ye ehtiyat nahi, zaroorat hai: `venv\Scripts\python.exe` (uv trampoline)
 * KHUD interpreter nahi hai — wo `python-runtime\python\python.exe` ko CHILD
 * bana kar chalata hai. Yani har engine/overlay do PID hota hai, aur Node ka
 * `child.kill()` sirf UPAR wale (trampoline) ko maarta hai. Asli Python —
 * jis ke paas mouse, keyboard aur agent hai — zinda bach jata aur app band
 * hone ke baad bhi background mein chalta rehta.
 *
 * `sync: true` sirf app ke band hone ke raaste par: wahan async kill kabhi
 * chalta hi nahi, app pehle nikal jati hai.
 */
function killProcessTree(pid, { sync = false } = {}) {
    if (!pid) return false;
    try {
        if (isWindows) {
            const { execFileSync, spawn } = require('child_process');
            const args = ['/PID', String(pid), '/T', '/F'];
            if (sync) execFileSync('taskkill', args, { stdio: 'ignore', timeout: 5000, windowsHide: true });
            else spawn('taskkill', args, { stdio: 'ignore', windowsHide: true }).on('error', () => { /* ja chuka */ });
        } else {
            // POSIX: the engines are not group leaders, so the family is read from the process
            // table and every member is killed (process-tree.js).
            if (!require('./process-tree').killTreePosix(pid)) return false;
        }
        return true;
    } catch {
        return false;   // pehle hi mar chuka — yehi aam soorat hai
    }
}

module.exports = {
    resolveLaunch,
    resolveOverlayScript,
    killProcessTree,
};
