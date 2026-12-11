# 03 — Pipeline de Renderizado 3D y Mejora Visual HD

Este documento detalla la arquitectura de renderizado 3D en tiempo real para transformar los datos crudos de Nintendo DS (ya decodificados y verificados en `Menu/core/`) en una experiencia moderna, fluida a 60+ FPS en resoluciones 1080p/4K y sin pantallas de carga entre rutas exteriores.

> **Base verificada en `Menu/core/`:**
> - `btx0.py`: 282 archivos `BTX0` y **21,780 texturas** extraídas con paletas y formatos NDS (`A3I5`, `A5I3`, `4-color`, `16-color`, `256-color`, `4×4-Texel Compressed`, `Direct 16-bit`).
> - `bmd0.py`: **649/649 chunks `BMD0`** parseados (**512,414 triángulos** totales, emparejamiento de texturas al 100% en los chunks clave, sistema de coordenadas verificado con `origin = -256.0` y `tile_size = 16.0`).
> - `maps.py`: 427 cabeceras de mapa, 255 matrices, 649 chunks, rejillas de permisos `32×32` (`sec 1`) y tabla de colocación de edificios (`sec 2`).

---

## 1. Pipeline Completo de Ensamblaje de Escena 3D

El motor gráfico (Three.js / WebGL2 o WebGPU con fallback a WebGL2) ensambla cada *chunk* combinando cuatro capas independientes que se alimentan directamente de los binarios extraídos de la ROM:

```mermaid
flowchart TD
    ROM["ROM .nds / API local o WASM"] --> NARC["Extractor NARC + LZ11"]
    NARC --> SEC0["Sec 0: Terreno BMD0 (geometría base)"]
    NARC --> SEC1["Sec 1: Permisos 32x32 (colisión, altura, agua)"]
    NARC --> SEC2["Sec 2: Lista de Edificios (model_id, x, y, z, rot)"]
    NARC --> BTX["BTX0 / TexPacks (21,780 texturas)"]
    NARC --> ANIM["Animaciones NDS (BTA0, BTP0, BCA0, BMA0)"]
    NARC --> OVW["Sprites Overworld 2.5D (Jugador y NPCs)"]

    BTX --> OVERRIDE{"¿Existe Override HD?"}
    OVERRIDE -- "Sí" --> TEXHD["Textura PNG 4x/8x (overrides/)"]
    OVERRIDE -- "No" --> TEXNDS["Textura NDS decodificada (RGBA8)"]
    TEXHD --> ATLAS["Texture Cache + Mipmaps/AA"]
    TEXNDS --> ATLAS

    SEC0 --> TERRAIN["Mesh de Terreno (1 draw call por material)"]
    SEC2 --> INST["GPU Instancing (InstancedMesh por model_id)"]
    ANIM --> UNIFORMS["Uniforms Shader (UV, Frame, Bone Matrices, Tint)"]
    OVW --> BILLBOARD["Billboards 2.5D + Sombras de contacto"]
    SEC1 --> WATER_GRASS["Clasificador automático: Agua y Hierba Alta"]

    ATLAS --> TERRAIN
    ATLAS --> INST
    UNIFORMS --> TERRAIN
    UNIFORMS --> INST
    WATER_GRASS --> SHADERS["Shaders Custom (Agua, Viento, Ciclo Día/Noche)"]

    TERRAIN --> SCENE["Escena 3D Unificada + Shadow Maps"]
    INST --> SCENE
    BILLBOARD --> SCENE
    SHADERS --> SCENE
    SCENE --> POST["Post-Procesado (Niebla, ACES Tone Mapping, Bloom)"]
    POST --> SCREEN["Canvas HD 1080p/4K a 60+ FPS"]
```

### 1.1 Geometría de Terreno (`BMD0` — `sec 0`)

Cada chunk de mapa de Gen 5 (y Gen 4) ocupa una cuadrícula exacta de **32×32 tiles**. Según lo verificado en `Menu/core/bmd0.py`:

- **Escala del mundo:** `tile_size = 16.0` unidades NDS por tile, lo que produce un tamaño exacto de chunk de `32 × 16.0 = 512.0` unidades de lado.
- **Origen local del chunk:** `origin = -256.0` en X y Z (el centro geométrico del chunk está en `(0, 0)` y se extiende de `-256.0` a `+256.0`).
- **Posición mundial en la Matriz 0:**
  $$\text{world\_x} = \text{chunk\_x} \times 512.0, \qquad \text{world\_z} = \text{chunk\_z} \times 512.0$$
  Con esta transformación 1:1, el borde `+256.0` del chunk `(cx, cz)` coincide exactamente al milímetro con el borde `-256.0` del chunk `(cx + 1, cz)` sin grietas (*seams*).
- **Reconstrucción de Normales (Suaves vs. Planas):**
  - El hardware de Nintendo DS utiliza normales de 10 bits con signo (`FX10`) empaquetadas en comandos `GX_NORMAL`, pero muchos terrenos de Gen 5 omiten normales en polígonos planos o comparten vértices entre caras perpendiculares (bordes de acantilados).
  - **Estrategia híbrida:**
    1. Si el `BMD0` provee normales explícitas (`has_normals == true`), se normalizan a `vec3` en coma flotante y se preservan.
    2. Si faltan normales o el ángulo diedro entre dos triángulos adyacentes supera un umbral ($\theta > 45^\circ$, típico en escalones y acantilados), se calculan **normales de cara nítidas (*crisp face normals*)** duplicando el vértice en la arista.
    3. En superficies orgánicas continuas (colinas, caminos curvos, dunas) con $\theta \le 45^\circ$, se promedian ponderadas por área (**normales suaves**) para recibir iluminación direccional moderna sin faceteado artificial.
- **Colores de Vértice (*Vertex Colors* — AO Pre-horneado de NDS):**
  - Game Freak horneó oclusión ambiental (AO), sombras bajo cornisas y tintes de suelo directamente en los comandos `GX_COLOR` (`RGB555` -> `RGB8`).
  - **Regla crítica:** nunca descartar `vColor` al activar luces modernas. Se debe multiplicar como factor de oclusión ambiental sobre la iluminación difusa y ambiental (`albedo * mix(vec3(1.0), vColor, uVertexColorStrength)`), manteniendo el contraste artístico original de Teselia/Sinnoh.
- **Envoltorio de UVs (*UV Wrapping*):**
  - Los bits de `texImageParam` en cada material `BMD0` dictan con precisión el modo de repetición en U y V:
    - `Repeat=0` → `CLAMP_TO_EDGE` (evita sangrado en carteles, bordes de tejados y sprites planos).
    - `Repeat=1, Flip=0` → `REPEAT` (suelos de césped, aceras, fachadas repetitivas).
    - `Repeat=1, Flip=1` → `MIRRORED_REPEAT` (patrones simétricos como puentes, arcos y paredes de gimnasios).
  - Los materiales con `alpha == 0` o prueba alfa (`alpha_test`) utilizan `discard` con umbral `0.5` en el *fragment shader* para evitar problemas de ordenamiento en el *Z-buffer* (vallas, rejas, hojas de árboles).

### 1.2 Edificios 3D y Props (`sec 2` + NARC de Modelos de Edificios)

En Gen 5, el terreno (`sec 0`) es solo el suelo y los accidentes geográficos; las casas, Centros Pokémon, Tiendas, Gimnasios, Puentes, Árboles y Molinos viven en `sec 2` (la tabla de colocación de edificios del archivo de mapa) y referencian modelos `BMD0` independientes almacenados en el NARC de edificios exteriores/interiores (`a/2/2/5` en BW1 para exteriores, `a/2/2/6` para interiores).

- **Estructura de cada entrada en `sec 2`:**
  - `model_id` (`uint16`): índice del modelo `BMD0` en el NARC de edificios.
  - `x, y, z` (`fx32` en punto fijo `20.12` -> dividir por `4096.0` o en unidades de tile según sub-formato): posición exacta relativa al centro del chunk (`origin = -256`).
  - `rotation_x, rotation_y, rotation_z` (o matriz de rotación / ángulo `uint16` en unidades de $360^\circ / 65536$).
- **Optimización mediante GPU Instancing (`InstancedMesh`):**
  - En una ruta típica de Teselia o en Ciudad Porcelana hay 40–80 árboles idénticos, 15 farolas y 10 casas del mismo tipo.
  - En lugar de crear un `Mesh` por instancia, el ensamblador agrupa todos los objetos de los chunks activos por clave `(model_id, material_index)` y rellena un `InstancedBufferAttribute` con sus matrices `mat4` (`instanceMatrix`) + un atributo por instancia `instanceTint` (para variaciones sutiles de estación/hora).
  - **Resultado:** 50 árboles o 10 casas se dibujan en **1 solo draw call** por material, reduciendo los *draw calls* totales de una ventana `3×3` de ~1,500 a menos de **120 draw calls**.

### 1.3 Animaciones 3D Nativas de Nintendo DS

El formato Nitro 3D (`NSB*`) separa la geometría de sus cuatro sistemas de animación. El motor debe incluir un `NitroAnimationSystem` unificado que avance todos los relojes con un *fixed-step* o *delta-time* sincronizado a 30/60 FPS:

| Formato | Tipo de Animación | Mecanismo en GPU / CPU | Casos de Uso en Pokémon |
| :--- | :--- | :--- | :--- |
| **`BTA0`** (`NSBTA`) | **SRT de UV** (Scale, Rotate, Translate) | Actualiza `uniform mat3 uUvTransform` por material cada frame sin tocar vértices. | Ríos corrientes, cascadas, escaleras mecánicas, nubes, cinta transportadora de gimnasios. |
| **`BTP0`** (`NSBTP`) | **Patrón de Textura / Paleta** (Frame Swap) | Cambia el índice en un `sampler2DArray` o actualiza el offset de atlas en cada keyframe. | Flores ondeando, luces parpadeantes de Centro Pokémon, pantallas y carteles animados. |
| **`BCA0`** (`NSBCA`) | **Esquelética / Nodos** (Joint TRS) | Evalúa curvas de traslación/rotación/escala por nodo y actualiza `uBoneMatrices[]` (o matrices de sub-malla). | Puertas corredizas al entrar, aspas de molinos, grúas de Ciudad Porcelana, detalles del Puente Saeta. |
| **`BMA0`** (`NSBMA`) | **Material / Color / Alfa** | Interpola `diffuse`, `ambient`, `emission` y `alpha` en uniforms del shader de material. | Cristales brillantes de Cueva Electrorroca, ventanas encendiéndose al anochecer, auras legendarias. |

> **Nota de ingeniería:** En `BTA0` y `BTP0`, los datos de animación suelen empaquetarse dentro del propio chunk o en un NARC dedicado de animaciones de mapa (`a/0/6/6` / `a/0/6/7` en BW1). Basta asociarlos por el nombre ASCII de 16 bytes del material (`mat_name`) que ya extrae `bmd0.py`.

### 1.4 Personajes 2.5D, NPCs y Sprites de Overworld

Uno de los sellos estéticos más icónicos de Pokémon Gen 4 y Gen 5 es la combinación de entornos 3D con personajes pixel-art 2.5D:

- **Billboard Cilíndrico / Inclinado (*Tilted Y-Billboard*):**
  - Un billboard esférico puro hace que los personajes parezcan "acostados" cuando la cámara se inclina hacia arriba.
  - Se usa un **billboard cilíndrico con inclinación compensada**: el quad rota libremente alrededor del eje `Y` para mirar a la cámara en el plano horizontal, y se inclina un ángulo configurable ($\alpha \approx 15^\circ\text{--}25^\circ$) hacia la cámara para coincidir exactamente con la perspectiva clásica de Gen 5 y evitar distorsión en cámara libre.
- **Sombra de Contacto (*Shadow Blob*):**
  - Debajo de cada personaje se coloca un disco semitransparente con gradiente radial suave (`y = ground_y + 0.05`, con `polygonOffset` para evitar *z-fighting*) que ancla visualmente al sprite sobre el suelo 3D y se encoge ligeramente al saltar bordillos (*ledges*).
- **Ciclos de Animación Direccionales:**
  - Hoja de sprites decodificada del NARC de overworlds (`4 direcciones: Sur, Norte, Oeste, Este` × `3 frames: Pie Izq, Reposo, Pie Der`, más variantes de correr, bicicleta y surf).
  - La dirección mostrada en pantalla se calcula **relativa al yaw de la cámara**, no solo a la dirección cardinal mundial: si el usuario rota la cámara 90° en modo órbita libre, un NPC mirando al Norte pasa automáticamente a mostrar su perfil lateral.
- **Oclusión por Hierba Alta (*Tall Grass Overlay*):**
  - Cuando un personaje pisa un tile con `behavior == TALL_GRASS` o `DARK_GRASS`, se renderiza un *quad* superpuesto con la mitad inferior de la mata de hierba delante del sprite (o mediante un *depth-offset* en el fragment shader usando la altura `vLocalY < 0.35`), logrando el efecto clásico de piernas cubiertas por la hierba y el temblor de las hojas al caminar.

---

## 2. Streaming de Mundo Abierto Sin Cortes (*Seamless Open-World*)

En la Nintendo DS original (con solo 4 MB de RAM principal), el motor cargaba una ventana de `2×2` o `3×3` chunks y en ocasiones ocultaba cargas con casetas de peaje. En un navegador moderno podemos mantener todo el continente exterior continuo sin pantallas de carga entre rutas.

### 2.1 Ventana Deslizante (`3×3` / `5×5`) sobre la Matriz 0

- **Matriz 0** contiene todo el continente exterior:
  - **Teselia (BW1/BW2):** `29 × 27` chunks (`14,848 × 13,824` unidades).
  - **Sinnoh (DPPt) / Johto+Kanto (HGSS):** `30 × 30` chunks.
- El jugador mantiene su coordenada continua `(worldX, worldZ)` y su chunk actual:
  ```ts
  const cx = Math.floor((worldX + 256) / 512);
  const cz = Math.floor((worldZ + 256) / 512);
  ```
- Alrededor de `(cx, cz)` se mantiene una ventana activa:
  - **Anillo Interior (`3×3`, 9 chunks):** geometría completa + colisiones `sec 1` + edificios `InstancedMesh` + NPCs + animaciones activas.
  - **Anillo Exterior opcional (`5×5`, 16 chunks periféricos):** solo terreno `sec 0` y edificios principales (LOD distante con niebla atmosférica), ofreciendo horizontes largos sin *pop-in* en puentes y rutas abiertas.

### 2.2 Decodificación en Web Worker y Cola de Subida GPU

Para garantizar **0 tirones (*zero frame drops*)** al cruzar la frontera de un chunk:

1. **Web Worker (`ChunkDecoderWorker`):** recibe el `chunk_id` (o los bytes crudos del NARC), ejecuta el parser `BMD0` + `BTX0` + `sec 1` + `sec 2` fuera del hilo principal y construye `Float32Array` / `Uint16Array` listos para WebGL (`positions`, `normals`, `uvs`, `colors`, `indices`, `rgbaTextures`).
2. **Transferencia Zero-Copy:** el Worker devuelve los buffers al hilo principal vía `postMessage(payload, [pos.buffer, ...])` usando *Transferable Objects* (< 0.2 ms).
3. **Cola de Subida GPU (*Upload Budget*):** el hilo principal limita las subidas a VRAM (`gl.bufferData` / `gl.texImage2D`) a un máximo de **1–2 chunks por frame** (o presupuesto de `4 ms/frame`).
4. **Caché LRU y Liberación de VRAM:** los chunks que salen de la ventana `5×5` permanecen en una caché LRU de hasta 36 chunks (unos ~80 MB de VRAM en total). Al eviccionar un chunk antiguo se llama explícitamente a `.dispose()` en `BufferGeometry`, `DataTexture` y `Material` para evitar fugas de memoria WebGL.

### 2.3 Transición a Interiores, Casas y Cuevas (Matrices `1..254`)

Los interiores (casas, Centros Pokémon, gimnasios, cuevas) no residen en la Matriz 0, sino en las **Matrices `1..254`** (generalmente de `1×1` a `4×4` chunks). Existen dos modos de transición soportados:

- **Modo Estándar (Fade / Iris Wipe rápido — 250 ms):**
  1. Al activar un warp de puerta, el motor precarga el chunk destino en el Web Worker mientras se reproduce la animación `BCA0` de puerta abriéndose y el fade-out.
  2. Se intercambia la escena activa (`activeMatrixId`) ocultando la Matriz 0 (sin destruir la caché LRU de los últimos 9 chunks exteriores) y posicionando al jugador en el warp de llegada.
  3. Al salir por la puerta, los chunks exteriores siguen en caché → vuelta instantánea sin espera.
- **Modo Avanzado (Renderizado de Portal opcional):** para entradas abiertas de cuevas, un *render-to-texture* o cámara de portal permite previsualizar la boca de la cueva antes de cruzar el umbral.

---

## 3. Mejoras Visuales sobre Nintendo DS (Modern Fullscreen HD)

El objetivo visual es **HD-2.5D fiel al original**: nunca "emborronar" el pixel art con filtros bilineales ingenuos, pero sí aprovechar shaders modernos, iluminación dinámica y resolución nativa 1080p/4K.

### 3.1 Preservación de Pixel Art en 1080p/4K (Sin *Shimmering*)

Si se usa `GL_NEAREST` puro en 3D con cámara en movimiento, los texels lejanos parpadean (*pixel shimmering*). Si se usa `GL_LINEAR`, las texturas de 16×16 y 32×32 se ven borrosas. La solución profesional es el **Anti-Aliasing Analítico de Texels (*Sharp Bilinear / Pixel-Art AA*)**:

```glsl
// Fragment shader: muestreo nítido de pixel art sin shimmering en 4K
vec2 sharpPixelUV(vec2 uv, vec2 texSize) {
    vec2 pix = uv * texSize;
    vec2 fw  = max(fwidth(pix), vec2(1e-4));
    vec2 fl  = floor(pix - 0.5) + 0.5;
    vec2 fr  = clamp((pix - fl) / fw, -0.5, 0.5);
    return (fl + fr) / texSize;
}
```

- **De cerca:** cada píxel conserva bordes perfectamente definidos como `NEAREST`, pero con sub-píxel suave en ángulos oblicuos.
- **De lejos:** combinado con **anisotropía `8x/16x`** opcional en suelos de carretera y puentes, elimina por completo el moiré y el parpadeo.
- Se ofrece un selector en ajustes gráficos: `Pixel-Art AA (Recomendado)` | `NDS Puro (Nearest)` | `Suavizado HD (Mipmap + Aniso)`.

### 3.2 Iluminación Dinámica, Sombras en Tiempo Real y Luces Nocturnas

- **Luz Direccional (Sol / Luna) con Shadow Mapping:**
  - `DirectionalLight` con mapa de sombras PCF suave (`2048×2048` en cascada o ventana ortográfica de `±400` unidades centrada en el jugador, con *texel snapping* para evitar *shadow swimming*).
  - **Mezcla con AO de NDS:** las sombras en tiempo real se combinan con `vColor` del `BMD0` mediante un factor de atenuación suave (`min(shadowFactor, aoFactor)` o mezcla multiplicativa calibrada) para evitar sombras doblemente negras.
- **Luces Puntuales (*Point Lights*) en Farolas y Ventanas:**
  - Durante el análisis de `sec 2` y materiales `BMD0`, cualquier objeto cuyo `model_id` corresponda a farolas o materiales emisivos de ventanas registra automáticamente un punto de luz en un pool de luces dinámicas (máximo 8–12 luces activas más cercanas al jugador).
  - Al caer la noche, estas luces se encienden progresivamente con un halo cálido (`#ffb85c`) y emiten sobre el suelo y los sprites cercanos.

### 3.3 Ciclo Día/Noche y Estaciones de Gen 5

- **Ciclo Día/Noche Continuo (4 fases interpoladas):**
  - **Mañana (05:00–10:00):** luz solar baja y rosada-dorada, sombras alargadas, niebla ligera fresca.
  - **Día (10:00–17:00):** luz blanca neutra cenital, máxima saturación, cielo azul claro.
  - **Atardecer (17:00–20:00):** tinte naranja-ámbar, ángulo solar rasante, activación gradual de farolas.
  - **Noche (20:00–05:00):** luz lunar azulada fría (`#5b78b8`), cielo estrellado, ventanas iluminadas (`BMA0` / máscara emisiva) y luces puntuales activas.
  - Controlable mediante hora real del sistema o acelerado (p. ej. 1 día = 24 minutos reales, configurable).
- **Estaciones de Gen 5 (Primavera, Verano, Otoño, Invierno):**
  - En BW1/BW2 muchos chunks tienen variantes de paleta/textura o variaciones de bloque para cada estación (nieve en invierno, hojas ocres en otoño).
  - El `TextureCache` acepta `seasonIndex (0..3)`: cuando el chunk dispone de variantes estacionales en el NARC de texturas de estación, intercambia las texturas en caliente; donde no existen, aplica un *color grading* sutil en shader (LUT 3D o matriz de color) y partículas climáticas (pétalos, lluvia, hojas cayendo, copos de nieve).

### 3.4 Shaders Personalizados (Agua, Viento, Niebla y Post-Procesado)

1. **Shader de Agua Reflectante Automático:**
   - Se aplica automáticamente a cualquier material cuyo nombre contenga patrones de agua (`water`, `mizu`, `sea`, `river`, `pond`) o cuyos triángulos coincidan con tiles de `sec 1` marcados como `SURF_WATER` / `WATER`.
   - Combina el scroll `BTA0` original con dos capas de normales procedimentales (ondas suaves), reflejo Fresnel del color del cielo/sol según la hora del día y espuma sutil en las orillas.
2. **Desplazamiento de Viento en Vegetación:**
   - En el *vertex shader* de árboles (`sec 2`) y hierba alta, se desplazan los vértices superiores (`vHeight > threshold`) con una onda sinusoidal coherente en espacio mundial (`sin(uTime * 2.0 + worldPos.x * 0.05 + worldPos.z * 0.03)`), dando vida al paisaje sin coste de CPU.
3. **Niebla Atmosférica de Distancia:**
   - Niebla exponencial por altura y distancia (`FogExp2` tintada por el gradiente del horizonte del skybox) que integra suavemente el borde de la ventana `5×5` y aporta profundidad en rutas largas y puentes.
4. **Post-Procesado Cinematográfico Ligero:**
   - **ACES Filmic Tone Mapping** (sutil, manteniendo la vitalidad de los colores Pokémon).
   - **Soft Bloom** selectivo (umbral `luminance > 1.0`) solo para fuentes emisivas: farolas nocturnas, carteles de Ciudad Mayólica/Porcelana, cristales de Cueva Electrorroca y ataques en combate.

### 3.5 Packs de Texturas HD Opcionales (Sin Modificar la ROM)

El motor soporta reemplazo de texturas no destructivo mediante un sistema de *overrides*:

```text
overrides/
  IRBO/                       # Código de ROM (ej. Pokémon Black ES/US)
    manifest.json             # Metadatos opcionales (escala, filtro, normalMap, emissiveMap)
    grass_01.png              # Textura difusa 4x / 8x (reemplaza por nombre exacto BTX0)
    grass_01_n.png            # Mapa de normales opcional (PBR ligero)
    window_02_e.png           # Mapa emisivo nocturno opcional
```

- Al cargar cualquier textura `tex_name` desde `btx0.py`, el `TextureCache` consulta un índice en memoria de `overrides/<rom_code>/<tex_name>.png`.
- Si existe, se carga de forma asíncrona y sustituye la textura NDS en el material sin necesidad de parchear el archivo `.nds`.
- Si no existe, se utiliza la textura original de la ROM sin penalización.

### 3.6 Sistema de Cámara Dinámica (3 Modos)

1. **Cámara Clásica Gen 5 (Por defecto):** perspectiva inclinada (~35°–42° de pitch, FOV estrecho ~28°–35° para efecto maqueta nítido), seguimiento suave con amortiguación (*critically damped spring*) y ligero *look-ahead* en la dirección de movimiento.
2. **Cámara Órbita Libre:** el jugador puede rotar 360° con el ratón derecho o el stick derecho del mando y acercar/alejar el zoom para explorar Teselia/Sinnoh desde cualquier ángulo; los controles de dirección se proyectan automáticamente sobre la base horizontal de la cámara.
3. **Cámara Cinematográfica sobre Raíles (*Rail Camera*):** en zonas especiales como las avenidas curvas de **Ciudad Porcelana**, el **Puente Saeta** o el **Puente Tubo**, la cámara lee los parámetros de posición/objetivo/FOV del sistema de raíles (`field_rail_loader`) e interpola suavemente ángulos dramáticos al avanzar por la curva.
