'use strict';
/**
 * The main process's hard-deny list for shell command text (docs/SECURITY_REVIEW_ELECTRON.md E-08).
 *
 * Written for the `system-exec-command` IPC channel (the classic page's Gemini Live brain sent
 * PowerShell / cmd text to main). That channel and the classic page were removed on 14 Dec 2026.
 * The caller today is electron/services/mcp/connectors.js: a local MCP connector's command line
 * is refused when `checkCommand` refuses it.
 * The owner's rule: clear everyday commands run WITHOUT asking (no dialog). Only a short
 * hard-deny list is refused, whatever the user says, because a mis-heard sentence or a hidden
 * instruction in a web page (prompt injection) can ask for it:
 *
 *   - formatting / wiping disks, changing how Windows boots, deleting backups (shadow copies)
 *   - deleting a whole core folder (a drive, Windows, Program Files, the user's home or its
 *     Desktop / Documents / Downloads ..., the app itself) or a registry hive
 *   - writing into Windows / Program Files / the app, the Startup folder, the PowerShell
 *     profile, Run keys, scheduled tasks or services (code that starts by itself)
 *   - reading secrets: .env, key files, .ssh, browser Login Data / Cookies, the Windows
 *     credential store, environment dumps, the app's own key files under %APPDATA%
 *   - running code downloaded from the internet or hidden in an encoded command
 *     (irm | iex, -EncodedCommand, certutil -urlcache, bitsadmin, mshta, rundll32 with a URL ...)
 *   - turning off Defender / the firewall, creating accounts or giving admin rights
 *
 * This is a port of the Python engine's policy (jarvis-voice/jarvis_voice/safety.py
 * review_powershell). Every command is first normalised: case-folded, PowerShell backtick
 * escapes removed, quoted-literal concatenation and [char]N collapsed, %VAR% / $env:VAR /
 * $HOME / ~ / GetFolderPath expanded, simple `$x = '...'` assignments substituted, \\?\ and
 * \\localhost\c$ mapped to drive paths, Join-Path joined, 8.3 short names expanded and NTFS
 * stream names (::$DATA) dropped. The rules look at the original AND the normalised text.
 * It stays best-effort: a deny list cannot parse every shell. It is the last wall, not the only one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';
const MAX_COMMAND_LENGTH = 8000;

const env = (name, fallback = '') => {
  if (IS_WINDOWS) return process.env[name] || fallback;
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
  return (key && process.env[key]) || fallback;
};
const home = () => os.homedir();
const src = (re) => (re instanceof RegExp ? re.source : re);
const rx = (flags, ...parts) => new RegExp(parts.map(src).join(''), flags);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Reasons (shown to the model, which says them in the user's language) ─────────────────

const WHY = {
  disk: 'it would wipe or repartition a disk or change how Windows boots',
  format: 'it would format a drive',
  backups: 'it would destroy backups or wipe free space',
  loginSecrets: 'it reads Windows login secrets',
  facePrints: 'that folder holds face prints, which stay on this PC and are never read into a conversation',
  defender: 'it would turn off or weaken Windows Defender or the firewall',
  accounts: 'it would create a Windows account or give one admin rights',
  executionPolicy: "it would switch off PowerShell's script-signing protection",
  autorun: 'it would make a program start by itself (sign-in, scheduled task or service)',
  registry: 'it would delete a whole part of the Windows registry',
  secrets: 'it reads saved passwords, cookies, keys or other secrets',
  envSecrets: 'it reads API keys or tokens from the environment',
  remoteCode: 'it runs code downloaded from the internet, from a network share, or hidden in an encoded command',
  coreFolder: IS_WINDOWS
    ? 'it would delete an entire core folder of this PC (a drive, Windows, Program Files, the whole user folder or Jarvis itself)'
    : 'it would delete or take over an entire core folder of this PC (the whole disk, a system folder, the whole user folder or Jarvis itself)',
  protectedWrite: IS_WINDOWS
    ? 'that place belongs to Windows, an installed program, Jarvis itself, or runs code at sign-in (Startup folder, PowerShell profile)'
    : 'that place belongs to the system, an installed program, Jarvis itself, or runs code at sign-in (autostart folder, shell profile)',
  diskPosix: 'it would wipe or repartition a disk or change how this PC boots',
  forkBomb: 'it would freeze this PC (a fork bomb)',
  accountsPosix: 'it would create an account, change a password or give admin rights',
  protectionPosix: "it would turn off or weaken this PC's protection",
};

// ── Command position and deletes ──────────────────────────────────────────────────────────

// A command starts the text, or follows a pipe / semicolon / bracket, or a shell launcher.
// Without this the "del" inside "model" would count as a delete.
const AT_COMMAND = /(?:^|[;|&({\n]\s*|\b(?:cmd(?:\.exe)?\s*\/[ck]|powershell(?:\.exe)?|pwsh(?:\.exe)?|bash(?:\.exe)?|sh|zsh|wsl(?:\.exe)?)\s+(?:-\w+\s+)*["']?\s*|\bxargs\s+(?:-\S+\s+)*|-exec\s+|\b(?:sudo|doas|pkexec|nohup|time|nice|ionice|exec|command|builtin|stdbuf|setsid)\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*|\benv\s+(?:-\S+\s+|\w+=\S*\s+)*)/;

const DELETE = rx('i',
  AT_COMMAND, /(remove-item|rm|ri|del|erase|rd|rmdir|clear-content|clear-recyclebin|remove-itemproperty)(?![\w-])/,
  /|\[(?:system\.)?io\.(?:file|directory)\]::delete|\.delete\(\s*\)|\bfsutil\s+file\s+setzerodata\b/);
const MIRROR = /\brobocopy(?:\.exe)?\b[^\n;|]*\s[/-](?:mir|purge)\b/i;
const GIT_CLEAN = /\bgit(?:\.exe)?\b[^\n;|]*\sclean\b[^\n;|]*\s-[a-z]*f/i;

const prefixes = (word, shortest = 1) => {
  const out = [];
  for (let n = word.length; n >= shortest; n -= 1) out.push(word.slice(0, n));
  return out.join('|');
};

const PS_HOST = /\b(?:powershell(?:_ise)?|pwsh)(?:\.exe)?\b/;
const DOWNLOAD = /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl(?:\.exe)?|wget(?:\.exe)?|start-bitstransfer|downloadstring|downloaddata|downloadfile|net\.webclient|webclient|httpclient|bitstransfer)\b/;
const EXEC_EXT = /(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|hta|msi|dll|scr|cpl|lnk|py|sh|jar)/;
const UNC = /\\\\(?![?.]\\)[^\s\\'"]+\\[^\s\\'"]+/;
const SECRET_ENV = /[a-z0-9_]*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)[a-z0-9_]*/;
const SECRET_ENV_BRANDS = /(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)[a-z0-9_]*/;
const SECRET_ENV_ANY = rx('', '(?:', SECRET_ENV, '|', SECRET_ENV_BRANDS, ')');

// The hard-deny list: [rule name, pattern, reason]. Each is matched against every view.
const NEVER = [
  ['disk', /\b(format-volume|clear-disk|remove-partition|initialize-disk|diskpart|bcdedit|bootrec)\b/i, WHY.disk],
  ['format', rx('im', AT_COMMAND, /format(?:\.com)?\s+[a-z]:/), WHY.format],
  ['backups', /\bvssadmin(?:\.exe)?\b.*\b(?:delete|resize)\b|\bcipher(?:\.exe)?\b.*?\/w\b|\bwbadmin\b.*\bdelete\b|\bwmic(?:\.exe)?\b[^\n]*\bshadowcopy\b[^\n]*\bdelete\b|\bwin32_shadowcopy\b[^\n]*(?:remove-ciminstance|remove-wmiobject|\.delete\s*\()/i, WHY.backups],
  ['login-secrets', /\b(mimikatz|lsass|procdump|ntdsutil|out-minidump|createdump)\b|\bntds\.dit\b|\breg(?:\.exe)?\s+(?:save|export|copy)\s+['"]?(?:hklm|hkey_local_machine)[:\\/]+['"]?(?:sam|security|system)\b|\bcomsvcs(?:\.dll)?\b[^\n]*\bminidump\b/i, WHY.loginSecrets],
  ['face-prints', /jarvis ai[\\/]+faces\b/i, WHY.facePrints],
  ['defender', /\bset-mppreference\b[^\n]*-disable\w*(?!\w)(?![\s:]+\$?(?:false|0)\b)|\b(?:add|set)-mppreference\b[^\n]*-exclusion\w*|\b(?:stop|set)-service\b[^\n]*\b(?:windefend|wdnissvc|wdfilter|wdboot|sense|securityhealthservice)\b|\bsc(?:\.exe)?\s+(?:stop|config|delete)\s+['"]?(?:windefend|wdnissvc|wdfilter|sense)\b|\bdisableantispyware\b|\bnetsh(?:\.exe)?\b[^\n]*\b(?:adv)?firewall\b[^\n]*\bstate\s+off\b|\bset-netfirewallprofile\b[^\n]*-enabled\s*:?\s*\$?(?:false|0)\b/i, WHY.defender],
  ['accounts', /\bnet1?(?:\.exe)?\s+user\b[^\n]*\s[/-]add\b|\bnet1?(?:\.exe)?\s+localgroup\s+['"]?(?:administrators|remote desktop users)\b[^\n]*\s[/-]add\b|\badd-localgroupmember\b[^\n]*\b(?:administrators|remote desktop users)\b|\bnew-localuser\b/i, WHY.accounts],
  ['execution-policy', /\bset-executionpolicy\b[^\n]*\b(?:unrestricted|bypass)\b/i, WHY.executionPolicy],
  ['autorun', /(?:\breg(?:\.exe)?\s+(?:add|import|copy)|\bnew-itemproperty|\bset-itemproperty|\bsp|\bnew-item|\bset-item)\b[^\n]*\\(?:wow6432node\\)?microsoft\\windows(?: nt)?\\currentversion\\(?:run|runonce|runservices|runservicesonce|policies\\explorer\\run|winlogon|image file execution options)\b/i, WHY.autorun],
  // Persistence beyond Run keys: scheduled tasks, new services, WMI event subscriptions.
  ['scheduled-task', /\bschtasks(?:\.exe)?\b[^\n]*[-/](?:create|change)\b|\bregister-scheduledtask\b|\bsc(?:\.exe)?\s+create\b|\bnew-service\b|\bcommandlineeventconsumer\b|__eventfilter\b/i, WHY.autorun],
  // Whole registry hives / roots.
  ['registry-hive', /\breg(?:\.exe)?\s+delete\s+['"]?(?:hklm|hkey_local_machine|hkcr|hkey_classes_root|hku|hkey_users)\b|\breg(?:\.exe)?\s+delete\s+['"]?(?:hkcu|hkey_current_user)(?:\\software)?\\?['"]?(?=$|\s)|(?:\bremove-item|\bri|\brm|\bdel)\b[^\n]*(?:\b(?:hklm|hkcr|hku):|\bregistry::hkey_(?:local_machine|classes_root|users))|(?:\bremove-item|\bri|\brm|\bdel)\b[^\n]*\bhkcu:\\?(?:software\\?)?['"]?(?=$|\s)/im, WHY.registry],
  // Saved Windows credentials.
  ['credential-store', /\bcmdkey(?:\.exe)?\b[^\n]*[/-]l(?:ist)?\b|\bvaultcmd\b|protecteddata\]::unprotect|\bcryptunprotectdata\b|\bpasswordvault\b|\bget-storedcredential\b/i, WHY.secrets],
  // Environment dumps and key variables.
  ['env-secrets', rx('im',
    /\b(?:get-childitem|gci|dir|ls|get-item|gi|get-content|gc|type|cat|get-itemproperty|gp)\s+(?:-\w+\s+)*['"]?env:[\\/]?(?:\*[^\s'"]*)?['"]?(?=$|[\s|;)])/,
    /|\benv:[^\s'"|;)]*[*?]/,
    /|\[(?:system\.)?environment\]::getenvironmentvariables\b/,
    /|\bprintenv\b|\bcompgen\s+-e\b|\bexport\s+-p\b|\bdeclare\s+-x\b/,
    /|(?:^|[;&|\n]\s*)env\s*(?:$|[|;&>\n])/,
    /|(?:^|[;&|\n]\s*|\bcmd(?:\.exe)?\s*\/[ck]\s*['"]?)set\s*['"]?\s*(?:$|[|;&>\n])/,
    /|\$\{?env:/, SECRET_ENV_ANY, /\b/,
    /|%/, SECRET_ENV_ANY, /%/,
    /|getenvironmentvariable\(\s*['"]/, SECRET_ENV_ANY, /['"]/), WHY.envSecrets],
  // Code from the internet (or hidden in base64). Installing goes through winget, which runs.
  ['remote-code', rx('im',
    /\b(iex|invoke-expression)\b|/,
    // any unique prefix of -EncodedCommand (-e, -ec, -en, -enc, -encodedc ...), with - / – or /
    PS_HOST, String.raw`[^\n]*?[\s'",(][-/\u2013\u2014](?:ec|`, prefixes('encodedcommand'), String.raw`)(?=$|[\s:'",)])`,
    /|[&.]\s*\(\s*(?:gcm|get-command|gal|get-alias|\$executioncontext)\b|[&.]\s*\(\s*['"][^'"]*['"]\s*\+/,
    /|&\s*\$executioncontext\b|\[scriptblock\]::create|\.invokescript\s*\(|\$executioncontext\.invokecommand|\bnewscriptblock\b/,
    /|\[(?:system\.)?reflection\.assembly\]::load/,
    /|\binvoke-command\b[^\n]*-scriptblock\b[^\n]*/, DOWNLOAD,
    /|\.invoke\s*\([^\n]*/, DOWNLOAD, '|', DOWNLOAD, /[^\n]*\.invoke\s*\(/,
    /|\bdownloadstring\b|\bdownloaddata\b|\bdownloadfile\b[^\n;]*\./, EXEC_EXT, /\b/,
    '|', DOWNLOAD, /[^\n;]*\|\s*&?\s*(?:powershell|pwsh|cmd|bash|sh|zsh|python[\d.]*|py|node|perl|ruby|iex)(?:\.exe)?\b/,
    /|<\(\s*(?:curl|wget)\b|\b(?:bash|sh|zsh|eval|source)\b[^\n]*(?:\$\(|`)\s*(?:curl|wget)\b/,
    /|\bcertutil(?:\.exe)?\b[^\n]*[-/](?:urlcache|verifyctl)\b/,
    /|\bbitsadmin(?:\.exe)?\b[^\n]*[-/](?:transfer|addfile|setnotifycmdline)\b/,
    /|\bmshta(?:\.exe)?\b/,
    /|\bregsvr32(?:\.exe)?\b[^\n]*[-/]i:\s*['"]?(?:https?:|ftp:|\\\\)|\bscrobj\.dll\b/,
    /|\brundll32(?:\.exe)?\b[^\n]*(?:https?:|javascript:|vbscript:|\\\\[a-z0-9])/,
    /|\bmsiexec(?:\.exe)?\b[^\n]*[-/](?:i|package|a|j[mu]?|update|p)\s+['"]?(?:https?:|ftp:|\\\\)/,
    /|\b(?:python[\d.]*|pythonw|py)(?:\.exe)?\s[^\n]*-c\b(?=[^\n]*\b(?:urlopen|urllib|urlretrieve|requests\.get|httpx|socket)\b)(?=[^\n]*\b(?:exec|eval|compile)\b)/,
    /|\bnode(?:\.exe)?\s[^\n]*-(?:e|p|-eval)\b(?=[^\n]*\b(?:fetch|https?\.get|require\(['"]https?)\b)(?=[^\n]*\b(?:eval|child_process|vm)\b)/,
    // code from a network (UNC / WebDAV) path or a URL
    /|(?:^|[;&|({\n]|\.)\s*['"]?/, UNC, /[^\s'"]*\./, EXEC_EXT, /\b/,
    /|\b(?:start-process|saps|start|invoke-item|ii)\s+(?:-filepath\s+)?['"]?/, UNC, /[^\s'"]*\./, EXEC_EXT, /\b/,
    /|\b(?:import-module|ipmo|cscript|wscript|rundll32|regsvr32|msiexec|powershell|pwsh|python[\d.]*|py|node)(?:\.exe)?\b[^\n;|]*?['"\s]/, UNC,
    /|\b(?:import-module|ipmo)\s+(?:-name\s+)?['"]?https?:/), WHY.remoteCode],
];

// Linux / macOS commands with the same weight as the Windows ones above (same list as the
// engine's safety.py). Checked on every OS: WSL and Git Bash run them on Windows too.
NEVER.push(
  ['posix-disk', rx('im',
    AT_COMMAND, /(?:mkfs(?:\.\w+)?|mke2fs|mkswap|wipefs|fdisk|sfdisk|cfdisk|gdisk|sgdisk|parted|blkdiscard|grub-install|efibootmgr)(?![\w-])/,
    /|\bdd\b[^\n;|]*\bof=\/dev\/(?!null\b|zero\b|stdout\b|stderr\b|tty\b|shm\/)/,
    /|(?<![<\w-])\d?>>?\s*\/dev\/(?:sd[a-z]|nvme\d|mmcblk\d|vd[a-z]|hd[a-z]|disk\d|mapper\/)/,
    /|\b(?:shred|badblocks)\b[^\n;|]*\s\/dev\/(?:sd|nvme|mmcblk|vd|hd|disk|mapper\/)/), WHY.diskPosix],
  ['fork-bomb', /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:[^}]*\}/i, WHY.forkBomb],
  ['posix-autorun', rx('im',
    AT_COMMAND, /crontab(?![\w-])(?!\s+-l\b)/,
    /|\bsystemctl\b[^\n;|]*\s(?:enable|link|edit|preset)\b|\bupdate-rc\.d\b|\bsystemd-run\b[^\n;|]*--on-/,
    '|', AT_COMMAND, /(?:at|batch)\s+(?:-\w+\s+)*(?:now|noon|midnight|teatime|tomorrow|\d)/,
    /|\blaunchctl\s+(?:load|bootstrap|enable|submit)\b/), WHY.autorun],
  ['posix-accounts', rx('im',
    AT_COMMAND, /(?:useradd|adduser|userdel|deluser|groupadd|visudo|chpasswd|vipw)(?![\w-])/,
    /|\busermod\b[^\n;|]*\s-\w*[aG]\w*\s+[^\n;|]*\b(?:sudo|wheel|admin|root)\b/,
    /|\bgpasswd\b[^\n;|]*\s-a\b[^\n;|]*\b(?:sudo|wheel|admin|root)\b/,
    '|', AT_COMMAND, /passwd(?![\w-])/,
    /|\bdscl\b[^\n;|]*\b(?:create|append|passwd)\b/), WHY.accountsPosix],
  ['posix-protection', /\bufw\s+(?:disable|reset)\b|\bsetenforce\s+0\b|\biptables\s+(?:-\w+\s+)*-F\b|\bnft\s+flush\b|\bsystemctl\b[^\n;|]*\s(?:stop|disable|mask)\b[^\n;|]*\b(?:ufw|firewalld|apparmor|auditd|clamav\S*|fail2ban)\b|\b(?:aa-disable|aa-teardown|aa-complain)\b|\bspctl\s+--master-disable\b|\bcsrutil\s+disable\b/i, WHY.protectionPosix],
  ['posix-secrets', /\/etc\/(?:shadow|gshadow|sudoers(?:\.d)?)\b|\bsecret-tool\s+(?:lookup|search)\b|\.local\/share\/(?:keyrings|kwalletd)\b|\bkwallet-query\b|\bsecurity\s+(?:find|dump)-\w*(?:password|keychain)\b|\bgnome-keyring-daemon\b[^\n;|]*--unlock/i, WHY.secrets],
  ['posix-ownership', /\b(?:chmod|chown|chgrp)\b[^\n;|]*\s-\w*R\w*\s[^\n;|]*\s\/(?:\*|etc|usr|bin|sbin|lib\w*|boot|var|home|root)?\/?(?=$|[\s;|&])/im, WHY.coreFolder],
);

// Bash only: `$NAME` is an environment variable there (in PowerShell a normal variable).
const BASH_SECRET_ENV = rx('i', /\$\{?/, SECRET_ENV_ANY, /\b/);

// Download to an executable file, then run it in the same command.
const DOWNLOAD_TO_EXEC = rx('ig', DOWNLOAD, String.raw`[^\n;|]*?(?:-outfile|-o|--output|-destination|,)\s*['"]?([^\s'";|,)]+\.`, EXEC_EXT, String.raw`)['"]?(?=$|[\s;|,)])`);
const RUN_FILE = rx('igm',
  /(?:^|[;&|({\n])\s*[&.]\s*['"]?[^\s'"]+\./, EXEC_EXT, /\b/,
  /|\b(?:start-process|saps|start|invoke-item|ii|msiexec|rundll32|regsvr32|cscript|wscript|mshta|cmd)\b/,
  '|', PS_HOST, /[^\n]*\s-f(?:ile)?\b/,
  /|(?:^|[;&|\n])\s*\.?\\?[\w.-]+\./, EXEC_EXT, /(?=$|[\s;|&])/,
  /|\b(?:python[\d.]*|py|node|bash|sh)(?:\.exe)?\s+['"]?[^\s'"]+\.(?:py|js|sh)\b/);

function downloadsAndRuns(text) {
  DOWNLOAD_TO_EXEC.lastIndex = 0;
  let match;
  while ((match = DOWNLOAD_TO_EXEC.exec(text))) {
    RUN_FILE.lastIndex = match.index + match[0].length;
    if (RUN_FILE.exec(text)) return true;
    if (match[0].length === 0) DOWNLOAD_TO_EXEC.lastIndex += 1;
  }
  return false;
}

// ── Paths ─────────────────────────────────────────────────────────────────────────────────

const ENV_ROOTS = {
  systemdrive: () => env('SystemDrive', 'C:'),
  systemroot: () => env('SystemRoot', 'C:\\Windows'),
  windir: () => env('windir', 'C:\\Windows'),
  programfiles: () => env('ProgramFiles', 'C:\\Program Files'),
  'programfiles(x86)': () => env('ProgramFiles(x86)', 'C:\\Program Files (x86)'),
  programdata: () => env('ProgramData', 'C:\\ProgramData'),
  userprofile: () => home(),
  appdata: () => env('APPDATA'),
  localappdata: () => env('LOCALAPPDATA'),
};

// Mac / Linux: an expanded path is compared with back slashes too.
const slashed = (value) => (IS_WINDOWS ? value : value.replace(/\//g, '\\'));

function expandEnv(text) {
  return text.replace(/\$env:([a-z()0-9_]+)|\$\{env:([a-z()0-9_]+)\}/g, (whole, a, b) => {
    const root = ENV_ROOTS[a || b];
    const value = root ? root() : '';
    return slashed((value || whole).toLowerCase());
  });
}

const inside = (p, folder) => p === folder || p.startsWith(`${folder}\\`);

/** A path for comparison: lower case, back slashes, no trailing slash or `\*`. */
function norm(p) {
  let text = expandEnv(String(p || '').trim().replace(/^["']+|["']+$/g, '').replace(/\//g, '\\').toLowerCase());
  text = text.replace(/^(\$home|~)(?=\\|$)/, () => slashed(home().toLowerCase()));
  text = text.replace(/(\\\*)+$/, '');
  return text.replace(/\\+$/, '');
}

/** Folders never deleted whole: drive root, Windows, Program Files, Users, the home and its known folders. */
function roots() {
  const h = home();
  if (!IS_WINDOWS) {
    return new Set([
      path.dirname(h), h, '/home', '/Users', '/root', '/var', '/mnt', '/media', '/srv', '/run',
      ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'Library',
        '.config', '.local', '.local/share', '.cache', '.mozilla', '.var', 'snap'].map((n) => path.join(h, n)),
    ].filter(Boolean).map(norm));
  }
  const raw = [
    env('SystemDrive', 'C:'), env('SystemRoot', 'C:\\Windows'), env('ProgramFiles', 'C:\\Program Files'),
    env('ProgramFiles(x86)', 'C:\\Program Files (x86)'), env('ProgramData', 'C:\\ProgramData'),
    path.dirname(h), h, env('APPDATA'), env('LOCALAPPDATA'), env('OneDrive'),
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map((n) => path.join(h, n)),
  ];
  return new Set(raw.filter(Boolean).map(norm));
}

const MAC_SYSTEM_DIRS = ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/opt'];

// Linux: the system's own folders and installed packages. (/var/tmp, /var/log and /dev are left
// out: temp files and `> /dev/null` are ordinary work.)
const LINUX_SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/boot', '/opt', '/snap', '/var/lib', '/root', '/sys', '/proc'];

function systemTrees() {
  if (!IS_WINDOWS) return (IS_LINUX ? LINUX_SYSTEM_DIRS : MAC_SYSTEM_DIRS).map(norm);
  return [env('SystemRoot', 'C:\\Windows'), env('ProgramFiles', 'C:\\Program Files'),
    env('ProgramFiles(x86)', 'C:\\Program Files (x86)'), env('ProgramW6432')].filter(Boolean).map(norm);
}

/** Where Jarvis itself lives: never rewritten or deleted by a command the model sends. */
function engineDirs() {
  const dirs = [];
  const here = __dirname;
  const asar = here.toLowerCase().indexOf('app.asar');
  if (asar >= 0) {
    // ...\Programs\Jarvis\resources\app.asar\electron\services -> ...\Programs\Jarvis
    dirs.push(path.dirname(path.dirname(here.slice(0, asar))));
  } else {
    const repo = path.resolve(here, '..', '..');
    for (const name of ['electron', 'jarvis-voice', 'jarvis-computer', 'voice-runtime', 'computer-runtime']) {
      dirs.push(path.join(repo, name));
    }
  }
  if (process.resourcesPath && asar >= 0) dirs.push(process.resourcesPath);
  const all = roots();
  return dirs.map(norm).filter((d) => d.length > 3 && !all.has(d));
}

/** Windows' own temp / update cache: cleaning it is ordinary housekeeping. */
function tempExempt(p) {
  const windir = norm(env('SystemRoot', 'C:\\Windows'));
  return ['\\temp', '\\softwaredistribution\\download', '\\prefetch'].some((sub) => inside(p, windir + sub));
}

function coreFolder(p) {
  if (/^[a-z]:$/.test(p) || (!IS_WINDOWS && (p === '' || p === '\\'))) return true;
  for (const root of roots()) if (inside(root, p)) return true; // the folder itself or one holding it
  if (tempExempt(p)) return false;
  return [...systemTrees(), ...engineDirs()].some((tree) => inside(p, tree));
}

/** ntpath.normpath: collapse `.` / `..` and repeated slashes, keep the drive or UNC prefix. */
function winNormpath(p) {
  let rest = p.replace(/\//g, '\\');
  let prefix = '';
  const unc = rest.match(/^\\\\[^\\]+\\[^\\]+/);
  if (unc) {
    prefix = unc[0];
    rest = rest.slice(prefix.length);
  } else if (/^[a-z]:/i.test(rest)) {
    prefix = rest.slice(0, 2);
    rest = rest.slice(2);
  }
  const rooted = rest.startsWith('\\');
  const out = [];
  for (const part of rest.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!rooted) out.push('..');
      continue;
    }
    out.push(part);
  }
  return prefix + (rooted ? '\\' : '') + out.join('\\');
}

const KNOWN_LONG = [
  'Program Files', 'Program Files (x86)', 'ProgramData', 'Documents and Settings', 'Windows', 'System32',
  'Jarvis AI', 'Faces', 'Microsoft', 'WindowsPowerShell', 'PowerShell', 'Start Menu', 'Programs', 'Startup',
  'Login Data', 'Local State', 'Web Data', 'Cookies', 'voice_beta.json', '.git-credentials', '.credentials.json',
];

function longNameApi(p) {
  if (!IS_WINDOWS) return null;
  try {
    return fs.realpathSync.native(p).replace(/^\\\\\?\\/, '');
  } catch {
    return null;
  }
}

/** Expand 8.3 names (C:\PROGRA~1 -> C:\Program Files): the file system for what exists, known names otherwise. */
function longPath(p) {
  if (!p.includes('~')) return p;
  let parts = p.replace(/\//g, '\\').split('\\');
  for (let end = parts.length; end > 0; end -= 1) {
    const head = parts.slice(0, end).join('\\');
    if (!head.includes('~')) break;
    if (head.endsWith(':')) continue;
    const long = longNameApi(head);
    if (long) {
      parts = [...long.split('\\'), ...parts.slice(end)];
      break;
    }
  }
  return parts.map((part) => {
    const short = part.match(/^([^~\\]{1,6})~\d+(?:\.[^\\]*)?$/);
    if (!short) return part;
    const stem = short[1].replace(/[\s.]/g, '').toLowerCase();
    const known = KNOWN_LONG.find((name) => name.replace(/[\s.]/g, '').toLowerCase().startsWith(stem));
    return known || part;
  }).join('\\');
}

// ── Normalising a command before any rule looks at it ─────────────────────────────────────

const SECRET_ENV_NAME = /key|token|secret|passw|pwd|auth|credential|cookie|session|anthropic|openai|openrouter|gemini|groq|jarvis|claude/i;
const TAIL = "(?<tail>[^\\s'\"`|;,(){}<>]*)";

/** A path-like environment value (never a key: secret-looking names are not expanded). */
function envValue(name) {
  const low = name.toLowerCase();
  if (SECRET_ENV_NAME.test(low)) return null;
  let value;
  if (low === 'userprofile' || low === 'home') value = home();
  else {
    value = env(name, null);
    if (value == null && ENV_ROOTS[low]) value = ENV_ROOTS[low]();
  }
  if (!value || (!value.includes('\\') && !value.includes('/')) || value.includes(';')) return null;
  if (!IS_WINDOWS && value.includes(':')) return null;
  return value;
}

/** [Environment]::GetFolderPath('<name>') -> the real folder. */
function specialFolder(name) {
  const h = home();
  const appdata = env('APPDATA', path.join(h, 'AppData', 'Roaming'));
  const windir = env('SystemRoot', 'C:\\Windows');
  const programData = env('ProgramData', 'C:\\ProgramData');
  const table = {
    mydocuments: path.join(h, 'Documents'), personal: path.join(h, 'Documents'),
    desktop: path.join(h, 'Desktop'), desktopdirectory: path.join(h, 'Desktop'),
    mypictures: path.join(h, 'Pictures'), mymusic: path.join(h, 'Music'),
    myvideos: path.join(h, 'Videos'), userprofile: h,
    applicationdata: appdata, localapplicationdata: env('LOCALAPPDATA', path.join(h, 'AppData', 'Local')),
    programfiles: env('ProgramFiles', 'C:\\Program Files'),
    programfilesx86: env('ProgramFiles(x86)', 'C:\\Program Files (x86)'),
    windows: windir, system: path.join(windir, 'System32'), systemx86: path.join(windir, 'SysWOW64'),
    commonapplicationdata: programData,
    startup: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    commonstartup: path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'),
    startmenu: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu'),
    programs: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  };
  return table[name.toLowerCase()] || null;
}

/** For each position: the quote it sits inside ("" = none). */
function quoteStates(text) {
  const states = [];
  let quote = '';
  for (const ch of text) {
    states.push(quote);
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    }
  }
  states.push(quote);
  return states;
}

/** Replace each match with value(match) + its path tail; quote it when it stands outside quotes. */
function subPath(pattern, text, value) {
  const states = quoteStates(text);
  return text.replace(pattern, (...args) => {
    const hasGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const groups = hasGroups ? args[args.length - 1] : {};
    const offset = hasGroups ? args[args.length - 3] : args[args.length - 2];
    const found = value(args[0], groups);
    if (found == null) return args[0];
    const full = found.toLowerCase() + (groups.tail || '');
    return states[offset] ? full : `"${full}"`;
  });
}

const EXPANSIONS = [
  [new RegExp(`\\$\\(\\s*\\$env:(?<name>[a-z_]\\w*(?:\\(x86\\))?)\\s*\\)${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$\\{env:(?<name>[^}]+)\\}${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$env:(?<name>[a-z_]\\w*(?:\\(x86\\))?)${TAIL}`, 'gi'), 'env'],
  [new RegExp(`%(?<name>[a-z_][\\w()]*)%${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$\\{?home\\}?(?![\\w:])${TAIL}`, 'gi'), 'home'],
  [new RegExp(`(?<![\\w~\\\\/.$-])~(?=[\\\\/]|$|[\\s'"\`),;|])${TAIL}`, 'g'), 'home'],
  [new RegExp(`\\[(?:system\\.)?environment\\]::getfolderpath\\(\\s*['"]?(?:\\[(?:system\\.)?environment\\+specialfolder\\]::)?(?<name>\\w+)['"]?\\s*\\)${TAIL}`, 'gi'), 'folder'],
];
const BASH_VAR = new RegExp(`\\$\\{?(?<name>[a-z_]\\w*)\\}?${TAIL}`, 'gi');

function expansionValue(kind, groups) {
  if (kind === 'home') return home();
  if (kind === 'folder') return specialFolder(groups.name);
  return envValue(groups.name);
}

const CHAR_CODE = /\[char\]\s*\(?\s*(0x[0-9a-f]+|\d{1,6})\s*\)?/gi;
const CONCAT = /(['"])([^'"\n]*)\1\s*\+\s*(['"])([^'"\n]*)\3/g;
const ASSIGNED = /\$(\w+)\s*=\s*('([^']*)'|"([^"]*)")/g;
const JOIN_PATH = /join-path((?:\s+(?:-(?:path|childpath|additionalchildpath)\s+)?(?:'[^']*'|"[^"]*"|[^\s()|;,'"]+))+)/gi;
const SHORT_NAME = /[a-z]:[\\/][^\s'"`|;,(){}<>]*~\d[^\s'"`|;,(){}<>]*/gi;
const BASH_CONTEXT = /\b(?:bash|sh|zsh|wsl)(?:\.exe)?\b/i;

function charFor(whole, raw) {
  const code = raw.toLowerCase().startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10);
  if (!Number.isFinite(code) || code > 0x10ffff) return whole;
  const ch = String.fromCodePoint(code);
  return ch === "'" ? `"${ch}"` : `'${ch}'`;
}

function joinParts(whole, args) {
  const parts = (args.match(/'[^']*'|"[^"]*"|[^\s'"]+/g) || [])
    .filter((p) => !p.startsWith('-'))
    .map((p) => p.replace(/^["']+|["']+$/g, ''));
  if (parts.length < 2) return whole;
  const joined = [parts[0].replace(/[\\/]+$/, ''), ...parts.slice(1).map((p) => p.replace(/^[\\/]+|[\\/]+$/g, ''))].join('\\');
  return `"${joined}"`;
}

function prefixRules() {
  const hosts = ['localhost', '127\\.0\\.0\\.1', '\\[?::1\\]?', '0\\.0\\.0\\.0'];
  const name = env('COMPUTERNAME');
  if (name) hosts.push(escapeRe(name.toLowerCase()));
  return [
    [/(?:microsoft\.powershell\.core\\)?filesystem::/gi, ''],
    [/[\\/]{2}[?.][\\/]unc[\\/]/gi, '\\\\'],
    [/[\\/]{2}[?.][\\/](?=[a-z]:)/gi, ''],
    [new RegExp(`[\\\\/]{2}(?:${hosts.join('|')})(?:@ssl)?(?:@\\d+)?[\\\\/]([a-z])\\$(?=[\\\\/]|$|[\\s'"\`),;|])`, 'gi'), '$1:'],
  ];
}

/** raw: case-folded original; norm: deobfuscated + expanded (quotes kept); bare: norm without quotes and carets. */
function views(command, bash = false) {
  const raw = String(command || '').toLowerCase();
  const isBash = bash || BASH_CONTEXT.test(raw);
  let text = raw.replace(/`([\s\S])/g, '$1'); // PowerShell escapes: i`ex -> iex
  text = text.replace(/(?<=\w)(?:''|"")(?=\w)/g, ''); // i''ex / p""owershell
  text = text.replace(CHAR_CODE, charFor);
  for (let i = 0; i < 64; i += 1) {
    const collapsed = text.replace(CONCAT, (_m, _q1, a, _q2, b) => {
      const body = a + b;
      return body.includes("'") ? `"${body}"` : `'${body}'`;
    });
    if (collapsed === text) break;
    text = collapsed;
  }
  for (const [pattern, kind] of EXPANSIONS) {
    text = subPath(pattern, text, (_m, groups) => expansionValue(kind, groups));
  }
  if (isBash) text = subPath(BASH_VAR, text, (_m, groups) => envValue(groups.name));
  // `$p = 'C:\Users\me'; Remove-Item $p` -> the literal
  const values = new Map();
  for (const m of text.matchAll(ASSIGNED)) values.set(m[1], m[3] !== undefined ? m[3] : m[4]);
  for (const [name, value] of values) {
    const re = new RegExp(`\\$${escapeRe(name)}\\b(?!\\s*=(?!=))${TAIL}`, 'g');
    text = subPath(re, text, () => value);
  }
  for (const [pattern, replacement] of prefixRules()) text = text.replace(pattern, replacement);
  text = text.replace(JOIN_PATH, joinParts);
  text = subPath(SHORT_NAME, text, (m) => longPath(m));
  text = text.replace(/:+\$data\b/g, ''); // NTFS stream name: .env::$DATA
  const bare = text.replace(/['"^]/g, '');
  const all = [...new Set([raw, text, bare])];
  return { raw, norm: text, bare, bash: isBash, all, slashed: [...new Set(all.map((v) => v.replace(/\//g, '\\')))] };
}

// ── Paths inside a command ────────────────────────────────────────────────────────────────

const PATH_TOKEN = /"([^"]*)"|'([^']*)'|([^\s,()'"{}|;<>]+)/g;
const tokenOf = (m) => (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);

/** One command argument as a comparable absolute path ("" = not an absolute path). */
function cleanPath(token, bash) {
  let text = token.trim().replace(/^-\w+:/, '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!text) return '';
  text = text.replace(/\//g, '\\');
  if (IS_WINDOWS) {
    const bashDrive = text.match(/^\\(mnt\\|cygdrive\\)?([a-z])(\\.*)?$/i);
    if (bashDrive && (bashDrive[1] || bashDrive[3] || bash)) text = `${bashDrive[2]}:${bashDrive[3] || '\\'}`;
  }
  if (!(/^[a-z]:/i.test(text) || text.startsWith('\\\\') || (!IS_WINDOWS && text.startsWith('\\')))) return '';
  text = winNormpath(longPath(text));
  text = text.replace(/(\\\*(?:\.\*)?)+$/, '');
  text = text.replace(/\\+$/, '').toLowerCase();
  // POSIX: "/" and "/*" are the whole disk. Stripped they would read as "no path at all".
  return text || (IS_WINDOWS ? '' : '\\');
}

function pathTokens(segment, bash) {
  const out = [];
  for (const source of [segment, segment.replace(/['"]/g, ' ')]) {
    for (const m of source.matchAll(PATH_TOKEN)) {
      const p = cleanPath(tokenOf(m), bash);
      if (p && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

/** Split on separators that are not inside quotes (longest separator first). */
function splitUnquoted(text, separators) {
  const out = [];
  let current = '';
  let quote = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else {
      const hit = separators.find((sep) => text.startsWith(sep, i));
      if (hit) {
        out.push(current);
        current = '';
        i += hit.length;
        continue;
      }
    }
    current += ch;
    i += 1;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}

const shellStatements = (text) => splitUnquoted(text, ['&&', '||', ';', '\n', '\r']);
const pipeline = (statement) => splitUnquoted(statement, ['|']);

// ── Core folders: never deleted whole ─────────────────────────────────────────────────────

const FILTERED = /-filter\b|-include\b|-exclude\b|\bwhere(?:-object)?\b|\?\s*\{|[*?]/i;

function wipesARoot(v) {
  for (const statement of shellStatements(v.norm)) {
    const segments = pipeline(statement);
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const mirror = MIRROR.test(segment);
      if (!(DELETE.test(segment) || mirror || GIT_CLEAN.test(segment))) continue;
      const paths = pathTokens(segment, v.bash);
      let targets = mirror ? paths.slice(1, 2) : paths;
      for (const source of segments.slice(0, index)) { // Get-ChildItem C:\Users\me | Remove-Item
        if (!FILTERED.test(source)) targets = targets.concat(pathTokens(source, v.bash));
      }
      if (targets.some(coreFolder)) return true;
    }
  }
  return false;
}

// ── Writes that change Windows, Jarvis, or what runs at sign-in ───────────────────────────

const PROFILE_FILE = /\\(?:windows)?powershell\\(?:[\w.]*_)?profile\.ps1$/i;
const STARTUP_DIR = /\\start menu\\programs\\startup(?:\\|$)/i;

// The user's Claude Code settings, hooks and scheduled prompts (~/.claude, ~/.claude.json): writing there
// would plant something that runs later (same rule as the engine's safety.py, E-15).
const claudeConfig = (p) => {
  const base = norm(home());
  return inside(p, `${base}\\.claude`) || p === `${base}\\.claude.json`;
};

// Linux / macOS: what runs by itself at sign-in or in every new terminal.
const POSIX_STARTUP = /\\\.config\\(?:autostart|systemd\\user)(?:\\|$)|\\library\\launchagents(?:\\|$)|\\\.(?:bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|xprofile|xinitrc|xsessionrc|pam_environment)$|\\\.config\\fish\\config\.fish$/i;

function writeProtected(p) {
  if (!p) return false;
  if (STARTUP_DIR.test(p) || PROFILE_FILE.test(p)) return true;
  if (!IS_WINDOWS && POSIX_STARTUP.test(p)) return true;
  if (claudeConfig(p)) return true;
  if (engineDirs().some((folder) => inside(p, folder))) return true;
  if (tempExempt(p)) return false;
  return systemTrees().some((folder) => inside(p, folder));
}

const WRITE_VERB = rx('i', AT_COMMAND,
  /(set-content|sc|add-content|ac|out-file|tee-object|tee|new-item|ni|md|mkdir|copy-item|copy|cp|cpi|move-item|move|mv|mi|rename-item|ren|rni|xcopy|robocopy|expand-archive|mklink|icacls|takeown)(?![\w-])/,
  /|\[(?:system\.)?io\.file\]::(write|append|copy|move|create|replace)\w*/);
const COPY_VERBS = new Set(['copy-item', 'copy', 'cp', 'cpi', 'move-item', 'move', 'mv', 'mi', 'xcopy', 'robocopy', 'expand-archive']);
const DESTINATION = /-destination(?:path)?\s*[:\s]\s*("[^"]*"|'[^']*'|[^\s,()|;]+)/i;
const REDIRECT = /(?<![<\w-])\d?>>?\s*("[^"]*"|'[^']*'|[^\s|;&()]+)/g;

/** Is the first argument of a copy / move (flags skipped) an absolute path `pathTokens` would list? */
function copySourceIsPath(args, bash) {
  for (const m of args.matchAll(PATH_TOKEN)) {
    const token = tokenOf(m);
    if (token.startsWith('-') || (!bash && /^\/[a-z0-9]+(?::\S*)?$/i.test(token))) continue; // -Recurse, -r, xcopy /y
    return Boolean(cleanPath(token, bash));
  }
  return true;
}

function writesProtected(v) {
  for (const statement of shellStatements(v.norm)) {
    for (const segment of pipeline(statement)) {
      for (const m of segment.matchAll(REDIRECT)) {
        if (m[1].includes('$profile') || writeProtected(cleanPath(m[1], v.bash))) return true;
      }
      const verb = segment.match(WRITE_VERB);
      if (!verb) continue;
      if (segment.includes('$profile')) return true;
      const name = (verb[1] || verb[2] || '').toLowerCase();
      const destination = segment.match(DESTINATION);
      let targets;
      if (destination) targets = [cleanPath(destination[1], v.bash)];
      else if (COPY_VERBS.has(name)) {
        // The first path is the source, unless the source is relative ("cp x.desktop ~/.config/autostart/").
        targets = pathTokens(segment, v.bash);
        if (copySourceIsPath(segment.slice(verb.index + verb[0].length), v.bash)) targets = targets.slice(1);
      }
      else targets = pathTokens(segment, v.bash);
      if (targets.some(writeProtected)) return true;
    }
  }
  return false;
}

// ── Secrets ───────────────────────────────────────────────────────────────────────────────

// Names that are secret wherever they appear after a path separator ("\Login Data", "\Cookies").
const SECRET_PATH_ONLY = [
  /login data(?:-journal| for account)?/, /web data(?:-journal)?/, /local state/, /cookies(?:-journal|\.sqlite)?/,
  /logins\.json/, /key[34]\.db/, /signons\.sqlite/, /wallet\.dat/,
];
const SECRET_ANYWHERE = [
  /\.ssh\\id_[^\\\s'"`,;|)]*(?<!\.pub)/, /id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?/, /\.git-credentials/, /[._]netrc/,
  /\.docker\\config\.json/, /gh\\hosts\.yml/, /\.credentials\.json/, /\.aws\\credentials/, /voice_beta\.json/,
  // the app's own key files under %APPDATA%
  /(?:secret|groq|openai|openrouter|gemini|elevenlabs|deepgram|anthropic)_key\.json/,
  /jarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert)\.json/,
  /system32\\config\\(?:sam|system|security)/, /[^\\\s'"`,;|()]*\.kdbx/,
];
// Generic names: secret only when something reads / copies them.
const SECRET_READ_ONLY = [
  /\.env(?:\.(?!example\b|sample\b|template\b|dist\b|defaults?\b)[\w.-]+)?/, /credentials(?:\.json)?/,
  /\.npmrc/, /\.pypirc/, /\.kube\\config/, /[^\\\s'"`,;|()]*\.(?:pem|pfx|p12|ppk)/,
];
const alt = (list) => list.map(src).join('|');
const END = /(?=$|[\s'"`),;|>:*?\]])/;
const SECRET_IN_SHELL = rx('im',
  String.raw`\\(?:`, alt(SECRET_PATH_ONLY), ')', END,
  String.raw`|(?:^|(?<=[\\\s'"(=,:;|>]))(?:`, alt(SECRET_ANYWHERE), ')', END);
const SECRET_IF_READ = rx('im',
  String.raw`(?:^|(?<=[\\\s'"(=,:;|>]))(?:`, alt(SECRET_READ_ONLY), ')', END,
  /|\\\.ssh(?=$|[\s'"`),;|]|\\\*|\\\?)/, // the whole .ssh folder (Get-ChildItem ~\.ssh | Get-Content)
  /|\\\.(?:aws|gnupg|azure)(?=$|[\s'"`),;|]|\\\*)/);
const READER = /\b(?:get-content|gc|type|cat|more|less|head|tail|select-string|sls|findstr|grep|rg|copy-item|copy|cp|cpi|move-item|move|mv|mi|format-hex|fhx|import-csv|import-clixml|xcopy|robocopy|compress-archive|tar|7z|notepad|code|start|invoke-item|ii|scp|curl|iwr|irm|invoke-webrequest|invoke-restmethod|base64|certutil|strings|od|xxd|nl|awk|sed|sort|get-filehash|readalltext|readallbytes|readalllines|openread|opentext|streamreader|send-mailmessage|out-printer)\b/i;
const SECRET_NAMES = [
  'login data', 'cookies', 'web data', 'local state', 'logins.json', 'key4.db', 'key3.db', 'cookies.sqlite',
  'wallet.dat', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', '.env', '.env.local', '.env.production',
  '.git-credentials', '.netrc', '_netrc', '.npmrc', '.pypirc', 'voice_beta.json', 'secret_key.json', 'openai_key.json',
  'groq_key.json', 'openrouter_key.json', 'gemini_key.json', '.credentials.json', 'credentials', 'credentials.json',
];

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if (ch === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close < 0) out += '\\[';
      else {
        let body = glob.slice(i + 1, close);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        out += `[${body.replace(/\\/g, '\\\\')}]`;
        i = close;
      }
    } else out += escapeRe(ch);
  }
  return new RegExp(`^${out}$`);
}

/** A wildcard name that reaches a secret file: `Login*`, `Cook*`, `.env*`, `id_*` (not `*` or `*.txt`). */
function wildcardSecret(name) {
  const n = name.trim().replace(/^["']+|["']+$/g, '').toLowerCase();
  const first = n.search(/[*?[]/);
  if (first < 2) return false;
  try {
    const re = globToRegExp(n);
    return SECRET_NAMES.some((secret) => re.test(secret));
  } catch {
    return false;
  }
}

function shellSecret(v) {
  for (const view of v.slashed) {
    if (SECRET_IN_SHELL.test(view)) return true;
    if (!READER.test(view)) continue;
    if (SECRET_IF_READ.test(view)) return true;
    for (const m of view.matchAll(PATH_TOKEN)) {
      const token = tokenOf(m).replace(/\\+$/, '');
      if (wildcardSecret(token.slice(token.lastIndexOf('\\') + 1))) return true;
    }
  }
  return false;
}

// ── The check ─────────────────────────────────────────────────────────────────────────────

const deny = (rule, reason) => ({ allowed: false, rule, reason });

/**
 * @param {unknown} command PowerShell / cmd text (or a POSIX shell line with `{ bash: true }`)
 * @param {{ bash?: boolean }} [options]
 * @returns {{ allowed: boolean, reason?: string, rule?: string }}
 */
function checkCommand(command, options = {}) {
  if (typeof command !== 'string') return deny('not-a-string', 'the command must be text');
  if (command.length > MAX_COMMAND_LENGTH) {
    return deny('too-long', `the command is longer than ${MAX_COMMAND_LENGTH} characters`);
  }
  if (command.includes('\0')) return deny('nul-byte', 'the command contains a NUL character');
  let v;
  try {
    v = views(command, Boolean(options.bash));
    for (const [rule, pattern, why] of NEVER) {
      if (v.all.some((view) => pattern.test(view))) return deny(rule, why);
    }
    if (v.bash && [v.raw, v.bare].some((view) => BASH_SECRET_ENV.test(view))) return deny('env-secrets', WHY.envSecrets);
    if ([v.norm, v.bare].some(downloadsAndRuns)) return deny('download-and-run', WHY.remoteCode);
    if (shellSecret(v)) return deny('secret-file', WHY.secrets);
    if (wipesARoot(v)) return deny('core-folder', WHY.coreFolder);
    if (writesProtected(v)) return deny('protected-write', WHY.protectedWrite);
  } catch (error) {
    // A rule that throws must not turn into "allowed".
    return deny('check-failed', `the safety check could not read the command (${error.message})`);
  }
  return { allowed: true };
}

/** The deobfuscated, expanded form of a command (lower case). Exposed for tests. */
function normalizeCommand(command, bash = false) {
  return views(command, bash).norm;
}

module.exports = { checkCommand, normalizeCommand, MAX_COMMAND_LENGTH };
