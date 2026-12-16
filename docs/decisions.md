# Decisiones — MetaPulse

Formato: fecha · decisión · por qué.

## Producto
- **2026-10-14 · Herramienta personal, no multiusuario.** El dueño la usa para sus clientes. Nada de OAuth, registro ni onboarding.
- **2026-10-14 · IA solo gratis.** Prioridad a la capa gratis; avisar antes de cualquier costo.
- **2026-10-15 · DMs fuera de alcance.** Las cuentas son de clientes y ellos manejan sus mensajes. No pedir `pages_messaging` ni `instagram_manage_messages`. El error de DMs en el log es esperado (pendiente: dejar de intentarlo).
- **2026-10-15 · La IA propone, el dueño aprueba.** Sin piloto automático: el planificador crea borradores (`draft`), que el scheduler nunca publica.
- **2026-10-15 · Indicaciones del cliente como fichas con vigencia.** El texto libre del cliente se convierte en fichas (`brand_campaigns`) que se inyectan solas en los prompts mientras están vigentes y se apagan al vencer. La IA no inventa condiciones; lo que falta va a preguntas abiertas.
- **2026-10-15 · Escasez solo si es real.** Las reglas prohíben urgencias falsas. "Últimas cabañas" solo se permite si la ficha tiene `permitirUrgencia` activado. La detección del conflicto es una regex fija, porque la IA no la detectaba sola.
- **2026-10-15 · Contacto por marca en el perfil.** Web/WhatsApp/etc. se configuran en Marca y se inyectan en todos los prompts; el cierre debe incluir web o WhatsApp.

## Imágenes
- **2026-10-15 · Las imágenes editoriales se hacen a mano en la app de Gemini.** Pollinations no da nivel editorial, y la generación de imágenes por API probablemente no es gratis. MetaPulse prepara el brief: concepto, prompt sin texto, foto real a adjuntar, titular y variantes.
- **2026-10-15 · (Reemplazada el 2026-10-16)** La imagen se generaba sin texto; ahora Gemini dibuja el titular y MetaPulse solo estampa contacto/logo.
- **Partir de fotos reales de la marca** cuando sea posible: más editorial y no muestra instalaciones que no existen.

## Técnica
- **2026-10-15 · Migración a Gemini 3.x.** `gemini-2.5-flash`, `2.0` y `1.5` dejaron de responder ("no longer available"). Cadena: 3.8-flash → 3.7-flash → 3.5-flash → 3.1-flash-lite; se salta al siguiente ante 503. Los modelos retirados se filtran aunque estén guardados en ajustes.
- **2026-10-15 · Groq/OpenRouter solo como posible respaldo futuro.** Ninguno supera a Gemini 3.x Flash en español con prompts largos; OpenRouter gratis tiene solo 50 req/día.
- **2026-10-15 · Editar en el Creador = crear nuevo + borrar el borrador.** Reutiliza todo el flujo de guardado (historia, música, marca de agua) sin duplicarlo. `DELETE /posts/:id` no borra archivos de media. Un post `scheduled` editado se cancela en vez de borrarse.
- **2026-10-15 · Métricas propias.** `metricsSyncService` guarda métricas diarias para que la IA imite los posts que mejor funcionaron.
- **2026-10-14 · Detección de páginas con token de usuario de larga duración.**

## Imagen y prompts (La Campiña)
- **2026-10-16 · Flujo:** borrador del plan → panel "Imagen del post" en el Creador → "Preparar post" (un botón) → prompt para Gemini web → imagen final subida → contacto/logo → música → fecha → el dueño revisa y agenda. La IA propone, el dueño decide.
- **Un brief por post** (tema trabajado, ocasión desde calendario de Chile, público, foto a subir, música) guardado en `posts.plan_context`; copy, titulares, escena y prompt lo consumen. Promociones solo si la ficha de campaña tiene `oferta`; nunca inventar cifras.
- **Gemini dibuja el titular** (el texto exacto va entre comillas, con guardas de ortografía). Titulares: 5 opciones por IA, sin caché, con memoria de los últimos 30 usados.
- **Personas en la escena (La Campiña):** rasgos comunes en Chile, sin estereotipos, nunca en primer plano, habitando el espacio. Kmarket y Agendio actúan distinto (otros rubros).
- **Prompt Maestro v2** (mejoras A-G): escena en vez de "madera", precedencia del bloque del post, zonas seguras 1:1, control de calidad, posición libre del titular, oro solo si la paleta lo permite, selección visual unificada (`resolveCampinaVisualSelection`). Respaldo: etiqueta `prompt-maestro-v1`.
- **Dirección de arte elegida por IA** mirando la foto, desde paletas curadas (regla 60/30/10, sin verdes saturados sobre cafés) y tipografías con familias reales; se evitan las últimas 5 paletas; editable en el panel. La foto se reduce a 1280 px antes de enviarla a Gemini.
- **Contacto estampado por MetaPulse, no por Gemini:** Lato (`assets/fonts`) con sharp y `fontfile` (Contabo no tiene fuentes), casilla opcional, reversible, omite lo vacío en Marca.
- **Foto de referencia (IA) separada de la imagen final (publicación).**
- **Creador por pasos:** 1 Destino · 2 Texto · 3 Imagen · 4 Música · 5 Agenda; Asistente IA en menú "Más herramientas IA"; el panel es el único origen de tema/ocasión y de la foto de referencia. Respaldo: etiqueta `creador-v1`.

## Historias
- **2026-10-18 · Stickers "no oficiales" dibujados dentro de la imagen/video.** La API de Instagram no admite stickers nativos (música, encuesta, enlace, mención); terceros como Storrito usan la sesión del usuario (riesgo para la cuenta). Se dibujan en el medio: visuales y no interactivos. Emojis: Noto Emoji de Google (PNG Apache 2.0; GIF animados CC BY 4.0, atribución aquí). Texto del cuadro: Montserrat Medium (OFL), lo más cercano a la fuente de Instagram.
- **2026-10-18 · Historias derivadas sin sticker de canción**; el cuadro blanco con texto gancho (opcional) lo reemplaza. Posiciones guardadas como fracciones del lienzo 1080x1920 para que servidor y vista previa coincidan.
- **2026-10-21 · Máximo de historias en cualquier ventana de 24 h (por cuenta), por defecto 3**, ajustable en Configuración (`max_stories_per_24h`, 1-20). Aplica a goteo, extensión mensual, cuenta siempre viva, lote y historias agendadas directo. Cuenta también las publicadas hace menos de 25 h. Si un horario viola el límite se mueve al hueco libre más cercano (adelante o atrás, pasos de 30 min, 08:00-23:00 Chile), sin ir antes de la hora del post del que deriva ni del momento actual. Botón "Reordenar historias agendadas" (`POST /stories/repair`, solo mueve hacia adelante). Las historias inmediatas ("publicar ahora") no se mueven.
- **2026-10-21 · El lote (Autopilot) ya no estampa el logo por defecto.** Antes reutilizaba `auto_stamp_seal` (pensado para afiches generados con IA) y estampaba sin avisar, duplicando el logo que el dueño posiciona a mano. Ahora hay una casilla propia en el lote (`stamp_logo`), apagada por defecto.
- **2026-10-21 · Lote: lo editado a mano no se pierde al redibujar.** `renderReviewCards` redibujaba desde el modelo y borraba fecha/texto/nombre/casilla Programar editados; ahora `syncCardsToModel()` los guarda en el modelo (`manualDatetime`, `productName`, `content`, `enabled`) antes de cada redibujo (música, formato, volver a imagen).
- **2026-10-21 · Lote: ya no se descartan tarjetas en silencio.** `confirmAndScheduleBatch` ignoraba las tarjetas marcadas "Programar" sin texto o sin fecha válida (el lote del 21/10 perdió el cuarto producto, Kopiko Cappuccino, con su video ya generado). Ahora avisa cuáles faltan y no programa nada hasta completarlas o desmarcarlas.
- **2026-10-21 · Limpieza automática de archivos generados** (`mediaCleanupService`, cada madrugada 04:00 Chile + botón en Configuración + `scripts/cleanup-media.js [--apply]`). Borra de `stories/`, `processed/`, `generated/`, `meta_cache/` y `audio/cache/` lo que supere `media_retention_days` (60 por defecto, ajustado a pedido del dueño: tiene respaldo de las imágenes en su PC; mín. 3; caché de audio mín. 30) Y no lo use ningún borrador/agendado/en proceso/fallido ni post publicado o cancelado hace menos de ese plazo, ni la biblioteca (`media_items`). No toca los archivos sueltos de `uploads/` (biblioteca), sellos ni audio subido.
- **2026-10-22 · Pestaña "Actividad"** (me gusta y comentarios de Instagram). `engagementWatchService` compara cada 5 min los totales de los últimos 30 posts contra `post_metrics` y guarda los aumentos en `engagement_events` (90 días); la primera lectura de un post es base sin evento y las bajas no generan evento. **Meta no entrega quién dio me gusta ni cuándo**, solo totales: el feed muestra "+N desde la última revisión". Los comentarios se piden en vivo al abrir un post. Facebook no está incluido (token con permisos parciales en Kmarket/La Campiña) y el webhook de Meta sigue tras el login (401), por lo que no hay tiempo real verdadero.
- **2026-10-22 · Feed de Actividad con comentarios detallados.** Cuando suben los comentarios de un post, se leen los más recientes (tantos como el aumento) y cada uno entra a `engagement_events` como `kind=comment` con `author`, `text`, `comment_id` (único) y `event_time` (hora real del comentario). Los me gusta siguen como conteo: la API de Meta no entrega quién da me gusta, y no se usarán métodos no oficiales (riesgo de bloqueo de las cuentas).
- **2026-10-29 · Búsqueda de música por tema con filtro de licencia** (`musicThemeService`). Con texto en el buscador de música se busca en "Mi música" (archivos subidos cuyo nombre coincide con el tema), ccMixter (sin clave) y Jamendo (si hay `jamendo_client_id`); Gemini traduce el tema a etiquetas en inglés (límite 7 s, si no responde se usa un diccionario ES->EN). Solo se aceptan licencias CC0, dominio público, CC BY, CC BY-SA y Sampling+; se rechazan NC (no comercial) y ND. Las CC BY exigen crédito: al elegir la pista se agrega al final del texto del post. ccMixter requiere `http` con `maxHeaderSize` grande (axios falla con "Header overflow"). Openverse (audio) no responde desde el servidor y su integración antigua no funciona. Audius NO es libre de derechos (cada artista decide) y solo aparece como respaldo con la etiqueta "revisar licencia". Pixabay Music y Mixkit no tienen API: se descargan a mano y se suben a "Mi música" con el tema en el nombre del archivo.
- **2026-10-29 · El crédito de licencias CC BY ya NO se escribe en el texto del post** (ensuciaba la caption, a pedido del dueño): se copia al portapapeles al elegir la pista, con aviso, para pegarlo en un comentario fijado si quiere cumplirla. Riesgo asumido por el dueño: CC BY exige atribución; sin ella se incumple la licencia (el autor podría pedir retirarla). Las pistas sin crédito son CC0/dominio público y "Mi música" (Pixabay, Mixkit). Audius vuelve a aparecer al final de la búsqueda por tema (sin etiqueta verde) y las búsquedas K-Pop van directo a Audius.
- **2026-10-29 · ccMixter exige Referer propio** (sin él, 403 de 10 bytes): el navegador no puede enviarlo en un `<audio>`, así que la reproducción pasa por `GET /api/music/proxy?url=` (solo https, host ccmixter.org, MP3, con soporte de Range); las pistas llevan `previewUrl` para escuchar y `streamUrl` original para generar el video, y `ensureTrackCached` agrega el Referer al descargar de ccMixter. Jamendo y Audius se reproducen directo.
- **2026-10-29 · Historia diseñada + música.** Orden: primero se compone la imagen (cuadro blanco, texto, etiquetas, stickers estáticos); si hay música y no hay GIF animados, se genera el video con `generateStoryVideo` (imagen fija + audio); si hay GIF animados, `renderDesign` recibe `music` y arma un solo video con GIF + audio (dura lo elegido para la canción, con fundido final de 1 s). Pendiente: diseñar sobre un post que ya es video/reel (hoy el diseñador solo aplica a imágenes).
- **2026-10-29 · El diseñador de historias funciona sobre posts a los que se les puso música.** Al generar el video con música, el Creador reemplaza `mediaFiles[0]` por el MP4 y recuerda la imagen original (`ComposerState.sourceImage` + `sourceImageVideo`); el diseñador usa esa imagen y manda `story_design.imageUrl`; el servidor (`createCrossStoryPost`) la valida (solo `/uploads/*.jpg|png|webp`, sin `..`) y la usa para la historia aunque el post principal sea un video. Si el post es un video subido por el usuario, el diseñador sigue sin aplicar.
- **2026-10-18 · Horarios de historias** separados >=90 min por cuenta (`storySlotGuard`).
- **2026-10-19 · La misma historia no se repite antes de 25 h** (dura 24 h; si no, se ven dos a la vez). Las distintas siguen separadas >=90 min.
- **2026-10-19 · Copy de Gemini: se descarta si llega cortado (MAX_TOKENS) o con razonamiento interno filtrado** ("-> 92 characters. Passes."); cae al texto local del planificador. Causa del borrador #301 de La Campiña roto.

- **2026-10-21 · Editar en el Redactor:** borradores y posts programados/fallidos/cancelados se abren en el Redactor (los publicados siguen con el modal simple). Botón "Guardar como borrador" (actualiza el post editado a `draft` o crea uno con `POST /posts/draft`). Al re-agendar un programado, el original se marca cancelado (comportamiento previo).

- **2026-10-21 · Subida de archivos con progreso:** el Redactor sube con XHR y muestra una tarjeta con barra/%/MB que no se cierra sola; los errores (tamaño, conexión, sesión) se explican. Límite de subida 50 -> 300 MB (reels) y sin corte de 5 min del servidor (`requestTimeout = 0`). Errores de multer ahora son JSON.

## Seguridad
- **2026-10-21 · Contraseñas fuera del código.** Había una contraseña fija en `authService` (y en el historial de git) que se reponía en cada arranque. Ahora el usuario inicial sale de `ADMIN_EMAIL`/`ADMIN_PASSWORD` y la clave se cambia con `scripts/set-password.js` (cierra sesiones). Hay que rotar la clave antigua.
- **2026-10-21 · Capas de la app:** bloqueo de login por IP y por cuenta, IP real vía `trust proxy` loopback (antes se leía X-Forwarded-For falsificable), cookie SameSite=Strict + Secure bajo HTTPS, sesión 14 días, CORS cerrado, cabeceras de seguridad, `HOST` configurable (127.0.0.1 detrás de Caddy).
- **2026-10-21 · HTTPS hecho:** Caddy sirve la app en `https://metapulse.37-60-235-111.sslip.io`; `public_url_base` apunta ahí (Meta descarga las imágenes por esa URL); la app escucha solo en 127.0.0.1 (`HOST` en `.env` del servidor), así el puerto 3000 ya no es accesible desde afuera. Respaldo del Caddyfile en `/root/Caddyfile.bak.*`.
- **2026-10-21 · ufw activo (22/80/443) y SSH solo con llave** (`/etc/ssh/sshd_config.d/00-hardening.conf`). Para entrar desde otro PC: llave nueva por PC añadida a `/root/.ssh/authorized_keys`; si se pierde todo, consola VNC de Contabo.
- **2026-10-21 · VPN Tailscale:** el panel y la API solo se abren por `http://100.126.81.105` (red Tailscale, cifrada por WireGuard; Caddy en esa IP). La URL pública `https://metapulse.37-60-235-111.sslip.io` solo sirve `/uploads/*` (Meta descarga ahí las imágenes) y `/api/webhooks/meta`; el resto da 403. Respaldos del Caddyfile: `/root/Caddyfile.bak*`.
- **2026-10-21 · poleras (Streamlit, docker 8501) privado:** solo por Tailscale en `http://100.126.81.105:8502`; el dominio público da 403. **Freeze Turkey (puerto 8765, Caddy en `37-60-235-111.sslip.io`) sigue público** porque sus equipos sincronizan contra `https://37-60-235-111.sslip.io` (`cloud_sync.py`); cerrarlo exige cambiar esa URL en los clientes.
- **2026-10-21 · HTTPS por Tailscale (`tailscale serve`):** MetaPulse `https://vmi3557669.taile1b8f4.ts.net`, poleras `...:8443`, Freeze Turkey `...:10000` (solo tailnet). Pendiente: cambiar `cloud_server_url` de los clientes de Freeze Turkey a esa URL :10000 y luego cerrar su dominio público en Caddy.
- **2026-10-21 · Freeze Turkey privado:** clientes (PC y celular) migrados a `https://vmi3557669.taile1b8f4.ts.net:10000`; el dominio público `37-60-235-111.sslip.io` da 403. Requiere Tailscale siempre encendido en cada equipo. El API de Freeze Turkey sin token respondía 200 (`strict_token_auth` desactivado): quedó mitigado al ser solo tailnet. Revertir: restaurar `/root/Caddyfile.bak3.*`/`bak4.*`.
- **Pendiente:** 2FA opcional

## Forma de trabajo
- **2026-10-14 · Claude orquesta, agy ejecuta.** Ahorra tokens de Claude; agy usa Gemini.
- **2026-10-15 · Menos pruebas duplicadas.** El subagente no repite pruebas que Claude hará; la UI la prueba el dueño.
- **2026-10-16 · Respuestas breves y concisas** en este proyecto.
- Cada cambio va a `main` y se despliega en Contabo, con respaldo previo de la BD.

## La foto de referencia manda sobre el plan (Campiña)
- Si hay foto de referencia, la escena se adapta a lo que muestra (ignora espacio recomendado que no aparezca), ubica personas solo en zonas libres, devuelve `photoSummary` ("Veo en tu foto") y hay botón "Reanalizar con esta foto" que regenera solo escena y prompt.

## Ubicación libre de los datos de contacto en la imagen
- Botón "📍 Elegir ubicación" (Creador, bloque datos de contacto): modal para arrastrar el texto sobre la imagen, con tamaño, color (auto/claro/oscuro) y fondo suave. El texto de la vista previa lo dibuja el servidor (misma imagen que se estampa). `/media/stamp-contact` acepta `placement {x,y,scale,color,veil}` (y `chip:true` para la vista previa). El botón "Estampar en la imagen" sigue estampando abajo como antes.

## Check "Oferta / promoción" en el Creador (Campiña)
- Check `pip-oferta` junto a Tema/Ocasión: agrega al prompt maestro un bloque de estética de promoción sobria (sello/cinta discreta, sin estilo liquidación, solo datos reales de la oferta, foto protagonista) y pide titulares sobrios sin inventar cifras. Param `isOffer` en `/ai/campina-compose-prompt` y `/ai/campina-prepare-post`.

## Arrastrar borradores entre días del calendario
- En el Planner, los borradores son arrastrables a otro día (mantienen su hora de Chile; PUT /posts/:id con scheduled_at). Solo borradores; no funciona con tacto en celular (HTML5 drag and drop).

## Estudio de Reels 2.0
- **2026-11-18 · Desacoplamiento de Pista de Video y Capa de Textos.**
  - *Por qué:* Los textos de Reels/TikTok no deben estar limitados a los cortes de cámara. Un texto gancho o explicativo debe poder abarcar varios clips y permanecer visible mientras el video de fondo cambia con transiciones (`xfade`). El stepper se divide en 5 pasos claros: 1. Guion y Fórmula ➔ 2. Clips ➔ 3. Cortes de Video y Encuadre 9:16 ➔ 4. Capa de Textos y Efectos ➔ 5. Música, Voz y Render.
- **2026-11-18 · 14 Tipografías Virales locales para Reels (`assets/fonts/`).**
  - *Por qué:* El servidor Contabo no cuenta con fuentes del sistema instaladas. Para que FFmpeg dibuje con fidelidad tipográfica, se almacenan los archivos `.ttf` locales en `assets/fonts/` (Archivo Black, Bangers, Titan One, Righteous, Syne, Bebas Neue, Anton, etc.) y se vinculan a Google Fonts en el frontend.
- **2026-11-18 · Animaciones de texto en FFmpeg mediante expresiones matemáticas en `alpha` e `y`.**
  - *Por qué:* `drawtext` de FFmpeg rechaza funciones dinámicas por fotograma en `fontsize`, pero sí evalúa expresiones en `alpha` e `y`. Se implementaron animaciones de punch/pop-in (`y` elástico + rampa de `alpha`), fade suave, slide-up desde abajo y bounce, calculadas por segundo con retardo acumulativo por renglón.
- **2026-11-18 · Persistencia en localStorage (`metapulse_reel_studio_draft`) para blindar contra F5.**
  - *Por qué:* Las recargas accidentales o F5 provocaban la pérdida de clips subidos, encuadres interactivos y textos. Ahora el estado completo se serializa en el navegador y se restaura sin perder nada.

## Estudio de Reels 2.2 (vista previa y voz)
- **2026-11-20 · Vista previa con copias livianas (proxies).**
  - *Por qué:* los videos originales (4K/60 fps del celular) se pegaban en el navegador. Se generan copias 480 px/24 fps con ffmpeg (una a la vez, caché por hash) solo para previsualizar; el render usa siempre los originales.
- **2026-11-20 · La limpieza de temporales se ofrece al descargar el MP4, no al guardar borrador.**
  - *Por qué:* el borrador es una acción explícita aparte y debe conservar clips y voces. Los originales solo se borran si el dueño acepta y no están en ningún post.
- **2026-11-20 · Voz por defecto: Edge TTS chileno, con respaldo automático desde Gemini TTS.**
  - *Por qué:* Gemini TTS gratis permite ~10 solicitudes/día y rompía el render. Edge (Catalina/Lorenzo es-CL) no tiene clave ni cuota y suena chileno. Es un servicio no oficial de Microsoft: si deja de funcionar, la alternativa es Azure TTS (oficial). La instrucción de estilo no se pronuncia nunca (instrucción separada, control de duración y último intento sin instrucciones).
- **2026-11-20 · Voz clonada con Chatterbox en el PC del dueño, llamada desde Contabo por túnel SSH inverso.**
  - *Por qué:* Contabo no tiene GPU y entrenar una voz chilena propia necesitaría 30–60 min de grabaciones de una persona concreta, que no hay. Con una muestra de 31 s, Chatterbox multilingüe con poco énfasis (exaggeration 0.45, cfg 0.5) y puntuación sobria sonó mejor y más chileno que niveles "comerciales" altos (entonación caribeña) o que la conversión de voz con fuente Catalina. El túnel (`127.0.0.1:18765` solo en Contabo) mantiene el flujo del editor igual; sin PC o sin túnel cae a Catalina. La voz de referencia no se versiona.

## Historias derivadas siempre con la cuenta del post
- **2026-11-21 · Las historias creadas con "compartir también como Historia" heredan la cuenta ya resuelta del post (`finalAccountId`/`finalAccountName`), no la cruda del formulario.**
  - *Por qué:* `POST /posts` resuelve la cuenta (cuerpo → cabecera `x-account-id` → predeterminada) pero pasaba a `createCrossStoryPost` solo la del cuerpo. Con clientes que mandan la cuenta por cabecera (Reel Studio), las historias quedaban sin `account_id` y el agendador las publicaba en "Predeterminada" = `meta_page_id`, que cambia cada vez que se elige otra cuenta en el selector. Una historia de Campiña pudo salir en Kmarket (historias 466 y 467, 2026-11-19 y 2026-11-21). Se repararon a mano las 468–471 que seguían agendadas.

## Diseñador de historias: la base es siempre la primera imagen del post
- **2026-12-01 · `firstImageUrl()` revisa primero el video generado con música y devuelve su imagen de origen (`sourceImage`); recién después busca la primera imagen.**
  - *Por qué:* al ponerle música a un post con varias imágenes, la 1.ª pasa a ser un video en `mediaFiles[0]`; el buscador de "primera imagen no-video" saltaba a la 2.ª imagen y el diseño de la historia (y la historia agendada) salía con la imagen equivocada. Además `refreshBase` descarta respuestas viejas del servidor.

## Instagram: esperar al contenedor padre del carrusel y reintentar media_publish
- **2026-12-01 · `createCarouselContainer` espera a cada hijo (imagen o video) y al contenedor padre hasta `FINISHED`; `media_publish` pasa por `publishInstagramContainer`, que reintenta ante "Media ID is not available" (código 9007 / subcódigo 2207027).**
  - *Por qué:* un carrusel con video + 7 imágenes (post 523, Kmarket) agotó los 3 reintentos del agendador con ese error: el contenedor padre seguía `IN_PROGRESS` (en la prueba tardó 2 consultas de 3 s) cuando se publicaba. Reintentar el post completo no sirve si la causa es la espera.
- **2026-12-01 · Las fechas de agendado se guardan en ISO con zona, nunca con `CURRENT_TIMESTAMP`.**
  - *Por qué:* el agendador lee `scheduled_at` con `new Date()`; un texto `YYYY-MM-DD HH:MM:SS` (UTC sin zona) se interpreta como hora local, y Contabo está en America/Santiago (-03), 3 h en el futuro. `POST /posts/:id/retry` lo hacía y el reintento "inmediato" tardaba 3 h.

## Selector de cuenta independiente de la pestaña
- **2026-12-01 · El selector global de cuenta se carga al iniciar la app (no desde `loadDashboardStatus`), parte con la última cuenta guardada en el navegador y reintenta si Meta no responde.**
  - *Por qué:* solo la pestaña "Hoy" lo llenaba; al recargar en otra pestaña quedaba en "Cargando cuentas..." y `getActiveAccount()` devolvía null, así que Calendario/Crear cargaban sin cuenta (riesgo de mezclar cuentas). `/api/meta/accounts` consulta a Meta en vivo (~0,5 s) y antes no tenía límite de tiempo ni reintento.

## Gemini: orden de modelos según su salud y respaldo local de la escena
- **2026-12-02 · `sanitizeGeminiModels` ordena los modelos por salud: primero los sanos, luego los que fallaron hace < 3 min (saturación/timeout) y al final los con cuota agotada hasta que renueve (se lee del 429: "retry in Xh").**
  - *Por qué:* con la clave gratis cada modelo tiene tope diario (20/día) y a ratos todos responden "alta demanda"; la fila fija gastaba hasta 30 s por modelo caído en cada clic y terminaba mostrando "timeout of 30000ms exceeded". Los errores finales ahora son en español (`geminiFailure`).
- **2026-12-02 · Si Gemini no está disponible, `buildCampinaSceneDirective` arma la directiva solo con situación/personas/acción escritas por el usuario (`fallback: true`) y lo avisa; sin indicaciones escritas no inventa nada.**
  - *Por qué:* "Actualizar escena" es justo el caso en que el usuario ya dijo qué quiere; dejarlo sin resultado por una caída de Google no aporta. La escena local no analiza la foto, así que no reemplaza el resumen ni el razonamiento anteriores.

## Estampar Logo disponible en todas las cuentas del creador
- **2026-12-05 · El botón "Estampar Logo" vive también en la barra general de "Archivos Multimedia" (`btn-stamp-logo-media`), no solo en el panel de La Campiña.**
  - *Por qué:* el 2026-10-17 (`c82e00b`) se movió dentro de "Imagen del post", que `updateBaseImageVisibility`/`composer.js` solo muestra para La Campiña; Kmarket y Agendio perdieron el acceso sin aviso. Cualquier panel o botón específico de una marca debe tener su equivalente general si la función aplica a todas.

## Caddy atado a la IP pública y conversión a JPEG antes de publicar
- **2026-12-16 · Los sitios públicos de Caddy llevan `bind 37.60.235.111` y el servicio se reinicia solo (`Restart=on-failure`).**
  - *Por qué:* `tailscale serve` toma el 443 en la IP de Tailscale; un Caddy sin `bind` pide el 443 en `0.0.0.0` y falla con "address already in use", dejando a Meta sin poder bajar imágenes (todas las publicaciones con medios fallan). Un fallo de arranque no debe dejar el servicio muerto días.
- **2026-12-16 · El agendador convierte a JPEG cualquier imagen local WebP/AVIF/HEIC/TIFF/BMP antes de publicar (no en la subida).**
  - *Por qué:* Instagram solo garantiza JPEG (y FB no lista WebP); el original se conserva para el resto de la app y la copia `meta_*.jpg` queda en `/uploads/processed/`. PNG y JPG no se tocan.
