// Jarvis's settings as data: its 22 sections with their groups, choices and defaults, in Jarvis's own words. settings/window.ts draws
// them. PINs, passwords, tokens and API keys are only ever typed in Jarvis itself, so those are actions here, not fields.
import { w } from './text';

type Base = { label: string; hint?: string; /** Shown only while another setting has this value. */ when?: [string, string] };
export type Item = Base & (
  | { kind: 'switch'; key: string; def?: boolean }
  | { kind: 'choice'; key: string; def: string; of: [value: string, label: string, hint?: string][] }
  | { kind: 'text'; key: string; def?: string; place?: string; /** What is taken; anything else is not saved. */ ok?: RegExp }
  | { kind: 'list'; key: string; place?: string; max: number; none?: string }
  | { kind: 'act'; id: string; word: string }
  | { kind: 'page'; id: string; word: string }
  | { kind: 'note' });
export interface Group { title?: string; hint?: string; adv?: boolean; items: Item[] }
export interface Section { id: string; group: string; label: string; note: string; intro?: string; basic?: boolean; groups: Group[] }

type More = Partial<Pick<Base, 'hint' | 'when'>>;
const on = (key: string, label: string, hint?: string, def = false, more: More = {}): Item => ({ kind: 'switch', key, label, hint, def, ...more });
const pick = (key: string, label: string, def: string, of: [string, string, string?][], more: More = {}): Item => ({ kind: 'choice', key, label, def, of, ...more });
const text = (key: string, label: string, more: More & { def?: string; place?: string; ok?: RegExp } = {}): Item => ({ kind: 'text', key, label, ...more });
const list = (key: string, label: string, max: number, more: More & { place?: string; none?: string } = {}): Item => ({ kind: 'list', key, label, max, ...more });
const act = (id: string, label: string, word: string, hint?: string, more: More = {}): Item => ({ kind: 'act', id, label, word, hint, ...more });
const page = (id: string, label: string, word: string, hint?: string): Item => ({ kind: 'page', id, label, word, hint });
const note = (label: string, hint?: string): Item => ({ kind: 'note', label, hint });

const Clock = /^([01]?\d|2[0-3]):[0-5]\d$/, Http = /^https?:\/\/[^\s]+$/i;
const Brains: [string, string][] = [['gemini', 'Gemini'], ['anthropic', 'Claude'], ['openrouter', 'OpenRouter'], ['groq', 'Groq'], ['ollama', w('settings.brain.ollamaName')]];
const key = (id: string, name: string, badge: string) => act('keys.' + id, name, w('common.edit'), badge);

export const SECTIONS: Section[] = [
  { id: 'keys', group: w('settings.group.ai'), label: w('settings.nav.keys'), note: w('settings.nav.keysNote'), intro: w('settings.keys.intro'), basic: true, groups: [{ items: [
    key('gemini', 'Google Gemini', w('keys.badge.needed')), key('openrouter', 'OpenRouter', w('keys.badge.optional')), key('anthropic', 'Claude (Anthropic)', w('keys.badge.optional')), key('groq', 'Groq', w('keys.badge.optional'))] }] },
  { id: 'brain', group: w('settings.group.ai'), label: w('settings.nav.brain'), note: w('settings.nav.brainNote'), intro: w('settings.brain.intro'), groups: [
    { title: w('settings.brain.main'), items: [pick('n.brain.main', w('settings.brain.main'), 'gemini', Brains), text('n.brain.model', w('settings.brain.model'), { ok: /^[\w.:/@-]{0,120}$/ })] },
    { title: w('rmx.lite.title'), items: [on('n.brain.lite', w('rmx.lite.label'), w('rmx.lite.hint')), text('n.brain.liteSize', w('rmx.lite.size'), { def: '8', ok: /^([1-9]\d?|1\d\d|200)$/ })] },
    { title: w('settings.brain.server'), hint: w('settings.brain.serverHint'), items: [text('n.brain.ollama', w('settings.brain.address'), { place: 'http://127.0.0.1:11434', ok: Http }),
      pick('n.brain.vision', w('rmx.vision.label'), 'unset', [['unset', w('rmx.vision.unset'), w('rmx.vision.unsetHint')], ['yes', w('rmx.vision.yes'), w('rmx.vision.yesHint')], ['no', w('rmx.vision.no'), w('rmx.vision.noHint')]])] },
    { title: w('settings.brain.ladder'), items: [list('n.brain.spares', w('settings.brain.sparesLabel'), 4, { place: 'claude', none: w('settings.brain.noSpares') })] },
    { title: w('think.title'), items: [pick('n.brain.thinking', w('think.label'), 'low', [['low', w('think.low'), w('think.lowHint')], ['medium', w('think.medium'), w('think.mediumHint')], ['high', w('think.high'), w('think.highHint')]])] },
    { title: w('route.title'), adv: true, items: [pick('n.brain.strong', w('route.strong.label'), '', [['', w('route.strong.none')], ...Brains], { hint: w('route.strong.hint') }), on('n.brain.summaryLocal', w('route.summary.label'), w('route.summary.hint'))] },
    { title: w('attachedStrings.title'), adv: true, items: [on('n.brain.attached', w('attachedStrings.label'), w('attachedStrings.hint'))] },
    { title: w('rmx.retired.title'), adv: true, items: [on('n.brain.retired', w('rmx.retired.label'), w('rmx.retired.hint')), on('n.brain.tokens', w('rmx.tokens.label'), w('rmx.tokens.hint'))] },
    { title: w('mydocs.title'), hint: w('mydocs.intro'), adv: true, items: [on('n.docs.on', w('mydocs.enable'), w('mydocs.enableHint')), list('n.docs.folders', w('mydocs.folders'), 10, { place: '/home/…', none: w('mydocs.noFolders'), when: ['n.docs.on', 'true'] }), act('docs.reindex', w('mydocs.status'), w('mydocs.reindex'), w('mydocs.neverRun'), { when: ['n.docs.on', 'true'] })] },
    { title: w('lessons.title'), adv: true, items: [on('n.lessons.on', w('lessons.enable'), w('lessons.enableHint')), act('lessons.clear', w('lessons.none'), w('lessons.clear'))] },
    { title: w('self.title'), adv: true, items: [on('n.self.on', w('self.label'), w('self.hint')), act('self.clear', w('self.clear'), w('self.clear'), w('self.clearHint'))] },
    { title: w('images.kind'), hint: w('images.set.intro'), adv: true, items: [text('n.images.model', w('images.set.default'), { hint: w('images.set.defaultHint'), ok: /^[\w.-]{0,80}$/ })] }] },
  { id: 'memory', group: w('settings.group.ai'), label: w('settings.nav.memory'), note: w('settings.nav.memoryNote'), intro: w('notesdir.intro'), groups: [
    { items: [page('memory', w('memory.overview'), w('explore.s.memory.t'), w('memory.pauseHint'))] },
    { title: w('memory.controls'), items: [on('n.memory.paused', w('memory.pause'), w('memory.pauseHint')), on('n.memory.review', w('memory.review.label'), w('memory.review.hint')), on('n.memory.start', w('memory.stateCard.label'), w('memory.stateCard.hint')), on('n.memory.corrections', w('memory.corrections.label'), w('memory.corrections.hint')), on('n.memory.commitments', w('commit.toggle'), w('commit.toggleHint')),
      pick('n.memory.limit', w('memory.spend.label'), '', [['', w('memory.spend.off')], ['1', '$1'], ['3', '$3'], ['5', '$5'], ['10', '$10']])] },
    { title: w('notesdir.title'), items: [on('n.notesdir.on', w('notesdir.enable'), w('notesdir.enableHint')), text('n.notesdir.folder', w('notesdir.folder'), { hint: w('notesdir.chooseHint'), place: '/home/…', when: ['n.notesdir.on', 'true'] }), list('n.notesdir.readonly', w('notesdir.readOnly'), 20, { hint: w('notesdir.readOnlyHint'), none: w('notesdir.readOnlyNone'), when: ['n.notesdir.on', 'true'] }), text('n.notesdir.write', w('notesdir.write'), { hint: w('notesdir.writeHint'), when: ['n.notesdir.on', 'true'] })] }] },
  { id: 'voice', group: w('settings.group.voice'), label: w('voice.title'), note: w('voice.intro'), intro: w('voice.intro'), basic: true, groups: [
    { title: w('lane.settingsTitle'), hint: w('lane.settingsIntro'), items: [pick('n.voice.lane', w('lane.settingsTitle'), 'new', [['new', w('lane.newName'), w('lane.newHere')], ['classic', w('lane.classicName'), w('lane.classicHere')]])] },
    { title: w('voice.speechAndVoice'), items: [
      pick('n.voice.speech', w('voice.speech'), 'cloud', [['cloud', w('voice.opt.cloud'), w('voice.opt.cloudHint')], ['auto', w('voice.opt.auto'), w('voice.opt.autoHint')], ['offline', w('voice.opt.offline'), w('voice.opt.offlineHint')]]),
      pick('n.voice.ears', w('voice.ears'), 'base', [['base', w('voice.opt.base'), w('voice.opt.baseHint')], ['small', w('voice.opt.small'), w('voice.opt.smallHint')]]),
      pick('n.voice.voice', w('voice.characterVoice'), 'live', [['live', w('voice.opt.live'), w('voice.opt.liveHint')], ['tts', w('voice.opt.tts'), w('voice.opt.ttsHint')]]), page('characters', w('char.rowTitle'), w('char.change'), w('character.intro'))] },
    { title: w('slang.title'), hint: w('slang.hint'), items: [list('n.voice.languages', w('slang.choose'), 4, { place: 'hi-IN', none: w('slang.none') })] },
    { title: w('voice.listening'), items: [pick('n.voice.listen', w('voice.howListens'), 'conversation', [['conversation', w('voice.opt.conversation'), w('voice.opt.conversationHint')], ['ptt', w('voice.opt.ptt'), w('voice.opt.pttHint')]]), act('ptt.shortcut', w('voice.shortcut'), w('common.edit'), w('ptt.note'), { when: ['n.voice.listen', 'ptt'] })] },
    { title: w('wake.group'), items: [on('n.voice.wake', w('wake.label'), w('wake.hint')), on('n.voice.wakeCommand', w('wake.commandLabel'), w('wake.commandHint'), false, { when: ['n.voice.wake', 'true'] }), on('n.voice.clap', w('clap.label'), w('clap.hint')), on('n.voice.quiet', w('quiet.label'), w('quiet.hint'))] },
    { title: w('voice.typed'), items: [on('n.voice.speakTyped', w('voice.speakTyped'), w('voice.speakTypedHint'))] },
    { title: w('meet.set.title'), hint: w('meet.set.hint'), adv: true, items: [on('n.meet.offer', w('meet.set.offer')), on('n.meet.summary', w('meet.set.summary'), undefined, true), on('n.meet.keep', w('meet.set.keep')), act('meeting.start', w('meet.prepTitle'), w('meet.set.startNow'))] },
    { title: w('audio.title'), hint: w('audio.hint'), adv: true, items: [act('audio.mic', w('audio.mic'), w('common.edit'), w('audio.systemDefault')), act('audio.speaker', w('audio.speaker'), w('audio.testSpeaker'), w('audio.systemDefault'))] },
    { title: w('remind.title'), hint: w('remind.hint'), adv: true, items: [page('routines', w('remind.title'), w('routines.title'), w('routines.intro')), on('n.followups.on', w('pro.fu.toggle'), w('pro.fu.hint'))] }] },
  { id: 'gesture', group: w('settings.group.voice'), label: w('settings.nav.gesture'), note: w('settings.nav.gestureNote'), intro: w('gesture.intro'), groups: [
    { title: w('gesture.control'), hint: w('gesture.safety'), items: [act('gesture.start', w('gesture.control'), w('gesture.start'))] },
    { title: w('gesture.feel'), items: [pick('n.gesture.reach', w('gesture.reach'), 'medium', [['small', w('gesture.small'), w('gesture.smallHint')], ['medium', w('gesture.medium'), w('gesture.mediumHint')], ['large', w('gesture.large'), w('gesture.largeHint')]]), on('n.gesture.natural', w('gesture.natural'), w('gesture.naturalHint'), true)] }] },
  { id: 'safety', group: w('settings.group.trust'), label: w('settings.nav.safety'), note: w('safety.intro'), intro: w('safety.intro'), basic: true, groups: [
    { items: [pick('n.safety.approvals', w('safety.approvals'), 'ask', [['full-trust', w('safety.trust'), w('safety.trustHint')], ['ask', w('safety.ask'), w('safety.askHint')]]), on('n.safety.irreversible', w('safety.approval'), w('safety.approvalHint'), true, { when: ['n.safety.approvals', 'ask'] }), on('n.safety.clip', w('safety.clip'), w('safety.clipHint'))] },
    { title: w('localOnlyStrings.title'), items: [on('n.safety.local', w('localOnlyStrings.label'), w('localOnlyStrings.hint'))] },
    { title: w('blocked.title'), hint: w('blocked.hint'), adv: true, items: [list('n.safety.blocked', w('blocked.title'), 100, { place: 'shutdown' })] },
    { title: w('ws.title'), adv: true, items: [on('n.web.ask', w('ws.ask'), w('ws.askHint'), true), on('n.web.redact', w('ws.redact'), w('ws.redactHint'), true)] },
    { title: w('chrome.title'), hint: w('chrome.intro'), adv: true, items: [on('n.chrome.on', w('chrome.enable'), w('chrome.enableHint')), list('n.chrome.sites', w('chrome.sites'), 50, { hint: w('chrome.sitesHint'), place: 'example.com', none: w('chrome.noSites'), when: ['n.chrome.on', 'true'] }), act('chrome.pair', w('chrome.setup'), w('chrome.pair'), w('chrome.state.notPaired'), { when: ['n.chrome.on', 'true'] }), act('chrome.stop', w('chrome.tabs'), w('chrome.stopAll'), w('chrome.noTabs'), { when: ['n.chrome.on', 'true'] })] }] },
  { id: 'facelock', group: w('settings.group.trust'), label: w('settings.nav.facelock'), note: w('settings.nav.facelockNote'), intro: w('facelock.intro'), groups: [{ items: [
    act('facelock.setup', w('facelock.state'), w('facelock.setUp'), w('facelock.setupHint')), act('facelock.rescan', w('facelock.rescan'), w('facelock.rescan'), w('facelock.onHint')), act('facelock.pin', w('facelock.changePin'), w('facelock.changePin')), act('facelock.lock', w('facelock.lockNow'), w('facelock.lockNow')), act('facelock.off', w('facelock.turnOff'), w('facelock.turnOffConfirm'), w('facelock.turnOffHint'))] }] },
  { id: 'people', group: w('settings.group.trust'), label: w('people.nav'), note: w('people.navNote'), intro: w('people.intro'), basic: true, groups: [
    { items: [act('people.on', w('people.state'), w('people.turnOn'), w('people.offLead')), act('people.prove', w('people.proveWho'), w('people.prove'), w('people.proveHint')), page('people', w('people.list'), w('people.add'))] },
    { title: w('people.biometrics'), items: [on('n.people.biometrics', w('people.biometrics'), w('people.biometricsHint')), on('n.people.watch', w('people.watch'), w('people.watchHint'), false, { when: ['n.people.biometrics', 'true'] }), pick('n.people.every', w('people.watchEvery'), '30', [['10', '10 s'], ['30', '30 s'], ['60', '60 s']], { when: ['n.people.watch', 'true'] }), on('n.people.os', w('people.os.switch'), w('people.os.hint'))] },
    { title: w('people.rules'), hint: w('people.rulesHint'), items: [pick('n.people.rules', w('people.rulesLabel'), 'log', [['log', w('people.rulesLog')], ['enforce', w('people.rulesEnforce')]])] },
    { title: w('people.mem.title'), items: [on('n.people.memory', w('people.mem.switch'), w('people.mem.hint'))] }] },
  { id: 'notify', group: w('settings.group.pc'), label: w('settings.nav.notify'), note: w('settings.nav.notifyNote'), intro: w('notify.intro'), groups: [
    { title: w('notify.quiet'), hint: w('notify.quietHint'), items: [on('n.notify.quiet', w('notify.quiet')), text('n.notify.from', w('notify.from'), { def: '22:00', ok: Clock, when: ['n.notify.quiet', 'true'] }), text('n.notify.to', w('notify.to'), { def: '07:00', ok: Clock, when: ['n.notify.quiet', 'true'] })] },
    { title: w('pro.quiet.title'), hint: w('pro.quiet.hint'), items: [act('quiet.1', w('pro.quiet.for1'), w('pro.quiet.for1')), act('quiet.6', w('pro.quiet.for6'), w('pro.quiet.for6')), act('quiet.end', w('pro.quiet.end'), w('pro.quiet.end'), w('pro.quiet.endHint'))] },
    { title: w('notify.alerts'), items: [on('n.notify.phone', w('notify.phone'), w('notify.phoneHint')), on('n.notify.health', w('notify.health'), w('notify.healthHint'), true)] },
    { title: w('nr.live.title'), adv: true, items: [on('n.reader.on', w('nr.live.toggle'), w('nr.live.toggleHint')), pick('n.reader.mode', w('nr.filter'), 'all', [['all', w('nr.mode.all')], ['only', w('nr.mode.only')], ['except', w('nr.mode.except')]], { when: ['n.reader.on', 'true'] }), list('n.reader.apps', w('nr.filter'), 50, { place: 'Telegram', when: ['n.reader.on', 'true'] })] }] },
  { id: 'startup', group: w('settings.group.pc'), label: w('settings.nav.startup'), note: w('settings.nav.startupNote'), intro: w('startup.note1'), groups: [
    { items: [on('n.startup.login', w('explore.s.startup.t'), w('startup.hint')), note(w('startup.notes'), w('startup.note2')), note(w('startup.note3'))] },
    { title: w('cli.title'), adv: true, items: [on('n.startup.cli', w('cli.label'), w('cli.hint')), note(w('cli.linuxTitle'), w('cli.linuxOther'))] }] },
  { id: 'interface', group: w('settings.group.pc'), label: w('settings.nav.interface'), note: w('settings.nav.interfaceNote'), basic: true, groups: [
    { title: w('iface.orb'), hint: w('iface.orbHint'), items: [pick('n.iface.orb', w('iface.orbLabel'), 'character', [['character', w('iface.orbCharacter'), w('iface.orbCharacterHint')], ['holo', w('iface.orbHolo'), w('iface.orbHoloHint')], ['aura', w('iface.orbAura'), w('iface.orbAuraHint')]]), on('n.iface.own', w('iface.orbOwn'), w('iface.orbOwnHint'))] },
    { title: w('theme.title'), items: [pick('n.iface.theme', w('theme.title'), 'default', [['default', w('theme.default'), w('theme.defaultHint')], ['hacker', w('theme.hacker'), w('theme.hackerHint')], ['danger', w('theme.danger'), w('theme.dangerHint')], ['cyberpunk', w('theme.cyberpunk'), w('theme.cyberpunkHint')]])] },
    { title: w('iface.quality'), hint: w('iface.qualityHint'), adv: true, items: [pick('n.iface.quality', w('iface.qualityLabel'), 'auto', [['auto', w('iface.qualityAuto')], ['cinematic', w('iface.qualityCinematic'), w('iface.qualityCinematicHint')], ['balanced', w('iface.qualityBalanced'), w('iface.qualityBalancedHint')], ['lightweight', w('iface.qualityLightweight'), w('iface.qualityLightweightHint')]])] },
    { items: [on('n.iface.boot', w('iface.bootShow'), w('iface.bootHint'), true), on('n.iface.float', w('iface.floatingOn'), w('iface.floatingHint')), on('n.iface.sounds', w('iface.soundsOn'), w('iface.soundsHint'), true), on('n.iface.followMotion', w('motion.follow'), w('motion.followHint'), true)] },
    { title: w('cards.settingsTitle'), adv: true, items: [on('n.iface.cards', w('cards.settingsOn'), w('cards.settingsHint')), on('n.iface.quick', w('iface.quickOn'), w('iface.quickHint'), true)] },
    { title: w('set.title'), adv: true, items: [on('n.ask.area', w('set.areaLabel')), on('n.ask.cursor', w('set.cursorLabel'))] },
    { title: w('screenCtl.title'), adv: true, items: [on('n.screen.control', w('screenCtl.label'), w('screenCtl.hint')), on('n.screen.walk', w('walk.label'), w('walk.hint')), on('n.screen.draw', w('draw.label'), w('draw.hint')), on('n.screen.pointer', w('pointerPreview.label'), w('pointerPreview.hint')), on('n.screen.table', w('elementTableStrings.label'), w('elementTableStrings.hint')), on('n.screen.textLane', w('textLaneStrings.label'), w('textLaneStrings.hint'))] },
    { title: w('liveStrings.title'), hint: w('liveStrings.hint'), adv: true, items: [act('live.consent', w('liveStrings.label'), w('liveStrings.agree'), w('liveStrings.consentWho'))] }] },
  { id: 'devices', group: w('settings.group.pc'), label: w('settings.nav.devices'), note: w('settings.nav.devicesNote'), intro: w('boards.intro'), groups: [{ items: [on('n.boards.on', w('boards.enable'), w('boards.enableHint')), act('boards.add', w('boards.none'), w('boards.add'), w('boards.portHint'), { when: ['n.boards.on', 'true'] }), on('n.boards.home', w('boards.homeToggle'), w('boards.homeHint'))] }] },
  { id: 'teach', group: w('settings.group.pc'), label: w('settings.nav.teach'), note: w('settings.nav.teachNote'), intro: w('teach.intro'), groups: [{ items: [on('n.teach.on', w('teach.label'), w('teach.hint')), act('teach.start', w('teach.title'), w('teach.start'), w('teach.howStop'), { when: ['n.teach.on', 'true'] }), page('skills', w('teach.drafts'), w('explore.s.skills.t'), w('teach.noDrafts'))] }] },
  { id: 'profile', group: w('settings.group.you'), label: w('settings.nav.profile'), note: w('settings.nav.profileNote'), intro: w('profile.intro'), basic: true, groups: [{ items: [text('n.profile.name', w('profile.name')), text('n.profile.location', w('profile.location')), text('n.profile.profession', w('profile.profession'))] }] },
  { id: 'account', group: w('settings.group.you'), label: w('settings.nav.account'), note: w('settings.nav.accountNote'), intro: w('account.intro'), basic: true, groups: [
    { items: [act('account.signin', w('account.notSignedIn'), w('account.signIn')), act('account.google', 'Google', w('account.google')), act('account.create', w('account.yours'), w('account.create'))] },
    { title: w('privacy.group'), hint: w('privacy.hint'), items: [on('n.privacy.usage', w('privacy.usageLabel'), w('privacy.usageHint')), act('memory.export', w('privacy.exportMemory'), w('privacy.exportMemory')), act('data.erase', w('erase.title'), w('erase.start'), w('erase.cannotUndo'))] }] },
  { id: 'billing', group: w('settings.group.you'), label: w('bill.setTitle'), note: w('bill.navNote'), groups: [{ items: [act('billing.open', w('bill.licTitle'), w('bill.title'), w('bill.outside'))] }] },
  { id: 'mail', group: w('settings.group.links'), label: w('mail.nav'), note: w('mail.navNote'), intro: w('mail.intro'), basic: true, groups: [
    { items: [act('mail.google', w('mail.google'), w('mail.connect'), w('mail.notConnected')), act('mail.microsoft', w('mail.microsoft'), w('mail.connect'), w('mail.notConnected')), act('ics.add', w('ics.link'), w('ics.addLink'), w('ics.hint'))] },
    { title: w('mailx.work.title'), hint: w('mailx.work.hint'), items: [text('n.work.from', w('mailx.work.start'), { def: '09:00', ok: Clock }), text('n.work.to', w('mailx.work.end'), { def: '18:00', ok: Clock })] },
    { title: w('mailx.vip.title'), items: [on('n.vip.on', w('mailx.vip.toggle'), w('mailx.vip.hint')), pick('n.vip.every', w('mailx.vip.every'), '15', [['5', '5 min'], ['15', '15 min'], ['30', '30 min'], ['60', '60 min']], { when: ['n.vip.on', 'true'] }), list('n.vip.senders', w('mailx.vip.addLabel'), 50, { place: 'boss@company.com', none: w('mailx.vip.none') })] }] },
  { id: 'home', group: w('settings.group.links'), label: w('shome.nav'), note: w('shome.navNote'), intro: w('shome.intro'), groups: [
    { title: w('shome.connection'), items: [text('n.home.url', w('shome.url'), { place: 'http://192.168.1.20:8123', ok: Http }), act('home.token', w('shome.token'), w('common.edit'), w('shome.how')), act('home.test', w('shome.status'), w('shome.test'), w('shome.notConnected'))] },
    { title: w('shome.allowTitle'), hint: w('shome.allowHint'), items: [list('n.home.areas', w('shome.areas'), 50, { none: w('shome.areasHint') }), list('n.home.devices', w('shome.devices'), 200, { place: 'light.kitchen', none: w('shome.devicesHint') }), note(w('shome.approveNote'))] }] },
  { id: 'map', group: w('settings.group.links'), label: w('geo.set.nav'), note: w('geo.set.navNote'), intro: w('geo.set.intro'), groups: [
    { items: [pick('n.map.provider', w('geo.set.provider'), '', [['', w('geo.set.none')], ['maptiler', 'MapTiler']]), act('map.key', w('geo.set.key'), w('common.edit'), w('geo.set.keyHint'))] },
    { title: w('geo.set.routingTitle'), hint: w('geo.set.routingIntro'), items: [pick('n.map.routing', w('geo.set.routingProvider'), '', [['', w('geo.set.routingNone')], ['openrouteservice', 'OpenRouteService']]), act('map.routingKey', w('geo.set.routingKey'), w('common.edit'), w('geo.set.routingKeyHint'))] }] },
  { id: 'connectors', group: w('settings.group.links'), label: w('conn.nav'), note: w('conn.navNote'), intro: w('conn.intro'), groups: [{ items: [act('connectors.add', w('conn.none'), w('conn.add'), w('conn.brainNote')), pick('n.conn.policy', w('conn.policy'), 'ask', [['ask', w('conn.policy.ask'), w('conn.policy.askHint')], ['reads', w('conn.policy.reads'), w('conn.policy.readsHint')], ['all', w('conn.policy.all'), w('conn.policy.allHint')]])] }] },
  { id: 'phone', group: w('settings.group.links'), label: w('settings.nav.phone'), note: w('settings.nav.phoneNote'), intro: w('phone.intro'), basic: true, groups: [
    { title: w('phone.getApp'), items: [act('phone.start', w('phone.start'), w('phone.start'), w('phone.startHint')), note(w('phone.step1')), note(w('phone.step2')), note(w('phone.step3'))] },
    { title: w('dev.title'), hint: w('dev.intro'), items: [act('phone.devices', w('dev.none'), w('common.refresh'))] },
    { title: w('phone.canDo'), items: [note(w('phone.can1')), note(w('phone.can2')), note(w('phone.can3')), note(w('phone.can4')), note(w('phone.can5'))] }] },
  { id: 'about', group: w('settings.group.app'), label: w('settings.nav.about'), note: w('settings.nav.aboutNote'), basic: true, groups: [{ items: [
    act('tour', w('tour.group'), w('tour.start'), w('tour.groupHint')), act('diagnostics.export', w('about.diagnostics'), w('about.export'), w('about.diagnosticsHint')), act('legal.privacy', w('privacy.legalGroup'), w('privacy.policy'), w('privacy.legalHint')), act('feedback', w('feedback.title'), w('feedback.send'), w('feedback.hint'))] }] },
];
