import { language, loadLanguage } from './i18n';

// The page's first script. It loads the interface language's strings, then the app (main.tsx), so
// strings read while the app's modules load are already in the right language. English is built
// in; Bangla is a file of its own. If that file cannot be read the app still starts, in English.
void loadLanguage(language())
  .catch(() => undefined)
  .then(() => import('./main'));
