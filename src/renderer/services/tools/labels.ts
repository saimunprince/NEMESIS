/** A short label for an app tool's line in the chat (when the engine sent no activity line of its own). */
const LABELS: Record<string, string> = {
  remember: 'Saving to memory',
  recall: 'Checking memory',
  forget: 'Forgetting a memory',
  correct_memory: 'Correcting a memory',
  follow_up: 'Noting a follow-up',
  manage_notes: 'Working with notes',
  manage_tasks: 'Working with to-dos',
  web_search: 'Searching the web',
  take_screenshot: 'Looking at the screen',
  clipboard_read: 'Reading the clipboard',
  clipboard_write: 'Copying to the clipboard',
  send_notification: 'Sending a notification',
  play_media: 'Finding the video',
  media_control: 'Controlling the music',
  show_visual: 'Visual Hub',
  open_info_panel: 'Info panel',
  show_screen: 'Opening a screen',
  switch_character: 'Switching character',
};

export function toolLabel(name: string): string {
  return LABELS[name] || (name ? name.replace(/_/g, ' ') : 'Tool');
}
