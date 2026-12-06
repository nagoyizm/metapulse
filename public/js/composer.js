// =============================================================================
// MetaPulse Composer & Mockup Live Controller
// =============================================================================

const ComposerState = window.ComposerState = {
  mediaFiles: [], // Array de URLs locales/públicas
  selectedWatermarkId: null,
  activePreview: 'fb'
};

function isVideoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  return /\.(mp4|mov|webm|avi|m4v|mkv)$/i.test(clean);
}

function setInputValue(id, val = '') {
  const el = document.getElementById(id);
  if (el) el.value = val;
}

function setElementDisplay(id, display = 'none') {
  const el = document.getElementById(id);
  if (el) el.style.display = display;
}

function setElementText(id, text = '') {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setElementHtml(id, html = '') {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function setElementSrc(id, src = '') {
  const el = document.getElementById(id);
  if (el) el.src = src;
}

function setCheckboxState(id, checked = false) {
  const el = document.getElementById(id);
  if (el) el.checked = checked;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function renderCarouselSlideItem(s) {
  return `
    <div style="background:var(--bg-surface); padding:8px 10px; border-radius:4px; border-left:3px solid var(--primary); font-size:0.78rem;">
      <div style="display:flex; justify-content:space-between; font-weight:700; color:var(--primary); margin-bottom:2px;">
        <span>Slide ${s.slideNumber}: ${s.headline || ''}</span>
      </div>
      <div style="color:var(--text-secondary); margin-bottom:3px;">${s.subtext || ''}</div>
      <div style="font-size:0.72rem; color:var(--text-muted); font-style:italic;">📸 Visual: ${s.visualIdea || ''}</div>
    </div>
  `;
}

function formatProductDetailsText(data) {
  if (!data) return '';
  const details = [];
  if (data.brand) details.push(`Marca: ${data.brand}`);
  if (data.origin) details.push(`Origen: ${data.origin}`);
  if (data.flavorNotes) details.push(`Notas de sabor: ${data.flavorNotes}`);
  const extraDesc = data.description || data.details;
  if (extraDesc && extraDesc !== data.flavorNotes) details.push(extraDesc);
  return details.join('\n');
}

document.addEventListener('DOMContentLoaded', () => {
  const postContent = document.getElementById('post-content');
  const postTitle = document.getElementById('post-title');
  const counterFb = document.getElementById('counter-fb');
  const counterIg = document.getElementById('counter-ig');
  const mediaDropzone = document.getElementById('media-dropzone');
  const mediaFileInput = document.getElementById('media-file-input');
  const mediaPreviewGrid = document.getElementById('media-preview-grid');
  const btnSubmitPost = document.getElementById('btn-submit-post');
  const btnSubmitText = document.getElementById('btn-submit-post-text');
  const btnClearComposer = document.getElementById('btn-clear-composer');
  const btnResetComposerTop = document.getElementById('btn-reset-composer-top');

  // Preview elements
  const mockFbText = document.getElementById('mock-fb-text');
  const mockIgText = document.getElementById('mock-ig-text');
  const mockStoryText = document.getElementById('mock-story-text');
  const mockFbMedia = document.getElementById('mock-fb-media');
  const mockIgMedia = document.getElementById('mock-ig-media');
  const mockStoryMedia = document.getElementById('mock-story-media');
  const mockFbName = document.getElementById('mock-fb-name');
  const mockIgName = document.getElementById('mock-ig-name');
  const mockIgNameBody = document.getElementById('mock-ig-name-body');
  const mockStoryName = document.getElementById('mock-story-name');

  // 1. Actualización de contadores de caracteres y vista previa en tiempo real
  function updateLivePreviews() {
    const text = postContent.value;
    const fbLen = text.length;
    const igLen = text.length;

    // Contadores
    counterFb.textContent = `FB: ${fbLen}`;
    counterIg.textContent = `IG: ${igLen} / 2200`;
    if (igLen > 2200) {
      counterIg.classList.add('text-rose');
    } else {
      counterIg.classList.remove('text-rose');
    }

    // Texto en maquetas
    const defaultText = 'Escribe tu texto en el composer para verlo aquí...';
    mockFbText.textContent = text || defaultText;
    mockIgText.textContent = text || defaultText;
    if (text) {
      mockStoryText.textContent = text;
      mockStoryText.style.display = 'block';
    } else {
      mockStoryText.style.display = 'none';
    }

    // Nombres de usuario en maquetas desde AppState
    const pageName = AppState.config.pageName || 'Mi Negocio / Página';
    const igUsername = AppState.config.instagramUsername || 'mi_cuenta_oficial';

    mockFbName.textContent = pageName;
    mockIgName.textContent = igUsername;
    mockIgNameBody.textContent = igUsername;
    mockStoryName.textContent = igUsername;

    // Actualización de Media en maquetas
    if (ComposerState.mediaFiles.length > 0) {
      const firstMedia = ComposerState.mediaFiles[0];
      const isVideo = isVideoUrl(firstMedia);

      const mediaHtml = isVideo
        ? `<video src="${firstMedia}" controls autoplay muted loop style="width:100%;height:100%;object-fit:cover;"></video>`
        : `<img src="${firstMedia}" alt="Preview">`;

      mockFbMedia.innerHTML = mediaHtml;
      mockIgMedia.innerHTML = mediaHtml;
      mockStoryMedia.innerHTML = mediaHtml;
    } else {
      mockFbMedia.innerHTML = '<div class="media-placeholder">Sin imagen seleccionada</div>';
      mockIgMedia.innerHTML = '<div class="media-placeholder">Sin imagen seleccionada</div>';
      mockStoryMedia.innerHTML = '<div class="media-placeholder">Imagen de Historia (9:16)</div>';
    }

    // 2026 Skills: Barómetro de Gancho (<125 car) y Guardarraíles de Marca
    updateHookBarometer(text);
    updateBrandGuardrails(text);
    if (typeof updateComposerProgress === 'function') updateComposerProgress();
  }

  // Barómetro de Gancho Instagram (Regla 125 caracteres antes del corte "...más")
  function updateHookBarometer(text = '') {
    const bar = document.getElementById('hook-progress-bar');
    const charCountEl = document.getElementById('hook-char-count');
    const statusTextEl = document.getElementById('hook-status-text');
    const iconEl = document.getElementById('hook-status-icon');
    if (!bar || !charCountEl || !statusTextEl) return;

    const trimmed = text.trim();
    if (!trimmed) {
      bar.style.width = '0%';
      bar.style.background = 'var(--text-muted)';
      charCountEl.textContent = '0 / 125';
      statusTextEl.textContent = 'Escribe las 2 primeras líneas para detener el scroll...';
      if (iconEl) iconEl.textContent = '🎯';
      return;
    }

    const firstLine = trimmed.split('\n')[0].trim();
    const hookSample = firstLine.length <= 125 ? firstLine : firstLine.slice(0, 125);
    const hookLen = hookSample.length;
    const pct = Math.min(100, Math.round((hookLen / 125) * 100));

    bar.style.width = `${pct}%`;
    charCountEl.textContent = `${hookLen} / 125`;

    const hasQuestion = /[?¿]/.test(hookSample);
    const hasExclamation = /[!¡]/.test(hookSample);
    const hasNumber = /\d+/.test(hookSample);

    if (hookLen < 25) {
      bar.style.background = '#f59e0b';
      statusTextEl.textContent = 'Gancho muy breve: agrega curiosidad, dolor o beneficio';
      if (iconEl) iconEl.textContent = '⏳';
    } else if (firstLine.length > 125) {
      bar.style.background = '#ef4444';
      statusTextEl.textContent = '⚠️ Instagram cortará aquí con "...más". Pon lo crucial al inicio';
      if (iconEl) iconEl.textContent = '✂️';
    } else {
      bar.style.background = '#10b981';
      let praise = '🎯 Gancho óptimo antes del corte';
      if (hasQuestion) praise += ' (con pregunta)';
      else if (hasExclamation) praise += ' (con impacto)';
      else if (hasNumber) praise += ' (con cifra)';
      statusTextEl.textContent = praise;
      if (iconEl) iconEl.textContent = '🔥';
    }
  }

  // Guardarraíles de Marca en Vivo (Previene errores de CM y afirmaciones falsas)
  function updateBrandGuardrails(text = '') {
    const banner = document.getElementById('brand-guardrail-banner');
    const msgEl = document.getElementById('brand-guardrail-msg');
    const iconEl = document.getElementById('brand-guardrail-icon');
    if (!banner || !msgEl) return;

    const brand = (AppState.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
    const isCampina = brand.includes('campiña') || brand.includes('campina') || brand.includes('cabaña') || brand.includes('cabana');
    const isKmarket = brand.includes('kmarket');
    const isAgendio = brand.includes('agendio') || (AppState.config?.instagramUsername || '').toLowerCase().includes('agendio') || (AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id')) === '1236967112842449';

    const lower = text.toLowerCase();

    // 1. Guardarraíl La Campiña: CERO tinajas
    if (isCampina && /\b(tinaja|tinajas|hot\s*tub|hottub|jacuzzi)\b/i.test(lower)) {
      banner.style.display = 'flex';
      banner.style.background = 'rgba(239, 68, 68, 0.12)';
      banner.style.border = '1px solid rgba(239, 68, 68, 0.35)';
      banner.style.color = '#ef4444';
      if (iconEl) iconEl.textContent = '🚫';
      msgEl.innerHTML = '<strong>Regla estricta Cabañas La Campiña:</strong> Este complejo <u>NO cuenta con tinajas</u> ni hot tubs. Elimina esta mención para evitar quejas de clientes.';
      return;
    }

    // 2. Guardarraíl Kmarket: CERO carnicería / carbón
    if (isKmarket && /\b(carne\s*fresca|carne\s*cruda|carnicer[ií]a|asado\s*familiar|carb[oó]n\b)/i.test(lower)) {
      banner.style.display = 'flex';
      banner.style.background = 'rgba(245, 158, 11, 0.12)';
      banner.style.border = '1px solid rgba(245, 158, 11, 0.35)';
      banner.style.color = '#f59e0b';
      if (iconEl) iconEl.textContent = '⚠️';
      msgEl.innerHTML = '<strong>Alerta Kmarket Algarrobo:</strong> Es una tienda de abarrotes y snacks coreanos empaquetados, no una carnicería. Verifica no confundir con productos frescos locales.';
      return;
    }

    // 3. Guardarraíl Agendio: Enfoque B2B Propietarios
    if (isAgendio && /\b(turista|turistas|ven\s*a\s*descansar|reserva\s*tu\s*caba[ñn]a\s*este\s*fin|escapada\s*rom[aá]ntica)\b/i.test(lower)) {
      banner.style.display = 'flex';
      banner.style.background = 'rgba(59, 130, 246, 0.12)';
      banner.style.border = '1px solid rgba(59, 130, 246, 0.35)';
      banner.style.color = '#3b82f6';
      if (iconEl) iconEl.textContent = '💡';
      msgEl.innerHTML = '<strong>Recordatorio Agendio B2B:</strong> El público objetivo son administradores y dueños de cabañas, no turistas. Revisa que el enfoque sea solucionar reservas y desorden manual.';
      return;
    }

    // Sin inconsistencias detectadas
    banner.style.display = 'none';
  }

  // Adaptación Camaleónica del Composer a la Marca Activa (Hashtags de Nicho y CTAs 1-Clic)
  function adaptComposerToActiveBrand() {
    const brand = (AppState.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
    const igUser = (AppState.config?.instagramUsername || '').toLowerCase();
    const activeAccId = AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id') || '';

    const isAgendio = brand.includes('agendio') || igUser.includes('agendio') || activeAccId === '1236967112842449';
    const isKmarket = brand.includes('kmarket');
    const isCampina = brand.includes('campiña') || brand.includes('campina') || brand.includes('cabaña') || brand.includes('cabana');

    const ctaContainer = document.getElementById('brand-cta-chips-list');
    const tagsContainer = document.getElementById('brand-hashtags-list');

    // 1. Inyectores de CTA 1-Clic
    let ctas = [];
    if (isCampina) {
      ctas = [
        { label: '📲 WhatsApp Directo', text: '\n\n🌲 Reserva directa al WhatsApp +56 9 7900 4253 (enlace en el perfil). ¡Cupos limitados para este fin de semana!' },
        { label: '🥩 Quinchos Privados', text: '\n\n🌿 Cada cabaña cuenta con quincho privado para tu asado familiar. ¡Consulta disponibilidad directo al WhatsApp!' },
        { label: '📍 Ubicación Algarrobo', text: '\n\n📍 Te esperamos en Cabañas La Campiña, Algarrobo. Naturaleza, tranquilidad y desconexión a pasos del bosque.' }
      ];
    } else if (isKmarket) {
      ctas = [
        { label: '📍 Visítanos en El Boldo 366', text: '\n\n📍 Encuéntranos en El Boldo 366, local 13 (Espacio Algarrobo). ¡Te esperamos de lunes a domingo con lo mejor de Corea!' },
        { label: '🍜 Etiqueta a un Amigo', text: '\n\n👇 Etiqueta en comentarios con quién vas a venir a probar este antojo hoy mismo.' },
        { label: '⚡ Stock Limitado', text: '\n\n🔥 ¡Unidades limitadas en tienda física! Pásate antes de que se agote tu favorito.' }
      ];
    } else if (isAgendio) {
      ctas = [
        { label: '📅 Agendar Demo 15m', text: '\n\n👉 Escríbenos al DM o ingresa a agendio.cl para agendar tu demo personalizada de 15 minutos sin costo.' },
        { label: '💬 Comenta "DEMO"', text: '\n\n👇 Comenta "DEMO" y te enviamos el enlace directo a tu bandeja de entrada para probar Agendio.' },
        { label: '🚫 Cero Comisiones OTAs', text: '\n\n💡 Deja de pagar hasta 18% en comisiones a plataformas. Centraliza tus reservas directas con tu propio motor Agendio.' }
      ];
    } else {
      ctas = [
        { label: '📩 Escríbenos al DM', text: '\n\n📩 ¡Escríbenos por mensaje directo para más información y responder todas tus dudas!' },
        { label: '🔗 Enlace en Bio', text: '\n\n🔗 Conoce más ingresando al enlace directo en nuestro perfil.' }
      ];
    }

    if (ctaContainer) {
      ctaContainer.innerHTML = ctas.map(c => `
        <button type="button" class="cta-chip" data-cta="${encodeURIComponent(c.text)}">
          ${c.label}
        </button>
      `).join('');

      ctaContainer.querySelectorAll('.cta-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          const insertText = decodeURIComponent(btn.dataset.cta);
          if (!postContent.value.includes(insertText.trim())) {
            postContent.value = (postContent.value ? `${postContent.value.trim()}\n${insertText}` : insertText.trim()).trim();
            updateLivePreviews();
            showToast('CTA inyectado al final del copy', 'success');
          } else {
            showToast('El CTA ya está incluido en el texto', 'info');
          }
        });
      });
    }

    // 2. Hashtags contextuales de nicho
    let tags = [];
    if (isCampina) {
      tags = ['#cabañasalgarrobo', '#algarrobo', '#escapadaschile', '#turismochile', '#quinchoprivado', '#descansoenfamilia', '#findesemana'];
    } else if (isKmarket) {
      tags = ['#kmarketalgarrobo', '#ramencoreano', '#snackscoreanos', '#comidacoreana', '#algarrobo', '#kfoodchile', '#antojoscoreanos'];
    } else if (isAgendio) {
      tags = ['#agendio', '#cabañaschile', '#hostaleschile', '#gestionhotelera', '#softwareturismo', '#hotelerosdechile', '#reservasdirectas'];
    } else {
      tags = ['#marketingdigital', '#redessociales', '#emprendimiento', '#negocios', '#chile'];
    }

    if (tagsContainer) {
      tagsContainer.innerHTML = tags.map(t => `<button type="button" class="tag-chip" data-tag="${t}">${t}</button>`).join('');
      tagsContainer.querySelectorAll('.tag-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const tag = chip.dataset.tag;
          if (!postContent.value.includes(tag)) {
            postContent.value = postContent.value ? `${postContent.value} ${tag}` : tag;
            updateLivePreviews();
          }
        });
      });
    }

    // 3. Sincronizar botones de cabecera multimedia
    if (typeof updateBaseImageVisibility === 'function') {
      updateBaseImageVisibility();
    }
  }

  window.adaptComposerToActiveBrand = adaptComposerToActiveBrand;

  window.updateComposerPreviews = updateLivePreviews;
  window.updateLivePreviews = updateLivePreviews;

  // 5. Pestañas de Vista Previa (Facebook / Instagram / Story)
  function switchPreviewTab(target) {
    document.querySelectorAll('.preview-tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.preview === target);
    });
    document.querySelectorAll('.mockup').forEach(m => {
      const isActive = m.id === `mockup-${target}`;
      m.classList.toggle('active', isActive);
      if (!isActive) {
        m.querySelectorAll('video').forEach(v => {
          v.muted = true;
          try { v.pause(); } catch (_) {}
        });
      }
    });
    ComposerState.activePreview = target;
  }

  // 6. Subida de Archivos Multimedia (Drag & Drop + Input)
  function buildUploadFormData(files) {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }
    const activeAccountSelect = document.getElementById('global-account-select');
    if (activeAccountSelect?.value) {
      formData.append('account_id', activeAccountSelect.value);
      const opt = activeAccountSelect.options[activeAccountSelect.selectedIndex];
      if (opt) {
        formData.append('account_name', opt.dataset.name || '');
      }
    }
    return formData;
  }

  function applyUploadedMediaFiles(items) {
    items.forEach(item => ComposerState.mediaFiles.push(item.url));
    renderMediaPreviews();
    updateLivePreviews();
    if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
    if (window.loadMediaGallery) window.loadMediaGallery();
    const wmBtn = document.getElementById('btn-watermark-overlay');
    if (wmBtn) wmBtn.style.display = 'inline-flex';
    if (typeof window.syncStorySectionsVisibility === 'function') {
      window.syncStorySectionsVisibility();
    }
  }

  // Tarjeta flotante con el progreso de la subida (barra, %, MB) que no desaparece sola mientras sube
  function getUploadCard() {
    let card = document.getElementById('upload-progress-card');
    if (!card) {
      card = document.createElement('div');
      card.id = 'upload-progress-card';
      card.style.cssText = 'position:fixed; right:16px; bottom:16px; z-index:3000; width:min(340px, calc(100vw - 32px)); background:var(--bg-card, #1e293b); color:var(--text-primary, #f1f5f9); border:1px solid rgba(148,163,184,0.35); border-radius:10px; padding:12px 14px; box-shadow:0 8px 28px rgba(0,0,0,0.35); font-size:0.82rem;';
      card.innerHTML = '<div style="display:flex; justify-content:space-between; gap:8px;"><strong id="upload-card-title" style="word-break:break-all;"></strong><button type="button" id="upload-card-close" aria-label="Cerrar" style="background:none;border:none;color:inherit;cursor:pointer;font-size:1.1rem;line-height:1;display:none;">&times;</button></div><div style="height:8px; background:rgba(148,163,184,0.25); border-radius:4px; margin:8px 0 6px; overflow:hidden;"><div id="upload-card-bar" style="height:100%; width:0%; background:var(--primary, #cc8800); transition:width 0.15s;"></div></div><div id="upload-card-text" style="color:var(--text-secondary, #94a3b8);"></div>';
      document.body.appendChild(card);
      card.querySelector('#upload-card-close').onclick = () => card.remove();
    }
    return card;
  }

  function fmtMB(bytes) {
    return (bytes / (1024 * 1024)).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  }

  function xhrUpload(formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/media/upload');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
      xhr.upload.onload = () => onProgress(null, null);
      xhr.onerror = () => reject(new Error('Se cortó la conexión. Revisa que Tailscale siga conectado y vuelve a intentar.'));
      xhr.onabort = () => reject(new Error('Subida cancelada'));
      xhr.onload = () => {
        let json = null;
        try { json = JSON.parse(xhr.responseText); } catch (_) { /* respuesta no JSON */ }
        if (json) return resolve(json);
        if (xhr.status === 401) return reject(new Error('Tu sesión expiró. Recarga la página e inicia sesión.'));
        if (xhr.status === 413) return reject(new Error('El archivo es demasiado grande.'));
        reject(new Error('El servidor respondió con error ' + xhr.status));
      };
      xhr.send(formData);
    });
  }

  async function handleFileUpload(files) {
    const list = Array.from(files);
    const total = list.reduce((a, f) => a + f.size, 0);
    const tooBig = list.find(f => f.size > 300 * 1024 * 1024);
    if (tooBig) {
      showToast(`"${tooBig.name}" pesa ${fmtMB(tooBig.size)} y el límite es 300 MB. Comprímelo y vuelve a subirlo.`, 'error', 7000);
      return;
    }
    const formData = buildUploadFormData(list);
    const card = getUploadCard();
    const titleEl = card.querySelector('#upload-card-title');
    const barEl = card.querySelector('#upload-card-bar');
    const textEl = card.querySelector('#upload-card-text');
    const closeEl = card.querySelector('#upload-card-close');
    titleEl.textContent = list.length === 1 ? 'Subiendo ' + list[0].name : `Subiendo ${list.length} archivos`;
    barEl.style.background = 'var(--primary, #cc8800)';
    barEl.style.width = '0%';
    textEl.textContent = 'Preparando… (' + fmtMB(total) + ')';
    closeEl.style.display = 'none';

    try {
      const json = await xhrUpload(formData, (loaded, all) => {
        if (loaded === null) {
          barEl.style.width = '100%';
          textEl.textContent = 'Enviado. El servidor lo está procesando…';
          return;
        }
        const pct = Math.round((loaded / all) * 100);
        barEl.style.width = pct + '%';
        textEl.textContent = `${pct}% · ${fmtMB(loaded)} de ${fmtMB(all)}`;
      });
      if (json.success) {
        applyUploadedMediaFiles(json.data);
        titleEl.textContent = '✅ ' + (list.length === 1 ? 'Archivo subido' : 'Archivos subidos');
        textEl.textContent = 'Listo, ya aparece en tu publicación.';
        setTimeout(() => { if (card.isConnected) card.remove(); }, 3500);
      } else {
        throw new Error(json.error || 'Error desconocido');
      }
    } catch (err) {
      titleEl.textContent = '❌ No se pudo subir';
      barEl.style.background = '#ef4444';
      textEl.textContent = err.message;
      closeEl.style.display = 'block';
      showToast('Error subiendo: ' + err.message, 'error', 7000);
    }
  }

  function handleComposerClipboardPaste(e) {
    const targetTag = e.target?.tagName?.toLowerCase();
    if (targetTag === 'textarea' || (targetTag === 'input' && e.target?.type !== 'file')) {
      const hasFiles = e.clipboardData?.files && e.clipboardData.files.length > 0;
      if (!hasFiles) return;
    }

    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      handleFileUpload(imageFiles);
      showToast('📋 Imagen pegada desde el portapapeles y cargada al Composer', 'success');
    }
  }

  function renderMediaPreviews() {
    mediaPreviewGrid.innerHTML = '';
    ComposerState.mediaFiles.forEach((url, idx) => {
      const isVideo = isVideoUrl(url);
      const div = document.createElement('div');
      div.className = 'media-preview-item';
      div.innerHTML = `
        ${isVideo ? `<video src="${url}"></video>` : `<img src="${url}" alt="media">`}
        <button class="media-remove-btn" title="Eliminar" data-index="${idx}">&times;</button>
      `;
      div.querySelector('.media-remove-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        ComposerState.mediaFiles.splice(idx, 1);
        renderMediaPreviews();
        updateLivePreviews();
        if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
      });
      mediaPreviewGrid.appendChild(div);
    });
    if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
    updateGeminiCardVisibility();
    if (typeof updateComposerProgress === 'function') updateComposerProgress();
  }

  function updateGeminiCardVisibility() {
    const card = document.getElementById('composer-gemini-prompt-card');
    if (!card) return;
    const pipPanel = document.getElementById('composer-post-image-panel');
    if (pipPanel && pipPanel.style.display !== 'none') {
      card.style.display = 'none';
      return;
    }
    if (ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0) {
      card.style.display = 'none';
    } else {
      card.style.display = 'block';
    }
  }

  window.renderMediaPreviews = renderMediaPreviews;
  window.setComposerMedia = function(urls) {
    ComposerState.mediaFiles = Array.isArray(urls) ? [...urls] : [urls];
    renderMediaPreviews();
    updateLivePreviews();
    if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
    updateGeminiCardVisibility();
  };

  // 6.b Generador Directo de Imágenes IA (Flux / Pollinations / Gemini)
  const chkUseAiImage = document.getElementById('chk-use-ai-image');
  const aiImageControls = document.getElementById('ai-image-controls');
  const btnTriggerDirectImage = document.getElementById('btn-trigger-direct-image');
  const aiImageFormatSelect = document.getElementById('ai-image-format-select');
  const chkUseBaseImage = document.getElementById('chk-use-base-image');
  const btnRedesignWithFlux = document.getElementById('btn-redesign-with-flux');
  const btnCreateAdPoster = document.getElementById('btn-create-ad-poster');
  const btnCampinaFlyerTrigger = document.getElementById('btn-campina-flyer-trigger');
  const btnKmarketDesignerTrigger = document.getElementById('btn-kmarket-designer-trigger');
  const btnAgendioSceneTrigger = document.getElementById('btn-agendio-scene-trigger');

  function updateBaseImageVisibility() {
    const hasMedia = ComposerState.mediaFiles.length > 0;
    const brand = (AppState.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
    const igUser = (AppState.config?.instagramUsername || '').toLowerCase();
    const activeAccId = AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id') || '';

    const isAgendio = brand.includes('agendio') || igUser.includes('agendio') || activeAccId === '1236967112842449';
    const isCampina = brand.includes('campiña') || brand.includes('campina') || brand.includes('cabaña') || brand.includes('cabana');
    const isKmarket = brand.includes('kmarket');

    setElementDisplay('lbl-use-base-image', hasMedia ? 'flex' : 'none');
    if (chkUseBaseImage && hasMedia) chkUseBaseImage.checked = true;

    setElementDisplay('btn-agendio-scene-trigger', (hasMedia && isAgendio) ? 'inline-flex' : 'none');
    setElementDisplay('btn-campina-flyer-trigger', (hasMedia && isCampina) ? 'inline-flex' : 'none');
    setElementDisplay('btn-kmarket-designer-trigger', (hasMedia && isKmarket) ? 'inline-flex' : 'none');
    setElementDisplay('btn-create-ad-poster', (hasMedia && !isCampina && !isKmarket && !isAgendio) ? 'inline-flex' : 'none');
    setElementDisplay('btn-watermark-overlay', 'inline-flex');
    setElementDisplay('btn-stamp-logo-media', 'inline-flex');
  }

  function buildDirectAiImagePayload(finalPrompt, baseImageUrl, format) {
    const isKmarket = (AppState.config?.pageName || '').toLowerCase().includes('kmarket');
    if (isKmarket && (baseImageUrl || finalPrompt)) {
      const productName = finalPrompt.length > 50 ? '' : finalPrompt;
      const scannedData = currentScannedProduct !== undefined ? currentScannedProduct : null;
      return {
        endpoint: '/api/ai/kmarket-designer-poster',
        payload: { baseImageUrl, productName, extraNotes: '', scannedData }
      };
    }
    return {
      endpoint: '/api/ai/generate-image',
      payload: {
        prompt: finalPrompt || 'Korean product advertising poster 4:5',
        format,
        model: 'gemini-3.1-flash-image',
        baseImageUrl
      }
    };
  }

  function resolveShouldUseBaseImage(forceUseBase) {
    if (forceUseBase !== null) return forceUseBase;
    return Boolean(chkUseBaseImage?.checked && ComposerState.mediaFiles.length > 0);
  }

  function setDirectImageButtonsLoading(loading, hasBase) {
    if (btnTriggerDirectImage) {
      btnTriggerDirectImage.disabled = loading;
      btnTriggerDirectImage.innerHTML = loading ? 'Creando con Gemini Flash Lite...' : 'Generar imagen ahora';
    }
    if (btnRedesignWithFlux) {
      btnRedesignWithFlux.disabled = loading;
      btnRedesignWithFlux.textContent = loading ? 'Rediseñando...' : 'Rediseñar foto';
    }
    if (loading) {
      showToast(hasBase ? 'Diseñando afiche publicitario con Gemini Flash Lite...' : 'Generando imagen con Gemini Flash Lite (Económico)...', 'info');
    }
  }

  async function generateDirectAiImage(customPrompt = '', forceUseBase = null) {
    const postTitleVal = document.getElementById('post-title')?.value || '';
    const postContentVal = document.getElementById('post-content')?.value || '';
    const format = aiImageFormatSelect?.value || 'feed';

    const finalPrompt = customPrompt || postTitleVal || postContentVal.slice(0, 120);
    if (!finalPrompt.trim() && ComposerState.mediaFiles.length === 0) {
      showToast('Escribe el título o producto de tu post, o sube una imagen de base', 'error');
      return;
    }

    const shouldUseBase = resolveShouldUseBaseImage(forceUseBase);
    const baseImageUrl = (shouldUseBase && ComposerState.mediaFiles.length > 0) ? ComposerState.mediaFiles[0] : null;

    setDirectImageButtonsLoading(true, Boolean(baseImageUrl));

    try {
      const { endpoint, payload } = buildDirectAiImagePayload(finalPrompt, baseImageUrl, format);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const json = await res.json();
      if (json.success && json.data?.url) {
        ComposerState.mediaFiles = [json.data.url];
        renderMediaPreviews();
        updateLivePreviews();
        updateBaseImageVisibility();

        const wmBtn = document.getElementById('btn-watermark-overlay');
        if (wmBtn) wmBtn.style.display = 'inline-flex';

        showToast('¡Afiche publicitario creado con éxito con tu Diseñador Senior!', 'success');
      } else {
        showToast('Error generando imagen: ' + (json.error || 'Error desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error conectando con el generador: ' + err.message, 'error');
    } finally {
      setDirectImageButtonsLoading(false, false);
    }
  }

  window.generateDirectAiImage = generateDirectAiImage;

  function bindDirectAiControls() {
    const savedUseAi = localStorage.getItem('metapulse_use_flux_image') === 'true';
    if (chkUseAiImage) {
      chkUseAiImage.checked = savedUseAi;
      if (aiImageControls) aiImageControls.style.display = savedUseAi ? 'flex' : 'none';

      chkUseAiImage.addEventListener('change', () => {
        const active = chkUseAiImage.checked;
        localStorage.setItem('metapulse_use_flux_image', active ? 'true' : 'false');
        if (aiImageControls) aiImageControls.style.display = active ? 'flex' : 'none';
        if (active) {
          showToast('Generador de imágenes Gemini 3 Pro activado', 'info');
        }
      });
    }

    if (btnTriggerDirectImage) {
      btnTriggerDirectImage.addEventListener('click', () => {
        generateDirectAiImage();
      });
    }

    if (btnRedesignWithFlux) {
      btnRedesignWithFlux.addEventListener('click', () => {
        if (ComposerState.mediaFiles.length === 0) {
          showToast('Sube primero una imagen para usarla de base', 'error');
          return;
        }
        generateDirectAiImage('', true);
      });
    }

    if (btnCreateAdPoster) {
      btnCreateAdPoster.addEventListener('click', async () => {
        if (ComposerState.mediaFiles.length === 0) {
          showToast('Sube primero una foto para convertirla en póster', 'error');
          return;
        }

        const postTitleVal = document.getElementById('post-title')?.value.trim() || '';
        const postContentVal = document.getElementById('post-content')?.value.trim() || '';
        const currentImage = ComposerState.mediaFiles[0];

        btnCreateAdPoster.disabled = true;
        btnCreateAdPoster.textContent = 'Creando póster...';
        showToast('Generando diseño publicitario 4:5 con tipografía nítida...', 'info');

        try {
          let headline = postTitleVal;
          if (!headline && postContentVal) {
            const firstLine = postContentVal.split('\n')[0].replace(/[#*]/g, '').trim();
            headline = firstLine.slice(0, 35);
          }

          const res = await fetch('/api/media/create-ad-poster', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imagePath: currentImage,
              headline: headline || 'PRODUCTO DESTACADO'
            })
          });

          const json = await res.json();
          if (json.success && json.data?.relativeUrl) {
            ComposerState.mediaFiles = [json.data.relativeUrl];
            renderMediaPreviews();
            updateLivePreviews();
            updateBaseImageVisibility();

            const wmBtn = document.getElementById('btn-watermark-overlay');
            if (wmBtn) wmBtn.style.display = 'inline-flex';

            showToast('¡Póster publicitario 4:5 creado con tipografía nítida en español!', 'success');
          } else {
            showToast('Error: ' + (json.error || 'No se pudo crear el póster'), 'error');
          }
        } catch (err) {
          showToast('Error creando póster: ' + err.message, 'error');
        } finally {
          btnCreateAdPoster.disabled = false;
          btnCreateAdPoster.textContent = 'Convertir a póster publicitario 4:5';
        }
      });
    }
  }

  // Flyer y Modales de Marca de Agua
  const modalCampinaFlyer = document.getElementById('modal-campina-flyer');
  const btnCloseCampinaFlyer = document.getElementById('btn-close-campina-flyer');
  const btnCancelCampinaFlyer = document.getElementById('btn-cancel-campina-flyer');
  const btnSubmitCampinaFlyer = document.getElementById('btn-submit-campina-flyer');
  const closeCampinaModal = () => { if (modalCampinaFlyer) modalCampinaFlyer.style.display = 'none'; };

  const modalKmarketDesigner = document.getElementById('modal-kmarket-designer');
  const btnCloseKmarketDesigner = document.getElementById('btn-close-kmarket-designer');
  const btnCancelKmarketDesigner = document.getElementById('btn-cancel-kmarket-designer');
  const btnSubmitKmarketDesigner = document.getElementById('btn-submit-kmarket-designer');
  const closeKmarketModal = () => { if (modalKmarketDesigner) modalKmarketDesigner.style.display = 'none'; };

  const btnWatermarkOverlay = document.getElementById('btn-watermark-overlay');
  const chkAlsoShareStory = document.getElementById('chk-also-share-story');
  const storyTimingBox = document.getElementById('story-timing-box');

  function bindFlyerAndWatermarkControls() {
    if (btnCloseCampinaFlyer) btnCloseCampinaFlyer.addEventListener('click', closeCampinaModal);
    if (btnCancelCampinaFlyer) btnCancelCampinaFlyer.addEventListener('click', closeCampinaModal);

    if (btnCampinaFlyerTrigger) {
      btnCampinaFlyerTrigger.addEventListener('click', () => {
        if (ComposerState.mediaFiles.length === 0) {
          showToast('Sube primero tu foto real de La Campiña para maquetar el flyer', 'error');
          return;
        }

        const postTitleVal = document.getElementById('post-title')?.value.trim();
        const postContentVal = document.getElementById('post-content')?.value.trim();
        const defaultHeadline = postTitleVal || (postContentVal ? postContentVal.split('\n')[0].replace(/[#*!¡]/g, '').trim().slice(0, 36) : 'TU DESCANSO EN LA NATURALEZA');

        const headlineInput = document.getElementById('campina-flyer-headline');
        if (headlineInput && !headlineInput.value) headlineInput.value = defaultHeadline.toUpperCase();

        modalCampinaFlyer.style.display = 'flex';
      });
    }

    if (btnSubmitCampinaFlyer) {
      btnSubmitCampinaFlyer.addEventListener('click', async () => {
        const currentImage = ComposerState.mediaFiles[0];
        if (!currentImage) {
          showToast('No hay imagen base seleccionada', 'error');
          return;
        }

        const headline = document.getElementById('campina-flyer-headline')?.value.trim();
        const subline = document.getElementById('campina-flyer-subline')?.value.trim();
        const badgeText = document.getElementById('campina-flyer-badge')?.value.trim();
        const style = document.getElementById('campina-flyer-style')?.value || 'editorial';

        btnSubmitCampinaFlyer.disabled = true;
        btnSubmitCampinaFlyer.textContent = 'Maquetando flyer...';

        try {
          const res = await fetch('/api/media/create-campina-flyer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imagePath: currentImage,
              headline,
              subline,
              badgeText,
              style
            })
          });

          const json = await res.json();
          if (json.success && json.data?.relativeUrl) {
            ComposerState.mediaFiles = [json.data.relativeUrl];
            renderMediaPreviews();
            updateLivePreviews();
            updateBaseImageVisibility();
            closeCampinaModal();
            showToast('¡Flyer editorial 4:5 creado con éxito sobre tu foto real! ($0)', 'success');
          } else {
            showToast('Error: ' + (json.error || 'No se pudo maquetar el flyer'), 'error');
          }
        } catch (err) {
          showToast('Error maquetando: ' + err.message, 'error');
        } finally {
          btnSubmitCampinaFlyer.disabled = false;
          btnSubmitCampinaFlyer.textContent = 'Crear flyer editorial 4:5 ($0)';
        }
      });
    }

    if (btnCloseKmarketDesigner) btnCloseKmarketDesigner.addEventListener('click', closeKmarketModal);
    if (btnCancelKmarketDesigner) btnCancelKmarketDesigner.addEventListener('click', closeKmarketModal);

    if (btnKmarketDesignerTrigger) {
      btnKmarketDesignerTrigger.addEventListener('click', () => {
        if (ComposerState.mediaFiles.length === 0) {
          showToast('Sube primero la foto de referencia del producto de Kmarket', 'error');
          return;
        }

        const postTitleVal = document.getElementById('post-title')?.value.trim() || '';
        const prodNameInput = document.getElementById('kmarket-designer-prod-name');
        if (prodNameInput && !prodNameInput.value) prodNameInput.value = postTitleVal;

        modalKmarketDesigner.style.display = 'flex';
      });
    }

    if (btnAgendioSceneTrigger) {
      btnAgendioSceneTrigger.addEventListener('click', () => {
        if (aiModal) aiModal.style.display = 'flex';
        switchAiModalTab('agendio');
        if (typeof syncAgendioModalThumb === 'function') syncAgendioModalThumb();
      });
    }

    if (btnSubmitKmarketDesigner) {
      btnSubmitKmarketDesigner.addEventListener('click', async () => {
        const currentImage = ComposerState.mediaFiles[0];
        const productName = document.getElementById('kmarket-designer-prod-name')?.value.trim();
        const extraNotes = document.getElementById('kmarket-designer-notes')?.value.trim();

        if (!productName) {
          showToast('Por favor escribe el nombre del producto', 'error');
          return;
        }

        btnSubmitKmarketDesigner.disabled = true;
        btnSubmitKmarketDesigner.textContent = 'Diseñando afiche con Gemini Flash Lite...';
        showToast('Enviando tu foto e instrucción a Gemini Flash Lite...', 'info');

        try {
          const res = await fetch('/api/ai/kmarket-designer-poster', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              baseImageUrl: currentImage,
              productName,
              extraNotes
            })
          });

          const json = await res.json();
          if (json.success && json.data?.url) {
            ComposerState.mediaFiles = [json.data.url];
            renderMediaPreviews();
            updateLivePreviews();
            updateBaseImageVisibility();
            closeKmarketModal();
            showToast('¡Afiche publicitario 4:5 creado con éxito por el Diseñador Senior!', 'success');
          } else {
            showToast('Error: ' + (json.error || 'No se pudo generar la imagen'), 'error');
          }
        } catch (err) {
          showToast('Error conectando: ' + err.message, 'error');
        } finally {
          btnSubmitKmarketDesigner.disabled = false;
          btnSubmitKmarketDesigner.textContent = 'Generar con Diseñador Senior (API Gemini)';
        }
      });
    }

    if (btnWatermarkOverlay) {
      btnWatermarkOverlay.addEventListener('click', () => {
        if (typeof window.openInteractiveStampModal === 'function') {
          window.openInteractiveStampModal();
        } else {
          const modal = document.getElementById('modal-interactive-stamp');
          if (modal) {
            modal.style.display = 'flex';
            modal.style.zIndex = '99999';
          }
        }
      });
    }

    if (chkAlsoShareStory && storyTimingBox) {
      chkAlsoShareStory.addEventListener('change', () => {
        storyTimingBox.style.display = chkAlsoShareStory.checked ? 'block' : 'none';
        if (typeof window.syncStorySectionsVisibility === 'function') {
          window.syncStorySectionsVisibility();
        }
      });
    }
  }

  function updatePlatformToggles() {
    const chkFb = document.getElementById('platform-fb');
    const chkIg = document.getElementById('platform-ig');
    const lblFb = document.getElementById('lbl-platform-fb') || chkFb?.closest('.platform-checkbox');
    const lblIg = document.getElementById('lbl-platform-ig') || chkIg?.closest('.platform-checkbox');
    const btnOnlyFb = document.getElementById('btn-platform-only-fb');
    const btnOnlyIg = document.getElementById('btn-platform-only-ig');
    const btnBoth = document.getElementById('btn-platform-both');
    const counterFb = document.getElementById('counter-fb');
    const counterIg = document.getElementById('counter-ig');

    const isFb = Boolean(chkFb?.checked);
    const isIg = Boolean(chkIg?.checked);

    if (lblFb) lblFb.classList.toggle('active', isFb);
    if (lblIg) lblIg.classList.toggle('active', isIg);

    if (btnOnlyFb) btnOnlyFb.classList.toggle('active', isFb && !isIg);
    if (btnOnlyIg) btnOnlyIg.classList.toggle('active', !isFb && isIg);
    if (btnBoth) btnBoth.classList.toggle('active', isFb && isIg);

    if (counterFb) counterFb.style.opacity = isFb ? '1' : '0.4';
    if (counterIg) counterIg.style.opacity = isIg ? '1' : '0.4';

    // Ajustar pestaña de vista previa automáticamente si la activa no está seleccionada
    if (isFb && !isIg) {
      switchPreviewTab('fb');
    } else if (!isFb && isIg) {
      const postType = document.querySelector('input[name="post_type"]:checked')?.value;
      switchPreviewTab(postType === 'story' ? 'story' : 'ig');
    }
    if (typeof updateComposerProgress === 'function') updateComposerProgress();
  }

  function setPlatformSelection(allowFb, allowIg) {
    const chkFb = document.getElementById('platform-fb');
    const chkIg = document.getElementById('platform-ig');
    if (chkFb) chkFb.checked = allowFb;
    if (chkIg) chkIg.checked = allowIg;
    updatePlatformToggles();
  }

  window.updatePlatformToggles = updatePlatformToggles;
  window.setPlatformSelection = setPlatformSelection;

  function getSelectedPlatforms() {
    const platforms = [];
    if (document.getElementById('platform-fb')?.checked) platforms.push('facebook');
    if (document.getElementById('platform-ig')?.checked) platforms.push('instagram');
    return platforms;
  }

  // Actualización de insignias de pasos y chips de resumen (C2, C12)
  function updateComposerProgress() {
    try {
      const platforms = typeof getSelectedPlatforms === 'function' ? getSelectedPlatforms() : [];

      // Paso 1: Destino y formato
      const badge1 = document.getElementById('step-badge-1');
      if (badge1) {
        if (platforms.length > 0) {
          badge1.setAttribute('data-state', 'ok');
          badge1.textContent = 'listo';
        } else {
          badge1.setAttribute('data-state', 'pending');
          badge1.textContent = 'pendiente';
        }
      }
      const chipPlatforms = document.getElementById('chk-chip-platforms');
      if (chipPlatforms) {
        if (platforms.length > 0) {
          chipPlatforms.setAttribute('data-state', 'ok');
          const hasFb = platforms.includes('facebook');
          const hasIg = platforms.includes('instagram');
          if (hasFb && hasIg) {
            chipPlatforms.textContent = 'Plataformas: FB + IG';
          } else if (hasFb) {
            chipPlatforms.textContent = 'FB';
          } else if (hasIg) {
            chipPlatforms.textContent = 'IG';
          } else {
            chipPlatforms.textContent = 'Plataformas';
          }
        } else {
          chipPlatforms.setAttribute('data-state', 'pending');
          chipPlatforms.textContent = 'Plataformas';
        }
      }

      // Paso 2: Texto del post
      const badge2 = document.getElementById('step-badge-2');
      const postContentEl = document.getElementById('post-content');
      const content = (postContentEl?.value || '').trim();
      if (badge2) {
        if (content.length > 0) {
          badge2.setAttribute('data-state', 'ok');
          badge2.textContent = 'listo';
        } else {
          badge2.setAttribute('data-state', 'pending');
          badge2.textContent = 'pendiente';
        }
      }

      // Paso 3: Imagen del post
      const badge3 = document.getElementById('step-badge-3');
      const hasMedia = Boolean(ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0);
      if (badge3) {
        if (hasMedia) {
          badge3.setAttribute('data-state', 'ok');
          badge3.textContent = 'imagen lista';
        } else {
          badge3.setAttribute('data-state', 'pending');
          badge3.textContent = 'pendiente';
        }
      }
      const chipImage = document.getElementById('chk-chip-image');
      if (chipImage) {
        if (hasMedia) {
          chipImage.setAttribute('data-state', 'ok');
          chipImage.textContent = 'Imagen final';
        } else {
          chipImage.setAttribute('data-state', 'pending');
          chipImage.textContent = 'Falta imagen final';
        }
      }

      // Chip contacto
      const chipContact = document.getElementById('chk-chip-contact');
      if (chipContact) {
        if (window._pipOriginalImage) {
          chipContact.setAttribute('data-state', 'ok');
          chipContact.textContent = 'Contacto estampado';
        } else {
          chipContact.setAttribute('data-state', 'off');
          chipContact.textContent = 'Sin contacto';
        }
      }

      // Paso 4: Música
      const badge4 = document.getElementById('step-badge-4');
      const musicState = window.StoryMusicState;
      const hasMusic = Boolean(musicState?.enabled && musicState?.selectedTrack);
      if (badge4) {
        if (hasMusic) {
          badge4.setAttribute('data-state', 'ok');
          badge4.textContent = 'con música';
        } else {
          badge4.setAttribute('data-state', 'optional');
          badge4.textContent = 'opcional';
        }
      }
      const chipMusic = document.getElementById('chk-chip-music');
      if (chipMusic) {
        if (hasMusic) {
          chipMusic.setAttribute('data-state', 'ok');
          const trackTitle = musicState.selectedTrack.title || 'Pista';
          chipMusic.textContent = `Música: ${trackTitle}`;
        } else {
          chipMusic.setAttribute('data-state', 'off');
          chipMusic.textContent = 'Sin música';
        }
      }

      // Paso 5: Programación y agenda
      const badge5 = document.getElementById('step-badge-5');
      const chipDate = document.getElementById('chk-chip-date');
      const scheduleOpt = document.querySelector('input[name="schedule_option"]:checked')?.value || 'next_slot';
      const customScheduleEl = document.getElementById('custom-schedule-datetime');
      const customDt = (customScheduleEl?.value || '').trim();
      const isScheduleOk = (scheduleOpt === 'now' || scheduleOpt === 'next_slot' || (scheduleOpt === 'custom' && customDt.length > 0));

      if (badge5) {
        if (isScheduleOk) {
          badge5.setAttribute('data-state', 'ok');
          badge5.textContent = 'listo';
        } else {
          badge5.setAttribute('data-state', 'pending');
          badge5.textContent = 'pendiente';
        }
      }
      if (chipDate) {
        if (isScheduleOk) {
          chipDate.setAttribute('data-state', 'ok');
          if (scheduleOpt === 'now') {
            chipDate.textContent = 'Ahora';
          } else if (scheduleOpt === 'next_slot') {
            chipDate.textContent = 'Próximo slot';
          } else if (scheduleOpt === 'custom') {
            chipDate.textContent = customDt;
          }
        } else {
          chipDate.setAttribute('data-state', 'pending');
          chipDate.textContent = 'Falta fecha';
        }
      }
    } catch (err) {
      console.warn('[Composer] Error actualizando progreso de pasos:', err);
    }
  }

  window.updateComposerProgress = updateComposerProgress;

  function getStoryMusicPayload(postType) {
    if (!window.StoryMusicState?.enabled || !window.StoryMusicState?.selectedTrack) return null;
    return {
      audio_url: window.StoryMusicState.selectedTrack.streamUrl,
      start_time: window.StoryMusicState.startTime || 0,
      duration: window.StoryMusicState.duration || 15,
      add_music_sticker: (postType === 'story') ? Boolean(window.StoryMusicState.addSticker) : false,
      song_title: window.StoryMusicState.selectedTrack.title || '',
      song_artist: window.StoryMusicState.selectedTrack.artist || ''
    };
  }

  function buildPostSubmissionPayload() {
    const content = postContent.value.trim();
    const title = postTitle.value.trim();
    const platforms = getSelectedPlatforms();

    if (platforms.length === 0) {
      return { error: 'Debes seleccionar al menos una plataforma (Facebook o Instagram)' };
    }
    if (!content && ComposerState.mediaFiles.length === 0) {
      return { error: 'Escribe texto o sube una imagen/video para tu publicación' };
    }

    const postType = document.querySelector('input[name="post_type"]:checked')?.value || 'feed';
    const scheduleOption = document.querySelector('input[name="schedule_option"]:checked')?.value || 'next_slot';

    let customSchedule = null;
    if (scheduleOption === 'custom') {
      customSchedule = document.getElementById('custom-schedule-datetime')?.value;
      if (!customSchedule) {
        return { error: 'Selecciona la fecha y hora de publicación' };
      }
    }

    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const accountSelect = document.getElementById('global-account-select');
    const accountId = activeAcc?.pageId || accountSelect?.value || '';
    const accountName = activeAcc?.pageName || (accountSelect?.options[accountSelect?.selectedIndex]?.dataset?.name) || '';

    const alsoShareStory = Boolean(chkAlsoShareStory?.checked && postType !== 'story');
    const storyStrategy = document.querySelector('input[name="story_strategy"]:checked')?.value || 'single';
    const storyTimingRule = document.querySelector('input[name="story_schedule_timing"]:checked')?.value || 'same_time';
    const storyCustomDatetime = document.getElementById('story-custom-datetime')?.value || null;
    const chkMonthlyEl = document.getElementById('chk-story-monthly-extension');
    const storyMonthlyExtension = chkMonthlyEl ? Boolean(chkMonthlyEl.checked) : true;
    const musicConfigPayload = getStoryMusicPayload(postType);

    return {
      payload: {
        title,
        content,
        platforms,
        post_type: postType,
        media_urls: ComposerState.mediaFiles,
        schedule_type: scheduleOption,
        scheduled_at: customSchedule,
        accountId,
        accountName,
        also_share_story: alsoShareStory,
        story_strategy: storyStrategy,
        story_timing_rule: storyTimingRule,
        story_custom_datetime: storyCustomDatetime,
        story_monthly_extension: storyMonthlyExtension,
        music_config: (postType === 'story' || postType === 'feed') ? musicConfigPayload : null,
        story_music_config: alsoShareStory ? musicConfigPayload : null,
        story_design: alsoShareStory && window.StoryDesigner ? window.StoryDesigner.getDesign() : null
      }
    };
  }

  function getPartialPublishFailure(json) {
    if (!json) return null;
    const post = json.data || {};
    const metaResult = (post.meta_result && typeof post.meta_result === 'object')
      ? post.meta_result
      : (json.results && typeof json.results === 'object'
        ? json.results
        : (json.meta_result && typeof json.meta_result === 'object' ? json.meta_result : null));

    const isPartial = Boolean(
      json.partial === true ||
      json.partial_failure === 1 ||
      post.partial_failure === 1 ||
      post.status === 'partial_failure'
    );

    if (metaResult && (metaResult.facebook || metaResult.instagram)) {
      const fbOk = Boolean(metaResult.facebook && metaResult.facebook.success);
      const igOk = Boolean(metaResult.instagram && metaResult.instagram.success);

      if (fbOk && !igOk) {
        let err = metaResult.instagram?.error || post.error_message || json.error_message || 'Error desconocido';
        err = String(err).replace(/^(FB|IG):\s*/i, '').trim();
        if (err.length > 120) err = err.slice(0, 117) + '...';
        return {
          redOk: 'Facebook',
          redFail: 'Instagram',
          error: err
        };
      } else if (!fbOk && igOk) {
        let err = metaResult.facebook?.error || post.error_message || json.error_message || 'Error desconocido';
        err = String(err).replace(/^(FB|IG):\s*/i, '').trim();
        if (err.length > 120) err = err.slice(0, 117) + '...';
        return {
          redOk: 'Instagram',
          redFail: 'Facebook',
          error: err
        };
      }
    }

    if (isPartial) {
      let rawErr = post.error_message || json.error_message || json.error || '';
      let redOk = 'Facebook';
      let redFail = 'Instagram';
      if (/Instagram/i.test(rawErr) && !/Facebook/i.test(rawErr)) {
        redOk = 'Facebook';
        redFail = 'Instagram';
      } else if (/Facebook/i.test(rawErr) && !/Instagram/i.test(rawErr)) {
        redOk = 'Instagram';
        redFail = 'Facebook';
      }
      let cleanErr = String(rawErr).replace(/^(FB|IG):\s*/i, '').trim();
      if (cleanErr.length > 120) cleanErr = cleanErr.slice(0, 117) + '...';
      return {
        redOk,
        redFail,
        error: cleanErr || 'Error desconocido'
      };
    }

    return null;
  }

  function handlePostSubmissionSuccess(resOrMessage, oldDraftInfo = null) {
    const json = typeof resOrMessage === 'object' ? resOrMessage : { message: resOrMessage };
    const partial = getPartialPublishFailure(json);

    if (oldDraftInfo?.isDraft) {
      showToast('Borrador convertido en publicación programada', 'success');
    } else if (partial) {
      showToast(`Publicado solo en ${partial.redOk}. Falló ${partial.redFail}: ${partial.error}`, 'error');
    } else {
      showToast(json.message || '¡Publicación procesada con éxito!', 'success');
    }
    resetComposerFormState();
    const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    loadDashboardStatus(active?.pageId);
    if (window.loadQueuePosts) window.loadQueuePosts(active?.pageId);
    if (typeof window.loadPlannerData === 'function') window.loadPlannerData();
    navigateToTab('queue');
  }

  // Guarda el contenido actual como borrador: actualiza el post que se está editando o crea uno nuevo
  async function handleSaveAsDraft() {
    const btn = document.getElementById('btn-save-as-draft');
    const content = postContent.value.trim();
    const title = postTitle.value.trim();
    if (!content && ComposerState.mediaFiles.length === 0) {
      showToast('Escribe texto o sube una imagen antes de guardar el borrador', 'error');
      return;
    }
    const platforms = getSelectedPlatforms();
    const postType = document.querySelector('input[name="post_type"]:checked')?.value || 'feed';
    const scheduleOption = document.querySelector('input[name="schedule_option"]:checked')?.value || 'next_slot';
    const customSchedule = scheduleOption === 'custom' ? (document.getElementById('custom-schedule-datetime')?.value || null) : null;
    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const accountSelect = document.getElementById('global-account-select');
    const accountId = activeAcc?.pageId || accountSelect?.value || '';
    const accountName = activeAcc?.pageName || (accountSelect?.options[accountSelect?.selectedIndex]?.dataset?.name) || '';
    const editingId = window._editingScheduledPostId;
    const base = { title, content, platforms: platforms.length ? platforms : ['facebook', 'instagram'], post_type: postType, media_urls: ComposerState.mediaFiles };

    if (btn) btn.disabled = true;
    try {
      let res;
      if (editingId) {
        res = await fetch(`/api/posts/${editingId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...base, status: 'draft', ...(customSchedule ? { scheduled_at: customSchedule } : {}) })
        });
      } else {
        res = await fetch('/api/posts/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-account-id': accountId },
          body: JSON.stringify({ ...base, scheduled_at: customSchedule, accountId, accountName, plan_context: window._draftPlanContext || null })
        });
      }
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'No se pudo guardar');
      showToast('Guardado como borrador', 'success');
      resetComposerFormState();
      if (typeof window.loadPlannerData === 'function') window.loadPlannerData();
      const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
      loadDashboardStatus(active?.pageId);
      navigateToTab('queue');
    } catch (err) {
      showToast('Error guardando borrador: ' + err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  const btnSaveAsDraft = document.getElementById('btn-save-as-draft');
  if (btnSaveAsDraft) btnSaveAsDraft.addEventListener('click', handleSaveAsDraft);

  async function handlePostSubmission() {
    const { payload, error } = buildPostSubmissionPayload();
    if (error) {
      showToast(error, 'error');
      return;
    }

    const editingId = window._editingScheduledPostId;
    const editingOriginalStatus = window._editingPostOriginalStatus;
    const wasDraft = editingOriginalStatus === 'draft';

    btnSubmitPost.disabled = true;
    showToast('Procesando solicitud de publicación...', 'info');

    try {
      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'x-account-id': payload.accountId || ''
        },
        body: JSON.stringify(payload)
      });

      const json = await res.json();
      if (json.success || getPartialPublishFailure(json)) {
        if (editingId) {
          try {
            if (editingOriginalStatus === 'draft') {
              await fetch(`/api/posts/${editingId}`, { method: 'DELETE' });
            } else if (editingOriginalStatus === 'scheduled') {
              await fetch(`/api/posts/${editingId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'cancelled' })
              });
            }
          } catch (cleanErr) {
            console.warn('[Composer] Error limpiando post anterior editado:', cleanErr);
          }
        }
        handlePostSubmissionSuccess(json, { isDraft: wasDraft });
      } else {
        showToast('Error: ' + (json.error || 'No se pudo guardar la publicación'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión: ' + err.message, 'error');
    } finally {
      btnSubmitPost.disabled = false;
    }
  }

  // =========================================================================
  // LIMPIEZA DEL PANEL "IMAGEN DEL POST" (LA CAMPIÑA)
  // =========================================================================
  function clearPipPanel() {
    window._pipRefImage = null;
    window._pipFinalImage = null;
    setElementDisplay('pip-ref-thumb', 'none');
    setElementDisplay('btn-pip-ref-clear', 'none');
    setElementText('pip-ref-status', 'Sin foto de referencia.');
    setElementDisplay('pip-final-thumb', 'none');
    setElementText('pip-final-status', 'Aún no subes la imagen final.');
    setInputValue('pip-tema', '');
    setInputValue('pip-ocasion', '');
    const posterTypeReset = document.getElementById('pip-poster-type');
    if (posterTypeReset) posterTypeReset.value = 'standard';
    const ofertaReset = document.getElementById('pip-oferta');
    if (ofertaReset) ofertaReset.checked = false;
    setInputValue('pip-oferta-texto', '');
    const ofertaBoxReset = document.getElementById('pip-oferta-box');
    if (ofertaBoxReset) ofertaBoxReset.style.display = 'none';
    const dispBoxReset = document.getElementById('pip-disponibilidad-box');
    if (dispBoxReset) dispBoxReset.style.display = 'none';
    setInputValue('pip-disp-eyebrow', '');
    setInputValue('pip-disp-badge', '');
    setInputValue('pip-scene-situation', '');
    setInputValue('pip-scene-people', '');
    setInputValue('pip-scene-action', '');
    setInputValue('pip-publico', '');
    setElementText('pip-foto-hint', 'Foto a subir: --');
    setInputValue('pip-hero', '');
    setInputValue('pip-subline', '');
    setElementHtml('pip-headline-pills', '');
    setInputValue('pip-scene-prompt', '');
    setElementHtml('pip-reasoning-list', '');
    const reasoningDetails = document.getElementById('pip-reasoning');
    if (reasoningDetails) reasoningDetails.open = false;
    const metaEl = document.getElementById('pip-scene-meta');
    if (metaEl) {
      metaEl.textContent = '';
      metaEl.style.display = 'none';
    }
    setInputValue('pip-full-prompt', '');
    const musicBlock = document.getElementById('pip-music-block');
    if (musicBlock) {
      // Contenedor de música sugerida
    }
    setElementText('pip-music-mood', '');
    setElementHtml('pip-music-chips', '');
    setElementDisplay('pip-loading', 'none');
    const errEl = document.getElementById('pip-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
      errEl.style.display = 'none';
    }
    setElementDisplay('pip-progress', 'none');
    ['pip-prog-brief', 'pip-prog-headlines', 'pip-prog-scene', 'pip-prog-art', 'pip-prog-prompt'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.setAttribute('data-state', 'pending');
    });
    window._postBrief = null;
    window._pipFullPromptEditedManually = false;

    // Dirección de arte
    window._pipArt = null;
    setInputValue('pip-palette', '');
    setInputValue('pip-style', '');
    setInputValue('pip-treatment', '');
    setElementHtml('pip-swatches', '');
    setElementText('pip-palette-name', '');
    setElementText('pip-art-reason', '');
    setElementText('pip-font-families', 'Fuentes de referencia: --');

    // Bloque contacto y variables
    window._pipOriginalImage = null;
    window._pipAccountName = null;
    window._pipContactAvailable = null;

    setCheckboxState('pip-contact-enable', false);
    const chkEnable = document.getElementById('pip-contact-enable');
    if (chkEnable) chkEnable.disabled = false;
    const txtEnable = document.getElementById('txt-pip-contact-enable');
    if (txtEnable) txtEnable.textContent = 'Incluir datos de contacto, de forma sutil, abajo';

    setCheckboxState('pip-contact-whatsapp', true);
    const chkWa = document.getElementById('pip-contact-whatsapp');
    if (chkWa) chkWa.disabled = false;
    const txtWa = document.getElementById('txt-pip-contact-whatsapp');
    if (txtWa) txtWa.textContent = 'WhatsApp';

    setCheckboxState('pip-contact-web', true);
    const chkWeb = document.getElementById('pip-contact-web');
    if (chkWeb) chkWeb.disabled = false;
    const txtWeb = document.getElementById('txt-pip-contact-web');
    if (txtWeb) txtWeb.textContent = 'Web';

    setCheckboxState('pip-contact-direccion', true);
    const chkDir = document.getElementById('pip-contact-direccion');
    if (chkDir) chkDir.disabled = false;
    const txtDir = document.getElementById('txt-pip-contact-direccion');
    if (txtDir) txtDir.textContent = 'Ubicación';

    const btnStamp = document.getElementById('btn-pip-stamp-contact');
    if (btnStamp) btnStamp.disabled = true;

    const btnUnstamp = document.getElementById('btn-pip-unstamp-contact');
    if (btnUnstamp) btnUnstamp.style.display = 'none';

    setElementText('pip-contact-help', 'Se estampa sobre la imagen final que subas (no sobre el prompt). Es reversible.');
  }

  function hidePipPanel() {
    setElementDisplay('composer-post-image-panel', 'none');
    clearPipPanel();
  }

  // =========================================================================
  // REINICIO INTEGRAL DEL PROCESO: COMPOSER + ASISTENTE IA COPY
  // =========================================================================
  function resetAiModalState() {
    hidePipPanel();
    setInputValue('ai-topic', '');
    setInputValue('ai-tone', 'engaging');
    setInputValue('ai-goal', 'engagement');
    setInputValue('ai-custom-inst', '');

    setInputValue('carousel-topic', '');
    setInputValue('carousel-slides-count', '6');
    setInputValue('carousel-goal', 'saves');
    setElementHtml('carousel-results-box', '');
    setElementDisplay('carousel-results-box', 'none');

    setInputValue('humanize-input-text', '');
    setElementDisplay('humanize-audit-box', 'none');
    setInputValue('humanize-output-text', '');
    setElementHtml('humanize-issues-list', '');
    const humanizeScore = document.getElementById('humanize-score-badge');
    if (humanizeScore) {
      humanizeScore.textContent = '100/100';
      humanizeScore.style.background = 'var(--primary)';
    }

    setInputValue('kmarket-scan-file-input', '');
    setElementSrc('kmarket-scan-img', '');
    setElementDisplay('kmarket-scan-img', 'none');
    setElementDisplay('kmarket-scan-placeholder', 'block');
    setElementText('kmarket-scan-status', 'Sube la foto del empaque para investigar marca, ingredientes y notas de sabor.');
    setInputValue('kmarket-prod-name', '');
    setInputValue('kmarket-prod-desc', '');
    setElementDisplay('kmarket-image-prompt-box', 'none');
    setInputValue('kmarket-image-prompt-text', '');
    setElementDisplay('kmarket-ai-img-preview', 'none');
    setElementSrc('kmarket-ai-img-result', '');
    kmarketScannedImagePath = '';
    currentScannedProduct = null;

    setInputValue('campina-bg-file-input', '');
    setElementSrc('campina-bg-img', '');
    setElementDisplay('campina-bg-img', 'none');
    setElementDisplay('campina-bg-placeholder', 'block');
    setElementText('campina-bg-status', 'Adjunta la foto real que deseas usar como base para el afiche 4:5.');
    setCheckboxState('chk-campina-respect-bg', true);
    setElementDisplay('campina-extra-elements-wrap', 'none');
    setInputValue('campina-extra-elements', '');
    setInputValue('campina-format', 'reel');
    setInputValue('campina-date', '');
    setInputValue('campina-theme', '');
    setInputValue('campina-typography-style', 'auto');
    setInputValue('campina-brand-treatment', 'auto');
    setInputValue('campina-color-palette', 'auto');
    setInputValue('campina-poster-reference', 'auto');
    setElementDisplay('campina-art-analysis-card', 'none');
    setElementHtml('campina-art-analysis-text', '');
    setElementHtml('campina-art-vibe-tag', '');
    setElementDisplay('campina-slogan-alternatives-wrap', 'none');
    setElementHtml('campina-slogan-pills', '');
    setInputValue('campina-hero-headline', '');
    setInputValue('campina-subline-headline', '');
    setInputValue('campina-scene-hint', '');
    setInputValue('campina-scene-prompt', '');
    setElementHtml('campina-scene-reasoning-list', '');
    const sceneMetaEl = document.getElementById('campina-scene-meta');
    if (sceneMetaEl) {
      sceneMetaEl.innerHTML = '';
      sceneMetaEl.style.display = 'none';
    }
    const sceneReasoningEl = document.getElementById('campina-scene-reasoning');
    if (sceneReasoningEl) sceneReasoningEl.open = false;
    campinaSceneEdited = false;
    window._draftPlanContext = null;
    setElementDisplay('campina-image-prompt-box', 'none');
    setInputValue('campina-image-prompt-text', '');
    setElementDisplay('campina-ai-img-preview', 'none');
    setElementSrc('campina-ai-img-result', '');
    campinaBackgroundImagePath = '';

    setInputValue('ai-generated-text', '');
    setElementDisplay('ai-result-box', 'none');
    setElementDisplay('ai-editorial-plan-badge', 'none');
    setElementDisplay('btn-apply-ai-copy', 'none');

    const aiModalEl = document.getElementById('ai-modal');
    if (aiModalEl) {
      aiModalEl.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]), textarea').forEach(el => {
        el.value = '';
      });
      aiModalEl.style.display = 'none';
    }

    if (typeof switchAiModalTab === 'function') {
      const brand = (AppState.config?.pageName || '').toLowerCase();
      if (brand.includes('kmarket')) {
        switchAiModalTab('kmarket');
      } else if (brand.includes('campiña') || brand.includes('cabaña')) {
        switchAiModalTab('campina');
      } else {
        switchAiModalTab('general');
      }
    }
  }

  function resetComposerMediaState() {
    setInputValue('media-file-input', '');
    ComposerState.mediaFiles = [];
    ComposerState.selectedWatermarkId = null;
    renderMediaPreviews();

    setCheckboxState('chk-use-ai-image', false);
    setElementDisplay('ai-image-controls', 'none');
    setCheckboxState('chk-use-base-image', false);
    setElementDisplay('lbl-use-base-image', 'none');
    setInputValue('ai-image-format-select', 'feed');

    setElementDisplay('btn-watermark-overlay', 'inline-flex');
    setElementDisplay('btn-campina-flyer-trigger', 'none');
    setElementDisplay('btn-kmarket-designer-trigger', 'none');
    setElementDisplay('btn-create-ad-poster', 'none');
  }

  function resetComposerStoryState() {
    if (chkAlsoShareStory) chkAlsoShareStory.checked = false;
    if (window.StoryDesigner) window.StoryDesigner.reset();
    if (storyTimingBox) storyTimingBox.style.display = 'none';
    const defaultStrat = document.querySelector('input[name="story_strategy"][value="single"]');
    if (defaultStrat) {
      defaultStrat.checked = true;
      defaultStrat.dispatchEvent(new Event('change'));
    }
    const defaultTiming = document.querySelector('input[name="story_schedule_timing"][value="same_time"]');
    if (defaultTiming) {
      defaultTiming.checked = true;
      defaultTiming.dispatchEvent(new Event('change'));
    }
    setInputValue('story-custom-datetime', '');
    setElementDisplay('story-custom-datetime-wrap', 'none');
    setCheckboxState('chk-story-monthly-extension', true);
  }

  function resetComposerMusicState() {
    if (typeof window.resetStoryMusic === 'function') {
      window.resetStoryMusic();
    } else {
      setCheckboxState('chk-story-music-enabled', false);
      setElementDisplay('story-music-drawer', 'none');
    }
    setInputValue('music-search-input', '');
    setInputValue('jamendo-search-input', '');
    setInputValue('story-audio-file-input', '');
    setInputValue('music-trim-slider', '0');
    setCheckboxState('chk-music-sticker', true);
    setElementDisplay('story-active-music-panel', 'none');
    setElementDisplay('story-video-success-box', 'none');
  }

  function resetComposerScheduleState() {
    const nextSlotRadio = document.querySelector('input[name="schedule_option"][value="next_slot"]');
    if (nextSlotRadio) {
      nextSlotRadio.checked = true;
      document.querySelectorAll('.schedule-radio').forEach(sr => {
        sr.classList.toggle('active', sr.querySelector('input')?.value === 'next_slot');
      });
    }
    setElementDisplay('custom-date-container', 'none');
    setInputValue('custom-schedule-datetime', '');
    if (btnSubmitText) btnSubmitText.textContent = 'Agendar en Próximo Slot';
    window._editingScheduledPostId = null;
    window._editingPostOriginalStatus = null;
  }

  function resetComposerFlyerModals() {
    if (typeof closeCampinaModal === 'function') closeCampinaModal();
    setInputValue('campina-flyer-headline', '');
    setInputValue('campina-flyer-subline', '');
    setInputValue('campina-flyer-badge', '');
    setInputValue('campina-flyer-style', 'editorial');

    if (typeof closeKmarketModal === 'function') closeKmarketModal();
    setInputValue('kmarket-designer-prod-name', '');
    setInputValue('kmarket-designer-notes', '');

    setElementDisplay('modal-interactive-stamp', 'none');
  }

  function resetComposerFormState() {
    setInputValue('post-content', '');
    setInputValue('post-title', '');

    setElementText('counter-fb', 'FB: 0');
    if (counterIg) {
      counterIg.textContent = 'IG: 0 / 2200';
      counterIg.classList.remove('text-rose');
    }

    const chkFb = document.getElementById('platform-fb');
    if (chkFb) chkFb.checked = true;
    const chkIg = document.getElementById('platform-ig');
    if (chkIg) chkIg.checked = true;
    updatePlatformToggles();

    const feedRadio = document.querySelector('input[name="post_type"][value="feed"]');
    if (feedRadio) {
      feedRadio.checked = true;
      document.querySelectorAll('.radio-pill').forEach(pill => {
        const inp = pill.querySelector('input[name="post_type"]');
        pill.classList.toggle('active', inp?.value === 'feed');
      });
    }

    resetComposerMediaState();
    resetComposerStoryState();
    resetComposerMusicState();
    resetComposerScheduleState();
    resetComposerFlyerModals();
    hidePipPanel();
    const manualDetails = document.getElementById('media-manual-details');
    if (manualDetails) manualDetails.open = true;

    window._editingScheduledPostId = null;
    window._editingPostOriginalStatus = null;
    window._draftPlanContext = null;

    const draftBanner = document.getElementById('composer-editing-draft-banner');
    if (draftBanner) {
      draftBanner.classList.add('d-none');
      draftBanner.style.display = 'none';
    }

    const draftTitleEl = document.getElementById('composer-editing-draft-title');
    if (draftTitleEl) draftTitleEl.textContent = 'Editando borrador';
    const draftMetaEl = document.getElementById('composer-editing-draft-meta');
    if (draftMetaEl) {
      draftMetaEl.textContent = '';
      draftMetaEl.style.display = 'none';
    }

    const geminiCard = document.getElementById('composer-gemini-prompt-card');
    if (geminiCard) {
      const promptText = document.getElementById('composer-gemini-prompt-text');
      if (promptText) promptText.value = '';
      const promptConcept = document.getElementById('composer-gemini-prompt-concept');
      if (promptConcept) promptConcept.textContent = 'Concepto';
      const promptAttachHint = document.getElementById('composer-gemini-attach-hint');
      if (promptAttachHint) {
        promptAttachHint.textContent = '';
        promptAttachHint.style.display = 'none';
      }
      const overlayHeadline = document.getElementById('composer-gemini-overlay-headline');
      if (overlayHeadline) overlayHeadline.textContent = '--';
      const overlaySubline = document.getElementById('composer-gemini-overlay-subline');
      if (overlaySubline) overlaySubline.textContent = '--';
      const promptVariants = document.getElementById('composer-gemini-prompt-variants');
      if (promptVariants) promptVariants.innerHTML = '';
      const promptContent = document.getElementById('composer-gemini-prompt-content');
      if (promptContent) {
        promptContent.classList.add('d-none');
        promptContent.style.display = 'none';
      }
      const promptLoading = document.getElementById('composer-gemini-prompt-loading');
      if (promptLoading) {
        promptLoading.classList.add('d-none');
        promptLoading.style.display = 'none';
      }
      const promptError = document.getElementById('composer-gemini-prompt-error');
      if (promptError) {
        promptError.classList.add('d-none');
        promptError.style.display = 'none';
        promptError.textContent = '';
      }
      currentGeminiPromptData = null;
      updateGeminiCardVisibility();
    }

    const composerPane = document.getElementById('tab-composer');
    if (composerPane) {
      composerPane.querySelectorAll('input[type="text"], input[type="datetime-local"], textarea').forEach(el => {
        el.value = '';
      });
    }

    switchPreviewTab('fb');
    updateLivePreviews();
    if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
    if (typeof window.syncStorySectionsVisibility === 'function') window.syncStorySectionsVisibility();
  }

  function resetComposerProcess(silent = false) {
    resetComposerFormState();
    resetAiModalState();
    if (!silent) {
      showToast('Proceso reiniciado: Composer y Asistente IA en blanco', 'info');
    }
  }

  window.resetComposerProcess = resetComposerProcess;
  window.resetAiModalState = resetAiModalState;
  window.resetComposerFormState = resetComposerFormState;

  function bindResetControls() {
    if (btnClearComposer) {
      btnClearComposer.addEventListener('click', () => {
        if (confirm('¿Limpiar el redactor? Se borrará el texto, los archivos y la programación.')) {
          resetComposerProcess();
        }
      });
    }
    if (btnResetComposerTop) {
      btnResetComposerTop.addEventListener('click', () => {
        if (confirm('¿Limpiar el redactor? Se borrará el texto, los archivos y la programación.')) {
          resetComposerProcess();
        }
      });
    }
    if (btnResetAiModal) {
      btnResetAiModal.addEventListener('click', () => {
        resetAiModalState();
        showToast('Asistente IA restablecido y en blanco', 'info');
      });
    }
  }

  // ==========================================
  // MODAL ASISTENTE IA & GENERADOR ESPECIALIZADO
  // ==========================================
  const aiModal = document.getElementById('ai-modal');
  const btnOpenAiModal = document.getElementById('btn-open-ai-modal');
  const btnCloseAiModal = document.getElementById('btn-close-ai-modal');
  const btnCancelAi = document.getElementById('btn-cancel-ai');
  const btnResetAiModal = document.getElementById('btn-reset-ai-modal');
  const btnGenerateAiCopy = document.getElementById('btn-generate-ai-copy');
  const btnGenerateKmarketAi = document.getElementById('btn-generate-kmarket-ai');
  const btnGenerateCampinaAi = document.getElementById('btn-generate-campina-ai');
  const aiGeneratedText = document.getElementById('ai-generated-text');
  const btnApplyAiCopy = document.getElementById('btn-apply-ai-copy');
  const btnCopyImagePrompt = document.getElementById('btn-copy-image-prompt');
  const kmarketImagePromptText = document.getElementById('kmarket-image-prompt-text');

  function switchAiModalTab(mode) {
    document.querySelectorAll('.preview-tab[data-ai-mode]').forEach(t => {
      t.classList.toggle('active', t.dataset.aiMode === mode);
    });
    document.querySelectorAll('.ai-mode-pane').forEach(p => {
      p.style.display = 'none';
      p.classList.remove('active');
    });

    const activePane = document.getElementById(`ai-pane-${mode}`);
    if (activePane) {
      activePane.style.display = 'block';
      activePane.classList.add('active');
    }
    if (mode === 'kmarket' && typeof syncKmarketModalThumb === 'function') {
      syncKmarketModalThumb();
    }
    if (mode === 'campina' && typeof syncCampinaModalThumb === 'function') {
      syncCampinaModalThumb();
    }
    if (mode === 'agendio' && typeof syncAgendioModalThumb === 'function') {
      syncAgendioModalThumb();
    }
  }

  const closeAi = () => { if (aiModal) aiModal.style.display = 'none'; };

  async function handleGenerateAiGeneralCopy() {
    const topic = document.getElementById('ai-topic')?.value.trim();
    const tone = document.getElementById('ai-tone')?.value;
    const goal = document.getElementById('ai-goal')?.value;
    const customInstructions = document.getElementById('ai-custom-inst')?.value.trim();

    if (!topic) {
      showToast('Por favor describe brevemente de qué trata tu post', 'error');
      return;
    }

    btnGenerateAiCopy.disabled = true;
    btnGenerateAiCopy.innerHTML = '<span>Generando con Gemini...</span>';

    try {
      const res = await fetch('/api/ai/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic,
          tone,
          goal,
          customInstructions,
          brandName: AppState.config ? AppState.config.pageName : ''
        })
      });
      const json = await res.json();

      if (json.success && json.data) {
        if (aiGeneratedText) aiGeneratedText.value = json.data.fullPost;
        setElementDisplay('ai-result-box', 'block');
        setElementDisplay('btn-apply-ai-copy', 'inline-flex');

        const planBadge = document.getElementById('ai-editorial-plan-badge');
        const planName = document.getElementById('ai-editorial-plan-name');
        const planDesc = document.getElementById('ai-editorial-plan-desc');
        if (json.data.editorialPlan && planBadge && planName && planDesc) {
          planName.textContent = json.data.editorialPlan.angleName || 'Estrategia Planificada';
          planDesc.textContent = json.data.editorialPlan.structureDescription || 'Estructura sobria sin repeticiones';
          planBadge.style.display = 'flex';
        } else if (planBadge) {
          planBadge.style.display = 'none';
        }

        showToast('¡Copy generado con éxito!', 'success');
      } else {
        showToast('Error: ' + (json.error || 'Error desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión con IA: ' + err.message, 'error');
    } finally {
      btnGenerateAiCopy.disabled = false;
      btnGenerateAiCopy.innerHTML = '<span>Generar copy y hashtags con Gemini</span>';
    }
  }

  async function handleGenerateKmarketAiPromptAndCopy() {
    const prodName = document.getElementById('kmarket-prod-name')?.value.trim();
    const prodDesc = document.getElementById('kmarket-prod-desc')?.value.trim();

    if (!prodName) {
      showToast('Ingresa el nombre del producto (ej: Ramen Buldak, Bebida Milkis...)', 'error');
      return;
    }

    btnGenerateKmarketAi.disabled = true;
    btnGenerateKmarketAi.innerHTML = '<span>Generando prompt 4:5 y copy con Gemini...</span>';

    try {
      const res = await fetch('/api/ai/kmarket-product', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productName: prodName, description: prodDesc })
      });
      const json = await res.json();

      if (json.success && json.data) {
        if (kmarketImagePromptText) kmarketImagePromptText.value = json.data.masterImagePrompt;
        setElementDisplay('kmarket-image-prompt-box', 'block');

        if (aiGeneratedText) aiGeneratedText.value = json.data.postCopy;
        setElementDisplay('ai-result-box', 'block');
        setElementDisplay('btn-apply-ai-copy', 'inline-flex');

        showToast('¡Prompt 4:5 y Copy generados exitosamente!', 'success');
      } else {
        showToast('Error: ' + json.error, 'error');
      }
    } catch (e) {
      showToast('Error: ' + e.message, 'error');
    } finally {
      btnGenerateKmarketAi.disabled = false;
      btnGenerateKmarketAi.innerHTML = '<span>Generar prompt 4:5 y copy Kmarket</span>';
    }
  }

  async function handleCopyKmarketImagePrompt() {
    if (!kmarketImagePromptText?.value) return;
    try {
      await navigator.clipboard.writeText(kmarketImagePromptText.value);
      showToast('📋 ¡Prompt copiado al portapapeles! Pégalo en Gemini / Midjourney', 'success');
      btnCopyImagePrompt.textContent = '✅ ¡Copiado!';
      setTimeout(() => { btnCopyImagePrompt.textContent = '📋 Copiar Prompt'; }, 2500);
    } catch (error_) {
      console.warn('[Composer] Fallback copia manual prompt:', error_);
      kmarketImagePromptText.select();
      showToast('Texto seleccionado. Presiona Ctrl+C para copiar', 'info');
    }
  }

  function syncPipToCampinaIfPanelVisible() {
    const pipPanel = document.getElementById('composer-post-image-panel');
    const isPanelVisible = pipPanel && pipPanel.style.display !== 'none';
    const campinaTheme = document.getElementById('campina-theme');
    const campinaDate = document.getElementById('campina-date');
    const campinaBgCard = document.getElementById('campina-bg-card');

    if (isPanelVisible) {
      const pipTema = document.getElementById('pip-tema');
      const pipOcasion = document.getElementById('pip-ocasion');
      if (campinaTheme && pipTema) campinaTheme.value = pipTema.value;
      if (campinaDate && pipOcasion) campinaDate.value = pipOcasion.value;
      if (campinaTheme) {
        campinaTheme.disabled = true;
        campinaTheme.title = 'Se edita en el paso 3 (Imagen del post)';
      }
      if (campinaDate) {
        campinaDate.disabled = true;
        campinaDate.title = 'Se edita en el paso 3 (Imagen del post)';
      }
      if (campinaBgCard) {
        campinaBgCard.style.display = 'none';
      }
    } else {
      if (campinaTheme) {
        campinaTheme.disabled = false;
        campinaTheme.removeAttribute('title');
      }
      if (campinaDate) {
        campinaDate.disabled = false;
        campinaDate.removeAttribute('title');
      }
      if (campinaBgCard) {
        campinaBgCard.style.display = 'block';
      }
    }
  }

  function bindMoreAiToolsMenu() {
    const btnMoreAiTools = document.getElementById('btn-more-ai-tools');
    const moreAiDropdown = document.getElementById('more-ai-dropdown');
    const moreAiMenu = document.getElementById('more-ai-menu');
    const btnOpenCampina = document.getElementById('btn-open-ai-campina-tab');

    if (!btnMoreAiTools || !moreAiDropdown) return;

    function closeMoreAiMenu() {
      moreAiDropdown.style.display = 'none';
      btnMoreAiTools.setAttribute('aria-expanded', 'false');
    }

    function openMoreAiMenu() {
      const brand = (AppState.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
      const isCampina = brand.includes('campiña') || brand.includes('campina') || brand.includes('cabaña') || brand.includes('cabana');
      if (btnOpenCampina) {
        btnOpenCampina.style.display = isCampina ? 'block' : 'none';
      }
      moreAiDropdown.style.display = 'flex';
      btnMoreAiTools.setAttribute('aria-expanded', 'true');
    }

    btnMoreAiTools.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = moreAiDropdown.style.display === 'flex';
      if (isOpen) {
        closeMoreAiMenu();
      } else {
        openMoreAiMenu();
      }
    });

    document.addEventListener('click', (e) => {
      if (moreAiMenu && !moreAiMenu.contains(e.target)) {
        closeMoreAiMenu();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeMoreAiMenu();
      }
    });

    moreAiDropdown.querySelectorAll('.more-ai-item').forEach(item => {
      item.addEventListener('click', () => {
        closeMoreAiMenu();
      });
    });

    if (btnOpenCampina) {
      btnOpenCampina.addEventListener('click', () => {
        syncPipToCampinaIfPanelVisible();
        if (aiModal) aiModal.style.display = 'flex';
        const tabCampina = document.getElementById('btn-ai-tab-campina');
        if (tabCampina) tabCampina.style.display = 'inline-block';
        switchAiModalTab('campina');
      });
    }
  }

  function bindAiModalGeneralControls() {
    document.querySelectorAll('.preview-tab[data-ai-mode]').forEach(tab => {
      tab.addEventListener('click', () => {
        switchAiModalTab(tab.dataset.aiMode);
      });
    });

    if (btnOpenAiModal) {
      btnOpenAiModal.addEventListener('click', () => {
        syncPipToCampinaIfPanelVisible();
        if (aiModal) aiModal.style.display = 'flex';
        const brand = (AppState.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
        const igUser = (AppState.config?.instagramUsername || '').toLowerCase();
        const activeAccId = AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id') || '';

        const isAgendio = brand.includes('agendio') || igUser.includes('agendio') || activeAccId === '1236967112842449';
        const isKmarket = brand.includes('kmarket');
        const isCampina = brand.includes('campiña') || brand.includes('campina') || brand.includes('cabaña') || brand.includes('cabana');

        const tabAgendio = document.getElementById('btn-ai-tab-agendio');
        const tabKmarket = document.getElementById('btn-ai-tab-kmarket');
        const tabCampina = document.getElementById('btn-ai-tab-campina');

        // Aislar estrictamente pestañas de marcas propietarias: "SOLO EN EL DE ESTE"
        if (tabAgendio) tabAgendio.style.display = isAgendio ? 'inline-block' : 'none';
        if (tabKmarket) tabKmarket.style.display = isKmarket ? 'inline-block' : 'none';
        if (tabCampina) tabCampina.style.display = isCampina ? 'inline-block' : 'none';

        if (isAgendio) {
          switchAiModalTab('agendio');
        } else if (isKmarket) {
          switchAiModalTab('kmarket');
        } else if (isCampina) {
          switchAiModalTab('campina');
        } else {
          switchAiModalTab('general');
        }
      });
    }

    if (btnCloseAiModal) btnCloseAiModal.addEventListener('click', closeAi);
    if (btnCancelAi) btnCancelAi.addEventListener('click', closeAi);

    if (btnGenerateAiCopy) {
      btnGenerateAiCopy.addEventListener('click', handleGenerateAiGeneralCopy);
    }

    if (btnGenerateKmarketAi) {
      btnGenerateKmarketAi.addEventListener('click', handleGenerateKmarketAiPromptAndCopy);
    }

    if (btnCopyImagePrompt) {
      btnCopyImagePrompt.addEventListener('click', handleCopyKmarketImagePrompt);
    }

    if (btnApplyAiCopy) {
      btnApplyAiCopy.addEventListener('click', () => {
        postContent.value = aiGeneratedText.value;
        updateLivePreviews();
        closeAi();
        showToast('Copy insertado en el editor', 'success');
      });
    }
  }

  // =======================================================
  // ESCÁNER INTELIGENTE DE PRODUCTO KMARKET (Visión + Búsqueda)
  // =======================================================
  let kmarketScannedImagePath = '';
  let currentScannedProduct = null;
  const kmarketScanFileInput = document.getElementById('kmarket-scan-file-input');
  const btnScanProductAuto = document.getElementById('btn-scan-product-auto');
  const btnGenerateKmarketDirectPoster = document.getElementById('btn-generate-kmarket-direct-poster');
  const btnModalGenerateFlux = document.getElementById('btn-modal-generate-flux-image');
  const kmarketScanImg = document.getElementById('kmarket-scan-img');
  const kmarketScanPlaceholder = document.getElementById('kmarket-scan-placeholder');
  const kmarketScanStatus = document.getElementById('kmarket-scan-status');
  const modalImgPreview = document.getElementById('kmarket-ai-img-preview');
  const modalImgResult = document.getElementById('kmarket-ai-img-result');

  function updateKmarketPreviewDisplay(previewUrl, statusText) {
    if (kmarketScanImg) {
      kmarketScanImg.src = previewUrl;
      kmarketScanImg.style.display = 'block';
    }
    if (kmarketScanPlaceholder) kmarketScanPlaceholder.style.display = 'none';
    if (kmarketScanStatus) kmarketScanStatus.textContent = statusText;
  }

  async function uploadKmarketScanFile(file) {
    try {
      const localPreview = URL.createObjectURL(file);
      updateKmarketPreviewDisplay(localPreview, `Subiendo foto de "${file.name}"...`);
    } catch (_blobErr) {
      // Ignorar si URL.createObjectURL no está soportado
    }

    const formData = new FormData();
    formData.append('files', file);

    const res = await fetch('/api/media/upload', {
      method: 'POST',
      body: formData
    });
    const json = await res.json();

    if (json.success && json.data?.length > 0) {
      const uploadedUrl = json.data[0].url || json.data[0].filepath;
      kmarketScannedImagePath = uploadedUrl;
      updateKmarketPreviewDisplay(uploadedUrl, `Foto lista. Presiona "Escanear e Investigar Producto".`);

      if (!ComposerState.mediaFiles.includes(uploadedUrl)) {
        ComposerState.mediaFiles.unshift(uploadedUrl);
        renderMediaPreviews();
        updateLivePreviews();
      }
      showToast('Foto cargada. Ahora presiona "Escanear e Investigar Producto"', 'info');
    } else {
      throw new Error(json.error || 'Desconocido');
    }
  }

  function buildKmarketMasterPrompt(prodName, brand = '', details = '') {
    const prod = (prodName || '').trim() || 'este producto';
    const brandStr = brand ? ` (${brand})` : '';
    const descStr = details ? `\nDetalles: ${details}` : '';
    return `Actúa como diseñador gráfico senior experto en marketing. Crea una imagen publicitaria de este producto ("${prod}"), 4:5 vertical para Instagram, usando la foto adjunta como referencia obligatoria del producto.

REGLAS:
1. ENVASE INTOCABLE: NO redibujes, rediseñes ni reinterpretes el envase de la foto. Si aparece en la imagen, debe ser idéntico al de la foto: misma forma, ilustraciones, logo, textos y colores. Si no puedes conservarlo exacto, muestra solo el producto (sin envase) en vez de inventar un envase nuevo.
2. ESCENA NUEVA: crea una escena publicitaria apetitosa alrededor del producto (fondo, luz y composición propios); no copies la foto tal cual. Puedes buscar online cómo luce el producto por fuera del envase, solo para representarlo con fidelidad.
3. TITULAR: el nombre del producto en español, con un lettering inspirado en el logo del envase (mismo carácter, proporciones y color), limpio y elegante: sin redondear, sin estilo cómic, sin contornos gruesos ni bordes de color, sin sombras fuertes ni efectos 3D y sin tipografías genéricas.
4. SUBTÍTULO: una línea corta, en fuente más pequeña, sobria y coherente con el titular.
5. Todo el texto en español y con ortografía correcta. No menciones ninguna tienda ni pongas frases como "comprar ahora". La marca y el "sabor coreano" solo de forma pequeña y discreta.\n\nProducto: ${prod}${brandStr}${descStr}`.trim();
  }

  function applyScannedProductData(data) {
    currentScannedProduct = data;
    const prodName = data.name || data.productName || '';
    if (prodName) setInputValue('kmarket-prod-name', prodName);
    const prodDesc = formatProductDetailsText(data);
    setInputValue('kmarket-prod-desc', prodDesc);

    const masterPrompt = data.masterImagePrompt || buildKmarketMasterPrompt(prodName, data.brand, prodDesc);
    setInputValue('kmarket-image-prompt-text', masterPrompt);
    setElementDisplay('kmarket-image-prompt-box', 'block');

    const copy = data.suggestedCopy || data.copyPost || '';
    if (copy) {
      setInputValue('ai-generated-text', copy);
      setElementDisplay('ai-result-box', 'block');
      setElementDisplay('btn-apply-ai-copy', 'inline-flex');
    }

    setElementHtml('kmarket-scan-status', `✅ Identificado: <strong>${prodName || 'Producto'}</strong> (${data.brand || 'Corea'}).`);
  }

  async function handleScanProductAuto() {
    const targetPath = kmarketScannedImagePath || (ComposerState.mediaFiles?.length > 0 ? ComposerState.mediaFiles[0] : null);
    if (!targetPath) {
      showToast('Primero selecciona o sube una foto del empaque del producto', 'warning');
      return;
    }

    btnScanProductAuto.disabled = true;
    btnScanProductAuto.textContent = 'Investigando producto...';
    if (kmarketScanStatus) kmarketScanStatus.textContent = 'Gemini está analizando el empaque e investigando ingredientes y notas de sabor...';
    showToast('Investigando producto en internet con Gemini...', 'info');

    try {
      const res = await fetch('/api/ai/scan-product', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imagePath: targetPath })
      });

      const contentType = res.headers.get('content-type') || '';
      let json;
      if (contentType.includes('application/json')) {
        json = await res.json();
      } else {
        const text = await res.text();
        throw new Error(`Respuesta no válida del servidor (${res.status}): ${text.slice(0, 100)}`);
      }

      if (json.success && json.data) {
        applyScannedProductData(json.data);
        showToast('¡Producto investigado con éxito! Ficha y Copy listos.', 'success');
      } else {
        showToast('Error investigando producto: ' + (json.error || 'Error desconocido'), 'error');
        if (kmarketScanStatus) kmarketScanStatus.textContent = 'No se pudo identificar: ' + (json.error || '');
      }
    } catch (err) {
      showToast('Error al investigar producto: ' + err.message, 'error');
      if (kmarketScanStatus) kmarketScanStatus.textContent = 'Error: ' + err.message;
    } finally {
      btnScanProductAuto.disabled = false;
      btnScanProductAuto.textContent = 'Escanear e investigar producto';
    }
  }

  async function handleGenerateKmarketDirectPoster() {
    const prodName = document.getElementById('kmarket-prod-name')?.value.trim();
    const prodDesc = document.getElementById('kmarket-prod-desc')?.value.trim();
    const targetImg = kmarketScannedImagePath || (ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0 ? ComposerState.mediaFiles[0] : null);

    if (!targetImg) {
      showToast('Sube la foto del producto para que el diseñador la use como referencia', 'warning');
      return;
    }

    btnGenerateKmarketDirectPoster.disabled = true;
    btnGenerateKmarketDirectPoster.innerHTML = '<span>Diseñando afiche 4:5...</span>';
    showToast('Diseñando afiche publicitario 4:5 con Gemini Flash Lite...', 'info');

    try {
      const res = await fetch('/api/ai/kmarket-designer-poster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseImageUrl: targetImg,
          productName: prodName,
          extraNotes: prodDesc || '',
          scannedData: currentScannedProduct
        })
      });
      const json = await res.json();
      if (json.success && json.data?.url) {
        ComposerState.mediaFiles = [json.data.url];
        renderMediaPreviews();
        updateLivePreviews();

        if (modalImgResult) modalImgResult.src = json.data.url;
        if (modalImgPreview) modalImgPreview.style.display = 'block';

        showToast('¡Afiche 4:5 generado y cargado al Composer!', 'success');
      } else {
        showToast('Error generando afiche: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
    } finally {
      btnGenerateKmarketDirectPoster.disabled = false;
      btnGenerateKmarketDirectPoster.innerHTML = '<span>Generar afiche 4:5</span>';
    }
  }

  async function handleOpenGeminiWebFloating() {
    const prodName = document.getElementById('kmarket-prod-name')?.value.trim() || 'este producto';
    const prodDesc = document.getElementById('kmarket-prod-desc')?.value.trim() || '';
    const brand = currentScannedProduct?.brand || '';
    const promptInput = document.getElementById('kmarket-image-prompt-text');
    const existingPrompt = promptInput?.value.trim();

    const promptToCopy = existingPrompt || buildKmarketMasterPrompt(prodName, brand, prodDesc);

    try {
      await navigator.clipboard.writeText(promptToCopy);
      showToast('📋 ¡Prompt maestro copiado al portapapeles! Abre Gemini Web, adjunta la foto y pega (Ctrl+V).', 'success');
    } catch (_clipErr) {
      // Ignorar si el navegador bloquea acceso asíncrono al portapapeles sin foco
    }

    window.open('https://gemini.google.com', 'GeminiWebAssistant', 'width=760,height=880,menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes,noopener,noreferrer');
  }

  function bindKmarketControls() {
    if (kmarketScanImg) {
      kmarketScanImg.onerror = () => {
        kmarketScanImg.style.display = 'none';
        if (kmarketScanPlaceholder) kmarketScanPlaceholder.style.display = 'block';
      };
    }

    if (kmarketScanFileInput) {
      kmarketScanFileInput.addEventListener('change', async () => {
        if (!kmarketScanFileInput.files || kmarketScanFileInput.files.length === 0) return;
        try {
          await uploadKmarketScanFile(kmarketScanFileInput.files[0]);
        } catch (err) {
          showToast('Error subiendo foto: ' + err.message, 'error');
          if (kmarketScanStatus) kmarketScanStatus.textContent = 'Error subiendo foto.';
        }
      });
    }

    if (btnScanProductAuto) {
      btnScanProductAuto.addEventListener('click', handleScanProductAuto);
    }

    if (btnGenerateKmarketDirectPoster) {
      btnGenerateKmarketDirectPoster.addEventListener('click', handleGenerateKmarketDirectPoster);
    }

    if (btnModalGenerateFlux && btnGenerateKmarketDirectPoster) {
      btnModalGenerateFlux.addEventListener('click', () => {
        btnGenerateKmarketDirectPoster.click();
      });
    }

    const btnOpenGeminiWebFloating = document.getElementById('btn-open-gemini-web-floating');
    if (btnOpenGeminiWebFloating) {
      btnOpenGeminiWebFloating.addEventListener('click', handleOpenGeminiWebFloating);
    }

    const prodNameInput = document.getElementById('kmarket-prod-name');
    const prodDescInput = document.getElementById('kmarket-prod-desc');
    const refreshPromptBox = () => {
      const promptBox = document.getElementById('kmarket-image-prompt-box');
      if (promptBox && promptBox.style.display !== 'none') {
        const pName = prodNameInput?.value.trim();
        const pDesc = prodDescInput?.value.trim();
        const brand = currentScannedProduct?.brand || '';
        if (pName) {
          setInputValue('kmarket-image-prompt-text', buildKmarketMasterPrompt(pName, brand, pDesc));
        }
      }
    };
    if (prodNameInput) prodNameInput.addEventListener('input', refreshPromptBox);
    if (prodDescInput) prodDescInput.addEventListener('input', refreshPromptBox);
  }

  // =======================================================
  // FOTO DE FONDO & GENERADOR DE AFICHES CABAÑAS LA CAMPIÑA
  // =======================================================
  let campinaBackgroundImagePath = '';
  let campinaSceneEdited = false;
  const campinaBgFileInput = document.getElementById('campina-bg-file-input');
  const btnSelectCampinaBg = document.getElementById('btn-select-campina-bg');
  const btnUseComposerBg = document.getElementById('btn-use-composer-bg');
  const campinaBgImg = document.getElementById('campina-bg-img');
  const campinaBgPlaceholder = document.getElementById('campina-bg-placeholder');
  const campinaBgStatus = document.getElementById('campina-bg-status');
  const campinaImagePromptText = document.getElementById('campina-image-prompt-text');
  const btnCopyCampinaImagePrompt = document.getElementById('btn-copy-campina-image-prompt');
  const btnOpenGeminiWebCampina = document.getElementById('btn-open-gemini-web-campina');
  const btnGenerateCampinaDirectPoster = document.getElementById('btn-generate-campina-direct-poster');
  const btnModalGenerateCampinaImage = document.getElementById('btn-modal-generate-campina-image');
  const btnGenerateCampinaEditorialFlyer = document.getElementById('btn-generate-campina-editorial-flyer');
  const chkCampinaRespectBg = document.getElementById('chk-campina-respect-bg');
  const campinaExtraElements = document.getElementById('campina-extra-elements');
  const campinaHeroHeadline = document.getElementById('campina-hero-headline');
  const campinaSublineHeadline = document.getElementById('campina-subline-headline');
  const campinaTypographyStyle = document.getElementById('campina-typography-style');
  const campinaBrandTreatment = document.getElementById('campina-brand-treatment');
  const campinaColorPalette = document.getElementById('campina-color-palette');
  const campinaPosterReference = document.getElementById('campina-poster-reference');
  const campinaArtVibeTag = document.getElementById('campina-art-vibe-tag');
  const campinaArtAnalysisText = document.getElementById('campina-art-analysis-text');
  const campinaTypoVibeBadge = document.getElementById('campina-typo-vibe-badge');
  const campinaTypoDesc = document.getElementById('campina-typo-desc');
  const campinaSloganAlternativesWrap = document.getElementById('campina-slogan-alternatives-wrap');
  const campinaSloganPills = document.getElementById('campina-slogan-pills');
  const campinaAiImgResult = document.getElementById('campina-ai-img-result');

  const campinaTypoDescriptions = {
    auto: {
      name: '✨ Auto-detectar',
      desc: 'La IA detecta automáticamente si el tema es quincho, escapada de pareja o naturaleza y selecciona la fuente ideal.',
      badgeColor: 'rgba(59, 130, 246, 0.15)',
      textColor: '#3b82f6'
    },
    rustic_timber: {
      name: '🪵 Rústico Noble',
      desc: 'Tipografía display robusta inspirada en rótulos tallados en madera noble o forja rústica. Bisel cálido y sombra natural proyectada.',
      badgeColor: 'rgba(217, 119, 6, 0.15)',
      textColor: '#d97706'
    },
    kinfolk_luxury: {
      name: '✨ Serif Boutique',
      desc: 'Serif de altísimo contraste con ligaduras refinadas y elegancia editorial contemporánea. Tono blanco marfil y resplandor sutil.',
      badgeColor: 'rgba(168, 85, 247, 0.15)',
      textColor: '#a855f7'
    },
    natgeo_adventure: {
      name: '🏔️ Bold Naturaleza',
      desc: 'Sans-serif condensada monumental, mayúsculas geométricas de gran peso visual, trazo limpio y sombra arquitectónica sólida.',
      badgeColor: 'rgba(16, 185, 129, 0.15)',
      textColor: '#10b981'
    },
    botanical_minimal: {
      name: '🌿 Botánica Zen',
      desc: 'Sans-serif geométrica refinada, ligera y sumamente espaciada (letter-spacing amplio). Elegancia zen y máximo respiro visual.',
      badgeColor: 'rgba(14, 165, 233, 0.15)',
      textColor: '#0ea5e9'
    },
    patria_heritage: {
      name: '🇨🇱 Tradición Chilena',
      desc: 'Tipografía display con carácter de imprenta tradicional chilena estilizada. Remates firmes, calidez campestre y celebración auténtica.',
      badgeColor: 'rgba(239, 68, 68, 0.15)',
      textColor: '#ef4444'
    },
    handcraft_script: {
      name: '✍️ Caligrafía Artesanal',
      desc: 'Tipografía script fluida y hecha a mano con ligaduras cálidas. Sensación acogedora, cercana y artesanal.',
      badgeColor: 'rgba(236, 72, 153, 0.15)',
      textColor: '#ec4899'
    },
    retro_travel_70s: {
      name: '📻 Retro Viajero 70s',
      desc: 'Tipografía display con curvas setenteras, peso contundente y aire nostálgico de afiche turístico clásico.',
      badgeColor: 'rgba(245, 158, 11, 0.15)',
      textColor: '#f59e0b'
    },
    art_deco_geometric: {
      name: '🏛️ Art Déco Geométrico',
      desc: 'Tipografía display geométrica de los años 20 y 30. Líneas limpias, simetría noble y distinción arquitectónica.',
      badgeColor: 'rgba(99, 102, 241, 0.15)',
      textColor: '#6366f1'
    },
    celebration_modern: {
      name: '🎉 Celebración Moderna',
      desc: 'Tipografía de impacto festivo contemporáneo. Letras audaces con ritmo vibrante para conmemoraciones y fechas especiales.',
      badgeColor: 'rgba(20, 184, 166, 0.15)',
      textColor: '#14b8a6'
    }
  };

  const campinaTreatmentDescriptions = {
    auto: '✨ Auto-acabado: La IA analiza el estilo y escoge pincelada gestual, pan de oro o madera tallada según el ambiente.',
    brush_stroke: '🖌️ Trazo de autor: Pincelada orgánica viva ("dry brushstroke") en tonos cálidos que subraya y dinamiza el eslogan.',
    gold_foil: '⚜️ Pan de oro: Letras con textura de foil dorado en relieve, bisel pulido y brillo cálido Kinfolk.',
    timber_burn: '🪵 Madera tallada 3D: Rótulo con volumen de pirograbado o bajo relieve rústico y textura de veta de madera.',
    editorial_lockup: '📐 Lockup editorial: Composición con filetes geométricos finos, micro-divisores y equilibrio de revista de diseño.',
    solar_rim: '☀️ Golden rim: Retroiluminación solar en las aristas superiores del texto, fusionándolo con la luz del bosque.',
    letterpress_emboss: '🖨️ Letterpress en relieve: Textura de bajo relieve de imprenta artesanal con sombras suaves e impresión táctil profunda.',
    paper_cutout: '✂️ Papel calado: Siluetas y letras recortadas en capas de papel artesanal con sombras paralelas tridimensionales.',
    warm_neon: '💡 Neón cálido: Trazo luminoso sutil con resplandor cálido nocturno, evocando veladas de fogón y calma.',
    chalk_hand: '🖍️ Tiza a mano: Trazo poroso de tiza blanca sobre textura rústica oscura, con estética de pizarra de campo.'
  };

  function updateCampinaTypoInfo(styleKey) {
    const info = campinaTypoDescriptions[styleKey] || campinaTypoDescriptions.auto;
    if (campinaTypoVibeBadge) {
      campinaTypoVibeBadge.textContent = info.name;
      campinaTypoVibeBadge.style.background = info.badgeColor;
      campinaTypoVibeBadge.style.color = info.textColor;
    }
    if (campinaTypoDesc) {
      const treatmentVal = campinaBrandTreatment?.value || 'auto';
      const treatmentText = treatmentVal !== 'auto'
        ? `<br><span style="color:var(--text-secondary); font-weight:500;">${campinaTreatmentDescriptions[treatmentVal] || ''}</span>`
        : '';
      campinaTypoDesc.innerHTML = `${info.desc}${treatmentText}`;
    }
  }

  function collectCampinaContentParams() {
    return {
      theme: document.getElementById('campina-theme')?.value.trim() || '',
      format: document.getElementById('campina-format')?.value || 'reel',
      targetDate: document.getElementById('campina-date')?.value.trim() || '',
      heroHeadline: campinaHeroHeadline?.value?.trim() || '',
      sublineHeadline: campinaSublineHeadline?.value?.trim() || '',
      respectBackground: chkCampinaRespectBg ? chkCampinaRespectBg.checked : true,
      extraElements: campinaExtraElements?.value?.trim() || '',
      typographyStyle: campinaTypographyStyle?.value || 'auto',
      brandTreatment: campinaBrandTreatment?.value || 'auto',
      colorPalette: campinaColorPalette?.value || 'auto',
      posterReference: campinaPosterReference?.value || 'auto',
      planContext: window._draftPlanContext || null
    };
  }

  function highlightMasterPromptUpdate() {
    if (!campinaImagePromptText) return;
    campinaImagePromptText.style.transition = 'box-shadow 0.3s ease, border-color 0.3s ease';
    campinaImagePromptText.style.borderColor = 'var(--success)';
    campinaImagePromptText.style.boxShadow = '0 0 0 2px rgba(16, 185, 129, 0.4)';
    setTimeout(() => {
      campinaImagePromptText.style.borderColor = '';
      campinaImagePromptText.style.boxShadow = '';
    }, 600);
  }

  let campinaPromptDebounceTimer = null;
  async function syncCampinaMasterPromptLive() {
    if (!campinaImagePromptText) return;

    try {
      const params = collectCampinaContentParams();
      params.theme = params.theme || 'Descanso en la naturaleza';

      const res = await fetch('/api/ai/campina-refresh-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      const json = await res.json();
      if (json.success && json.data?.masterImagePrompt) {
        campinaImagePromptText.value = json.data.masterImagePrompt;
        setElementDisplay('campina-image-prompt-box', 'block');
        highlightMasterPromptUpdate();
      }
    } catch (e) {
      console.warn('[Campina] Error sincronizando prompt maestro en vivo:', e.message);
    }
  }

  function triggerCampinaPromptDebounced() {
    clearTimeout(campinaPromptDebounceTimer);
    campinaPromptDebounceTimer = setTimeout(() => {
      syncCampinaMasterPromptLive();
    }, 450);
  }

  function updateCampinaSloganWrapVisibility() {
    const hasTheme = Boolean(document.getElementById('campina-theme')?.value?.trim());
    if (hasTheme && campinaSloganAlternativesWrap) {
      campinaSloganAlternativesWrap.style.display = 'block';
    }
  }

  function renderCampinaSloganAlternatives(alternatives = []) {
    if (!campinaSloganAlternativesWrap || !campinaSloganPills) return;
    if (!alternatives || alternatives.length === 0) {
      campinaSloganPills.innerHTML = '';
      const hasTheme = Boolean(document.getElementById('campina-theme')?.value?.trim());
      if (!hasTheme) {
        campinaSloganAlternativesWrap.style.display = 'none';
      }
      return;
    }

    campinaSloganPills.innerHTML = '';
    alternatives.forEach((alt) => {
      const item = document.createElement('div');
      item.style.cssText = 'padding:6px 10px; background:var(--bg-secondary); border:1px solid var(--border-subtle); border-radius:6px; cursor:pointer; display:flex; justify-content:space-between; align-items:center; transition:all 0.15s ease;';

      const styleKey = alt.style || 'auto';
      const styleInfo = campinaTypoDescriptions[styleKey] || (alt.style ? { name: alt.style, badgeColor: 'rgba(255,255,255,0.08)', textColor: '#E2E8F0' } : { name: 'Editorial', badgeColor: 'rgba(255,255,255,0.08)', textColor: '#E2E8F0' });

      const heroEsc = escapeHtml(alt.hero || '');
      const sublineEsc = escapeHtml(alt.subline || '');
      const badgeEsc = escapeHtml(styleInfo.name || '');

      item.innerHTML = `
        <div style="flex:1; min-width:0; padding-right:8px;">
          <strong style="font-size:0.78rem; color:var(--text-primary); display:block; margin-bottom:1px;">${heroEsc}</strong>
          <div style="font-size:0.72rem; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${sublineEsc}</div>
        </div>
        <span class="badge" style="font-size:0.65rem; background:${styleInfo.badgeColor}; color:${styleInfo.textColor}; flex-shrink:0;">${badgeEsc}</span>
      `;

      item.addEventListener('mouseenter', () => {
        item.style.borderColor = 'var(--primary)';
        item.style.background = 'rgba(59, 130, 246, 0.08)';
      });
      item.addEventListener('mouseleave', () => {
        item.style.borderColor = 'var(--border-subtle)';
        item.style.background = 'var(--bg-secondary)';
      });

      item.addEventListener('click', async () => {
        if (campinaHeroHeadline) campinaHeroHeadline.value = alt.hero || '';
        if (campinaSublineHeadline) campinaSublineHeadline.value = alt.subline || '';
        if (campinaTypographyStyle && alt.style && campinaTypoDescriptions[alt.style]) {
          campinaTypographyStyle.value = alt.style;
          updateCampinaTypoInfo(alt.style);
        }
        await syncCampinaMasterPromptLive();
        showToast(`✨ Eslogan "${alt.hero || ''}" transferido al Prompt Maestro de Gemini`, 'success');
      });

      campinaSloganPills.appendChild(item);
    });

    campinaSloganAlternativesWrap.style.display = 'block';
  }

  async function handleRegenCampinaHeadlines() {
    const theme = document.getElementById('campina-theme')?.value?.trim() || '';
    if (!theme) {
      showToast('Ingresa el tema o enfoque para generar ideas de titular', 'warning');
      return;
    }
    if (campinaSloganAlternativesWrap) {
      campinaSloganAlternativesWrap.style.display = 'block';
    }

    const btnRegen = document.getElementById('btn-campina-regen-headlines');
    const origText = btnRegen ? btnRegen.textContent : 'Otras ideas de titular';
    if (btnRegen) {
      btnRegen.disabled = true;
      btnRegen.textContent = 'Generando...';
    }

    try {
      const targetDate = document.getElementById('campina-date')?.value?.trim() || '';
      const caption = postContent ? postContent.value : '';
      const planContext = window._draftPlanContext || undefined;

      const res = await fetch('/api/ai/campina-headlines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate,
          ...(caption ? { caption } : {}),
          ...(planContext ? { planContext } : {})
        })
      });
      const json = await res.json();
      if (json.success && json.data?.options) {
        const pills = json.data.options.map(o => ({
          hero: o.hero,
          subline: o.subline,
          style: o.angle
        }));
        renderCampinaSloganAlternatives(pills);
        showToast('Nuevas ideas de titular generadas', 'success');
      } else {
        showToast('Error generando titulares: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión con IA: ' + err.message, 'error');
    } finally {
      if (btnRegen) {
        btnRegen.disabled = false;
        btnRegen.textContent = origText;
      }
    }
  }

  function syncCampinaModalThumb() {
    const baseImg = (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || (ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0 ? ComposerState.mediaFiles[0] : null) || campinaBackgroundImagePath;
    if (baseImg) {
      campinaBackgroundImagePath = baseImg;
      if (campinaBgImg) {
        campinaBgImg.src = campinaBackgroundImagePath;
        campinaBgImg.style.display = 'block';
      }
      if (campinaBgPlaceholder) campinaBgPlaceholder.style.display = 'none';
      if (campinaBgStatus) campinaBgStatus.innerHTML = 'Foto sincronizada desde el editor. Lista como base escénica.';
    }
  }

  function updateCampinaBgPreview(url, fileName) {
    campinaBackgroundImagePath = url;
    if (campinaBgImg) {
      campinaBgImg.src = url;
      campinaBgImg.style.display = 'block';
    }
    setElementDisplay('campina-bg-placeholder', 'none');
    if (campinaBgStatus) {
      campinaBgStatus.innerHTML = `✅ Foto de fondo lista (<strong>${fileName}</strong>).`;
    }

    if (!ComposerState.mediaFiles.includes(url)) {
      ComposerState.mediaFiles.unshift(url);
      renderMediaPreviews();
      updateLivePreviews();
    }
  }

  async function handleCampinaBgFileUpload() {
    if (!campinaBgFileInput?.files?.length) return;
    const file = campinaBgFileInput.files[0];

    try {
      const localPreview = URL.createObjectURL(file);
      if (campinaBgImg) {
        campinaBgImg.src = localPreview;
        campinaBgImg.style.display = 'block';
      }
      setElementDisplay('campina-bg-placeholder', 'none');
    } catch (_blobErr) {
      // Ignorar si URL.createObjectURL no está disponible en este entorno
    }

    setElementText('campina-bg-status', `Subiendo foto "${file.name}"...`);

    const formData = new FormData();
    formData.append('files', file);

    try {
      const res = await fetch('/api/media/upload', { method: 'POST', body: formData });
      const json = await res.json();
      if (json.success && json.data?.length > 0) {
        const uploadedUrl = json.data[0].url || json.data[0].filepath;
        updateCampinaBgPreview(uploadedUrl, file.name);
        showToast('Foto de fondo cargada exitosamente', 'success');
      } else {
        showToast('Error al subir: ' + (json.error || 'Desconocido'), 'error');
        setElementText('campina-bg-status', 'Error al subir foto.');
      }
    } catch (err) {
      showToast('Error subiendo foto: ' + err.message, 'error');
      setElementText('campina-bg-status', 'Error al subir foto.');
    }
  }

  function renderCampinaArtAnalysis(ana, referenceName) {
    if (!ana) return;
    setElementDisplay('campina-art-analysis-card', 'block');
    if (campinaArtVibeTag) {
      campinaArtVibeTag.textContent = referenceName || ana.movement || 'Dirección de Arte IA';
    }
    if (!campinaArtAnalysisText) return;

    let html = '';
    if (ana.concept) html += `<strong>Concepto Visual:</strong> ${ana.concept}<br>`;
    if (ana.colorVibe || ana.rationale) html += `<strong>Paleta Cromática:</strong> ${ana.colorVibe || ana.rationale}<br>`;
    if (ana.colors) {
      html += `<div style="display:flex; gap:6px; margin-top:5px; align-items:center; flex-wrap:wrap;">`;
      html += `<span style="font-size:0.68rem; color:var(--text-muted); font-weight:600;">Tonos:</span>`;
      const colorEntries = [ana.colors.primary, ana.colors.accent, ana.colors.contrast].filter(Boolean);
      for (const color of colorEntries) {
        html += `<span style="display:inline-flex; align-items:center; gap:3px; padding:2px 6px; border-radius:4px; font-size:0.65rem; background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.15);"><span style="width:10px; height:10px; border-radius:2px; background:${color}; display:inline-block;"></span> ${color}</span>`;
      }
      html += `</div>`;
    }
    campinaArtAnalysisText.innerHTML = html;
  }

  function applyCampinaGeneratedContent(data) {
    if (aiGeneratedText) aiGeneratedText.value = data.content || '';
    setElementDisplay('ai-result-box', 'block');
    setElementDisplay('btn-apply-ai-copy', 'inline-flex');

    const planBadge = document.getElementById('ai-editorial-plan-badge');
    const planName = document.getElementById('ai-editorial-plan-name');
    const planDesc = document.getElementById('ai-editorial-plan-desc');
    if (data.editorialPlan && planBadge && planName && planDesc) {
      planName.textContent = data.editorialPlan.angleName || 'Estrategia Planificada';
      planDesc.textContent = data.editorialPlan.structureDescription || 'Estructura sobria sin repeticiones';
      planBadge.style.display = 'flex';
    } else if (planBadge) {
      planBadge.style.display = 'none';
    }

    if (data.heroHeadline && campinaHeroHeadline && !campinaHeroHeadline.value.trim()) {
      campinaHeroHeadline.value = data.heroHeadline;
    }
    if (data.sublineHeadline && campinaSublineHeadline && !campinaSublineHeadline.value.trim()) {
      campinaSublineHeadline.value = data.sublineHeadline;
    }

    if (data.typographyStyle && (!campinaTypographyStyle?.value || campinaTypographyStyle.value === 'auto')) {
      updateCampinaTypoInfo(data.typographyStyle);
    }

    if (data.artDirectionAnalysis) {
      renderCampinaArtAnalysis(data.artDirectionAnalysis, data.posterReferenceName);
    }

    if (data.sloganAlternatives) {
      renderCampinaSloganAlternatives(data.sloganAlternatives);
    }

    if (data.masterImagePrompt) {
      if (campinaImagePromptText) campinaImagePromptText.value = data.masterImagePrompt;
      setElementDisplay('campina-image-prompt-box', 'block');
    }
  }

  async function deduceCampinaScene(isAuto = false) {
    if (isAuto && campinaSceneEdited) {
      return;
    }

    const theme = document.getElementById('campina-theme')?.value?.trim() || '';
    if (!theme) {
      if (!isAuto) {
        showToast('Ingresa el tema o enfoque para deducir la escena', 'error');
      }
      return;
    }

    const btnDeduce = document.getElementById('btn-campina-scene-deduce');
    const origBtnText = btnDeduce ? btnDeduce.textContent : 'Deducir escena con IA';
    if (btnDeduce) {
      btnDeduce.disabled = true;
      btnDeduce.textContent = 'Razonando...';
    }

    try {
      const targetDate = document.getElementById('campina-date')?.value?.trim() || '';
      const sceneHint = document.getElementById('campina-scene-hint')?.value?.trim() || '';
      const rawImg = campinaBackgroundImagePath || (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || (ComposerState.mediaFiles && ComposerState.mediaFiles[0]) || '';
      const imageUrl = (typeof rawImg === 'string' && rawImg.startsWith('/uploads/')) ? rawImg : undefined;
      const planContext = window._draftPlanContext || undefined;
      const caption = postContent ? postContent.value : '';

      const res = await fetch('/api/ai/campina-scene-directive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate,
          ...(sceneHint ? { sceneHint } : {}),
          ...(imageUrl ? { imageUrl } : {}),
          ...(planContext ? { planContext } : {}),
          ...(caption ? { caption } : {})
        })
      });
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        if (!isAuto || !campinaSceneEdited) {
          const promptEl = document.getElementById('campina-scene-prompt');
          if (promptEl) promptEl.value = d.sceneDirective || '';
        }
        const reasoningListEl = document.getElementById('campina-scene-reasoning-list');
        if (reasoningListEl && Array.isArray(d.reasoning)) {
          const listItems = d.reasoning.map(r => `<li>${escapeHtml(r)}</li>`).join('');
          reasoningListEl.innerHTML = `<ol style="margin:0 0 0 18px; padding:0;">${listItems}</ol>`;
        }
        const metaEl = document.getElementById('campina-scene-meta');
        if (metaEl) {
          metaEl.innerHTML = `Espacio: ${escapeHtml(d.spaceType || '')} · Enfoque: ${escapeHtml(d.audienceFocus || '')}`;
          metaEl.style.display = 'inline-block';
        }
        if (!isAuto) {
          showToast('Escena deducida exitosamente con IA', 'success');
        }
      } else {
        if (!isAuto) {
          showToast('Error deduciendo escena: ' + (json.error || 'Desconocido'), 'error');
        }
      }
    } catch (err) {
      if (!isAuto) {
        showToast('Error al deducir escena: ' + err.message, 'error');
      }
    } finally {
      if (btnDeduce) {
        btnDeduce.disabled = false;
        btnDeduce.textContent = origBtnText;
      }
    }
  }

  function getCampinaFullPrompt() {
    const master = campinaImagePromptText?.value?.trim() || '';
    const scenePrompt = document.getElementById('campina-scene-prompt')?.value?.trim() || '';
    if (scenePrompt) {
      return master ? `${master}\n\n${scenePrompt}` : scenePrompt;
    }
    return master;
  }

  async function handleCopyCampinaScene() {
    const scenePromptVal = document.getElementById('campina-scene-prompt')?.value?.trim() || '';
    if (!scenePromptVal) {
      showToast('No hay indicaciones de escena para copiar', 'info');
      return;
    }
    const btn = document.getElementById('btn-copy-campina-scene');
    try {
      await navigator.clipboard.writeText(scenePromptVal);
      showToast('Indicaciones de escena copiadas al portapapeles', 'success');
      if (btn) {
        btn.textContent = 'Copiado';
        setTimeout(() => { btn.textContent = 'Copiar solo indicaciones'; }, 2000);
      }
    } catch (err) {
      const scenePromptEl = document.getElementById('campina-scene-prompt');
      if (scenePromptEl) {
        scenePromptEl.select();
        document.execCommand('copy');
        showToast('Indicaciones de escena copiadas al portapapeles', 'success');
      }
    }
  }

  async function handleGenerateCampinaContent() {
    const params = collectCampinaContentParams();
    if (!params.theme) {
      showToast('Ingresa el tema o enfoque (ej: Asado en quincho privado, descanso en suites...)', 'error');
      return;
    }

    btnGenerateCampinaAi.disabled = true;
    btnGenerateCampinaAi.innerHTML = '<span>⚡ Generando Guión, Copy, Prompt y Eslogans con Gemini...</span>';

    try {
      const res = await fetch('/api/ai/campina-content', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      const json = await res.json();

      if (json.success && json.data) {
        applyCampinaGeneratedContent(json.data);
        showToast('¡Guión, Copy, Prompt 4:5 y Eslogans generados con éxito!', 'success');

        const hasPhoto = Boolean(campinaBackgroundImagePath || (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || (ComposerState.mediaFiles && ComposerState.mediaFiles[0]));
        const hint = document.getElementById('campina-scene-hint')?.value?.trim();
        if ((hasPhoto || hint) && !campinaSceneEdited) {
          deduceCampinaScene(true).catch(err => console.warn('[Campina] Error auto deduciendo escena:', err));
        }
      } else {
        showToast('Error: ' + json.error, 'error');
      }
    } catch (e) {
      showToast('Error: ' + e.message, 'error');
    } finally {
      btnGenerateCampinaAi.disabled = false;
      btnGenerateCampinaAi.innerHTML = '<span>Generar guión, copy y prompt 4:5</span>';
    }
  }

  async function handleCopyCampinaPrompt() {
    const fullPrompt = getCampinaFullPrompt();
    if (!fullPrompt) return;
    const hasScene = Boolean(document.getElementById('campina-scene-prompt')?.value?.trim());
    const toastMsg = hasScene
      ? 'Prompt maestro + indicaciones del post copiados'
      : '📋 ¡Prompt copiado al portapapeles! Pégalo en Gemini / Midjourney';
    try {
      await navigator.clipboard.writeText(fullPrompt);
      showToast(toastMsg, 'success');
      if (btnCopyCampinaImagePrompt) {
        btnCopyCampinaImagePrompt.textContent = '✅ ¡Copiado!';
        setTimeout(() => { btnCopyCampinaImagePrompt.textContent = '📋 Copiar Prompt'; }, 2500);
      }
    } catch (error_) {
      console.warn('[Campina] Fallback copia manual prompt:', error_);
      campinaImagePromptText?.select();
      showToast('Texto seleccionado. Presiona Ctrl+C para copiar', 'info');
    }
  }

  async function handleOpenGeminiWebCampina() {
    const fullPrompt = getCampinaFullPrompt();
    const promptToCopy = fullPrompt || document.getElementById('campina-theme')?.value || 'Afiche publicitario 4:5 para Cabañas La Campiña';
    const hasScene = Boolean(document.getElementById('campina-scene-prompt')?.value?.trim());
    const toastMsg = hasScene
      ? 'Prompt maestro + indicaciones del post copiados'
      : '📋 ¡Prompt copiado! Abre Gemini Web, adjunta tu foto de fondo y pega (Ctrl+V)';
    try {
      await navigator.clipboard.writeText(promptToCopy);
      showToast(toastMsg, 'success');
    } catch (_clipErr) {
      // Ignorar si el navegador bloquea acceso asíncrono al portapapeles
    }

    window.open('https://gemini.google.com', 'GeminiWebCampina', 'width=760,height=880,menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes,noopener,noreferrer');
  }

  function buildCampinaPosterPayload(targetImg) {
    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const accountSelect = document.getElementById('global-account-select');
    return {
      baseImageUrl: targetImg,
      theme: document.getElementById('campina-theme')?.value.trim() || 'Escapada de descanso en la naturaleza',
      targetDate: document.getElementById('campina-date')?.value.trim() || '',
      heroHeadline: campinaHeroHeadline?.value?.trim() || '',
      sublineHeadline: campinaSublineHeadline?.value?.trim() || '',
      respectBackground: chkCampinaRespectBg ? chkCampinaRespectBg.checked : true,
      extraElements: campinaExtraElements?.value?.trim() || '',
      typographyStyle: campinaTypographyStyle?.value || 'auto',
      brandTreatment: campinaBrandTreatment?.value || 'auto',
      colorPalette: campinaColorPalette?.value || 'auto',
      posterReference: campinaPosterReference?.value || 'auto',
      customPrompt: getCampinaFullPrompt() || '',
      account_id: activeAcc?.pageId || accountSelect?.value || ''
    };
  }

  function applyCampinaPosterResult(url, successMsg) {
    ComposerState.mediaFiles = [url];
    renderMediaPreviews();
    updateLivePreviews();
    if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();

    if (campinaAiImgResult) campinaAiImgResult.src = url;
    setElementDisplay('campina-ai-img-preview', 'block');
    setElementDisplay('campina-image-prompt-box', 'block');

    showToast(successMsg, 'success');
  }

  async function handleGenerateCampinaDirectPoster() {
    const targetImg = campinaBackgroundImagePath || (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || (ComposerState.mediaFiles?.length > 0 ? ComposerState.mediaFiles[0] : null);

    if (!targetImg) {
      showToast('Sube una foto de fondo real (quincho, cabaña, jardín) para que Gemini la use como escenografía', 'warning');
      return;
    }

    if (btnGenerateCampinaDirectPoster) {
      btnGenerateCampinaDirectPoster.disabled = true;
      btnGenerateCampinaDirectPoster.innerHTML = '<span>Diseñando afiche 4:5 con Gemini...</span>';
    }
    showToast('Diseñando afiche publicitario 4:5 con Gemini sobre la foto de fondo...', 'info');

    try {
      const payload = buildCampinaPosterPayload(targetImg);
      const res = await fetch('/api/ai/campina-designer-poster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();

      if (json.success && json.data?.url) {
        applyCampinaPosterResult(json.data.url, '¡Afiche publicitario 4:5 generado y cargado al editor!');
      } else {
        showToast('Error generando afiche: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión: ' + err.message, 'error');
    } finally {
      if (btnGenerateCampinaDirectPoster) {
        btnGenerateCampinaDirectPoster.disabled = false;
        btnGenerateCampinaDirectPoster.innerHTML = '<span>Generar con Gemini</span>';
      }
    }
  }

  function buildCampinaEditorialFlyerPayload(targetImg) {
    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const accountSelect = document.getElementById('global-account-select');
    const headline = campinaHeroHeadline?.value?.trim() || 'DESCONEXIÓN TOTAL';
    const subline = campinaSublineHeadline?.value?.trim() || 'Quinchos privados • Cabañas y suites • Algarrobo';
    const typographyStyle = (campinaTypographyStyle?.value && campinaTypographyStyle.value !== 'auto')
      ? campinaTypographyStyle.value
      : 'rustic_timber';

    return {
      baseImageUrl: targetImg,
      headline,
      subline,
      badgeText: 'CABAÑAS LA CAMPIÑA • ALGARROBO',
      style: 'editorial',
      typographyStyle,
      brandTreatment: campinaBrandTreatment?.value || 'auto',
      colorPalette: campinaColorPalette?.value || 'auto',
      posterReference: campinaPosterReference?.value || 'auto',
      account_id: activeAcc?.pageId || accountSelect?.value || ''
    };
  }

  async function handleGenerateCampinaEditorialFlyer() {
    const targetImg = campinaBackgroundImagePath || (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || (ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0 ? ComposerState.mediaFiles[0] : null);
    if (!targetImg) {
      showToast('Sube una foto de fondo real (quincho, cabaña, jardín) para crear el afiche editorial', 'warning');
      return;
    }

    if (btnGenerateCampinaEditorialFlyer) {
      btnGenerateCampinaEditorialFlyer.disabled = true;
      btnGenerateCampinaEditorialFlyer.innerHTML = '<span>Componiendo afiche editorial...</span>';
    }
    showToast('Componiendo afiche editorial 4:5 sobre tu foto 100% real...', 'info');

    try {
      const payload = buildCampinaEditorialFlyerPayload(targetImg);
      const res = await fetch('/api/media/create-campina-flyer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();

      if (json.success && json.data?.url) {
        applyCampinaPosterResult(json.data.url, '¡Afiche editorial 100% real compuesto y cargado al editor!');
      } else {
        showToast('Error componiendo afiche: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión: ' + err.message, 'error');
    } finally {
      if (btnGenerateCampinaEditorialFlyer) {
        btnGenerateCampinaEditorialFlyer.disabled = false;
        btnGenerateCampinaEditorialFlyer.innerHTML = '<span>Afiche editorial (Foto 100% real)</span>';
      }
    }
  }

  async function handleSyncCampinaWeb() {
    const btnSync = document.getElementById('btn-sync-campina-web');
    if (!btnSync) return;
    btnSync.disabled = true;
    btnSync.textContent = 'Escaneando...';
    try {
      const res = await fetch('/api/ai/scrape-campina', { method: 'POST' });
      const json = await res.json();
      if (json.success) {
        showToast('✅ Información sincronizada con www.cabanaslacampina.cl', 'success');
        loadDashboardStatus();
      } else {
        showToast('Error sincronizando: ' + json.error, 'error');
      }
    } catch (e) {
      showToast('Error: ' + e.message, 'error');
    } finally {
      btnSync.disabled = false;
      btnSync.textContent = 'Sincronizar web';
    }
  }

  function bindCampinaStyleAndPromptInputs() {
    if (campinaTypographyStyle) {
      campinaTypographyStyle.addEventListener('change', () => {
        updateCampinaTypoInfo(campinaTypographyStyle.value);
        syncCampinaMasterPromptLive();
      });
    }

    if (campinaBrandTreatment) {
      campinaBrandTreatment.addEventListener('change', () => {
        updateCampinaTypoInfo(campinaTypographyStyle?.value || 'auto');
        syncCampinaMasterPromptLive();
      });
    }

    if (campinaColorPalette) {
      campinaColorPalette.addEventListener('change', syncCampinaMasterPromptLive);
    }

    if (campinaPosterReference) {
      campinaPosterReference.addEventListener('change', syncCampinaMasterPromptLive);
    }

    const campinaThemeInput = document.getElementById('campina-theme');
    const campinaDateInput = document.getElementById('campina-date');
    if (campinaThemeInput) {
      campinaThemeInput.addEventListener('input', () => {
        updateCampinaSloganWrapVisibility();
        triggerCampinaPromptDebounced();
      });
    }
    if (campinaDateInput) campinaDateInput.addEventListener('input', triggerCampinaPromptDebounced);
    if (campinaHeroHeadline) campinaHeroHeadline.addEventListener('input', triggerCampinaPromptDebounced);
    if (campinaSublineHeadline) campinaSublineHeadline.addEventListener('input', triggerCampinaPromptDebounced);
    if (campinaExtraElements) campinaExtraElements.addEventListener('input', triggerCampinaPromptDebounced);
  }

  function bindCampinaActionButtons() {
    const btnSyncCampinaWeb = document.getElementById('btn-sync-campina-web');
    if (btnSyncCampinaWeb) btnSyncCampinaWeb.addEventListener('click', handleSyncCampinaWeb);

    if (campinaBgImg) {
      campinaBgImg.onerror = () => {
        campinaBgImg.style.display = 'none';
        setElementDisplay('campina-bg-placeholder', 'block');
      };
    }

    if (chkCampinaRespectBg) {
      chkCampinaRespectBg.addEventListener('change', () => {
        setElementDisplay('campina-extra-elements-wrap', chkCampinaRespectBg.checked ? 'none' : 'block');
        syncCampinaMasterPromptLive();
      });
    }

    if (btnSelectCampinaBg && campinaBgFileInput) {
      btnSelectCampinaBg.addEventListener('click', () => { campinaBgFileInput.click(); });
    }

    if (btnUseComposerBg) {
      btnUseComposerBg.addEventListener('click', () => {
        if (ComposerState.mediaFiles?.length > 0) {
          syncCampinaModalThumb();
          showToast('Foto del editor vinculada como fondo para el afiche', 'info');
        } else {
          showToast('No hay ninguna foto cargada en el editor aún', 'warning');
        }
      });
    }

    if (campinaBgFileInput) campinaBgFileInput.addEventListener('change', handleCampinaBgFileUpload);
    if (btnGenerateCampinaAi) btnGenerateCampinaAi.addEventListener('click', handleGenerateCampinaContent);
    if (btnCopyCampinaImagePrompt) btnCopyCampinaImagePrompt.addEventListener('click', handleCopyCampinaPrompt);
    if (btnOpenGeminiWebCampina) btnOpenGeminiWebCampina.addEventListener('click', handleOpenGeminiWebCampina);
    if (btnGenerateCampinaDirectPoster) btnGenerateCampinaDirectPoster.addEventListener('click', handleGenerateCampinaDirectPoster);
    if (btnModalGenerateCampinaImage) btnModalGenerateCampinaImage.addEventListener('click', handleGenerateCampinaDirectPoster);
    if (btnGenerateCampinaEditorialFlyer) btnGenerateCampinaEditorialFlyer.addEventListener('click', handleGenerateCampinaEditorialFlyer);

    const btnDeduceScene = document.getElementById('btn-campina-scene-deduce');
    if (btnDeduceScene) {
      btnDeduceScene.addEventListener('click', () => {
        campinaSceneEdited = false;
        deduceCampinaScene(false);
      });
    }

    const scenePromptEl = document.getElementById('campina-scene-prompt');
    if (scenePromptEl) {
      scenePromptEl.addEventListener('input', () => {
        campinaSceneEdited = true;
      });
    }

    const btnCopyScene = document.getElementById('btn-copy-campina-scene');
    if (btnCopyScene) {
      btnCopyScene.addEventListener('click', handleCopyCampinaScene);
    }

    const btnRegenHeadlines = document.getElementById('btn-campina-regen-headlines');
    if (btnRegenHeadlines) {
      btnRegenHeadlines.addEventListener('click', handleRegenCampinaHeadlines);
    }
  }

  function bindCampinaControls() {
    bindCampinaStyleAndPromptInputs();
    bindCampinaActionButtons();
  }

  // =========================================================================
  // AGENDIO.CL: ESTUDIO DE MARCA & GENERADOR GEMINI (ALOJAMIENTOS TURÍSTICOS)
  // =========================================================================
  let agendioBackgroundImagePath = '';
  const btnGenerateAgendioAi = document.getElementById('btn-generate-agendio-ai');
  const agendioBgFileInput = document.getElementById('agendio-bg-file-input');
  const btnSelectAgendioBg = document.getElementById('btn-select-agendio-bg');
  const btnUseComposerAgendioBg = document.getElementById('btn-use-composer-agendio-bg');
  const agendioBgImg = document.getElementById('agendio-bg-img');
  const agendioBgPlaceholder = document.getElementById('agendio-bg-placeholder');
  const agendioBgStatus = document.getElementById('agendio-bg-status');
  const agendioGeneratedCopy = document.getElementById('agendio-generated-copy');
  const agendioImagePromptText = document.getElementById('agendio-image-prompt-text');
  const btnApplyAgendioCopy = document.getElementById('btn-apply-agendio-copy');
  const btnCopyAgendioText = document.getElementById('btn-copy-agendio-text');
  const btnCopyAgendioImagePrompt = document.getElementById('btn-copy-agendio-image-prompt');
  const btnModalGenerateAgendioImage = document.getElementById('btn-modal-generate-agendio-image');
  const agendioResultsBox = document.getElementById('agendio-results-box');
  const agendioCarouselPreviewWrap = document.getElementById('agendio-carousel-preview-wrap');
  const agendioCarouselSlidesList = document.getElementById('agendio-carousel-slides-list');
  const agendioReelPreviewWrap = document.getElementById('agendio-reel-preview-wrap');
  const agendioReelScriptBody = document.getElementById('agendio-reel-script-body');
  const agendioAiImgPreview = document.getElementById('agendio-ai-img-preview');
  const agendioAiImgResult = document.getElementById('agendio-ai-img-result');

  function syncAgendioModalThumb() {
    if (ComposerState.mediaFiles && ComposerState.mediaFiles.length > 0) {
      agendioBackgroundImagePath = ComposerState.mediaFiles[0];
      if (agendioBgImg) {
        agendioBgImg.src = agendioBackgroundImagePath;
        agendioBgImg.style.display = 'block';
      }
      if (agendioBgPlaceholder) agendioBgPlaceholder.style.display = 'none';
      if (agendioBgStatus) agendioBgStatus.innerHTML = 'Foto sincronizada desde el editor lista para referencia visual.';
    }
  }

  async function handleAgendioBgFileUpload() {
    if (!agendioBgFileInput?.files?.length) return;
    const file = agendioBgFileInput.files[0];
    try {
      const localPreview = URL.createObjectURL(file);
      if (agendioBgImg) {
        agendioBgImg.src = localPreview;
        agendioBgImg.style.display = 'block';
      }
      if (agendioBgPlaceholder) agendioBgPlaceholder.style.display = 'none';
    } catch (_) {}

    if (agendioBgStatus) agendioBgStatus.textContent = `Subiendo foto "${file.name}"...`;
    const formData = new FormData();
    formData.append('files', file);

    try {
      const res = await fetch('/api/media/upload', { method: 'POST', body: formData });
      const json = await res.json();
      if (json.success && json.data?.length > 0) {
        const uploadedUrl = json.data[0].url || json.data[0].filepath;
        agendioBackgroundImagePath = uploadedUrl;
        if (agendioBgImg) agendioBgImg.src = uploadedUrl;
        if (agendioBgStatus) agendioBgStatus.innerHTML = `✅ Foto lista (<strong>${file.name}</strong>).`;
        if (!ComposerState.mediaFiles.includes(uploadedUrl)) {
          ComposerState.mediaFiles.unshift(uploadedUrl);
          renderMediaPreviews();
          updateLivePreviews();
        }
        showToast('Foto cargada exitosamente', 'success');
      } else {
        showToast('Error al subir: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error subiendo foto: ' + err.message, 'error');
    }
  }

  async function handleGenerateAgendioAiContent() {
    const topic = document.getElementById('agendio-topic')?.value.trim();
    const format = document.getElementById('agendio-format')?.value || 'feed';
    const targetAudience = document.getElementById('agendio-audience')?.value || 'duenos';
    const pillar = document.getElementById('agendio-pillar')?.value || 'dolor_real';

    if (!topic) {
      showToast('Ingresa un tema o haz clic en una de las ideas rápidas', 'error');
      return;
    }

    if (btnGenerateAgendioAi) {
      btnGenerateAgendioAi.disabled = true;
      btnGenerateAgendioAi.innerHTML = '<span>⚡ Diseñando Contenido Agendio con Gemini...</span>';
    }

    try {
      const activeAccId = AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id') || '';
      const res = await fetch('/api/ai/agendio-content', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-id': activeAccId
        },
        body: JSON.stringify({
          topic,
          format,
          targetAudience,
          pillar,
          baseImageUrl: agendioBackgroundImagePath || ''
        })
      });

      const json = await res.json();
      if (!json.success || !json.data) {
        throw new Error(json.error || 'No se pudo generar contenido para Agendio');
      }

      const d = json.data;
      if (agendioGeneratedCopy) agendioGeneratedCopy.value = d.copy || '';
      if (agendioImagePromptText) agendioImagePromptText.value = d.masterImagePrompt || '';

      const heroInput = document.getElementById('agendio-hero-input');
      const sublineInput = document.getElementById('agendio-subline-input');
      const kwBadge = document.getElementById('agendio-keyword-badge');
      const badgeTag = document.getElementById('agendio-badge-tag');
      const artCard = document.getElementById('agendio-art-direction-card');

      if (heroInput && d.heroHeadline) heroInput.value = d.heroHeadline;
      if (sublineInput && d.sublineHeadline) sublineInput.value = d.sublineHeadline;
      if (kwBadge && d.keyword) kwBadge.textContent = d.keyword;
      if (badgeTag && d.badgeText) badgeTag.textContent = d.badgeText;
      if (artCard) artCard.style.display = 'block';

      if (agendioResultsBox) agendioResultsBox.style.display = 'block';

      // Renderizar Carrusel si aplica
      if (format === 'carousel' && d.carouselSlides?.length > 0) {
        if (agendioCarouselPreviewWrap) agendioCarouselPreviewWrap.style.display = 'block';
        if (agendioCarouselSlidesList) {
          agendioCarouselSlidesList.innerHTML = d.carouselSlides.map(s => `
            <div style="background:var(--bg-surface); padding:8px 10px; border-radius:2px; border-left:3px solid #d99a2b; font-size:0.78rem;">
              <div style="display:flex; justify-content:space-between; font-weight:700; color:#eebe6c; margin-bottom:2px; font-family:'Spectral', Georgia, serif;">
                <span>Slide ${s.slideNumber}: ${s.headline || ''}</span>
              </div>
              <div style="color:var(--text-secondary); margin-bottom:3px; font-family:'Outfit', sans-serif;">${s.subtext || ''}</div>
              <div style="font-size:0.72rem; color:var(--text-muted); font-style:italic;">📸 Visual: ${s.visualIdea || ''}</div>
            </div>
          `).join('');
        }
      } else {
        if (agendioCarouselPreviewWrap) agendioCarouselPreviewWrap.style.display = 'none';
      }

      // Renderizar Reel si aplica
      if (format === 'reel' && d.reelScript) {
        if (agendioReelPreviewWrap) agendioReelPreviewWrap.style.display = 'block';
        if (agendioReelScriptBody) {
          const r = d.reelScript;
          agendioReelScriptBody.innerHTML = `
            <div style="display:flex; flex-direction:column; gap:6px;">
              <div style="padding:6px 8px; background:rgba(217, 154, 43, 0.1); border-radius:2px; border-left:3px solid #d99a2b;">
                <strong style="color:#eebe6c;">🎣 0 a 3s (Hook Visual):</strong>
                <div style="color:var(--text-primary); margin-top:2px;">${r.hook || ''}</div>
              </div>
              <div style="padding:6px 8px; background:var(--bg-surface); border-radius:2px; border-left:3px solid var(--border-color);">
                <strong style="color:var(--text-muted);">⚡ 4 a 15s (Agitación del Problema):</strong>
                <div style="color:var(--text-secondary); margin-top:2px;">${r.agitation || ''}</div>
              </div>
              <div style="padding:6px 8px; background:rgba(52, 211, 153, 0.1); border-radius:2px; border-left:3px solid #34d399;">
                <strong style="color:#34d399;">🛠️ 16 a 28s (Solución en Pantalla Agendio):</strong>
                <div style="color:var(--text-primary); margin-top:2px;">${r.solution || ''}</div>
              </div>
              <div style="padding:6px 8px; background:var(--bg-surface); border-radius:2px; border-left:3px solid #d99a2b;">
                <strong style="color:#eebe6c;">📲 29 a 35s (Llamado a la Acción):</strong>
                <div style="color:var(--text-secondary); margin-top:2px;">${r.cta || ''}</div>
              </div>
            </div>
          `;
        }
      } else {
        if (agendioReelPreviewWrap) agendioReelPreviewWrap.style.display = 'none';
      }

      showToast('¡Contenido de Agendio generado exitosamente!', 'success');
    } catch (err) {
      showToast('Error generando contenido de Agendio: ' + err.message, 'error');
    } finally {
      if (btnGenerateAgendioAi) {
        btnGenerateAgendioAi.disabled = false;
        btnGenerateAgendioAi.innerHTML = '<span>Generar contenido Agendio (Copy + Prompt Gemini)</span>';
      }
    }
  }

  function handleApplyAgendioCopy() {
    const text = agendioGeneratedCopy?.value?.trim();
    if (text) {
      postContent.value = text;
      updateLivePreviews();
      closeAi();
      showToast('✅ Copy de Agendio insertado en el editor', 'success');
    }
  }

  function handleCopyAgendioText() {
    const text = agendioGeneratedCopy?.value?.trim();
    if (text) {
      navigator.clipboard.writeText(text).then(() => {
        showToast('📋 Copy copiado al portapapeles', 'info');
      }).catch(() => {
        showToast('No se pudo copiar automáticamente', 'warning');
      });
    }
  }

  function handleCopyAgendioImagePrompt() {
    const prompt = agendioImagePromptText?.value?.trim();
    if (prompt) {
      navigator.clipboard.writeText(prompt).then(() => {
        showToast('🎨 Prompt de Gemini copiado al portapapeles', 'info');
      }).catch(() => {
        showToast('No se pudo copiar automáticamente', 'warning');
      });
    }
  }

  function updateAgendioPromptFromInputs() {
    const hero = document.getElementById('agendio-hero-input')?.value?.trim();
    const subline = document.getElementById('agendio-subline-input')?.value?.trim();
    if (!hero && !subline) return;

    let p = agendioImagePromptText?.value || '';
    if (hero) {
      p = p.replace(/- TITULAR HERO PRINCIPAL \(H1\): ".*?"/, `- TITULAR HERO PRINCIPAL (H1): "${hero.toUpperCase()}"`);
      p = p.replace(/donde el titular ".*?"/, `donde el titular "${hero.toUpperCase()}"`);
      p = p.replace(/el titular ".*?"/, `el titular "${hero.toUpperCase()}"`);
    }
    if (subline) {
      p = p.replace(/- SUBTÍTULO EDITORIAL \/ FRASE LLAMATIVA \(H2\): ".*?"/, `- SUBTÍTULO EDITORIAL / FRASE LLAMATIVA (H2): "${subline}"`);
      p = p.replace(/y el subtítulo ".*?"/, `y el subtítulo "${subline}"`);
    }
    if (agendioImagePromptText) {
      agendioImagePromptText.value = p;
    }
    showToast('Prompt re-sincronizado con los nuevos hooks', 'info');
  }

  async function handleGenerateAgendioImageDirect() {
    const rawPrompt = agendioImagePromptText?.value?.trim();
    if (!rawPrompt) {
      showToast('Genera primero el contenido para obtener el prompt de imagen', 'error');
      return;
    }

    if (btnModalGenerateAgendioImage) {
      btnModalGenerateAgendioImage.disabled = true;
      btnModalGenerateAgendioImage.textContent = 'Generando imagen con Gemini...';
    }

    try {
      const format = document.getElementById('agendio-format')?.value || 'feed';
      const activeAccId = AppState.config?.pageId || localStorage.getItem('metapulse_active_account_id') || '';

      const res = await fetch('/api/ai/generate-image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-id': activeAccId
        },
        body: JSON.stringify({
          prompt: rawPrompt,
          format: format === 'reel' || format === 'story' ? 'story' : 'feed',
          account_id: activeAccId,
          baseImageUrl: agendioBackgroundImagePath || ''
        })
      });

      const json = await res.json();
      if (!json.success || !json.url) {
        throw new Error(json.error || 'Error al generar imagen con Gemini');
      }

      if (agendioAiImgResult) {
        agendioAiImgResult.src = json.url;
      }
      if (agendioAiImgPreview) {
        agendioAiImgPreview.style.display = 'block';
      }

      if (!ComposerState.mediaFiles.includes(json.url)) {
        ComposerState.mediaFiles.unshift(json.url);
        renderMediaPreviews();
        updateLivePreviews();
      }

      showToast('✨ ¡Imagen de Agendio generada con Gemini y cargada al editor!', 'success');
    } catch (err) {
      showToast('Error generando imagen: ' + err.message, 'error');
    } finally {
      if (btnModalGenerateAgendioImage) {
        btnModalGenerateAgendioImage.disabled = false;
        btnModalGenerateAgendioImage.textContent = 'Generar con Gemini';
      }
    }
  }

  function bindAgendioControls() {
    // Quick pills
    document.querySelectorAll('.agendio-quick-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        const topicInput = document.getElementById('agendio-topic');
        if (topicInput) {
          topicInput.value = pill.dataset.topic || '';
          topicInput.focus();
        }
      });
    });

    if (btnSelectAgendioBg && agendioBgFileInput) {
      btnSelectAgendioBg.addEventListener('click', () => agendioBgFileInput.click());
    }

    if (agendioBgFileInput) {
      agendioBgFileInput.addEventListener('change', handleAgendioBgFileUpload);
    }

    if (btnUseComposerAgendioBg) {
      btnUseComposerAgendioBg.addEventListener('click', () => {
        if (ComposerState.mediaFiles?.length > 0) {
          syncAgendioModalThumb();
          showToast('Foto del editor vinculada para Agendio', 'info');
        } else {
          showToast('No hay ninguna foto cargada en el editor aún', 'warning');
        }
      });
    }

    if (btnGenerateAgendioAi) {
      btnGenerateAgendioAi.addEventListener('click', handleGenerateAgendioAiContent);
    }

    if (btnApplyAgendioCopy) {
      btnApplyAgendioCopy.addEventListener('click', handleApplyAgendioCopy);
    }

    if (btnCopyAgendioText) {
      btnCopyAgendioText.addEventListener('click', handleCopyAgendioText);
    }

    if (btnCopyAgendioImagePrompt) {
      btnCopyAgendioImagePrompt.addEventListener('click', handleCopyAgendioImagePrompt);
    }

    if (btnModalGenerateAgendioImage) {
      btnModalGenerateAgendioImage.addEventListener('click', handleGenerateAgendioImageDirect);
    }

    const btnSyncAgendioPrompt = document.getElementById('btn-sync-agendio-prompt');
    if (btnSyncAgendioPrompt) {
      btnSyncAgendioPrompt.addEventListener('click', updateAgendioPromptFromInputs);
    }
    const heroInput = document.getElementById('agendio-hero-input');
    const sublineInput = document.getElementById('agendio-subline-input');
    if (heroInput) {
      heroInput.addEventListener('change', updateAgendioPromptFromInputs);
    }
    if (sublineInput) {
      sublineInput.addEventListener('change', updateAgendioPromptFromInputs);
    }
  }

  // =========================================================================
  // INSTAGRAM SKILLS 2026: CARRUSEL & HUMANIZADOR
  // =========================================================================
  const btnHumanizeComposer = document.getElementById('btn-humanize-composer');
  const btnGenerateCarousel = document.getElementById('btn-generate-carousel');
  const btnRunHumanize = document.getElementById('btn-run-humanize');
  const btnApplyHumanized = document.getElementById('btn-apply-humanized');

  // Reescribe el texto con una instrucción libre (con deshacer de un nivel)
  const btnRewrite = document.getElementById('btn-rewrite');
  const btnRewriteUndo = document.getElementById('btn-rewrite-undo');
  const rewriteInput = document.getElementById('rewrite-instruction');
  let textBeforeRewrite = null;
  if (btnRewrite && rewriteInput) {
    btnRewrite.addEventListener('click', async () => {
      const current = postContent.value.trim();
      const instruction = rewriteInput.value.trim();
      if (!current) return showToast('Escribe o genera primero un texto', 'error');
      if (!instruction) return showToast('Escribe la instrucción (qué enfocar o qué evitar)', 'error');
      btnRewrite.disabled = true;
      btnRewrite.textContent = 'Reescribiendo…';
      try {
        const res = await fetch('/api/ai/rewrite', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caption: current, instruction })
        });
        const json = await res.json();
        if (!json.success) throw new Error(json.error || 'Error');
        textBeforeRewrite = postContent.value;
        postContent.value = json.data.text;
        postContent.dispatchEvent(new Event('input', { bubbles: true }));
        updateLivePreviews();
        if (btnRewriteUndo) btnRewriteUndo.style.display = '';
        showToast('Texto reescrito. Puedes deshacer o pedir otro cambio.', 'success');
      } catch (err) {
        showToast('No se pudo reescribir: ' + err.message, 'error');
      } finally {
        btnRewrite.disabled = false;
        btnRewrite.textContent = 'Reescribir';
      }
    });
    if (btnRewriteUndo) {
      btnRewriteUndo.addEventListener('click', () => {
        if (textBeforeRewrite === null) return;
        postContent.value = textBeforeRewrite;
        textBeforeRewrite = null;
        postContent.dispatchEvent(new Event('input', { bubbles: true }));
        updateLivePreviews();
        btnRewriteUndo.style.display = 'none';
      });
    }
  }

  async function handleHumanizeComposer() {
    const currentText = postContent.value.trim();
    if (!currentText) {
      showToast('Escribe primero un borrador en el editor para auditarlo', 'error');
      return;
    }

    btnHumanizeComposer.disabled = true;
    btnHumanizeComposer.textContent = 'Auditando...';

    try {
      const res = await fetch('/api/ai/humanize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caption: currentText })
      });
      const json = await res.json();

      if (json.success && json.data) {
        const d = json.data;
        let reportMsg = `Diagnóstico 2026: ${d.score}/100 pts.\n`;
        if (d.issues && d.issues.length > 0) {
          reportMsg += `\n⚠️ Observaciones encontradas:\n- ${d.issues.join('\n- ')}\n`;
        } else {
          reportMsg += '\n✅ ¡Texto impecable! Gancho óptimo y sin rastros de bot.\n';
        }
        reportMsg += '\n¿Deseas aplicar la versión humanizada nativa 2026?';

        if (confirm(reportMsg)) {
          postContent.value = d.humanized;
          updateLivePreviews();
          showToast('¡Texto humanizado y optimizado aplicado!', 'success');
        }
      }
    } catch (err) {
      showToast('Error auditando: ' + err.message, 'error');
    } finally {
      btnHumanizeComposer.disabled = false;
      btnHumanizeComposer.textContent = 'Auditar y humanizar';
    }
  }



  function displayCarouselResults(d) {
    const container = document.getElementById('carousel-results-box');
    if (!container) return;
    container.style.display = 'block';
    const slidesHtml = (d.slides || []).map(renderCarouselSlideItem).join('');

    container.innerHTML = `
      <div style="background:var(--bg-surface-subtle); padding:10px 12px; border-radius:var(--radius-xs); border:1px solid var(--border-subtle); margin-bottom:10px;">
        <h4 style="margin:0 0 8px 0; font-size:0.95rem; color:var(--text-primary);">📑 ${d.title}</h4>
        <div style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:10px;">🎵 Audio recomendado: <strong>${d.recommendedAudio || 'Instrumental'}</strong></div>
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${slidesHtml}
        </div>
      </div>
    `;

    if (aiGeneratedText) aiGeneratedText.value = d.caption || '';
    setElementDisplay('ai-result-box', 'block');
    setElementDisplay('btn-apply-ai-copy', 'inline-flex');
  }

  async function handleGenerateCarousel() {
    const topic = document.getElementById('carousel-topic')?.value.trim();
    const slidesCount = document.getElementById('carousel-slides-count')?.value;
    const goal = document.getElementById('carousel-goal')?.value;

    if (!topic) {
      showToast('Ingresa el tema para el carrusel', 'error');
      return;
    }

    btnGenerateCarousel.disabled = true;
    btnGenerateCarousel.innerHTML = '<span>Planificando diapositivas...</span>';

    try {
      const res = await fetch('/api/ai/plan-carousel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, slidesCount, goal })
      });
      const json = await res.json();

      if (json.success && json.data) {
        displayCarouselResults(json.data);
        showToast('¡Plan de carrusel generado con éxito!', 'success');
      } else {
        showToast('Error: ' + json.error, 'error');
      }
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
    } finally {
      btnGenerateCarousel.disabled = false;
      btnGenerateCarousel.innerHTML = '<span>Planificar carrusel</span>';
    }
  }

  function renderHumanizeAuditResults(d) {
    setElementDisplay('humanize-audit-box', 'block');
    const scoreBadge = document.getElementById('humanize-score-badge');
    if (scoreBadge) {
      scoreBadge.textContent = `${d.score}/100 pts`;
      let badgeBg = '#ef4444';
      if (d.score >= 80) {
        badgeBg = '#10b981';
      } else if (d.score >= 50) {
        badgeBg = '#f59e0b';
      }
      scoreBadge.style.background = badgeBg;
    }

    const list = document.getElementById('humanize-issues-list');
    if (list) {
      list.innerHTML = (d.issues && d.issues.length > 0)
        ? d.issues.map(iss => `<li>${iss}</li>`).join('')
        : '<li style="color:#10b981;">✅ ¡Texto limpio, sin guiones largos ni frases de robot!</li>';
    }

    setInputValue('humanize-output-text', d.humanized || '');
  }

  async function handleRunHumanize() {
    const text = document.getElementById('humanize-input-text')?.value.trim();
    if (!text) {
      showToast('Pega un texto para auditar', 'error');
      return;
    }

    btnRunHumanize.disabled = true;
    btnRunHumanize.innerHTML = '<span>Auditando...</span>';

    try {
      const res = await fetch('/api/ai/humanize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caption: text })
      });
      const json = await res.json();

      if (json.success && json.data) {
        renderHumanizeAuditResults(json.data);
        showToast('Auditoría completada', 'success');
      }
    } catch (err) {
      showToast('Error auditando: ' + err.message, 'error');
    } finally {
      btnRunHumanize.disabled = false;
      btnRunHumanize.innerHTML = '<span>Auditar y humanizar texto</span>';
    }
  }

  function handleApplyHumanized() {
    const outText = document.getElementById('humanize-output-text')?.value.trim();
    if (outText) {
      postContent.value = outText;
      updateLivePreviews();
      closeAi();
      showToast('Texto humanizado insertado en el editor', 'success');
    }
  }

  function bindHumanizerAndCarouselControls() {
    if (btnHumanizeComposer) {
      btnHumanizeComposer.addEventListener('click', handleHumanizeComposer);
    }
    if (btnGenerateCarousel) {
      btnGenerateCarousel.addEventListener('click', handleGenerateCarousel);
    }
    if (btnRunHumanize) {
      btnRunHumanize.addEventListener('click', handleRunHumanize);
    }
    if (btnApplyHumanized) {
      btnApplyHumanized.addEventListener('click', handleApplyHumanized);
    }
  }

  function bindBasicComposerControls() {
    postContent.addEventListener('input', updateLivePreviews);

    // Selección de Plataformas (Facebook / Instagram)
    const chkFb = document.getElementById('platform-fb');
    const chkIg = document.getElementById('platform-ig');

    if (chkFb) {
      chkFb.addEventListener('change', () => {
        if (!chkFb.checked && (!chkIg || !chkIg.checked)) {
          chkFb.checked = true;
          showToast('Debes mantener al menos una plataforma seleccionada (Facebook o Instagram)', 'info');
        }
        updatePlatformToggles();
      });
    }

    if (chkIg) {
      chkIg.addEventListener('change', () => {
        if (!chkIg.checked && (!chkFb || !chkFb.checked)) {
          chkIg.checked = true;
          showToast('Debes mantener al menos una plataforma seleccionada (Facebook o Instagram)', 'info');
        }
        updatePlatformToggles();
      });
    }

    document.getElementById('btn-platform-only-fb')?.addEventListener('click', () => {
      setPlatformSelection(true, false);
      showToast('Destino configurado: Solo Facebook Page', 'info');
    });

    document.getElementById('btn-platform-only-ig')?.addEventListener('click', () => {
      setPlatformSelection(false, true);
      showToast('Destino configurado: Solo Instagram Business', 'info');
    });

    document.getElementById('btn-platform-both')?.addEventListener('click', () => {
      setPlatformSelection(true, true);
      showToast('Destino configurado: Facebook e Instagram', 'info');
    });

    // Formato del Post (Radio Pills)
    document.querySelectorAll('input[name="post_type"]').forEach(radio => {
      radio.addEventListener('change', () => {
        document.querySelectorAll('.radio-pill').forEach(pill => {
          pill.classList.toggle('active', pill.querySelector('input').checked);
        });
        switchPreviewTab(radio.value === 'story' ? 'story' : 'fb');
        if (typeof window.syncStorySectionsVisibility === 'function') {
          window.syncStorySectionsVisibility();
        }
      });
    });

    // Opciones de Programación
    document.querySelectorAll('input[name="schedule_option"]').forEach(radio => {
      radio.addEventListener('change', () => {
        document.querySelectorAll('.schedule-radio').forEach(sr => {
          sr.classList.toggle('active', sr.querySelector('input').checked);
        });

        const customContainer = document.getElementById('custom-date-container');
        const val = radio.value;

        if (val === 'custom') {
          if (customContainer) customContainer.style.display = 'block';
          if (btnSubmitText) btnSubmitText.textContent = 'Agendar fecha específica';
        } else if (val === 'now') {
          if (customContainer) customContainer.style.display = 'none';
          if (btnSubmitText) btnSubmitText.textContent = 'Publicar ahora';
        } else {
          if (customContainer) customContainer.style.display = 'none';
          if (btnSubmitText) btnSubmitText.textContent = 'Agendar en próximo slot';
        }
      });
    });

    // Pestañas de Vista Previa
    document.querySelectorAll('.preview-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        switchPreviewTab(tab.dataset.preview);
      });
    });

    // Subida de Archivos Multimedia
    if (mediaDropzone) {
      mediaDropzone.addEventListener('click', () => mediaFileInput?.click());
      mediaDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        mediaDropzone.style.borderColor = 'var(--accent-cyan)';
      });
      mediaDropzone.addEventListener('dragleave', () => {
        mediaDropzone.style.borderColor = 'var(--border-color)';
      });
      mediaDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        mediaDropzone.style.borderColor = 'var(--border-color)';
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          handleFileUpload(e.dataTransfer.files);
        }
      });
    }

    if (mediaFileInput) {
      mediaFileInput.addEventListener('change', () => {
        if (mediaFileInput.files && mediaFileInput.files.length > 0) {
          handleFileUpload(mediaFileInput.files);
        }
      });
    }

    // Pegado directo de imágenes
    document.addEventListener('paste', handleComposerClipboardPaste);

    // Hashtags Rápidos
    document.querySelectorAll('.tag-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const tag = chip.dataset.tag;
        if (!postContent.value.includes(tag)) {
          postContent.value = postContent.value ? `${postContent.value} ${tag}` : tag;
          updateLivePreviews();
        }
      });
    });

    // Estrategia de Historias
    document.querySelectorAll('input[name="story_strategy"]').forEach(radio => {
      radio.addEventListener('change', () => {
        document.querySelectorAll('.story-strategy-selector .radio-pill').forEach(pill => {
          pill.classList.toggle('active', pill.querySelector('input').checked);
        });

        const strat = radio.value;
        setElementDisplay('story-single-timing-wrap', strat === 'single' ? 'block' : 'none');
        setElementDisplay('story-drip3-info-wrap', strat === 'drip3' ? 'block' : 'none');
        setElementDisplay('story-evergreen-info-wrap', strat === 'evergreen' ? 'block' : 'none');
      });
    });

    document.querySelectorAll('input[name="story_schedule_timing"]').forEach(radio => {
      radio.addEventListener('change', () => {
        setElementDisplay('story-custom-datetime-wrap', radio.value === 'custom' ? 'block' : 'none');
      });
    });

    if (btnSubmitPost) {
      btnSubmitPost.addEventListener('click', handlePostSubmission);
    }
  }

  // Abrir Modal IA pre-llenado desde el Radar Proactivo
  window.openAiModalWithPreset = function(accountType, topic, format) {
    if (typeof syncPipToCampinaIfPanelVisible === 'function') syncPipToCampinaIfPanelVisible();
    if (aiModal) aiModal.style.display = 'flex';
    if (accountType === 'kmarket') {
      switchAiModalTab('kmarket');
      setInputValue('kmarket-prod-name', topic);
      document.getElementById('btn-generate-kmarket-ai')?.click();
    } else if (accountType === 'campina') {
      switchAiModalTab('campina');
      setInputValue('campina-theme', topic);
      setInputValue('campina-format', format || 'reel');
      document.getElementById('btn-generate-campina-ai')?.click();
    } else {
      switchAiModalTab('general');
      setInputValue('ai-topic', topic);
      document.getElementById('btn-generate-ai-copy')?.click();
    }
  };

  function applyLoadedPostFormat(targetType) {
    const formatRadio = document.querySelector(`input[name="post_type"][value="${targetType}"]`);
    if (formatRadio) {
      formatRadio.checked = true;
      document.querySelectorAll('.radio-pill').forEach(pill => {
        pill.classList.toggle('active', pill.querySelector('input')?.value === targetType);
      });
      switchPreviewTab(targetType === 'story' ? 'story' : 'fb');
    }
  }

  function applyLoadedPostPlatforms(platforms) {
    let plats = ['facebook', 'instagram'];
    try {
      plats = Array.isArray(platforms) ? platforms : JSON.parse(platforms || '["facebook","instagram"]');
    } catch (_) {
      // Usar plataformas por defecto
    }
    const chkFb = document.getElementById('platform-fb');
    const chkIg = document.getElementById('platform-ig');
    if (chkFb) chkFb.checked = plats.includes('facebook');
    if (chkIg) chkIg.checked = plats.includes('instagram');
    updatePlatformToggles();
  }

  function applyLoadedPostSchedule(scheduledAt) {
    if (!scheduledAt) return;
    const customRadio = document.querySelector('input[name="schedule_option"][value="custom"]');
    if (customRadio) {
      customRadio.checked = true;
      document.querySelectorAll('.schedule-radio').forEach(sr => {
        sr.classList.toggle('active', sr.querySelector('input')?.value === 'custom');
      });
    }
    setElementDisplay('custom-date-container', 'block');

    const dtInput = document.getElementById('custom-schedule-datetime');
    if (dtInput) {
      if (typeof window.toChileDatetimeLocalValue === 'function') {
        dtInput.value = window.toChileDatetimeLocalValue(scheduledAt);
      } else {
        const d = new Date(scheduledAt);
        if (!Number.isNaN(d.getTime())) {
          dtInput.value = d.toISOString().slice(0, 16);
        }
      }
    }
    if (btnSubmitText) btnSubmitText.textContent = 'Re-agendar en Meta';
  }

  function applyLoadedPostAccount(accountId) {
    if (!accountId) return;
    const accSelect = document.getElementById('global-account-select');
    if (accSelect) {
      accSelect.value = accountId;
      accSelect.dispatchEvent(new Event('change'));
    }
    if (typeof window.setActiveAccountById === 'function') {
      window.setActiveAccountById(accountId);
    }
  }

  function matchAndSelectAccountByName(accName) {
    if (!accName) return null;
    const cleanTarget = accName.trim().toLowerCase();
    const accounts = (typeof window.getAccountsList === 'function') ? window.getAccountsList() : [];
    const matched = accounts.find(a => (a.pageName || a.name || '').trim().toLowerCase() === cleanTarget);
    if (matched && matched.pageId) {
      applyLoadedPostAccount(matched.pageId);
      return matched;
    }
    const accSelect = document.getElementById('global-account-select');
    if (accSelect) {
      for (const opt of accSelect.options) {
        const optName = (opt.dataset?.name || opt.textContent || '').trim().toLowerCase();
        if (optName === cleanTarget || optName.includes(cleanTarget)) {
          accSelect.value = opt.value;
          accSelect.dispatchEvent(new Event('change'));
          if (typeof window.setActiveAccountById === 'function') {
            window.setActiveAccountById(opt.value);
          }
          break;
        }
      }
    }
    return null;
  }

  // Sugerencia de imagen para Gemini desde el Redactor
  let currentGeminiPromptData = null;

  async function suggestImagePromptForComposer(extraIdea = '') {
    const rawCaption = (postContent ? postContent.value : '').trim();
    const card = document.getElementById('composer-gemini-prompt-card');
    const loading = document.getElementById('composer-gemini-prompt-loading');
    const errorEl = document.getElementById('composer-gemini-prompt-error');
    const contentBox = document.getElementById('composer-gemini-prompt-content');

    if (!card) return;

    if (!rawCaption) {
      showToast('Escribe texto en el redactor para sugerir una imagen', 'info');
      return;
    }

    if (ComposerState.mediaFiles.length === 0) {
      card.style.display = 'block';
    }

    if (loading) {
      loading.classList.remove('d-none');
      loading.style.display = 'flex';
    }
    if (errorEl) {
      errorEl.classList.add('d-none');
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }
    if (contentBox) {
      contentBox.classList.add('d-none');
      contentBox.style.display = 'none';
    }

    const captionToSend = extraIdea ? `${rawCaption}\n\nIdea visual preferida: ${extraIdea}` : rawCaption;

    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const accountSelect = document.getElementById('global-account-select');
    const accountId = activeAcc?.pageId || accountSelect?.value || '';
    const accountName = activeAcc?.pageName || (accountSelect?.options[accountSelect?.selectedIndex]?.dataset?.name) || '';
    const postType = document.querySelector('input[name="post_type"]:checked')?.value || 'feed';

    try {
      const res = await fetch('/api/ai/image-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caption: captionToSend,
          accountName,
          accountId,
          format: postType
        })
      });

      const json = await res.json();
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error || 'No se pudo generar la sugerencia de imagen');
      }

      const data = json.data;
      currentGeminiPromptData = data;

      const conceptEl = document.getElementById('composer-gemini-prompt-concept');
      const textEl = document.getElementById('composer-gemini-prompt-text');
      const attachHintEl = document.getElementById('composer-gemini-attach-hint');
      const headlineEl = document.getElementById('composer-gemini-overlay-headline');
      const sublineEl = document.getElementById('composer-gemini-overlay-subline');
      const variantsContainer = document.getElementById('composer-gemini-prompt-variants');

      if (conceptEl) conceptEl.textContent = data.concept || 'Concepto Comercial';
      if (textEl) textEl.value = data.geminiPrompt || '';

      if (attachHintEl) {
        const hint = (data.attachHint || '').trim();
        if (hint) {
          attachHintEl.textContent = 'Adjunta en Gemini: ' + hint;
          attachHintEl.style.display = 'block';
        } else {
          attachHintEl.textContent = '';
          attachHintEl.style.display = 'none';
        }
      }

      if (headlineEl) headlineEl.textContent = data.overlay?.headline || '--';
      if (sublineEl) sublineEl.textContent = data.overlay?.sub || '--';

      if (variantsContainer) {
        variantsContainer.innerHTML = '';
        if (Array.isArray(data.variants) && data.variants.length > 0) {
          data.variants.forEach((v) => {
            const variantText = typeof v === 'string' ? v : (v?.label || v?.prompt || String(v || ''));
            if (!variantText) return;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-ghost btn-xs';
            btn.style.cssText = 'border:1px solid var(--border-subtle); font-size:0.73rem; padding:3px 8px; text-align:left; white-space:normal;';
            btn.textContent = variantText;
            btn.addEventListener('click', () => {
              suggestImagePromptForComposer(variantText);
            });
            variantsContainer.appendChild(btn);
          });
        }
      }

      if (contentBox) {
        contentBox.classList.remove('d-none');
        contentBox.style.display = 'block';
      }
    } catch (err) {
      console.warn('[Composer] Error sugiriendo imagen Gemini:', err);
      if (errorEl) {
        errorEl.textContent = err.message || 'Error generando la sugerencia';
        errorEl.classList.remove('d-none');
        errorEl.style.display = 'block';
      }
    } finally {
      if (loading) {
        loading.classList.add('d-none');
        loading.style.display = 'none';
      }
    }
  }

  window.suggestImagePromptForComposer = suggestImagePromptForComposer;

  function bindGeminiCardControls() {
    const copyBtn = document.getElementById('composer-copy-gemini-prompt-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const textEl = document.getElementById('composer-gemini-prompt-text');
        if (textEl && textEl.value) {
          try {
            await navigator.clipboard.writeText(textEl.value);
            showToast('Prompt copiado al portapapeles', 'success');
          } catch (err) {
            textEl.select();
            document.execCommand('copy');
            showToast('Prompt copiado al portapapeles', 'success');
          }
        }
      });
    }

    const requestBtn = document.getElementById('composer-request-gemini-prompt-btn');
    if (requestBtn) {
      requestBtn.addEventListener('click', () => {
        suggestImagePromptForComposer();
      });
    }

    const cancelEditBtn = document.getElementById('composer-cancel-edit-btn');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        window._editingScheduledPostId = null;
        window._editingPostOriginalStatus = null;
        const banner = document.getElementById('composer-editing-draft-banner');
        if (banner) {
          banner.classList.add('d-none');
          banner.style.display = 'none';
        }
        resetComposerFormState();
        showToast('Edición de borrador cancelada', 'info');
      });
    }
  }

  // =========================================================================
  // PANEL "IMAGEN DEL POST" (LA CAMPIÑA) — BRIEF IA + TITULARES + ESCENA + PROMPT MAESTRO
  // =========================================================================
  function renderPipBrief(brief) {
    if (!brief) return;
    setInputValue('pip-tema', brief.temaTrabajado || '');
    setInputValue('pip-ocasion', brief.ocasion || '');
    setInputValue('pip-publico', brief.publico || '');

    const fotoHintEl = document.getElementById('pip-foto-hint');
    if (fotoHintEl) {
      fotoHintEl.textContent = brief.fotoSugerida
        ? `Foto a subir: ${brief.fotoSugerida}`
        : 'Foto a subir: Foto real de cabaña, quincho o entorno';
    }

    const musicBlock = document.getElementById('pip-music-block');
    if (musicBlock) {
      // Bloque de música sugerida
    }

    const musicMoodEl = document.getElementById('pip-music-mood');
    if (musicMoodEl) {
      musicMoodEl.textContent = brief.musicMood ? `Mood: ${brief.musicMood}` : '';
    }

    const musicChipsEl = document.getElementById('pip-music-chips');
    if (musicChipsEl) {
      musicChipsEl.innerHTML = '';
      const keywords = Array.isArray(brief.musicKeywords) ? brief.musicKeywords : [];
      keywords.forEach(kw => {
        if (!kw || !kw.trim()) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost btn-xs';
        btn.style.cssText = 'border:1px solid rgba(236,72,153,0.4); font-size:0.75rem; color:#ec4899; padding:3px 8px; border-radius:12px; cursor:pointer;';
        btn.textContent = kw.trim();
        btn.addEventListener('click', () => {
          const musicSection = document.getElementById('story-music-section');
          if (musicSection) {
            const chkMusic = document.getElementById('chk-story-music-enabled');
            if (chkMusic && !chkMusic.checked) {
              chkMusic.checked = true;
              chkMusic.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const musicSearch = document.getElementById('music-search-input');
            if (musicSearch) {
              musicSearch.value = kw.trim();
              musicSearch.dispatchEvent(new Event('input', { bubbles: true }));
            }
            const jamendoSearch = document.getElementById('jamendo-search-input');
            if (jamendoSearch) {
              jamendoSearch.value = kw.trim();
              jamendoSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            }
            musicSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
        musicChipsEl.appendChild(btn);
      });
    }
  }

  function renderPipHeadlinePills(headlines) {
    const container = document.getElementById('pip-headline-pills');
    if (!container) return;
    container.innerHTML = '';
    if (!Array.isArray(headlines) || headlines.length === 0) return;

    headlines.forEach(hl => {
      const item = document.createElement('button');
      item.type = 'button';
      item.style.cssText = 'border:1px solid var(--border-subtle); font-size:0.75rem; padding:6px 10px; text-align:left; white-space:normal; border-radius:6px; display:flex; flex-direction:column; align-items:flex-start; gap:3px; height:auto; min-height:0; line-height:1.25; background:var(--bg-surface-subtle); color:inherit; font-family:inherit; cursor:pointer; flex:1 1 200px; max-width:100%;';

      const kwText = hl.keyword ? `<span style="font-size:0.68rem; color:var(--primary); font-weight:700;">${escapeHtml(hl.keyword)}</span>` : '';
      const heroText = `<strong style="color:var(--text-primary); font-size:0.78rem;">${escapeHtml(hl.hero || '')}</strong>`;
      const subText = hl.subline ? `<span style="color:var(--text-secondary); font-size:0.72rem;">${escapeHtml(hl.subline)}</span>` : '';

      item.innerHTML = `${kwText}${heroText}${subText}`;

      item.addEventListener('click', () => {
        setInputValue('pip-hero', hl.hero || '');
        setInputValue('pip-subline', hl.subline || '');
        callPipComposePrompt();
      });

      container.appendChild(item);
    });
  }

  async function callPipComposePrompt() {
    const theme = document.getElementById('pip-tema')?.value.trim() || document.getElementById('campina-theme')?.value.trim() || '';
    const targetDate = document.getElementById('pip-ocasion')?.value.trim() || document.getElementById('campina-date')?.value.trim() || '';
    const hero = document.getElementById('pip-hero')?.value.trim() || '';
    const subline = document.getElementById('pip-subline')?.value.trim() || '';
    const sceneDirective = document.getElementById('pip-scene-prompt')?.value.trim() || '';
    const pipArt = window._pipArt || {};

    const pipPalEl = document.getElementById('pip-palette');
    const colorPalette = (pipPalEl && pipPalEl.value !== '')
      ? pipPalEl.value
      : (pipArt.colorPalette || document.getElementById('campina-color-palette')?.value || 'auto');

    const pipStyleEl = document.getElementById('pip-style');
    const typographyStyle = (pipStyleEl && pipStyleEl.value !== '')
      ? pipStyleEl.value
      : (pipArt.typographyStyle || document.getElementById('campina-typography-style')?.value || 'auto');

    const pipTreatEl = document.getElementById('pip-treatment');
    const brandTreatment = (pipTreatEl && pipTreatEl.value !== '')
      ? pipTreatEl.value
      : (pipArt.brandTreatment || document.getElementById('campina-brand-treatment')?.value || 'auto');

    const posterReference = pipArt.posterReference || document.getElementById('campina-poster-reference')?.value || 'auto';
    const posterTypeVal = document.getElementById('pip-poster-type')?.value || (document.getElementById('pip-oferta')?.checked ? 'offer' : 'standard');
    const isAvail = posterTypeVal === 'availability';
    const isOff = posterTypeVal === 'offer' || Boolean(document.getElementById('pip-oferta')?.checked);

    try {
      const res = await fetch('/api/ai/campina-compose-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate,
          hero,
          subline,
          scene: { sceneDirective },
          typographyStyle,
          brandTreatment,
          colorPalette,
          posterReference,
          posterType: posterTypeVal,
          isAvailability: isAvail,
          availabilityBadge: document.getElementById('pip-disp-badge')?.value.trim() || '',
          eyebrowText: document.getElementById('pip-disp-eyebrow')?.value.trim() || '',
          isOffer: isOff,
          offerText: document.getElementById('pip-oferta-texto')?.value.trim() || '',
          sceneSituation: document.getElementById('pip-scene-situation')?.value.trim() || '',
          scenePeople: document.getElementById('pip-scene-people')?.value.trim() || '',
          sceneAction: document.getElementById('pip-scene-action')?.value.trim() || ''
        })
      });
      const json = await res.json();
      if (json.success && json.data) {
        if (!window._pipFullPromptEditedManually) {
          setInputValue('pip-full-prompt', json.data.fullPrompt || '');
        }
      }
    } catch (err) {
      console.warn('[Composer] Error componiendo prompt Campiña:', err);
    }
  }

  let pipComposeDebounceTimer = null;
  function triggerPipComposeDebounced() {
    clearTimeout(pipComposeDebounceTimer);
    pipComposeDebounceTimer = setTimeout(() => {
      callPipComposePrompt();
    }, 500);
  }

  async function handlePipPreparePost() {
    if (!window._editingScheduledPostId) {
      showToast('Selecciona o abre un borrador primero para preparar el post', 'warning');
      return;
    }

    const btn = document.getElementById('btn-pip-prepare');
    const loading = document.getElementById('pip-loading');
    const errorEl = document.getElementById('pip-error');
    const pipProgress = document.getElementById('pip-progress');
    if (pipProgress) pipProgress.style.display = 'flex';

    const setPipProgState = (id, state) => {
      const el = document.getElementById(id);
      if (el) el.setAttribute('data-state', state);
    };

    ['pip-prog-brief', 'pip-prog-headlines', 'pip-prog-scene', 'pip-prog-art', 'pip-prog-prompt'].forEach(id => {
      setPipProgState(id, 'running');
    });

    const imageUrl = getPipReferenceImage();

    const origText = btn ? btn.textContent : 'Preparar post';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Preparando...';
    }
    if (loading) {
      loading.classList.remove('d-none');
      loading.style.display = 'flex';
    }
    if (errorEl) {
      errorEl.classList.add('d-none');
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }

    window._pipFullPromptEditedManually = false;

    try {
      const payload = {
        postId: window._editingScheduledPostId,
        sceneHint: ''
      };
      if (imageUrl) payload.imageUrl = imageUrl;
      if (postContent && postContent.value.trim()) payload.content = postContent.value;

      const posterTypeVal = document.getElementById('pip-poster-type')?.value || (document.getElementById('pip-oferta')?.checked ? 'offer' : 'standard');
      payload.posterType = posterTypeVal;
      payload.isAvailability = posterTypeVal === 'availability';
      payload.eyebrowText = document.getElementById('pip-disp-eyebrow')?.value.trim() || '';
      payload.availabilityBadge = document.getElementById('pip-disp-badge')?.value.trim() || '';
      payload.isOffer = posterTypeVal === 'offer' || Boolean(document.getElementById('pip-oferta')?.checked);
      payload.offerText = document.getElementById('pip-oferta-texto')?.value.trim() || '';
      payload.sceneSituation = document.getElementById('pip-scene-situation')?.value.trim() || '';
      payload.scenePeople = document.getElementById('pip-scene-people')?.value.trim() || '';
      payload.sceneAction = document.getElementById('pip-scene-action')?.value.trim() || '';

      const res = await fetch('/api/ai/campina-prepare-post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();

      if (!res.ok && !json.data) {
        throw new Error(json.error || `Error del servidor (${res.status})`);
      }

      if (json.success && json.data) {
        const d = json.data;

        setPipProgState('pip-prog-brief', d.brief ? 'ok' : 'warn');
        setPipProgState('pip-prog-headlines', (Array.isArray(d.headlines) && d.headlines.length > 0) ? 'ok' : 'warn');
        setPipProgState('pip-prog-scene', d.scene != null ? 'ok' : 'warn');
        setPipProgState('pip-prog-art', d.artDirection ? 'ok' : 'warn');
        setPipProgState('pip-prog-prompt', d.fullPrompt ? 'ok' : 'warn');

        if (d.brief) {
          window._postBrief = d.brief;
          renderPipBrief(d.brief);
          const campinaThemeEl = document.getElementById('campina-theme');
          if (campinaThemeEl && d.brief.temaTrabajado) campinaThemeEl.value = d.brief.temaTrabajado;
          const campinaDateEl = document.getElementById('campina-date');
          if (campinaDateEl && d.brief.ocasion) campinaDateEl.value = d.brief.ocasion;
          if (window._draftPlanContext) window._draftPlanContext.brief = d.brief;
        }

        if (d.contactAvailable) {
          applyPipContactAvailable(d.contactAvailable);
        }

        if (d.artDirection) {
          await applyPipArtDirection(d.artDirection, false);
        }

        if (d.posterType) {
          const typeSel = document.getElementById('pip-poster-type');
          if (typeSel) typeSel.value = d.posterType;
          const ofertaBox = document.getElementById('pip-oferta-box');
          const dispBox = document.getElementById('pip-disponibilidad-box');
          if (ofertaBox) ofertaBox.style.display = d.posterType === 'offer' ? 'block' : 'none';
          if (dispBox) dispBox.style.display = d.posterType === 'availability' ? 'block' : 'none';
          const ofertaChk = document.getElementById('pip-oferta');
          if (ofertaChk) ofertaChk.checked = d.posterType === 'offer';
        }
        if (d.eyebrowText) {
          setInputValue('pip-disp-eyebrow', d.eyebrowText);
        }
        if (d.availabilityBadge) {
          setInputValue('pip-disp-badge', d.availabilityBadge);
        }

        setInputValue('pip-hero', d.hero || '');
        setInputValue('pip-subline', d.subline || '');
        renderPipHeadlinePills(d.headlines || []);

        if (d.scene) {
          setInputValue('pip-scene-prompt', d.scene.sceneDirective || '');
          showPipPhotoSummary(d.scene.photoSummary);
          const reasoningList = document.getElementById('pip-reasoning-list');
          if (reasoningList && Array.isArray(d.scene.reasoning)) {
            reasoningList.innerHTML = '';
            d.scene.reasoning.forEach(r => {
              const li = document.createElement('li');
              li.textContent = r;
              reasoningList.appendChild(li);
            });
          }
          const sceneMeta = document.getElementById('pip-scene-meta');
          if (sceneMeta) {
            if (d.scene.spaceType || d.scene.audienceFocus) {
              sceneMeta.textContent = `Espacio: ${d.scene.spaceType || ''} · Enfoque: ${d.scene.audienceFocus || ''}`;
              sceneMeta.style.display = 'inline-block';
            } else {
              sceneMeta.textContent = '';
              sceneMeta.style.display = 'none';
            }
          }
        }

        setInputValue('pip-full-prompt', d.fullPrompt || '');
        window._pipFullPromptEditedManually = false;

        const warnings = d.warnings || json.warnings;
        if (warnings && warnings.length > 0 && errorEl) {
          const warnText = Array.isArray(warnings) ? warnings.join(' · ') : String(warnings);
          errorEl.textContent = `Avisos: ${warnText}`;
          errorEl.classList.remove('d-none');
          errorEl.style.display = 'block';
        }

        showToast('Post preparado con éxito por IA', 'success');
      } else {
        throw new Error(json.error || 'No se pudieron obtener datos del post');
      }
    } catch (err) {
      console.warn('[Composer] Error preparando post Campiña:', err);
      ['pip-prog-brief', 'pip-prog-headlines', 'pip-prog-scene', 'pip-prog-art', 'pip-prog-prompt'].forEach(id => {
        setPipProgState(id, 'warn');
      });
      if (errorEl) {
        errorEl.textContent = err.message || 'Error al preparar el post';
        errorEl.classList.remove('d-none');
        errorEl.style.display = 'block';
      }
      showToast('Error preparando post: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
      if (loading) {
        loading.classList.add('d-none');
        loading.style.display = 'none';
      }
    }
  }

  async function handlePipRegenBrief() {
    if (!window._editingScheduledPostId) {
      showToast('Selecciona o abre un borrador primero', 'warning');
      return;
    }

    const btn = document.getElementById('btn-pip-regen-brief');
    const loading = document.getElementById('pip-loading');
    const errorEl = document.getElementById('pip-error');
    const pipProgress = document.getElementById('pip-progress');
    if (pipProgress) pipProgress.style.display = 'flex';
    const progBrief = document.getElementById('pip-prog-brief');
    if (progBrief) progBrief.setAttribute('data-state', 'running');

    const origText = btn ? btn.textContent : 'Rehacer análisis';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Analizando...';
    }
    if (loading) {
      loading.classList.remove('d-none');
      loading.style.display = 'flex';
    }
    if (errorEl) {
      errorEl.classList.add('d-none');
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }

    try {
      const res = await fetch('/api/ai/post-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postId: window._editingScheduledPostId,
          force: true,
          content: postContent ? postContent.value : ''
        })
      });
      const json = await res.json();

      if (json.success && json.data?.brief) {
        if (progBrief) progBrief.setAttribute('data-state', 'ok');
        window._postBrief = json.data.brief;
        renderPipBrief(json.data.brief);
        const campinaThemeEl = document.getElementById('campina-theme');
        if (campinaThemeEl && json.data.brief.temaTrabajado) campinaThemeEl.value = json.data.brief.temaTrabajado;
        const campinaDateEl = document.getElementById('campina-date');
        if (campinaDateEl && json.data.brief.ocasion) campinaDateEl.value = json.data.brief.ocasion;
        if (window._draftPlanContext) window._draftPlanContext.brief = json.data.brief;
        if (json.data.contactAvailable) {
          applyPipContactAvailable(json.data.contactAvailable);
        }
        showToast('Análisis de brief rehecho exitosamente', 'success');
      } else {
        if (progBrief) progBrief.setAttribute('data-state', 'warn');
        throw new Error(json.error || 'Error al rehacer análisis');
      }
    } catch (err) {
      if (progBrief) progBrief.setAttribute('data-state', 'warn');
      if (errorEl) {
        errorEl.textContent = err.message || 'Error al rehacer análisis';
        errorEl.classList.remove('d-none');
        errorEl.style.display = 'block';
      }
      showToast('Error: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
      if (loading) {
        loading.classList.add('d-none');
        loading.style.display = 'none';
      }
    }
  }

  async function handlePipMoreHeadlines() {
    const btn = document.getElementById('btn-pip-more-headlines');
    const theme = document.getElementById('pip-tema')?.value.trim() || document.getElementById('campina-theme')?.value.trim() || '';
    const targetDate = document.getElementById('pip-ocasion')?.value.trim() || document.getElementById('campina-date')?.value.trim() || '';
    const caption = document.getElementById('post-content')?.value.trim() || '';

    const origText = btn ? btn.textContent : 'Otras ideas de titular';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Buscando ideas...';
    }

    try {
      const res = await fetch('/api/ai/campina-headlines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate,
          caption,
          planContext: window._draftPlanContext || null,
          brief: window._postBrief || null
        })
      });
      const json = await res.json();
      if (json.success && json.data) {
        const headlines = json.data.headlines || json.data.options || (Array.isArray(json.data) ? json.data : []);
        renderPipHeadlinePills(headlines);
        showToast('Nuevas ideas de titular generadas', 'success');
      } else {
        showToast('Error generando titulares: ' + (json.error || 'Desconocido'), 'error');
      }
    } catch (err) {
      showToast('Error de conexión: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  async function handlePipCopyPrompt() {
    const promptVal = document.getElementById('pip-full-prompt')?.value || '';
    if (!promptVal.trim()) {
      showToast('No hay prompt para copiar', 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(promptVal);
      showToast('Prompt completo copiado. Pégalo en Gemini con tu foto', 'success');
    } catch (err) {
      const promptEl = document.getElementById('pip-full-prompt');
      if (promptEl) {
        promptEl.select();
        document.execCommand('copy');
        showToast('Prompt completo copiado. Pégalo en Gemini con tu foto', 'success');
      }
    }
  }

  async function handlePipOpenGemini() {
    const promptVal = document.getElementById('pip-full-prompt')?.value || '';
    if (promptVal.trim()) {
      try {
        await navigator.clipboard.writeText(promptVal);
        showToast('Prompt completo copiado. Pégalo en Gemini con tu foto', 'success');
      } catch (_) {}
    }
    window.open('https://gemini.google.com', '_blank', 'noopener');
  }

  // =========================================================================
  // DIRECCIÓN DE ARTE (LA CAMPIÑA) — PALETA, TIPOGRAFÍA Y ACABADO
  // =========================================================================
  let pipArtOptionsCache = null;
  let pipArtOptionsLoadingPromise = null;

  async function loadPipArtOptions() {
    if (pipArtOptionsCache) return pipArtOptionsCache;
    if (pipArtOptionsLoadingPromise) return pipArtOptionsLoadingPromise;

    pipArtOptionsLoadingPromise = (async () => {
      try {
        const res = await fetch('/api/ai/campina-art-options');
        const json = await res.json();
        if (json.success && json.data) {
          pipArtOptionsCache = json.data;
          populatePipArtOptions(json.data);
          return json.data;
        }
      } catch (err) {
        console.warn('[Composer] Error cargando opciones de arte:', err);
      } finally {
        pipArtOptionsLoadingPromise = null;
      }
      return null;
    })();

    return pipArtOptionsLoadingPromise;
  }

  function populatePipArtOptions(data) {
    if (!data) return;
    const palSelect = document.getElementById('pip-palette');
    const styleSelect = document.getElementById('pip-style');
    const treatSelect = document.getElementById('pip-treatment');

    if (palSelect && Array.isArray(data.palettes)) {
      const curVal = palSelect.value;
      palSelect.innerHTML = '<option value="">Automático (IA)</option>';
      data.palettes.forEach(p => {
        if (p.id === 'auto') return;
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        palSelect.appendChild(opt);
      });
      if (curVal) palSelect.value = curVal;
    }

    if (styleSelect && Array.isArray(data.styles)) {
      const curVal = styleSelect.value;
      styleSelect.innerHTML = '<option value="">Automático (IA)</option>';
      data.styles.forEach(s => {
        if (s.id === 'auto') return;
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        styleSelect.appendChild(opt);
      });
      if (curVal) styleSelect.value = curVal;
    }

    if (treatSelect && Array.isArray(data.treatments)) {
      const curVal = treatSelect.value;
      treatSelect.innerHTML = '<option value="">Automático (IA)</option>';
      data.treatments.forEach(t => {
        if (t.id === 'auto') return;
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.name;
        treatSelect.appendChild(opt);
      });
      if (curVal) treatSelect.value = curVal;
    }
  }

  function renderPipSwatchesAndPalette(swatches, paletteName) {
    const swatchesContainer = document.getElementById('pip-swatches');
    if (swatchesContainer) {
      swatchesContainer.innerHTML = '';
      if (Array.isArray(swatches)) {
        swatches.forEach(hex => {
          if (!hex) return;
          const circle = document.createElement('span');
          circle.style.cssText = `display:inline-block; width:18px; height:18px; border-radius:50%; background-color:${escapeHtml(hex)}; border:1px solid rgba(0,0,0,0.18); box-sizing:border-box; flex-shrink:0;`;
          circle.title = hex;
          swatchesContainer.appendChild(circle);
        });
      }
    }
    const nameEl = document.getElementById('pip-palette-name');
    if (nameEl) {
      nameEl.textContent = paletteName || '';
    }
  }

  async function applyPipArtDirection(artDirection, triggerCompose = false) {
    if (!artDirection) return;
    window._pipArt = artDirection;

    await loadPipArtOptions();

    const palSelect = document.getElementById('pip-palette');
    if (palSelect && artDirection.colorPalette) {
      palSelect.value = artDirection.colorPalette;
    }
    const styleSelect = document.getElementById('pip-style');
    if (styleSelect && artDirection.typographyStyle) {
      styleSelect.value = artDirection.typographyStyle;
    }
    const treatSelect = document.getElementById('pip-treatment');
    if (treatSelect && artDirection.brandTreatment) {
      treatSelect.value = artDirection.brandTreatment;
    }

    renderPipSwatchesAndPalette(artDirection.swatches, artDirection.paletteName);

    const reasonEl = document.getElementById('pip-art-reason');
    if (reasonEl) {
      reasonEl.textContent = artDirection.reason || '';
    }

    const fontsEl = document.getElementById('pip-font-families');
    if (fontsEl) {
      const fList = Array.isArray(artDirection.fontFamilies)
        ? artDirection.fontFamilies.join(', ')
        : (artDirection.fontFamilies || '--');
      fontsEl.textContent = `Fuentes de referencia: ${fList}`;
    }

    if (triggerCompose) {
      callPipComposePrompt();
    }
  }

  function handlePipPaletteChange() {
    const selVal = document.getElementById('pip-palette')?.value;
    if (selVal && pipArtOptionsCache && Array.isArray(pipArtOptionsCache.palettes)) {
      const found = pipArtOptionsCache.palettes.find(p => p.id === selVal);
      if (found) {
        renderPipSwatchesAndPalette(found.swatches, found.name);
      }
    } else if (!selVal && window._pipArt) {
      renderPipSwatchesAndPalette(window._pipArt.swatches, window._pipArt.paletteName);
    } else {
      renderPipSwatchesAndPalette([], '');
    }
    callPipComposePrompt();
  }

  function handlePipStyleOrTreatmentChange() {
    callPipComposePrompt();
  }

  async function handlePipRegenArt() {
    const btn = document.getElementById('btn-pip-regen-art');
    const loading = document.getElementById('pip-loading');
    const errorEl = document.getElementById('pip-error');

    const theme = document.getElementById('pip-tema')?.value.trim() || document.getElementById('campina-theme')?.value.trim() || '';
    const targetDate = document.getElementById('pip-ocasion')?.value.trim() || document.getElementById('campina-date')?.value.trim() || '';
    const brief = window._postBrief || null;

    const imageUrl = getPipReferenceImage();

    const origText = btn ? btn.textContent : 'Otra dirección de arte';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Generando...';
    }
    if (loading) {
      loading.classList.remove('d-none');
      loading.style.display = 'flex';
    }
    if (errorEl) {
      errorEl.classList.add('d-none');
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }

    try {
      const payload = { theme, targetDate };
      if (brief) payload.brief = brief;
      if (imageUrl) payload.imageUrl = imageUrl;

      const res = await fetch('/api/ai/campina-art-direction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();

      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error || `Error del servidor (${res.status})`);
      }

      const artDirection = json.data.artDirection || json.data;
      await applyPipArtDirection(artDirection, true);
      showToast('Nueva dirección de arte aplicada', 'success');
    } catch (err) {
      console.warn('[Composer] Error regenerando dirección de arte:', err);
      if (errorEl) {
        errorEl.textContent = err.message || 'Error al generar dirección de arte';
        errorEl.classList.remove('d-none');
        errorEl.style.display = 'block';
      }
      showToast('Error: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
      if (loading) {
        loading.classList.add('d-none');
        loading.style.display = 'none';
      }
    }
  }

  // =========================================================================
  // DATOS DE CONTACTO EN LA IMAGEN (LA CAMPIÑA) — ESTAMPADO DIRECTO
  // =========================================================================
  function applyPipContactAvailable(contactAvailable) {
    window._pipContactAvailable = contactAvailable;
    if (!contactAvailable || typeof contactAvailable !== 'object') return;

    const hasWa = Boolean(contactAvailable.whatsapp);
    const hasWeb = Boolean(contactAvailable.web);
    const hasDir = Boolean(contactAvailable.direccion);
    const hasAny = hasWa || hasWeb || hasDir;

    const chkEnable = document.getElementById('pip-contact-enable');
    const txtEnable = document.getElementById('txt-pip-contact-enable');
    const chkWa = document.getElementById('pip-contact-whatsapp');
    const txtWa = document.getElementById('txt-pip-contact-whatsapp');
    const chkWeb = document.getElementById('pip-contact-web');
    const txtWeb = document.getElementById('txt-pip-contact-web');
    const chkDir = document.getElementById('pip-contact-direccion');
    const txtDir = document.getElementById('txt-pip-contact-direccion');
    const btnStamp = document.getElementById('btn-pip-stamp-contact');

    if (!hasAny) {
      if (chkEnable) {
        chkEnable.checked = false;
        chkEnable.disabled = true;
      }
      if (txtEnable) {
        txtEnable.textContent = 'Incluir datos de contacto (sin datos en Marca)';
      }
      if (btnStamp) btnStamp.disabled = true;
    } else {
      if (chkEnable) {
        chkEnable.disabled = false;
      }
      if (txtEnable) {
        txtEnable.textContent = 'Incluir datos de contacto, de forma sutil, abajo';
      }
      if (btnStamp) {
        btnStamp.disabled = !chkEnable?.checked;
      }
    }

    if (chkWa) {
      chkWa.disabled = !hasWa;
      if (!hasWa) chkWa.checked = false;
    }
    if (txtWa) {
      txtWa.textContent = hasWa ? 'WhatsApp' : 'WhatsApp (sin datos en Marca)';
    }

    if (chkWeb) {
      chkWeb.disabled = !hasWeb;
      if (!hasWeb) chkWeb.checked = false;
    }
    if (txtWeb) {
      txtWeb.textContent = hasWeb ? 'Web' : 'Web (sin datos en Marca)';
    }

    if (chkDir) {
      chkDir.disabled = !hasDir;
      if (!hasDir) chkDir.checked = false;
    }
    if (txtDir) {
      txtDir.textContent = hasDir ? 'Ubicación' : 'Ubicación (sin datos en Marca)';
    }
  }

  async function handlePipStampContact(placement) {
    const currentImg = ComposerState.mediaFiles && ComposerState.mediaFiles[0];
    if (!currentImg || typeof currentImg !== 'string' || !currentImg.startsWith('/uploads/')) {
      showToast('Sube primero la imagen final de Gemini', 'warning');
      return;
    }

    if (!window._pipOriginalImage) {
      window._pipOriginalImage = currentImg;
    }

    const accountName = window._pipAccountName || window.AppState?.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '';
    const fields = {
      whatsapp: Boolean(document.getElementById('pip-contact-whatsapp')?.checked),
      web: Boolean(document.getElementById('pip-contact-web')?.checked),
      direccion: Boolean(document.getElementById('pip-contact-direccion')?.checked)
    };

    const btnStamp = document.getElementById('btn-pip-stamp-contact');
    const origText = btnStamp ? btnStamp.textContent : 'Estampar en la imagen';
    if (btnStamp) {
      btnStamp.disabled = true;
      btnStamp.textContent = 'Estampando...';
    }

    try {
      const res = await fetch('/api/media/stamp-contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageUrl: window._pipOriginalImage || currentImg,
          accountName,
          fields,
          ...(placement ? { placement } : {})
        })
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        throw new Error(json.error || `Error del servidor (${res.status})`);
      }

      if (json.data && json.data.url) {
        ComposerState.mediaFiles[0] = json.data.url;
        renderMediaPreviews();
        updateLivePreviews();
      }

      const helpEl = document.getElementById('pip-contact-help');
      if (helpEl) {
        const linesStr = Array.isArray(json.data?.lines) && json.data.lines.length > 0
          ? `Estampado: ${json.data.lines.join(' · ')}`
          : 'Datos de contacto estampados en la imagen.';
        helpEl.textContent = linesStr;
      }

      const btnUnstamp = document.getElementById('btn-pip-unstamp-contact');
      if (btnUnstamp) {
        btnUnstamp.style.display = 'inline-block';
      }

      showToast('Datos de contacto estampados con éxito', 'success');
    } catch (err) {
      showToast(err.message || 'Error al estampar datos de contacto', 'error');
    } finally {
      if (btnStamp) {
        btnStamp.disabled = false;
        btnStamp.textContent = origText;
      }
    }
  }

  function handlePipUnstampContact() {
    if (window._pipOriginalImage) {
      ComposerState.mediaFiles[0] = window._pipOriginalImage;
      renderMediaPreviews();
      updateLivePreviews();
      window._pipOriginalImage = null;
    }
    const btnUnstamp = document.getElementById('btn-pip-unstamp-contact');
    if (btnUnstamp) {
      btnUnstamp.style.display = 'none';
    }
    const helpEl = document.getElementById('pip-contact-help');
    if (helpEl) {
      helpEl.textContent = 'Se estampa sobre la imagen final que subas (no sobre el prompt). Es reversible.';
    }
  }

  function showPipPhotoSummary(text) {
    const box = document.getElementById('pip-photo-summary');
    const btn = document.getElementById('btn-pip-reanalyze');
    if (box) {
      const t = String(text || '').trim();
      box.style.display = t ? 'block' : 'none';
      box.innerHTML = t ? '<strong>Veo en tu foto:</strong> ' + escapeHtml(t) : '';
    }
    if (btn) btn.style.display = getPipReferenceImage() ? 'inline-flex' : 'none';
  }

  // Vuelve a pedir solo la escena a la IA con la foto actual (sin rehacer titulares ni arte)
  async function reanalyzePipPhoto() {
    const imageUrl = getPipReferenceImage();
    if (!imageUrl) { showToast('Sube primero una foto de referencia', 'warning'); return; }
    const theme = document.getElementById('pip-tema')?.value.trim() || document.getElementById('campina-theme')?.value.trim() || '';
    if (!theme) { showToast('Falta el tema del post: pulsa "Preparar post" primero', 'warning'); return; }
    const btn = document.getElementById('btn-pip-reanalyze');
    const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Analizando...'; }
    try {
      const res = await fetch('/api/ai/campina-scene-directive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate: document.getElementById('pip-ocasion')?.value.trim() || '',
          imageUrl,
          ...(window._draftPlanContext ? { planContext: window._draftPlanContext } : {}),
          ...(window._postBrief ? { brief: window._postBrief } : {}),
          caption: postContent ? postContent.value : '',
          sceneSituation: document.getElementById('pip-scene-situation')?.value.trim() || '',
          scenePeople: document.getElementById('pip-scene-people')?.value.trim() || '',
          sceneAction: document.getElementById('pip-scene-action')?.value.trim() || ''
        })
      });
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Error del servidor');
      const d = json.data;
      setInputValue('pip-scene-prompt', d.sceneDirective || '');
      showPipPhotoSummary(d.photoSummary);
      const reasoningList = document.getElementById('pip-reasoning-list');
      if (reasoningList && Array.isArray(d.reasoning)) {
        reasoningList.innerHTML = '';
        d.reasoning.forEach(r => { const li = document.createElement('li'); li.textContent = r; reasoningList.appendChild(li); });
      }
      const sceneMeta = document.getElementById('pip-scene-meta');
      if (sceneMeta && (d.spaceType || d.audienceFocus)) {
        sceneMeta.textContent = 'Espacio: ' + (d.spaceType || '') + ' · Enfoque: ' + (d.audienceFocus || '');
        sceneMeta.style.display = 'inline-block';
      }
      window._pipFullPromptEditedManually = false;
      await callPipComposePrompt();
      showToast('Foto reanalizada: escena y prompt actualizados', 'success');
    } catch (err) {
      showToast('No se pudo reanalizar: ' + err.message, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  }

  // Regenera la directiva de escena respetando las indicaciones de situación, gente y acción
  async function handlePipRegenerateScene() {
    const btn = document.getElementById('btn-pip-update-scene');
    const origText = btn ? btn.textContent : 'Actualizar escena';

    const theme = document.getElementById('pip-tema')?.value.trim() || document.getElementById('campina-theme')?.value.trim() || '';
    if (!theme) {
      showToast('Falta el tema del post: pulsa "Preparar post" primero', 'warning');
      return;
    }

    const targetDate = document.getElementById('pip-ocasion')?.value.trim() || document.getElementById('campina-date')?.value.trim() || '';
    const rawImg = (typeof getPipReferenceImage === 'function' ? getPipReferenceImage() : null) || campinaBackgroundImagePath || (ComposerState.mediaFiles && ComposerState.mediaFiles[0]) || '';
    const imageUrl = (typeof rawImg === 'string' && rawImg.startsWith('/uploads/')) ? rawImg : undefined;

    const sceneSituation = document.getElementById('pip-scene-situation')?.value.trim() || '';
    const scenePeople = document.getElementById('pip-scene-people')?.value.trim() || '';
    const sceneAction = document.getElementById('pip-scene-action')?.value.trim() || '';

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Actualizando...';
    }

    try {
      const res = await fetch('/api/ai/campina-scene-directive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          targetDate,
          ...(imageUrl ? { imageUrl } : {}),
          ...(window._draftPlanContext ? { planContext: window._draftPlanContext } : {}),
          ...(window._postBrief ? { brief: window._postBrief } : {}),
          caption: postContent ? postContent.value : '',
          sceneSituation,
          scenePeople,
          sceneAction
        })
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error || `Error del servidor (${res.status})`);
      }

      const d = json.data;
      setInputValue('pip-scene-prompt', d.sceneDirective || '');
      // Si Gemini no respondió, la escena se armó solo con lo escrito: no pisar el resumen/razonamiento anteriores
      if (!d.fallback) {
        if (typeof showPipPhotoSummary === 'function') {
          showPipPhotoSummary(d.photoSummary);
        }
        const reasoningList = document.getElementById('pip-reasoning-list');
        if (reasoningList && Array.isArray(d.reasoning)) {
          reasoningList.innerHTML = '';
          d.reasoning.forEach(r => {
            const li = document.createElement('li');
            li.textContent = r;
            reasoningList.appendChild(li);
          });
        }
        const sceneMeta = document.getElementById('pip-scene-meta');
        if (sceneMeta && (d.spaceType || d.audienceFocus)) {
          sceneMeta.textContent = 'Espacio: ' + (d.spaceType || '') + ' · Enfoque: ' + (d.audienceFocus || '');
          sceneMeta.style.display = 'inline-block';
        }
      }

      window._pipFullPromptEditedManually = false;
      await callPipComposePrompt();
      if (d.fallback) {
        showToast('Gemini no respondió: armé la escena solo con tus indicaciones, sin analizar la foto. ' + (d.fallbackReason || ''), 'warning');
      } else {
        showToast('Escena y prompt actualizados con tus indicaciones', 'success');
      }
    } catch (err) {
      console.error('[Composer] Error actualizando escena:', err);
      showToast('No se pudo actualizar la escena: ' + (err.message || 'Error del servidor'), 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  // Imagen de referencia (solo para la IA) vs imagen final de Gemini (la que se publica)
  function getPipReferenceImage() {
    if (typeof window._pipRefImage === 'string' && window._pipRefImage.startsWith('/uploads/')) return window._pipRefImage;
    // Compatibilidad: si aún no hay imagen final propia, la foto del editor sirve de referencia
    const first = ComposerState.mediaFiles && ComposerState.mediaFiles[0];
    if (!window._pipFinalImage && typeof first === 'string' && first.startsWith('/uploads/')) return first;
    return undefined;
  }

  async function uploadPipImage(file) {
    const formData = new FormData();
    formData.append('files', file);
    const res = await fetch('/api/media/upload', { method: 'POST', body: formData });
    const json = await res.json();
    if (!json.success || !json.data?.length) throw new Error(json.error || 'No se pudo subir la imagen');
    return json.data[0].url || json.data[0].filepath;
  }

  async function handlePipRefSelected(file) {
    if (!file) return;
    setElementText('pip-ref-status', 'Subiendo referencia...');
    try {
      const url = await uploadPipImage(file);
      window._pipRefImage = url;
      const thumb = document.getElementById('pip-ref-thumb');
      if (thumb) { thumb.src = url; thumb.style.display = 'block'; }
      setElementDisplay('btn-pip-ref-clear', 'inline-flex');
      setElementText('pip-ref-status', 'Referencia lista: la IA la usará al preparar. No se publica.');
      showPipPhotoSummary('');
    } catch (err) {
      setElementText('pip-ref-status', 'Error al subir la referencia.');
      showToast('Error subiendo la referencia: ' + err.message, 'error');
    }
  }

  async function handlePipFinalSelected(file) {
    if (!file) return;
    setElementText('pip-final-status', 'Subiendo imagen final...');
    try {
      const url = await uploadPipImage(file);
      // La imagen final reemplaza lo que haya en el editor; el estampado parte de cero
      window._pipOriginalImage = null;
      setElementDisplay('btn-pip-unstamp-contact', 'none');
      window._pipFinalImage = url;
      ComposerState.mediaFiles = [url];
      renderMediaPreviews();
      updateLivePreviews();
      if (typeof updateBaseImageVisibility === 'function') updateBaseImageVisibility();
      const thumb = document.getElementById('pip-final-thumb');
      if (thumb) { thumb.src = url; thumb.style.display = 'block'; }
      setElementText('pip-final-status', 'Imagen final lista: es la que se publicará.');
      showToast('Imagen final cargada en el editor', 'success');
    } catch (err) {
      setElementText('pip-final-status', 'Error al subir la imagen final.');
      showToast('Error subiendo la imagen final: ' + err.message, 'error');
    }
  }

  function bindPipImageInputs() {
    const refFile = document.getElementById('pip-ref-file');
    const finalFile = document.getElementById('pip-final-file');
    document.getElementById('btn-pip-ref-upload')?.addEventListener('click', () => refFile?.click());
    document.getElementById('btn-pip-final-upload')?.addEventListener('click', () => finalFile?.click());
    refFile?.addEventListener('change', async () => {
      await handlePipRefSelected(refFile.files?.[0]);
      refFile.value = '';
    });
    finalFile?.addEventListener('change', async () => {
      await handlePipFinalSelected(finalFile.files?.[0]);
      finalFile.value = '';
    });
    document.getElementById('btn-pip-reanalyze')?.addEventListener('click', reanalyzePipPhoto);
    document.getElementById('btn-pip-ref-clear')?.addEventListener('click', () => {
      window._pipRefImage = null;
      setElementDisplay('pip-ref-thumb', 'none');
      setElementDisplay('btn-pip-ref-clear', 'none');
      setElementText('pip-ref-status', 'Sin foto de referencia.');
      showPipPhotoSummary('');
      setElementDisplay('btn-pip-reanalyze', 'none');
    });
  }

  function bindPipPanelControls() {
    bindPipImageInputs();
    const btnPrepare = document.getElementById('btn-pip-prepare');
    if (btnPrepare) btnPrepare.addEventListener('click', handlePipPreparePost);

    const btnRegenBrief = document.getElementById('btn-pip-regen-brief');
    if (btnRegenBrief) btnRegenBrief.addEventListener('click', handlePipRegenBrief);

    const btnMoreHl = document.getElementById('btn-pip-more-headlines');
    if (btnMoreHl) btnMoreHl.addEventListener('click', handlePipMoreHeadlines);

    const btnCopy = document.getElementById('btn-pip-copy');
    if (btnCopy) btnCopy.addEventListener('click', handlePipCopyPrompt);

    const btnOpenGemini = document.getElementById('btn-pip-open-gemini');
    if (btnOpenGemini) btnOpenGemini.addEventListener('click', handlePipOpenGemini);

    const heroInput = document.getElementById('pip-hero');
    if (heroInput) heroInput.addEventListener('input', triggerPipComposeDebounced);

    const sublineInput = document.getElementById('pip-subline');
    if (sublineInput) sublineInput.addEventListener('input', triggerPipComposeDebounced);

    const sceneInput = document.getElementById('pip-scene-prompt');
    if (sceneInput) sceneInput.addEventListener('input', triggerPipComposeDebounced);

    const posterTypeSel = document.getElementById('pip-poster-type');
    if (posterTypeSel) {
      posterTypeSel.addEventListener('change', () => {
        const val = posterTypeSel.value;
        const ofertaBox = document.getElementById('pip-oferta-box');
        const dispBox = document.getElementById('pip-disponibilidad-box');
        const ofertaChk = document.getElementById('pip-oferta');
        if (ofertaBox) ofertaBox.style.display = val === 'offer' ? 'block' : 'none';
        if (dispBox) dispBox.style.display = val === 'availability' ? 'block' : 'none';
        if (ofertaChk) ofertaChk.checked = val === 'offer';
        window._pipFullPromptEditedManually = false;
        callPipComposePrompt();
      });
    }

    const dispEyebrow = document.getElementById('pip-disp-eyebrow');
    if (dispEyebrow) dispEyebrow.addEventListener('input', triggerPipComposeDebounced);

    const dispBadge = document.getElementById('pip-disp-badge');
    if (dispBadge) dispBadge.addEventListener('input', triggerPipComposeDebounced);

    const btnUpdateScene = document.getElementById('btn-pip-update-scene');
    if (btnUpdateScene) btnUpdateScene.addEventListener('click', handlePipRegenerateScene);

    const sceneSituationInput = document.getElementById('pip-scene-situation');
    if (sceneSituationInput) sceneSituationInput.addEventListener('input', triggerPipComposeDebounced);

    const scenePeopleInput = document.getElementById('pip-scene-people');
    if (scenePeopleInput) scenePeopleInput.addEventListener('input', triggerPipComposeDebounced);

    const sceneActionInput = document.getElementById('pip-scene-action');
    if (sceneActionInput) sceneActionInput.addEventListener('input', triggerPipComposeDebounced);

    const onSceneInputEnter = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handlePipRegenerateScene();
      }
    };
    if (sceneSituationInput) sceneSituationInput.addEventListener('keydown', onSceneInputEnter);
    if (scenePeopleInput) scenePeopleInput.addEventListener('keydown', onSceneInputEnter);
    if (sceneActionInput) sceneActionInput.addEventListener('keydown', onSceneInputEnter);

    const ofertaChk = document.getElementById('pip-oferta');
    if (ofertaChk) ofertaChk.addEventListener('change', () => {
      const box = document.getElementById('pip-oferta-box');
      if (box) box.style.display = ofertaChk.checked ? 'block' : 'none';
      const posterSel = document.getElementById('pip-poster-type');
      if (posterSel) posterSel.value = ofertaChk.checked ? 'offer' : 'standard';
      window._pipFullPromptEditedManually = false;
      callPipComposePrompt();
    });
    const ofertaTxt = document.getElementById('pip-oferta-texto');
    if (ofertaTxt) ofertaTxt.addEventListener('input', () => { triggerPipComposeDebounced(); });

    const temaInput = document.getElementById('pip-tema');
    if (temaInput) {
      temaInput.addEventListener('input', () => {
        const pipPanel = document.getElementById('composer-post-image-panel');
        if (pipPanel && pipPanel.style.display !== 'none') {
          const campinaTheme = document.getElementById('campina-theme');
          if (campinaTheme) campinaTheme.value = temaInput.value;
        }
      });
      temaInput.addEventListener('input', triggerPipComposeDebounced);
    }

    const ocasionInput = document.getElementById('pip-ocasion');
    if (ocasionInput) {
      ocasionInput.addEventListener('input', () => {
        const pipPanel = document.getElementById('composer-post-image-panel');
        if (pipPanel && pipPanel.style.display !== 'none') {
          const campinaDate = document.getElementById('campina-date');
          if (campinaDate) campinaDate.value = ocasionInput.value;
        }
      });
      ocasionInput.addEventListener('input', triggerPipComposeDebounced);
    }

    const fullPromptInput = document.getElementById('pip-full-prompt');
    if (fullPromptInput) {
      fullPromptInput.addEventListener('input', () => {
        window._pipFullPromptEditedManually = true;
      });
    }

    // Dirección de arte
    const btnRegenArt = document.getElementById('btn-pip-regen-art');
    if (btnRegenArt) btnRegenArt.addEventListener('click', handlePipRegenArt);

    const palSelect = document.getElementById('pip-palette');
    if (palSelect) {
      palSelect.addEventListener('focus', () => loadPipArtOptions(), { once: true });
      palSelect.addEventListener('change', handlePipPaletteChange);
    }

    const styleSelect = document.getElementById('pip-style');
    if (styleSelect) {
      styleSelect.addEventListener('focus', () => loadPipArtOptions(), { once: true });
      styleSelect.addEventListener('change', handlePipStyleOrTreatmentChange);
    }

    const treatSelect = document.getElementById('pip-treatment');
    if (treatSelect) {
      treatSelect.addEventListener('focus', () => loadPipArtOptions(), { once: true });
      treatSelect.addEventListener('change', handlePipStyleOrTreatmentChange);
    }

    // Datos de contacto
    const chkContactEnable = document.getElementById('pip-contact-enable');
    if (chkContactEnable) {
      chkContactEnable.addEventListener('change', () => {
        const isChecked = chkContactEnable.checked;
        const btnStamp = document.getElementById('btn-pip-stamp-contact');
        if (btnStamp) {
          btnStamp.disabled = !isChecked;
        }
        if (!isChecked && window._pipOriginalImage) {
          handlePipUnstampContact();
        }
      });
    }

    const btnStamp = document.getElementById('btn-pip-stamp-contact');
    if (btnStamp) btnStamp.addEventListener('click', () => handlePipStampContact());

    // Elegir exactamente dónde van los datos de contacto (arrastrando sobre la imagen)
    const btnPlace = document.getElementById('btn-pip-place-contact');
    if (btnPlace) btnPlace.addEventListener('click', () => {
      const stampBtn = document.getElementById('btn-pip-stamp-contact');
      if (stampBtn && stampBtn.disabled) { showToast('Activa "Incluir datos de contacto" y sube la imagen final', 'warning'); return; }
      const currentImg = ComposerState.mediaFiles && ComposerState.mediaFiles[0];
      const baseImg = window._pipOriginalImage || currentImg;
      if (!baseImg || typeof baseImg !== 'string' || !baseImg.startsWith('/uploads/')) { showToast('Sube primero la imagen final de Gemini', 'warning'); return; }
      const accountName = window._pipAccountName || window.AppState?.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '';
      const fields = {
        whatsapp: Boolean(document.getElementById('pip-contact-whatsapp')?.checked),
        web: Boolean(document.getElementById('pip-contact-web')?.checked),
        direccion: Boolean(document.getElementById('pip-contact-direccion')?.checked)
      };
      window.openContactPlacer({ imageUrl: baseImg, accountName, fields, onConfirm: (placement) => handlePipStampContact(placement) });
    });

    const btnUnstamp = document.getElementById('btn-pip-unstamp-contact');
    if (btnUnstamp) btnUnstamp.addEventListener('click', handlePipUnstampContact);
  }

  // Cargar una publicación existente directamente en el Redactor
  window.loadPostIntoComposer = function(post) {
    if (!post) return;

    clearPipPanel();

    window._editingScheduledPostId = post.id;
    window._editingPostOriginalStatus = post.status;
    window._pipAccountName = post.account_name || null;

    const draftBanner = document.getElementById('composer-editing-draft-banner');
    const draftTitleEl = document.getElementById('composer-editing-draft-title');
    const draftMetaEl = document.getElementById('composer-editing-draft-meta');

    if (['draft', 'scheduled', 'failed', 'cancelled'].includes(post.status)) {
      if (draftBanner) {
        draftBanner.classList.remove('d-none');
        draftBanner.style.display = 'flex';
      }
      let fechaChile = 'Sin fecha';
      if (typeof window.formatChileDateTime === 'function') {
        fechaChile = window.formatChileDateTime(post.scheduled_at);
      } else if (post.scheduled_at) {
        try {
          fechaChile = new Date(post.scheduled_at).toLocaleString('es-CL', { timeZone: 'America/Santiago' });
        } catch (_) {
          fechaChile = String(post.scheduled_at);
        }
      }
      if (draftTitleEl) {
        const kind = { draft: 'borrador', scheduled: 'publicación programada', failed: 'publicación fallida', cancelled: 'publicación cancelada' }[post.status] || 'publicación';
        draftTitleEl.textContent = `Editando ${kind} #${post.id} · ${fechaChile}`;
      }
      if (draftMetaEl) {
        if (post.account_name) {
          draftMetaEl.textContent = `Cuenta: ${post.account_name}`;
          draftMetaEl.style.display = 'inline';
        } else {
          draftMetaEl.textContent = '';
          draftMetaEl.style.display = 'none';
        }
      }
    } else {
      if (draftBanner) {
        draftBanner.classList.add('d-none');
        draftBanner.style.display = 'none';
      }
    }

    if (postTitle) postTitle.value = post.title || '';
    if (postContent) postContent.value = post.content || '';

    let planCtx = null;
    if (post.plan_context) {
      if (typeof post.plan_context === 'object') {
        planCtx = post.plan_context;
      } else if (typeof post.plan_context === 'string') {
        try {
          planCtx = JSON.parse(post.plan_context);
        } catch (_) {
          planCtx = null;
        }
      }
    }

    if (planCtx) {
      const campinaThemeEl = document.getElementById('campina-theme');
      if (campinaThemeEl) {
        const themeVal = planCtx.hook ? `${planCtx.angle || ''}. ${planCtx.hook}`.trim() : (planCtx.angle || '');
        campinaThemeEl.value = themeVal;
      }
      const campinaDateEl = document.getElementById('campina-date');
      if (campinaDateEl) {
        campinaDateEl.value = planCtx.occasion || '';
      }
      window._draftPlanContext = planCtx;
      if (campinaSloganAlternativesWrap) {
        campinaSloganAlternativesWrap.style.display = 'block';
      }
    } else {
      window._draftPlanContext = null;
      // Borradores antiguos sin plan_context: el título del borrador es el enfoque del plan
      if (post.status === 'draft' && (post.title || '').trim()) {
        const themeFallbackEl = document.getElementById('campina-theme');
        if (themeFallbackEl) themeFallbackEl.value = post.title.trim();
        const dateFallbackEl = document.getElementById('campina-date');
        if (dateFallbackEl) dateFallbackEl.value = '';
      }
    }

    const heroHeadEl = document.getElementById('campina-hero-headline');
    if (heroHeadEl) heroHeadEl.value = '';
    const sublineHeadEl = document.getElementById('campina-subline-headline');
    if (sublineHeadEl) sublineHeadEl.value = '';

    applyLoadedPostFormat(post.post_type || 'feed');
    applyLoadedPostPlatforms(post.platforms);

    let media = [];
    try {
      media = Array.isArray(post.media_urls) ? post.media_urls : JSON.parse(post.media_urls || '[]');
    } catch (_) {
      // Ignorar error de parsing
    }
    ComposerState.mediaFiles = [...media];

    applyLoadedPostSchedule(post.scheduled_at);

    if (post.account_id) {
      applyLoadedPostAccount(post.account_id);
    } else if (post.account_name) {
      matchAndSelectAccountByName(post.account_name);
    }
    adaptComposerToActiveBrand();

    // Detección Campiña: marca activa o coincidencia con cuenta del borrador
    const activeBrandName = (window.AppState?.config?.pageName || localStorage.getItem('metapulse_active_account_name') || '').toLowerCase();
    const isBrandCampina = activeBrandName.includes('campiña') || activeBrandName.includes('campina') || activeBrandName.includes('cabaña') || activeBrandName.includes('cabana');
    const postAccountName = String(post.account_name || '').toLowerCase();
    const isPostCampina = /campi/i.test(postAccountName) || (Boolean(post.plan_context) && /campi/i.test(postAccountName));
    const isCampinaDraft = (postAccountName ? isPostCampina : isBrandCampina) && (post.status === 'draft' || Boolean(post.plan_context));

    const manualDetails = document.getElementById('media-manual-details');
    if (manualDetails) {
      manualDetails.open = !isCampinaDraft;
    }

    const pipPanel = document.getElementById('composer-post-image-panel');
    const geminiCard = document.getElementById('composer-gemini-prompt-card');

    if (isCampinaDraft) {
      if (pipPanel) pipPanel.style.display = 'block';
      if (geminiCard) geminiCard.style.display = 'none';
      loadPipArtOptions();

      if (planCtx && planCtx.brief) {
        window._postBrief = planCtx.brief;
        renderPipBrief(planCtx.brief);
        const campinaThemeEl = document.getElementById('campina-theme');
        if (campinaThemeEl && planCtx.brief.temaTrabajado) {
          campinaThemeEl.value = planCtx.brief.temaTrabajado;
        }
        const campinaDateEl = document.getElementById('campina-date');
        if (campinaDateEl && planCtx.brief.ocasion) {
          campinaDateEl.value = planCtx.brief.ocasion;
        }
        if (planCtx.contactAvailable) {
          applyPipContactAvailable(planCtx.contactAvailable);
        } else if (post.id) {
          fetch('/api/ai/post-brief', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ postId: post.id })
          })
            .then(res => res.json())
            .then(json => {
              if (json.success && json.data?.contactAvailable) {
                applyPipContactAvailable(json.data.contactAvailable);
              }
            })
            .catch(() => {});
        }
      } else if (post.id) {
        const pipLoading = document.getElementById('pip-loading');
        if (pipLoading) {
          pipLoading.classList.remove('d-none');
          pipLoading.style.display = 'flex';
        }
        const pipProgress = document.getElementById('pip-progress');
        if (pipProgress) {
          pipProgress.style.display = 'flex';
        }
        const pipProgBrief = document.getElementById('pip-prog-brief');
        if (pipProgBrief) {
          pipProgBrief.setAttribute('data-state', 'running');
        }
        fetch('/api/ai/post-brief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ postId: post.id })
        })
          .then(res => res.json())
          .then(json => {
            if (pipProgBrief) {
              pipProgBrief.setAttribute('data-state', (json && json.success && json.data?.brief) ? 'ok' : 'warn');
            }
            if (json.success && json.data?.brief) {
              window._postBrief = json.data.brief;
              renderPipBrief(json.data.brief);
              const campinaThemeEl = document.getElementById('campina-theme');
              if (campinaThemeEl && json.data.brief.temaTrabajado) {
                campinaThemeEl.value = json.data.brief.temaTrabajado;
              }
              const campinaDateEl = document.getElementById('campina-date');
              if (campinaDateEl && json.data.brief.ocasion) {
                campinaDateEl.value = json.data.brief.ocasion;
              }
              if (window._draftPlanContext) {
                window._draftPlanContext.brief = json.data.brief;
              }
              if (json.data.contactAvailable) {
                applyPipContactAvailable(json.data.contactAvailable);
              }
            }
          })
          .catch(err => {
            if (pipProgBrief) {
              pipProgBrief.setAttribute('data-state', 'warn');
            }
            console.warn('[Composer] Error cargando post-brief automáticamente:', err);
          })
          .finally(() => {
            if (pipLoading) {
              pipLoading.classList.add('d-none');
              pipLoading.style.display = 'none';
            }
          });
      }
    } else {
      if (pipPanel) pipPanel.style.display = 'none';
    }

    if (typeof navigateToTab === 'function') {
      navigateToTab('composer');
    }

    renderMediaPreviews();
    updateLivePreviews();
    if (typeof window.syncStorySectionsVisibility === 'function') {
      window.syncStorySectionsVisibility();
    }

    if (!isCampinaDraft && media.length === 0 && (post.content || '').trim()) {
      suggestImagePromptForComposer();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Inicialización modular de controles
  bindBasicComposerControls();
  bindDirectAiControls();
  bindFlyerAndWatermarkControls();
  bindResetControls();
  bindAiModalGeneralControls();
  bindKmarketControls();
  bindCampinaControls();
  bindAgendioControls();
  bindHumanizerAndCarouselControls();
  bindGeminiCardControls();
  bindPipPanelControls();
  bindMoreAiToolsMenu();
  updateGeminiCardVisibility();
  adaptComposerToActiveBrand();

  const tabComposer = document.getElementById('tab-composer');
  if (tabComposer) {
    tabComposer.addEventListener('input', () => {
      updateComposerProgress();
    });
    tabComposer.addEventListener('change', () => {
      updateComposerProgress();
    });
  }

  setInterval(() => {
    const tab = document.getElementById('tab-composer');
    if (tab && tab.offsetParent !== null) {
      updateComposerProgress();
    }
  }, 1500);

  updateComposerProgress();
});
