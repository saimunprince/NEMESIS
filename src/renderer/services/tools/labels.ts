// Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).
//
// The chat's one-line summary for an app tool call when the engine sent no activity line itself.

const PHRASES: Readonly<Record<string, string>> = Object.freeze({
  remember: 'Noting this down',
  recall: 'Looking through what I know',
  forget: 'Letting that memory go',
  correct_memory: 'Fixing a stored fact',
  follow_up: 'Setting a follow-up',
  manage_notes: 'Working on your notes',
  manage_tasks: 'Updating your task list',
  web_search: 'Looking it up online',
  take_screenshot: 'Capturing the screen',
  clipboard_read: 'Reading what you copied',
  clipboard_write: 'Putting text on the clipboard',
  send_notification: 'Sending a notice',
  play_media: 'Starting playback',
  media_control: 'Adjusting playback',
  show_visual: 'Opening it in Visual Hub',
  open_info_panel: 'Bringing up the info panel',
  show_screen: 'Showing a screen',
  switch_character: 'Changing persona',
});

export function toolLabel(name: string): string {
  if (!name) return 'Tool';
  if (Object.prototype.hasOwnProperty.call(PHRASES, name)) return PHRASES[name];
  return name.split('_').join(' ');
}
