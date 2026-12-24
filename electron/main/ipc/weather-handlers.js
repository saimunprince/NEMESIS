'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// The forecast tile asks with a latitude and a longitude. The shared weather service does the work;
// its requests go out through Electron's network stack (the Local-only guard sits there), never
// through a connection made here.

const electron = require('electron');
const { createWeather } = require('../../services/weather');
const V = require('./validate');

const RANGES = Object.freeze({ lat: 90, lon: 180 });

function cleanCoordsArgs(raw) {
  const given = V.objectArg(raw, { depth: 1 });
  const coord = (name) => V.numberArg(given[name], { allowString: true, field: name, min: -RANGES[name], max: RANGES[name] });
  return { lat: coord('lat'), lon: coord('lon') };
}

function fetchForWeather(url, init) {
  const viaElectron = electron.net && electron.net.fetch;
  if (typeof viaElectron === 'function') {
    try { return electron.net.fetch(url, init); } catch { /* the global fetch instead */ }
  }
  return globalThis.fetch(url, init);
}

let forecasts = null;

function registerWeatherHandlers() {
  electron.ipcMain.handle('weather:get', async (_event, raw) => {
    const asText = (err) => ({ ok: false, error: String((err && err.message) || err).slice(0, 160) });
    let where;
    try {
      where = cleanCoordsArgs(raw);
    } catch (err) {
      return err instanceof V.ValidationError ? { ok: false, error: 'bad_coords' } : asText(err);
    }
    try {
      if (!forecasts) forecasts = createWeather({ logger: console, fetchImpl: fetchForWeather });
      return await forecasts.get(where.lat, where.lon);
    } catch (err) {
      return asText(err);
    }
  });
}

module.exports = { registerWeatherHandlers, cleanCoordsArgs };
