# Estado Actual del Prototipo Consolidado vs. Hardware Histórico (TASCAM 244 / TEAC 144)

Este inventario refleja el estado **consolidado tras la Fase Final del Primer Prototipo** y mantiene explícita la separación entre especificaciones confirmadas (`VERIFIED`), modelado aproximado (`APPROXIMATION`) y mediciones físicas pendientes de banco (`PENDING`).

## 1. Contenedor `CASE` y Motor DSP Unificado (`src/case/`, `src/engine/`, `src/dsp/`)

- **Modelos activos**: exclusivamente **TASCAM 244 (1982)** y **TEAC 144 (1979)** ejecutándose como módulos aislados dentro de `PortastudioCase`.
- **Audio en tiempo real y estándar**:
  - Motor primario: **`AudioWorklet`** (`WorkletProcessorCore` con `Tascam244DspKernel` parametrizado por `PortastudioHardwareConfig`).
  - Fallback compatible: **`ScriptProcessorNode`** aislado cuando `AudioWorklet` no está disponible.
  - Formato PCM sin compresión a **48 kHz / 24 bits** para captura, sesiones y exportación WAV (`wavEncoder.ts`), con DSP interno en `float32` y continuidad exacta de estado entre bloques.
  - Garantía de cero regresión muestra a muestra (`maxDiff === 0`) en el camino calibrado del **TASCAM 244**.
- **Reducción de ruido auténtica por modelo**:
  - **TASCAM 244**: 4 encoders + 4 decoders **DBX Type II** con detector RMS filtrado, seguimiento dependiente de frecuencia/nivel, respuesta a transitorios, modulación de ruido y soporte de descalibración (`referenceTrimDb`). *(Curva medida sobre unidad física marcada `PENDING`)*.
  - **TEAC 144**: **Dolby Type B** permanente (**2 encoders** en buses de grabación L/R y **4 decoders** independientes en reproducción de pistas 1–4) con banda deslizante complementaria (`< 1e-5` de error en bucle encode/decode).
- **Física de cinta, cabezales y circuitos**:
  - Formulaciones CrO₂ `TDK SA` y `Maxell UDXL-II` (70 µs) con saturación diferenciada MOL/SOL, ruido magnético base + ruido de modulación, envejecimiento de almacenamiento y defectos físicos.
  - Modelado adicional en **TEAC 144 (1⅞ ips)** de histéresis magnética, intermodulación flujo grave sobre pérdida HF (`imModulationDepth`), corte Wallace dependiente de velocidad (`~9,6 kHz` @ `1⅞ ips` vs `~14 kHz` @ `3¾ ips`) y diafonía inter-pista `-65 dB` vs `< -70 dB` en 244.
  - Preamplificador calibrado (`+22 dB` OL en 244 vs `+20 dB` OL en 144) y ecualizadores separados por topología (`ParametricEq244 ±15 dB` vs `BaxandallEq144 ±10 dB`).

## 2. Motor Universal de Efectos (`src/dsp/effects/`, `src/routing/`)

- **Biblioteca de 29 procesadores de estudio** con identidad sonora propia y cero asignaciones de memoria en la ruta DSP de tiempo real:
  - EQ (HPF, Tilt cálido, Bus 2 bandas, Consola 3 bandas), Filtro SVF multimodo, Dinámica (Compresor Sencillo, Compresor VCA Avanzado con Attack/Release/Ratio/Threshold/Knee/Makeup/SC HPF, Compresor Óptico, Limitador Suave, Brickwall Limiter, Noise Gate, Expansor Dinámico), Saturación/Drive (Saturador Cinta/Válvula, Tube Overdrive, Analog Distortion, Vintage Fuzz), Modulación (Chorus BBD, Flanger, Optical Phaser, Tremolo/Vibrato), Tiempo (Delay BBD, Ping-Pong Delay, **Reverse Delay**, Spring Reverb, EMT Plate Reverb, **Reverse Reverb**) y Estéreo/Espacial (M/S Imager, Haas Spatializer).
- Cadenas independientes en **CH 1–4** (todos los puntos de inserción virtuales y Access), **Master**, **Subgrupos**, **Buses FX** y **Retornos**, con reordenamiento, bypass individual/cadena, envíos Pre/Post Fader y persistencia completa en sesión portátil.

## 3. Interfaz de Pantalla Única (`src/app/App.tsx`, `src/ui/`)

- **Estética diferenciada por chasis**:
  - **TASCAM 244**: frontal de aluminio cepillado frío, puente grafito oscuro, laterales en nogal aceitado y teclas servo lógicas.
  - **TEAC 144**: frontal satinado champán/plata cálida, puente bronce-grafito, laterales en teca miel y transporte mecánico de teclas tipo piano.
- **Rack Universal Integrado (`UniversalFxDock.tsx`)**: acceso directo en la misma consola a las cadenas de `CH 1–4`, `MASTER` y `ENVÍOS / RETORNOS` con sliders de parámetros en tiempo real, más acceso a la matriz avanzada (`UniversalRoutingDialog.tsx`).

## 4. Elementos marcados explícitamente como `PENDING` (pendientes de medición física)

1. Curva exacta medida en banco de DBX Type II del TASCAM 244 y trim Dolby B del TEAC 144.
2. Longitud efectiva exacta de gap magnético (`effectiveGapMeters` del 244) y frecuencia del oscilador de bias de ambas máquinas.
3. Validación acústica/espectral en laboratorio frente a grabaciones reales de unidad física TASCAM 244 y TEAC 144.
