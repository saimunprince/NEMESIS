/**
 * The cockpit's look shown by itself: the panels of wave 2 round the Jarvis orb, with the dial and
 * the clock. Development builds only (`?mode=cockpit-sample`). Inside the app the System, Cores,
 * Storage and Accounts panels show real readings; in a plain browser there is no app to ask, so
 * they are fed made-up numbers and every such panel carries the "Demo data" tag.
 *
 *   &view=work     the Answer, Steps and Approval panels (always demo)
 *   &view=cockpit  the whole cockpit home as the app shows it, fed a made-up conversation
 *   &lang=bn       Bangla
 *   &deep=1        the deep-focus gold
 *   &still=1       no delivery
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { assistantName } from '../../i18n/name';
import { dateFormat, language, setLanguage } from '../../i18n';
import { ipc as appIpc, type IpcClient } from '../../services/ipc';
import { Dial } from '../../components/cockpit/Dial';
import { Glass } from '../../components/cockpit/Glass';
import { OrbLayer } from '../home/OrbLayer';
import { orbExtent, type Orb } from '../home/orbScene';
import { ck } from './strings';
import { Cockpit } from './Cockpit';
import { initialChatState, type ChatState } from '../../state/chatMachine';
import type { Jarvis } from '../../hooks/useJarvis';
import { visualHubFor } from '../../services/visual/hub';
import { AccountsPanel } from './panels/AccountsPanel';
import { AnswerPanel } from './panels/AnswerPanel';
import { ApprovalPanel } from './panels/ApprovalPanel';
import { CoresPanel } from './panels/CoresPanel';
import { StepsPanel } from './panels/StepsPanel';
import { StoragePanel } from './panels/StoragePanel';
import { SystemPanel } from './panels/SystemPanel';
import { VoicePanel } from './panels/VoicePanel';

const STAGE = { w: 1600, h: 900 };
/** Where the centre sits on the stage and how large the dial is, as in ITACHI's cockpit. */
const CENTRE = { x: 800, y: 406 };
const DIAL_R = 195;
/** The orb's outer shell, as a part of the dial's radius: it stays inside the turning arcs. */
const ORB_IN_DIAL = 0.6;
const GB = 1024 ** 3;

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

/** Made-up answers for a page with no app behind it. Only this sample page uses it. */
function demoIpc(): IpcClient {
  let n = 0;
  const wave = (i: number) => Math.round(38 + 30 * Math.sin(n * 0.7 + i * 0.9) + 14 * Math.sin(i * 2.3 + n * 0.31));
  const answers: Record<string, () => unknown> = {
    'system:readings': () => {
      n += 1;
      return {
        ok: true,
        at: Date.now(),
        cpu: { percent: 48, cores: Array.from({ length: 8 }, (_, i) => Math.max(3, Math.min(98, wave(i)))) },
        memory: { totalBytes: 32 * GB, usedBytes: 22.4 * GB },
        gpu: { name: 'GPU', percent: 5, temperatureC: 43 },
        network: { online: true, downBytesPerSec: 2048, upBytesPerSec: 5120 },
      };
    },
    'system:drives': () => ({
      ok: true,
      at: Date.now(),
      drives: (
        [
          ['C:', 120, 4],
          ['D:', 230, 42],
          ['F:', 60, 20],
          ['G:', 120, 32],
          ['H:', 30, 5],
          ['I:', 200, 9],
        ] as const
      ).map(([name, total, free]) => ({ name, mount: `${name}\\`, totalBytes: total * GB, freeBytes: free * GB })),
    }),
    'connectors:list': () => ({
      ok: true,
      max: 12,
      secureStorage: true,
      connectors: (
        [
          ['Mail', 'connected'],
          ['Calendar', 'connected'],
          ['Notes', 'error'],
          ['Files', 'untested'],
        ] as const
      ).map(([name, state], i) => ({
        id: `d${i}`,
        name,
        kind: 'remote',
        remote: true,
        policy: 'ask',
        enabled: true,
        tools: [],
        addedAt: 0,
        status: state === 'connected' ? { state, toolCount: 3, at: 0 } : state === 'error' ? { state, error: 'x', at: 0 } : { state },
      })),
    }),
  };
  return {
    available: false,
    invoke: (async (channel: string) => answers[channel]?.() ?? { ok: false, code: 'no_bridge', message: '' }) as IpcClient['invoke'],
    on: (() => () => {}) as IpcClient['on'],
  } as IpcClient;
}

const LONG_REPLY = 'Three things today. The 3 pm meeting comes first: the agenda is the launch date and who signs off the budget. After that the weekly report goes out, and it still needs the numbers of last week from the sales sheet. The last one is the call with the supplier at six; they asked for a rate, so have the old invoice open before you dial.';

/** The whole cockpit home with a made-up conversation: only for looking at it on this page. */
function CockpitDemo({ ipc, bn, rest, query }: { ipc: IpcClient; bn: boolean; rest: boolean; query: URLSearchParams }) {
  const long = query.get('answer') === '1';
  const hub = useMemo(() => visualHubFor(ipc), [ipc]);
  const jarvis = useMemo(() => {
    const state: ChatState = {
      ...initialChatState,
      connection: rest ? 'offline' : 'online',
      messages: rest ? [] : [
        { id: 'u1', role: 'user', text: bn ? 'আজ আমার কী কী কাজ আছে?' : 'What is on my plate today?' },
        { id: 'a1', role: 'assistant', text: long ? LONG_REPLY : bn ? 'আজ তিনটি কাজ আছে। সবচেয়ে আগে বিকেল ৩টার মিটিং, তারপর রিপোর্ট পাঠানো।' : 'Three things today. The 3 pm meeting comes first, then the report goes out.' },
      ] as ChatState['messages'],
    };
    const nothing = () => {};
    return { state, levels: () => ({ mic: 0, bot: 0 }), send: nothing, stop: nothing, startVoice: nothing, stopVoice: nothing, talk: nothing, hangup: nothing, cue: nothing } as unknown as Jarvis;
  }, [bn, rest, long]);
  return (
    <>
      <Cockpit jarvis={jarvis} ipc={ipc} core="idle" sub={{ mic: 'off', speaking: false, brain: 'idle', tools: [], memory: false, vision: false } as never} preview={{ deep: query.get('deep') === '1', controls: query.get('controls') === '1', answer: long }} wakeHeard={false} metrics={null} memories={0} hub={hub} hubOpen={false} onHubClose={() => {}} onDetails={() => {}} drawerOpen={false} />
      <div className="ck-sample-tag ck-sample-tag-top" lang={bn ? 'bn' : 'en'}>
        {bn ? 'চেহারার নমুনা: কথোপকথন ও সংখ্যা বানানো।' : 'Sample of the look: the conversation and the numbers are made up.'}
      </div>
    </>
  );
}

export default function CockpitSample() {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const still = query.get('still') === '1';
  const asked = query.get('view');
  const view = asked === 'work' || asked === 'cockpit' ? asked : 'home';
  // Before the first render, so every string of the page is in the asked language. In memory only.
  useMemo(() => {
    const asked = query.get('lang');
    if (asked === 'bn' || asked === 'en') setLanguage(asked);
  }, [query]);
  const real = useMemo(() => appIpc(), []);
  const ipc = useMemo(() => (real.available ? real : demoIpc()), [real]);
  const demo = real.available ? undefined : ck('demo');
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [now, setNow] = useState(() => new Date());
  const [centre, setCentre] = useState(CENTRE);
  const orb = useRef<Orb | null>(null);

  useEffect(() => {
    if (query.get('deep') === '1') document.documentElement.style.setProperty('--nx-deep', '1');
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

  const bn = language() === 'bn';
  if (view === 'cockpit') return <CockpitDemo ipc={ipc} bn={bn} rest={query.get('rest') === '1'} query={query} />;
  const say = (en: string, bangla: string) => (bn ? bangla : en);
  const time = dateFormat({ hour: 'numeric', minute: '2-digit' }).format(now);
  const date = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const left = (y: number, height: number) => ({ place: { x: 36, y, width: 318, height }, side: 'left' as const, yaw: 16, origin: centre, still });
  const right = (y: number, height: number) => ({ place: { x: STAGE.w - 36 - 318, y, width: 318, height }, side: 'right' as const, yaw: 16, origin: centre, still });

  return (
    <div className="ck-scene">
      <OrbLayer state="idle" agents={0} memories={0} label={assistantName()} frame={frame} onOrb={(o) => (orb.current = o)} />
      <div className="ck-visor" />
      <div className="ck-stage" style={{ transform: `translate(${off.x}px, ${off.y}px) scale(${scale})` }}>
        <svg width={STAGE.w} height={STAGE.h} viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
          <Dial cx={centre.x} cy={centre.y} r={DIAL_R} now={now} />
        </svg>
        <div className="ck-crown" lang={language()}>
          <div className="ck-crown-name">{assistantName()}</div>
          <Glass className="ck-clock">
            <div className="ck-clock-time">{time}</div>
            <div className="ck-clock-date">{date}</div>
          </Glass>
        </div>
        <div className="ck-depth">
          {view === 'home' ? (
            <>
              <SystemPanel ipc={ipc} demo={demo} onClose={() => {}} {...left(78, 276)} />
              <CoresPanel ipc={ipc} demo={demo} onClose={() => {}} {...left(372, 236)} />
              <VoicePanel
                state={ck('micClosed')}
                micOpen={false}
                live={false}
                hint={say('Nothing is listening on this sample page.', 'এই নমুনা পাতায় কিছুই শুনছে না।')}
                onClose={() => {}}
                {...left(626, 178)}
              />
              <StoragePanel ipc={ipc} demo={demo} onClose={() => {}} {...right(78, 216)} />
              <AccountsPanel ipc={ipc} demo={demo} onClose={() => {}} {...right(314, 172)} />
            </>
          ) : (
            <>
              <StepsPanel
                status="working"
                demo={ck('demo')}
                steps={[
                  { text: say('Read the three reports', 'তিনটি রিপোর্ট পড়া'), state: 'done' },
                  { text: say('Compare the numbers', 'সংখ্যাগুলো মেলানো'), state: 'now' },
                  { text: say('Write the summary', 'সারাংশ লেখা'), state: 'wait' },
                ]}
                onClose={() => {}}
                {...left(78, 192)}
              />
              <StepsPanel
                status="halted"
                demo={ck('demo')}
                steps={[
                  { text: say('Open the folder', 'ফোল্ডার খোলা'), state: 'done' },
                  { text: say('The file is locked by another program', 'ফাইলটি অন্য একটি প্রোগ্রাম আটকে রেখেছে'), state: 'halt' },
                ]}
                onClose={() => {}}
                {...left(292, 172)}
              />
              <AnswerPanel
                title={say('Answer', 'উত্তর')}
                demo={ck('demo')}
                body={say(
                  'The meeting moved to Thursday at 3 pm. Two of the five people have not answered yet.',
                  'মিটিং বৃহস্পতিবার বিকেল ৩টায় সরেছে। পাঁচজনের মধ্যে দুজন এখনো উত্তর দেননি।',
                )}
                source={say('your calendar', 'তোমার ক্যালেন্ডার')}
                onClose={() => {}}
                {...right(78, 216)}
              />
              <ApprovalPanel
                demo={ck('demo')}
                question={say('Delete 14 files from Downloads?', 'Downloads থেকে ১৪টি ফাইল মুছব?')}
                detail={say('They go to the Recycle Bin and can be restored from there.', 'এগুলো Recycle Bin-এ যাবে, সেখান থেকে ফেরানো যাবে।')}
                onApprove={() => {}}
                onDecline={() => {}}
                {...right(314, 250)}
              />
            </>
          )}
        </div>
        <div className="ck-sample-tag" lang={language()}>
          {say('Sample of the look. Panels marked "Demo data" show made-up numbers.', 'চেহারার নমুনা। "নমুনা তথ্য" লেখা প্যানেলের সংখ্যা বানানো।')}
        </div>
      </div>
    </div>
  );
}
