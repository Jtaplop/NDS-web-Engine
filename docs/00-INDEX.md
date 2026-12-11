# PokéForge Web Engine — Documentación Maestra (Índice)

> **Visión:** Construir un motor de juego y renderizador de mundos 3D **nativo en navegador (WebGL2 / WebGPU)** a pantalla completa que utilice **cualquier ROM de Pokémon de Nintendo DS (`.nds`)** como su paquete vivo de datos y assets — **sin emular la CPU ARM9/ARM7 de la consola**.

---

## 1. Declaración de Visión

**PokéForge Web Engine** transforma archivos `.nds` de Nintendo DS (Generación 4 y Generación 5) en una experiencia de juego 3D moderna en alta definición (60–144 FPS, iluminación dinámica, sombras, ciclo día/noche, shaders HD y cámara fluida), preservando al mismo tiempo la **autenticidad estructural y mecánica** de los juegos originales:

- **No es un emulador:** En lugar de ejecutar código ARM a 256×192 px, el motor ingesta directamente la geometría Nitro3D (`BMD0`), texturas (`BTX0`), matrices de mundo, mapas de permisos 32×32, tablas de especies/movimientos/entrenadores, scripts de eventos y bancos de audio (`SDAT`), ejecutándolos de forma nativa sobre tecnologías web modernas.
- **Edición en vivo (*Live Editor Bridge*):** Integración directa con **PokéForge Studio (`Menu/`)** para editar texturas, colisiones, diálogos, stats o edificios y ver el cambio reflejado al instante dentro del mundo 3D en ejecución.
- **Portales Cross-ROM (Multiverso NDS):** Capacidad de enlazar múltiples ROMs dentro de una misma partida mediante **Cuevas Portal** (por ejemplo, cruzar de *Pokémon Blanco 1* a *Pokémon Blanco 2* o *HeartGold*) compartiendo equipo, Cajas PC y mochila sobre un sistema de guardado unificado (`UnifiedSaveState`).

---

## 2. Índice de Documentación

| Documento | Título | Resumen del Contenido |
| :--- | :--- | :--- |
| **[00-INDEX.md](./00-INDEX.md)** | Índice Maestro y Visión | Visión del proyecto, mapa general del sistema, matriz **Estado Actual vs Objetivo** y guía de lectura. |
| **[01-ARCHITECTURE-AND-TECH-STACK.md](./01-ARCHITECTURE-AND-TECH-STACK.md)** | Arquitectura por Capas y Stack Tecnológico | Diseño en 5 capas, contratos de la **Representación Intermedia Universal (IR)**, formato binario `PFM1`, caché OPFS/IndexedDB, comparativa Three.js vs Babylon vs WebGL2, estrategia híbrida Python → Rust/WASM y presupuestos de rendimiento (60/144 FPS). |
| **[02-UNIVERSAL-NDS-COMPATIBILITY.md](./02-UNIVERSAL-NDS-COMPATIBILITY.md)** | Compatibilidad Universal NDS y Puente Cross-ROM | Auto-detección de ROMs (DPPt, HGSS, BW1, BW2 en todas las regiones), perfiles declarativos `RomProfile`, comparativa técnica exhaustiva Gen 4 vs Gen 5, esquema `CrossRomPortal`, `UnifiedSaveState` y políticas de escalado de nivel. |
| **[03-3D-RENDERING-AND-VISUAL-UPGRADE.md](./03-3D-RENDERING-AND-VISUAL-UPGRADE.md)** | Motor 3D WebGL2/WebGPU y Renderizado HD | Streaming de chunks en ventana 3×3/5×5, shaders NDS-HD (UV wrapping, alpha-test, vertex colors, cel-shading, agua animada), iluminación día/noche, sombras direccionales, instanciación de edificios, cámara orbital/tercera persona y animaciones `BTA0`/`BTP0`/`BCA0`. |
| **[04-GAMEPLAY-ENGINE-AND-SCRIPTS.md](./04-GAMEPLAY-ENGINE-AND-SCRIPTS.md)** | Gameplay Runtime, Combate, Scripts VM y Audio `SDAT` | Motor de movimiento y colisiones sobre permisos 32×32, sistema de encuentros salvajes, núcleo de combate Gen 4/5, máquina virtual de scripts de eventos, sintetizador WebAudio `SDAT` (`SSEQ`/`SBNK`/`SWAR` en `AudioWorklet`) e interfaz HUD Liquid Glass. |
| **[05-MASTER-ROADMAP.md](./05-MASTER-ROADMAP.md)** | Hoja de Ruta Maestra y Plan de Ejecución | Plan por fases (MVP Jugable → Motor 3D HD → Combate & Scripts → Soporte Universal Gen 4/5 → Portales Cross-ROM), hitos verificables, estrategia de testing automatizado y despliegue. |

---

## 3. Diagrama de Sistema de Alto Nivel

```mermaid
flowchart TB
    subgraph INPUT["Paquetes de Datos (.nds)"]
        ROM1["ROM Gen 5 (BW1 / BW2)"]
        ROM2["ROM Gen 4 (DPPt / HGSS)"]
    end

    subgraph BACKEND["Ingesta y Normalización (Menu/core o WASM)"]
        DETECT["Auto-Detector y RomProfile"]
        PARSERS["Parsers NitroFS / NARC / BMD0 / BTX0 / SDAT"]
        IR["Capa IR Universal + Transporte Binario PFM1"]
        DETECT --> PARSERS --> IR
    end

    subgraph ENGINE["PokéForge Web Engine (Browser Fullscreen)"]
        CACHE["Streaming Workers + Caché OPFS / IndexedDB"]
        RENDER["Motor 3D HD (WebGL2 / WebGPU + Shaders)"]
        GAMEPLAY["Gameplay VM + Battle Core + Colisiones"]
        AUDIO["Sintetizador WebAudio SDAT (AudioWorklet)"]
        SAVE["UnifiedSaveState y Cross-ROM Portals"]
        HUD["HUD Reactivo (Liquid Glass)"]
    end

    subgraph STUDIO["PokéForge Studio (Menu/web)"]
        EDITOR["Editor de Mapas, Texturas, Sprites y Datos"]
        BRIDGE["Live Editor Bridge (WebSocket Hot-Reload)"]
        EDITOR <--> BRIDGE
    end

    ROM1 --> DETECT
    ROM2 --> DETECT
    IR --> CACHE
    CACHE --> RENDER
    CACHE --> GAMEPLAY
    CACHE --> AUDIO
    RENDER <--> GAMEPLAY
    GAMEPLAY <--> SAVE
    GAMEPLAY --> HUD
    BRIDGE --> RENDER
    BRIDGE --> GAMEPLAY
```

---

## 4. Matriz: Estado Actual (`Menu/`) vs Objetivo (`PokéForge Web Engine`)

Nuestro punto de partida **no es desde cero**: `Menu/core/` ya cuenta con una base de ingeniería inversa 100 % verificada sobre *Pokémon Blanco 1 (BW1)* y un prototipo de visor 3D WebGL operativo.

| Área / Subsistema | Estado Actual Verificado (`Menu/core/` y `Menu/web/`) | Objetivo del Motor Completo (`PokéForge Web Engine`) |
| :--- | :--- | :--- |
| **Contenedor NDS y Compresión** | **Completo:** `nds_rom.py` (cabecera, NitroFS FNT/FAT, CRC-16 Modbus, exportación segura), `narc.py` (`NARC`/`BTAF`/`BTNF`/`GMIF`), `lz11.py` (`LZ10`/`LZ11`). | Añadir soporte de compresión `BLZ` (`ARM9` Gen 4), `RomProfile` declarativo para los 9 títulos NDS y futuro port opcional a Rust/WASM. |
| **Geometría 3D (`BMD0`)** | **Completo (BW1):** `bmd0.py` (`BMD0`/`MDL0`/`MAT`/`SBC`/GX Display List). **649/649 chunks** parseados con 0 errores en `a/0/0/8`. | Serialización binaria `PFM1`, instanciación de edificios (`sec 2` + `a/2/2/5`), animaciones 3D (`BTA0`/`BTP0`/`BCA0`/`BMA0`) y soporte `BDHC` Gen 4. |
| **Texturas (`BTX0`)** | **Completo (BW1):** `btx0.py` decodifica **282 archivos `BTX0` / 21.780 texturas** en `a/0/1/4` (Formatos 1–7) y permite edición in-place (Formatos 1–4, 6, 7). | Texture Atlasing automático por chunk, hot-reload GPU (`texSubImage2D`), soporte de paletas dinámicas día/noche y upscaling opcional sin artefactos. |
| **Mapas, Matrices y Permisos** | **Completo (BW1):** `maps.py` parsea 427 Map Headers (`a/0/1/2`), 255 Matrices (`a/0/0/9`, incl. Matrix 0 `29×27`), 649 Chunks (`sec 0` BMD0 + `sec 1` permisos 32×32 + `sec 2` edificios), `chunk_previews` y `region_labels`. | Streaming continuo 3×3 / 5×5 chunks sin cortes, colisiones transitables con altura continua, warps de puertas/cuevas, NPCs en mapa y portales Cross-ROM. |
| **Renderizador 3D Web** | **Prototipo Funcional:** Visor WebGL nativo de chunks individuales integrado en `Menu/web/` con estética Apple Liquid Glass. | Motor fullscreen 60–144 FPS en Three.js (WebGL2/WebGPU) con sombras direccionales, iluminación día/noche, clima, agua reflectante, sprites 3D/billboard y post-procesado HDR. |
| **Textos y Diálogos** | **Completo (BW1):** `gen5_text.py` (UTF-16LE + PRNG XOR + `0xF100` 9-bit + `{CMD:...}`) y `dialogues.py`. | Añadir decodificador Gen 4 (charmap + `0x91BD3` LCG), motor de cajas de diálogo en juego con efectos de texto, elecciones y variables dinámicas. |
| **Datos de Gameplay y Sprites** | **Completo (BW1):** `pokemon.py`, `moves.py`, `trainers.py`, `sprites.py`, `trainer_sprites.py`, `png_codec.py`. | Motor de combate completo Gen 4/5, encuentros salvajes, captura, evolución, inventario, rigs animados Gen 5 (`NCER`/`NANR`) y soporte de especies Cross-ROM. |
| **Scripts de Eventos** | **Pendiente:** No implementado aún en `Menu/core/`. | Decodificador de scripts Gen 4/5 → `ScriptIR` + Máquina Virtual asíncrona (movimiento de NPCs, cámaras, flags de historia, combates de evento). |
| **Audio (`SDAT`)** | **Pendiente:** No implementado aún en `Menu/core/`. | Parser `SDAT` (`SSEQ`/`SBNK`/`SWAR`) + sintetizador en tiempo real sobre `AudioWorklet` con loops exactos y crossfade por zona. |
| **Guardado y Multi-ROM** | **Pendiente:** Solo edición directa sobre archivo `.nds`. | `UnifiedSaveState` persistido en `IndexedDB` + `.pfsave`, soporte simultáneo de múltiples ROMs y **Cuevas Portal** con escalado dinámico de nivel. |

---

## 5. Principios de Diseño del Proyecto

1. **La ROM es la fuente de verdad:** Ningún dato protegido de Nintendo/Game Freak se incluye en el repositorio; el motor lee 100 % los assets del archivo `.nds` legal proporcionado por el usuario.
2. **Separación estricta entre Datos (IR) y Runtime:** Cualquier mejora en el motor 3D o de combate beneficia automáticamente a las 9 ediciones de Pokémon de Nintendo DS.
3. **Iteración incremental y verificable:** Cada fase produce una demo ejecutable real en navegador reutilizando `Menu/server.py` desde el primer día, sin esperar meses para ver el mundo cobrar vida.
