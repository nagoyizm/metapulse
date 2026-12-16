# CURRENT_STATE — MetaPulse

Actualizado: 2026-11-18 · `main` desplegado en Contabo (commit `97b1391`, PM2 online). Respaldo previo a esta tanda: etiqueta `reels-v2`.

## Funciona (en producción)
- Publicación programada FB/IG con detección de fallos parciales; IA de texto con Gemini 3.x (cadena gratis, salto ante 503); métricas diarias; limpieza de captions.
- Pestaña Marca: perfil, hashtags, **datos de contacto**, **campañas e indicaciones** (fichas con vigencia). **Planificador del mes** → borradores con `plan_context` (enfoque, gancho, ocasión, campaña).
- **Creador por pasos:** 1 Destino y formato · 2 Texto · 3 Imagen del post · 4 Música · 5 Programación y agenda, con insignias de estado y chips de resumen antes de agendar. Asistente IA en el menú "Más herramientas IA". Un solo "Reiniciar".
- **Panel "Imagen del post" (borradores de La Campiña):**
  - "Preparar post" arma, con IA: brief (tema trabajado, ocasión real con calendario de Chile, público, foto a subir, música), 5 titulares sin repetir (memoria de 30), escena con personas chilenas no estereotipadas, **dirección de arte** (paleta/tipografía/acabado elegidos mirando la foto, muestras y selectores editables) y **un solo prompt** = Prompt Maestro v2 + bloque del post.
  - Entradas separadas: **foto de referencia** (solo IA) e **imagen final de Gemini** (la que se publica); "Estampar Logo" junto a la imagen final.
  - **Contacto estampado por MetaPulse** (casilla opcional, reversible; WhatsApp/web/ubicación desde Marca, vacío se omite).
  - Música: mood y palabras clave que abren el buscador existente.
- Otras marcas (Kmarket, Agendio) conservan su flujo anterior y la tarjeta "Imagen sugerida".

- **Estudio de Reels 2.0 (Pestaña Reels, Kmarket y La Campiña):**
  - **Arquitectura desacoplada en 5 pasos:**
    1. *Guion y Fórmula:* Plantillas narrativas (reseña, top 3, atmósfera, promo) o guion personalizado libre + duración objetivo (6 a 25 s).
    2. *Clips Grabados:* Subida múltiple (MP4/MOV/fotos) con barra de progreso XHR en tiempo real (MB/%/velocidad), arrastre drag & drop y descripciones por clip.
    3. *Cortes de Video y Encuadre 9:16:* Secuencia de tomas, inicio en clip original, duración de corte, transiciones dinámicas xfade (*Zoom Dinámico/Punch*, *Slide rápido*, *Flash blanco*, *Paneo suave*, *Disolución*, *Corte directo*). Encuadre horizontal a vertical 9:16 interactivo en la **mini pantalla** mediante botones (Izquierda/Centro/Derecha), zoom slider y arrastre directo con el ratón (pan X/Y libre) sobre el canvas, con soporte de modo `crop` o `blur`.
    4. *Capa de Textos y Efectos Virales:* Overlays de texto flotantes con tiempos independientes (`start` y `end` en segundos globales). Un texto puede abarcar varias tomas y permanecer visible durante transiciones de video. 14 tipografías virales instaladas en el servidor, 5 estilos de cápsula (amarilla viral TikTok, cápsula oscura, borde de impacto Hormozi, resplandor neón, sombra limpia) y 5 efectos de animación (`pop` punch, `fade`, `slide`, `bounce`, `none`). Previsualización instantánea en la mini pantalla y botón "Sugerir textos con IA" (`/api/reel/suggest-texts`) sin alterar los cortes de video.
    5. *Música, Voz y Render:* Locución con Gemini TTS gratuito (Sulafat, Achird, etc.), búsqueda de música libre con ducking automático al hablar la voz, renderizado MP4 1080x1920 con FFmpeg encadenando filtros xfade + drawtext sobre master stream, y guardado directo a borrador de post.
  - **Persistencia local de borrador (`localStorage`):** Guardado automático en `metapulse_reel_studio_draft` para soportar F5 / recargas sin perder clips subidos, encuadres, tomas ni textos.

- **Historias:** `storySlotGuard` separa >=90 min las historias de una misma cuenta (goteo y lote); `node scripts/repair-story-slots.js [--apply]` reordena las ya agendadas.
- **Seguridad:** panel en `https://vmi3557669.taile1b8f4.ts.net` (Tailscale encendido); URL pública solo sirve `/uploads/*`. ufw 22/80/443, SSH solo llave, puerto 3000 local. Ver `docs/decisions.md` > Seguridad.

- **Regla 25 h:** la misma historia no se repite antes de 25 h por cuenta. **Facebook #200 en historias de Kmarket y La Campiña:** el usuario de Meta solo tiene tareas MODERATE/ANALYZE/CREATE_CONTENT en esas páginas; falta darle control total en Business Suite y regenerar el token (Instagram sí publica).
- **Copy IA:** `generateWithGemini` rechaza respuestas con `finishReason` MAX_TOKENS o con razonamiento filtrado (`looksLikeLeakedReasoning`); `maxOutputTokens` 4096. El borrador #301 (La Campiña) quedó con texto roto: regenerarlo.

- **Diseñador de historias (Creador → "Compartir como Historia" → 🎨):** texto gancho en cuadro blanco pegado a la imagen (Gemini lo sugiere; checkbox), ubicación, mención, cuenta regresiva (se recalcula por cada historia agendada) y stickers de emoji (Noto) que el dueño arrastra a su posición. Estático = imagen con borde blanco; animado = video de 7 s con GIF. Historias derivadas ya no llevan sticker de canción (si hay música, solo el audio). Solo imágenes; el diseño no se guarda en borradores ni aplica al lote.

## Reels 2.1 (2026-11-18, en producción, sin prueba del dueño)
- **Vista previa de secuencia** en la mini pantalla ("Ver secuencia", barra de tiempo): tomas con transiciones aproximadas en CSS, textos, frases de voz y música. `buildTimeline()` replica los tiempos del render.
- **Frases de voz (TTS)** con segundo de inicio: agregar/quitar/"Dividir en frases"; render con `adelay`+`amix`. Transición `none` = corte real.
- **Efectos de texto:** `effectIn` (16), `effectLoop` (8), `effectOut` (13) y `speed`; FFmpeg con expresiones por cuadro y capas fantasma (glitch encima del texto). Campo viejo `effect` se migra.
- **La IA mira los clips:** `analyzeClip` manda hasta 12 cuadros a Gemini (`aiService.generateJSONWithImages`), caché `<clip>.analysis.json`; `reviewClips` sugiere gancho/fórmula/duración/planos faltantes; `plan()` usa highlights y encuadre.
- Riesgo: gemini-3.8-flash a veces agota el timeout de 60 s con imágenes; el análisis tarda hasta pasar al siguiente modelo.

## Reel Studio 2.2 (2026-11-20, en producción, sin prueba del dueño en navegador)
- **Editor:** pasos 1–2 fusionados, pestaña Render, línea de tiempo de textos, explorador de música, texto con ajuste de línea y tamaño (ya no se corta).
- **Vista previa liviana:** proxies ffmpeg 480 px/24 fps (`makeProxy`, `uploads/reels/proxy/`, de a uno) y precarga de la siguiente escena. En "Clips y Cortes" el preview reproduce solo el tramo recortado en bucle.
- **Limpieza al descargar el MP4** (no al guardar borrador): `POST /reel/cleanup` borra proxies, voces y (si el dueño acepta) los originales no usados en posts.
- **Voz:** botón "generar texto desde Textos y Efectos"; la instrucción de estilo ya no se pronuncia; acento chileno por defecto; botón "▶ Escuchar" para probar la voz. Voces **Edge TTS** (Catalina/Lorenzo es-CL, sin clave ni cuota; servicio no oficial de Microsoft) por defecto; si Gemini TTS falla (cuota 10/día) cae solo a Edge.
- **Voz clonada local `local:andrea`:** Chatterbox corre en el PC del dueño (RTX 3060), no en Contabo (sin GPU). Contabo la llama por túnel SSH inverso (`127.0.0.1:18765` en Contabo; el 8765 lo usa otro programa). Si el PC o el túnel están caídos, cae a Catalina con aviso. Uso: ejecutar `tools/voz-local/iniciar_voz_local.bat` (abre servidor + túnel; dejar abiertas las ventanas). Entorno en `F:\voces-test\` (venv Python 3.11); referencia de voz `F:\voces-test\voces\andrea.wav`, **no se versiona**. Parámetros: exaggeration 0.45, cfg 0.5, sin exclamaciones, números a palabras.
- Riesgo: confirmar que Andrea sabe y acepta que su voz se clone y se publique en reels.

## Correcciones 2026-11-21 → 2026-12-01 (en producción, sin prueba del dueño en navegador)
- **Historias derivadas con la cuenta del post** (`b5538de`): antes salían sin `account_id` y se publicaban en la "Predeterminada" (p. ej. Kmarket). Detalle en `docs/decisions.md`.
- **Diseñador de historias** (`ce8e5fe`, `storyDesigner.js?v=1.2`): la base es siempre la 1.ª imagen del post (con música saltaba a la 2.ª).
- **Instagram "Media ID is not available"** (`44d1c4c`): el carrusel no esperaba a sus hijos de imagen ni al contenedor padre antes de `media_publish`. Ahora espera a cada hijo y al padre (FINISHED) y `media_publish` reintenta hasta 8 veces (5 s) ante el error 9007/2207027. Post 523 (Kmarket) se reenvió solo a IG y salió bien.
- **Botón "Reintentar"** (`POST /posts/:id/retry`): usaba `CURRENT_TIMESTAMP` (UTC sin zona) y el servidor está en hora de Santiago (-03), así que reprogramaba 3 h en el futuro. Ahora guarda ISO con zona.
- **Selector de cuenta** (`app.js?v=2.9`): se cargaba solo al abrir la pestaña "Hoy"; al recargar (F5) en otra pestaña quedaba en "Cargando cuentas..." y esas pestañas cargaban sin cuenta. Ahora se carga siempre al abrir la app, muestra al instante la última cuenta usada, tiene límite de 12 s y reintenta solo si falla.
- **Gemini saturado / sin cuota** (`aiService.js`, `composer.js?v=4.4`): la clave es del plan gratis (20 solicitudes/día por modelo; `gemini-3.8-flash` y `3.7` se agotaron, renuevan ~05:00 hora Chile) y los demás modelos devolvían "alta demanda" o timeout de 30 s, que se veía crudo como "timeout of 30000ms". Ahora: los modelos que fallan pasan al final de la fila (3 min si saturados, hasta la renovación si sin cuota), errores en español, tope de 70 s en la escena, y "Actualizar escena" arma la escena solo con tus indicaciones (sin mirar la foto) si Gemini no responde, avisándolo. Sin indicaciones escritas no inventa nada: muestra el error.
- **Estampar Logo en Kmarket/Agendio** (`composer.js?v=4.5`): el 2026-10-17 el botón se movió al panel "Imagen del post", que solo existe en La Campiña, y las otras cuentas quedaron sin acceso. Ahora hay un botón propio en la barra de "Archivos Multimedia" (`btn-stamp-logo-media`), visible en todas las cuentas; abre el mismo modal, que prioriza los logos de la cuenta activa.
- **Meta, lo que la API permite:** sin acceso a archivo ni destacadas; `/{ig}/stories` solo historias vivas (24 h); posts/reels donde etiquetan la cuenta sí (`/{ig}/tags`); menciones en historias solo por DM/webhook y requieren `instagram_manage_messages` con Advanced Access (hoy error #10 en Campiña y Kmarket). Propuesta pendiente de respuesta: sección "Etiquetas de clientes".
- Facebook no mezcla video con fotos: un post con video primero + imágenes sale en FB solo con el video (IG sí lo publica como carrusel).
- **Caída de Caddy y publicaciones sin imagen (2026-12-16)**: Caddy (proxy HTTPS público que sirve `/uploads/*` a Meta) llevaba caído desde el 2026-12-10: `tailscale serve` ocupa el 443 de la IP de Tailscale y Caddy intentaba el 443 en todas las IPs ("address already in use"). Los posts con imagen/video fallaban con "Only photo or video can be accepted as media type" / "Missing or invalid image file". Arreglo en el servidor: los sitios públicos del Caddyfile llevan `bind 37.60.235.111` (respaldo `/etc/caddy/Caddyfile.bak_20261216`) y `/etc/systemd/system/caddy.service.d/restart.conf` (Restart=on-failure). En el código: el agendador convierte a JPEG las imágenes WebP/AVIF/HEIC/TIFF/BMP antes de publicar (`imageService.ensureMetaImageFormat`, copia `/uploads/processed/meta_*.jpg`) y `createStoryCard` ya no devuelve la ruta absoluta del disco en reintentos de historias (daba 404 a Meta).

## Novedades 2026-11-05 → 2026-11-18 (ya en producción)
- **Estudio de Reels 2.0 completo:** Separación total de pista de video (Paso 3) y capa de textos (Paso 4).
- **14 Tipografías virales para Reels y TikTok:** Archivo Black, Bangers, Titan One, Righteous, Syne, Bebas Neue, Anton, Montserrat, Poppins, Oswald, Playfair Display, Cinzel, Caveat, Lato (TTF locales en `assets/fonts/` + Google Fonts).
- **Animaciones de texto en Reels:** Pop-in / Punch, Fade suave, Slide up desde abajo y Bounce elástico tanto en CSS en la mini pantalla como en expresiones matemáticas de tiempo en FFmpeg (`alpha` e `y`).
- **Mini pantalla 9:16 interactiva:** Visualización vertical fiel a Reels, encuadre pan/zoom arrastrable con el ratón, botón "Previsualizar" por texto y reproducción sincronizada.
- **Resistencia a F5:** Sesión y borrador de reels persisten en `localStorage`; no se resetea al recargar.

## Pendiente de prueba por el dueño
00. Lo de la sección anterior (oferta, arrastre en calendario, contacto arrastrable, búsqueda de música por tema, actividad) no tiene registro de prueba del dueño.
0. Diseñador de historias en el navegador (arrastrar, tamaño/giro, sugerir con IA, estático y animado) y revisar la historia agendada. (UI, con Gemini real)
1. Borrador de La Campiña → Editar → panel, "Preparar post" y barra de progreso; paleta elegida y "Otra dirección de arte".
2. Subir referencia + imagen final; estampar contacto y logo; quitar contacto.
3. Menú "Más herramientas IA", chips de resumen, tema/ocasión sincronizados con el modal.
4. Prompt v2 en Gemini: titular no cortado en recorte 1:1, sin madera inventada, sin manos/rostros raros, personas no estereotipadas.
5. Completar **dirección** en Marca (La Campiña) para habilitar "Ubicación"; corregir WhatsApp de Agendio (igual al de La Campiña).
6. Nada de lo nuevo se probó con Gemini real ni en navegador: solo humo con modelo simulado.
7. Reel Studio 2.2 en el navegador: vista previa liviana, bucle del tramo recortado, limpieza al descargar, botón de voz desde textos, voces Catalina/Lorenzo y "Andrea (clon, tu PC)" con `iniciar_voz_local.bat` encendido (y apagado, para ver el respaldo a Catalina).

8. Carrusel en IG con video + varias imágenes (con música) y botón "Reintentar" en un post con fallo parcial (debe salir en 1–2 min, no 3 h); diseñador de historias con 3 imágenes + música (debe salir la 1.ª); recargar (F5) estando en Crear/Calendario: el selector de cuenta debe mostrar la cuenta enseguida; "Actualizar escena" con Gemini saturado (debe avisar y usar tus indicaciones); en Kmarket, "Estampar Logo" junto a "Póster 4:5" debe abrir el modal con el logo de Kmarket.
9. Subir una imagen .webp en Kmarket y programarla: debe publicarse en FB e IG (el agendador la convierte a JPEG); verificar que la URL pública `https://metapulse.37-60-235-111.sslip.io/uploads/...` responde 200.

## Decisiones abiertas
- Creador: C8 (esconder botones de diseñar imagen), C11 (panel en pestañas/acordeón), C13 (copiar/abrir Gemini fijos), C14 (pre-escucha de música).
- Botón "Maquetar flyer de La Campiña" quedó dentro de "Subir archivos a mano" (plegado en Campiña).
- Música: Openverse no sirve (solo efectos con licencia pública); la opción real es Jamendo (`jamendo_client_id` gratis, ya soportado).

## Problemas conocidos
- `parseBrief` pone el inicio de la ficha de Año Nuevo en "hoy" en vez de ~6 semanas antes (se corrige a mano).
- Borradores sin `account_id` no se ven si el calendario filtra por cuenta; borradores anteriores a `plan_context` calculan el brief al abrirlos.
- `inboxSyncService` intenta leer DMs cada 90 s y llena el log de permisos (falta desactivarlo).
- Contabo: reels usan ffmpeg del sistema (`apt install ffmpeg`, 6.1 con drawtext); el de ffmpeg-static no trae drawtext. `package-lock.json` modificado y PNG sin seguimiento (no bloquean el pull). Sin fuentes del sistema: el texto sobre imagen usa `assets/fonts/Lato-*.ttf`.

## Respaldos / reversión
Etiquetas git: `prompt-maestro-v1`, `prompt-maestro-v2`, `creador-v1`. Texto del maestro v1 en `docs/backups/prompt-maestro-v1.txt`. Restaurar: `git checkout <etiqueta> -- <archivo>`.

## Próximo paso
Probar lo anterior y decidir C8/C11/C13/C14. Luego fase 2 de imagen: ficha visual por marca, imágenes aprobadas (bucle de calidad) y revisor previo a agendar. Ideas en cola: lote del mes ("preparar todos"), ficha de campaña con campos estructurados (oferta/condiciones/vigencia), analista semanal, reporte mensual para el cliente.
