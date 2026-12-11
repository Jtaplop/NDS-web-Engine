# 05 — Hoja de Ruta Maestra (Fase 0 → Fase 6)

Este documento consolida el plan de ejecución completo en **7 fases incrementales** para evolucionar la base actual de `Menu/` hasta un motor jugable universal de Pokémon NDS en 3D HD, sin pantallas de carga y con soporte multi-ROM.

---

## 1. Mapa de Dependencias y Evolución del Proyecto

```mermaid
flowchart LR
    F0["Fase 0: Cimientos Actuales (Completada en Menu/)"] --> F1["Fase 1: Mundo Abierto 3D Navegable (Streaming 3x3 + Edificios)"]
    F1 --> F2["Fase 2: Interiores, Warps, NPCs y Animaciones 3D"]
    F2 --> F3["Fase 3: Encuentros Salvajes, Combate y Menús"]
    F2 --> F4["Fase 4: Script VM, Historia y Audio SDAT"]
    F3 --> F4
    F4 --> F5["Fase 5: Compatibilidad Universal NDS (Gen 4 + BW2) y Portales"]
    F5 --> F6["Fase 6: Pulido HD, Live Editor Bridge y WASM"]
```

---

## 2. Desglose Detallado por Fases

### Fase 0 — Cimientos Actuales *(Completada en `Menu/`)*

- **Objetivo:** Disponer de un pipeline completo, verificado y fiable de lectura de ROMs Pokémon Gen 5 (`IRBO`) y herramientas visuales de inspección/edición.
- **Logros verificados:**
  - Infraestructura binaria: `nds_rom.py`, `narc.py`, `lz11.py`, `gen5_text.py`.
  - Motor de assets 3D/2D: `btx0.py` (282 BTX0 / **21,780 texturas**), `bmd0.py` (**649/649 chunks**, 512,414 triángulos, 100% emparejamiento en chunks clave, `origin=-256`, `tile_size=16`), `sprites.py` y `trainer_sprites.py`.
  - Datos de juego y mundo: `maps.py` (427 cabeceras, 255 matrices, 649 chunks, permisos `32×32`, `sec 2` edificios, `chunk_previews` 8×8, `region_labels`), `pokemon.py`, `moves.py`, `trainers.py`, `dialogues.py`.
  - Interfaz y servidor: `server.py` + `web/` con `Map3DViewer` (WebGL nativo) y `WorldMapViewer` interactivo con zoom.
- **Estado:** **Completada al 100%.**

---

### Fase 1 — Motor de Mundo Abierto 3D Navegable *(Exploración Sin Cortes)*

- **Objetivo:** Poder caminar libremente por todo el continente de Teselia (Matriz 0) en 3D HD a 60 FPS sin pantallas de carga, con edificios reales, colisiones exactas y ciclo día/noche.
- **Entregables técnicos concretos:**
  1. Proyecto `Engine/` (TypeScript + Vite + Three.js / WebGL2) conectado temporalmente a la API local de `Menu/server.py` para servir chunks, texturas y edificios bajo demanda.
  2. **Streamer de Chunks `3×3` (y anillo `5×5`):** decodificación en Web Worker + cola de subida GPU (máx. 1–2 chunks/frame) + caché LRU con `.dispose()`.
  3. **Cargador de Edificios 3D (`sec 2` + NARC `a/2/2/5`):** instanciación por `InstancedMesh` de casas, Centros Pokémon, árboles, puentes y farolas en sus coordenadas exactas.
  4. **Controlador de Jugador y Colisiones `32×32`:** movimiento en rejilla (`WASD`/flechas), colisiones reales `sec 1`, altura `Y` precisa, bordillos (*ledges*) y cámara clásica Gen 5 + cámara órbita libre.
  5. **Iluminación y Mejora Visual Base:** shader Pixel-Art AA (sin *shimmering*), `DirectionalLight` con *shadow maps* mezclados con `vColor` AO, niebla atmosférica y ciclo Día/Noche con luces puntuales nocturnas.
- **Tecnologías / Módulos clave:** `ChunkStreamer.ts`, `Bmd0MeshBuilder.ts`, `BuildingInstancer.ts`, `PlayerLocomotion.ts`, `DayNightSystem.ts`, endpoint de edificios en `Menu/core/maps.py`.
- **Riesgos y mitigaciones:**
  - *Riesgo:* Desalineación de rotación/escala en ciertos edificios de `sec 2`.
  - *Mitigación:* Validar los 10 primeros chunks icónicos (Pueblo Arcilla, Ruta 1, Ciudad Gres, Ciudad Porcelana) con un modo *debug wireframe* que superponga las cajas de colisión `sec 1` sobre la geometría 3D.
- **Criterios de Verificación (*Definition of Done*):**
  - El jugador puede caminar desde Pueblo Arcilla hasta Ciudad Gres y el Puente Saeta sin cortes, sin atravesar muros/casas y manteniendo ≥ 60 FPS constantes en 1080p.
  - Los edificios y árboles de `sec 2` aparecen alineados con sus colisiones `sec 1` y se renderizan con < 150 *draw calls*.

---

### Fase 2 — Interiores, Warps, NPCs y Animaciones 3D

- **Objetivo:** Dar vida al mundo con interiores transitables, puertas funcionales, NPCs, animaciones 3D nativas y acabados visuales de agua/vegetación/estaciones.
- **Entregables técnicos concretos:**
  1. **Parser de Eventos de Overworld (NARC de eventos):** lectura de warps, NPCs, triggers y carteles por zona.
  2. **Sistema de Warps e Interiores:** transición fluida (250 ms) entre Matriz 0 y Matrices `1..254` (entrar y salir de casas, Centros Pokémon, gimnasios y cuevas sin destruir la caché exterior).
  3. **Sprites 2.5D de Jugador y NPCs:** billboards cilíndricos inclinados con sombra de contacto, ciclos de 4 direcciones × 3 frames, rotación relativa a la cámara y oclusión por hierba alta.
  4. **Sistema de Animaciones NDS (`BTA0`, `BTP0`, `BCA0`, `BMA0`):** ríos en movimiento, flores/luces parpadeantes, puertas abriéndose y ventanas nocturnas.
  5. **Shaders de Entorno y Raíles:** shader de agua reflectante automático, viento en hierba/árboles, cambio de estaciones (Primavera/Verano/Otoño/Invierno) y soporte inicial de movimiento sobre raíles (`field_rail_loader`) en Ciudad Porcelana / Puente Saeta.
- **Tecnologías / Módulos clave:** `MapEventsParser`, `WarpController.ts`, `BillboardSpriteManager.ts`, `NitroAnimationSystem.ts`, `RailLocomotion.ts`, `WaterShader.ts`.
- **Riesgos y mitigaciones:**
  - *Riesgo:* Complejidad de las matrices de huesos en `BCA0` para modelos con jerarquías profundas.
  - *Mitigación:* Empezar por animaciones rígidas por nodo (puertas, molinos) y validar contra 5 edificios animados antes de generalizar skinning complejo.
- **Criterios de Verificación (*Definition of Done*):**
  - El jugador entra en su casa, el laboratorio de la Prof. Encina y el Centro Pokémon de Pueblo Terracota, y vuelve al exterior instantáneamente.
  - Ríos, flores, puertas y sprites de NPCs se animan correctamente en tiempo real.

---

### Fase 3 — Jugabilidad Base: Encuentros Salvajes, Combate y Menús

- **Objetivo:** Cerrar el bucle clásico de Pokémon: explorar → encontrar Pokémon salvajes → combatir y capturar → subir de nivel y gestionar el equipo.
- **Entregables técnicos concretos:**
  1. **Tablas de Encuentros Salvajes:** parser de encuentros por zona/estación activado al caminar por hierba alta, hierba oscura o hacer Surf.
  2. **Motor de Combate Determinista (`btl_`):** máquina de estados pura en TypeScript con daño exacto de Gen 5, efectividad de tipos, estados alterados, clima, críticos, captura con Poké Balls, experiencia, subida de nivel, aprendizaje de movimientos y evolución.
  3. **Visualizador de Combate (`btlv_`):** escenario 3D contextual, cámara dinámica Gen 5, sprites animados, partículas básicas (`SPA`) y HUD *Liquid Glass*.
  4. **Menús de Juego:** Menú de Pausa, Equipo (reordenar, ver resumen, curar), Mochila (Poké Balls, Pociones, MTs), Pokédex y Sistema de Cajas de PC.
- **Tecnologías / Módulos clave:** `BattleEngine.ts` (con suite de tests unitarios), `BattleScene3D.ts`, `WildEncounterManager.ts`, `PartyAndBagStore.ts`, `LiquidGlassHUD/`.
- **Riesgos y mitigaciones:**
  - *Riesgo:* Explosión de casos borde en >550 movimientos y >160 habilidades.
  - *Mitigación:* Implementar primero las mecánicas base (daño físico/especial, cambios de stats, estados principales, curación, captura) y añadir handlers de movimientos/habilidades por lotes con pruebas unitarias automatizadas.
- **Criterios de Verificación (*Definition of Done*):**
  - Suite de tests unitarios del `BattleEngine` pasando al 100% (cálculo de daño, tipos, captura, EXP, evolución).
  - Un jugador puede caminar en la Ruta 1, activar un encuentro salvaje, capturar un Patrat/Lillipup, abrir el menú del Equipo, curarlo con una Poción y evolucionarlo al subir de nivel.

---

### Fase 4 — Intérprete de Scripts, Historia y Audio `SDAT`

- **Objetivo:** Hacer jugable la historia real de la ROM (diálogos, entrenadores, gimnasios, eventos) acompañada de la banda sonora y gritos auténticos sintetizados desde `SDAT`.
- **Entregables técnicos concretos:**
  1. **Script VM Asíncrona (Tier 1 — ~40 opcodes):** ejecución de bytecode de eventos de la ROM con soporte de `Message` (integrando `{CMD:...}` de `gen5_text.py`), `ApplyMovement`, `YesNo`, `Warp`, `CheckFlag`/`SetFlag`, `TrainerBattle`, `GiveItem`, `HealParty`.
  2. **Combates contra Entrenadores y Gimnasios:** detección por línea de visión (`sightRange`), icono `!`, carga de equipos desde `trainers.py`, entrega de medallas y flags de progreso.
  3. **Motor de Audio `SDAT` (`AudioWorklet`):** parser de `wb_sound_data.sdat` (`SSEQ` + `SBNK` + `SWAR` con decodificador `IMA-ADPCM`), mezclador SPU de 16 canales en tiempo real, reproducción de BGM por zona, gritos de Pokémon y capas dinámicas de Gen 5 (PS bajos, NPCs músicos).
  4. **Sistema de Guardado Unificado:** persistencia automática y manual en `IndexedDB` (JSON) + importador/exportador inicial de `.sav` de 512 KB.
- **Tecnologías / Módulos clave:** `ScriptVM.ts`, `OpcodeTableGen5.ts`, `DialogueBox.ts`, `SdatParser.ts`, `NdsSpuWorklet.ts`, `SaveManager.ts`.
- **Riesgos y mitigaciones:**
  - *Riesgo:* Scripts de historia que invoquen un opcode raro (Tier 2) y bloqueen la progresión.
  - *Mitigación:* Tabla completa de tamaños de argumentos de opcodes Gen 5 para saltar opcodes no críticos de forma segura + herramienta de inspección en vivo del estado de flags/vars en el panel de desarrollador.
- **Criterios de Verificación (*Definition of Done*):**
  - Se puede iniciar partida en Pueblo Arcilla, recibir el Pokémon inicial mediante el script real de la ROM, hablar con NPCs, derrotar entrenadores de la Ruta 1 y llegar al primer Gimnasio con música `SDAT` y gritos funcionando sin cortes.
  - Guardar, recargar la página y continuar exactamente en el mismo punto con equipo, inventario y flags intactos.

---

### Fase 5 — Compatibilidad Universal NDS (Gen 4 + BW2) y Puente Multi-ROM

- **Objetivo:** Generalizar el motor para cargar cualquier título principal de Pokémon NDS (BW1, BW2, DPPt, HGSS) y permitir viajar entre regiones con el mismo equipo.
- **Entregables técnicos concretos:**
  1. **Perfiles de ROM (`RomProfile`):** tablas de rutas NARC, formatos de texto, variantes de `sec 1`/`sec 2` y tablas de opcodes para:
     - **Pokémon Blanco 2 / Negro 2 (`IREO` / `IRDO`)**
     - **Pokémon Platino / Diamante / Perla (`CPUE` / `ADAE` / `APAE`)**
     - **Pokémon HeartGold / SoulSilver (`IPKE` / `IPGE`)**
  2. **Adaptador de Gráficos Gen 4:** soporte de la estructura de terrenos/edificios `NSBMD` y matrices `30×30` de Sinnoh y Johto/Kanto.
  3. **Cuevas Portal (*Cross-ROM Link*):** sistema configurable de warps inter-ROM que guarda el estado del mundo origen, carga el `RomProfile` de destino y transfiere el equipo, bolsa y cajas en formato canónico sin perder datos.
- **Tecnologías / Módulos clave:** `RomProfileRegistry.ts`, `Gen4MapAdapter.ts`, `Gen4ScriptOpcodes.ts`, `CrossRomPortalManager.ts`.
- **Riesgos y mitigaciones:**
  - *Riesgo:* Diferencias de formato en textos comprimidos de Gen 4 (Huffman/tabla de caracteres distinta a Gen 5) y estructura de matrices.
  - *Mitigación:* Aislar todas las diferencias detrás de interfaces estrictas (`ITextDecoder`, `IMapLoader`, `IScriptDecoder`) probadas con una ROM de referencia de cada generación.
- **Criterios de Verificación (*Definition of Done*):**
  - El mismo motor carga y permite explorar Teselia (BW1/BW2), Sinnoh (Platino) y Johto (HGSS) seleccionando únicamente el archivo `.nds`.
  - El jugador cruza una Cueva Portal desde Teselia hacia Johto conservando su equipo y pudiendo combatir con él en la región destino.

---

### Fase 6 — Pulido HD, Live Editor Bridge y Empaquetado

- **Objetivo:** Elevar el proyecto a calidad de producto final: edición en vivo conectada a `Menu/`, packs de texturas HD, mando y ejecución 100% cliente opcional.
- **Entregables técnicos concretos:**
  1. **Live Editor Bridge (WebSocket):** conectar el editor web existente en `Menu/` con el motor 3D en ejecución; editar un stat de Pokémon, un diálogo, una textura o una colisión en `Menu/` actualiza el juego al instante sin reiniciar.
  2. **Soporte de Packs de Texturas HD (`overrides/<rom_code>/`):** carga automática de texturas 4×/8×, mapas de normales y mapas emisivos nocturnos.
  3. **Soporte Completo de Mando (Gamepad API):** mapeo nativo de Xbox/PlayStation/Switch Pro (stick izquierdo movimiento, stick derecho cámara libre, gatillos correr/menú) + interfaz responsiva.
  4. **Opción 100% Cliente (Rust/WASM):** compilar el núcleo de lectura (`nds_rom`, `narc`, `lz11`, `bmd0`, `btx0`, `sdat`) a WebAssembly para que el usuario pueda arrastrar su `.nds` directamente al navegador sin levantar ningún servidor Python local.
  5. **Empaquetado de Escritorio Opcional (Tauri / Electron):** ejecutable ligero para Windows/macOS/Linux con acceso directo a la carpeta de ROMs y `overrides/`.
- **Tecnologías / Módulos clave:** `LiveSyncBridge.ts`, `TextureOverrideLoader.ts`, `GamepadController.ts`, crate `pokemon-nds-wasm` (Rust).
- **Riesgos y mitigaciones:**
  - *Riesgo:* Duplicación de lógica entre Python (`Menu/core/`) y TypeScript/WASM.
  - *Mitigación:* Mantener los parsers de `Menu/core/` como referencia dorada (*golden tests*) generando *snapshots* JSON contra los que se valida el port a WASM.
- **Criterios de Verificación (*Definition of Done*):**
  - Arrastrar una ROM `.nds` en modo WASM (sin backend Python) arranca el juego completo a 60 FPS con audio `SDAT` y guardado local.
  - Editar un diálogo o un Pokémon en `Menu/` se refleja en menos de 1 segundo dentro de la partida activa.

---

## 3. Siguiente Paso Inmediato Recomendado

Para arrancar **Fase 1** con máximo impacto visual y sin sobre-ingeniería, el primer hito concreto y acotado (*Vertical Slice* de 2–4 días) es:

> **Hito 1.0 — "Caminar por Pueblo Arcilla y Ruta 1 en 3D con Edificios Reales"**

1. **Backend mínimo en `Menu/` (1 endpoint nuevo):**
   - Añadir en `Menu/core/maps.py` y `Menu/server.py` la lectura del NARC de modelos de edificios exteriores (`a/2/2/5`) para exponer `GET /api/building/<model_id>` (geometría `BMD0` + texturas) junto a los placements `sec 2` que `maps.py` ya devuelve.
2. **Prototipo mínimo del Motor (`Engine/` con Vite + TypeScript + Three.js):**
   - Cargar inicialmente una ventana `3×3` centrada en **Pueblo Arcilla** (Matriz 0) posicionando cada chunk en `(cx * 512, 0, cz * 512)`.
   - Instanciar los edificios de `sec 2` de esos 9 chunks sobre el terreno.
   - Colocar un sprite billboard del jugador controlado con `WASD` que respete la matriz de colisiones `32×32` de `sec 1` y mueva la ventana `3×3` al cruzar hacia la **Ruta 1**.
3. **Validación inmediata:**
   - Comprobar en pantalla que el suelo, las casas, los árboles y las colisiones encajan al píxel antes de añadir sombras dinámicas, animaciones o combate.

Con ese único primer paso funcionando, el proyecto pasa de ser un visor/editor estático a un **mundo abierto 3D vivo y navegable** sobre el que cada fase posterior encajará de forma limpia y modular.
