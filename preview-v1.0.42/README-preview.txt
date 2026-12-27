OpenLR2 Web 1.0.42 isolated test preview

Published at https://dokishep.github.io/OpenLR2-Web/preview-v1.0.42/ for testing song-select wheel responsiveness. Its service worker is registered from this subpath and its cache cleanup is restricted to the openlr2-web-preview-* prefix. The app uses a separate IndexedDB database and localStorage proxy key; it does not read or update the root app's imported library or proxy preference.

Because the preview has its own database, import or select your locally held BMS/LR2 resources in this preview before testing. Existing root-site imports do not appear automatically. The preview package itself contains only the public app runtime, bundled web font data, and vendor notices. Use a separate browser profile if you want additional separation from your normal browser state.
