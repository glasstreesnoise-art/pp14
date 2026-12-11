# Arquitectura CASE, Motor Universal de Efectos y Fidelidad Comparativa (TASCAM 244 / TEAC 144)

Documento técnico consolidado de la **Fase Final del Primer Prototipo**.

## 1. Contenedor Principal `CASE` (`src/case/PortastudioCase.ts`)

`PortastudioCase` actúa como host único de portaestudios virtuales dentro de la aplicación, garantizando:

- **Alcance exclusivo V1**: únicamente los dos modelos con DSP completo (`full-dsp`) están activos para el usuario:
  - **TASCAM 244 Portastudio (1982)** (`tascam-244`)
  - **TEAC 144 Portastudio (1979)** (`teac-144`)
- **Aislamiento total por modelo (`CaseMachineWorkspace`)**: cada máquina conserva de forma independiente su `hardwareConfig`, sesión, casete, medio magnético (`SparseTapeMedium`), estado del transporte, niveles auxiliares (`auxReturnGain`, `auxLoopback`, `phonesLevel`), entradas físicas, fuente externa y activos fuente inmutables.
- **Cambio limpio sin contaminación**: al alternar entre TASCAM 244 y TEAC 144 (`AudioEngine.selectMachine`), el contenedor guarda el workspace saliente y restaura o inicializa el workspace del modelo entrante limpiando buffers, grabaciones activas y telemetría.
- **Extensibilidad sin reconstruir CASE**: `PortastudioCase.registerFutureMachine` y `MachineRegistry` permiten incorporar futuros modelos sin acoplamientos entre emulaciones.
- **Estándar de audio preservado**: `AudioWorklet` como motor primario (`WorkletProcessorCore`), `ScriptProcessorNode` como fallback aislado, DSP en `float32` con continuidad de estado por bloque y grabación/exportación PCM sin compresión a **48 kHz / 24 bits**.

---

## 2. Biblioteca Universal de Efectos (`src/dsp/effects/`)

El motor universal separa por completo los procesadores creativos de estudio respecto a las limitaciones históricas del circuito de cinta. Todos los canales (`CH 1–4`), puntos de inserción (`pre-preamp`, `post-preamp` Access, `pre-eq`, `post-eq`, `pre-fader`, `post-fader`, `pre-record-bus`, `tape-playback`), buses auxiliares/subgrupos, retornos y el bus **Master** pueden insertar, reordenar, hacer bypass y ajustar en tiempo real cualquiera de los **29 procesadores** registrados (cero asignaciones de memoria dentro de `processStereo`):

### Ecualizadores y Filtros
- `hpf-80hz`: Filtro Pasa-Altos (`30–320 Hz`)
- `warm-tilt`: Tilt Analógico Cálido
- `parametric-bus-eq`: EQ Estéreo de Bus (2 Bandas)
- `console-3band-eq`: EQ Clásico de Consola (3 Bandas con medios semiparamétricos)
- `svf-filter`: Filtro Resonante Variable TPT (`LP / BP / HP`)

### Dinámica (con 2 compresores independientes + opto + limitadores + puerta + expansor)
- `simple-compressor`: **Compresor Sencillo** (manejo rápido: Compresión, Velocidad, Ganancia, Mezcla)
- `studio-compressor`: **Compresor VCA Avanzado** (controles independientes de `Threshold`, `Ratio`, `Attack`, `Release`, `Knee`, `Makeup Gain`, `Sidechain HPF` y `Mix`)
- `opto-compressor`: Compresor Óptico LA-Style
- `soft-limiter`: Limitador Analógico Suave (con lookahead opcional)
- `brickwall-limiter`: Limitador Brickwall de Estudio (lookahead 2 ms y ceiling dB)
- `noise-gate`: Puerta de Ruido (`Threshold`, `Attack`, `Hold`, `Release`, `Range`)
- `dynamic-expander`: Expansor Dinámico

### Saturación, Overdrive, Distorsión y Fuzz
- `tape-saturator`: Saturador Armónico Válvula/Cinta
- `tube-overdrive`: Overdrive de Válvula Clásico (triodo asimétrico + tono LP)
- `analog-distortion`: Distorsión Analógica (op-amp/diodo)
- `vintage-fuzz`: Fuzz Vintage de Germanio (con control de bias de transistor)

### Modulación
- `stereo-chorus`: Chorus Estéreo BBD
- `analog-flanger`: Flanger Analógico BBD (peine modulado +/- feedback)
- `optical-phaser`: Phaser Óptico de 4 Etapas en cuadratura L/R
- `tremolo-vibrato`: Tremolo & Vibrato Estéreo (amplitud + retardo modulado)

### Delays, Reverberaciones y Modos Reverse
- `bbd-delay`: Delay Cinta / BBD Analógico
- `digital-pingpong-delay`: Delay Ping-Pong Estéreo L↔R
- `reverse-delay`: **Reverse Delay** (lectura invertida por ventanas cruzadas suaves)
- `spring-reverb`: Reverb de Muelles (Spring)
- `studio-plate-reverb`: Reverb de Placa EMT Estéreo
- `reverse-reverb`: **Reverse Reverb** (nube difusa de envolvente ascendente inversa)

### Procesadores Estéreo e Imagen Espacial
- `stereo-imager`: Procesador Estéreo Mid/Side (Amplitud M/S, Balance, Mono < Hz)
- `haas-spatializer`: Espacializador Haas / Profundidad

---

## 3. Comparativa Calibrada: TASCAM 244 vs TEAC 144

| Subsistema | TASCAM 244 (1982) | TEAC 144 (1979) | Certeza |
| :--- | :--- | :--- | :--- |
| Velocidad nominal de cinta | **3¾ ips** (`9,525 cm/s`, C-60 = 15 min) | **1⅞ ips** (`4,7625 cm/s`, C-60 = 30 min) | `VERIFIED` |
| Pitch / Vari-speed | ±15 % | ±15 % | `VERIFIED` |
| Transporte y retorno | 3 motores + Zero Return (`000`) | Mecánico de teclas piano (sin Zero Return) | `VERIFIED` / `APPROXIMATION` |
| Reducción de ruido (NR) | **DBX Type II** conmutable (`4 enc / 4 dec`) | **Dolby B NR** fijo (`2 enc / 4 dec`) | `VERIFIED` (arquitectura) / `PENDING` (curva banco) |
| Ecualizador de canal | **Paramétrico 2 bandas** (`62–1,5k` / `1k–8k`, `±15 dB`) | **Baxandall Shelving** fijo (`100 Hz / 10 kHz`, `±10 dB`) | `VERIFIED` |
| Preamplificador / Overload | Trim `50 dB`, techo `5,6 V`, OL `+22 dB` | Trim `45 dB`, techo `5,0 V`, OL `+20 dB`, color asimétrico | `VERIFIED` (244) / `APPROXIMATION` (144) |
| Modos de grabación | `SYNC` (máx. 2 pistas) y `4 CH REC` (1–4) | `SYNC` únicamente (máx. 2 pistas; reproducción 4 pistas) | `VERIFIED` |
| AUX y TAPE CUE | AUX estéreo (`LVL + PAN`), submezcla Cue estéreo | AUX mono, monitor Cue mono | `VERIFIED` |
| Cabezal / Diafonía / Cinta | Corte Wallace ~14 kHz, diafonía `< -70 dB` (`~ -73 dB`), SOL/MOL `3¾ ips` | Corte Wallace ~9,6 kHz, diafonía `-65 dB`, histéresis e IM LF→HF a `1⅞ ips` | `APPROXIMATION` / `PENDING` |
