# 02 — Compatibilidad Universal NDS (Gen 4 & Gen 5) y Puente Cross-ROM

> **Proyecto:** PokéForge Web Engine  
> **Ámbito:** Sistema de perfiles declarativos para soportar cualquier juego de Pokémon de Nintendo DS (DPPt, HGSS, BW1, BW2 en todas las regiones) y arquitectura técnica de Portales Cross-ROM con guardado unificado.

---

## 1. Estrategia de Compatibilidad Universal

Los 9 títulos principales de Pokémon para Nintendo DS comparten el mismo ecosistema de hardware (NitroFS, `NARC`, `BMD0`/`BTX0` de Nitro3D y `SDAT` de NitroSound), pero presentan diferencias estructurales importantes entre **Generación 4** (Diamante, Perla, Platino, HeartGold, SoulSilver) y **Generación 5** (Negro, Blanco, Negro 2, Blanco 2), así como variaciones de offsets entre regiones (EUR, USA, JPN).

Para evitar un código plagado de `if game == "BW1": ... elif game == "PT": ...`, PokéForge introduce un **Motor de Auto-Detección + Perfiles Declarativos (`RomProfile`)**.

### 1.1 Motor de Auto-Detección de ROM

Al abrir cualquier `.nds`, `nds_rom.py` lee la cabecera NDS (primeros `0x200` bytes) y la firma del binario `ARM9`:

1. **`game_code` (offset `0x0C`, 4 bytes ASCII):**
   - Bytes 0–2 identifican el título base:
     - `ADA` / `APA` → Diamond / Pearl
     - `CPU` → Platinum
     - `IPK` / `IPG` → HeartGold / SoulSilver
     - `IRB` / `IRA` → Black / White (BW1)
     - `IRE` / `IRD` → Black 2 / White 2 (BW2)
   - Byte 3 identifica la región/idioma: `E` (USA), `J` (JPN), `S` (ESP), `F` (FRA), `D` (GER), `I` (ITA), `O` / `P` (EUR Multi / UK), `K` (KOR).
2. **`rom_version` (offset `0x1E`, 1 byte):** Distingue revisiones (Rev 0 vs Rev 1) que ocasionalmente desplazan tablas en `ARM9`.
3. **Detección de ROM Hacks:** Si el SHA-256 no coincide con una ROM limpia conocida, el motor usa el `game_code` como base y aplica **validación heurística** (comprobación de *magic bytes* `BMD0`, `BTX0`, `NARC`, tamaño de entradas de `a/0/1/2` o búsqueda de firmas en `ARM9`) para adaptarse automáticamente a ROM hacks (ej. *Blaze Black*, *Renegade Platinum*, *Sacred Gold*) que hayan expandido tablas.

### 1.2 Esquema Declarativo `RomProfile`

Cada familia de juegos se describe mediante un perfil JSON/Python versionado en `Menu/core/profiles/`:

```json
{
  "profileId": "gen5_bw1",
  "generation": 5,
  "family": "BW1",
  "matchGameCodes": ["IRB*", "IRA*"],
  "nitrofsStyle": "numeric",
  "paths": {
    "mapChunks": "a/0/0/8",
    "mapMatrices": "a/0/0/9",
    "mapHeaders": "a/0/1/2",
    "mapTextures": "a/0/1/4",
    "buildingModels": "a/2/2/5",
    "scripts": "a/0/5/6",
    "textStory": "a/0/0/3",
    "textSystem": "a/0/0/2",
    "pokemonPersonal": "a/0/1/6",
    "moves": "a/0/2/1",
    "trainersData": "a/0/9/1",
    "trainersParty": "a/0/9/2",
    "pokemonSprites": "a/0/0/4",
    "encounters": "a/1/2/6",
    "sdat": "sound/gs_sound_data.sdat"
  },
  "codecs": {
    "text": "gen5_utf16_xor_9bit",
    "mapChunk": "gen5_chunk_v1",
    "mapHeaderSource": "narc_48byte",
    "spriteFormat": "gen5_skeletal_and_static",
    "scriptDialect": "gen5_bw1_opcodes"
  }
}
```

> **Nota sobre rutas en BW1 vs BW2:** En BW2 (`IRE*`/`IRD*`), Game Freak renumeró varios NARCs (por ejemplo, `a/0/0/8` sigue siendo chunks, pero textos, entrenadores, edificios y scripts cambian de índice `a/x/x/x`, y los Map Headers crecen o alteran campos para nuevas funciones como *Memory Link* y *Hidden Grottoes*). Basta con declarar un perfil `gen5_bw2.json` sin tocar el motor 3D.

---

## 2. Tabla Técnica Comparativa: Generación 4 vs Generación 5

Esta matriz resume las diferencias exactas de bajo nivel que la Capa 2 (IR) abstrae para unificar todos los títulos NDS:

| Subsistema | Generación 4 (DPPt `ADA`/`APA`/`CPU`, HGSS `IPK`/`IPG`) | Generación 5 (BW1 `IRB`/`IRA`, BW2 `IRE`/`IRD`) | Estrategia de Unificación en IR |
| :--- | :--- | :--- | :--- |
| **Estructura NitroFS** | Rutas **con nombre legible**, ej. `fielddata/land_data/land_data.narc`, `fielddata/mapmatrix/map_matrix.narc`. | Rutas **numéricas ofuscadas** `a/0/0/8`, `a/0/0/9`, `a/0/1/2` (árbol de directorios 0–9). | `RomProfile.paths` mapea claves lógicas (`mapChunks`, `mapMatrices`) a rutas físicas. |
| **Chunks de Mapa 3D** | Contenedor propio por celda: cabecera con 4 secciones (`MOV` permisos 32×32, `BGS` edificios, `NSBMD` modelo 3D, `BDHC` placas de altura/colisión de terreno). En HGSS se añade `BDHC` v2 con pendientes suaves. | Contenedor con *magic* `WB`/`GC`/`NG`/`RD` en `a/0/0/8`: `sec 0` = `BMD0` 3D, `sec 1` = permisos 32×32 (4–8 bytes/tile), `sec 2` = lista de edificios (`BuildingPlacement`), `sec 3` = datos extra/luces. | Todo se normaliza a `MapChunkIR` (`terrainMeshRef`, `permissions: Uint32Array(1024)`, `heightField`, `buildings[]`). |
| **Matrices de Mapa** | `fielddata/mapmatrix/map_matrix.narc`. Matriz de chunks con capas opcionales de cabeceras y alturas. | `a/0/0/9` (255 matrices en BW1, Matrix 0 = 29×27). Estructura de cabecera + tabla de IDs `uint16` + tabla opcional de headers. | `WorldMatrixIR` uniforme con grilla `(gx, gy) -> { chunkId, headerId }`. |
| **Map Headers (Metadatos de Zona)** | **Incrustados dentro de `ARM9.bin`** (tabla de registros de 24 bytes por mapa, offset dependiente de versión/región, a menudo en `arm9` comprimido BLZ). | **NARC dedicado** (`a/0/1/2` en BW1: 427 entradas de 48 bytes cada una). | `MapHeaderAdapter`: lee de `ARM9` (descomprimiendo BLZ si aplica) en Gen 4 o de NARC en Gen 5 → `MapHeaderIR`. |
| **Modelos 3D (`BMD0`) y Texturas (`BTX0`)** | Estándar **Nintendo Nitro3D** (`BMD0`/`MDL0`/`SBC`/GX Display List y `BTX0` formatos 1–7). | **Exactamente el mismo estándar Nitro3D** (`BMD0`/`BTX0`). Nuestro `bmd0.py` y `btx0.py` ya cubren la base común de los 9 juegos. | Un único decodificador Nitro3D compartido para todas las ROMs NDS. |
| **Animaciones 3D** | `BTA0` (UV/SRT), `BTP0` (cambio de textura/paleta), `BCA0` (huesos/malla), `BMA0` (color de material). | Mismos formatos `BTA0`/`BTP0`/`BCA0`/`BMA0`, con mayor uso de `BCA0` en puentes, norias y edificios dinámicos. | Decodificador Nitro3D único → pistas de animación en `Mesh3DIR.animations`. |
| **Edificios 3D (Buildings)** | NARC de modelos `NSBMD` de edificios + tabla `BGS` dentro del chunk con posición fija `fx32` (1.19.12), rotación y escala. | NARC de edificios (`a/2/2/5` en BW1) + `sec 2` del chunk con ID, posición, rotación y animación de puerta. | `BuildingPlacementIR` + instanciación en GPU (`InstancedMesh`) por `buildingId`. |
| **Codificación de Textos** | **Charmap propietario** (no Unicode) + cifrado XOR con PRNG LCG (`key = (key * 0x493D + 0x91BD3)` / variante por entrada). | **UTF-16LE estándar** + PRNG XOR con rotación de 3 bits + compresión de cadenas `0xF100` (empaquetado de 9 bits) + códigos `{CMD:...}`. | `TextCodec` enchufable por perfil → siempre entrega UTF-8 limpio con tokens normalizados `{PLAYER}`, `{VAR:0}`, `{WAIT}`. |
| **Sprites de Pokémon** | Estáticos **80×80 px** (2 frames de animación al entrar en combate) en `NCGR` + `NCLR` (paleta normal y shiny). | **Esqueléticos multiparte** (`NCER`/`NANR`/`NMCR`/`NMAR` + partes `NCGR`) animados a 60 FPS + fallback estático **96×96 px**. | `SpriteRenderer` soporta modo estático (Gen 4 / fallback Gen 5) y modo rig 2D animado (Gen 5) en un mismo componente. |
| **Scripts y Level Scripts** | Bytecode propio Gen 4 (DPPt y HGSS difieren ligeramente en opcodes de cámara, Pokémon acompañante y variables `0x4000`/`0x8000`). | Bytecode Gen 5 (BW1 y BW2 amplían opcodes de cámaras 3D, estaciones del año y eventos *Entralink*). | Compilador/traductor a `ScriptIR` con tabla de opcodes por perfil (`gen4_dppt`, `gen4_hgss`, `gen5_bw1`, `gen5_bw2`). |
| **Audio (`SDAT`)** | Formato unificado **Nintendo NitroSound `SDAT`** (`SSEQ` secuencias, `SBNK` instrumentos, `SWAR` ondas ADPCM/PCM, `STRM` streams). | **Exactamente el mismo formato `SDAT`** (añadiendo más pistas dinámicas por instrumento/percusión al caminar o en HP bajo). | Un único motor WebAudio `SDAT` sirve para los 9 juegos sin cambios. |

### 2.1 Detalles Críticos de Gen 4 a tener en cuenta
- **Compresión BLZ en `ARM9`:** En DPPt/HGSS, `arm9.bin` suele venir comprimido con *Backward LZ* (`BLZ`). Antes de leer la tabla de `Map Headers`, el adaptador Gen 4 debe detectar la firma BLZ al final del binario y descomprimirlo en memoria.
- **Placas de Altura `BDHC` (Gen 4):** A diferencia de Gen 5 (donde la altura del jugador suele derivarse de la malla o atributos del tile), Gen 4 almacena planos inclinados y alturas exactas en la sección `BDHC` del chunk. Convertir `BDHC` a un `heightField` flotante en `MapChunkIR` permite que puentes, escaleras y desniveles de Sinnoh y Johto funcionen con precisión milimétrica.
- **Pokémon Acompañante (HGSS):** HeartGold y SoulSilver incluyen sprites *overworld* para las 493 especies siguiendo al jugador. Nuestro motor puede generalizar esta mecánica como característica opcional **en cualquier ROM** (¡incluso llevando a tu Pokémon acompañante por Teselia en BW1/BW2!).

---

## 3. Arquitectura Multi-ROM Bridge (Portales Cross-ROM / "Cuevas Portal")

Una de las capacidades más ambiciosas de **PokéForge Web Engine** es permitir que el jugador **cruce físicamente de una ROM a otra dentro de la misma partida** (por ejemplo, entrar en una cueva especial en **Pokémon Blanco 1** y salir en **Pokémon Blanco 2**, o viajar en barco desde Ciudad Porcelana hasta Ciudad Trigal en **HeartGold**).

### 3.1 Flujo de Transición de un Portal Cross-ROM

```mermaid
sequenceDiagram
    participant Player as Jugador (Runtime 3D)
    participant Engine as Gameplay VM
    participant Save as UnifiedSaveState
    participant Loader as Multi-ROM Manager
    participant GPU as Renderer Three.js

    Player->>Engine: Pisa tile de Warp con CrossRomPortal
    Engine->>Save: Guardar flags y estado de ROM origen (BW1)
    Engine->>GPU: Iniciar transición visual (fade / vórtice 3D)
    Engine->>Loader: Solicitar carga de ROM destino (BW2) + Matrix/Chunk
    Loader->>Loader: Verificar caché OPFS y cargar RomProfile (BW2)
    Loader-->>GPU: Enviar PFM1 Chunks 3x3 + Texturas + Audio SDAT (BW2)
    Engine->>Save: Aplicar contexto de ROM destino (flags BW2, medallas BW2)
    Engine->>Engine: Aplicar LevelScalingPolicy al equipo o entrenadores
    GPU-->>Player: Fade-in en mapa destino (BW2) con el mismo equipo Pokémon
```

### 3.2 Esquema `CrossRomPortal`

Los portales se definen en un archivo de configuración del proyecto (`portals.json`) editable visualmente desde `Menu/`:

```typescript
export interface PortalEndpoint {
  romId: string;        // Identificador lógico o SHA-256 corto, ej. "bw1_es", "bw2_es", "hgss_es"
  matrixId: number;     // Ej. 0 (Overworld)
  chunkId: number;      // Chunk específico o calculado desde (gx, gy)
  tileX: number;        // Coordenada local 0..31 dentro del chunk
  tileY: number;        // Coordenada local 0..31 dentro del chunk
  facing: 'N' | 'S' | 'E' | 'W';
}

export interface LevelScalingPolicy {
  mode: 'none' | 'scale_world_to_party' | 'cap_party_to_badges' | 'postgame_sync';
  minWorldLevel?: number;
  maxWorldLevel?: number;
  badgeLevelCaps?: number[]; // Ej. [14, 20, 25, 30, 35, 42, 48, 55, 65]
  scaleWildEncounters: boolean;
  scaleTrainers: boolean;
}

export interface CrossRomPortal {
  portalId: string;
  label: string;              // Ej. "Cueva Temporal: Teselia (BW1) <-> Teselia +2 años (BW2)"
  bidirectional: boolean;
  from: PortalEndpoint;
  to: PortalEndpoint;
  transition: 'fade_black' | 'fade_white' | 'cave_warp' | 'dimensional_rift' | 'ferry_cutscene';
  requirements?: {
    minBadgesInOrigin?: number;
    requiredFlags?: string[]; // Ej. ["bw1:DEFEATED_N_AND_GHETSIS"]
    requiredKeyItem?: string;
  };
  levelScaling: LevelScalingPolicy;
}
```

### 3.3 Diseño de `UnifiedSaveState` (Guardado Unificado Multi-ROM)

Para que el jugador conserve su identidad, equipo y progreso sin corromper las banderas de historia (*story flags*) de cada juego, el guardado se divide en **Estado Global Compartido** y **Estado con Espacio de Nombres por ROM (*Namespaced*)**:

```typescript
export interface UnifiedPokemon {
  uid: string;                 // UUID único del ejemplar
  speciesId: number;           // ID Pokédex Nacional (1..649+)
  formId: number;
  nickname: string;
  originRomId: string;         // ROM donde fue capturado ("IRBO", "IPKS"...)
  originGen: 4 | 5;
  level: number;
  exp: number;
  nature: number;
  abilitySlot: 0 | 1 | 2;
  abilityId: number;
  heldItemId: number;          // ID de objeto normalizado (ItemIR)
  ivs: [number, number, number, number, number, number];
  evs: [number, number, number, number, number, number];
  moves: Array<{ moveId: number; pp: number; ppUps: number }>;
  isShiny: boolean;
  friendship: number;
  pokeballId: number;
  metLocation: { romId: string; zoneName: string; level: number; dateIso: string };
}

export interface UnifiedSaveState {
  schemaVersion: 1;
  player: {
    name: string;
    gender: 'M' | 'F';
    trainerId: number;
    secretId: number;
    money: number;
    playTimeSeconds: number;
    activeLocation: PortalEndpoint;
  };
  // --- Compartido entre todas las ROMs ---
  shared: {
    party: UnifiedPokemon[];               // Hasta 6 Pokémon activos
    pcBoxes: UnifiedPokemon[][];           // 32 cajas x 30 slots
    pokedexSeen: number[];                 // IDs Nacionales
    pokedexCaught: number[];
    bag: {
      items: Record<number, number>;       // Pociones, piedras, objetos equipables (ItemIR)
      medicine: Record<number, number>;
      pokeballs: Record<number, number>;
      tmsHms: number[];                    // MTs/MOs unificadas
      berries: Record<number, number>;
    };
  };
  // --- Aislado por ROM para evitar colisiones de historia ---
  perRom: Record<string, {
    romId: string;
    badges: number;                        // Bitmask de medallas de esa región
    storyFlags: Record<number, boolean>;   // Flags nativas de los scripts de esa ROM
    storyVars: Record<number, number>;     // Variables nativas (0x4000..0x4FFF)
    keyItems: Record<number, number>;      // Objetos clave exclusivos de esa historia
    defeatedTrainers: number[];            // IDs de entrenadores vencidos
    pickedOverworldItems: number[];        // Poké Balls recogidas del suelo
    visitedFlySpots: number[];             // Puntos de Vuelo desbloqueados en esa región
  }>;
}
```

#### Resolución de Compatibilidad Gen 4 ↔ Gen 5 en el Equipo
- **Especies de Gen 5 viajando a Gen 4 (ej. Snivy en HeartGold):** Como el motor de combate y renderizado usa la **Capa 2 (IR)** y no las tablas limitadas de la ROM destino, el motor carga los datos de `SpeciesIR` y sprites desde la ROM de origen (o un *Registry* combinado de todas las ROMs montadas). Un Pokémon de Teselia puede combatir perfectamente en Sinnoh o Johto con sus sprites y movimientos intactos.
- **Movimientos y Habilidades:** Se unifican mediante IDs canónicos (superset de Gen 5, que ya incluye todos los movimientos y habilidades de Gen 4 con los mismos IDs del 1 al 467).
- **Objetos Clave (Key Items):** Viven dentro de `perRom[romId].keyItems` para que la Bicicleta o las llaves de gimnasio de una región no sobrescriban los eventos de otra.

### 3.4 Estrategias de Balanceo y Escalado de Nivel (Cross-ROM)

Cuando un jugador termina la Liga Pokémon de **Blanco 1** (equipo al nivel 55–65) y cruza un portal hacia **Blanco 2** o **HeartGold**, el contenido inicial (niveles 2–15) perdería todo reto si no existe una política de balanceo. El motor soporta 4 modos configurables por portal o por partida:

1. **`scale_world_to_party` (Recomendado para viajes post-game):**
   - Calcula el nivel medio efectivo del equipo (`avgPartyLvl`, ignorando huevos o Pokémon de nivel muy bajo para evitar *exploits*).
   - Escala dinámicamente los encuentros salvajes y los equipos de entrenadores de la región destino: `scaledLvl = clamp(baseLvl + offset, avgPartyLvl - 4, avgPartyLvl + 3)`.
   - **Evolución automática de entrenadores:** Si un entrenador escalado supera el nivel de evolución de su Pokémon (según `SpeciesIR.evolutions`), el motor promociona automáticamente su especie (ej. Patrat Nv. 5 → Watchog Nv. 58) y actualiza sus 4 últimos movimientos aprendibles por nivel para que el combate sea legítimamente desafiante.
2. **`cap_party_to_badges` (Modo "Nueva Región / Nivel Sincronizado"):**
   - Al entrar en una región nueva sin medallas, los Pokémon que superen el límite de medallas (`badgeLevelCaps[badges]`) se sincronizan temporalmente a la baja (como en el *Battle Frontier* / *Flat Rules*) mientras permanezcan en esa región, o se guardan automáticamente en la Caja PC "Reserva Interdimensional" invitando al jugador a elegir un inicial de la nueva región.
3. **`postgame_sync` (Escalado por Medallas Globales):**
   - Escala el mundo en función del total de medallas acumuladas entre todas las ROMs (8 → 16 → 24 medallas), elevando la curva de dificultad progresivamente hasta nivel 90–100.
4. **`none` (Modo Libre / Sandbox):**
   - Conserva los niveles originales exactos de la ROM destino sin alteraciones.
