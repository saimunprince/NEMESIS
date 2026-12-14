/** Line icons drawn for this interface (24-unit grid, 1.8 stroke, currentColor). */
const PATHS = {
  mic: 'M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3Z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21 M8.5 21h7',
  micOff: 'M15 10V6.5a3 3 0 0 0-5.6-1.5 M9 9v2.5a3 3 0 0 0 4.9 2.3 M5.5 11a6.5 6.5 0 0 0 10.4 5.2 M18.5 11c0 .8-.1 1.5-.4 2.2 M12 17.5V21 M8.5 21h7 M4 4l16 16',
  send: 'M4.5 12 19.5 4.5 15 19.5l-3.2-6.3L4.5 12Z M11.8 13.2 19.5 4.5',
  stop: 'M7 7h10v10H7z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M12 2.8v2.4 M12 18.8v2.4 M2.8 12h2.4 M18.8 12h2.4 M5.5 5.5l1.7 1.7 M16.8 16.8l1.7 1.7 M5.5 18.5l1.7-1.7 M16.8 7.2l1.7-1.7',
  plus: 'M12 5v14 M5 12h14',
  hangup: 'M3.5 14.5c4.8-4.6 12.2-4.6 17 0l-2.2 2.6-3.3-1.4v-2.3a9.6 9.6 0 0 0-6 0v2.3l-3.3 1.4-2.2-2.6Z',
  back: 'M10 6l-6 6 6 6 M4 12h16',
  close: 'M6 6l12 12 M18 6 6 18',
  chat: 'M5 5h14v10H9.5L5 19V5Z',
  pulse: 'M3 12h4l2-5 4 10 2-5h6',
  check: 'M5 12.5 10 17.5 19 7',
  alert: 'M12 4 21 19H3L12 4Z M12 10v4 M12 16.8v.2',
  refresh: 'M19 12a7 7 0 1 1-2.1-5 M19 4.5V8h-3.5',
  spark: 'M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6 6l2.5 2.5 M15.5 15.5 18 18 M6 18l2.5-2.5 M15.5 8.5 18 6',
  memory: 'M12 4.5a7.5 7.5 0 1 0 7.5 7.5 M12 8.5a3.5 3.5 0 1 0 3.5 3.5 M12 12h8.5 M17.5 9l3 3-3 3',
  skill: 'M14.5 4.5 19.5 9.5 9.5 19.5H4.5v-5L14.5 4.5Z M12 7l5 5',
  person: 'M12 4a3.8 3.8 0 1 1 0 7.6A3.8 3.8 0 0 1 12 4Z M4.5 20c.8-3.6 3.8-5.8 7.5-5.8s6.7 2.2 7.5 5.8',
  pin: 'M9 4h6l-1 6 3 3H7l3-3-1-6Z M12 13v7',
  trash: 'M5 7h14 M10 4h4 M7 7l1 12.5h8L17 7 M10.5 10.5v6 M13.5 10.5v6',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Z M15.5 15.5 20 20',
  edit: 'M5 19h4l10-10-4-4L5 15v4Z M13 7l4 4',
  folder: 'M4 6.5h6l2 2h8v10H4V6.5Z',
  visual: 'M3.5 5h17v12h-17z M8 21h8 M12 17v4 M7 13.5l3-3.5 2.5 2.5 2-2 2.5 3',
  globe: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M3.5 12h17 M12 3.5c2.4 2.3 3.5 5.2 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.2-3.5-8.5s1.1-6.2 3.5-8.5Z',
  note: 'M6 3.5h8.5L19 8v12.5H6z M14 3.5V8.5h5 M9 12.5h7 M9 16h5',
  todo: 'M4.5 5.5h5v5h-5z M5.8 8l1.2 1.2L9 6.8 M4.5 14h5v5h-5z M13 8h7 M13 16.5h7',
  lock: 'M7 10.5V8a5 5 0 0 1 10 0v2.5 M5.5 10.5h13v9.5h-13z M12 14.5v2',
  minus: 'M6 12h12',
  calendar: 'M5 6.5h14v13H5z M5 10.5h14 M8.5 4v4 M15.5 4v4',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z M12 8v4.5l3 1.8',
  desktop: 'M3.5 5h17v11h-17z M9 20h6 M12 16v4 M7.5 12.5h4',
  chevLeft: 'M14.5 6l-6 6 6 6',
  chevRight: 'M9.5 6l6 6-6 6',
  copy: 'M9 9h10.5v10.5H9z M15 9V4.5H4.5V15H9',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19.5h14',
  palette: 'M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-1 2-2 0-1.2-.9-1.6-.9-2.6 0-1 .8-1.7 1.9-1.7h2a3.5 3.5 0 0 0 3.5-3.5c0-3.8-3.8-7.2-8.5-7.2Z M7.6 12.3v.1 M9.4 8.3v.1 M13.8 7.3v.1',
  key: 'M8 12.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z M10.5 13.5 20 4 M16 8l2.5 2.5 M13.5 10.5l2 2',
  chip: 'M7 7h10v10H7z M10 10h4v4h-4z M9.5 3.5V7 M14.5 3.5V7 M9.5 17v3.5 M14.5 17v3.5 M3.5 9.5H7 M3.5 14.5H7 M17 9.5h3.5 M17 14.5h3.5',
  shield: 'M12 3.5 19 6v5.5c0 4.2-2.8 7.4-7 9-4.2-1.6-7-4.8-7-9V6l7-2.5Z M9 12l2.2 2.2L15 10.5',
  bell: 'M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14l1.5-2Z M10 20.5h4',
  power: 'M12 3.5v8 M7.2 6.8a7 7 0 1 0 9.6 0',
  sliders: 'M4 7h9 M17 7h3 M15 5v4 M4 12h3 M11 12h9 M9 10v4 M4 17h11 M19 17h1 M17 15v4',
  hand: 'M8 12.5V6.5a1.5 1.5 0 0 1 3 0V11 M11 11V5a1.5 1.5 0 0 1 3 0v6 M14 11V6.5a1.5 1.5 0 0 1 3 0V14c0 4-1.6 6.5-5 6.5-2.2 0-3.6-1-4.6-2.8L4.4 13a1.5 1.5 0 0 1 2.4-1.8L8 12.5',
  card: 'M3.5 6.5h17v11h-17z M3.5 10.5h17 M7 14.5h4',
  phone: 'M8 3.5h8v17H8z M11 17.5h2',
  mail: 'M3.5 6h17v12h-17z M3.5 7l8.5 6 8.5-6',
  home: 'M4 11.5 12 4.5l8 7 M6.5 10v9.5h11V10 M10 19.5v-5h4v5',
  plug: 'M9 3.5v5 M15 3.5v5 M6.5 8.5h11v3a5.5 5.5 0 0 1-11 0v-3Z M12 17v3.5',
  info: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M12 11v5.5 M12 7.8v.2',
  cloud: 'M7.5 18.5a4 4 0 0 1-.6-7.96 5.5 5.5 0 0 1 10.6 1.5A3.25 3.25 0 0 1 17 18.5H7.5Z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
