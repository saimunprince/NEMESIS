/**
 * The cockpit's look shown by itself: one status panel beside the Jarvis orb, in English and in
 * Bangla, with the dial and the clock (plan wave 1: the picture the owner sees before the look is
 * taken further). Development builds only (`?mode=cockpit-sample`); every number is demo data and
 * the page says so.
 *
 *   &accent=blue   ITACHI's own blue in place of the Jarvis accent
 *   &deep=1        the deep-focus gold
 *   &still=1       no delivery
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { assistantName } from '../../i18n/name';
import { Dial } from '../../components/cockpit/Dial';
import { Glass } from '../../components/cockpit/Glass';
import { Panel, arrive } from '../../components/cockpit/Panel';
import { Meter } from '../../components/cockpit/kit';
import { OrbLayer } from '../home/OrbLayer';
import { orbExtent, type Orb } from '../home/orbScene';

const STAGE = { w: 1600, h: 900 };
/** Where the centre sits on the stage and how large the dial is, as in ITACHI's cockpit. */
const CENTRE = { x: 800, y: 406 };
const DIAL_R = 195;
/** The orb's outer shell, as a part of the dial's radius: it stays inside the turning arcs. */
const ORB_IN_DIAL = 0.6;

/** The camera distance at which the orb's shell is `part` of half the box's height. */
function distanceFor(part: number): number {
  let near = 2.2;
  let far = 60;
  for (let i = 0; i < 40; i += 1) {
    const mid = (near + far) / 2;
    if (orbExtent(mid) > part) near = mid;
    else far = mid;
  }
  return (near + far) / 2;
}

interface Row {
  name: string;
  value: string;
  level: number;
  tone?: 'amber';
}

const ROWS: Record<'en' | 'bn', { title: string; demo: string; close: string; rows: Row[]; down: string; up: string }> = {
  en: {
    title: 'System status',
    demo: 'Demo data',
    close: 'Close System status',
    rows: [
      { name: 'Processor', value: '48%', level: 0.48 },
      { name: 'Memory', value: '70%', level: 0.7 },
      { name: 'Graphics', value: '5%  43°C', level: 0.05 },
      { name: 'Drive C', value: '4 GB free', level: 0.97, tone: 'amber' },
    ],
    down: 'Down 2 KB/s',
    up: 'Up 5 KB/s',
  },
  bn: {
    title: 'সিস্টেমের অবস্থা',
    demo: 'নমুনা তথ্য',
    close: 'সিস্টেমের অবস্থা বন্ধ করো',
    rows: [
      { name: 'প্রসেসর', value: '48%', level: 0.48 },
      { name: 'মেমোরি', value: '70%', level: 0.7 },
      { name: 'গ্রাফিক্স', value: '5%  43°C', level: 0.05 },
      { name: 'ড্রাইভ C', value: '4 GB খালি', level: 0.97, tone: 'amber' },
    ],
    down: 'নামছে 2 KB/s',
    up: 'উঠছে 5 KB/s',
  },
};

function StatusPanel({ lang, side, x, origin, still }: { lang: 'en' | 'bn'; side: 'left' | 'right'; x: number; origin: { x: number; y: number }; still: boolean }) {
  const t = ROWS[lang];
  return (
    <Panel title={t.title} side={side} place={{ x, y: 78, width: 318, height: lang === 'bn' ? 268 : 252 }} yaw={16} origin={origin} demo={t.demo} still={still} lang={lang} closeLabel={t.close} onClose={() => {}}>
      <div className="ck-rows">
        {t.rows.map((row, i) => (
          <div key={row.name} data-tone={row.tone} {...arrive(0.14 + i * 0.07, 'ck-row')}>
            <div className="ck-row-head">
              <span className="ck-row-name">{row.name}</span>
              <span className="ck-row-value">{row.value}</span>
            </div>
            <Meter value={row.level} tone={row.tone} label={row.name} />
          </div>
        ))}
        <div {...arrive(0.14 + t.rows.length * 0.07, 'ck-row-foot')}>
          <span>{t.down}</span>
          <span>{t.up}</span>
        </div>
      </div>
    </Panel>
  );
}

export default function CockpitSample() {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const still = query.get('still') === '1';
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [now, setNow] = useState(() => new Date());
  const [centre, setCentre] = useState(CENTRE);
  const orb = useRef<Orb | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (query.get('accent') === 'blue') root.style.setProperty('--nx-accent', '#2494ff');
    if (query.get('deep') === '1') root.style.setProperty('--nx-deep', '1');
    const onResize = () => setWin({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      window.removeEventListener('resize', onResize);
      clearInterval(clock);
    };
  }, [query]);

  const scale = Math.min(win.w / STAGE.w, win.h / STAGE.h);
  const off = { x: (win.w - STAGE.w * scale) / 2, y: (win.h - STAGE.h * scale) / 2 };

  // The orb draws in the whole window; its camera stands where the shell is the wanted part of the dial.
  const frame = useMemo(() => {
    const shellPx = ORB_IN_DIAL * DIAL_R * scale;
    // orbFraming moves the camera back in a short window; undo that, the cockpit sets the size itself.
    const back = win.h < 720 ? 1.3 : win.h < 860 ? 1.16 : 1;
    const liftPx = win.h / 2 - (off.y + CENTRE.y * scale);
    return { lift: Math.round(liftPx) / win.h, distance: Math.round((distanceFor(shellPx / (win.h / 2)) / back) * 100) / 100 };
  }, [scale, win.h, off.y]);

  // The dial follows where the orb really is (a per-frame callback replaces this poll in wave 3).
  useEffect(() => {
    const read = () => {
      const info = orb.current?.screenInfo();
      if (!info || !info.r) return;
      const x = (info.x - off.x) / scale;
      const y = (info.y - off.y) / scale;
      setCentre((c) => (Math.abs(c.x - x) < 0.5 && Math.abs(c.y - y) < 0.5 ? c : { x, y }));
    };
    const timer = setInterval(read, 400);
    return () => clearInterval(timer);
  }, [scale, off.x, off.y]);

  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const date = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="ck-scene">
      <OrbLayer state="idle" agents={0} memories={0} label={assistantName()} frame={frame} onOrb={(o) => (orb.current = o)} />
      <div className="ck-visor" />
      <div className="ck-stage" style={{ transform: `translate(${off.x}px, ${off.y}px) scale(${scale})` }}>
        <svg width={STAGE.w} height={STAGE.h} viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
          <Dial cx={centre.x} cy={centre.y} r={DIAL_R} now={now} />
        </svg>
        <div className="ck-crown">
          <div className="ck-crown-name">{assistantName()}</div>
          <Glass className="ck-clock">
            <div className="ck-clock-time">{time}</div>
            <div className="ck-clock-date">{date}</div>
          </Glass>
        </div>
        <div className="ck-depth">
          <StatusPanel lang="en" side="left" x={36} origin={centre} still={still} />
          <StatusPanel lang="bn" side="right" x={STAGE.w - 36 - 318} origin={centre} still={still} />
        </div>
        <div className="ck-sample-tag">Sample of the look. Every number on this page is demo data.</div>
      </div>
    </div>
  );
}
