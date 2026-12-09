'use strict';
// Ported from the owner's ERIX repo (core/mcp/protocol.py).
/**
 * JSON-RPC 2.0 message helpers for the Model Context Protocol. Pure and transport-free:
 * build a request / notification, read a response, raise a typed error on a JSON-RPC error.
 */

const JSONRPC_VERSION = '2.0';
// The MCP revisions this client speaks; the first is offered, a server may answer with any of them.
const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

class RPCError extends Error {
  constructor(code, message, data) {
    super(`MCP error [${code}]: ${message}`);
    this.name = 'RPCError';
    this.code = code;
    this.data = data;
  }
}

function request(id, method, params) {
  const m = { jsonrpc: JSONRPC_VERSION, id, method };
  if (params !== undefined && params !== null) m.params = params;
  return m;
}

function notification(method, params) {
  const m = { jsonrpc: JSONRPC_VERSION, method };
  if (params !== undefined && params !== null) m.params = params;
  return m;
}

/** A response's `result`, or throw RPCError on its `error` object. */
function parseResult(response) {
  const err = response && response.error;
  if (err) {
    const code = Number.isFinite(Number(err.code)) ? Number(err.code) : -1;
    throw new RPCError(code, String(err.message ?? 'error').slice(0, 300), err.data);
  }
  return response ? response.result : undefined;
}

/** Our response to a request the server sent us: we offer no client features, so only `ping` is answered. */
function answerServerRequest(msg) {
  if (msg.method === 'ping') return { jsonrpc: JSONRPC_VERSION, id: msg.id, result: {} };
  return { jsonrpc: JSONRPC_VERSION, id: msg.id, error: { code: -32601, message: 'Method not supported by this client' } };
}

/** True for a response to one of our requests (an id AND a result or error, no method). */
function isResponse(msg) {
  return !!msg && typeof msg === 'object' && !('method' in msg) && 'id' in msg && ('result' in msg || 'error' in msg);
}

/** True for a request the server sends us (it has a method and an id). */
function isServerRequest(msg) {
  return !!msg && typeof msg === 'object' && typeof msg.method === 'string' && 'id' in msg && msg.id !== null;
}

module.exports = {
  JSONRPC_VERSION, PROTOCOL_VERSION, SUPPORTED_VERSIONS, RPCError,
  request, notification, parseResult, answerServerRequest, isResponse, isServerRequest,
};
