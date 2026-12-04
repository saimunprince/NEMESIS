// Jarvis home screen, alive (3): the classic home screen keeps its layout; this file only adds
// light and real data on top of it, outside the app's bundle.
//   A. Avatar: the eyes glow and breathe, the glow follows the real voice level (shared by the
//      avatar renderer through globalThis.__jvAv, see tools/patch-bundle.js), a soft ripple while
//      listening, and the head turns a little toward the pointer.
//   B. Menu nodes: light pulses travel along each coloured line into the avatar box; each node
//      shows a live line under its name (memories, skills, character, current brain).
//   C. Your World globe: a thin orbit with a slow satellite and a shimmer on the rim.
//   D. Your World empty space: today's weather (when the profile names a known town) and three
//      headlines from the world feed. Chat empty state: the last three conversations.
//   E. Background: a slow aurora and grid behind the panels (jv-home.css).
//   F. The avatar's thought bubble sits inside the avatar's frame.
// One animation loop for all canvases, at most 30 frames a second, stopped while the window is
// hidden; with reduced motion the pictures stay still. Any failure leaves the app as it was.
// Remove the <script> in index.html to switch it all off.
(() => {
  'use strict';

  // ── pure helpers (also used by tests/node/jv-home.test.js) ──────────────────────────────────

  const PROVIDERS = { ollama: 'Ollama', gemini: 'Gemini', anthropic: 'Claude', groq: 'Groq', openrouter: 'OpenRouter' };

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // Bangla (Settings → Language: Bangla): our words follow it. `lang` is 'bn' or anything else (English).
  const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
  /** 12 → "১২" (Bangla digits). */
  const bnNum = (n) => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
  const isBn = (lang) => lang === 'bn';

  const LABEL_ROOM = 18; // characters the node has room for

  /** A model id as people say it: "gemini-3.5-flash-lite" → "Gemini Flash Lite",
   *  "claude-haiku-4-5-20251001" → "Claude Haiku", "qwen3:8b" → "qwen3 8b", "hunter-fast" stays. */
  function shortModel(raw) {
    let model = String(raw || '').trim().replace(/:latest$/i, '').split('/').pop();
    if (/^(gemini|gemma|claude)[-_ ]/i.test(model)) {
      const noise = /^(\d[\d.]*[a-z]?|preview|latest|exp|experimental|it|\d{2,}-\d{2,})$/i;
      model = model.split(/[-_ ]+/).filter((w) => w && !noise.test(w)).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    } else {
      model = model.replace(/:/g, ' ');
    }
    // Never cut a word in half: drop whole words from the end until it fits.
    const words = model.split(' ');
    while (words.length > 1 && words.join(' ').length > LABEL_ROOM) words.pop();
    return words.join(' ').slice(0, LABEL_ROOM + 8);
  }

  /** `voice-beta:get-config` → the full "Gemini · gemini-3.5-flash-lite" (for the tooltip). */
  function brainTitle(config) {
    if (!config || typeof config !== 'object' || config.ok === false) return '';
    const id = String(config.provider || '').trim().toLowerCase();
    if (!id) return '';
    const name = PROVIDERS[id] || id.charAt(0).toUpperCase() + id.slice(1);
    const raw = config.models && typeof config.models[id] === 'string' ? config.models[id].trim() : '';
    return raw ? `${name} · ${raw}` : name;
  }

  /** `voice-beta:get-config` → "Ollama · hunter-fast" / "Gemini Flash Lite" ('' when unknown). */
  function brainLabel(config) {
    if (!config || typeof config !== 'object' || config.ok === false) return '';
    const id = String(config.provider || '').trim().toLowerCase();
    if (!id) return '';
    const name = PROVIDERS[id] || id.charAt(0).toUpperCase() + id.slice(1);
    const raw = config.models && typeof config.models[id] === 'string' ? config.models[id] : '';
    const model = shortModel(raw);
    if (!model) return name;
    // Provider and model when they fit, else the model alone (its name already says the family).
    const full = `${name} · ${model}`;
    return full.length <= LABEL_ROOM ? full : model;
  }

  /** `memory:status` → "12 memories" / "Paused" / "Off" ('' when unknown); Bangla "১২টি স্মৃতি". */
  function memoryLabel(status, lang) {
    if (!status || typeof status !== 'object' || status.ok === false) return '';
    if (status.enabled === false) return isBn(lang) ? 'বন্ধ' : 'Off';
    if (status.paused === true || (status.stats && status.stats.paused === true)) return isBn(lang) ? 'বিরতিতে' : 'Paused';
    const n = Number(status.stats && status.stats.memories);
    if (!Number.isFinite(n) || n < 0) return '';
    return isBn(lang) ? `${bnNum(Math.floor(n))}টি স্মৃতি` : plural(Math.floor(n), 'memory', 'memories');
  }

  /** `skills-get-all` → "4 skills" / "3 of 4 on" ('' when unknown); Bangla "৪টি স্কিল" / "৪টির ৩টি চালু". */
  function skillsLabel(res, lang) {
    if (!res || !Array.isArray(res.skills)) return '';
    const all = res.skills.length;
    const on = res.skills.filter((s) => s && s.enabled !== false).length;
    if (isBn(lang)) return all && on !== all ? `${bnNum(all)}টির ${bnNum(on)}টি চালু` : `${bnNum(all)}টি স্কিল`;
    return all && on !== all ? `${on} of ${all} on` : plural(all, 'skill', 'skills');
  }

  // The app's built-in characters (id → the role it shows).
  const BUILT_IN = {
    female_girlfriend: 'Girlfriend', female_partner: 'Partner', female_bestie: 'Best Friend', female_assistant: 'Assistant',
    female_listener: 'Listener', male_jarvis: 'Jarvis', male_boyfriend: 'Boyfriend', male_bro: 'Bro', male_mentor: 'Mentor',
  };
  const BUILT_IN_BN = {
    female_girlfriend: 'গার্লফ্রেন্ড', female_partner: 'সঙ্গী', female_bestie: 'বেস্ট ফ্রেন্ড', female_assistant: 'সহকারী',
    female_listener: 'শ্রোতা', male_jarvis: 'Jarvis', male_boyfriend: 'বয়ফ্রেন্ড', male_bro: 'ব্রো', male_mentor: 'মেন্টর',
  };
  const parse = (text, fallback) => { try { const v = JSON.parse(text); return v == null ? fallback : v; } catch { return fallback; } };

  /** The active character's name, from the app's own storage (read = key → string|null). */
  function characterLabel(read, lang) {
    const id = String(read('JARVIS_ACTIVE_CHARACTER_ID') || '').trim();
    if (!id) return '';
    const persona = parse(read('JARVIS_PERSONA_V1') || '', {});
    const named = persona && typeof persona === 'object' && persona[id] && typeof persona[id].name === 'string' ? persona[id].name.trim() : '';
    const stored = parse(read('JARVIS_CHARACTERS_V1') || '', []);
    const list = Array.isArray(stored) ? stored : (stored && typeof stored === 'object' ? Object.values(stored) : []);
    const own = list.find((c) => c && typeof c === 'object' && c.id === id);
    const ownName = own && typeof own.name === 'string' ? own.name.trim() : '';
    const role = BUILT_IN[id] || '';
    const name = named || ownName;
    const shown = (isBn(lang) && BUILT_IN_BN[id]) || role;
    return (name && role && name.toLowerCase() !== role.toLowerCase() ? `${name} · ${shown}` : name || shown).slice(0, 30);
  }

  // Towns the profile's free-text location can name (MET Norway needs coordinates; there is no
  // geocoder). Same list as the new interface (src/renderer/services/home.ts).
  const PLACES = [
    [/\bdhaka\b/i, 'Dhaka', 23.81, 90.41], [/\b(chittagong|chattogram)\b/i, 'Chattogram', 22.36, 91.78],
    [/\bsylhet\b/i, 'Sylhet', 24.89, 91.87], [/\bkhulna\b/i, 'Khulna', 22.85, 89.54], [/\brajshahi\b/i, 'Rajshahi', 24.37, 88.6],
    [/\b(barisal|barishal)\b/i, 'Barishal', 22.7, 90.37], [/\bpatuakhali\b/i, 'Patuakhali', 22.36, 90.33],
    [/\brangpur\b/i, 'Rangpur', 25.74, 89.25], [/\bmymensingh\b/i, 'Mymensingh', 24.75, 90.41],
    [/\b(comilla|cumilla)\b/i, 'Cumilla', 23.46, 91.18], [/\bgazipur\b/i, 'Gazipur', 24.0, 90.42],
    [/\bnarayanganj\b/i, 'Narayanganj', 23.62, 90.5], [/\bcox'?s bazar\b/i, "Cox's Bazar", 21.43, 92.01],
    [/\b(bogura|bogra)\b/i, 'Bogura', 24.85, 89.37], [/\b(jessore|jashore)\b/i, 'Jashore', 23.17, 89.21],
    [/\b(kolkata|calcutta)\b/i, 'Kolkata', 22.57, 88.36], [/\b(new )?delhi\b/i, 'Delhi', 28.61, 77.21],
    [/\b(mumbai|bombay)\b/i, 'Mumbai', 19.08, 72.88], [/\bkarachi\b/i, 'Karachi', 24.86, 67.0], [/\blahore\b/i, 'Lahore', 31.55, 74.34],
    [/\bdubai\b/i, 'Dubai', 25.2, 55.27], [/\briyadh\b/i, 'Riyadh', 24.71, 46.68], [/\bsingapore\b/i, 'Singapore', 1.35, 103.82],
    [/\bkuala lumpur\b/i, 'Kuala Lumpur', 3.14, 101.69], [/\btokyo\b/i, 'Tokyo', 35.68, 139.69], [/\blondon\b/i, 'London', 51.51, -0.13],
    [/\bparis\b/i, 'Paris', 48.86, 2.35], [/\bberlin\b/i, 'Berlin', 52.52, 13.4], [/\bnew york\b/i, 'New York', 40.71, -74.01],
    [/\btoronto\b/i, 'Toronto', 43.65, -79.38], [/\bsydney\b/i, 'Sydney', -33.87, 151.21],
  ];

  /** The profile → { name, lat, lon } or null (no weather then). The last named town wins. */
  function placeOf(profile) {
    const p = profile && typeof profile === 'object' ? profile : {};
    const text = typeof p.location === 'string' ? p.location.trim() : '';
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    if (p.lat != null && p.lon != null && p.lat !== '' && p.lon !== '' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { name: text.slice(0, 40), lat, lon };
    }
    let best = null;
    for (const [re, name, la, lo] of PLACES) {
      const m = re.exec(text);
      if (m && (!best || m.index > best.at)) best = { at: m.index, place: { name, lat: la, lon: lo } };
    }
    return best ? best.place : null;
  }

  const SKY_BN = { Thunder: 'বজ্রঝড়', Snow: 'তুষার', Sleet: 'শিলাবৃষ্টি', Showers: 'থেমে থেমে বৃষ্টি', 'Light rain': 'হালকা বৃষ্টি', Rain: 'বৃষ্টি',
    Fog: 'কুয়াশা', Clear: 'পরিষ্কার আকাশ', Fair: 'মোটামুটি পরিষ্কার', 'Partly cloudy': 'আংশিক মেঘলা', Cloudy: 'মেঘলা' };

  /** MET Norway symbol ("partlycloudy_night") → words. */
  function skyText(symbol, lang) {
    const s = String(symbol || '').toLowerCase();
    const word = !s ? ''
      : s.includes('thunder') ? 'Thunder'
        : s.includes('snow') ? 'Snow'
          : s.includes('sleet') ? 'Sleet'
            : s.includes('showers') ? 'Showers'
              : s.startsWith('lightrain') ? 'Light rain'
                : s.includes('rain') ? 'Rain'
                  : s.startsWith('fog') ? 'Fog'
                    : s.startsWith('clearsky') ? 'Clear'
                      : s.startsWith('fair') ? 'Fair'
                        : s.startsWith('partlycloudy') ? 'Partly cloudy'
                          : s.startsWith('cloudy') ? 'Cloudy' : '';
    return isBn(lang) && word ? SKY_BN[word] : word;
  }

  /** `weather:get` → { temp, sky } for the point closest to now (within 3 h), or null. */
  function weatherNow(res, now, lang) {
    if (!res || res.ok !== true || !Array.isArray(res.series)) return null;
    let best = null;
    for (const p of res.series) {
      if (!p || typeof p.t !== 'number' || typeof p.temp !== 'number' || !Number.isFinite(p.temp)) continue;
      if (!best || Math.abs(p.t - now) < Math.abs(best.t - now)) best = p;
    }
    if (!best || Math.abs(best.t - now) > 3 * 3600000) return null;
    return { temp: Math.round(best.temp), sky: skyText(best.sym, lang) };
  }

  /** `world-feed:get` → up to n { title, source, url } (https links only). */
  function headlines(feed, n = 3) {
    if (!feed || feed.ok !== true || !Array.isArray(feed.items)) return [];
    return feed.items
      .filter((it) => it && typeof it.title === 'string' && it.title.trim() && typeof it.url === 'string' && /^https:\/\//i.test(it.url))
      .slice(0, n)
      .map((it) => ({ title: it.title.trim(), source: String(it.source || it.domain || '').trim(), url: it.url }));
  }

  /** `load-chats` → the n newest chats that have messages: { id, title, at }. */
  function recentChats(list, n = 3) {
    if (!Array.isArray(list)) return [];
    const firstWords = (chat) => {
      const m = (chat.messages || []).find((x) => x && x.role === 'user' && typeof x.text === 'string' && x.text.trim());
      return m ? m.text.trim().replace(/\s+/g, ' ') : '';
    };
    return list
      .filter((c) => c && typeof c === 'object' && Array.isArray(c.messages) && c.messages.some((m) => m && !m.isHidden))
      .map((c) => {
        const own = typeof c.title === 'string' ? c.title.trim() : '';
        const title = own && !/^new chat$/i.test(own) ? own : firstWords(c) || own || 'Chat';
        return { id: String(c.id || ''), title: title.slice(0, 80), ownTitle: own, at: Number(c.timestamp) || 0 };
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, n);
  }

  /** "now" / "5m" / "3h" / "2d" / "3 Dec" from a time in ms; Bangla "এখন" / "৫ মি" / "৩ ঘ" / "২ দিন". */
  function ago(at, now, lang) {
    if (!at) return '';
    const s = Math.max(0, (now - at) / 1000);
    const bn = isBn(lang);
    if (s < 60) return bn ? 'এখন' : 'now';
    if (s < 3600) return bn ? `${bnNum(Math.floor(s / 60))} মি` : `${Math.floor(s / 60)}m`;
    if (s < 86400) return bn ? `${bnNum(Math.floor(s / 3600))} ঘ` : `${Math.floor(s / 3600)}h`;
    if (s < 7 * 86400) return bn ? `${bnNum(Math.floor(s / 86400))} দিন` : `${Math.floor(s / 86400)}d`;
    return new Date(at).toLocaleDateString(bn ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' });
  }

  /**
   * Where a point of the avatar's 3D figure lands on its canvas (CSS pixels), the same way the
   * avatar's own vertex shader places it: a turn about the vertical axis, then a camera 7.5 away.
   */
  function projectAvatarPoint(pt, view, box) {
    const rot = view.rot || 0;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const x = c * pt[0] + s * pt[2];
    const z = -s * pt[0] + c * pt[2];
    const depth = 7.5 - z;
    const scale = (2 * 7.5) / (view.vh || 1.73);
    const ndcX = (x * scale) / (view.aspect || box.width / box.height || 1) / depth;
    const ndcY = ((pt[1] - (view.cy == null ? 1.3 : view.cy)) * scale) / depth;
    return { x: box.width * (0.5 + ndcX / 2), y: box.height * (0.5 - ndcY / 2), k: scale / depth };
  }

  /** Points evenly along a polyline (for the light pulses): [[x, y], ...] → sampler(u in 0..1). */
  function polylineSampler(points) {
    const lens = [0];
    for (let i = 1; i < points.length; i++) lens.push(lens[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const total = lens[lens.length - 1] || 1;
    const at = (u) => {
      const d = Math.max(0, Math.min(1, u)) * total;
      let i = 1;
      while (i < lens.length - 1 && lens[i] < d) i++;
      const seg = lens[i] - lens[i - 1] || 1;
      const f = (d - lens[i - 1]) / seg;
      return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * f, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * f];
    };
    return { at, total };
  }

  /** An SVG path made of M/L commands → its points (the connector lines are drawn that way). */
  function pathPoints(d) {
    const out = [];
    const re = /[ML]\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/g;
    for (let m = re.exec(String(d || '')); m; m = re.exec(String(d || ''))) out.push([Number(m[1]), Number(m[2])]);
    return out;
  }

  // What a tool is doing, in plain words (the app's own tools and Jarvis Voice's engine tools).
  const TOOL_WORDS = {
    web_search: 'Searching the web', recall: 'Checking memory', memory_recall: 'Checking memory', memory: 'Checking memory',
    Grep: 'Checking memory', remember: 'Saving to memory', memory_remember: 'Saving to memory', memory_forget: 'Forgetting a memory',
    follow_up: 'Noting a follow-up', remember_photo: 'Saving a photo memory', remember_face: 'Learning your face',
    take_screenshot: 'Reading your screen', look_at_camera: 'Looking through the camera',
    clipboard_read: 'Reading the clipboard', clipboard_write: 'Copying to the clipboard', send_notification: 'Sending a notification',
    manage_notes: 'Working on your notes', manage_tasks: 'Working on your to-dos',
    play_media: 'Finding the video', play_youtube_video: 'Finding the video', media_control: 'Controlling playback',
    show_visual: 'Drawing on the Visual Hub', generate_diagram: 'Drawing a diagram',
    load_skill: 'Loading a skill', Skill: 'Loading a skill',
    agent_task: 'Starting a background task', agent_task_status: 'Checking a background task', agent_task_stop: 'Stopping a background task',
    query_user_profile: 'Reading your profile', update_user_profile: 'Updating your profile', query_recent_chat: 'Looking back at our chats',
    ask_user: 'Waiting for your answer', open_info_panel: 'Opening a panel', today_headline_print_tool: "Getting today's headlines",
    PowerShell: 'Running a command', Bash: 'Running a command', shell: 'Running a command', run_command: 'Running a command',
    Read: 'Reading a file', Write: 'Writing a file', Edit: 'Editing a file', Glob: 'Looking for files', WebSearch: 'Searching the web', WebFetch: 'Reading a web page',
    TaskStop: 'Stopping a background job', compact: 'Tidying up our conversation',
  };
  const TOOL_WORDS_BN = {
    web_search: 'ওয়েবে খুঁজছি', recall: 'স্মৃতি দেখছি', memory_recall: 'স্মৃতি দেখছি', memory: 'স্মৃতি দেখছি',
    Grep: 'স্মৃতি দেখছি', remember: 'মনে রাখছি', memory_remember: 'মনে রাখছি', memory_forget: 'একটা স্মৃতি মুছছি',
    follow_up: 'পরে মনে করিয়ে দেব', remember_photo: 'ছবিটা মনে রাখছি', remember_face: 'আপনার মুখ চিনে রাখছি',
    take_screenshot: 'স্ক্রিন দেখছি', look_at_camera: 'ক্যামেরায় দেখছি',
    clipboard_read: 'ক্লিপবোর্ড পড়ছি', clipboard_write: 'ক্লিপবোর্ডে কপি করছি', send_notification: 'নোটিফিকেশন পাঠাচ্ছি',
    manage_notes: 'আপনার নোট নিয়ে কাজ করছি', manage_tasks: 'আপনার করণীয় নিয়ে কাজ করছি',
    play_media: 'ভিডিও খুঁজছি', play_youtube_video: 'ভিডিও খুঁজছি', media_control: 'প্লেব্যাক সামলাচ্ছি',
    show_visual: 'ভিজ্যুয়াল হাবে আঁকছি', generate_diagram: 'ডায়াগ্রাম আঁকছি',
    load_skill: 'একটা স্কিল চালু করছি', Skill: 'একটা স্কিল চালু করছি',
    agent_task: 'ব্যাকগ্রাউন্ডে কাজ শুরু করছি', agent_task_status: 'ব্যাকগ্রাউন্ডের কাজ দেখছি', agent_task_stop: 'ব্যাকগ্রাউন্ডের কাজ থামাচ্ছি',
    query_user_profile: 'আপনার প্রোফাইল দেখছি', update_user_profile: 'আপনার প্রোফাইল আপডেট করছি', query_recent_chat: 'আগের চ্যাট দেখছি',
    ask_user: 'আপনার উত্তরের অপেক্ষায়', open_info_panel: 'একটা প্যানেল খুলছি', today_headline_print_tool: 'আজকের খবর আনছি',
    PowerShell: 'একটা কমান্ড চালাচ্ছি', Bash: 'একটা কমান্ড চালাচ্ছি', shell: 'একটা কমান্ড চালাচ্ছি', run_command: 'একটা কমান্ড চালাচ্ছি',
    Read: 'একটা ফাইল পড়ছি', Write: 'একটা ফাইল লিখছি', Edit: 'একটা ফাইল বদলাচ্ছি', Glob: 'ফাইল খুঁজছি', WebSearch: 'ওয়েবে খুঁজছি', WebFetch: 'একটা ওয়েব পেজ পড়ছি',
    TaskStop: 'একটা কাজ থামাচ্ছি', compact: 'কথোপকথন গুছিয়ে নিচ্ছি',
  };
  // Steps that are over in a blink or say nothing a person needs: never shown.
  const TOOL_QUIET = new Set(['end_session', 'close_panel']);

  /** A tool step → one short line in plain words ('' = show nothing). `label` is the engine's own line. */
  function activityText(tool, label, lang) {
    const name = String(tool || '').trim();
    if (TOOL_QUIET.has(name)) return '';
    const own = String(label || '').replace(/\s+/g, ' ').trim();
    // The engine's own line is plain words and often more exact ("Reading notes.md"); a bare tool
    // name is not. The long "summarizing older messages" line keeps its short form. In Bangla our
    // own words come first (the engine's lines are English).
    const said = own && own !== name && !/^[a-z]+(_[a-z]+)+$/.test(own) && name !== 'compact' ? own : '';
    const bn = isBn(lang) ? TOOL_WORDS_BN[name] || (/^browse_/.test(name) ? 'ব্রাউজার চালাচ্ছি' : '') : '';
    const text = bn || said || TOOL_WORDS[name] || (/^browse_/.test(name) ? 'Using the browser' : '')
      || (name ? (isBn(lang) ? `${name.replace(/[_-]+/g, ' ')} চালাচ্ছি` : `Using ${name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()}`) : '');
    return text.length > 46 ? `${text.slice(0, 45).replace(/\s+\S*$/, '')}…` : text;
  }

  /** Which menu node a tool belongs to ('memory' | 'skills' | ''). */
  function nodeForTool(tool) {
    const name = String(tool || '').trim();
    if (/^(recall|remember|follow_up|memory|Grep|memory_(remember|recall|forget)|remember_(photo|face))$/.test(name)) return 'memory';
    if (name === 'load_skill' || name === 'Skill') return 'skills';
    return '';
  }

  const TASK_OPEN = new Set(['queued', 'running', 'paused', 'needs_input']);

  /** Background tasks (`voice-beta:tasks` list / `voice-beta:task` events) → what the avatar frame shows, or null. */
  function taskSummary(list, lang) {
    const open = (Array.isArray(list) ? list : []).filter((t) => t && typeof t.id === 'string' && TASK_OPEN.has(t.status));
    if (!open.length) return null;
    const rank = { needs_input: 0, running: 1, queued: 2, paused: 3 };
    const top = [...open].sort((a, b) => rank[a.status] - rank[b.status])[0];
    const steps = Array.isArray(top.steps) ? top.steps.filter((s) => s && typeof s === 'object') : [];
    let progress = null;
    if (steps.length) progress = steps.filter((s) => s.status === 'done').length / steps.length;
    else if (Number(top.maxRounds) > 0 && Number.isFinite(Number(top.rounds))) progress = Math.min(1, Number(top.rounds) / Number(top.maxRounds));
    const needs = open.some((t) => t.status === 'needs_input');
    const running = open.filter((t) => t.status === 'running' || t.status === 'queued').length;
    const label = isBn(lang)
      ? (needs ? 'কাজে আপনাকে দরকার' : running ? (open.length > 1 ? `${bnNum(open.length)}টি কাজ চলছে` : 'কাজ চলছে') : 'কাজ থেমে আছে')
      : (needs ? 'Task needs you' : running ? (open.length > 1 ? `${open.length} tasks running` : 'Task running') : 'Task paused');
    const goal = String(top.goal || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return { count: open.length, needs, paused: !running && !needs, progress, label, goal, status: top.status };
  }

  /** The line a headline puts into the chat box. */
  const askLine = (title, lang) => `${isBn(lang) ? 'এটা নিয়ে আরও বলো:' : 'Tell me more about:'} ${String(title || '').replace(/\s+/g, ' ').trim()}`;

  // ── idle cost (round 9) ──────────────────────────────────────────────────────────────────────

  /** Least time between two frames of the app's idle drawings (the particle avatar): every frame
   *  while the pointer is on it, 30 a second while Jarvis has the focus, 20 while another app has
   *  it. Speaking, listening and changes of form are drawn at full rate by the renderer itself. */
  function idleFrameMs({ hovered, focused }) {
    if (hovered) return 0;
    return focused ? 1000 / 30 : 1000 / 20;
  }

  /** The five points of a box that must all be hidden before its drawing stops: the centre and
   *  four points 15% in from the corners. */
  function probePoints(r) {
    const xs = [0.15, 0.85];
    const out = [[r.left + r.width / 2, r.top + r.height / 2]];
    for (const fx of xs) for (const fy of xs) out.push([r.left + r.width * fx, r.top + r.height * fy]);
    return out;
  }

  /** True when every probe point of `rect` lands on something that is neither inside `host` nor
   *  one of its ancestors and that `isOver(hit)` calls a layer above the page (a window, a
   *  full-screen panel). `hitAt(x, y)` is document.elementFromPoint; a point outside the window
   *  counts as not covered. */
  function boxCovered(rect, host, hitAt, isOver = () => true) {
    if (!rect || rect.width < 2 || rect.height < 2) return false;
    for (const [x, y] of probePoints(rect)) {
      const hit = hitAt(x, y);
      if (!hit || hit === host || host.contains(hit) || hit.contains(host) || !isOver(hit)) return false;
    }
    return true;
  }

  /** Whether a layout-following drawing may skip this frame: never while the layout moved in the
   *  last `fastMs`, otherwise it runs once every `idleMs`. Returns { skip, at } (at = last run). */
  function layoutGate(now, movedAt, lastAt, fastMs = 800, idleMs = 250) {
    if (now - movedAt < fastMs) return { skip: false, at: now };
    if (now - lastAt < idleMs) return { skip: true, at: lastAt };
    return { skip: false, at: now };
  }

  /** No input for this long (and no voice) counts as idle for the menu's flowing lights. */
  const STILL_IDLE_MS = 90000;
  /** Whether the menu's flowing lights stand still (round 10): while the window is hidden, a window
   *  covers the home screen or another app has the focus; also after STILL_IDLE_MS without input,
   *  unless Jarvis is talking or listening. */
  function stillState({ hidden, covered, focused, idleMs, talking }) {
    if (hidden || covered || !focused) return true;
    return idleMs >= STILL_IDLE_MS && !talking;
  }

  /** CSS ease-in-out (cubic-bezier(.42, 0, .58, 1)) at progress p (0..1). */
  function easeInOut(p) {
    const x1 = 0.42, x2 = 0.58;
    const bx = (t) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
    const by = (t) => 3 * (1 - t) * t * t + t * t * t; // y1 = 0, y2 = 1
    let lo = 0, hi = 1, t = p;
    for (let i = 0; i < 24; i++) { t = (lo + hi) / 2; if (bx(t) < p) lo = t; else hi = t; }
    return by(t);
  }

  /** The background's pose at `sec` seconds, the same motion its old CSS animations had:
   *  two aurora lights (46 s and 58 s, ease-in-out, back and forth) and a grid sliding one cell
   *  (48 px) every 24 s. Lengths in vmax (aurora) and px (grid). */
  function bgPose(sec) {
    const swing = (period) => { const ph = (sec % (2 * period)) / period; return easeInOut(ph <= 1 ? ph : 2 - ph); };
    const a = swing(46), b = swing(58);
    const g = ((sec % 24) / 24) * 48;
    return {
      a1: { x: 14 * a, y: 10 * a, s: 1 + 0.15 * a },
      a2: { x: -12 * b, y: -8 * b, s: 1.1 - 0.15 * b },
      grid: { x: g, y: g },
    };
  }

  const helpers = { brainLabel, brainTitle, shortModel, memoryLabel, skillsLabel, characterLabel, placeOf, skyText, weatherNow, headlines, recentChats, ago, projectAvatarPoint, polylineSampler, pathPoints, activityText, nodeForTool, taskSummary, askLine, bnNum, idleFrameMs, probePoints, boxCovered, layoutGate, easeInOut, bgPose, stillState, STILL_IDLE_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  if (typeof document === 'undefined') return;

  // ── page ─────────────────────────────────────────────────────────────────────────────────────

  const api = () => window.electronAPI;
  const invoke = (channel, ...args) => { try { return Promise.resolve(api().invoke(channel, ...args)); } catch (err) { return Promise.reject(err); } };
  const el = (tag, props = {}, kids = []) => { const node = document.createElement(tag); Object.assign(node, props); node.append(...kids); return node; };
  const visible = (node) => Boolean(node && node.isConnected && node.getClientRects().length);
  const reduced = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)'); } catch { return { matches: false, addEventListener() {} }; } })();
  // The app's language (main process language.json, handed over before the page loads).
  const LANG = window.jarvisConfig && window.jarvisConfig.language === 'bn' ? 'bn' : 'en';
  const say = (en, bn) => (LANG === 'bn' ? bn : en);
  const OWN = '#jv-bg, #jv-av-fx, #jv-links-fx, #jv-globe-fx, .jv-node-sub, #jv-brief, #jv-recent, #jv-presence, #jv-task-line';

  // Shared with the avatar renderer (bundle patch): it writes level / wake / form / rot / cy /
  // vh / aspect each frame and reads yaw / tilt.
  const av = (globalThis.__jvAv = globalThis.__jvAv || { yaw: 0, tilt: 0 });

  /** A canvas laid over `host`, sized to it in device pixels; returns { canvas, ctx, w, h } or null. */
  function overlay(host, id, cls) {
    let canvas = host.querySelector(`:scope > #${id}`);
    if (!canvas) {
      const old = document.getElementById(id);
      if (old) old.remove();
      canvas = el('canvas', { id, className: cls || '' });
      canvas.setAttribute('aria-hidden', 'true');
      host.append(canvas);
    }
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w < 8 || h < 8) return null;
    const rect = host.getBoundingClientRect();
    const zoom = rect.width / w || 1; // the app may be scaled by a transform
    const dpr = Math.min(2, (window.devicePixelRatio || 1) * zoom);
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { canvas, ctx, w, h, zoom };
  }

  const rgba = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  const hexRgb = (hex) => { const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(String(hex || '')); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 229, 255]; };
  const cyanRgb = () => { const v = getComputedStyle(document.documentElement).getPropertyValue('--j-cyan-rgb').trim().split(/[\s,]+/).map(Number); return v.length >= 3 && v.every(Number.isFinite) ? v.slice(0, 3) : [0, 229, 255]; };
  let cyan = [0, 229, 255];

  // ── A. avatar ──────────────────────────────────────────────────────────────────────────────

  let pointer = null; // { x, y } in window pixels, or null when outside
  window.addEventListener('pointermove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer = null; });
  window.addEventListener('blur', () => { pointer = null; });

  const avatarCard = () => [...document.querySelectorAll('[data-tour="voice-card"]')].find(visible) || null;
  // Eyes (centre of the bright band) and head centre of the bust, in the avatar's own units.
  const EYES = [0, 1.592, 0.12];
  const HEAD = [0, 1.45, 0];
  const CORE = [0, 1.05, 0];
  let level = 0;
  let ripple = 0;

  function drawAvatar(t, dt) {
    const card = avatarCard();
    if (!card) return;
    const fx = overlay(card, 'jv-av-fx');
    if (!fx) return;
    const { ctx } = fx;
    const state = card.getAttribute('data-jv-state') || '';
    const live = av.at && performance.now() - av.at < 600; // the avatar renderer is drawing
    const cardBox = card.getBoundingClientRect();
    const zoom = fx.zoom;

    // Head turn toward the pointer (renderer reads av.yaw / av.tilt).
    let yaw = 0;
    let tilt = 0;
    if (pointer && !reduced.matches) {
      const cx = cardBox.left + cardBox.width / 2;
      const cy = cardBox.top + cardBox.height * 0.4;
      yaw = Math.max(-1, Math.min(1, (pointer.x - cx) / (window.innerWidth * 0.5))) * 0.24;
      tilt = Math.max(-1, Math.min(1, (pointer.y - cy) / (window.innerHeight * 0.5))) * 0.05;
    }
    const k = Math.min(1, dt * 2.2);
    av.yaw += (yaw - av.yaw) * k;
    av.tilt += (tilt - av.tilt) * k;

    if (!live) return;
    const target = Math.max(0, Math.min(1, Number(av.level) || 0));
    level += (target - level) * Math.min(1, dt * (target > level ? 12 : 4));
    const wake = Math.max(0, Math.min(1, Number(av.wake) || 0));

    // The avatar's canvas: the projection is relative to it.
    const canvas = [...card.querySelectorAll('canvas')].find((c) => c.id !== 'jv-av-fx' && visible(c) && c.width > 200 && getComputedStyle(c.parentElement).opacity !== '0');
    if (!canvas) return;
    const cb = canvas.getBoundingClientRect();
    const box = { left: (cb.left - cardBox.left) / zoom, top: (cb.top - cardBox.top) / zoom, width: cb.width / zoom, height: cb.height / zoom };
    const view = { rot: av.rot, cy: av.cy, vh: av.vh, aspect: av.aspect };
    const form = av.mix != null && av.mix < 1 ? -1 : av.form; // -1 while the shape changes
    const breath = reduced.matches ? 0.5 : 0.5 + 0.5 * Math.sin(t * 1.7);
    ctx.globalCompositeOperation = 'lighter';

    if (form === 1 || form === 2) {
      // Eyes: a soft band and two bright points, breathing; louder voice → brighter.
      const e = projectAvatarPoint(EYES, view, box);
      const ex = box.left + e.x;
      const ey = box.top + e.y;
      const unit = e.k * box.height / 2; // pixels per avatar unit
      const glow = (0.46 + 0.2 * breath) * (0.75 + 0.25 * wake) + level * 0.6;
      const band = ctx.createRadialGradient(ex, ey, 0, ex, ey, unit * 0.2);
      band.addColorStop(0, rgba([225, 250, 255], glow * 0.85));
      band.addColorStop(0.45, rgba(cyan, glow * 0.4));
      band.addColorStop(1, rgba(cyan, 0));
      ctx.save();
      ctx.translate(ex, ey);
      ctx.scale(1, 0.32);
      ctx.translate(-ex, -ey);
      ctx.fillStyle = band;
      ctx.beginPath();
      ctx.arc(ex, ey, unit * 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      const c = Math.cos(view.rot || 0);
      for (const side of [-1, 1]) {
        const p = projectAvatarPoint([side * 0.05, EYES[1], EYES[2]], view, box);
        const px = box.left + p.x;
        const py = box.top + p.y;
        const r = unit * (0.028 + level * 0.012) * (0.75 + 0.25 * Math.max(0, side * -Math.sin(view.rot || 0) + c));
        const dot = ctx.createRadialGradient(px, py, 0, px, py, r * 2.4);
        dot.addColorStop(0, rgba([255, 255, 255], 0.75 * glow + 0.1));
        dot.addColorStop(0.35, rgba(cyan, 0.45 * glow));
        dot.addColorStop(1, rgba(cyan, 0));
        ctx.fillStyle = dot;
        ctx.beginPath();
        ctx.arc(px, py, r * 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (form === 0) {
      // The core shape: its heart pulses.
      const p = projectAvatarPoint(CORE, view, box);
      const unit = p.k * box.height / 2;
      const r = unit * (0.32 + 0.05 * breath + level * 0.12);
      const g = ctx.createRadialGradient(box.left + p.x, box.top + p.y, 0, box.left + p.x, box.top + p.y, r);
      g.addColorStop(0, rgba([220, 248, 255], 0.12 + 0.06 * breath + level * 0.3));
      g.addColorStop(1, rgba(cyan, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(box.left + p.x, box.top + p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Listening: soft rings move out from the head. Speaking: a halo that follows the voice.
    const head = projectAvatarPoint(form === 0 ? CORE : HEAD, view, box);
    const hx = box.left + head.x;
    const hy = box.top + head.y;
    const unit = head.k * box.height / 2;
    ripple += ((state === 'listening' ? 1 : 0) - ripple) * Math.min(1, dt * 3);
    if (ripple > 0.01 && !reduced.matches) {
      for (let i = 0; i < 3; i++) {
        const ph = (t * 0.42 + i / 3) % 1;
        const r = unit * (0.42 + ph * 0.62);
        ctx.strokeStyle = rgba(cyan, ripple * (1 - ph) * (0.16 + level * 0.3));
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(hx, hy, r, r * 0.92, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (state === 'speaking' || level > 0.04) {
      const r = unit * (0.58 + level * 0.22);
      const g = ctx.createRadialGradient(hx, hy, unit * 0.3, hx, hy, r);
      g.addColorStop(0, rgba(cyan, 0));
      g.addColorStop(0.7, rgba(cyan, 0.05 + level * 0.12));
      g.addColorStop(1, rgba(cyan, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(hx, hy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // ── B. menu nodes and their lines ─────────────────────────────────────────────────────────

  const NODE_KEYS = ['memory', 'skills', 'character', 'settings'];
  const subText = { memory: '', skills: '', character: '', settings: '' };
  const subTitle = { settings: '' }; // full name for the tooltip when the line is shortened
  let lineCache = { sig: '', lines: [] };

  /** The four menu buttons in order, found by their connector SVG (not by class names). */
  function menuNodes() {
    const first = document.getElementById('tc-path-0');
    const svg = first && first.ownerSVGElement;
    const host = svg && svg.parentElement;
    if (!host || !visible(host)) return null;
    const buttons = [...host.querySelectorAll(':scope > div > button')];
    if (buttons.length !== 4) return null;
    return { svg, host, buttons };
  }

  function drawSubLabels(menu) {
    menu.buttons.forEach((button, i) => {
      const key = NODE_KEYS[i];
      const text = subText[key];
      const label = [...button.querySelectorAll('span')].find((s) => s.classList.contains('font-mono') && s.childElementCount === 0);
      let sub = button.querySelector('.jv-node-sub');
      button.setAttribute('data-jv-node', key);
      if (!text || !label) { if (sub) sub.remove(); button.classList.remove('jv-has-sub'); return; }
      if (!sub) {
        sub = el('span', { className: 'jv-node-sub' });
        sub.setAttribute('aria-hidden', 'true');
        (label.offsetParent || button).append(sub);
      }
      if (sub.textContent !== text) sub.textContent = text;
      // The line is pointer-transparent: the full name goes on the node itself (only when it differs).
      const tip = subTitle[key] && subTitle[key] !== text ? subTitle[key] : '';
      if (tip && button.title !== tip && (!button.title || button.dataset.jvTip)) { button.title = tip; button.dataset.jvTip = '1'; }
      else if (!tip && button.dataset.jvTip) { button.removeAttribute('title'); delete button.dataset.jvTip; }
      sub.style.left = `${label.offsetLeft}px`;
      button.classList.add('jv-has-sub');
    });
  }

  function linesOf(menu) {
    const paths = [0, 1, 2, 3].map((i) => document.getElementById(`tc-path-${i}`));
    const sig = paths.map((p) => (p ? p.getAttribute('d') : '')).join(';');
    if (sig !== lineCache.sig) {
      lineCache = {
        sig,
        lines: paths.map((p) => {
          const pts = p ? pathPoints(p.getAttribute('d')) : [];
          return pts.length > 1 ? { sampler: polylineSampler(pts), end: pts[pts.length - 1], rgb: hexRgb(p.getAttribute('stroke')) } : null;
        }),
      };
    }
    return lineCache.lines;
  }

  function drawLinks(t) {
    const menu = menuNodes();
    if (!menu) return;
    const host = menu.host;
    const { svg } = menu;
    // The canvas covers the SVG's box (the lines may reach outside the host).
    let canvas = host.querySelector(':scope > #jv-links-fx');
    if (!canvas) { canvas = el('canvas', { id: 'jv-links-fx' }); canvas.setAttribute('aria-hidden', 'true'); svg.after(canvas); }
    const w = parseFloat(svg.style.width) || svg.clientWidth;
    const h = parseFloat(svg.style.height) || svg.clientHeight;
    if (w < 8 || h < 8) return;
    const zoom = host.getBoundingClientRect().width / (host.offsetWidth || 1) || 1;
    const dpr = Math.min(2, (window.devicePixelRatio || 1) * zoom);
    if (canvas.style.width !== `${w}px`) canvas.style.width = `${w}px`;
    if (canvas.style.height !== `${h}px`) canvas.style.height = `${h}px`;
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    const card = avatarCard();
    const state = card ? card.getAttribute('data-jv-state') || '' : '';
    const busy = state === 'speaking' || state === 'thinking' ? 1.45 : 1;
    const covered = homeCovered();
    if (!covered && flashLater.size) { for (const key of flashLater) flashAt[key] = performance.now(); flashLater.clear(); }
    linesOf(menu).forEach((line, i) => {
      if (!line) return;
      const hover = menu.buttons[i] && menu.buttons[i].matches(':hover');
      // A node that was just used (memory saved, skill loaded, character or settings changed)
      // lights up with its whole line. While a window covers the home screen the light waits.
      const hot = covered ? holdHeat(NODE_KEYS[i]) : heat(NODE_KEYS[i]);
      if (menu.buttons[i]) menu.buttons[i].classList.toggle('jv-node-hot', hot > 0.05);
      if (hot > 0.01) {
        ctx.strokeStyle = rgba(line.rgb, 0.55 * hot);
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        for (let s = 0; s <= 24; s++) { const p = line.sampler.at(s / 24); if (s) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }
        ctx.stroke();
      }
      const speed = (0.34 + i * 0.03) * busy * (hover ? 2 : 1) * (1 + hot * 2.2);
      const bright = (hover ? 1.6 : 1) * (1 + hot * 1.4);
      for (let k = 0; k < 2; k++) {
        const u = reduced.matches ? 0.62 + k * 0.2 : (t * speed + i * 0.29 + k * 0.5) % 1;
        // Tail: short segments fading out behind the head.
        const TAIL = 0.16;
        let prev = line.sampler.at(Math.max(0, u - TAIL));
        for (let s = 1; s <= 10; s++) {
          const f = s / 10;
          const p = line.sampler.at(Math.max(0, u - TAIL * (1 - f)));
          ctx.strokeStyle = rgba(line.rgb, f * f * 0.7 * bright);
          ctx.lineWidth = 0.6 + f * 1.6;
          ctx.beginPath();
          ctx.moveTo(prev[0], prev[1]);
          ctx.lineTo(p[0], p[1]);
          ctx.stroke();
          prev = p;
        }
        const [x, y] = line.sampler.at(u);
        const g = ctx.createRadialGradient(x, y, 0, x, y, 8);
        g.addColorStop(0, rgba([255, 255, 255], 0.75 * Math.min(1, bright)));
        g.addColorStop(0.3, rgba(line.rgb, 0.5 * bright));
        g.addColorStop(1, rgba(line.rgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, Math.PI * 2);
        ctx.fill();
        // Arrival: a short flash where the line meets the avatar box.
        if (u > 0.93 && !reduced.matches) {
          const a = (u - 0.93) / 0.07;
          const [ex, ey] = line.end;
          const fg = ctx.createRadialGradient(ex, ey, 0, ex, ey, 10 + a * 6);
          fg.addColorStop(0, rgba(line.rgb, 0.45 * (1 - a) * bright));
          fg.addColorStop(1, rgba(line.rgb, 0));
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(ex, ey, 10 + a * 6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    });
    ctx.globalCompositeOperation = 'source-over';
  }

  let nodesAt = 0;
  async function loadNodeData(force) {
    if (!force && Date.now() - nodesAt < 30000) return;
    nodesAt = Date.now();
    // Each line shows as soon as its own answer is in (one slow channel must not hold the others).
    subText.character = characterLabel((key) => { try { return localStorage.getItem(key); } catch { return null; } }, LANG);
    queue();
    const fill = (key, channel, label) => invoke(channel).then((res) => { const text = label(res); if (text || !subText[key]) subText[key] = text; queue(); }, () => {});
    await Promise.all([fill('memory', 'memory:status', (res) => memoryLabel(res, LANG)), fill('skills', 'skills-get-all', (res) => skillsLabel(res, LANG)), fill('settings', 'voice-beta:get-config', (res) => { subTitle.settings = brainTitle(res); return brainLabel(res); })]);
    // Still empty (the engine was starting): ask again soon instead of in 30 s.
    if (!subText.memory || !subText.settings) nodesAt = Date.now() - 25000;
  }

  // ── C. the globe ───────────────────────────────────────────────────────────────────────────

  function drawGlobe(t) {
    const orb = [...document.querySelectorAll('[data-globe="orb"]')].find(visible);
    if (!orb) return;
    const fx = overlay(orb, 'jv-globe-fx');
    if (!fx) return;
    const { ctx, w, h } = fx;
    // The same size rule the globe uses for itself.
    const r = Math.max(30, Math.min(h / 2 - 26, w / 2 - 30));
    const cx = w / 2;
    const cy = h / 2;
    const tilt = -0.32;
    const rx = r * 1.2;
    const ry = r * 0.28;
    const ring = (a) => [cx + Math.cos(a) * rx * Math.cos(tilt) - Math.sin(a) * ry * Math.sin(tilt), cy + Math.cos(a) * rx * Math.sin(tilt) + Math.sin(a) * ry * Math.cos(tilt)];
    const behind = (a) => Math.sin(a) < 0; // the upper half of the ring passes behind the globe
    const outside = (p) => Math.hypot(p[0] - cx, p[1] - cy) > r + 0.5;
    // The orbit: faint behind, a little brighter in front.
    ctx.lineWidth = 0.8;
    for (let s = 0; s < 96; s++) {
      const a0 = (s / 96) * Math.PI * 2;
      const a1 = ((s + 1) / 96) * Math.PI * 2;
      const p0 = ring(a0);
      const p1 = ring(a1);
      if (behind(a0) && (!outside(p0) || !outside(p1))) continue;
      ctx.strokeStyle = rgba(cyan, behind(a0) ? 0.1 : 0.2);
      ctx.beginPath();
      ctx.moveTo(p0[0], p0[1]);
      ctx.lineTo(p1[0], p1[1]);
      ctx.stroke();
    }
    // A satellite with a short trail.
    const sa = reduced.matches ? 0.9 : t * 0.32;
    ctx.globalCompositeOperation = 'lighter';
    for (let s = 12; s >= 0; s--) {
      const a = sa - s * 0.035;
      const p = ring(a);
      if (behind(a) && !outside(p)) continue;
      const f = 1 - s / 12;
      ctx.fillStyle = rgba(s ? cyan : [235, 252, 255], s ? f * 0.32 : 0.95);
      ctx.beginPath();
      ctx.arc(p[0], p[1], s ? 0.6 + f : 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    const head = ring(sa);
    if (!(behind(sa) && !outside(head))) {
      const g = ctx.createRadialGradient(head[0], head[1], 0, head[0], head[1], 7);
      g.addColorStop(0, rgba(cyan, 0.45));
      g.addColorStop(1, rgba(cyan, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 7, 0, Math.PI * 2);
      ctx.fill();
    }
    // A slow shimmer along the rim.
    const ra = reduced.matches ? -2.2 : -t * 0.18;
    for (let s = 0; s < 18; s++) {
      const f = Math.sin((s / 17) * Math.PI);
      ctx.strokeStyle = rgba([200, 245, 255], 0.16 * f);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 0.6, ra + s * 0.05, ra + (s + 1) * 0.05);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // ── D. Your World: weather and headlines; chat: recent conversations ──────────────────────────

  let brief = { weather: null, place: null, news: [] };
  let briefAt = 0;
  let recent = [];
  let recentAt = 0;

  async function loadBrief(force) {
    if (!force && Date.now() - briefAt < 10 * 60000) return;
    briefAt = Date.now();
    const [profile, feed] = await Promise.all([invoke('load-user-profile').catch(() => null), invoke('world-feed:get', {}).catch(() => null)]);
    const place = placeOf(profile);
    let weather = null;
    if (place) {
      const res = await invoke('weather:get', { lat: place.lat, lon: place.lon }).catch(() => null);
      weather = weatherNow(res, Date.now(), LANG);
    }
    brief = { weather, place, news: headlines(feed, 3) };
    if (!brief.news.length) briefAt = Date.now() - 9.5 * 60000; // the feed was still loading: again in 30 s
    queue();
  }

  async function loadRecent(force) {
    if (!force && Date.now() - recentAt < 20000) return;
    recentAt = Date.now();
    recent = recentChats(await invoke('load-chats').catch(() => null), 3);
    if (!recent.length) recentAt = Date.now() - 15000; // try again in 5 s
    queue();
  }

  /** The lowest thing a person can see in the panel, skipping our own cards and the to-do card. */
  function lowestContent(panel, skip) {
    const seen = (node) => (node.checkVisibility ? node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : visible(node));
    const frame = panel.getBoundingClientRect();
    let lowest = 0;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement;
      if (!host || skip(host) || !n.nodeValue.trim() || !seen(host)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const box = range.getBoundingClientRect();
      if (box.height > 0 && box.bottom > lowest) lowest = box.bottom;
    }
    for (const node of panel.querySelectorAll('canvas, img, svg, button, [class*="rounded"]')) {
      if (skip(node) || !seen(node)) continue;
      const box = node.getBoundingClientRect();
      if (box.height > 0 && box.height < frame.height * 0.9 && box.bottom > lowest) lowest = box.bottom;
    }
    return lowest;
  }

  /** A side panel folded into a narrow rail (its content is made inert). */
  const panelCollapsed = (panel, heading) => panel.offsetWidth < 180 || Boolean(heading && heading.closest('[inert]'));

  function drawBrief() {
    const heading = [...document.querySelectorAll('h2')].find((h) => /^your world$/i.test(h.textContent.trim()) && visible(h));
    const panel = heading && heading.closest('[data-tour="your-world"]');
    let card = document.getElementById('jv-brief');
    if (!panel || panelCollapsed(panel, heading) || (!brief.weather && !brief.news.length)) { if (card) card.remove(); return; }
    if (!card || card.parentElement !== panel) {
      if (card) card.remove();
      card = el('div', { id: 'jv-brief' });
      if (getComputedStyle(panel).position === 'static') panel.style.position = 'relative';
      panel.append(card);
    }
    const sig = JSON.stringify([brief.weather, brief.place && brief.place.name, brief.news.map((n) => n.url)]);
    if (card.dataset.sig !== sig) {
      card.dataset.sig = sig;
      const kids = [el('h4', { textContent: say('Today', 'আজ') })];
      if (brief.weather && brief.place) {
        kids.push(el('div', { className: 'jv-wx' }, [
          el('b', { textContent: `${brief.weather.temp}°` }),
          el('span', { textContent: [brief.weather.sky, brief.place.name].filter(Boolean).join(' · ') }),
        ]));
      }
      for (const item of brief.news) {
        // The headline opens the story; "Ask" puts a question about it into the chat box.
        const open = el('button', { type: 'button', className: 'jv-news-open', title: `${item.title}\n${say('Opens the story in your browser', 'ব্রাউজারে খবরটা খুলবে')}` }, [el('span', { textContent: item.title }), el('small', { textContent: item.source })]);
        open.addEventListener('click', () => { invoke('world-feed:open', item.url).catch(() => {}); });
        const ask = el('button', { type: 'button', className: 'jv-news-ask', textContent: say('Ask', 'জিজ্ঞেস'), title: say('Put "Tell me more about…" in the chat box', 'চ্যাটে "এটা নিয়ে আরও বলো…" লিখে দেবে') });
        ask.setAttribute('aria-label', `${say('Ask Jarvis about', 'Jarvis-কে জিজ্ঞেস করুন')}: ${item.title}`);
        ask.addEventListener('click', () => { if (!fillChat(askLine(item.title, LANG))) ask.title = say('Open the chat panel first', 'আগে চ্যাট প্যানেল খুলুন'); });
        kids.push(el('div', { className: 'jv-news' }, [open, ask]));
      }
      card.replaceChildren(...kids);
    }
    // Under everything else in the panel (the to-do card included), only where it fits; fewer
    // headlines when space is short.
    card.style.visibility = 'hidden';
    card.style.display = '';
    for (const row of card.querySelectorAll('.jv-news')) row.style.display = '';
    const frame = panel.getBoundingClientRect();
    const zoom = frame.width / (panel.offsetWidth || frame.width) || 1;
    let lowest = lowestContent(panel, (node) => card.contains(node));
    // The to-do card's own frame (its padding is below its last line of text).
    const todo = document.getElementById('jv-todo');
    if (todo && panel.contains(todo) && todo.style.display !== 'none') lowest = Math.max(lowest, todo.getBoundingClientRect().bottom);
    const top = (lowest - frame.top) / zoom + 14;
    const room = panel.clientHeight - 14 - top;
    const rows = [...card.querySelectorAll('.jv-news')];
    while (card.offsetHeight > room && rows.length) rows.pop().style.display = 'none';
    const shown = rows.some((r) => r.style.display !== 'none') || Boolean(card.querySelector('.jv-wx'));
    if (!shown || card.offsetHeight > room) card.style.display = 'none';
    else card.style.top = `${Math.round(top)}px`;
    card.style.visibility = '';
  }

  /** Open a chat through the panel's own History list (matching by its title). */
  function openChat(chat) {
    const panel = document.querySelector('[data-tour="right-panel"]');
    if (!panel) return;
    const tab = [...panel.querySelectorAll('button, [role="tab"]')].find((b) => /^history$/i.test(b.textContent.trim()) && visible(b));
    if (!tab) return;
    tab.click();
    let tries = 0;
    const find = () => {
      const want = (chat.ownTitle || chat.title).toLowerCase();
      const hit = [...panel.querySelectorAll('button, [role="button"], li, a')].filter(visible)
        .find((n) => n.textContent.trim().toLowerCase().startsWith(want) && n.textContent.length < want.length + 80);
      if (hit) { hit.click(); return; }
      if (++tries < 8) setTimeout(find, 150);
    };
    setTimeout(find, 150);
  }

  function drawRecent() {
    const ideas = document.getElementById('jv-ideas');
    let box = document.getElementById('jv-recent');
    const side = ideas && ideas.closest('[data-tour="right-panel"]');
    if (!ideas || !visible(ideas) || !recent.length || (side && panelCollapsed(side))) { if (box) box.remove(); return; }
    if (!box || box.previousElementSibling !== ideas) {
      if (box) box.remove();
      box = el('div', { id: 'jv-recent' });
      ideas.after(box);
    }
    const now = Date.now();
    const sig = JSON.stringify(recent.map((c) => [c.id, c.title, ago(c.at, now, LANG)]));
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.replaceChildren(
      el('h4', { textContent: say('Recent', 'সাম্প্রতিক') }),
      ...recent.map((chat) => {
        const row = el('button', { type: 'button', title: chat.title }, [el('span', { textContent: chat.title }), el('small', { textContent: ago(chat.at, now, LANG) })]);
        row.addEventListener('click', () => openChat(chat));
        return row;
      }),
    );
  }

  // ── G. live activity at the avatar, nodes that react, background work ────────────────────────

  /** Puts text into the chat box without sending it, focused, cursor at the end. True when done. */
  function fillChat(text) {
    const panel = document.querySelector('[data-tour="right-panel"]');
    const box = panel && [...panel.querySelectorAll('textarea, input[type="text"], input:not([type])')].find(visible);
    if (!box) return false;
    const proto = box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* not a text field */ }
    return true;
  }

  // G1. Node light: flash(key) lights a node and its line for FLASH_MS.
  const FLASH_MS = 2000;
  const flashAt = {};
  const flashLater = new Set(); // lit while a window covered the home screen: shown when it closes
  function flash(key) {
    if (!NODE_KEYS.includes(key)) return;
    if (homeCovered()) flashLater.add(key); else flashAt[key] = performance.now();
    run();
  }
  function heat(key) {
    const at = flashAt[key];
    if (!at) return 0;
    const k = 1 - (performance.now() - at) / FLASH_MS;
    if (k <= 0) { delete flashAt[key]; return 0; }
    return Math.min(1, k * 1.6); // full for the first part, then fades
  }
  /** A window covers the home screen: the light keeps waiting (shown once the window closes). */
  function holdHeat(key) { if (flashAt[key]) flashAt[key] = performance.now(); return 0; }
  // Asked every frame: the answer is kept for 400 ms (a window opening shows within that).
  let coveredAt = -1e9;
  let coveredWas = false;
  function homeCovered() {
    const now = performance.now();
    if (now - coveredAt < 400) return coveredWas;
    coveredAt = now;
    coveredWas = false;
    for (const node of document.querySelectorAll('[role="dialog"]:not(#jv-task-panel), [data-jv-win]')) {
      if (visible(node) && node.getBoundingClientRect().width > 400) { coveredWas = true; break; }
    }
    return coveredWas;
  }

  // G2. What the brain is doing right now, in plain words, at the top of the avatar's frame.
  const acts = new Map(); // id → { text, tool, at }
  let actLast = null; // the step that ended last: { text, ok, at }
  let actSeq = 0;
  const ACT_MAX_MS = 120000; // a step that never reported its end is dropped after this

  function actStart(id, tool, label) {
    const node = nodeForTool(tool);
    if (node) flash(node);
    const text = activityText(tool, label, LANG);
    if (!text) return;
    acts.set(id, { text, tool, at: Date.now() });
    drawActivity();
  }

  function actEnd(id, ok) {
    const step = acts.get(id);
    if (!step) return;
    acts.delete(id);
    // A step that failed a moment ago stays on show even when another one then ends well.
    const failShowing = actLast && !actLast.ok && Date.now() - actLast.at < 2600;
    if (ok === false || !failShowing) actLast = { text: step.text, ok: ok !== false, at: Date.now() };
    // Memory or skills changed: their node lines show the new count.
    if (nodeForTool(step.tool)) setTimeout(() => loadNodeData(true), 1500);
    drawActivity();
    setTimeout(drawActivity, 1300);
    setTimeout(drawActivity, 2700);
  }

  /** The bundle's tool runner calls this (tools/patch-bundle.js); its result is passed on untouched. */
  function toolHook(name, args, ctx, runTool) {
    const id = `t${++actSeq}`;
    try { actStart(id, name, ''); } catch { /* never in the tool's way */ }
    let result;
    try { result = runTool(name, args, ctx); } catch (err) { try { actEnd(id, false); } catch { /* ignore */ } throw err; }
    Promise.resolve(result).then(
      (r) => { try { actEnd(id, !(r && r.trace && r.trace.success === false)); } catch { /* ignore */ } },
      () => { try { actEnd(id, false); } catch { /* ignore */ } },
    );
    return result;
  }

  /** Jarvis Voice's steps as the chat shows them: phase 1 = started, 0 = ended. */
  function stepHook(phase, id, tool, label, ok) {
    try { if (phase) actStart(`s${id}`, tool, label); else actEnd(`s${id}`, ok); } catch { /* never break the chat */ }
  }

  function drawActivity() {
    const card = avatarCard();
    const box = presenceBox(card);
    let hud = document.getElementById('jv-act');
    const now = Date.now();
    for (const [id, step] of acts) if (now - step.at > ACT_MAX_MS) acts.delete(id);
    const live = [...new Set([...acts.values()].map((s) => s.text))];
    let text = '';
    let mode = '';
    if (live.length) { text = live[live.length - 1]; mode = 'busy'; }
    else if (actLast && now - actLast.at < (actLast.ok ? 1200 : 2600)) { text = actLast.text; mode = actLast.ok ? 'done' : 'fail'; }
    if (!box || !text) { if (hud) hud.remove(); return; }
    if (!hud || hud.parentElement !== box) {
      if (hud) hud.remove();
      hud = el('div', { id: 'jv-act' }, [el('i'), el('span'), el('small')]);
      hud.setAttribute('role', 'status');
      hud.setAttribute('aria-live', 'polite');
      box.prepend(hud);
    }
    hud.dataset.mode = mode;
    hud.querySelector('span').textContent = text;
    hud.querySelector('small').textContent = mode === 'fail' ? say('did not work', 'হয়নি') : live.length > 1 ? `+${LANG === 'bn' ? bnNum(live.length - 1) : live.length - 1}` : '';
    hud.title = mode === 'busy' && live.length > 1 ? live.join('\n') : '';
  }

  /** The corner of the avatar's frame that holds the activity line and the task chip. */
  function presenceBox(card) {
    let box = document.getElementById('jv-presence');
    if (!card) { if (box) box.remove(); return null; }
    if (!box || box.parentElement !== card) {
      if (box) box.remove();
      box = el('div', { id: 'jv-presence' });
      card.append(box);
    }
    return box;
  }

  // G3. Background work: a slim progress line along the bottom of the avatar's frame and a chip
  // with the task's goal; a click opens the Task panel (preload's app-drawn block).
  const taskMap = new Map();
  let tasksAt = 0;
  function rememberTask(task) { if (task && typeof task.id === 'string') taskMap.set(task.id, task); }
  async function loadTasks(force) {
    if (!force && Date.now() - tasksAt < 60000) return;
    tasksAt = Date.now();
    const res = await invoke('voice-beta:tasks', { action: 'list' }).catch(() => null);
    if (res && Array.isArray(res.tasks)) { taskMap.clear(); res.tasks.forEach(rememberTask); }
    drawTasks();
  }

  /** One `voice-beta:task` event. Also on globalThis.__jvHome.task, so a scripted check (smoke run) can show a task. */
  function onTask(task) { rememberTask(task); drawTasks(); }
  globalThis.__jvHome = {
    task: onTask,
    /** Frames and draw time since the last call (smoke runs measure the overlay's cost with it). */
    perf: () => { const out = { frames: perf.frames, drawMs: Math.round(perf.ms * 10) / 10, overMs: Math.round(performance.now() - perf.since) }; perf.frames = 0; perf.ms = 0; perf.since = performance.now(); return out; },
    /** Stops (true) or restarts (false) the drawing, to compare the page's cost without it. */
    pause: (on) => { paused = Boolean(on); if (paused) halt(); else run(); return paused; },
  };

  function openTaskPanel() {
    if (document.getElementById('jv-task-panel')) return;
    const pill = document.getElementById('jv-task-pill');
    if (pill) pill.click();
  }

  function drawTasks() {
    const card = avatarCard();
    const sum = taskSummary([...taskMap.values()], LANG);
    let chip = document.getElementById('jv-task-chip');
    let line = document.getElementById('jv-task-line');
    if (!card || !sum) { if (chip) chip.remove(); if (line) line.remove(); return; }
    const box = presenceBox(card);
    if (!chip || chip.parentElement !== box) {
      if (chip) chip.remove();
      chip = el('button', { type: 'button', id: 'jv-task-chip' }, [el('i'), el('b'), el('span')]);
      chip.addEventListener('click', openTaskPanel);
      box.append(chip);
    }
    if (!line || line.parentElement !== card) {
      if (line) line.remove();
      line = el('button', { type: 'button', id: 'jv-task-line' }, [el('i')]);
      line.addEventListener('click', openTaskPanel);
      card.append(line);
    }
    const state = sum.needs ? 'needs' : sum.paused ? 'paused' : 'running';
    const pct = sum.progress == null ? null : Math.round(sum.progress * 100);
    const kicker = LANG === 'bn'
      ? (sum.needs ? 'আপনাকে দরকার' : sum.paused ? 'থেমে আছে' : sum.count > 1 ? `${bnNum(sum.count)}টি কাজ` : 'কাজ')
      : (sum.needs ? 'Needs you' : sum.paused ? 'Paused' : sum.count > 1 ? `${sum.count} tasks` : 'Task');
    const pctText = pct == null ? '' : LANG === 'bn' ? `${bnNum(pct)}%` : `${pct}%`;
    const tip = `${sum.label}${pct != null ? ` (${pctText} ${say('done', 'শেষ')})` : ''}${sum.goal ? `\n${sum.goal}` : ''}\n${say('Click to open your tasks', 'ক্লিক করে আপনার কাজগুলো দেখুন')}`;
    for (const node of [chip, line]) { node.dataset.state = state; node.title = tip; node.toggleAttribute('data-indet', pct == null); }
    chip.setAttribute('aria-label', tip.replace(/\n/g, '. '));
    line.setAttribute('aria-label', tip.replace(/\n/g, '. '));
    chip.querySelector('b').textContent = pct != null ? `${kicker} · ${pctText}` : kicker;
    chip.querySelector('span').textContent = sum.goal || sum.label;
    line.firstChild.style.width = pct != null ? `${Math.max(4, pct)}%` : '';
  }

  // G4. Settings: a save that worked lights the SETTINGS node (once the window is closed).
  function watchSettingsSave() {
    const until = Date.now() + 12000;
    const look = () => {
      const ok = [...document.querySelectorAll('.bg-emerald-500\\/10.text-emerald-400')].some(visible);
      if (ok) { flash('settings'); loadNodeData(true); return; }
      if (Date.now() < until) setTimeout(look, 300);
    };
    setTimeout(look, 300);
  }

  // ── E. background ──────────────────────────────────────────────────────────────────────────

  function drawBackground() {
    if (document.getElementById('jv-bg')) return;
    const bg = el('div', { id: 'jv-bg' }, [el('i', { className: 'jv-aur a1' }), el('i', { className: 'jv-aur a2' }), el('i', { className: 'jv-grid' })]);
    bg.setAttribute('aria-hidden', 'true');
    document.body.prepend(bg);
  }

  // The background moves a few pixels a second, so it is moved here 10 times a second (5 while
  // another app has the focus) instead of by CSS animations, which repainted the whole window at
  // the screen's full rate. Same path and timing as the old keyframes; still with reduced motion.
  const BG_MS = 100;
  let bgAt = -1e9;
  function driveBackground(now) {
    if (reduced.matches || now - bgAt < (focused ? BG_MS : BG_MS * 2)) return;
    bgAt = now;
    const bg = document.getElementById('jv-bg');
    if (!bg) return;
    const [a1, a2, grid] = bg.children;
    const pose = bgPose(now / 1000);
    if (a1) a1.style.transform = `translate3d(${pose.a1.x.toFixed(3)}vmax, ${pose.a1.y.toFixed(3)}vmax, 0) scale(${pose.a1.s.toFixed(4)})`;
    if (a2) a2.style.transform = `translate3d(${pose.a2.x.toFixed(3)}vmax, ${pose.a2.y.toFixed(3)}vmax, 0) scale(${pose.a2.s.toFixed(4)})`;
    if (grid) grid.style.transform = `translate3d(${pose.grid.x.toFixed(2)}px, ${pose.grid.y.toFixed(2)}px, 0)`;
  }

  // ── idle cost: the app's own drawings (tools/patch-bundle.js, round 9) ─────────────────────────
  // The particle avatar, the Your World globe, the menu's coloured lines and the brief's rings
  // ask here before drawing a frame:
  //   __jvGate(node)    true while a window or panel lies over the whole drawing (the frame is
  //                     skipped; the last one stays on screen). Checked at most every 300 ms.
  //   __jvIdleMs(node)  least time between idle avatar frames (idleFrameMs).
  //   __jvLinesSkip(n)  the coloured lines measure the page each frame: full rate only while the
  //                     layout moves (resize, a transition), otherwise 4 times a second.
  let focused = document.hasFocus();
  window.addEventListener('focus', () => { focused = true; });
  window.addEventListener('blur', () => { focused = false; });
  const coverSeen = new WeakMap(); // node → { at, covered }
  const hitAt = (x, y) => document.elementFromPoint(x, y);
  // A layer above the page: a dialog / app window, or anything inside a fixed-position layer.
  function isOver(hit) {
    if (hit.closest('[role="dialog"], [aria-modal="true"], [data-jv-win]')) return true;
    for (let n = hit; n && n !== document.body; n = n.parentElement) {
      if (n.id === 'jv-bg') return false;
      if (getComputedStyle(n).position === 'fixed') return true;
    }
    return false;
  }
  function gate(node) {
    if (!node || !node.isConnected) return false;
    const now = performance.now();
    const seen = coverSeen.get(node);
    if (seen && now - seen.at < 300) return seen.covered;
    let covered = false;
    const host = (node.closest && node.closest('[data-tour="voice-card"], [data-tour="your-world"]')) || node;
    try { covered = boxCovered(node.getBoundingClientRect(), host, hitAt, isOver); } catch { covered = false; }
    coverSeen.set(node, { at: now, covered });
    return covered;
  }
  function idleMs(node) {
    let hovered = false;
    if (pointer && node && node.getBoundingClientRect) {
      const card = node.closest('[data-tour="voice-card"]') || node;
      const r = card.getBoundingClientRect();
      hovered = pointer.x >= r.left && pointer.x <= r.right && pointer.y >= r.top && pointer.y <= r.bottom;
    }
    return idleFrameMs({ hovered, focused });
  }
  let layoutMovedAt = 0;
  const layoutMoved = () => { layoutMovedAt = performance.now(); };
  const linesAt = new WeakMap();
  function linesSkip(node) {
    if (gate(node)) return true;
    const now = performance.now();
    const res = layoutGate(now, layoutMovedAt, linesAt.get(node) || -1e9);
    linesAt.set(node, res.at);
    return res.skip;
  }

  // ── stillness (round 10): the menu's flowing lights and the windows' glass ───────────────────
  // The menu's lights are the app's own CSS and SVG animations (the dots ride `tc-flow-*`
  // keyframes, the dashes an SVG <animate>); they kept the compositor busy at the screen's full
  // rate even when nobody could see them. `html.jv-still` pauses the CSS ones (jv-home.css) and
  // the SVG clock is paused here. `html.jv-covered` drops the glass blur of a window that covers
  // the home screen: its own background is nearly opaque, and the blur had to be redone for
  // every frame of anything moving behind it.
  let touchedAt = performance.now();
  let talkAt = -1e9;
  let stillWas = null;
  function applyStill() {
    const now = performance.now();
    if (av && (Number(av.level) > 0.04 || Number(av.wake) > 0.3)) talkAt = now;
    const covered = homeCovered();
    const still = stillState({ hidden: document.hidden, covered, focused: document.hasFocus(), idleMs: now - touchedAt, talking: now - talkAt < 5000 });
    const root = document.documentElement;
    if (root.classList.contains('jv-covered') !== covered) root.classList.toggle('jv-covered', covered);
    if (still !== stillWas) { stillWas = still; root.classList.toggle('jv-still', still); }
    for (const path of document.querySelectorAll('path[id^="tc-path-"]')) {
      const svg = path.ownerSVGElement;
      if (!svg || typeof svg.pauseAnimations !== 'function') continue;
      if (still !== svg.animationsPaused()) { if (still) svg.pauseAnimations(); else svg.unpauseAnimations(); }
    }
  }
  function touched() {
    touchedAt = performance.now();
    if (stillWas) applyStill();
  }

  // ── loop and upkeep ────────────────────────────────────────────────────────────────────────

  const FRAME_MS = 1000 / 30;
  // Frames drawn and the time they took (read by a scripted check through __jvHome.perf()).
  const perf = { frames: 0, ms: 0, since: performance.now() };
  let raf = 0;
  let last = 0;
  let clock = 0;
  const warned = new Set(); // each drawing reports its first failure once
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const gap = now - last;
    // 30 fps while Jarvis has the focus, 15 fps while another app does; nothing while a window
    // covers the home screen (the drawings are behind it).
    const step = reduced.matches ? 1000 : document.hasFocus() ? FRAME_MS : FRAME_MS * 2;
    if (gap < step - 2) return;
    if (homeCovered()) { last = now; for (const key of Object.keys(flashAt)) flashAt[key] = performance.now(); return; }
    const dt = last ? Math.min(0.1, gap / 1000) : 1 / 30;
    last = now;
    clock += dt;
    const t0 = performance.now();
    try { driveBackground(now); } catch { /* never break the page */ }
    for (const draw of [drawAvatar, drawLinks, drawGlobe]) {
      try { draw(clock, dt); } catch (err) { if (!warned.has(draw)) { warned.add(draw); console.warn('[jv-home]', draw.name, err && err.message); } }
    }
    perf.frames += 1;
    perf.ms += performance.now() - t0;
  }
  let paused = false;
  const run = () => { if (!raf && !document.hidden && !paused) { last = 0; raf = requestAnimationFrame(frame); } };
  const halt = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };

  // ── F. the avatar's thought bubble stays inside the avatar's frame ────────────────────────────
  // The app hangs the bubble to the left of the head, half across the frame's edge and over the
  // Memory line. Here it sits in the frame's top-left corner (jv-home.css .jv-th) and the three
  // puffs trail from its lower-right corner toward the face. Runs inside the mutation callback, so
  // the bubble never paints in the old place.
  function placeThought() {
    for (const thought of document.querySelectorAll('.thought')) {
      const bubble = thought.querySelector('.thought-bubble');
      const home = thought.clientWidth >= 300;
      thought.classList.toggle('jv-th', home);
      if (!bubble || !home) continue;
      const x = bubble.offsetLeft + bubble.offsetWidth;
      const y = bubble.offsetTop + bubble.offsetHeight;
      const spots = { 'thought-puff-1': [x - 14, y - 2], 'thought-puff-2': [x - 2, y + 10], 'thought-puff-3': [x + 7, y + 19] };
      for (const puff of thought.querySelectorAll('.thought-puff')) {
        const key = [...puff.classList].find((c) => spots[c]);
        if (!key) continue;
        const [left, top] = spots[key];
        if (puff.style.left !== `${left}px`) { puff.style.left = `${left}px`; puff.style.top = `${top}px`; }
      }
    }
  }

  let queued = 0;
  function refresh() {
    queued = 0;
    try { drawBackground(); } catch { /* never break the page */ }
    try { const menu = menuNodes(); if (menu) drawSubLabels(menu); } catch { /* never break the page */ }
    try { drawBrief(); } catch { /* never break the page */ }
    try { drawRecent(); } catch { /* never break the page */ }
    try { placeThought(); } catch { /* never break the page */ }
    try { drawActivity(); drawTasks(); } catch { /* never break the page */ }
  }
  // After jv-polish (250 ms), so the to-do card and the chat chips are already in place.
  function queue() { if (!queued) queued = setTimeout(refresh, 420); }

  function start() {
    if (!api() || !api().invoke) return;
    try { cyan = cyanRgb(); } catch { /* default */ }
    new MutationObserver((records) => {
      const thoughtMoved = (r) => r.type === 'childList' && Boolean(
        (r.target.closest && r.target.closest('.thought'))
        || [...r.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.thought, .thought-bubble') || n.querySelector('.thought'))));
      if (records.some(thoughtMoved)) {
        try { placeThought(); } catch { /* never break the page */ }
      }
      if (records.every((r) => { const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; return t && t.closest && t.closest(OWN); })) return;
      queue();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queue);
    if (typeof ResizeObserver === 'function') {
      const sizes = new ResizeObserver(queue);
      const watch = () => { for (const p of document.querySelectorAll('[data-tour="your-world"], [data-tour="right-panel"]')) if (!sizes.seen?.has(p)) { (sizes.seen = sizes.seen || new WeakSet()).add(p); sizes.observe(p); } };
      watch();
      setInterval(watch, 3000);
    }
    window.addEventListener('focus', () => { loadNodeData(true); loadRecent(true); });
    window.addEventListener('jarvis:character-changed', () => { flash('character'); loadNodeData(true); });
    // G. The tool runner and Jarvis Voice's steps report here (tools/patch-bundle.js).
    globalThis.__jvTool = toolHook;
    globalThis.__jvStep = stepHook;
    // Round 9: the app's own drawings ask before each frame (see "idle cost" above).
    globalThis.__jvGate = gate;
    globalThis.__jvIdleMs = idleMs;
    globalThis.__jvLinesSkip = linesSkip;
    window.addEventListener('resize', layoutMoved);
    // Round 10: the menu's lights stand still while nobody can see them move (see "stillness").
    for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(type, touched, { passive: true, capture: true });
    window.addEventListener('focus', applyStill);
    window.addEventListener('blur', applyStill);
    setInterval(() => { try { applyStill(); } catch { /* never break the page */ } }, 500);
    for (const type of ['transitionrun', 'transitionend', 'animationstart', 'animationend']) document.addEventListener(type, layoutMoved, true);
    try {
      api().on('voice-beta:task', onTask);
      api().on('voice-beta:state', (st) => { if (st && st.state === 'ready') setTimeout(() => loadTasks(true), 600); });
    } catch { /* no events: the list is read every minute */ }
    document.addEventListener('click', (e) => {
      const b = e.target && e.target.closest && e.target.closest('button');
      if (b && /^save & apply$/i.test(b.textContent.trim())) watchSettingsSave();
    }, true);
    document.addEventListener('visibilitychange', () => {
      document.documentElement.classList.toggle('jv-hidden', document.hidden);
      if (document.hidden) halt(); else { run(); queue(); }
      try { applyStill(); } catch { /* never break the page */ }
    });
    const tick = () => { if (document.hidden) return; loadNodeData(false); loadBrief(false); loadRecent(false); loadTasks(false); queue(); };
    tick();
    setInterval(tick, 5000);
    queue();
    run();
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
