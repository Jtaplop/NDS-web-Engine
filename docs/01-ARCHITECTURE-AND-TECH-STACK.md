# 01 — Arquitectura por Capas y Stack Tecnológico

> **Proyecto:** PokéForge Web Engine  
> **Ámbito:** Diseño de arquitectura software, Representación Intermedia (IR) universal, pipeline de assets, presupuesto de rendimiento y decisiones de stack tecnológico.

---

## 1. Principio Arquitectónico Fundamental

**PokéForge Web Engine NO es un emulador de CPU ARM9/ARM7 de Nintendo DS.**  
En lugar de interpretar instrucciones Thumb/ARM ciclo a ciclo sobre una pantalla de 256×192 píxeles, el motor trata el archivo `.nds` como un **paquete de datos y assets de solo lectura (o editable en vivo)**, extrayendo su geometría 3D (`BMD0`), texturas (`BTX0`), matrices de mapa, permisos de colisión, tablas de especies/movimientos/entrenadores, scripts de eventos y bancos de audio (`SDAT`) para ejecutarlos de forma nativa en un **motor 3D moderno WebGL2/WebGPU a pantalla completa, 60–144 FPS y resolución HD/4K**.

Esta separación garantiza tres propiedades clave:
1. **Aislamiento total de formato binario:** El motor 3D y el núcleo de gameplay nunca leen offsets de Gen 4 ni Gen 5 directamente; consumen exclusivamente una **Representación Intermedia (IR)** normalizada.
2. **Mejora visual sin romper la fidelidad mecánica:** Podemos sustituir el pipeline fijo de Nintendo DS por iluminación PBR/Toon direccional, sombras proyectadas, ciclo día/noche atmosférico, reflejos en agua y cámara libre/orbital, manteniendo intactas las colisiones 32×32, warps, encuentros y lógica de batalla.
3. **Integración bidireccional con el Editor (`Menu/`):** Cualquier cambio realizado en `Menu/` (texturas `BTX0`, permisos de terreno, textos, stats de Pokémon o colocación de edificios) puede recargarse en caliente (*hot-reload*) dentro del mundo 3D en ejecución sin reiniciar la partida.

---

## 2. Arquitectura por Capas

```mermaid
flowchart TB
    subgraph L1["Capa 1: Ingesta de ROM y Perfiles"]
        ROM["Archivo .nds (BW1 / BW2 / DPPt / HGSS)"]
        INGEST["Backend Python 3.12 (Menu/core) o Rust/WASM"]
        PROF["RomProfile Auto-Detector (GameCode + ARM9)"]
        ROM --> INGEST --> PROF
    end

    subgraph L2["Capa 2: Representación Intermedia Universal (IR)"]
        IR_WORLD["WorldMatrixIR / MapChunkIR / BuildingIR"]
        IR_GFX["Mesh3DIR / MaterialIR / TextureAtlasIR"]
        IR_DATA["SpeciesIR / MoveIR / TrainerIR / ScriptIR"]
        IR_AUDIO["AudioBankIR (SSEQ / SBNK / SWAR)"]
    end

    subgraph L3["Capa 3: Pipeline de Assets y Caché de Streaming"]
        WORKERS["Web Workers (Decodificación paralela)"]
        BIN["Buffers Binarios (Float32Array / Uint16Array / GLB)"]
        CACHE["OPFS + IndexedDB (Clave: SHA-256 ROM + Hash NARC)"]
        WORKERS --> BIN --> CACHE
    end

    subgraph L4["Capa 4: Runtime del Motor (60-144 FPS)"]
        R3D["Motor 3D WebGL2 / WebGPU"]
        GAME["Gameplay VM y Battle Core"]
        AUDIO["Sintetizador WebAudio SDAT (AudioWorklet)"]
        SAVE["UnifiedSaveState (Cross-ROM)"]
    end

    subgraph L5["Capa 5: Interfaz y Live Editor Bridge"]
        HUD["HUD Reactivo (Liquid Glass UI)"]
        BRIDGE["WebSocket / BroadcastChannel Hot-Reload"]
        EDITOR["PokéForge Studio (Menu/web)"]
        EDITOR <--> BRIDGE
    end

    L1 --> L2
    L2 --> L3
    L3 --> R3D
    L3 --> GAME
    L3 --> AUDIO
    GAME <--> SAVE
    R3D <--> GAME
    BRIDGE --> R3D
    BRIDGE --> GAME
    GAME --> HUD
```

### 2.1 Capa 1: Ingesta de ROM y Perfiles (`RomIngestionLayer`)
Responsable de abrir el contenedor NitroFS, resolver la tabla `FNT`/`FAT`, descomprimir `LZ10`/`LZ11`, desempaquetar archivos `NARC` y seleccionar el `RomProfile` correspondiente.
- **Modo A — Backend Local Python (Implementación inmediata):** Reutiliza al 100 % los módulos ya verificados en `Menu/core/` (`nds_rom.py`, `narc.py`, `lz11.py`, `bmd0.py`, `btx0.py`, `maps.py`, `gen5_text.py`, `pokemon.py`, `moves.py`, `trainers.py`, `sprites.py`). Expone endpoints HTTP binarios (`/api/v2/ir/...`) y WebSocket (`/ws/live-sync`) desde `server.py`.
- **Modo B — 100 % Cliente en Navegador (Evolución futura sin instalación):** El usuario arrastra su `.nds` al navegador; un módulo **Rust compilado a WebAssembly (`wasm-bindgen`)** parsea NitroFS/NARC/BMD0/BTX0 dentro de un Web Worker y almacena la ROM en **OPFS (Origin Private File System)** para acceso aleatorio `FileSystemSyncAccessHandle` a velocidad casi nativa sin saturar la RAM.

### 2.2 Capa 2: Representación Intermedia Universal (IR)
Es el contrato arquitectónico que desacopla el binario de Nintendo DS del motor de juego. Ningún shader, controlador de cámara, máquina de scripts ni motor de combate puede depender de offsets específicos de `a/0/0/8` o `ARM9`.

A continuación se definen los esquemas canónicos (TypeScript / Binary-backed):

```typescript
// --- Mundo y Geometría ---
export interface WorldMatrixIR {
  romId: string;                 // Ej. "IRBO" (Black EUR/USA) o "IREO" (Black 2)
  matrixId: number;              // Ej. 0 (Overworld Unova 29x27)
  width: number;
  height: number;
  hasHeaders: boolean;
  hasHeights: boolean;
  cells: Array<{
    gx: number;
    gy: number;
    chunkId: number;             // 0xFFFF = vacío
    headerId: number | null;
    zoneName: string;
    musicId: number;
  }>;
}

export interface MapChunkIR {
  chunkId: number;
  romId: string;
  magic: 'WB' | 'GC' | 'NG' | 'RD' | 'GEN4_MAP';
  bounds: { min: [number, number, number]; max: [number, number, number] };
  terrainMeshRef: string;        // Clave al buffer binario Mesh3DIR
  permissions: Uint32Array;      // 32x32 (1024 tiles) codificado: colisión, tipo suelo, altura, surf, hierba
  heightField?: Float32Array;    // Opcional: alturas continuas (BDHC en Gen 4 o proyección de polígonos en Gen 5)
  buildings: BuildingPlacementIR[];
  warps: WarpIR[];
  npcs: NpcPlacementIR[];
  triggers: TriggerBoxIR[];
}

export interface BuildingPlacementIR {
  buildingId: number;
  meshRef: string;
  position: [number, number, number]; // Coordenadas mundo en unidades tile
  rotation: [number, number, number]; // Euler XYZ en radianes
  scale: [number, number, number];
  doorWarpId?: number;
}

export interface Mesh3DIR {
  meshId: string;
  positions: Float32Array;       // Interleaved o SoA: x, y, z
  normals: Float32Array;         // nx, ny, nz
  uvs: Float32Array;             // u, v normalizados
  colors: Uint8Array;            // r, g, b, a (vertex colors del GX Display List)
  indices: Uint32Array;
  submeshes: Array<{
    materialId: string;
    indexOffset: number;
    indexCount: number;
  }>;
  animations?: {
    bta0?: UVScrollAnimIR[];     // Agua, cascadas, cintas transportadoras
    btp0?: TextureSwapAnimIR[];  // Flores, pantallas, luces parpadeantes
    bca0?: SkeletalAnimIR[];     // Puertas, molinos, puentes levadizos
  };
}

// --- Gameplay, Datos y Scripts ---
export interface SpeciesIR {
  nationalId: number;
  formId: number;
  name: string;
  types: [number, number];
  baseStats: { hp: number; atk: number; def: number; spa: number; spd: number; spe: number };
  abilities: [number, number, number]; // Normal 1, Normal 2, Oculta
  learnset: Array<{ level: number; moveId: number }>;
  spriteRef: { front: string; back: string; icon: string; animatedRig?: string };
}

export interface MoveIR {
  moveId: number;
  name: string;
  type: number;
  category: 'physical' | 'special' | 'status';
  power: number;
  accuracy: number;
  pp: number;
  priority: number;
  effectCode: number;
  flags: number;
}

export interface TrainerIR {
  trainerId: number;
  trainerClass: number;
  name: string;
  aiFlags: number;
  battleType: 'single' | 'double' | 'triple' | 'rotation';
  items: number[];
  party: Array<{
    speciesId: number;
    formId: number;
    level: number;
    heldItem?: number;
    moves?: number[];
    ivScale: number;
  }>;
}

export interface ScriptIR {
  scriptContainerId: number;
  romGen: 4 | 5;
  entryPoints: Record<number, number>; // scriptId -> offset de instrucción IR
  instructions: Array<{
    op: string;                        // Opcode normalizado (MSG_SHOW, LOCK_ALL, APPLY_MOVEMENT, START_BATTLE...)
    args: Array<number | string>;
  }>;
  textBankId: number;
}

export interface AudioBankIR {
  sseqId: number;
  bankId: number;
  waveArchiveIds: number[];
  loopStartTick?: number;
  tempoBpm: number;
  binaryPayloadRef: string;            // Referencia a buffer binario SSEQ/SBNK/SWAR
}
```

### 2.3 Capa 3: Pipeline de Assets y Caché de Streaming
El mayor cuello de botella en un visor 3D web basado en JSON es la serialización/deserialización de vértices y la decodificación de imágenes PNG en el hilo principal.

Para eliminar pausas (*frame drops*) al caminar entre chunks:
1. **Transporte Binario Puro (`PFM1` — PokéForge Mesh v1):** En lugar de enviar arrays JSON de floats como hace el prototipo actual, el servidor (o Worker WASM) entrega un único `ArrayBuffer` alineado a 4 bytes:
   - Cabecera fija de 32 bytes (`magic="PFM1"`, `vertexCount`, `indexCount`, `submeshCount`, `flags`).
   - Secciones contiguas listas para hacer `new Float32Array(buf, offset, len)` con **cero copias** (*zero-copy transfer* desde el Web Worker con `postMessage(buf, [buf])`).
   - Resultado: carga **8x–15x más rápida** y **70 % menos presión en el Garbage Collector** frente a JSON.
2. **Texture Atlasing y KTX2/RGBA8 en GPU:** Las texturas `BTX0` de Nintendo DS son diminutas (8×8 hasta 128×128 px). Empaquetar las texturas de un chunk (o de un `BTX0` completo) en un **Texture Atlas de 1024×1024 o 2048×2048** (o `TEXTURE_2D_ARRAY` en WebGL2) permite renderizar un chunk entero en 2–6 *draw calls* en lugar de 40–80.
3. **Caché Persistente en Disco (`OPFS` + `IndexedDB`):**
   - Clave de caché: `${romSha256.slice(0, 16)}:${narcPath}:${entryHash}:v${irSchemaVersion}`.
   - Los chunks procesados y los atlas compilados se guardan en OPFS. Al volver a visitar una ruta o reiniciar el navegador, la carga del chunk tarda **< 5 ms**.
   - Si el usuario edita un chunk o textura en `Menu/`, el servidor emite un evento de invalidación con el nuevo `entryHash`, purgando solo esa clave de caché.

### 2.4 Capa 4: Runtime del Motor (3D, Gameplay, Audio, Guardado)
- **3D Runtime:** Bucle `requestAnimationFrame` con *fixed timestep* (60 Hz) para física/movimiento/animaciones de tiles e interpolación suave para monitores de 120/144 Hz. Gestiona una ventana deslizante de **3×3 chunks activos** (y precarga especulativa en anillo 5×5 según el vector de velocidad del jugador).
- **Gameplay VM & Battle Core:** Máquina de estados determinista en TypeScript puro (sin dependencias del DOM ni de WebGL, permitiendo *unit testing* en Node/Vitest). Ejecuta movimiento por cuadrícula o analógico sobre el mapa de permisos 32×32, colisiones, encuentros salvajes, VM de scripts y motor de combates Gen 4/5.
- **WebAudio `SDAT` Synthesizer:** Procesador en hilo de audio dedicado (`AudioWorkletNode`) que reproduce secuencias MIDI-like `SSEQ`, instrumentos `SBNK` y muestras ADPCM/PCM `SWAR` con soporte de bucles sin saltos (*sample-accurate looping*) y crossfade entre rutas.
- **Unified Save System:** Estado de partida serializable en JSON/MessagePack persistido en `IndexedDB` y exportable como archivo `.pfsave`, con soporte nativo para múltiples ROMs conectadas.

### 2.5 Capa 5: Interfaz y Live Editor Bridge
- **HUD Desacoplado:** La interfaz de juego (cuadros de diálogo estilo NDS/HD, HUD de combate, menú del equipo, minimapa, selector de cámara) vive en una capa DOM/CSS **Apple Liquid Glass** sobre el `<canvas>`, sincronizada mediante un *store* reactivo de baja frecuencia (solo se actualiza cuando cambia un HP, diálogo o zona, jamás a 60 FPS por frame vacío).
- **Live Editor Bridge:** Canal `WebSocket` (o `BroadcastChannel` si ambos corren en el mismo origen) entre `Menu/web` (el editor) y el Motor 3D en ejecución:
  - `TEXTURE_PATCHED { btxId, texName, rgbaBuffer }` → actualiza la textura en GPU in-place (`gl.texSubImage2D`).
  - `CHUNK_PERMS_UPDATED { chunkId, permissions }` → actualiza colisiones en vivo.
  - `TELEPORT_PLAYER { matrixId, chunkId, x, y }` → teletransporta al personaje desde el editor de mapas al instante.
  - `TEXT_UPDATED { bankId, entryId, text }` → actualiza diálogos sin recargar la escena.

---

## 3. Recomendaciones de Stack Tecnológico

### 3.1 Lenguaje y Bundler
| Aspecto | Opción A: ES Modules sin build (MVP actual) | Opción B: TypeScript + Vite (Recomendada) |
| :--- | :--- | :--- |
| **Arranque** | Inmediato (0 dependencias npm) | ~2 min de configuración inicial |
| **Seguridad de tipos** | Ninguna (alto riesgo en esquemas IR, opcodes y fórmulas de combate) | Estricta (`strict: true`), contratos IR verificados en compilación |
| **Web Workers & WASM** | Configuración manual compleja | Soporte nativo (`new Worker(..., { type: 'module' })`, `vite-plugin-wasm`) |
| **Hot Module Replacement** | Recarga completa de página | HMR instantáneo en shaders GLSL/WGSL y UI |

**Recomendación:** Mantener `Menu/web/` sin build mientras se estabiliza el editor actual, pero construir el nuevo **PokéForge Web Engine** en un subdirectorio `Engine/` con **TypeScript 5 + Vite 6**. El bundle de producción generado (`dist/`) puede servirse directamente desde `Menu/server.py` sin requerir Node.js al usuario final.

### 3.2 Motor de Renderizado 3D: Comparativa
| Criterio | **Three.js (WebGL2 + WebGPURenderer)** *(Recomendado)* | **Babylon.js** | **Custom WebGL2** *(Extender `Map3DViewer`)* |
| :--- | :--- | :--- | :--- |
| **Control de shaders NDS** | Excelente: `ShaderMaterial` / `RawShaderMaterial` y TSL (Three Shading Language) para replicar alpha-test, vertex colors, UV scrolling y cel-shading | Muy bueno, aunque su pipeline de materiales estándar es más pesado y opinado | Total (100 % control de cada llamada GL) |
| **Sombras, Post-processing, PBR** | Listo de fábrica (CSM, SSAO, Bloom, Tone Mapping, Fog volumétrico) | Listo de fábrica, muy completo | Todo debe escribirse y depurarse a mano (semanas de trabajo) |
| **Rendimiento y Batching** | `InstancedMesh`, `BatchedMesh`, frustum culling automático | Excelente, pero bundle más grande (~1.5 MB min) | Máximo teórico si se optimiza al extremo |
| **Camino a WebGPU** | **Sí**, mediante `WebGPURenderer` oficial con fallback automático a WebGL2 | **Sí**, maduro en WebGPU | Requiere reescribir todo el backend en WGSL/WebGPU |
| **Tamaño del bundle** | ~160 KB gzipped (tree-shakeable) | ~450 KB+ gzipped | ~20 KB |

**Decisión recomendada:** **Three.js (`r170+`) sobre WebGL2 con arquitectura preparada para `WebGPURenderer`**.  
*Justificación:* Nuestro `Map3DViewer` actual en WebGL puro demostró que el parser `bmd0.py` es sólido y produce geometría exacta. Sin embargo, para llevar el motor a calidad comercial (sombras direccionales en cascada, iluminación día/noche, reflejos en agua, partículas de clima, modelos de personajes con billboard/skeleton, y post-procesado HDR), reimplementar un motor entero desde cero en WebGL2 consumiría meses en infraestructura genérica. Three.js con `ShaderMaterial` personalizado nos da lo mejor de ambos mundos: **fidelidad exacta a los quirks de Nintendo DS** (wrapping/mirroring de UV, `alphaTest`, vertex color modulation, billboard sprites) + **pipeline moderno de luces, sombras y post-procesado** desde el día 1.

### 3.3 Parsing Binario: Estrategia Híbrida Python → Rust/WASM
1. **Fase 1 y 2 (Hoy — Velocidad máxima de desarrollo):** Usar **Python 3.12** reutilizando directamente `Menu/core/`. Ya tenemos 100 % verificados `nds_rom.py`, `narc.py`, `lz11.py`, `bmd0.py` (649/649 chunks en BW1), `btx0.py` (282 archivos / 21.780 texturas), `maps.py`, `gen5_text.py`, `pokemon.py`, `moves.py`, `trainers.py` y `sprites.py`. Solo añadiremos un serializador binario rápido (`struct.pack` / `memoryview`) para servir `PFM1` e IR por HTTP local.
2. **Fase 3 (Opcional — Modo "Zero-Install" en Navegador):** Portar los parsers de lectura (NitroFS, NARC, LZ11, BMD0, BTX0, SDAT) a un crate **Rust (`pokeforge-nds-core`)** compilado a **WebAssembly (`wasm-bindgen`)**. Debido a que el motor frontend solo consume la **Capa 2 (IR)**, cambiar el proveedor de datos de `HttpPythonProvider` a `WasmLocalRomProvider` será transparente para todo el motor 3D y de gameplay.

### 3.4 UI y Gestión de Estado
- **Estado del Juego:** Store ligero y tipado (ej. **Zustand vanilla** o un patrón `EventTarget` + `Signal` propio de ~150 líneas) que expone *snapshots* inmutables a la UI.
- **Capa de HUD:** **Preact** (3 KB) o **Vanilla TypeScript + Web Components** con estilos CSS **Apple Liquid Glass** (reutilizando la estética de `Menu/web/`). Evitar React pesado dentro del bucle del juego para no introducir picos de reconciliación durante transiciones rápidas.

---

## 4. Presupuestos de Rendimiento (Performance Budgets)

Para garantizar fluidez incluso en portátiles con GPU integrada (Intel Iris Xe / Apple M1 / AMD Radeon integrada):

| Métrica | Presupuesto Objetivo (60 FPS) | Presupuesto Alto Refresco (144 FPS) | Estrategia de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **Tiempo de Frame (CPU + GPU)** | `< 16.6 ms` (CPU `< 6 ms`) | `< 6.9 ms` (CPU `< 3 ms`) | Fixed timestep desacoplado, cero asignaciones (`new Vector3`) dentro del render loop |
| **Draw Calls (Vecindario 3×3 chunks)** | `< 150 draw calls` | `< 100 draw calls` | Texture Atlasing por chunk + `BatchedMesh` / `InstancedMesh` para edificios repetidos (árboles, farolas, casas) |
| **Triángulos Visibles** | `< 250.000 tris` | `< 150.000 tris` | Un chunk NDS típico tiene 1.500–6.000 tris; un 3×3 con edificios suma ~30k–80k tris (muy holgado) |
| **Memoria de Vídeo (VRAM)** | `< 256 MB` | `< 256 MB` | Evicción LRU de chunks fuera del radio 5×5; descarga explícita de `BufferGeometry.dispose()` y `Texture.dispose()` |
| **Latencia de Streaming de Chunk** | `< 30 ms` en Worker | `< 20 ms` en Worker | Formato binario `PFM1` + caché OPFS + subida progresiva a GPU (máx. 1 chunk por frame para evitar stutters) |
| **Latencia de Audio (`SDAT`)** | `< 15 ms` | `< 15 ms` | `AudioWorklet` con buffer de 128–256 samples sin bloqueo del hilo principal |
| **Consumo RAM Total (Pestaña)** | `< 512 MB` | `< 512 MB` | No cargar la ROM completa en RAM en modo servidor; en modo WASM usar acceso por rangos en OPFS |

---

## 5. Estructura de Carpetas Propuesta

```text
J:\Emuladores\Own Pokemon\
├── docs\                              # Documentación técnica maestra (00 a 05)
├── Menu\                              # Editor existente + Backend Python verificado
│   ├── core\                          # Parsers NDS (nds_rom, narc, bmd0, btx0, maps...)
│   │   ├── profiles\                  # [NUEVO] Descriptores RomProfile (BW1, BW2, Pt, HGSS...)
│   │   └── ir_exporter.py             # [NUEVO] Serializador IR + binario PFM1
│   ├── server.py                      # API REST + Binary IR + WebSocket Live Bridge
│   └── web\                           # Editor Apple Liquid Glass
└── Engine\                            # [NUEVO] PokéForge Web Engine (Vite + TypeScript)
    ├── src\
    │   ├── ir\                        # Interfaces TypeScript de la Capa 2 (IR)
    │   ├── providers\                 # HttpPythonProvider y futuro WasmRomProvider
    │   ├── cache\                     # OPFS + IndexedDB + Web Workers
    │   ├── renderer\                  # Three.js, shaders NDS-HD, streaming 3x3, clima/día-noche
    │   ├── gameplay\                  # Movimiento, colisiones, scripts VM, combate
    │   ├── audio\                     # AudioWorklet sintetizador SDAT (SSEQ/SBNK/SWAR)
    │   ├── save\                      # UnifiedSaveState y Cross-ROM Portals
    │   └── ui\                        # HUD desacoplado (Diálogos, Combate, Menús)
    └── package.json
```
