const { ipcMain, net } = require('electron');
const { createWeather } = require('../../services/weather');
const { objectArg, numberArg, guard } = require('./validate');

/** { lat, lon } → numbers in range (numeric strings allowed, as services/weather.js does). */
function cleanCoordsArgs(raw) {
  const args = objectArg(raw, { depth: 1 });
  return {
    lat: numberArg(args.lat, { field: 'lat', min: -90, max: 90, allowString: true }),
    lon: numberArg(args.lon, { field: 'lon', min: -180, max: 180, allowString: true }),
  };
}

// Mausam (features/world/WeatherCard, roz ki brief). Renderer sirf shehar ke
// coordinates bhejta hai; main process MET Norway se laata hai aur cache karta
// hai (services/weather.js). Ek channel:
//
//   weather:get  { lat, lon }  → { ok, updatedAt, fetchedAt, expires, series,
//                                  cached?, stale?, error? }

let weather = null;

// Electron ka network (system proxy maanta hai); na chale to Node ka fetch.
function fetchImpl(url, init) {
  if (net && typeof net.fetch === 'function') {
    try {
      return net.fetch(url, init);
    } catch { /* neeche Node ka fetch */ }
  }
  return fetch(url, init);
}

function getWeather() {
  if (!weather) weather = createWeather({ fetchImpl, logger: console });
  return weather;
}

function registerWeatherHandlers() {
  // Bad coordinates get the same reply services/weather.js gives for them.
  ipcMain.handle('weather:get', guard(async (_event, args) => {
    const { lat, lon } = cleanCoordsArgs(args);
    return getWeather().get(lat, lon);
  }, () => ({ ok: false, error: 'bad_coords' }),
  (err) => ({ ok: false, error: String((err && err.message) || err).slice(0, 160) })));
}

module.exports = { registerWeatherHandlers, cleanCoordsArgs };
