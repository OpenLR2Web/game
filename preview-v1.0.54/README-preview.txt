OpenLR2 Web 1.0.54 isolated preview

Publish this directory at /OpenLR2-Web/preview-v1.0.54/. Its worker has an explicit subpath scope, uses a version-specific cache prefix, and only cleans caches with that prefix. The app uses separate IndexedDB and localStorage proxy namespaces for v1.0.54, so it does not share the root app or other preview state.

Use a fresh browser profile for the optional preview and synthetic-chart smoke test. Do not import an existing user database or private resources into this build. This directory contains only public app runtime files, the bundled upstream MPLUS font data, and its vendor license notices.
