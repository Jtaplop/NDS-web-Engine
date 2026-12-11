# NDS Web Engine — HD 3D Pokémon Runner

A zero-dependency desktop WebGL2 3D overworld engine and Python 3.12 ROM server that renders real Nintendo DS Pokémon worlds (terrain `BMD0` + `BTX0`, 3D buildings, overworld warps/NPCs, and sprites) directly from an unmodified `.nds` ROM.

## Quick Start

1. Verify your ROM path in `config.json` (the ROM is opened strictly **read-only** and never modified).
2. Double-click **`start_runner.bat`** (or run `py server.py --open` in PowerShell).
3. Your desktop browser opens at `http://127.0.0.1:8780` in Pueblo Arcilla (Teselia).

> Requires Python 3.12+ (`py` launcher on Windows) with **zero external pip or CDN dependencies**.

## Keyboard Controls

| Key | Action |
| --- | --- |
| `W` `A` `S` `D` / Arrow Keys | Move character (grid-aligned with elevation & collision) |
| `Shift` | Run |
| `Tab` | Open or close the game menu |
| `M` | View the Teselia Town Map |
| `Escape` | Go back or close the menu |
| `C` | Cycle camera mode (`Clásica Gen 5`, `Libre 3D`, `Aérea`) |
| `T` | Cycle time of day (`Mañana`, `Día`, `Atardecer`, `Noche`, `Ciclo Auto`) |

## Architecture

### Backend (`server.py` + `core/`)
- `core/nds_rom.py`, `core/narc.py`, `core/lz11.py`, `core/gen5_text.py`, `core/png_codec.py`: Pure Python binary NitroFS/NARC/LZ11/PNG codecs.
- `core/profiles.py`: Declarative `RomProfile` auto-detector by NDS `game_code` (full BW1 `IRAS`/`IRBO` support + extensible stubs for BW2 and Gen 4).
- `core/bmd0.py` & `core/btx0.py`: Nintendo DS 3D GX display list & texture/palette decoders.
- `core/maps.py`: Matrix 0 (`29x27`) Unova world grid, 427 map headers, `32x32` permission/elevation/behavior chunks, and terrain `BMD0` meshes.
- `core/buildings.py`: Gen 5 `AB` 3D building containers (`a/2/2/9` exterior, `a/2/3/0` interior) paired with `BTX0` building textures (`a/1/7/6`, `a/1/7/7`) via Area Data (`a/0/1/3`).
- `core/events.py`: Overworld Events (`a/1/2/5`) resolving per-zone warps (with exact destination matrix/chunk/tile), NPC spawns, and triggers.
- `core/pokemon.py` & `core/sprites.py`: Localized Pokémon data and `NCGR`+`NCLR` sprite PNG renderer for the 2nd screen team view.

### REST API (`server.py`, port `8780`)
- `GET /api/status` — ROM header info, active profile, and Pueblo Arcilla spawn coordinates.
- `GET /api/world` — Matrix 0 (`29x27`), `chunk_previews`, `region_labels`, and all 427 `zones`.
- `GET /api/matrix/<id>` — Matrix layout and chunk/header assignments (for interiors and caves).
- `GET /api/chunk/<id>` — `32x32` tiles (`collision`, `behavior`, `elevation`, `walkable`), enriched `buildings` (with `pack_id` & `is_interior`), `headers`, `area_info`, `default_texture_id`, and `events` (`warps`, `npcs`, `triggers`).
- `GET /api/chunk/<id>?header_id=...` selects the warps, NPCs, and dialogues for the specified map header when several locations share one chunk.
- `GET /api/chunk/<id>/mesh3d?texture_id=...` — Cached `BMD0` 3D terrain mesh & texture descriptors.
- `GET /api/building/<model_id>/mesh3d?pack=...&interior=0|1` — Cached `BMD0` 3D building mesh & textures.
- `GET /api/textures/<tex_id>/<tex_index>.png?pal_index=...&scale=1` — Cached terrain texture PNG.
- `GET /api/building/<model_id>/tex/<tex_index>.png?pack=...&interior=0|1&pal_index=...` — Cached building texture PNG.
- `GET /api/events/<header_id>` — Per-zone resolved warps, NPCs, and triggers.
- `GET /api/pokemon/sample` & `GET /api/sprites/<id>/image.png` — Sample Unova party & ROM sprites.

### Frontend (`web/`)
- `web/engine/`: Pure ES6 WebGL2 HD 3D renderer (`renderer3d.js`), `3x3` seamless world streamer (`streamer.js`), and overworld grid physics (`physics.js`).
- `web/ui/second_screen.js`, `web/main.js`, `web/index.html`, `web/styles.css`: Desktop fullscreen DS Top Screen canvas + floating Liquid Glass DS Bottom Screen pop-up.
