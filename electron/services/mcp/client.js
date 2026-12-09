'use strict';
// Ported from the owner's ERIX repo (core/mcp/client.py).
/**
 * A Model Context Protocol client for ONE server, over an injected transport:
 *
 *   transport.rpc(method, params, { timeoutMs }) -> Promise<result>   (framing, ids, errors)
 *   transport.notify(method, params)            -> Promise<void>
 *   transport.close()                           -> void
 *
 * The handshake / list / call logic is provable against an in-memory fake transport; the real
 * bytes (a child process over stdio, or Streamable HTTP) live in stdio.js / http.js.
 *
 * Changes from the ERIX original: async; `tools/list` pagination keeps its page cap and also a tool
 * cap; every tool is reduced to the fields Jarvis uses (name, description, inputSchema, read-only).
 */
const { PROTOCOL_VERSION } = require('./protocol');

const MAX_PAGES = 50;
const MAX_TOOLS = 200;
const MAX_DESCRIPTION = 1000;

/** One advertised tool, reduced to what Jarvis keeps. Returns null for one with no usable name. */
function normalizeTool(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 128) return null;
  const schema = raw.inputSchema && typeof raw.inputSchema === 'object' && !Array.isArray(raw.inputSchema) ? raw.inputSchema : { type: 'object', properties: {} };
  const ann = raw.annotations && typeof raw.annotations === 'object' ? raw.annotations : {};
  const description = typeof raw.description === 'string' ? raw.description : (typeof ann.title === 'string' ? ann.title : '');
  return {
    name,
    description: description.slice(0, MAX_DESCRIPTION),
    inputSchema: schema,
    // Only the server's explicit "read only" counts as a read. Missing = it may change things.
    readOnly: ann.readOnlyHint === true && ann.destructiveHint !== true,
  };
}

class MCPClient {
  constructor(transport, { name = 'jarvis', version = '1.0' } = {}) {
    this._t = transport;
    this._name = name;
    this._version = version;
    this.initialized = false;
    this.serverInfo = {};
    this.capabilities = {};
    this.protocolVersion = '';
    this._tools = [];
  }

  close() {
    const t = this._t;
    this._t = null;
    if (t) {
      try { t.close(); } catch { /* never throws out of close */ }
    }
  }

  get closed() { return this._t === null; }

  _transport() {
    if (!this._t) throw new Error('The connection is closed.');
    return this._t;
  }

  /** Handshake: announce ourselves, learn the server's capabilities, then send `initialized`. */
  async initialize({ timeoutMs } = {}) {
    const result = (await this._transport().rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: this._name, version: this._version },
    }, { timeoutMs })) || {};
    this.serverInfo = result.serverInfo && typeof result.serverInfo === 'object' ? result.serverInfo : {};
    this.capabilities = result.capabilities && typeof result.capabilities === 'object' ? result.capabilities : {};
    this.protocolVersion = typeof result.protocolVersion === 'string' ? result.protocolVersion : '';
    if (typeof this._t.setProtocolVersion === 'function' && this.protocolVersion) this._t.setProtocolVersion(this.protocolVersion);
    this.initialized = true;
    try { await this._transport().notify('notifications/initialized'); } catch { /* a server that ignores it still works */ }
    return result;
  }

  /** The server's tools, following `nextCursor` (capped, so a misbehaving server cannot loop us). */
  async listTools({ timeoutMs } = {}) {
    const tools = [];
    const seen = new Set();
    let cursor;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = (await this._transport().rpc('tools/list', cursor === undefined ? {} : { cursor }, { timeoutMs })) || {};
      for (const raw of Array.isArray(result.tools) ? result.tools : []) {
        const tool = normalizeTool(raw);
        if (!tool || seen.has(tool.name)) continue;
        seen.add(tool.name);
        tools.push(tool);
        if (tools.length >= MAX_TOOLS) break;
      }
      cursor = result.nextCursor;
      if (!cursor || tools.length >= MAX_TOOLS) break;
    }
    this._tools = tools;
    return tools;
  }

  hasTool(name) {
    return this._tools.some((t) => t.name === name);
  }

  /**
   * Call a server tool; the raw result ({ content: [...], isError }). Refused before the wire when the
   * tools were listed and this is not one of them.
   */
  async callTool(name, args, { timeoutMs } = {}) {
    if (this._tools.length > 0 && !this.hasTool(name)) throw new Error(`The server does not offer the tool ${String(name).slice(0, 80)}.`);
    return (await this._transport().rpc('tools/call', { name, arguments: args && typeof args === 'object' ? args : {} }, { timeoutMs })) || {};
  }
}

module.exports = { MCPClient, normalizeTool, MAX_TOOLS, MAX_DESCRIPTION };
