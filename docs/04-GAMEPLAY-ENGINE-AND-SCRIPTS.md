# 04 — Motor de Jugabilidad, Scripts, Combate y Audio

Este documento especifica la arquitectura del núcleo jugable (*Gameplay Engine*): movimiento y física del overworld, máquina virtual de scripts de eventos, motor de combate desacoplado, sintetizador de audio `SDAT` en tiempo real y sistema unificado de guardado.

> **Principio rector de arquitectura:**
> Separación estricta entre **Lógica Determinista** (TypeScript puro, testeable sin navegador ni GPU) y **Capa de Presentación** (escena 3D, animaciones, HUD y audio), replicando la arquitectura original de Game Freak (`btl_` para reglas de combate vs. `btlv_` para visualización).

---

## 1. Física de Overworld, Movimiento y Colisiones

### 1.1 Movimiento en Rejilla `32×32` Dirigido por `sec 1`

Cada chunk de mapa incluye en `sec 1` una matriz de `32 × 32` celdas (1,024 tiles por chunk) ya extraída en `Menu/core/maps.py`. Cada celda codifica atributos críticos de navegación:

| Campo `sec 1` | Uso en el Motor de Movimiento |
| :--- | :--- |
| **`collision`** | `0x00` transitable, `0x80` (o bit de bloqueo) muro/obstáculo infranqueable. |
| **`behavior` (tipo de tile)** | Identifica comportamientos especiales: hierba alta, hierba oscura (dobles), agua navegable (Surf), hielo deslizante, bordillos unidireccionales (*ledges*: Sur/Norte/Este/Oeste), escaleras, arena, charcos, suelo de puente, puertas y tapetes de salida. |
| **`elevation` / altura** | Nivel vertical discreto o altura interpolada desde la geometría `BMD0` para soportar **puentes multinivel** (caminar por encima y por debajo del mismo punto `(x, z)`). |
| **`flags`** | Permisos de cruce entre capas de altura, zonas de encuentro y disparadores de paso. |

**Máquina de Estados de Movimiento del Jugador (`PlayerLocomotion`):**

- **Estados:** `IDLE`, `WALKING`, `RUNNING`, `BIKING`, `SURFING`, `SLIDING_ICE`, `JUMPING_LEDGE`, `LOCKED_SCRIPT`.
- **Interpolación fluida tile-a-tile:**
  - Aunque la colisión se valida en coordenadas discretas de tile `(gx, gz)`, la posición visual se interpola suavemente entre el tile origen y el destino (16 frames al caminar, 8 frames al correr con Deportivas, 4–5 frames en Bicicleta).
  - **Encadenamiento sin pausas:** si la tecla de dirección sigue pulsada al llegar a `t >= 1.0`, se consume el excedente `t - 1.0` directamente en el siguiente tile, garantizando un desplazamiento sedoso a 60 FPS sin micro-parones.
- **Resolución de Altura Exacta (`Y`):**
  - En terreno estándar, la altura `Y` del sprite se obtiene mediante un *raycast* vertical ligero contra la malla `BMD0` del chunk actual (o una tabla de alturas precalculada `32×32` con soporte de capas), respetando el `elevation` actual para distinguir si el jugador está **sobre** un puente o **debajo** de él.
- **Mecánicas especiales de tile:**
  - **Bordillos (*Ledges*):** si el tile destino es un bordillo en la misma dirección que el movimiento, se ejecuta un salto parabólico de 2 tiles (`y += sin(π * t) * jumpHeight`) con encogimiento de sombra.
  - **Hielo deslizante:** al entrar en un tile de hielo, el jugador sigue avanzando automáticamente en la misma dirección hasta chocar contra un muro o pisar un tile normal.
  - **Hierba alta / oscura:** al completar cada paso sobre un tile de encuentro, se lanza una tirada contra la tabla de encuentros salvajes del área (tasa base de la zona modificada por Repelente, habilidades como *Intimidación*/*Vista Lince* y tipo de hierba).

### 1.2 Sistema de Movimiento sobre Raíles (`field_rail_loader` de Gen 5)

En Pokémon Blanco/Negro (y BW2), zonas emblemáticas como las calles circulares de **Ciudad Porcelana**, el **Puente Saeta** o el **Puente Tubo** no usan una rejilla cartesiana plana, sino un sistema de **raíles curvos** (`field_rail_loader`).

- **Estructura de datos:** un grafo de líneas/arcos/splines definidos por puntos de control `(p0, p1, ...)`, ancho en carriles (*lanes*) y conexiones en intersecciones.
- **Coordenadas locales de raíl `(railId, frontPos, sidePos)`:**
  - `frontPos`: avance longitudinal a lo largo de la curva (en unidades de paso).
  - `sidePos`: desplazamiento lateral perpendicular a la tangente del raíl (carriles izquierdo/centro/derecho).
- **Evaluación en tiempo real:**
  - La función `evaluateRail(rail, frontPos, sidePos)` devuelve `(worldX, worldY, worldZ, tangent, normal)` y actualiza tanto la posición del jugador/NPCs como la **Cámara sobre Raíles**.
  - Al llegar al extremo de un raíl, se consulta su tabla de adyacencia para enlazar con el siguiente segmento o volver suavemente al sistema de rejilla cartesiana.

### 1.3 Warps, Eventos de Mapa y Transiciones

Los archivos de eventos de overworld (NARC de eventos de zona, p. ej. `a/1/2/6` en BW1) definen las cuatro listas que dan vida a cada mapa:

1. **Warps (Puertas, Cuevas, Escaleras):** `(tileX, tileZ, destZoneId, destWarpId, exitDir, transitionType)`. Al pisar el tile (o pulsar dirección hacia una puerta/alfombra), se bloquea el input, se dispara la animación de puerta/fade y se transfiere al jugador al destino.
2. **Overworld Objects (NPCs, Entrenadores, Poké Balls de objetos):** `(objId, spriteId, moveCode, eventFlag, scriptId, sightRange, tileX, tileZ, facingDir)`.
   - Los NPCs con `eventFlag` ya activado no aparecen (p. ej. objetos recogidos o eventos de historia pasados).
   - Los entrenadores con `sightRange > 0` comprueban cada paso del jugador si este entra en su línea de visión sin obstáculos → disparan `!` (exclamación), caminan hacia el jugador y ejecutan su `scriptId`.
3. **Triggers (Disparadores de coordenada):** rectángulos `(x, z, w, h, varId, expectedValue, scriptId)` que lanzan escenas de historia al cruzar una línea (encuentros con N, Bel, Cheren, líderes de gimnasio).
4. **BG Events (Carteles, Objetos Ocultos, Estanterías):** `(tileX, tileZ, type, scriptId)` activados al pulsar `A` / `Enter` mirando hacia el tile (o con el Zahorí para objetos ocultos).

---

## 2. Máquina Virtual de Eventos y Scripts (Script VM)

Los juegos de Pokémon Gen 4 y Gen 5 contienen miles de scripts compilados en bytecode propio (`a/0/5/6` en BW1) que controlan desde un cartel de ruta hasta combates de gimnasio y secuencias de historia. En lugar de reescribir manualmente los miles de eventos, el motor ejecuta el **bytecode original** mediante una Máquina Virtual asíncrona basada en corrutinas en TypeScript.

### 2.1 Arquitectura Async / Coroutine en TypeScript

```mermaid
flowchart LR
    TRIGGER["Trigger / NPC / Warp"] --> VM["ScriptVM (Async Generator / Promise Queue)"]
    VM --> FETCH["Decodificador de Opcode + Args"]
    FETCH --> REG["Memoria VM: Flags (0..4095), Vars (0x4000..0x8010), Stack"]
    FETCH --> YIELD{"¿Opcode bloqueante?"}
    YIELD -- "No (aritmética, saltos, flags)" --> FETCH
    YIELD -- "Sí (diálogo, movimiento, combate)" --> HOST["Host Bridge (UI / Overworld / Battle / Audio)"]
    HOST -- "Promise resolved (ej. usuario pulsó A)" --> VM
```

- **Ejecución cooperativa sin bloquear el navegador:**
  - Los opcodes puros (`SetFlag`, `CompareVar`, `JumpIf`, `Call`, `Return`, operaciones aritméticas) se ejecutan de forma síncrona en un bucle (con límite de seguridad de instrucciones por tick para evitar bucles infinitos).
  - Los opcodes interactivos (`Message`, `ApplyMovement`, `YesNo`, `Warp`, `TrainerBattle`, `WaitFrames`, `FadeScreen`) hacen `await` sobre una `Promise` resuelta por el subsistema correspondiente (UI de diálogo, motor de movimiento, motor de combate).
- **Estado completo de la VM:**
  - `pc` (Program Counter), `callStack` (para subrutinas `Call` / `Return`), `compareResult` (`<`, `==`, `>`), `flags` (bitfield de eventos persistentes), `workVars` (variables temporales `0x8000..0x8010` y persistentes `0x4000..0x43FF`).

### 2.2 Cobertura de Opcodes por Fases

No es necesario implementar los >600 opcodes de Gen 5 desde el día 1. Un análisis de frecuencia demuestra que **~40 opcodes (Tier 1)** cubren más del **80% de la jugabilidad completa**:

- **Tier 1 — Núcleo Jugable (~40 opcodes, Fase 4 inicial):**
  - *Control de flujo:* `Nop`, `End`, `Return`, `Call`, `Jump`, `CompareVarValue`, `CompareVarVar`, `JumpIf` (`==`, `!=`, `<`, `>`), `CallIf`.
  - *Estado global:* `SetFlag`, `ClearFlag`, `CheckFlag`, `SetVar`, `AddVar`, `SubVar`.
  - *Interacción y Diálogos:* `LockAll`, `ReleaseAll`, `FacePlayer`, `Message`, `CloseMessage`, `WaitKeyPress`, `YesNo`, `MultiChoice`.
  - *Movimiento y Mundo:* `ApplyMovement`, `WaitMovement`, `Warp`, `SetNpcPosition`, `ShowNpc`, `HideNpc`, `WaitFrames`, `FadeScreen`.
  - *Progresión y Combate:* `WildBattle`, `TrainerBattle`, `CheckTrainerDefeated`, `GiveItem`, `CheckItem`, `GivePokemon`, `HealParty`, `PlaySound`, `PlayFanfare`, `PlayBGM`.
- **Tier 2 — Cinematografía y Sistemas Especiales (Fase 4 avanzada / Fase 5):**
  - Control fino de cámara 3D (`CameraMove`, `CameraZoom`, `CameraReset`), cambios de clima, animaciones 3D específicas de mapas (`PlayMapAnim`), minijuegos (Musical Pokémon, Metro Batalla, PWT), y comandos exclusivos de BW2 / Gen 4 mediante adaptadores de tabla de opcodes por `RomProfile`.
- **Fallback Seguro (*Graceful Degradation*):**
  - Cualquier opcode aún no implementado registra un aviso estructurado en consola con `(scriptId, offset, opcodeHex)` y avanza sus bytes de argumentos según la tabla de longitudes de opcode (conocida en la documentación de Gen 4/5) para no corromper el flujo ni colgar el juego.

### 2.3 Integración con Diálogos `a/0/0/3` (`gen5_text.py`)

Los diálogos de historia ya están decodificados en `Menu/core/gen5_text.py` preservando las etiquetas de control `{CMD:...}`:

- **Resolución de variables dinámicas:** `{CMD:0100}` (nombre del jugador), `{CMD:0101}` (nombre de Pokémon en buffer), `{CMD:0102}` (objeto), `{CMD:0108}` (número) se sustituyen en tiempo real leyendo los *string buffers* de la Script VM antes de renderizar la caja de texto.
- **Control tipográfico:** saltos de página (`\f`), scroll de línea (`\r`), pausas, cambios de color y velocidad de texto estilo typewriter con sonido de blip opcional.

---

## 3. Motor de Combate y Núcleo de Datos

### 3.1 Máquina de Estados Determinista (`btl_` — Pure TypeScript)

El motor de combate es un módulo 100% desacoplado de la interfaz 3D, alimentado directamente por los datos vivos extraídos de la ROM:

- **Fuentes de datos en vivo (ya decodificadas en `Menu/core/`):**
  - `a/0/1/6` — **Personal** (`pokemon.py`): stats base, tipos, habilidades, ratios de captura, experiencia base, género.
  - `a/0/1/8` — **Learnsets**: movimientos aprendidos por nivel.
  - `a/0/1/9` — **Evoluciones**: método (nivel, piedra, amistad, intercambio -> adaptable sin cable link), parámetro y especie destino.
  - `a/0/2/1` — **Moves** (`moves.py`): categoría (Físico/Especial/Estado), potencia, precisión, PP, prioridad, efecto secundario, banderas (contacto, sonido, protege).
  - `a/0/9/2` & `a/0/9/3` — **Trainers** (`trainers.py`): clase, IA, objetos, equipo completo con niveles, movimientos y IVs.
  - **Encuentros Salvajes** (`a/1/2/7` en BW1): tablas por zona y estación (hierba normal, hierba oscura, hierba agitada, surf, pesca).

**Ciclo de un Turno (`BattleEngine`):**

1. **`TURN_START`:** solicitud de acciones (`FIGHT`, `BAG`, `POKEMON`, `RUN`) al jugador y decisión de la IA rival (evaluación por efectividad de tipos, KO estimado y estado).
2. **`ORDER_RESOLUTION`:** ordenamiento por prioridad de movimiento, velocidad efectiva (modificada por Parálisis, *Espacio Raro*, clima y cambios de etapa `-6..+6`) y desempate aleatorio con PRNG reproducible.
3. **`ACTION_EXECUTION`:** validación de estado (sueño, parálisis, confusión), comprobación de precisión, cálculo de daño exacto de Gen 5:
   $$\text{Damage} = \left\lfloor \left( \left\lfloor \frac{\left\lfloor \frac{2 \cdot L}{5} + 2 \right\rfloor \cdot P \cdot \frac{A}{D}}{50} \right\rfloor + 2 \right) \cdot \text{Mod} \right\rfloor$$
   donde $\text{Mod}$ integra STAB (`1.5×`), tabla de efectividad de tipos (`0×`, `0.25×`, `0.5×`, `1×`, `2×`, `4×`), golpe crítico (`2×` en Gen 5), clima, quemadura, pantallas y variación aleatoria (`0.85..1.00`).
4. **`END_OF_TURN`:** efectos residuales (veneno, quemadura, drenadoras, clima, restos, habilidades) y comprobación de debilitamiento, reparto de experiencia, subida de nivel, aprendizaje de movimientos y evolución al finalizar el combate.
5. **Emisión de Eventos (`BattleEvent[]`):** el motor no dibuja nada; emite una cola ordenada de eventos atómicos (`MoveUsed`, `HitDamage`, `StatChanged`, `StatusApplied`, `Fainted`, `ExpGained`, `PokeballThrow`) que la capa visual consume secuencialmente.

### 3.2 Capa Visual de Combate (`btlv_`)

- **Escenario 3D de Combate:** arena contextual según el terreno del overworld (pradera, cueva, agua, interior, gimnasio, puente) cargada desde los modelos de escenario de combate o generada con el mismo cielo/iluminación de la hora actual.
- **Cámara Dinámica Gen 5:** planos suaves que oscilan suavemente en reposo y realizan *zoom/pan* reactivo al atacante y al objetivo al lanzar movimientos.
- **Sprites Animados:** reproducción de sprites frontales/traseros (decodificados por `sprites.py`, evolucionando hacia soporte de animación por partes `NMCR`/`NMAR` de Gen 5) con *shaders* de destello de daño, cambio de estado y captura en Poké Ball.
- **Efectos de Partículas (`SPA` — `a/0/0/6`):** intérprete ligero de emisores de partículas Nitro (`SPA`) para ataques elementales (llamas, rayos, hojas, burbujas) renderizados como *point sprites* aditivos en WebGL.
- **HUD Estilo *Liquid Glass*:** barras de PS con transición suave verde → amarillo → rojo, indicadores de estado, barra de EXP y panel de selección de movimientos táctil/teclado/mando con iconos de tipo y categoría.

---

## 4. Motor de Audio Web (`SDAT` → WebAudio `AudioWorklet`)

En Nintendo DS, toda la música y los gritos de Pokémon no son archivos MP3, sino secuencias sintetizadas en tiempo real dentro de **`wb_sound_data.sdat`** (en BW1: **2,076 secuencias `SSEQ`**, **1,986 bancos de instrumentos `SBNK`** y **1,986 archivos de muestras `SWAR`**). Reproducir esto de forma nativa en el navegador permite música auténtica, transiciones dinámicas y gritos exactos sin incluir ningún archivo de audio externo.

### 4.1 Pipeline de Decodificación y Síntesis en Tiempo Real

```mermaid
flowchart LR
    SDAT["wb_sound_data.sdat"] --> INFO["Bloque INFO (Tablas SSEQ, SBNK, SWAR, STRM)"]
    INFO --> SSEQ["Parser SSEQ (Pistas MIDI-like NDS)"]
    INFO --> SBNK["Parser SBNK (Instrumentos, Splits, ADSR)"]
    INFO --> SWAR["Decodificador SWAR (PCM8, PCM16, IMA-ADPCM)"]

    SSEQ --> WORKLET["AudioWorkletProcessor (Hilo de Audio Dedicado)"]
    SBNK --> WORKLET
    SWAR --> WORKLET
    GAME["Eventos del Juego (PS Bajos, NPC Músico, Puente)"] --> WORKLET

    WORKLET --> MIXER["Mezclador SPU 16 Canales (Pitch, Envolvente, LFO Vibrato, Pan)"]
    MIXER --> OUT["AudioContext.destination (48 kHz Estéreo)"]
```

- **Decodificación de muestras (`SWAR` / `SWAV`):**
  - Soporte completo para los 3 formatos de onda de la NDS SPU: `PCM8`, `PCM16` e **`IMA-ADPCM` de 4 bits** (con decodificación a `Float32Array` al cargar el banco y respeto estricto de los puntos de *loop* `loopStart` / `loopLength`).
- **Síntesis en `AudioWorklet` (cero cortes por recolección de basura):**
  - El `AudioWorkletProcessor` emula los **16 canales de hardware de la NDS SPU** (incluyendo generadores PSG de onda cuadrada y ruido blanco en los canales 8–15 cuando el `SBNK` usa instrumentos `PSG`/`Noise`).
  - Soporta envolventes ADSR auténticas de NDS, LFO de vibrato/trémolo, *pitch bend*, *portamento*, *pan* estéreo y *reverb* ligero opcional.
- **Capas Dinámicas de Gen 5 (*Interactive Music*):**
  - Una característica exclusiva de Gen 5 es la activación/silenciado dinámico de pistas dentro de una misma secuencia `SSEQ` (`trackMuteMask`):
    - **Al acercarse a NPCs músicos** (p. ej. Puente Villa o Pueblo Arenisca): se activa la pista de instrumento del NPC con fundido proporcional a la distancia.
    - **Al caminar vs. estar quieto** en ciertas rutas: se añade la pista de percusión al moverse.
    - **PS en rojo en combate:** transición sin cortes a la pista de tensión de baja salud.
- **Gritos de Pokémon y SFX:** se reproducen instantáneamente disparando sus secuencias/ondas desde `SBNK`/`SWAR` o archivos `SWAV` dedicados con modulación de tono (*pitch*) para variantes de debilitamiento.

---

## 5. Sistema Unificado de Guardado

El motor desacopla el progreso del jugador en un formato estructurado y portable, compatible con sesiones web y partidas reales de consola.

### 5.1 Formato Nativo (`JSON` + `IndexedDB`)

Almacenado localmente en `IndexedDB` (con respaldo instantáneo en descarga `.json` y múltiples *slots* por ROM):

```json
{
  "schemaVersion": 1,
  "romCode": "IRBO",
  "romRegion": "ES",
  "playTimeSeconds": 14520,
  "player": {
    "name": "Jose",
    "gender": 0,
    "money": 48200,
    "badges": 3,
    "location": { "matrixId": 0, "zoneId": 42, "chunkX": 14, "chunkZ": 18, "tileX": 12, "tileZ": 20, "elevation": 0, "facing": "SOUTH" }
  },
  "party": [ /* hasta 6 Pokémon: species, level, exp, ivs, evs, nature, ability, moves, pp, item, status */ ],
  "pcBoxes": [ /* 24 cajas × 30 slots */ ],
  "bag": { "items": [], "medicine": [], "tms": [], "berries": [], "keyItems": [] },
  "storyState": {
    "flagsBase64": "...",
    "vars": { "16384": 2, "16385": 1 }
  },
  "crossRomHome": {
    "originRom": "IRBO",
    "visitedRoms": ["IRBO", "IREO"]
  }
}
```

### 5.2 Importador / Exportador `.sav` (Compatibilidad con Cartucho / Emulador)

- **Lectura/escritura de `.sav` de 512 KB (Gen 4 y Gen 5):**
  - Mapeo de bloques clave del `.sav` oficial (Equipo, Cajas de PC, Mochila, Datos de Entrenador, Flags/Vars de historia y Checksums `CRC-16-CCITT` de cada bloque).
  - Permite importar una partida real de DeSmuME/melonDS/cartucho para continuar en el motor 3D HD, y exportar el progreso de vuelta a `.sav` válido.
- **Soporte Multi-ROM (*Cross-ROM Ready*):**
  - El bloque `party`, `pcBoxes` y `bag` usa identificadores canónicos independientes de la ROM (especie Pokédex Nacional, ID de movimiento y objeto), permitiendo cruzar portales entre Blanco 1, Blanco 2, Platino o HeartGold conservando el mismo equipo.
