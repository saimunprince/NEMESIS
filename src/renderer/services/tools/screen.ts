import { fail, ok, type ToolSpec } from './types';
import { SCREENS, SETTINGS_PARTS, sendUiCommand, type ScreenId, type SettingsPart } from '../uiCommands';

const TITLES: Record<ScreenId, string> = {
  home: 'the main screen',
  visual: 'the Visual Hub',
  world: 'World',
  notes: 'Notes',
  todos: 'To-dos',
  routines: 'Routines',
  memory: 'Memory',
  skills: 'Skills',
  character: 'Character',
  status: 'Status',
  settings: 'Settings',
};

/** `show_screen` → the app shell opens that screen. It shows what is already there; it changes no data. */
export const showScreen: ToolSpec = {
  name: 'show_screen',
  description:
    'Open one of this app\'s own screens for the user when they ask to see it ("show my memory", "open settings", "go back"): ' +
    'home (the main screen with the core), visual, world, notes, todos, routines, memory, skills, character, status, settings. ' +
    'For settings, "part" may name the section. It only changes what is on screen. Do not use it to answer a question about the content; read the data with the proper tool for that.',
  parameters: {
    type: 'object',
    properties: {
      screen: { type: 'string', enum: SCREENS, description: 'Which screen to open.' },
      part: { type: 'string', enum: SETTINGS_PARTS, description: 'Settings section (only with screen "settings").' },
    },
    required: ['screen'],
  },
  async run(args) {
    const screen = String(args.screen) as ScreenId;
    const part = screen === 'settings' && args.part ? (String(args.part) as SettingsPart) : undefined;
    if (!sendUiCommand({ screen, part })) return fail('The screen could not be opened: the interface did not answer. Tell the user plainly.', 'Screen not opened');
    return ok(`${TITLES[screen]} is open on their screen now. Say so in a few words.`, `Opened ${TITLES[screen]}`);
  },
};
