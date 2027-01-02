'use strict';
/**
 * The notification centre and hardware monitor, a due reminder's notice, the reminder watch, and the
 * learned wake time for "after I wake up" routines. Moved out of main.js as it stood (version 1 split,
 * no behaviour change); main.js makes it once and uses the names it gives back.
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change or are set after this is made.
 */

function createNotifyReminders(ctx) {
  const {
    APP_NAME, LAUNCH_REMINDER_ID, SMOKE, app, createHardwareMonitor, createNotifyCenter, createOsReminders,
    createReminderWatch, handle, heardSummary, learnQuietHours, named, path, readVoiceReminders, services,
  } = ctx;
  /** Notification centre (quiet hours, cooldown, phone) + hardware monitor. Other services call services.notifyCenter.notify(). */
  // Learned wake time for "after I wake up" routines: the end of the quiet hours the user's own messages
  // show (sleep-inference.js) + 15 min, kept here and refreshed every few hours. Only a morning end
  // (04:00 to 12:00) counts; otherwise null and the routine keeps its own time.
  const WAKE_AFTER_MIN = 15;
  const WAKE_REFRESH_MS = 3 * 60 * 60 * 1000;
  const learnedWake = { time: null, timer: null };
  async function refreshLearnedWake() {
    try {
      const chats = await services.chatStore?.load?.();
      const r = learnQuietHours({ chats: chats || [], now: Date.now() });
      let time = null;
      if (r.ok) {
        const [h, m] = r.end.split(':').map(Number);
        const minutes = h * 60 + m + WAKE_AFTER_MIN;
        if (h >= 4 && h < 12) time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      }
      learnedWake.time = time;
    } catch (err) {
      console.warn('[Routines] learned wake time:', err?.message || err);
    }
    if (!learnedWake.timer) {
      learnedWake.timer = setInterval(() => { void refreshLearnedWake(); }, WAKE_REFRESH_MS);
      try { learnedWake.timer.unref?.(); } catch { /* ignore */ }
    }
  }

  function buildNotifyServices(userDataDir) {
    try {
      const { Notification } = require('electron');
      services.notifyCenter = createNotifyCenter({
        userDataDir,
        showNotification: ({ title, body, urgent }) => {
          // An urgent alert (a reminder that is due, a critically low battery, an overheating CPU)
          // also sounds the alarm in the Jarvis window, whatever the interface-sounds switch says.
          let inWindow = false;
          if (urgent) { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) { ctx.mainWindow.webContents.send('notify:urgent', { title: String(title || '').slice(0, 120) }); inWindow = true; } } catch { /* window gone */ } }
          // false: nothing was shown anywhere, so notify-center does not count it as delivered.
          if (Notification.isSupported && !Notification.isSupported()) return inWindow;
          try { services.cockpitLink?.notice({ title, body, urgent }); } catch { /* the link is optional */ }
          new Notification({ title: named(title || APP_NAME), body: named(body || ''), silent: false, ...(urgent ? { urgency: 'critical' } : null) }).show();
        },
        sendToPhone: (text) => services.phonePush?.send(text),
        now: () => Date.now(),
        log: console,
      });
      services.notifyCenter.start();
    } catch (err) {
      console.warn('[Notify] could not start:', err?.message || err);
      return;
    }

    handle('notify:get-settings', () => services.notifyCenter.getSettings());
    handle('notify:set-settings', (partial) => services.notifyCenter.setSettings(partial));
    // Learned quiet hours: a suggestion from the user's own message times, never applied by itself.
    handle('notify:learned-quiet', async () => {
      let chats;
      try { chats = await services.chatStore?.load?.(); } catch { chats = null; }
      try {
        return learnQuietHours({ chats: chats || [], now: Date.now(), current: services.notifyCenter.getSettings().quietHours });
      } catch (err) {
        return { ok: false, reason: 'failed', error: err?.message || String(err) };
      }
    });
    // Per-tool success rate and time over the last days (tool-stats.js).
    handle('tool-stats:summary', (args) => services.toolStats ? { ...services.toolStats.summary({ days: args?.days }), runs: services.toolStats.recentRuns({ limit: 10 }) } : { ok: false, error: 'not_running' });
    // "Did Jarvis understand?": how often the user had to say the same thing again (Status → AI brain).
    handle('heard:summary', async () => {
      try {
        const chats = await services.chatStore?.load?.();
        return heardSummary({ chats: chats || [], now: Date.now() });
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    });

    try {
      services.hardwareMonitor = createHardwareMonitor({
        si: () => require('systeminformation'),
        notify: (alert) => services.notifyCenter.notify(alert),
        isEnabled: () => services.notifyCenter.getSettings().hardwareAlerts,
        intervalMs: 60000,
        log: console,
      });
      if (!ctx.safeMode) services.hardwareMonitor.start();
    } catch (err) {
      console.warn('[Hardware] could not start:', err?.message || err);
    }
  }

  // A due reminder → the notification centre when there is one, else a desktop notification + phone push.
  async function notifyReminder({ key, title, body, priority, phone }) {
    if (typeof services.notifyCenter?.notify === 'function') {
      return services.notifyCenter.notify({ key, title, body, priority, phone });
    }
    const { Notification } = require('electron');
    if (Notification.isSupported()) new Notification({ title: named(title), body: named(body), urgency: 'critical' }).show();
    if (phone && services.phonePush) services.phonePush.send(body, { title }).catch(() => {});
    return { ok: true };
  }

  function startReminderWatch(userDataDir, { isHeld = () => false } = {}) {
    try {
      services.reminderWatch = createReminderWatch({
        readReminders: () => readVoiceReminders(),
        isSessionLive: () => (services.voiceBeta?.conversationLive ? services.voiceBeta.conversationLive() : false),
        notify: notifyReminder,
        // Follow-ups with a time (memory "remind me", meeting notes' "Remind me"): shown like a reminder, once.
        readFollowUps: (opts) => services.memory?.dueTimedFollowUps?.(opts) ?? [],
        markFollowUpRaised: (id) => services.memory?.markFollowUpAsked?.(id),
        // A follow-up names what it is about: it waits behind Face Lock and sign-in, like the event follow-ups.
        isFollowUpHeld: isHeld,
        stateFile: path.join(userDataDir, 'reminder-watch.json'),
        log: console,
      });
      services.reminderWatch.start();
      if (LAUNCH_REMINDER_ID) services.reminderWatch.fireNow(LAUNCH_REMINDER_ID).catch(() => {});
    } catch (err) {
      console.warn('[ReminderWatch] could not start:', err?.message || err);
    }
    // Reminders that fire while Jarvis is closed: Windows scheduled tasks under \Jarvis\, systemd user
    // timers on Linux (platform/reminders.js).
    // Only the installed app registers them (dev and smoke runs never touch the system scheduler).
    if (require('../platform/reminders').schedulerKind() && app.isPackaged && !SMOKE) {
      try {
        services.osReminders = createOsReminders({
          readReminders: () => readVoiceReminders(),
          // An AppImage is started through its own file, not the unpacked binary inside the mount.
          launch: { command: process.env.APPIMAGE || process.execPath, args: [] },
          stateFile: path.join(userDataDir, 'os-reminders.json'),
          watchFile: require('../services/voice-reminders').remindersFile(),
          log: console,
        });
        services.osReminders.start();
      } catch (err) { console.warn('[OsReminders] could not start:', err?.message || err); }
    }
  }

  return {
    learnedWake, refreshLearnedWake, buildNotifyServices, notifyReminder, startReminderWatch,
  };
}

module.exports = { createNotifyReminders };
