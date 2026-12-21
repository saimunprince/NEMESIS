MapTiler answers for the geo adapter contract tests (tests/node/geo.test.js).

They follow the shape MapTiler documents for its Geocoding API (GeoJSON FeatureCollection with
`center`, `place_name`, `place_type`, `bbox`) and its map styles (style.json naming TileJSON,
sprite and glyph URLs with `?key=`). The key in them is a placeholder (FIXTUREKEY0123456789),
never a real key. Replace them with fresh recordings when MapTiler changes its answers.
