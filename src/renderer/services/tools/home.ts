import { brief, fail, ok, type ObjectSchema, type ToolSpec } from './types';
import { homeAction as homeActionIpc, homeState as homeStateIpc, type HomeEntity, type HomeFail } from '../homeAssistant';

/**
 * Smart home tools → the main process (electron/services/home-assistant.js), which calls the
 * user's own Home Assistant. Only devices inside the allowlist the user set in Settings → Smart
 * home are seen or changed; only the fixed actions below exist (the brain never names a Home
 * Assistant service). Locks, alarms, covers (garage doors), heating / cooling and scenes change
 * only after the user presses Approve on the approval banner, every time — main asks, not this
 * page and not the brain. While a call runs, the privacy strip shows "Smart home".
 */

/** The approval (40 s in main) plus the request itself, inside the engine's 90 s wait. */
const APPROVAL_WAIT_MS = 85_000;

/** Every action there is (electron/services/home-assistant.js ALL_ACTIONS; a node test keeps them equal). */
export const HOME_ACTIONS = [
  'alarm_arm_away',
  'alarm_arm_home',
  'alarm_arm_night',
  'alarm_disarm',
  'close_cover',
  'lock',
  'media_next_track',
  'media_pause',
  'media_play',
  'media_previous_track',
  'media_stop',
  'open_cover',
  'set_cover_position',
  'set_hvac_mode',
  'set_percentage',
  'set_temperature',
  'stop_cover',
  'toggle',
  'turn_off',
  'turn_on',
  'unlock',
  'volume_mute',
  'volume_set',
] as const;

export const HOME_DOMAINS = ['light', 'switch', 'media_player', 'fan', 'climate', 'lock', 'alarm_control_panel', 'cover', 'scene', 'sensor', 'binary_sensor'] as const;

const REFUSALS: Record<string, string> = {
  locked: 'Jarvis is locked; nothing was read or changed. Tell the user to unlock first.',
  not_configured: 'Home Assistant is not connected. Tell the user they can connect it in Settings → Smart home. Do not guess the state of their home.',
  not_allowed: 'That device is not one Jarvis may see or control (or it does not exist). Call home_state to see what is allowed; the user can change the list in Settings → Smart home.',
  read_only: 'Jarvis may only see that device, not change it. Tell the user they can allow changes in Settings → Smart home.',
  declined: 'The user did not approve it on screen (or did not answer in time), so it was NOT done. Do not try again unless they ask.',
  action_invalid: 'That action does not exist for this kind of device. Use one that fits its domain (see the home_action description).',
  value_invalid: 'The value or option is not valid for this action (see the home_action description).',
  entity_invalid: 'That is not an entity id. Use the id from home_state, like light.kitchen.',
  unauthorized: 'Home Assistant did not accept the access token. Tell the user to enter a new one in Settings → Smart home.',
  network: 'Home Assistant could not be reached on the network. Tell the user; it may be off, or this PC may be on another network.',
  timeout: 'Home Assistant did not answer in time. Tell the user.',
  not_allowed_channel: 'Smart home is not available in this version of the app.',
  no_bridge: 'Smart home is not available here.',
};

function refusal(res: HomeFail): string {
  // An IPC channel the app does not have yet comes back as 'not_allowed' with the preload's message.
  if (res.code === 'not_allowed' && /allowlist|handler/i.test(res.message ?? '')) return REFUSALS.not_allowed_channel;
  return REFUSALS[res.code] ?? res.message ?? `It did not work (${res.code}).`;
}

const MODE_NOTE: Record<string, string> = {
  control: 'can change',
  approve: 'changes need the user\'s Approve on screen',
  read: 'see only',
};

export function entityLine(e: HomeEntity): string {
  const info = Object.entries(e.info ?? {})
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  return `- ${e.name} (${e.id})${e.area ? ` [${e.area}]` : ''}: ${e.state || 'unknown'}${info ? `; ${info}` : ''} — ${MODE_NOTE[e.mode] ?? e.mode}`;
}

export const homeState: ToolSpec = {
  name: 'home_state',
  description:
    'See the user\'s smart-home devices through their Home Assistant: "are the lights on?", "is the front door locked?", "how warm is it in the hall?". ' +
    'Only the devices the user allowed in Settings are listed, each with its entity id, area, state and whether Jarvis may change it. ' +
    'Narrow with query (words in the name), area, domain or entity. Call this before home_action to get the exact entity id.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Words in the device name, like "kitchen light".', maxLength: 200 },
      area: { type: 'string', description: 'An area (room) name as Home Assistant has it.', maxLength: 100 },
      domain: { type: 'string', enum: HOME_DOMAINS, description: 'Only this kind of device.' },
      entity: { type: 'string', description: 'One entity id, like lock.front_door.', maxLength: 170 },
      max: { type: 'integer', minimum: 1, maximum: 60, description: 'At most this many devices (default 30).' },
    },
  } as ObjectSchema,
  async run(args, { ipc }) {
    const res = await homeStateIpc(ipc, {
      ...(args.query ? { query: String(args.query) } : null),
      ...(args.area ? { area: String(args.area) } : null),
      ...(args.domain ? { domain: String(args.domain) } : null),
      ...(args.entity ? { entity: String(args.entity) } : null),
      ...(args.max !== undefined ? { max: Number(args.max) } : null),
    });
    if (!res.ok) return fail(refusal(res), brief(res.code));
    if (!res.entities.length) {
      const why = res.visible === 0 ? 'No devices are allowed for Jarvis yet (or Home Assistant has none of the allowed kinds). The user can choose them in Settings → Smart home.' : 'No allowed device matches that. Try without the filter.';
      return ok(why, 'No matching devices');
    }
    const head = res.matched > res.entities.length ? `${res.entities.length} of ${res.matched} matching devices:` : `${res.entities.length} device${res.entities.length === 1 ? '' : 's'}:`;
    return ok(`${head}\n${res.entities.map(entityLine).join('\n')}`, `${res.entities.length} smart-home device${res.entities.length === 1 ? '' : 's'}`);
  },
};

export const homeAction: ToolSpec = {
  name: 'home_action',
  description:
    'Change one smart-home device the user allowed, through their Home Assistant: "turn off the kitchen light", "pause the TV". Get the entity id from home_state first. ' +
    'Actions by kind: light turn_on (value = brightness 1-100, optional) / turn_off / toggle; switch turn_on / turn_off / toggle; fan turn_on / turn_off / toggle / set_percentage (value 0-100); ' +
    'media_player turn_on / turn_off / media_play / media_pause / media_stop / media_next_track / media_previous_track / volume_set (value 0-100) / volume_mute (option "on" or "off"); ' +
    'climate turn_on / turn_off / set_temperature (value in the unit Home Assistant uses, °C or °F) / set_hvac_mode (option off, heat, cool, heat_cool, auto, dry, fan_only); lock lock / unlock; ' +
    'alarm_control_panel alarm_arm_home / alarm_arm_away / alarm_arm_night / alarm_disarm; cover open_cover / close_cover / stop_cover / set_cover_position (value 0-100); scene turn_on. ' +
    'Locks, alarms, covers and garage doors, heating / cooling and scenes happen only after the user presses Approve on screen, every time. Never call it for something the user did not ask for.',
  parameters: {
    type: 'object',
    properties: {
      entity: { type: 'string', description: 'The entity id from home_state, like light.kitchen.', maxLength: 170 },
      action: { type: 'string', enum: HOME_ACTIONS, description: 'What to do (must fit the device kind).' },
      value: { type: 'number', minimum: 0, maximum: 100, description: 'A number for brightness, percentage, volume, position (0-100) or temperature.' },
      option: { type: 'string', maxLength: 20, description: 'A word for set_hvac_mode or volume_mute.' },
    },
    required: ['entity', 'action'],
  } as ObjectSchema,
  timeoutMs: APPROVAL_WAIT_MS,
  async run(args, { ipc }) {
    const res = await homeActionIpc(ipc, {
      entity: String(args.entity ?? ''),
      action: String(args.action ?? ''),
      ...(args.value !== undefined ? { value: Number(args.value) } : null),
      ...(args.option ? { option: String(args.option) } : null),
    });
    if (!res.ok) return fail(refusal(res), brief(res.code === 'declined' ? 'Not approved' : res.code));
    const now = res.entity ? `Now: ${entityLine(res.entity).slice(2)}` : 'Home Assistant took the request; the new state could not be read back.';
    return ok(`Done${res.approved ? ' (the user approved it on screen)' : ''}. ${now}`, brief(`${res.entity?.name ?? String(args.entity)}: ${String(args.action).replace(/_/g, ' ')}`));
  },
};

export const HOME_TOOLS: readonly ToolSpec[] = [homeState, homeAction];
