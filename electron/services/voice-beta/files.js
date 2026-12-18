'use strict';
// Files given to a conversation (attachments) and forgetting a conversation.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  ATTACHMENTS_DIR,
  ATTACHMENT_KEEP_MS,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  SESSION_ID,
  safeFileName,
} = require('./shared');

class FilesPart {
  /**
   * User ne chat mitayi: us ki Beta notebook (SDK session ki file, aur us ke
   * sub-agents ka folder) bhi PC se mit jaye. Engine chal raha ho ya nahi —
   * sirf files. Ghalat / anjaan id par kuch nahi hota.
   */
  forgetSession({ id } = {}) {
    const sessionId = String(id || '').toLowerCase();
    if (!SESSION_ID.test(sessionId)) return { ok: false, code: 'bad_session' };
    const projects = path.join(this.userDataDir, 'voice-beta-agent', 'projects');
    let removed = 0;
    let folders = [];
    try { folders = fs.readdirSync(projects, { withFileTypes: true }).filter((entry) => entry.isDirectory()); } catch { /* koi notebook nahi */ }
    for (const folder of folders) {
      for (const name of [`${sessionId}.jsonl`, sessionId]) {
        const target = path.join(projects, folder.name, name);
        try {
          if (!fs.existsSync(target)) continue;
          fs.rmSync(target, { recursive: true, force: true });
          removed += 1;
        } catch (err) {
          console.warn('[VoiceBeta] notebook could not be deleted:', err.message);
        }
      }
    }
    return { ok: true, removed };
  }

  /**
   * Chat box ki wo files jo disk par nahi (paste ki gayi tasveer): PC par rakh
   * kar raasta lautao. Dimagh (Claude Agent SDK) inhein khud kholta hai — jaise
   * Claude Code mein file ka raasta de do. Chuni gayi files ka apna raasta
   * pehle se hota hai, wo yahan nahi aatin.
   */
  stageFiles({ files } = {}) {
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_ATTACHMENTS) return { ok: false, code: 'bad_files' };
    const decoded = [];
    for (const file of files) {
      const raw = String((file && file.data) || '');
      const buffer = Buffer.from(raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw, 'base64');
      if (!buffer.length || buffer.length > MAX_ATTACHMENT_BYTES) return { ok: false, code: 'bad_files' };
      decoded.push({ name: safeFileName(file.name, String(file.mimeType || '')), buffer });
    }
    const root = path.join(this.userDataDir, ATTACHMENTS_DIR);
    this._sweepAttachments(root);
    const dir = path.join(root, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const used = new Set();
      const paths = decoded.map(({ name, buffer }) => {
        // Do files ka ek hi naam ("image.png" do dafa paste): doosri "image (2).png".
        const ext = path.extname(name);
        let unique = name;
        for (let n = 2; used.has(unique.toLowerCase()); n += 1) unique = `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
        used.add(unique.toLowerCase());
        const target = path.join(dir, unique);
        fs.writeFileSync(target, buffer);
        return target;
      });
      return { ok: true, paths };
    } catch (err) {
      console.warn('[VoiceBeta] file could not be kept:', err.message);
      return { ok: false, code: 'stage_failed', message: err.message };
    }
  }

  /** Purani rakhi hui files (ATTACHMENT_KEEP_MS se purani) — jo mit na sake wo agli dafa. */
  _sweepAttachments(root) {
    let folders = [];
    try { folders = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()); } catch { return; }
    const cutoff = Date.now() - ATTACHMENT_KEEP_MS;
    for (const folder of folders) {
      const target = path.join(root, folder.name);
      try {
        if (fs.statSync(target).mtimeMs < cutoff) fs.rmSync(target, { recursive: true, force: true });
      } catch { /* band file: agli dafa */ }
    }
  }
}

module.exports = { FilesPart };
