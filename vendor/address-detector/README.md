# Vendored: Dream Neighborhood address detector (v7)

Copied **verbatim and unmodified** from the public, read-only publication of the
Dream Neighborhood widget's detector:

- https://app.dreamneighborhood.com/explorer/address-detector.json (version 7, digest 00b5f375e4db5b63)
- https://app.dreamneighborhood.com/explorer/address-detector/detect-address.js
- https://app.dreamneighborhood.com/explorer/address-detector/extract-address.js

Upstream source: motormouthvis/dreamneighborhood, `assets/javascript/explorer-popup/core/`
(see `docs/dns-integration/address-detector-handoff.md` there; the files are
designed to be vendored and import nothing but each other).

SHA-256 (matches the published manifest):

    c48e55980899985a42966b8b6aaff0da936cfcb985db7e53d6e45f6a7e4761b6  detect-address.js
    85c412183a7d70ec951e7793e75b10f746ca65104c36c42327abdeb1c9c6cd12  extract-address.js

Do not edit these files here. Changes land upstream first, then are re-vendored.
