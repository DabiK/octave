# Parcelquote
Dependency-free JavaScript shipping quotes. Run existing checks with `node --test tests/*.test.mjs`.
The current quote(weightGrams, zone) API returns integer cents. Zones are domestic and international.
The CLI `node src/cli.mjs INPUT.json` currently accepts an array of {id, weightGrams, zone} objects.
