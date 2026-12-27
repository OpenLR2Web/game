OpenLR2 Web 1.0.38 isolated preview

When approved, publish this directory at /OpenLR2-Web/preview-v1.0.38/. Its worker registers from this subpath, uses a separate cache prefix, and only cleans caches with that prefix. The app uses a separate IndexedDB name and localStorage proxy key, so it does not write the root app's file database or proxy preference.

Use a fresh browser profile for the optional preview and synthetic-chart smoke test. Do not import an existing user database or private resources into this build. This directory contains only public app runtime files, the bundled upstream MPLUS font data, and its vendor license notices.
