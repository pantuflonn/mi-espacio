# Spanish spelling dictionaries (embedded in the web build)

From LibreOffice's dictionaries repository, `es/`, at commit
`4f1df64b2e8e14751aa7c2205d170ca016071315` (the commit craft-i18n's `language-data/manifest.toml`
pins for the `es` Language pack): `es_ES`, `es_AR` and `es_MX` `.aff`/`.dic`, unmodified.
Project: RLA-ES (https://github.com/sbosio/rla-es). Licence: GPL-3.0-or-later, LGPL-3.0-or-later or
MPL-1.1-or-later, at your choice (`LICENSE.md`); used here under the MPL.

The browser can't read installed Hunspell dictionaries or download Language packs, so the web
build embeds these and gives them to craft-proof (`es::install_dictionary`) at startup:
Spain ← es_ES, Latin America and Uruguay (`es-AR`, `es-419`, `es-UY`…) ← es_AR, Mexico ← es_MX.
