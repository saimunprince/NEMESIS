'use strict';
/**
 * The two providers: Google (Gmail API + Google Calendar API) and Microsoft (Outlook / Microsoft
 * 365 through Microsoft Graph). Each one knows its sign-in addresses, the scopes it asks for (only
 * what the shipped tools use), and how to turn its API answers into the same plain shapes.
 *
 * `call(method, url, { json, headers })` is the service's authorised request: it returns the
 * parsed answer or throws an Error with `code` (and `status`).
 */
const { line, block, htmlToText, fromBase64Url, buildMime, localDateMs } = require('./text');

const MAX_BODY_CHARS = 8000;
const SNIPPET_CHARS = 240;

const iso = (ms) => new Date(ms).toISOString();
const q = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// ── Google ───────────────────────────────────────────────────────────────────

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

function gHeader(payload, name) {
  const h = (payload?.headers || []).find((x) => String(x?.name || '').toLowerCase() === name.toLowerCase());
  return h ? String(h.value || '') : '';
}

/** The text of a Gmail message: the first plain-text part, else the first HTML part made plain. */
function gBody(payload) {
  let plain = null;
  let html = null;
  const walk = (part, depth) => {
    if (!part || depth > 12 || (plain !== null)) return;
    const type = String(part.mimeType || '').toLowerCase();
    const attachment = Boolean(part.filename) || Boolean(part.body?.attachmentId);
    if (!attachment && part.body?.data) {
      if (type === 'text/plain' && plain === null) plain = fromBase64Url(part.body.data);
      else if (type === 'text/html' && html === null) html = fromBase64Url(part.body.data);
    }
    for (const child of Array.isArray(part.parts) ? part.parts : []) walk(child, depth + 1);
  };
  walk(payload, 0);
  if (plain !== null) return plain;
  if (html !== null) return htmlToText(html);
  return '';
}

const MAX_ATTENDEES = 30;
const NOTES_CHARS = 600;
/** One attendee, the same shape from both providers: { name, email, self, response }. */
const attendee = (name, email, self, response) => ({ name: line(name, 120), email: line(email, 254).toLowerCase(), self: self === true, response: line(response, 20) });
const notesOf = (text) => line(htmlToText(String(text || '')), NOTES_CHARS);

function gEvent(e) {
  if (!e || e.status === 'cancelled') return null;
  const allDay = Boolean(e.start?.date && !e.start?.dateTime);
  const start = allDay ? localDateMs(e.start.date) : Date.parse(e.start?.dateTime || '');
  const end = allDay ? localDateMs(e.end?.date) : Date.parse(e.end?.dateTime || '');
  if (!Number.isFinite(start)) return null;
  const attendees = (Array.isArray(e.attendees) ? e.attendees : [])
    .filter((a) => a && !a.resource && (a.email || a.displayName))
    .slice(0, MAX_ATTENDEES)
    .map((a) => attendee(a.displayName, a.email, a.self, a.responseStatus));
  const declined = attendees.some((a) => a.self && a.response === 'declined');
  return {
    id: line(e.id, 200),
    title: line(e.summary, 200) || '(no title)',
    start,
    end: Number.isFinite(end) ? end : start,
    allDay,
    location: line(e.location, 200),
    organizer: line(e.organizer?.displayName || e.organizer?.email, 120),
    // Free/busy (find_free_time): "Show as free" (transparent) or declined by the user = not busy.
    busy: e.transparency !== 'transparent' && !declined,
    organizerEmail: line(e.organizer?.email, 254).toLowerCase(),
    attendees,
    notes: notesOf(e.description),
  };
}

const google = {
  id: 'google',
  name: 'Google',
  needsSecret: true,
  revokes: true,
  /** Desktop app clients take any 127.0.0.1 port and path: nothing to register. */
  redirectToRegister: '',
  scopes: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/calendar.events',
  ],
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  clientIdOk: (v) => /^[0-9]{6,20}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/.test(v),
  secretOk: (v) => /^[A-Za-z0-9_-]{10,100}$/.test(v),

  authorizeUrl({ clientId, redirectUri, state, challenge }) {
    return `https://accounts.google.com/o/oauth2/v2/auth?${q({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: google.scopes.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
    })}`;
  },

  async profile(call) {
    const data = await call('GET', `${GMAIL}/profile`);
    return line(data?.emailAddress, 254);
  },

  async listEvents(call, { fromMs, toMs, max }) {
    const data = await call('GET', `${GCAL}?${q({ timeMin: iso(fromMs), timeMax: iso(toMs), singleEvents: 'true', orderBy: 'startTime', maxResults: max })}`);
    return (Array.isArray(data?.items) ? data.items : []).map(gEvent).filter(Boolean);
  },

  async addEvent(call, { title, startMs, endMs, location, notes }) {
    const data = await call('POST', GCAL, {
      json: {
        summary: title,
        start: { dateTime: iso(startMs) },
        end: { dateTime: iso(endMs) },
        ...(location ? { location } : null),
        ...(notes ? { description: notes } : null),
      },
    });
    return gEvent(data) || { id: line(data?.id, 200), title, start: startMs, end: endMs, allDay: false, location: location || '', organizer: '' };
  },

  async searchMail(call, { query, max }) {
    const list = await call('GET', `${GMAIL}/messages?${q({ q: query || 'in:inbox', maxResults: max })}`);
    const ids = (Array.isArray(list?.messages) ? list.messages : []).map((m) => String(m?.id || '')).filter((id) => /^[A-Za-z0-9]{6,64}$/.test(id)).slice(0, max);
    const out = await Promise.all(ids.map(async (id) => {
      try {
        const m = await call('GET', `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
        return {
          id,
          from: line(gHeader(m?.payload, 'From'), 200),
          subject: line(gHeader(m?.payload, 'Subject'), 250) || '(no subject)',
          date: Number(m?.internalDate) || Date.parse(gHeader(m?.payload, 'Date')) || 0,
          snippet: line(htmlToText(m?.snippet || ''), SNIPPET_CHARS),
        };
      } catch { return null; }
    }));
    return out.filter(Boolean);
  },

  validMessageId: (id) => /^[A-Za-z0-9]{6,64}$/.test(id),

  async readMail(call, id) {
    const m = await call('GET', `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
    const body = block(gBody(m?.payload), MAX_BODY_CHARS);
    return {
      id,
      from: line(gHeader(m?.payload, 'From'), 200),
      to: line(gHeader(m?.payload, 'To'), 400),
      cc: line(gHeader(m?.payload, 'Cc'), 400),
      subject: line(gHeader(m?.payload, 'Subject'), 250) || '(no subject)',
      date: Number(m?.internalDate) || Date.parse(gHeader(m?.payload, 'Date')) || 0,
      text: body.text,
      cut: body.cut,
    };
  },

  async createDraft(call, mail) {
    const raw = Buffer.from(buildMime(mail), 'utf8').toString('base64url');
    const data = await call('POST', `${GMAIL}/drafts`, { json: { message: { raw } } });
    return { id: line(data?.id, 200) };
  },

  async send(call, mail) {
    const raw = Buffer.from(buildMime(mail), 'utf8').toString('base64url');
    const data = await call('POST', `${GMAIL}/messages/send`, { json: { raw } });
    return { id: line(data?.id, 200) };
  },
};

// ── Microsoft ────────────────────────────────────────────────────────────────

const GRAPH = 'https://graph.microsoft.com/v1.0/me';
const UTC_PREFER = 'outlook.timezone="UTC"';

/** Graph's "2026-12-09T10:00:00.0000000" (UTC, as asked) → epoch ms. */
const graphUtc = (s) => Date.parse(`${String(s || '').replace(/\.\d+$/, '')}Z`);

function mEvent(e) {
  if (!e || e.isCancelled) return null;
  const allDay = e.isAllDay === true;
  const start = allDay ? localDateMs(e.start?.dateTime) : graphUtc(e.start?.dateTime);
  const end = allDay ? localDateMs(e.end?.dateTime) : graphUtc(e.end?.dateTime);
  if (!Number.isFinite(start)) return null;
  return {
    id: line(e.id, 400),
    title: line(e.subject, 200) || '(no title)',
    start,
    end: Number.isFinite(end) ? end : start,
    allDay,
    location: line(e.location?.displayName, 200),
    organizer: line(e.organizer?.emailAddress?.name || e.organizer?.emailAddress?.address, 120),
    // Free/busy (find_free_time): "Show as free" or declined by the user = not busy.
    busy: String(e.showAs || 'busy').toLowerCase() !== 'free' && String(e.responseStatus?.response || '').toLowerCase() !== 'declined',
    organizerEmail: line(e.organizer?.emailAddress?.address, 254).toLowerCase(),
    attendees: (Array.isArray(e.attendees) ? e.attendees : [])
      .filter((a) => a && String(a.type || '').toLowerCase() !== 'resource' && (a.emailAddress?.address || a.emailAddress?.name))
      .slice(0, MAX_ATTENDEES)
      .map((a) => attendee(a.emailAddress?.name, a.emailAddress?.address, false, a.status?.response)),
    notes: notesOf(e.bodyPreview),
  };
}

const mAddress = (r) => {
  const a = r?.emailAddress || {};
  const name = line(a.name, 120);
  const address = line(a.address, 254);
  return name && address && name !== address ? `${name} <${address}>` : address || name;
};

const graphMessage = ({ to, cc = [], subject, body }) => ({
  subject,
  body: { contentType: 'Text', content: body },
  toRecipients: to.map((address) => ({ emailAddress: { address } })),
  ...(cc.length ? { ccRecipients: cc.map((address) => ({ emailAddress: { address } })) } : null),
});

const microsoft = {
  id: 'microsoft',
  name: 'Microsoft',
  needsSecret: false,
  revokes: false,
  /** "Mobile and desktop applications" platform; the port is chosen at sign-in (loopback rule). */
  redirectToRegister: 'http://127.0.0.1/callback',
  scopes: ['offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite'],
  tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  clientIdOk: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  secretOk: () => false,

  authorizeUrl({ clientId, redirectUri, state, challenge }) {
    return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${q({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: microsoft.scopes.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    })}`;
  },

  async profile(call) {
    const me = await call('GET', `${GRAPH}?$select=mail,userPrincipalName`);
    return line(me?.mail || me?.userPrincipalName, 254);
  },

  async listEvents(call, { fromMs, toMs, max }) {
    const data = await call('GET', `${GRAPH}/calendarView?${q({ startDateTime: iso(fromMs), endDateTime: iso(toMs), $top: max, $orderby: 'start/dateTime', $select: 'id,subject,start,end,isAllDay,isCancelled,location,organizer,attendees,showAs,responseStatus,bodyPreview' })}`, { headers: { Prefer: UTC_PREFER } });
    return (Array.isArray(data?.value) ? data.value : []).map(mEvent).filter(Boolean);
  },

  async addEvent(call, { title, startMs, endMs, location, notes }) {
    const strip = (ms) => iso(ms).replace(/Z$/, '');
    const data = await call('POST', `${GRAPH}/events`, {
      headers: { Prefer: UTC_PREFER },
      json: {
        subject: title,
        start: { dateTime: strip(startMs), timeZone: 'UTC' },
        end: { dateTime: strip(endMs), timeZone: 'UTC' },
        ...(location ? { location: { displayName: location } } : null),
        ...(notes ? { body: { contentType: 'Text', content: notes } } : null),
      },
    });
    return mEvent(data) || { id: line(data?.id, 400), title, start: startMs, end: endMs, allDay: false, location: location || '', organizer: '' };
  },

  async searchMail(call, { query, max }) {
    const select = 'id,subject,from,receivedDateTime,bodyPreview';
    // Graph's $search cannot be sorted; without words, the newest in the inbox.
    const url = query
      ? `${GRAPH}/messages?${q({ $search: `"${query.replace(/["\\]/g, ' ').trim()}"`, $top: max, $select: select })}`
      : `${GRAPH}/mailFolders/inbox/messages?${q({ $top: max, $orderby: 'receivedDateTime desc', $select: select })}`;
    const data = await call('GET', url);
    return (Array.isArray(data?.value) ? data.value : []).slice(0, max).map((m) => ({
      id: String(m?.id || ''),
      from: mAddress(m?.from),
      subject: line(m?.subject, 250) || '(no subject)',
      date: Date.parse(m?.receivedDateTime || '') || 0,
      snippet: line(m?.bodyPreview, SNIPPET_CHARS),
    })).filter((m) => microsoft.validMessageId(m.id));
  },

  validMessageId: (id) => /^[A-Za-z0-9_=+\-/]{10,600}$/.test(id),

  async readMail(call, id) {
    const m = await call('GET', `${GRAPH}/messages/${encodeURIComponent(id)}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body`, { headers: { Prefer: 'outlook.body-content-type="text"' } });
    const raw = String(m?.body?.contentType || '').toLowerCase() === 'html' ? htmlToText(m?.body?.content) : m?.body?.content;
    const body = block(raw, MAX_BODY_CHARS);
    return {
      id,
      from: mAddress(m?.from),
      to: line((m?.toRecipients || []).map(mAddress).join(', '), 400),
      cc: line((m?.ccRecipients || []).map(mAddress).join(', '), 400),
      subject: line(m?.subject, 250) || '(no subject)',
      date: Date.parse(m?.receivedDateTime || '') || 0,
      text: body.text,
      cut: body.cut,
    };
  },

  async createDraft(call, mail) {
    const data = await call('POST', `${GRAPH}/messages`, { json: graphMessage(mail) });
    return { id: line(data?.id, 600) };
  },

  async send(call, mail) {
    await call('POST', `${GRAPH}/sendMail`, { json: { message: graphMessage(mail), saveToSentItems: true } });
    return { id: '' };
  },
};

const PROVIDERS = { google, microsoft };

module.exports = { PROVIDERS, google, microsoft, gBody, gEvent, mEvent, MAX_BODY_CHARS };
