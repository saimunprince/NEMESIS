// The app's own quick-command matcher (src/renderer/services/quickCommands.ts), run on text lines
// for the voice benchmark's command accuracy. Nothing is copied: the TypeScript file is loaded as
// it is (Node's type stripping, 22.18+ / 23.6+), so the bench always scores the matcher the app ships.
//
//   node tools/voice-bench/intent.mjs < lines.json     (a JSON array of strings)
//   -> a JSON array of route labels, one per line:
//      brain | quick:key/<id> | quick:site/<id> | quick:app/<id> | quick:<kind> (time, date, lock ...)
//
// The assistant's name is the factory "Jarvis" (no window here), as on a fresh install.
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MATCHER = path.resolve(HERE, '..', '..', 'src', 'renderer', 'services', 'quickCommands.ts');

let hooked = false;
function hookTypeScript() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    // The renderer imports without extensions ('./correction'): try the .ts file.
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if (specifier.startsWith('.') && !path.extname(specifier)) return next(`${specifier}.ts`, context);
        throw error;
      }
    },
    load(url, context, next) {
      if (url.endsWith('.ts')) {
        const loaded = next(url, { ...context, format: 'module-typescript' });
        return { ...loaded, format: 'module-typescript' };
      }
      return next(url, context);
    },
  });
}

/** QuickCommand (or null) -> route label. */
export function labelOf(command) {
  if (!command) return 'brain';
  if (command.kind === 'key') return `quick:key/${command.id}`;
  if (command.kind === 'site') return `quick:site/${command.id}`;
  if (command.kind === 'app') return `quick:app/${command.id}`;
  // time, date, lock, and any kind the matcher learns later that has no id.
  return typeof command.kind === 'string' ? `quick:${command.kind}` : 'brain';
}

export async function loadMatcher() {
  hookTypeScript();
  const mod = await import(pathToFileURL(MATCHER).href);
  return (line) => labelOf(mod.parseQuickCommand(String(line ?? '')));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lines = JSON.parse((await readStdin()) || '[]');
  if (!Array.isArray(lines)) throw new Error('expected a JSON array of strings');
  const route = await loadMatcher();
  process.stdout.write(JSON.stringify(lines.map(route)));
}
