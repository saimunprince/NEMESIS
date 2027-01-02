import { bn } from './bn';
import { bnScreens } from './bn-screens';
import { bnGeo } from './bn-geo';
import { bnBrowser } from './bn-browser';
import type { Table } from './index';

/**
 * The Bangla table: exactly the keys of the English one (the type makes a missing string a build
 * error). Its own file so that an English interface never loads it; see loadLanguage in index.ts.
 */
export const bangla: Table = { ...bn, ...bnScreens, ...bnGeo, ...bnBrowser };
