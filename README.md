# Photo atlas

Builds regional photo atlases from free sources only:

- Wikimedia Commons (geotagged files, categories)
- Wikidata (places with coordinates)
- OpenStreetMap (Overpass)
- Flickr photos with a Creative Commons licence through Openverse

A local SigLIP2 model (no hosted AI) checks whether unnamed photos show the same
place as named ones. Every photo keeps its author, source and licence.

Run the workflow **Photo atlas build** (Actions tab). The finished atlases are
attached to the release `atlas`.

Tests without network: `node scripts/verify-route-luna-photo-atlas.cjs`
