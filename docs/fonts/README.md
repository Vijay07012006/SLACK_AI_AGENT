# Local Manrope variable typeface
The dashboard and login use a self-hosted Latin WOFF2 subset of Manrope, with a system fallback for other scripts. No runtime request is sent to an external font service.
- Source: [Fontsource Variable Manrope 5.3.2](https://www.npmjs.com/package/@fontsource-variable/manrope/v/5.3.2), from [the Fontsource font-files repository](https://github.com/fontsource/font-files/tree/main/fonts/variable/manrope).
- Exact upstream package archive SHA-512 (registry SRI): `sha512-j5bkPIJfdCdwLbeqxTn+/eCWEA5MYDC47nQTQI55OaXT6JfjjeHZpSkFpVsEVHaZC9DU63RITWnw0UDoro6raw==`. Archive verified against registry metadata before extracting the unmodified `package/files/manrope-latin-wght-normal.woff2`.
- Tracked font SHA-256: `8c2def024c1bf31aacf3624ae3c4d701269b4ec3dc765c04830839f0d36b2d9e`; license SHA-256: `638bcd49dc65d44e9b7c427147ace7929dce7f1b51ea36c841c00c1fd500df21`.
- License: SIL Open Font License 1.1, preserved unmodified at [Manrope-OFL.txt](Manrope-OFL.txt). Font is vendored as a static asset, not added as an npm runtime dependency.
- Production and hosted synthetic demo use a same-origin font asset under `font-src 'self'`. The generated standalone offline preview embeds the same font bytes with `font-src data:` for that preview only.
