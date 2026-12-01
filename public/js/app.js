// =============================================================================
// MetaPulse App Core Orquestador
// =============================================================================

const AppState = {
  activeTab: 'dashboard',
  config: {},
  counts: { scheduled: 0, published: 0, failed: 0, total: 0 },
  nextSlot: null,
  watermarks: []
};

function getToastIcon(type) {
  if (type === 'success') return '✅';
  if (type === 'error') return '❌';
  return 'ℹ️';
}

// Toast Notifications Helper
function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span>${getToastIcon(type)}</span>
    <div>${message}</div>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// Tab Navigation
function navigateToTab(tabId) {
  if (!tabId) return;

  document.querySelectorAll('.nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.tab === tabId);
  });

  document.querySelectorAll('.tab-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `tab-${tabId}`);
  });

  AppState.activeTab = tabId;

  // Persistir la pestaña actual en localStorage y en el hash de la URL (F5 mantiene la pestaña)
  try {
    localStorage.setItem('metapulse_active_tab', tabId);
    if (window.location.hash !== '#' + tabId) {
      history.replaceState(null, '', '#' + tabId);
    }
  } catch (_) {}

  // Actualizar título de cabecera
  const titles = {
    dashboard: 'Hoy',
    composer: 'Crear',
    queue: 'Calendario',
    reels: 'Estudio de Reels',
    inbox: 'Bandeja',
    activity: 'Actividad',
    analytics: 'Resultados',
    brand: 'Marca',
    media: 'Biblioteca',
    settings: 'Ajustes'
  };

  const titleEl = document.getElementById('page-title');
  if (titleEl && titles[tabId]) {
    titleEl.textContent = titles[tabId];
  }

  // Cargas específicas por pestaña
  const tabLoaders = {
    dashboard: () => {
      const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
      loadDashboardStatus(active?.pageId);
    },
    queue: () => {
      const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
      window.loadPlannerData?.(active?.pageId);
      window.loadQueuePosts?.(active?.pageId);
      window.loadScheduleSlots?.();
    },
    reels: () => window.loadReelStudio?.(),
    inbox: () => window.loadInboxData?.(),
    activity: () => window.loadActivityData?.(),
    analytics: () => window.loadAnalyticsData?.(),
    brand: () => window.loadBrandProfiles?.(),
    media: () => {
      window.loadMediaGallery?.();
      window.loadWatermarksList?.();
    },
    settings: () => window.loadSettingsData?.()
  };

  tabLoaders[tabId]?.();
}

window.navigateToTab = navigateToTab;
window.switchTab = navigateToTab;

// Live Clock
function initClock() {
  const clockEl = document.getElementById('live-clock-text');
  const update = () => {
    const now = new Date();
    clockEl.textContent = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };
  update();
  setInterval(update, 1000);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Lista las publicaciones con falla parcial y el motivo por red
async function openPartialFailuresModal() {
  const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
  const globalSelect = document.getElementById('global-account-select');
  const accountId = activeAcc?.pageId || globalSelect?.value || localStorage.getItem('metapulse_active_account_id') || '';
  let overlay = document.getElementById('partial-failures-modal');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.id = 'partial-failures-modal';
  overlay.className = 'modal-backdrop';
  overlay.innerHTML = '<div class="modal-dialog" style="max-width:720px;"><div class="modal-content"><div class="modal-header"><h3>Publicados con falla parcial</h3><button class="modal-close" aria-label="Cerrar">&times;</button></div><div class="modal-body" id="partial-failures-body" style="max-height:65vh; overflow:auto;">Cargando…</div></div></div>';
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('.modal-close').onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  const body = overlay.querySelector('#partial-failures-body');
  try {
    const res = await fetch(accountId ? `/api/status/partial?accountId=${encodeURIComponent(accountId)}` : '/api/status/partial', {
      headers: accountId ? { 'x-account-id': accountId } : {}
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.error || 'Error');
    if (!json.data.length) { body.textContent = 'No hay publicaciones con falla parcial.'; return; }
    const typeLabel = { story: 'Historia', reel: 'Reel', feed: 'Post', carousel: 'Carrusel' };
    const netLine = (name, n) => {
      if (!n) return '';
      return n.ok
        ? `<div style="font-size:0.8rem;">✅ ${name}: publicado</div>`
        : `<div style="font-size:0.8rem; color:var(--color-warning);">❌ ${name}: ${escapeHtml(n.error || 'falló')}</div>`;
    };
    body.innerHTML = json.data.map(p => {
      const when = p.published_at ? new Date(p.published_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      const nets = netLine('Facebook', p.facebook) + netLine('Instagram', p.instagram);
      return `<div style="padding:10px 0; border-bottom:1px solid rgba(148,163,184,0.2);">
        <div style="font-weight:600; font-size:0.85rem;">#${p.id} · ${typeLabel[p.post_type] || escapeHtml(p.post_type || '')} · ${escapeHtml(when)}</div>
        <div class="text-muted" style="font-size:0.78rem; margin:2px 0 6px;">${escapeHtml((p.title || '').slice(0, 90))}</div>
        ${nets || `<div style="font-size:0.8rem;">${escapeHtml(p.error_message)}</div>`}
      </div>`;
    }).join('');
  } catch (err) {
    body.textContent = 'No se pudo cargar: ' + err.message;
  }
}

function updateDashboardMetrics(counts, nextSlot, config) {
  document.getElementById('dash-stat-scheduled').textContent = counts.scheduled;
  document.getElementById('dash-stat-published').textContent = counts.published;
  
  const failedEl = document.getElementById('dash-stat-failed');
  if (failedEl) {
    failedEl.textContent = counts.failed;
    const failedCard = failedEl.closest('.stat-card');
    const subtextEl = failedCard ? failedCard.querySelector('.stat-subtext') : null;
    if (subtextEl) {
      if (!subtextEl.dataset.defaultText) {
        subtextEl.dataset.defaultText = subtextEl.textContent;
      }
      if ((counts.partial || 0) > 0) {
        subtextEl.textContent = `${counts.partial} publicados con falla parcial (ver)`;
        subtextEl.classList.add('text-warning-strong');
        subtextEl.style.cursor = 'pointer';
        subtextEl.style.textDecoration = 'underline';
        subtextEl.title = 'Ver cuáles y por qué fallaron';
        subtextEl.onclick = openPartialFailuresModal;
      } else {
        subtextEl.textContent = subtextEl.dataset.defaultText;
        subtextEl.classList.remove('text-warning-strong');
        subtextEl.style.cursor = '';
        subtextEl.style.textDecoration = '';
        subtextEl.title = '';
        subtextEl.onclick = null;
      }
    }
  }
  document.getElementById('sidebar-queue-badge').textContent = counts.scheduled;

  if (nextSlot) {
    const d = new Date(nextSlot);
    const formatted = d.toLocaleDateString('es-CL', {
      timeZone: 'America/Santiago',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    document.getElementById('dash-next-slot-time').textContent = formatted;
    const compSlot = document.getElementById('composer-next-slot-label');
    if (compSlot) compSlot.textContent = `Próximo: ${formatted}`;
  }

  const sbName = document.getElementById('sidebar-page-name');
  if (config.hasPage) {
    sbName.textContent = config.pageName;
  } else if (config.simulationMode) {
    sbName.textContent = 'Modo Simulación 🧪';
  } else {
    sbName.textContent = 'Sin conectar';
  }

  const bannerTitle = document.getElementById('dash-banner-title');
  const bannerDesc = document.getElementById('dash-banner-desc');
  if (config.hasPage && config.hasInstagram) {
    bannerTitle.textContent = `Conectado: ${config.pageName} (@${config.instagramUsername || 'IG'})`;
    bannerDesc.textContent = 'Meta Graph API v21.0 enlazada con permisos de publicación.';
  } else if (config.simulationMode) {
    bannerTitle.textContent = 'Modo Simulación / Sandbox Activo';
    bannerDesc.textContent = 'Las publicaciones y métricas funcionan en entorno de pruebas local.';
  } else {
    bannerTitle.textContent = 'Cuentas Meta no configuradas';
    bannerDesc.textContent = 'Configura tu Token de Facebook e Instagram en Ajustes para publicar en vivo.';
  }
}

function renderUpcomingPosts(upcomingPosts) {
  const upcomingList = document.getElementById('dash-upcoming-list');
  if (!upcomingList) return;

  if (!upcomingPosts || upcomingPosts.length === 0) {
    upcomingList.innerHTML = `
      <div class="empty-state">
        <p>No hay publicaciones en cola actualmente para este perfil.</p>
        <button class="btn btn-secondary btn-sm" onclick="navigateToTab('composer')">Programar un post ahora</button>
      </div>
    `;
    return;
  }

  upcomingList.innerHTML = upcomingPosts.map(p => {
    let media = [];
    try {
      media = JSON.parse(p.media_urls || '[]');
    } catch (_err) {
      // Ignored: non-JSON media_urls string
    }
    const firstMedia = media.length > 0 ? media[0] : null;
    const isVid = firstMedia ? firstMedia.match(/\.(mp4|mov)$/i) : false;

    let mediaThumb = '';
    if (firstMedia) {
      mediaThumb = isVid
        ? `<div style="width:38px; height:38px; border-radius:6px; background:#1e293b; display:flex; align-items:center; justify-content:center; flex-shrink:0;">🎬</div>`
        : `<img src="${firstMedia}" onerror="window.handleThumbError(this, ${p.id})" style="width:38px; height:38px; object-fit:cover; border-radius:6px; flex-shrink:0; border:1px solid var(--border-color);" alt="thumb">`;
    }

    return `
      <div class="page-select-card" style="justify-content: space-between; align-items: center; gap:8px;">
        <div class="page-info-block" style="gap:10px; align-items:center;">
          ${mediaThumb}
          <div>
            <span class="badge badge-accent" style="font-size:0.65rem; padding:2px 6px;">${p.post_type.toUpperCase()}</span>
            <strong style="display:block; font-size:0.85rem; max-width:180px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${p.title || (p.content.slice(0, 40) + '...')}</strong>
            <p class="text-muted" style="font-size:0.75rem; margin:0;">📅 ${new Date(p.scheduled_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}</p>
          </div>
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          <button class="btn btn-secondary btn-xs" onclick="event.stopPropagation(); window.openEditPostModal(${p.id})" title="Editar hora, texto o imagen">Editar</button>
          ${firstMedia ? `<button class="btn btn-ghost btn-xs" onclick="window.downloadMediaFile('${firstMedia}', 'scheduled-${p.id}')" title="Descargar imagen">Bajar</button>` : ''}
          <span class="status-pill scheduled">Programado</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderRecentPublishedPosts(recentPublished) {
  const recentList = document.getElementById('dash-recent-list');
  if (!recentList) return;

  if (!recentPublished || recentPublished.length === 0) {
    recentList.innerHTML = `
      <div class="empty-state">
        <p>No hay publicaciones recientes para este perfil.</p>
        <button class="btn btn-secondary btn-sm" onclick="navigateToTab('composer')">Crear publicación</button>
      </div>
    `;
    return;
  }

  recentList.innerHTML = recentPublished.map(p => {
    let media = [];
    try {
      media = JSON.parse(p.media_urls || '[]');
    } catch (_err) {
      // Ignored: non-JSON media_urls string
    }
    let mediaThumb = '';
    if (media.length > 0) {
      const isVid = media[0].match(/\.(mp4|mov)$/i);
      mediaThumb = isVid
        ? `<div style="width:40px; height:40px; border-radius:6px; background:#1e293b; display:flex; align-items:center; justify-content:center; flex-shrink:0;">🎬</div>`
        : `<img src="${media[0]}" onerror="window.handleThumbError(this, ${p.id})" style="width:40px; height:40px; object-fit:cover; border-radius:6px; flex-shrink:0; border:1px solid var(--border-color);" alt="thumb">`;
    }

    const statusPill = Number(p.partial_failure) === 1
      ? `<span class="status-pill status-partial" title="${escapeHtml(p.error_message || '')}">Parcial</span>`
      : `<span class="status-pill published">Publicado</span>`;

    return `
      <div class="page-select-card" style="justify-content: space-between; align-items: center; gap:10px;">
        <div class="page-info-block" style="gap:10px; align-items:center;">
          ${mediaThumb}
          <div>
            <span class="badge badge-accent" style="font-size:0.65rem; padding:2px 6px;">${p.post_type.toUpperCase()}</span>
            <strong style="display:block; font-size:0.85rem; max-width:200px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${p.title || (p.content.slice(0, 35) + '...')}
            </strong>
            <p class="text-muted" style="font-size:0.72rem; margin:0;">${Number(p.partial_failure) === 1 ? '⚠️' : '✅'} ${new Date(p.published_at || p.updated_at).toLocaleDateString('es-CL', { timeZone: 'America/Santiago' })} · Meta</p>
          </div>
        </div>
        <div style="display:flex; gap:6px; align-items:center; flex-shrink:0;">
          ${statusPill}
          ${media.length > 0 ? `
            <button class="btn btn-ghost btn-xs" onclick="window.downloadMediaFile('${media[0]}', 'published-${p.id}')" title="Descargar imagen">Bajar</button>
          ` : ''}
          <button class="btn btn-secondary btn-xs" onclick="window.repostAsStory(${p.id})" title="Repostear este post como Historia 9:16">
            Historia
          </button>
          <button class="btn btn-ghost btn-xs" onclick="window.reusePost(${p.id})" title="Reutilizar copy en el editor">
            Reusar
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Cargar estado inicial del Dashboard
async function loadDashboardStatus(customAccountId) {
  try {
    const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
    const globalSelect = document.getElementById('global-account-select');
    const targetAccountId = customAccountId !== undefined 
      ? customAccountId 
      : (activeAcc?.pageId || globalSelect?.value || localStorage.getItem('metapulse_active_account_id') || (AppState.config ? AppState.config.pageId : ''));

    const queryUrl = targetAccountId 
      ? `/api/status?accountId=${encodeURIComponent(targetAccountId)}`
      : '/api/status';

    const res = await fetch(queryUrl, {
      headers: targetAccountId ? { 'x-account-id': targetAccountId } : {}
    });
    const json = await res.json();
    if (!json.success) return;

    const { config, counts, nextSlot, upcomingPosts, recentPublished } = json.data;
    AppState.config = config;
    AppState.counts = counts;
    AppState.nextSlot = nextSlot;

    updateDashboardMetrics(counts, nextSlot, config);
    renderUpcomingPosts(upcomingPosts);
    renderRecentPublishedPosts(recentPublished);

    // Botón de sincronizar en Dashboard
    const btnSyncLiveDash = document.getElementById('btn-sync-live-dash');
    if (btnSyncLiveDash) {
      btnSyncLiveDash.onclick = async () => {
        btnSyncLiveDash.disabled = true;
        btnSyncLiveDash.textContent = 'Sincronizando...';
        try {
          const syncAcc = targetAccountId || window.getActiveAccount()?.pageId || '';
          const res = await fetch('/api/meta/sync-live-posts', { 
            method: 'POST',
            headers: { 
              'Content-Type': 'application/json',
              'x-account-id': syncAcc
            },
            body: JSON.stringify({ accountId: syncAcc })
          });
          const json = await res.json();
          if (json.success) {
            showToast(json.data.message || 'Posts sincronizados con éxito', 'success');
            await loadDashboardStatus(syncAcc);
            if (window.loadQueuePosts) window.loadQueuePosts(syncAcc);
          } else {
            showToast('Error sincronizando: ' + (json.error || 'Desconocido'), 'error');
          }
        } catch (e) {
          showToast('Error: ' + e.message, 'error');
        } finally {
          btnSyncLiveDash.disabled = false;
          btnSyncLiveDash.textContent = 'Sincronizar feed';
        }
      };
    }

    // Cargar selector de cuentas globales
    await loadAccountSwitcher();
    // Cargar Radar Proactivo
    loadProactiveRadar(config?.pageName);
    if (window.updateComposerPreviews) window.updateComposerPreviews();
  } catch (err) {
    console.error('Error cargando estado:', err);
  }
}

// Cargar sugerencias proactivas para el Dashboard
async function loadProactiveRadar(customBrandName) {
  const container = document.getElementById('dash-radar-ideas-container');
  const tag = document.getElementById('dash-radar-account-tag');
  const subtitle = document.getElementById('dash-radar-subtitle');
  if (!container) return;

  const activeAcc = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
  const brand = customBrandName || activeAcc?.pageName || (AppState.config ? (AppState.config.pageName || '') : '');
  if (tag) tag.textContent = brand || 'Cuenta Activa';

  try {
    const res = await fetch(`/api/ai/proactive-suggestions?brandName=${encodeURIComponent(brand)}`);
    const json = await res.json();
    if (!json.success || !json.data) return;

    const data = json.data;
    if (subtitle) {
      subtitle.textContent = `2 publicaciones sugeridas para ${data.brand} (Miércoles y Sábados)`;
    }

    container.innerHTML = data.days.map((d, idx) => `
      <div class="card" style="margin:0; padding:14px; background:var(--bg-primary); border:1px solid var(--border-color); display:flex; flex-direction:column; justify-content:space-between; gap:12px;">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <span class="badge ${idx === 0 ? 'badge-accent' : 'badge'}" style="font-size:0.75rem;">📅 ${d.dayName}</span>
            <span class="text-muted" style="font-size:0.72rem; font-weight:600;">🕒 ${d.slot}</span>
          </div>
          <h4 style="margin:0 0 6px 0; font-size:0.95rem; color:var(--text-primary);">${d.title}</h4>
          <p style="margin:0; font-size:0.8rem; color:var(--text-secondary); line-height:1.4;">${d.suggestion}</p>
        </div>
        <button class="btn btn-secondary btn-sm btn-full" onclick="useProactiveIdea('${data.accountType}', '${encodeURIComponent(d.presetTopic)}', '${d.type}')">
          Preparar en el editor
        </button>
      </div>
    `).join('');
  } catch (err) {
    console.error('Error cargando sugerencias proactivas:', err);
  }
}

window.useProactiveIdea = function(accountType, encodedTopic, format) {
  const topic = decodeURIComponent(encodedTopic);
  navigateToTab('composer');

  if (window.openAiModalWithPreset) {
    window.openAiModalWithPreset(accountType, topic, format);
  } else {
    const txt = document.getElementById('post-content');
    if (txt) {
      txt.value = `Ideando: ${topic}...`;
      if (window.updateComposerPreviews) window.updateComposerPreviews();
    }
  }
};

// Repostear cualquier post existente como Historia (Story 9:16)
window.repostAsStory = async function(id) {
  showToast(`Adaptando post #${id} a formato Historia 9:16...`, 'info');
  try {
    const res = await fetch(`/api/posts/${id}/repost-story`, { method: 'POST' });
    const json = await res.json();
    if (!json.success || !json.data) {
      showToast('Error adaptando a historia: ' + (json.error || 'Desconocido'), 'error');
      return;
    }

    const data = json.data;
    navigateToTab('composer');

    // 1. Asignar contenido
    const postContent = document.getElementById('post-content');
    const postTitle = document.getElementById('post-title');
    if (postContent) postContent.value = data.content;
    if (postTitle) postTitle.value = data.title;

    // 2. Seleccionar tipo de formato 'story'
    const storyRadio = document.querySelector('input[name="post_type"][value="story"]');
    if (storyRadio) {
      storyRadio.checked = true;
      document.querySelectorAll('.radio-pill').forEach(pill => {
        const inp = pill.querySelector('input');
        pill.classList.toggle('active', inp?.value === 'story');
      });
    }

    // 3. Cargar imagen de historia generada
    if (data.mediaUrls && data.mediaUrls.length > 0 && typeof window.setComposerMedia === 'function') {
      window.setComposerMedia(data.mediaUrls);
    }

    // 4. Cambiar vista previa a pestaña 'story'
    const storyTabBtn = document.querySelector('.preview-tab[data-preview="story"]');
    if (storyTabBtn) storyTabBtn.click();

    if (window.updateComposerPreviews) window.updateComposerPreviews();
    showToast('✨ ¡Post adaptado como Historia en formato 9:16! Listo para publicar o programar.', 'success');
  } catch (err) {
    showToast('Error: ' + err.message, 'error');
  }
};

// Reutilizar copy y contenido de un post en Composer
window.reusePost = async function(id) {
  try {
    const res = await fetch(`/api/posts/${id}`);
    const json = await res.json();
    if (!json.success || !json.data) return;

    const p = json.data;
    navigateToTab('composer');
    const postContent = document.getElementById('post-content');
    const postTitle = document.getElementById('post-title');
    if (postContent) postContent.value = p.content || '';
    if (postTitle) postTitle.value = p.title ? `Copia: ${p.title}` : '';

    let media = [];
    try {
      media = JSON.parse(p.media_urls || '[]');
    } catch (_err) {
      // Ignored: non-JSON media_urls string
    }

    if (media.length > 0 && typeof window.setComposerMedia === 'function') {
      window.setComposerMedia(media);
    }
    if (window.updateComposerPreviews) window.updateComposerPreviews();
    showToast('📝 Contenido cargado en el editor para reutilizar o adaptar', 'info');
  } catch (e) {
    showToast('Error cargando post: ' + e.message, 'error');
  }
};

// Helper global para obtener la cuenta actualmente seleccionada en el header
window.getActiveAccount = function() {
  const select = document.getElementById('global-account-select');
  if (!select?.value) return null;
  const opt = select.options[select.selectedIndex];
  const ds = opt?.dataset;
  return {
    pageId: select.value,
    pageName: ds?.name || '',
    pageToken: ds?.token || '',
    instagramId: ds?.igid || '',
    instagramUsername: ds?.iguser || ''
  };
};

function getAccountInstagramLabel(active) {
  if (active.instagramUsername) return `@${active.instagramUsername}`;
  if (active.instagramId) return 'Conectado';
  return 'Sin IG';
}

// Actualiza los badges informativos en el Composer, Batch Autopilot e Inbox
window.updateActiveAccountBadges = function() {
  const active = window.getActiveAccount();
  const compName = document.getElementById('composer-active-account-name');
  const compIg = document.getElementById('composer-active-account-ig');
  const batchName = document.getElementById('batch-target-account-name');
  const batchIg = document.getElementById('batch-target-account-ig');
  const inboxName = document.getElementById('inbox-active-account-name');
  const inboxBadge = document.getElementById('inbox-active-account-badge');

  if (active) {
    const igLabel = getAccountInstagramLabel(active);
    if (compName) compName.textContent = active.pageName;
    if (compIg) compIg.textContent = igLabel;
    if (batchName) batchName.textContent = active.pageName;
    if (batchIg) batchIg.textContent = igLabel;
    if (inboxName) inboxName.textContent = active.pageName;
    if (inboxBadge) inboxBadge.style.display = 'inline-flex';
  } else {
    if (compName) compName.textContent = 'Sin cuenta seleccionada';
    if (batchName) batchName.textContent = 'Sin cuenta seleccionada';
    if (inboxName) inboxName.textContent = 'Sin cuenta';
    if (inboxBadge) inboxBadge.style.display = 'none';
  }
};

function formatReassignPageOption(p) {
  const igPart = p.instagram ? ` (@${p.instagram.username || p.instagram.name})` : '';
  return `<option value="${p.pageId}" data-name="${p.pageName}">${p.pageName}${igPart}</option>`;
}

async function handleAccountSwitch(opt) {
  if (!opt?.value) return;

  const ds = opt.dataset;
  const pageId = opt.value;
  const pageName = ds.name || '';
  const pageToken = ds.token || '';
  const instagramId = ds.igid || '';
  const instagramUsername = ds.iguser || '';

  localStorage.setItem('metapulse_active_account_id', pageId);
  localStorage.setItem('metapulse_active_account_name', pageName);

  showToast(`Cambiando a: ${pageName}...`, 'info');
  try {
    const switchRes = await fetch('/api/meta/select-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId, pageName, pageToken, instagramId, instagramUsername })
    });
    const switchJson = await switchRes.json();
    if (switchJson.success) {
      showToast(`¡Cuenta activa cambiada a: ${pageName}!`, 'success');
      window.updateActiveAccountBadges();
      await loadDashboardStatus(pageId);
      loadProactiveRadar(pageName);

      if (window.loadPlannerData) window.loadPlannerData(pageId);
      if (window.loadQueuePosts) window.loadQueuePosts(pageId);
      if (window.loadAnalyticsData) window.loadAnalyticsData();
      if (window.loadMediaGallery) window.loadMediaGallery();
      if (window.loadWatermarksList) window.loadWatermarksList();
      if (window.loadActiveSealPreview) window.loadActiveSealPreview();
      if (window.loadInboxData) window.loadInboxData();
      if (window.adaptComposerToActiveBrand) window.adaptComposerToActiveBrand();
      if (window.loadBrandProfiles) window.loadBrandProfiles();
    }
  } catch (e) {
    showToast('Error cambiando de cuenta: ' + e.message, 'error');
  }
}

// Muestra de inmediato la última cuenta usada (guardada en el navegador) mientras llega la lista real.
// Así el selector no queda en "Cargando cuentas..." y las pestañas ya cargan con la cuenta correcta.
function primeAccountSwitcher() {
  const select = document.getElementById('global-account-select');
  if (!select) return false;
  const id = localStorage.getItem('metapulse_active_account_id');
  const name = localStorage.getItem('metapulse_active_account_name');
  if (!id || !name) return false;
  select.innerHTML = '';
  const opt = document.createElement('option');
  opt.value = id;
  opt.dataset.name = name;
  opt.textContent = name;
  select.appendChild(opt);
  select.value = id;
  return true;
}

let accountSwitcherLoading = null;
let accountSwitcherRetries = 0;

// Cargar opciones en el Selector de Negocio Global (una sola carga a la vez)
function loadAccountSwitcher() {
  if (!accountSwitcherLoading) {
    accountSwitcherLoading = loadAccountSwitcherNow().finally(() => { accountSwitcherLoading = null; });
  }
  return accountSwitcherLoading;
}

async function loadAccountSwitcherNow() {
  const select = document.getElementById('global-account-select');
  if (!select) return;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    // Sin cuenta guardada en el navegador, usar la activa del servidor (como hacía la pestaña "Hoy")
    if (!localStorage.getItem('metapulse_active_account_id') && !AppState.config) {
      try {
        const st = await (await fetch('/api/status', { signal: ctrl.signal })).json();
        if (st.success && st.data?.config) AppState.config = st.data.config;
      } catch (_) {}
    }

    const res = await fetch('/api/meta/accounts', { signal: ctrl.signal });
    const json = await res.json();
    if (!json.success || !json.data || json.data.length === 0) {
      select.innerHTML = '<option value="">Sin cuentas conectadas</option>';
      window.updateActiveAccountBadges();
      return;
    }
    accountSwitcherRetries = 0;

    const pages = json.data;
    window._cachedMetaPages = pages;
    const savedId = localStorage.getItem('metapulse_active_account_id');
    const currentSelectedPageId = savedId || (AppState.config ? AppState.config.pageId : '');

    select.innerHTML = pages.map(p => {
      const isSelected = String(p.pageId) === String(currentSelectedPageId) ? 'selected' : '';
      const igLabel = p.instagram ? ` (IG: @${p.instagram.username || p.instagram.name})` : '';
      return `<option value="${p.pageId}" ${isSelected} data-name="${p.pageName}" data-token="${p.pageToken}" data-igid="${p.instagram ? p.instagram.id : ''}" data-iguser="${p.instagram ? (p.instagram.username || p.instagram.name) : ''}">
        ${p.pageName}${igLabel}
      </option>`;
    }).join('');

    if (currentSelectedPageId && pages.some(p => String(p.pageId) === String(currentSelectedPageId))) {
      select.value = currentSelectedPageId;
    } else if (pages.length > 0) {
      select.value = pages[0].pageId;
      localStorage.setItem('metapulse_active_account_id', pages[0].pageId);
    }

    // Poblar los selects del Modal de Reasignación
    const targetSelect = document.getElementById('reassign-target-select');
    const sourceSelect = document.getElementById('reassign-source-select');
    const pagesOptions = pages.map(formatReassignPageOption).join('');
    if (targetSelect) targetSelect.innerHTML = pagesOptions;
    if (sourceSelect) sourceSelect.innerHTML = pagesOptions;

    // Actualizar badges visuales
    window.updateActiveAccountBadges();
    if (window.adaptComposerToActiveBrand) window.adaptComposerToActiveBrand();
    if (AppState.activeTab === 'brand' && window.loadBrandProfiles) window.loadBrandProfiles();

    select.onchange = () => {
      const opt = select.options[select.selectedIndex];
      handleAccountSwitch(opt);
    };
  } catch (err) {
    console.error('Error cargando selector de cuentas:', err);
    // Si no hay ninguna cuenta precargada, no dejar "Cargando..." para siempre: avisar y reintentar solo.
    if (!select.value) {
      select.innerHTML = '<option value="">No se pudieron cargar las cuentas (reintentando...)</option>';
    }
    if (accountSwitcherRetries < 5) {
      accountSwitcherRetries++;
      setTimeout(loadAccountSwitcher, 4000 * accountSwitcherRetries);
    }
  } finally {
    clearTimeout(timer);
  }
}

// Inicialización del Tema Claro / Oscuro
function initTheme() {
  const saved = localStorage.getItem('metapulse_theme') || 'light';
  setTheme(saved);

  const btn = document.getElementById('btn-theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const isDark = document.body.classList.contains('dark-theme');
      const nextTheme = isDark ? 'light' : 'dark';
      setTheme(nextTheme);
    });
  }
}

function setTheme(theme) {
  const icon = document.getElementById('theme-toggle-icon');
  if (theme === 'dark') {
    document.body.classList.remove('light-theme');
    document.body.classList.add('dark-theme');
    if (icon) icon.textContent = '🌙';
  } else {
    document.body.classList.remove('dark-theme');
    document.body.classList.add('light-theme');
    if (icon) icon.textContent = '☀️';
  }
  localStorage.setItem('metapulse_theme', theme);
}

// Inicialización de Eventos DOM
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initClock();

  // Navigation clicks
  document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => {
      navigateToTab(item.dataset.tab);
    });
  });

  // Restaurar la última pestaña activa guardada o del hash en URL (para que F5 no vuelva a home)
  const validTabs = ['dashboard', 'composer', 'queue', 'reels', 'inbox', 'activity', 'analytics', 'brand', 'media', 'settings'];
  const hashTab = window.location.hash ? window.location.hash.replace('#', '') : null;
  const savedTab = (hashTab && validTabs.includes(hashTab))
    ? hashTab
    : (localStorage.getItem('metapulse_active_tab') || 'dashboard');

  const initialTab = validTabs.includes(savedTab) ? savedTab : 'dashboard';

  // El selector de cuenta se carga siempre al abrir la app, sin depender de la pestaña "Hoy".
  // Con la cuenta guardada precargada, las pestañas ya parten con la cuenta correcta; si es la
  // primera vez (sin cuenta guardada), se espera unos segundos a la lista real.
  const primed = primeAccountSwitcher();
  const accountsReady = loadAccountSwitcher();
  (async () => {
    if (!primed) {
      await Promise.race([accountsReady, new Promise(r => setTimeout(r, 4000))]);
    }
    navigateToTab(initialTab);
  })();

  // Escuchar cambios de hash (soporte botones atrás/adelante del navegador)
  window.addEventListener('hashchange', () => {
    const currentHash = window.location.hash ? window.location.hash.replace('#', '') : '';
    if (validTabs.includes(currentHash) && AppState.activeTab !== currentHash) {
      navigateToTab(currentHash);
    }
  });

  document.getElementById('btn-quick-create').addEventListener('click', () => {
    navigateToTab('composer');
  });

  document.getElementById('btn-goto-wizard').addEventListener('click', () => {
    navigateToTab('settings');
  });

  document.getElementById('btn-view-all-queue').addEventListener('click', () => {
    navigateToTab('queue');
  });

  document.getElementById('btn-test-connection').addEventListener('click', async () => {
    showToast('Probando conexión con Meta Graph API...', 'info');
    try {
      const res = await fetch('/api/meta/insights');
      const json = await res.json();
      if (json.success) {
        showToast('¡Conexión con Meta validada exitosamente!', 'success');
      } else {
        showToast('Error en la conexión con Meta: ' + (json.error || 'Token inválido'), 'error');
      }
    } catch (e) {
      showToast('No se pudo contactar a Meta: ' + e.message, 'error');
    }
  });

  // Polling periódico para actualizar contadores (cada 30s)
  setInterval(() => {
    if (AppState.activeTab === 'dashboard') {
      const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
      loadDashboardStatus(active?.pageId);
    }
  }, 30000);
});

window.updateQueueBadge = async function() {
  const active = typeof window.getActiveAccount === 'function' ? window.getActiveAccount() : null;
  const targetId = active?.pageId || localStorage.getItem('metapulse_active_account_id');
  try {
    const res = await fetch(targetId ? `/api/status?accountId=${encodeURIComponent(targetId)}` : '/api/status');
    const json = await res.json();
    if (json.success && json.data?.counts) {
      const badge = document.getElementById('sidebar-queue-badge');
      if (badge) badge.textContent = json.data.counts.scheduled || 0;
      const dashStat = document.getElementById('dash-stat-scheduled');
      if (dashStat) dashStat.textContent = json.data.counts.scheduled || 0;
    }
  } catch (_) {}
};
