# Clean-room pilot: behaviour specifications (stage 1)

Status: stage 1 (specification) for the PROV-01 pilot group. See `docs/SOURCE_PROVENANCE.md`.

This document describes what four main-process services do, so that an engineer who has never
seen the current files can write new ones. It states the public API, who calls it and what they
rely on, the observable behaviour, and the security rules. It does not describe how the current
code is built. Do not read the current files while implementing. Read this document and the test
files listed for each module.

Modules in this pilot:

1. `electron/services/weather.js`: weather forecast from MET Norway
2. `electron/services/web-search.js`: web search for the voice assistant's brain
3. `electron/services/world-feed.js`: the "Today's Headlines" news feed (GDELT)
4. `electron/services/media-finder.js`: finding a song or video to play

Shared rules for all four:

- They are CommonJS modules for the Electron main process. They must also load and run under
  plain Node (no `electron` import), because the tests run under `node --test`.
- Every network call goes through an injected fetch function with the WHATWG `fetch(url, init)`
  shape. In the app this is Electron's `net.fetch`, so the system proxy is used. Never import an
  HTTP client directly.
- Timeouts are passed to fetch as an `AbortSignal` in `init.signal`.
- No telemetry, and no user or machine identifiers in requests unless this document says so.
- Do not import other app modules unless this document says so (Node built-ins only).

Acceptance: the module passes its listed tests unchanged, and the whole suite
(`node --test "tests/node/*.test.js"`) stays green.

---

## 1. weather (`electron/services/weather.js`)

### Purpose

Gets a short hourly forecast for a city-level coordinate from the MET Norway Locationforecast 2.0
"compact" API. It caches results and respects MET's terms of service: an identifying User-Agent,
no request before the `Expires` time, revalidation with `If-Modified-Since`, and coordinates of
at most 4 decimals (2 are sent).

### Public API (module exports)

| Export | Kind | Meaning |
|---|---|---|
| `createWeather({ fetchImpl, now?, logger? })` | factory | Returns `{ get }`. Throws `TypeError` if `fetchImpl` is not a function (also when called with no argument). `now` returns epoch ms (defaults to the system clock). `logger` is optional; only `logger.warn(string)` is used, and errors thrown by it are ignored. |
| `get(lat, lon)` | async method | See "get" below. Never rejects. |
| `shapeForecast(json)` | pure function | Turns a MET JSON body into `{ updatedAt, series }`, or `null` when it is unusable. |
| `cleanCoords(lat, lon)` | pure function | Returns `{ lat, lon }` rounded to 2 decimals, or `null`. |
| `USER_AGENT` | string | The User-Agent sent to MET. It must name the app and give a contact URL (current value `JarvisAI/3 (+https://jarvis.local)`; any non-empty identifying string is allowed). |
| `ENDPOINT` | string | `https://api.met.no/weatherapi/locationforecast/2.0/compact` |

### Callers

- `electron/main/ipc/weather-handlers.js`
  - Creates one instance lazily with `createWeather({ fetchImpl, logger: console })`. Its
    fetchImpl prefers Electron `net.fetch` and falls back to global `fetch`.
  - IPC channel `weather:get` with `{ lat, lon }`. The handler checks the ranges (numeric strings
    allowed), then returns the result of `get(lat, lon)` unchanged. When its own check fails it
    replies `{ ok:false, error:'bad_coords' }`, the same reply this module gives, so the two
    must stay identical.
- Renderer type contract (`src/renderer/types/ipc.ts`, `weather:get`): the success shape is
  `{ ok:true, updatedAt:number|null, fetchedAt?, expires?, series: WeatherPoint[], cached?, stale? }`.
  The failure shape is `{ ok:false, error:string, retryAt? }`.
- Renderer consumers (`src/renderer/services/weather/place.ts`, the World page weather card,
  `features/routines/dailyBrief.ts`) read `series[*]` fields as `WeatherPoint`:
  `t, temp, rh, wind, dir, cloud, sym, p1, p6`. They pick points by `t` and map `sym` (a MET
  symbol code such as `lightrainshowers_day`) to a sky type.

### `cleanCoords(lat, lon)`

- Both values are converted with numeric conversion, so numeric strings are accepted.
- Returns `null` if either value is not finite, or if lat is outside [-90, 90] or lon is outside
  [-180, 180]. The edges are inclusive.
- Otherwise each value is rounded to 2 decimals (normal half-up rounding of value×100).

### `shapeForecast(json)`

Input: the parsed MET body. Output: `{ updatedAt, series }` or `null`.

- If `json.properties.timeseries` is missing or is not an array, return `null`.
- Walk the timeseries in order and stop once 36 points have been collected. For each entry:
  - `t` is `Date.parse(entry.time)`. Skip the entry if it is not finite.
  - The details are `entry.data.instant.details`. Skip the entry if they are missing.
  - `temp` is `air_temperature`. Skip the entry if it is not a finite number.
  - `rh`, `wind`, `dir`, `cloud` come from `relative_humidity`, `wind_speed`,
    `wind_from_direction`, `cloud_area_fraction`. Each is the number if it is a finite number,
    else `null` (strings become `null`).
  - `sym` is the symbol code of `next_1_hours.summary`. If that is missing, use
    `next_6_hours.summary`. If both are missing, use `''`. Convert it to a string and cut it to 40
    characters.
  - `p1` / `p6` are `next_1_hours.details.precipitation_amount` /
    `next_6_hours.details.precipitation_amount`, each a finite number or `null`.
  - The point object has exactly the keys `t, temp, rh, wind, dir, cloud, sym, p1, p6`.
- If no point survives, return `null`.
- `updatedAt` is `Date.parse(properties.meta.updated_at)` if it is finite, else `null`.

### `get(lat, lon)`: behaviour

1. Clean the coordinates. If they are invalid, return `{ ok:false, error:'bad_coords' }` and make
   no request.
2. The cache key is the rounded pair. Points that round to the same 2-decimal pair share one
   entry.
3. Fresh hit: if the entry has data and `expires > now`, return the success shape with
   `cached:true`.
4. Pause: if the entry's retry time is in the future, make no request. With old data, return the
   success shape with `stale:true` (and no `error` field). Without data, return
   `{ ok:false, error:'retry_later', retryAt }`.
5. Otherwise fetch. Concurrent calls for the same key share one in-flight request and get the
   same result.

Request:

- `GET ENDPOINT?lat=<lat>&lon=<lon>`, using the rounded values in their default number form
  (for example `lat=22.36&lon=90.33`).
- Headers: `User-Agent: USER_AGENT`, `Accept: application/json`. Add
  `If-Modified-Since: <previous Last-Modified>` only when an earlier response gave a
  `Last-Modified` header.
- Timeout: 15 s, through an abort signal.

Response handling (`now` is read once when the fetch starts, and that value is used for every
time computation below):

| Outcome | Result |
|---|---|
| fetch throws, error name `TimeoutError` or `AbortError` | failure, reason `timeout`, pause 5 min |
| fetch throws, anything else | failure, reason `network`, pause 5 min |
| status 304 and old data exists | keep the old data and fetch time, set a new expiry from the headers, clear the pause. Return the success shape with `cached:false` |
| status 403 or 429 | failure, reason `http_<status>`, pause 30 min |
| any other non-2xx (a 304 with no old data counts) | failure, reason `http_<status>`, pause 5 min |
| 2xx, but the body cannot be parsed or `shapeForecast` gives `null` | failure, reason `bad_data`, pause 5 min |
| 2xx with usable data | store the data, `fetchedAt = now`, an expiry from the headers, and `Last-Modified` (or `''`). Return the success shape with `cached:false` |

Expiry from headers: read the `expires` header with `headers.get`. If it is missing or does not
parse, the lifetime is 30 min. Otherwise the lifetime is `Expires − now`, clamped to at least
10 min and at most 3 h. The expiry is `now + lifetime`.

Failure:

- Log a warning of the form `[Weather] <reason>`.
- If old data exists, keep it, set the retry time to `now + pause`, and return the success shape
  with `stale:true` and `error:<reason>`.
- Otherwise remember an empty entry with that retry time and return
  `{ ok:false, error:<reason>, retryAt:<now + pause> }`.
- If something unexpected throws inside the fetch path, `get` still resolves to
  `{ ok:false, error:<message cut to 160 chars> }`.

Success shape: `{ ok:true, updatedAt, fetchedAt, expires, series, ...flags }`. The flags are
`cached` (true or false), or `stale:true` with an optional `error`.

Memory limit: at most 8 places are kept. Each write (a new fetch result, a 304 refresh or a
failure record) makes that place the newest. When a ninth place is written, the oldest-written
place is dropped. A cache read does not change the order.

### Security / privacy

- Only coordinates rounded to 2 decimals (about 1 km, city level) are ever sent. A precise
  location must never leave the machine.
- No other user data, no cookies and no API key. The User-Agent identifies the app, not the user.
- The renderer gets only the reduced point list, never the raw MET JSON.
- Attribution ("Weather: MET Norway", CC BY 4.0) is shown by the UI. The service does not need to
  return it.

### Tests

- `tests/node/cleanroom-weather.test.js` (20 tests, all behaviour above).
- Indirect: `src/renderer/features/world/weather.test.tsx` (vitest, renderer side of the
  `weather:get` contract).

---

## 2. web-search (`electron/services/web-search.js`)

### Purpose

Runs a web search for the voice assistant ("Jarvis Voice New / Beta") when its brain calls the
`web_search` tool. It lives in the main process because the user's API keys exist only there. The
renderer never receives a full key. There are two routes:

- Jarvis Cloud: the gateway's `/v1/search` endpoint, authorised with the user's session token.
- Custom API (the user's own keys): first Google Search grounding on the user's Gemini key. If
  that fails, Claude's server-side web search on the same key the brain runs on (Anthropic
  directly, or Claude through OpenRouter).

The module is stateless except for one process-wide memory per Gemini key (see searchGemini).

### Public API (module exports)

| Export | Kind |
|---|---|
| `GEMINI_SEARCH_MODELS` | array of `{ model, thinkingConfig }` in try order (see below) |
| `ANTHROPIC_SEARCH_MODEL` | `'claude-haiku-5-5'` |
| `OPENROUTER_SEARCH_MODEL` | `'anthropic/claude-haiku-5.5'` |
| `MAX_QUERY_CHARS` | `500` |
| `cleanQuery(value)` | string |
| `formatResult({ text, sources })` | string |
| `failureText(result)` | string |
| `searchCloud({ url, token, query, fetchImpl? })` | Promise, never rejects |
| `searchGemini({ key, query, fetchImpl?, now? })` | Promise, never rejects |
| `searchAnthropic({ key, query, fetchImpl?, now? })` | Promise, never rejects |
| `searchOpenRouter({ key, query, fetchImpl?, now? })` | Promise, never rejects |
| `searchWithOwnKeys({ keys?, query, fetchImpl?, log? })` | Promise, never rejects |

`fetchImpl` defaults to the global `fetch`. For `searchGemini`, `now` returns epoch ms. For the
two Claude functions, `now` returns a `Date` used for "today" in the instruction.

`GEMINI_SEARCH_MODELS` must be exactly, in this order:

1. `gemini-3.5-flash-lite` with thinking config `{ thinkingLevel: 'minimal' }`
2. `gemini-2.5-flash` with `{ thinkingBudget: 0 }`
3. `gemini-3.8-flash` with `{ thinkingLevel: 'low' }`

(Each model takes a different thinking setting. Google's free tier allows search only on 2.5.
The order is speed first, then free-tier users, then last resort.)

### Callers and what they rely on

- `electron/services/voice-beta/providers.js` (`webSearch`, `_searchRaw`):
  - `cleanQuery(query)`. An empty result is answered there without a search.
  - Cloud mode: `searchCloud({ url, token, query, fetchImpl })`. The gateway URL has `ws(s):`
    rewritten to `http(s):` and its trailing slash removed by the caller.
  - Custom mode: `searchWithOwnKeys({ query, fetchImpl, keys:{ gemini, anthropic, openrouter }, log })`.
    The caller fills `anthropic` / `openrouter` only for the provider the brain runs on, and
    leaves the others as `''`.
  - Success: `formatResult(result)`, falling back to `'No results found.'` when that is empty.
    It uses `result.via`.
  - Failure: `failureText(result)` and `result.code`. It logs `result.reason`.
  - It may also build its own failures with codes `search_network` and `cloud_signin` and pass
    them to `failureText`.
- `electron/services/voice-beta/world.js` (`_worldSearch`): `cleanQuery`, then through
  `_searchRaw` it uses `result.ok`, `result.text`, `result.sources[*].uri` and `result.code`.
- `electron/services/clipboard-actions.js` and `electron/services/memory/llm-direct.js` import
  only the constants. They iterate `GEMINI_SEARCH_MODELS` as `{ model, thinkingConfig }` and use
  `OPENROUTER_SEARCH_MODEL` / `ANTHROPIC_SEARCH_MODEL` as model ids. The names, order and shapes
  of these constants are part of the API.
- Renderer: `src/renderer/services/tools/webSearch.ts` calls IPC `voice-beta:web-search` and gets
  `{ ok, text, via?, code? }` from providers.js. It does not see this module's raw shapes.

### Common request rule (all POST calls)

- The method is `POST`. The body is the JSON-encoded request. The headers always include
  `content-type: application/json` plus the per-route headers.
- A per-route timeout uses an abort signal: Gemini 15 s per model, Claude and OpenRouter 35 s,
  Cloud 35 s.
- The response body is read as text and parsed as JSON. A body that does not parse counts as no
  data.
- A network error or timeout counts as status 0 (no answer). Its error text is `timed out` for a
  timeout, otherwise the error's message.
- Text shortening used below ("short"): collapse whitespace, trim, cut to a limit (220 by
  default, 80 for source titles).

### `cleanQuery(value)`

`null` / `undefined` → `''`. Anything else is converted to a string, every whitespace run becomes
one space, the result is trimmed and then cut to 500 characters.

### `formatResult({ text, sources })`

- Keep only sources that have a `uri`, at most the first 5. Each becomes a line
  `• <title or uri>: <uri>`.
- If there are any lines, output `<trimmed text>` + blank line + `Sources:` + newline + the lines
  joined with newlines. Otherwise output only the trimmed text (`''` if there is none).
- If the result is longer than 3000 characters, cut it to 3000 and add a newline and
  `[...truncated]`.

### `failureText(result)`

Returns an English instruction for the brain. The brain reads it and tells the user in one short
line. Nothing matches on the wording. One distinct text per `result.code`:

| code | Content the text must carry |
|---|---|
| `cloud_no_plan` | search could not run because the Jarvis Cloud plan is not active. Tell the user it needs an active plan (jarvis.local), continue without it |
| `cloud_limit` | the Cloud usage limit is reached for now. Tell the user briefly, continue without search |
| `cloud_signin` | the Cloud sign-in needs refreshing. Tell the user to sign in again from Settings |
| `search_no_key` | search needs an API key. Tell the user to add a Gemini key (or Claude key) in New voice Settings, continue without search |
| `search_unavailable` | search is not available on the user's own keys. Include `Details: <result.reason, short, max 400 chars>`. Say Google allows search on Gemini keys with billing on (aistudio.google.com), answer from own knowledge if possible, and wait for the user before searching again |
| anything else (including `search_network`) | the search did not go through (network). Try once more with a shorter query, and if that fails tell the user briefly |

### `searchCloud({ url, token, query })`

- `POST <url>/v1/search`, header `authorization: Bearer <token>`, body `{ query }`.
- 200: `{ ok:true, via:'cloud', text, sources }`. `text` is the trimmed `data.text`, or
  `'No results found.'` when that is empty. `sources` come from `data.sources` (if it is an
  array), keeping only entries with `uri`, as `{ title: short(title or uri, 80), uri: String(uri) }`.
- Failures (always `ok:false`):
  - status 402, or `data.error.message` equal to `insufficient_balance` or `plan_required`:
    `{ code:'cloud_no_plan', permanent:true }`
  - 429: `{ code:'cloud_limit', permanent:true }`
  - 401 or 403: `{ code:'cloud_signin', permanent:true }`
  - anything else, including no answer: `{ code:'cloud_unavailable', permanent:false, detail }`.
    `detail` is the network error text (`timed out` or the error message), or `HTTP <status>`.

### `searchGemini({ key, query, now })`

Per-key memory:

- Process-wide. It is keyed by a one-way fingerprint of the key (SHA-256, first 16 hex
  characters). The key itself is never stored.
- At most 20 keys are kept. The oldest written is dropped first.
- Each record holds: the model that last worked, a "skip until" time, the last failure reason,
  and a bad-key flag.

Behaviour:

1. If the record's skip-until time is in the future, return
   `{ ok:false, skipped:true, badKey:<flag>, reason:<stored reason or ''> }` without any request.
2. Try models in `GEMINI_SEARCH_MODELS` order. If a model worked before, try it first and keep
   the others in their usual order.
3. Each try: `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`
   with header `x-goog-api-key: <key>` and body
   `{ contents:[{ role:'user', parts:[{ text: query }] }], tools:[{ googleSearch:{} }], generationConfig:{ thinkingConfig:<model's config> } }`.
4. No answer (status 0): return straight away
   `{ ok:false, network:true, reason:'Google did not answer (<error text>)' }`. Write nothing to
   memory, because this is not the key's fault. Do not try the other models.
5. 200: the text is the concatenation of `candidates[0].content.parts[*].text`, skipping parts
   marked `thought: true` and non-string texts, then trimmed. Sources come from
   `candidates[0].groundingMetadata.groundingChunks[*].web` with a `uri`, as
   `{ title: short(title or uri, 80), uri }`.
   - Non-empty text: remember this model for the key and return
     `{ ok:true, via:<model>, text, sources }`.
   - Empty text: record the failure `<model>: empty answer` and go on to the next model.
6. Any other status: record the failure `<model>: <status> <short error.message>`. If the error
   says the key is invalid, stop trying the other models and set badKey. The key counts as
   invalid when the combined `error.status`, `error.message` and JSON of `error.details` match
   any of `API_KEY_INVALID`, `API key not valid`, `API key expired`, `API_KEY_SERVICE_BLOCKED`,
   `leaked` (case-insensitive).
7. If every model failed: reason = the failures joined by ` | `. Remember for this key: the model
   that worked before (or none), skip until `now + 10 min`, the reason and badKey. Return
   `{ ok:false, badKey, reason }`.

### `searchAnthropic({ key, query, now })`

- `POST https://api.anthropic.com/v1/messages` with headers `x-api-key: <key>` and
  `anthropic-version: 2023-06-01`. Body:
  - `model: ANTHROPIC_SEARCH_MODEL`, `max_tokens: 2048`, `output_config: { effort:'low' }`
  - `system`: the search instruction (see below)
  - `tools: [{ type:'web_search_20250305', name:'web_search', max_uses:3 }]`
  - `messages: [{ role:'user', content: query }]`
- Search instruction (shared with OpenRouter): a short positive instruction saying the model looks
  things up on the web for a voice assistant. It states today's date in US-English long form
  (weekday, month name, day, year, for example `Wednesday, December 23, 2026`). It tells the model
  to search, answer in a few short sentences with the key facts (names, numbers, dates, places),
  base the answer on the search, and say plainly when nothing was found. Write the wording fresh.
- Not 200: `{ ok:false, network:<status was 0>, reason }`. `reason` is `Claude: <status> <short error.message or error text>`,
  trimmed. With status 0 the status part is empty, so the reason reads `Claude:  <error>` with two
  spaces.
- 200, parsing:
  - text = all `content[*]` blocks of type `text`, joined and trimmed.
  - sources = the items inside `web_search_tool_result` blocks whose `content` is an array. Each
    item with a `url` becomes `{ title: short(title or url, 80), uri:url }`, deduplicated by url
    in first-seen order.
  - search errors: `web_search_tool_result` blocks whose `content` is an object (not an array).
    Collect its `error_code`.
  - "searched" = `usage.server_tool_use.web_search_requests > 0`, or at least one source.
- If the text is empty or nothing was searched: `{ ok:false, reason:'Claude web search: <error codes joined by ", " or "no search result">' }`.
  An answer from memory is not accepted as a search.
- Otherwise `{ ok:true, via: ANTHROPIC_SEARCH_MODEL, text, sources }`.

### `searchOpenRouter({ key, query, now })`

- `POST https://openrouter.ai/api/v1/chat/completions` with headers
  `authorization: Bearer <key>`, `HTTP-Referer: https://jarvis.local`, `X-Title: Jarvis`. Body:
  - `model: OPENROUTER_SEARCH_MODEL`, `max_tokens: 2048`
  - `plugins: [{ id:'web', max_results:5 }]`
  - `messages: [{ role:'system', content:<search instruction> }, { role:'user', content: query }]`
- Not 200: `{ ok:false, network:<status was 0>, reason:'OpenRouter: <status> <short message>' }`
  (trimmed).
- 200: text = `choices[0].message.content` if it is a string, trimmed. Sources come from
  `message.annotations` entries of type `url_citation`, from `url_citation.url` / `.title`,
  deduplicated by url.
- Empty text: `{ ok:false, reason:'OpenRouter web search: empty answer' }`. Otherwise
  `{ ok:true, via: OPENROUTER_SEARCH_MODEL, text, sources }`.

### `searchWithOwnKeys({ keys = {}, query, log })`

1. If `keys.gemini` is set, call `searchGemini`. On success return its result. Otherwise note
   whether it was a network failure, add `Gemini key — <reason>` to the reasons, and call
   `log('Gemini search failed[ (remembered)]: <reason>')`. The ` (remembered)` part is present
   when the result was `skipped`.
2. The Claude route is `searchAnthropic` if `keys.anthropic` is set, else `searchOpenRouter` if
   `keys.openrouter` is set, else none. Run it only if it exists and Gemini did not fail with a
   network error. On success return its result. Otherwise its network flag replaces the earlier
   one, add its reason, and call `log('Claude search failed too: <reason>')`.
3. Result:
   - network flag set: `{ ok:false, code:'search_network', permanent:false, reason:<reasons joined by ' | '> }`
   - no Gemini key and no Claude route: `{ ok:false, code:'search_no_key', permanent:true, reason:'no Gemini or Claude key' }`.
     No request is made.
   - otherwise: `{ ok:false, code:'search_unavailable', permanent:true, reason:<joined> }`

### Security / privacy

- Keys go only in the request header of their own provider. They are never logged, never
  returned, never put in a reason string, and never kept in memory except as the one-way
  fingerprint.
- The Claude search is billed to the user's Claude account. It must only use the key the brain
  already runs on (the caller decides this; the module uses whichever key it is given, with
  Anthropic first).
- Only the user's query (max 500 chars after `cleanQuery`, which the callers apply) is sent. No
  conversation history, no user identifiers.
- The total time for one own-keys search must stay well under the engine's 90 s tool timeout:
  Gemini up to 3 × 15 s, then Claude 35 s.

### Tests

- `tests/node/cleanroom-web-search.test.js` (30 tests, all behaviour above, including the 35 s
  timeout with mock timers).
- Indirect: `tests/node/ipc-channel-checks.test.js` (argument checks of `voice-beta:web-search`),
  `tests/node/world-stop-early.test.js` (world brief path, does not reach search),
  `src/renderer/services/tools/registry.test.ts` (renderer tool error passthrough).

---

## 3. world-feed (`electron/services/world-feed.js`)

### Purpose

Serves the "Today's Headlines" card on the World page and the daily brief with headlines from
the GDELT DOC 2.0 API (open, no key, commercial use allowed with attribution). All fetching,
cleaning and thumbnail making happens in the main process. The renderer never loads outside
content. Thumbnails reach it as small JPEG `data:` URLs.

### Public API

Exports: `createWorldFeed(options)` only.

`createWorldFeed({ fetchImpl, cacheFile?, now?, makeThumbnail?, logger?, sleep?, timings? })`:

- `fetchImpl` is required. If it is not a function, throw `TypeError` (also with no argument).
- `cacheFile`: path of a JSON cache file. Without it the cache is in memory only.
- `now()`: epoch ms. `sleep(ms)`: Promise (used for the gap between queries and for retry waits).
- `makeThumbnail(buffer)`: returns a data URL or `null`, either sync or async. Without it there
  are no thumbnails and images are never downloaded.
- `logger`: an object with optional `warn` / `info` (falls back to `log`). Messages carry the
  prefix `[WorldFeed]`. A throwing logger is ignored.
- `timings`: overrides for these defaults. Only known keys with finite numbers ≥ 0 are accepted:

| key | default |
|---|---|
| `ttlMs` | 4 h |
| `backoffMs` | 15 min |
| `forceMinGapMs` | 60 s |
| `queryGapMs` | 6 s (GDELT allows about one request per 5 s) |
| `retryDelayMs` | 10 s |
| `firstLoadTimeoutMs` | 20 s |
| `requestTimeoutMs` | 25 s |
| `thumbTimeoutMs` | 8 s |

Returned object:

- `get({ force? } = {})`: Promise of a snapshot. Never rejects.
- `open(url)`: boolean.
- `onUpdate(fn)`: returns an unsubscribe function. A non-function returns a no-op unsubscriber.
- Test hooks (underscore names): `_refresh()`, `_state()`, `_whenIdle()`. They are not used by app
  code. A rewrite should keep them for test convenience, but black-box tests do not depend on
  them.

Snapshot shape:
`{ ok:true, items, fetchedAt, stale, refreshing, attribution:'GDELT Project', attributionUrl:'https://www.gdeltproject.org/', error? }`.
The update event payload is the same plus `changed:boolean`.

Item shape (exactly these keys):
`{ id, title, url, source, domain, publishedAt, image, country, topic }`.

- `id` is the first 16 hex characters of SHA-256 of the url.
- `image` is a data URL or `null`. `country` is a string or `null`. `topic` is `'world'` or
  `'science'`.

### Callers

- `electron/main/ipc/world-feed-handlers.js`
  - Creates one feed lazily with `cacheFile = <userData>/world-feed.json`, Electron `net.fetch`
    (with a `fetch` fallback), a `makeThumbnail` based on `nativeImage` (centre-crop 13:9, resize
    to 260×180, JPEG quality 72, returns `data:image/jpeg;base64,…`) and `logger: console`.
  - Subscribes with `onUpdate` and forwards each payload as `world-feed:updated` to every window
    that called `get`.
  - IPC `world-feed:get { force? }` → `get({ force })`, returned unchanged.
  - IPC `world-feed:open url` → the handler validates the url (https, max 2048), then calls
    `open(url)`. Only if that returns true does it call `shell.openExternal(url)`. Otherwise it
    replies `'Link is not in the current feed'`.
- `src/renderer/features/world/WorldPage.tsx` / `logic.ts` show items, attribution, `stale`,
  `refreshing` and `error`. `rateLimited(error)` matches the exact error code `rate-limited` (or
  text containing 429 / "rate limit") to show a "GDELT is slow" message, so this code string must
  not change.
- `src/renderer/features/routines/dailyBrief.ts` calls `world-feed:get { force:false }` and reads
  `items[*].title`, `source`, `url`.

### Sources (outlets) and queries

Two topics. Each has a fixed outlet list (domain → display name). Only these outlets are accepted
anywhere: in the query, in the response, in the cache file and in `open`.

- world: `reuters.com` Reuters, `apnews.com` AP News, `bbc.co.uk` BBC, `aljazeera.com` Al Jazeera,
  `theguardian.com` The Guardian, `npr.org` NPR, `dw.com` DW, `france24.com` France 24,
  `abc.net.au` ABC News (AU)
- science: `nasa.gov` NASA, `space.com` Space.com, `nature.com` Nature, `arstechnica.com` Ars
  Technica, `theverge.com` The Verge, `techcrunch.com` TechCrunch, `wired.com` WIRED,
  `livescience.com` Live Science, `phys.org` Phys.org

(Notes on GDELT: it records BBC as `bbc.co.uk`, not `bbc.com`. BBC is left out of science
because a domain filter would bring every BBC story.)

Query per topic, in topic order world then science:

- `GET https://api.gdeltproject.org/api/v2/doc/doc` with URL-encoded parameters `query`,
  `mode=ArtList`, `format=json`, `maxrecords=150`, `timespan=72h`, `sort=DateDesc`.
- `query` = `(` + the outlet terms joined by ` OR ` + `) sourcelang:english`.
  - The term is `domainis:<d>` (exact match) for `dw.com`, `npr.org`, `apnews.com`, `space.com`,
    because GDELT's `domain:` is a substring match and these collide with other sites.
  - It is `domain:<d>` for all others.
  - The query must stay under 220 characters. GDELT rejects longer ones with a plain-text 200
    reply.
- Headers: `User-Agent: Jarvis-Desktop/WorldFeed`, `Accept: application/json`.
  `credentials: 'omit'`, method GET. Timeout `requestTimeoutMs`.
- Between the two queries wait `queryGapMs` using `sleep`.

Per-query errors and retries:

| Case | Error code | Retried? |
|---|---|---|
| status 429 (body discarded) | `rate-limited` | yes |
| other non-2xx (body discarded) | `http-error` | only if status ≥ 500 |
| fetch throws (network / connect timeout) | `network`, or `timeout` for an AbortError / TimeoutError | yes, unless our own request timeout fired |
| body over 2 MB (stop reading as soon as the limit is passed) | `too-large` | no |
| body is not JSON | `bad-response` | no |

- A retried error is tried up to 2 more times (3 tries in all). Before retry n (1, 2), wait
  `retryDelayMs × n` (10 s, then 20 s).
- An error code reported to the UI is always a short lowercase-and-dash code (2–24 characters),
  never GDELT's raw text. Anything else maps to `timeout` (abort / timeout names) or `network`.

Body parsing:

- Strip a BOM and trim. An empty body means no articles.
- If the first character is not `{`, it is an error (`bad-response`). GDELT returns plain text
  for bad queries.
- Parse the JSON. If that fails, repair once: replace control characters with spaces and double
  any backslash that does not start a valid JSON escape. Then parse again. If it still fails,
  return `bad-response`.
- Articles are `data.articles` if it is an array, else none (GDELT returns `{}` when there are no
  matches).

### Article normalisation (raw → item, or dropped)

Drop the article unless all of these hold:

- `url` is a "safe https URL":
  - a string with at most 2048 characters after trimming, that parses as a URL
  - protocol `https:`, no username or password
  - no port other than 443
  - a hostname that contains a dot
  - The stored url is the URL in its normalised string form.
- The host is one of the outlet domains or a subdomain of one. A trailing dot is ignored and the
  match is case-insensitive.
- The path is not an index or audio page. Drop it if any path segment is (case-insensitive) one
  of: sounds, iplayer, programmes, podcast(s), audio, author(s), tag(s), topic(s), category,
  categories, hub, section(s), profile(s).
- `language`, if present, is `english` (case-insensitive, trimmed).
- `seendate` matches `YYYYMMDDTHHMMSSZ` with valid ranges (month 1–12, day 1–31, hour ≤ 23,
  minute and second ≤ 59). It is read as UTC and must be no more than 72 h before now.
- The cleaned title has at least 12 characters.

Item fields:

- `publishedAt` = min(seen time, now).
- `source` = the outlet's display name. `domain` = the matched outlet domain.
- `country` = cleaned `sourcecountry`, cut to 60 characters, or `null` if empty.
- `image` starts as `null`.
- There is also a private image source URL, taken from `socialimage` only if it is a safe image
  URL (below). It is never exposed in items, snapshots or the cache file.

Text cleaning (titles and countries):

- Replace HTML tags with spaces.
- Decode entities twice (feeds often double-encode, for example `&amp;#39;`):
  - decimal and hex numeric entities (invalid, zero, surrogate or out-of-range code points become
    nothing)
  - the common named entities: amp, lt, gt, quot, apos, nbsp, dashes, curly quotes, ellipsis,
    guillemets, middot, bull, deg, pound, euro, copy, reg, trade, and common accented Latin
    letters
  - Unknown named entities are left as they are.
- After decoding, remove anything that looks like a tag again.
- Replace control, zero-width, bidi-override and BOM characters with spaces.
- Collapse whitespace and trim.

Title-specific clean-up, in this order, after text cleaning:

1. Lower-case `united kingdom` → `UK` and `united states` → `US` (GDELT lower-cases these).
2. A digit, then spaces, `:`, spaces, then a digit → join them (`10 : 30` → `10:30`).
3. A letter or digit, then ` - `, then a lower-case letter → join with a hyphen (`high - speed`
   → `high-speed`). Keep the spaced separator when the next letter is upper-case.
4. Remove the space before `, . ; : ! ? % ) ] }` and the space after `( [ {`.
5. Strip a trailing outlet suffix, at most twice. A suffix is a separator (`|`, `-`, `–`, `—`
   with spaces around it) followed by 2–40 characters that contain no separator. Strip it only
   when its letters and digits contain the outlet name, the domain or the first label of the
   domain (each reduced to lower-case letters and digits, length ≥ 2). Examples:
   ` - Reuters`, ` | BBC News`.
6. Trim, then clip to 160 characters: if it is longer, cut to 159 characters. If the last space
   in that cut is beyond 60% of 160, cut there. Remove trailing spaces and `,;:.-–—`, then add
   `…`.

### Selection (from all normalised candidates)

1. Sort newest first (ties broken by title, alphabetically).
2. Remove duplicates, keeping the first (newest).
   - Title key: lower-case, Unicode-decomposed, accents removed, every run of non-letter /
     non-digit characters made one space, trimmed. An empty key is dropped.
   - URL key: host lower-cased without a leading `www.`/`amp.`/`m.`/`mobile.`, with `bbc.co.uk`
     treated as `bbc.com`, plus the path without trailing slashes, plus the query with tracking
     parameters removed (`utm_*`, `fbclid`, `gclid`, `ocid`, `cmpid`, `at_*`) and the rest sorted
     by name.
   - A candidate whose title key or URL key was already seen is dropped.
3. Freshness: if at least 8 remaining items are at most 24 h old, keep only those. Otherwise keep
   all (older items keep their real dates).
4. Pick up to 20 items:
   - First, for each topic in order, up to 6 of that topic's items, newest first.
   - Then fill with the newest of the rest.
   - In both steps an outlet may have at most 5 items.
   - If slots are still empty, fill them ignoring the outlet cap.
5. Sort the picked items newest first, then mix the top three:
   - Second place: the first item from a different topic and a different outlet than the first.
     If there is none, a different outlet. If there is none, the next item.
   - Third place: the first item from an outlet different from both the first and second. If
     there is none, the next item.
   - The rest stay newest first.

### Refresh cycle

- Only one refresh runs at a time. Concurrent callers share it. A refresh never rejects.
- The cache file is loaded once, before the first refresh or `get`.
- Record the attempt time. Run the queries in order with the gap. Each query retries on its own.
- Early publish: if no items are held yet and the first query succeeded with selectable items,
  publish those at once (`fetchedAt = now`, error cleared). Waiting `get` calls then answer
  without waiting for the second query and the thumbnails.
- Carry-over: if at least one query succeeded and some failed, add the old items of the failed
  topics that are less than 36 h old (without image source URLs) as candidates.
- If no query succeeded, or the selection is empty:
  - Keep the old items. Set the error to the first failed query's code, or `no-headlines` when
    all queries succeeded but nothing was selected.
  - Next refresh = now + `backoffMs`. Persist.
- Otherwise:
  - Reuse thumbnails of items whose id is unchanged, so they are not downloaded again.
  - Replace the items, `fetchedAt = now`, clear the error.
  - Next refresh = now + `backoffMs` if any topic failed (partial result), else now + `ttlMs`.
  - Publish, then make thumbnails, publish again, persist, and log an info line with counts.
- If the refresh itself crashes: error `internal`, next refresh = now + `backoffMs`.
- When the refresh ends, call each update listener with `snapshot + changed`. `changed` is true
  when the list of item ids or their has-image flags differs from before the refresh, and true
  after a crash. A throwing listener is logged and the other listeners still run.

### `get({ force })`

- Wait for the cache load.
- Start a refresh (if none is running) when either:
  - it is due: now ≥ next-refresh time, or the clock went back more than `forceMinGapMs` before
    the last attempt; or
  - `force` is true and the last attempt was at least `forceMinGapMs` ago (or the clock went
    back).
- If no items are held and a refresh is running, wait until the first items are published, the
  refresh ends, or `firstLoadTimeoutMs` passes, whichever comes first.
- Return the snapshot:
  - `refreshing` is true while a refresh runs.
  - `stale` is true when an error is set, or when items exist and `fetchedAt` is missing or older
    than `ttlMs`.
  - `error` is present only when set.

### `open(url)`

Returns true only when `url` is a non-empty string of at most 2048 characters, equals its own
normalised safe-https form, and is exactly the url of an item currently held. Nothing else may
be opened. This stops the renderer from opening an arbitrary site.

### Thumbnails

- Only when `makeThumbnail` is given. Candidates: the first 8 selected items that have no image
  but have an image source URL. At most 4 downloads run at once.
- Safe image URL: a safe https URL whose host is not an IP literal (IPv4 digits-and-dots or a
  bracketed IPv6), not `localhost`, and does not end in `.localhost`, `.local`, `.internal`,
  `.lan`, `.home` or `.corp`. This stops outside data from making the app call the home router or
  local services.
- Download:
  - GET with headers `User-Agent: Jarvis-Desktop/WorldFeed` and
    `Accept: image/jpeg,image/png;q=0.9,image/*;q=0.1`, `credentials:'omit'`,
    `redirect:'manual'`, and a timeout of `thumbTimeoutMs` for the whole chain.
  - Follow up to 3 redirects by hand. Resolve `Location` against the current URL and re-check
    every hop with the safe image URL rule. A missing Location or an unsafe hop means no image.
    If the fetch implementation refuses manual redirects by throwing, there is no image.
  - Non-2xx, a content-type not starting with `image/`, or a declared length over 3 MB: no image,
    and discard the body. Read the body with a 3 MB cap.
- Accept only PNG (signature plus IHDR) or JPEG (scan the markers up to an SOF marker, excluding
  DHT/JPG/DAC) with a size read from the header. The smaller side must be at least 32 px and
  width × height at most 40,000,000 px. Other formats (GIF, WebP, SVG and so on) are rejected
  without decoding.
- Pass the bytes to `makeThumbnail`. Keep the output only if it is a string of at most 200 KB
  matching `data:image/(jpeg|png);base64,<base64>`. Any error gives `image: null`.

### Cache file

- Contents: JSON `{ version:1, fetchedAt, lastAttemptAt, nextRefreshAt, lastError, items }`, with
  items in the public item shape (no image source URLs).
- Writes are atomic and serialised:
  - Create the parent directory. Write to a uniquely named temporary file next to the cache file
    (process id plus random hex, `.tmp` suffix), then rename it over the target.
  - On Windows, retry the rename up to 3 times with short growing waits for
    `EPERM`/`EBUSY`/`EACCES`.
  - On failure, log a warning and remove the temporary file.
- Reading: a missing file is silent. Any other read error is logged.
  - The data must be an object with `version === 1` and an `items` array. Otherwise log
    "corrupt" and ignore the file.
  - Take at most 20 items and re-check each one, because the file may be hand-edited:
    - The url must be a safe https URL equal to its own normal form, from a listed outlet, and
      not an index path.
    - `publishedAt` must be a finite number > 0.
    - The title is re-cleaned and clipped and must have at least 12 characters.
    - `source` and `domain` are recomputed from the URL, and `id` is recomputed.
    - `image` is kept only if it passes the data-URL rule, else `null`.
    - `country` is re-cleaned (max 60) or `null`.
    - `topic` is kept if known, else `world`.
  - Numbers that are not positive finite numbers read as 0 (`fetchedAt` 0 → `null`).
  - `nextRefreshAt` is capped at now + `ttlMs`.
  - `lastError` is kept only if it is a 2–24 character lowercase-and-dash code.

### Security / privacy

- The renderer never fetches outside content. Images reach it only as validated data URLs.
- Every outside field is treated as hostile: URLs are checked against the outlet allow-list and
  re-checked when loaded from the cache file, text is stripped of markup and control or bidi
  characters, and images are size-capped and header-checked before decoding.
- No credentials or cookies are sent anywhere (`credentials:'omit'`). The User-Agent carries no
  user or machine information.
- Attribution "GDELT Project" with its URL is included in every snapshot. The UI must show it.

### Tests

- `tests/node/cleanroom-world-feed.test.js` (27 tests: queries, filtering, title clean-up,
  dedupe, selection, cache/TTL/force, retries and error codes, open, onUpdate, cache file,
  thumbnails).
- Indirect: none in `tests/node` before this pilot.

---

## 4. media-finder (`electron/services/media-finder.js`)

### Purpose

The main-process part of the `play_media` tool (voice and chat). It finds the right song or
video, a short list of what is new on a topic, or turns a pasted link into that platform's
official page or embed URL.

- YouTube search: it reads the results page's embedded initial data. There is no API key and no
  cost.
- TikTok / Instagram search: it uses DuckDuckGo's HTML endpoint with a `site:` filter, because
  their own search needs a login.
- It never downloads or extracts media streams (no yt-dlp or anything like it). That is a
  deliberate rule because of the platforms' terms.

### Public API (module exports)

| Export | Kind |
|---|---|
| `createMediaFinder({ fetchImpl? })` | factory → `{ find, related, searchYouTube, parseLink }` |
| `parseInitialData(html)` | object or `null` |
| `collectVideos(root, limit = 30)` | item[] |
| `rankForPlay(query, items)` | item[] (new array) |
| `orderRelated(seed, pool, versions = new Set())` | item[] |
| `orderLatest(items)` | item[] |
| `socialTitle(raw)` | string |
| `decodeHtml(s)` | string |
| `parseLink(raw)` | link object or `null` |
| `durationSeconds(label)` | number |
| `isAllowedExternal(raw)` | boolean |
| `MAX_ITEMS` | `10` |
| `PLATFORM_NAMES` | `{ youtube:'YouTube', tiktok:'TikTok', instagram:'Instagram', facebook:'Facebook', vimeo:'Vimeo', dailymotion:'Dailymotion' }` |

`createMediaFinder`: `fetchImpl` defaults to the global `fetch`. If neither is a function, throw
an `Error`.

Item shape (YouTube and frame items share these keys):
`{ key, platform, id, title, channel, duration, durationSec, views, published, live, verified, artist, thumbnail, pageUrl }`.
Frame (non-YouTube) items also have `embedUrl`.

### Callers

- `electron/services/media-browser.js` (the only runtime caller):
  - Creates one finder with `createMediaFinder({ fetchImpl })` and imports `isAllowedExternal`
    and `PLATFORM_NAMES`.
  - `play(args)` calls
    `find({ query, mode, url, platform, related:false })`. It always passes `related:false`, so
    the related list is currently unused in the app.
  - When `find` rejects:
    - If the error has a `code`, the caller returns `{ ok:false, code, error: error.message }`.
      The message reaches the model and user, so the coded messages below are user-facing.
    - Without a code, it returns code `SEARCH_FAILED` and its own "Could not reach YouTube…"
      message with `error.message` inside.
    - So network and parse failures must reject without a `code`, and the user-level failures
      must carry the codes below.
  - On success it uses `found.items[0]` (it opens `item.pageUrl` in the user's browser after
    checking it with `isAllowedExternal`), `found.mode`, `found.notice`, and for `latest` mode
    the first 7 items.
  - Of each item it reads `title`, `channel`, `platform` (mapped through `PLATFORM_NAMES`),
    `duration`, `published`, `live` and `pageUrl`.
  - `isAllowedExternal(url)` guards every external open.

### Small helpers

- `durationSeconds(label)`: trim the label. `m:ss` / `mm:ss` → minutes×60 + seconds.
  `h:mm:ss` / `hh:mm:ss` → full seconds. The first group has 1–2 digits. Anything else → 0.
- `decodeHtml(s)`: decode `&#xHEX;` (1–6 hex digits) and `&#DEC;` (1–7 digits). A code point of
  0 or ≥ 0x110000 becomes nothing. Then decode `&amp; &lt; &gt; &quot; &nbsp; &apos;`. Leave
  other entities as they are. `null` → `''`.
- `socialTitle(raw)`:
  - Collapse whitespace and cut to 300 characters.
  - Remove a trailing `| TikTok`, `- TikTok`, `– TikTok` or the same with Instagram (any case).
  - Remove a leading `<up to 60 chars> on TikTok:` / `on Instagram:` prefix.
  - Remove one pair of wrapping straight or curly double quotes.
  - Collapse whitespace again and cut to 140 characters.
- Text clean-up used for item fields ("clean"): collapse whitespace, trim, cut. The default limit
  is 200, channel 80, views and published 40.

### `parseLink(raw)`

- Parse `raw` (trimmed) as a URL. The protocol must be `https:` or `http:`. Otherwise, or if it
  does not parse, return `null`.
- The host is lower-cased with one leading `www.`, `m.` or `music.` removed. The platform is
  found by host equal to, or a subdomain of, one of these domains:
  - youtube: `youtube.com`, `youtu.be`, `youtube-nocookie.com`
  - tiktok: `tiktok.com`
  - instagram: `instagram.com`
  - facebook: `facebook.com`, `fb.watch`
  - vimeo: `vimeo.com`
  - dailymotion: `dailymotion.com`, `dai.ly`

Per platform (the output keys are listed exactly):

- youtube → `{ platform, id, pageUrl }`, with no `embedUrl`.
  - The id is the first path segment for `youtu.be`. Otherwise it is the `v` query parameter, or
    the 11-character id after `/embed/`, `/shorts/`, `/live/` or `/v/`.
  - The id must be exactly 11 characters of `[A-Za-z0-9_-]`, else `null`.
  - `pageUrl = https://www.youtube.com/watch?v=<id>`.
- tiktok:
  - The id is 8–25 digits after `/video/`, or after `/embed/v2/` or `/player/v1/`. Otherwise
    `null`.
  - `pageUrl = https://www.tiktok.com<path>` (no query).
  - `embedUrl = https://www.tiktok.com/player/v1/<id>?autoplay=1&rel=0&music_info=1&description=1`.
- instagram:
  - The path must start with `/reel/`, `/reels/`, `/p/` or `/tv/` followed by an id of 5–40
    characters of `[A-Za-z0-9_-]`. `reels` is treated as `reel`.
  - `pageUrl = https://www.instagram.com/<kind>/<id>/`.
  - `embedUrl = https://www.instagram.com/<kind>/<id>/embed/`.
- facebook:
  - It counts as a video only if the path contains `/videos/`, `/watch` (optionally followed by
    `/`), `/reel/` or `/share/v/` or `/share/r/`, or if the host is `fb.watch`. Otherwise `null`.
  - `pageUrl = https://<original hostname><path>`, plus `?v=<v>` when a `v` parameter exists.
  - `id = pageUrl`.
  - `embedUrl = https://www.facebook.com/plugins/video.php?href=<url-encoded pageUrl>&show_text=false&autoplay=true&width=1280`.
- vimeo:
  - The id is 5–12 digits as a path segment, optionally after `/video/`, followed by `/` or the
    end. Otherwise `null`.
  - `pageUrl = https://vimeo.com/<id>`.
  - `embedUrl = https://player.vimeo.com/video/<id>?autoplay=1`.
- dailymotion:
  - The id is the first path segment for `dai.ly`. Otherwise it is 5–12 letters or digits after
    `/video/`. If it is missing, `null`.
  - `pageUrl = https://www.dailymotion.com/video/<id>`.
  - `embedUrl = https://www.dailymotion.com/embed/video/<id>?autoplay=1`.

### `isAllowedExternal(raw)`

True only if `raw` parses, its protocol is `https:`, and its host (after the same prefix
stripping) belongs to one of the six platforms. Anything else, including a throw, returns false.

### `parseInitialData(html)`

- Look for these markers in order: `var ytInitialData = `, `window["ytInitialData"] = `,
  `ytInitialData = `.
- For each marker found: skip spaces. If the next character is `{`, extract the balanced JSON
  object, counting braces outside string literals and honouring backslash escapes inside strings,
  so a title containing `};` does not break it. Then parse it.
- Return the first object that parses. If the value is a quoted string (for example
  `'{\x22…'`), skip that marker. If no marker yields an object, return `null`.

### `collectVideos(root, limit = 30)`

- Walk the object tree depth-first in key order, down to a depth of 60, stopping once `limit`
  items are collected.
- Do not descend into keys that look like ads or non-videos (case-insensitive): keys starting
  with `ad` or `promoted`, and keys containing `AdSlot`, `AdLayout`, `Pyv`, `reelShelf`,
  `shortsLockup`, `reelItem`, `playlistRenderer`, `radioRenderer`, `channelRenderer` or
  `movieRenderer`.
- A node that has `videoRenderer`, `compactVideoRenderer` or `lockupViewModel` is a video
  candidate. Turn it into an item (or nothing) and do not descend further into it. Items are
  deduplicated by id.
- Text values may be a plain string, `{ simpleText }`, `{ content }` or `{ runs:[{ text }] }`
  (the runs are joined).

From `videoRenderer` / `compactVideoRenderer`:

- `videoId` must be a valid 11-character id.
- title from `title`. channel from `ownerText`, then `longBylineText`, then `shortBylineText`.
- duration from `lengthText`. views from `shortViewCountText`, then `viewCountText`. published
  from `publishedTimeText`.
- Owner badges: a badge style containing `VERIFIED_ARTIST` sets `artist`. A style containing
  `VERIFIED` sets `verified`, so an artist badge sets both.
- `live` is true if any of these holds:
  - a badge style in `badges` contains `LIVE`
  - the thumbnail overlays contain a style equal to `LIVE`
  - there is no duration and the views text contains "watching"

From `lockupViewModel`:

- `contentType` must be `LOCKUP_CONTENT_TYPE_VIDEO` and `contentId` a valid id.
- title from `metadata.lockupMetadataViewModel.title`.
- Metadata rows are `metadata.contentMetadataViewModel.metadataRows[*].metadataParts[*].text`.
  The channel is the first part of the first row. Views is the first part matching
  "view(s)" or "watching". Published is the first part matching the word "ago" or "streamed".
- duration: the first text value shaped like `m:ss` / `h:mm:ss` anywhere under `contentImage`.
- `live` if a text value `LIVE` appears under `contentImage`, or any part contains "watching".
- `verified` if the string `VERIFIED` appears anywhere in the row metadata. `artist` is false.

YouTube item fields:

- `key = youtube:<id>`, `platform = 'youtube'`.
- `title` = cleaned title, or `YouTube video` if it is empty. `channel` (max 80).
- `duration` is the label as given, and `durationSec = durationSeconds(duration)`.
- `views` / `published` max 40 each. `live`, `verified`, `artist` are booleans.
- `thumbnail = https://i.ytimg.com/vi/<id>/mqdefault.jpg`.
- `pageUrl = https://www.youtube.com/watch?v=<id>`.

### `rankForPlay(query, items)`

Re-orders YouTube's order. It never adds or removes items.

- Normalise the query and titles: lower-case, Unicode-decomposed with accents removed, every
  non-letter/non-digit character made a space, whitespace collapsed.
- Query tokens: words longer than 1 character that are not stop words. The stop words are: the,
  a, an, by, of, and, ka, ki, ke, ko, se, wala, wali, song, songs, gaana, gana, video, play,
  chalao, please, mujhe, mere, liye.
- Score for the item at index i (higher is better):
  - Base: 100 − 5·i.
  - If there are tokens: + 30 × (tokens found in "title + channel") / (number of tokens).
  - −35 if the title contains a variant word that the query does not. The variant words are:
    cover, karaoke, reaction, slowed, reverb, lofi, lo fi, nightcore, 8d, instrumental, ringtone,
    status, remix, mashup, sped up, tutorial, piano, guitar, dance, shorts.
  - −60 if the item is live and the query does not contain the word "live".
  - −30 if the duration is over 15 min, unless the query contains one of these words (word
    match): mix, playlist, jukebox, nonstop, non stop, mashup, album, podcast, episode, movie,
    lecture, live, compilation, hour, hours, ghante, naat, qawwali, bayan, dars, interview,
    documentary, full.
  - −20 if the duration is known and under 60 s.
  - +12 if it is from a verified artist, otherwise +5 if verified.
  - +6 if the title contains the word "official" and the query does not contain "official".
- Sort by score, highest first. Ties keep the original order.

### `orderRelated(seed, pool, versions)`

Orders the list shown with a playing video into three groups. Within each group the pool order
is kept, and the groups are concatenated.

- Key-word extraction:
  - Normalise the text and split it into words.
  - Drop words of 2 characters or fewer, pure numbers, and "generic" words. The generic words are
    all the stop words above plus: official, video, videos, lyrical, lyric, lyrics, audio, full,
    hd, 4k, 8k, new, latest, music, feat, ft, with, from, movie, film, version, remastered,
    remaster, visualiser, visualizer, out, now, best, top, hits, for, you, your, this, that, in,
    on, to.
- The song's own key words:
  - Split the seed title into segments at ` | `, ` - `, ` – `, ` — `, ` : ` (spaced) and at any
    `|`, `(`, `[`.
  - Take the key words of each segment and skip empty segments.
  - Choose the first segment where the words not found in the channel's key words are at least
    half of its words (and at least one). If no segment qualifies, there are no key words.
- Seed words: the key words of "seed title + seed channel", minus the song's key words.
- Length limit:
  - A seed over 15 min has no limit.
  - A seed with a known duration under 10 min has a limit of max(12 min, 3 × seed duration).
  - Any other seed has a limit of 20 min.
- For each pool item, in order:
  - Skip it if its id is the seed's id or was already seen. Skip it if it is live or longer than
    the limit.
  - Version group: the item is in `versions`, or the song key words are non-empty and all of
    them appear in the item's title key words.
  - Otherwise the connected group: the same normalised channel as the seed (when the seed has a
    channel), or any key word of "item title + channel" appearing in the seed words.
  - Otherwise the unrelated group.
- The result is connected, then unrelated, then versions.

### `orderLatest(items)`

The output is: the first 2 recorded (non-live) items, then at most 1 live item, then the
remaining recorded items, then the remaining live items.

### Finder methods

Page fetch rule:

- GET with `redirect:'follow'` and an abort timeout.
- Search and watch pages use browser-like headers:
  - a desktop Chrome `User-Agent` (`Mozilla/5.0 (Windows NT 10.0; Win64; x64) … Chrome/… Safari/537.36`)
  - `Accept-Language: en-US,en;q=0.9`
  - `Cookie: CONSENT=YES+1; SOCS=CAI`, which skips the EU consent page
- A non-2xx response rejects with an `Error('HTTP <status>')` that has `status` set and no
  `code`.
- JSON (oEmbed) fetches send only the User-Agent header and use a 4 s timeout. Any failure,
  including bad JSON, gives `null`.

`searchYouTube(query, { filter = '', limit = 30 } = {})`:

- GET `https://www.youtube.com/results?search_query=<encodeURIComponent(query)>&hl=en`, with
  `&sp=<filter>` appended when a filter is given. The filter is appended as it is (already
  encoded). Timeout 9 s.
- If no initial data is found, reject with `Error('Could not understand the YouTube response')`
  (no code).
- Collect videos from `contents.twoColumnSearchResultsRenderer.primaryContents`. If that is
  missing, use `contents`, or else the whole object. Return at most `limit` items.

`related(id, { exclude = [], seed = null } = {})`:

- If the id is invalid, return `[]` with no request.
- GET `https://www.youtube.com/watch?v=<id>&hl=en` with the page headers. Timeout 6 s.
- Collect up to 30 videos from `contents.twoColumnWatchNextResults.secondaryResults`. If that is
  missing, return `[]`.
- Drop the id itself, the `exclude` ids, live items, and items whose known duration is under
  45 s.
- If a seed is given, return `orderRelated({ id, title:'', channel:'', durationSec:0, ...seed }, list)`.
  Otherwise return the list.
- Any failure gives `[]`. It never rejects.

`find(request = {})`:

Normalise the request:

- `query` = cleaned (max 200).
- `mode` = `'latest'` if the request says so, else `'play'`.
- `platform` = `'tiktok'` or `'instagram'` if given, else `'youtube'` (unknown values mean
  YouTube).
- `related` is wanted unless `request.related === false`.

Branches, in order:

1. A `url` is given.
   - If `parseLink` fails, reject with code `UNSUPPORTED_LINK` and the message
     `This link is not a video link Jarvis can play (YouTube, TikTok, Instagram, Facebook, Vimeo, Dailymotion).`
   - YouTube link:
     - Get oEmbed `https://www.youtube.com/oembed?format=json&url=<encoded watch URL>`. The title
       and `author_name` fill the item. If oEmbed fails, the item still has the default title
       `YouTube video`.
     - If related is not wanted, return `{ items:[item], mode:'play', platform:'youtube' }`.
     - Otherwise also return `related`: a Promise of a list. It searches YouTube for the
       channel name (only if the channel is known; a failed search gives no extras), then
       builds the list (see "list for a seed" below).
   - Other platform: build a frame item.
     - TikTok: the title comes from the search result, if any. The channel is `@<handle>` from
       the page URL. There is no oEmbed (TikTok's oEmbed no longer returns names).
     - Instagram: the title and channel come from the search result, if any.
     - Vimeo: oEmbed `https://vimeo.com/api/oembed.json?url=<encoded pageUrl>` gives the title,
       `author_name` and `thumbnail_url`.
     - Dailymotion: thumbnail `https://www.dailymotion.com/thumbnail/video/<id>`.
     - Facebook: no details.
     - If a query is also given, append up to 9 items from `rankForPlay(query, searchYouTube(query))`.
       A failed search gives none.
     - Return `{ items, mode:'play', platform:<link platform> }`.
2. An empty query: reject with code `EMPTY_QUERY` and the message
   `Tell me what to play — a song, a video, or a person or topic.`
3. Platform TikTok or Instagram:
   - Run the social search (below).
   - If it found anything: return `{ items: first 10, mode, platform }`.
   - Otherwise run `find({ query, mode, related: request.related })` on YouTube and return its
     result plus `notice: '<PlatformName> search gave nothing, so these are from YouTube.'`.
4. Mode `latest`:
   - Search YouTube with the upload-date filters in turn: this week (`EgIIAw%253D%253D`), this
     month (`EgIIBA%253D%253D`), then no filter.
   - A failed search counts as empty. Drop items whose known duration is under 45 s. Add only new
     ids.
   - Stop as soon as at least 5 items have been collected.
   - If there are none, reject with code `NOT_FOUND` and the message
     `No recent videos found about "<query>".`
   - Return `{ items: orderLatest(items) first 10, mode:'latest', platform:'youtube' }`.
5. Play:
   - Search YouTube. Errors propagate without a code.
   - If there are no results, reject with code `NOT_FOUND` and the message
     `No video found for "<query>".`
   - Rank the results and take the best.
   - If related is not wanted, return `{ items:[best], mode, platform }`.
   - Otherwise also return `related`: a Promise of the list for `best`, with the other ranked
     results as extras that count as versions.

List for a seed (used by `related` in `find`):

- Get the seed's Up next list with `related(seed.id)`.
- Then `orderRelated(seed, upNext + extras, versions)`. `versions` is the set of extra ids when
  the extras count as versions, otherwise none.
- Take the first 9 (`MAX_ITEMS − 1`).

Social search (TikTok / Instagram):

- GET `https://html.duckduckgo.com/html/?q=<encodeURIComponent("site:<site> <query>")>`.
  - The site is `tiktok.com` for TikTok and `instagram.com/reel` for Instagram.
  - Headers: the browser User-Agent and Accept-Language only, with no consent cookie. Timeout
    9 s.
- For each result anchor with class `result__a`:
  - HTML-decode the href. If it is a DuckDuckGo redirect, take its `uddg` parameter, resolving
    relative hrefs against `https://duckduckgo.com`.
  - Find a link matching `tiktok.com/@<handle>/video/<digits>` or
    `instagram.com/(reel|p)/<id>`.
  - The title is the anchor text with tags removed, HTML-decoded, and passed through
    `socialTitle`.
- Parse each link with `parseLink`. Deduplicate by id. Build frame items, at most 6.

Frame item fields:

- `key = <platform>:<id>`.
- `title` = cleaned given title, or `<PlatformName> video`. `channel` is cleaned (max 80).
- `duration ''`, `durationSec 0`, `views ''`, `published ''`.
- `live`, `verified`, `artist` are false.
- `thumbnail` is given or `''`. Plus `pageUrl` and `embedUrl` from the link.

### Security / privacy

- Only the user's query text (max 200 chars) or the given link goes to YouTube, DuckDuckGo,
  YouTube oEmbed or Vimeo oEmbed. No account, no cookies other than the fixed consent cookie
  sent to YouTube, and no user identifiers.
- Only links on the six named platforms are ever produced or allowed out (`isAllowedExternal`).
  Embeds use each platform's official embed URL only.
- No media download or stream extraction.
- All outside text is whitespace-collapsed and length-capped before use.

### Tests

- `tests/node/cleanroom-media-finder.test.js` (36 tests: helpers, link parsing, page parsing,
  ranking and ordering, every `find` branch, `related`, `searchYouTube`).
- Indirect: none in `tests/node` before this pilot (`electron/services/media-browser.js` has no
  test).

---

## Summary of test coverage

| Module | Existing tests before the pilot | Clean-room tests added | Count |
|---|---|---|---|
| weather | renderer only (`src/renderer/features/world/weather.test.tsx`) | `tests/node/cleanroom-weather.test.js` | 20 |
| web-search | indirect only (`tests/node/ipc-channel-checks.test.js`, `src/renderer/services/tools/registry.test.ts`) | `tests/node/cleanroom-web-search.test.js` | 30 |
| world-feed | none | `tests/node/cleanroom-world-feed.test.js` | 27 |
| media-finder | none | `tests/node/cleanroom-media-finder.test.js` | 36 |

All added tests use only the public API and fake network. They pass against the current code
and are the acceptance tests for the stage-2 rewrite.
