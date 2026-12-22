MapTiler answers for the geo adapter contract tests (tests/node/geo.test.js).

They follow the shape MapTiler documents for its Geocoding API (GeoJSON FeatureCollection with
`center`, `place_name`, `place_type`, `bbox`) and its map styles (style.json naming TileJSON,
sprite and glyph URLs with `?key=`). The key in them is a placeholder (FIXTUREKEY0123456789),
never a real key. Replace them with fresh recordings when MapTiler changes its answers.

ors-*.json: OpenRouteService directions answers (GET /v2/directions/<profile>?start=&end=) in the
shape OpenRouteService documents: a GeoJSON FeatureCollection whose first feature is the route
LineString ([lng, lat]) with properties.summary { distance (m), duration (s) }, and the error body
it sends with HTTP 404 when a point is not near a road. Leg 1 and leg 2 join at one point (a route
through three stops is asked leg by leg). The tests use a placeholder key, never a real one.
