const axios = require('axios');
const path = require('path');
const fs = require('fs');
const { getSetting, getAllSettings, setSetting, setMultipleSettings } = require('../database/db');

const API_VERSION = 'v21.0';
const GRAPH_URL = `https://graph.facebook.com/${API_VERSION}`;

function isVideoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  return /\.(mp4|mov|webm|avi|m4v|mkv)$/i.test(clean);
}

class MetaService {
  constructor() {
    this.graphUrl = GRAPH_URL;
  }

  /**
   * Obtiene la configuración actual de Meta desde la base de datos
   */
  getConfig() {
    const s = getAllSettings();
    return {
      appId: s.meta_app_id || '',
      appSecret: s.meta_app_secret || '',
      userToken: s.meta_user_token || '',
      pageId: s.meta_page_id || '',
      pageName: s.meta_page_name || '',
      pageToken: s.meta_page_token || '',
      instagramId: s.meta_instagram_id || '',
      instagramUsername: s.meta_instagram_username || '',
      expiresAt: s.meta_token_expires_at || '',
      publicUrlBase: s.public_url_base || '',
      simulationMode: s.simulation_mode === 'true'
    };
  }

  /**
   * Obtiene las credenciales específicas de una cuenta (desde caché de cuentas administradas o de settings)
   */
  getAccountCredentials(target = null) {
    const config = this.getConfig();
    if (!target) return config;

    // Si ya es un objeto de credenciales
    if (typeof target === 'object' && target !== null && (target.pageId || target.pageToken)) {
      return {
        ...config,
        pageId: target.pageId || config.pageId,
        pageName: target.pageName || config.pageName,
        pageToken: target.pageToken || config.pageToken,
        instagramId: target.instagramId || (target.instagram ? target.instagram.id : config.instagramId),
        instagramUsername: target.instagramUsername || (target.instagram ? (target.instagram.username || target.instagram.name) : config.instagramUsername)
      };
    }

    const accountIdStr = String(target).trim();
    const accountLower = accountIdStr.toLowerCase();

    // Si coincide con la cuenta actualmente activa en settings
    if (
      String(config.pageId) === accountIdStr || 
      String(config.instagramId) === accountIdStr ||
      (config.instagramUsername && config.instagramUsername.toLowerCase() === accountLower) ||
      (config.pageName && config.pageName.toLowerCase() === accountLower)
    ) {
      return config;
    }

    // Buscar en cuentas administradas cacheadas
    try {
      const cachedStr = getSetting('cached_managed_accounts');
      if (cachedStr) {
        const accounts = JSON.parse(cachedStr);
        const acc = accounts.find(a => 
          String(a.pageId) === accountIdStr || 
          (a.instagram && String(a.instagram.id) === accountIdStr) ||
          (a.instagram && (a.instagram.username || '').toLowerCase() === accountLower) ||
          ((a.pageName || '').toLowerCase() === accountLower)
        );
        if (acc) {
          return {
            ...config,
            pageId: acc.pageId,
            pageName: acc.pageName || '',
            pageToken: acc.pageToken || config.pageToken,
            instagramId: acc.instagram ? acc.instagram.id : '',
            instagramUsername: acc.instagram ? (acc.instagram.username || acc.instagram.name || '') : ''
          };
        }
      }
    } catch (_) {}

    return config;
  }

  /**
   * Resuelve todos los identificadores (Multi-ID) asociados a un perfil o cuenta.
   * Retorna { ids: string[], names: string[], account: object|null, isAll: boolean }
   */
  getAccountMultiIdentifiers(target) {
    if (!target || target === 'all') {
      return { ids: [], names: [], account: null, isAll: true };
    }

    const ids = new Set();
    const names = new Set();
    const targetStr = String(target).trim();
    const targetLower = targetStr.toLowerCase();

    // Siempre incluir el ID buscado tal cual
    ids.add(targetStr);

    let matchedAccount = null;

    // 1. Buscar en caché de cuentas administradas
    try {
      const cachedStr = getSetting('cached_managed_accounts');
      if (cachedStr) {
        const accounts = JSON.parse(cachedStr);
        for (const a of accounts) {
          const pId = a.pageId ? String(a.pageId).trim() : '';
          const igId = a.instagram?.id ? String(a.instagram.id).trim() : '';
          const igUser = a.instagram?.username ? String(a.instagram.username).trim() : '';
          const pName = a.pageName ? String(a.pageName).trim() : '';

          const isMatch = (pId && pId === targetStr) ||
                          (igId && igId === targetStr) ||
                          (igUser && igUser.toLowerCase() === targetLower) ||
                          (pName && pName.toLowerCase() === targetLower);

          if (isMatch) {
            matchedAccount = a;
            if (pId) ids.add(pId);
            if (igId) ids.add(igId);
            if (igUser) ids.add(igUser);
            if (pName) names.add(pName);
          }
        }
      }
    } catch (err) {
      console.warn('[getAccountMultiIdentifiers] Error leyendo caché:', err.message);
    }

    // 2. Buscar en la configuración activa de settings
    try {
      const s = this.getConfig();
      const sPageId = s.pageId ? String(s.pageId).trim() : '';
      const sIgId = s.instagramId ? String(s.instagramId).trim() : '';
      const sIgUser = s.instagramUsername ? String(s.instagramUsername).trim() : '';
      const sPageName = s.pageName ? String(s.pageName).trim() : '';

      const isMatchSettings = (sPageId && sPageId === targetStr) ||
                              (sIgId && sIgId === targetStr) ||
                              (sIgUser && sIgUser.toLowerCase() === targetLower) ||
                              (sPageName && sPageName.toLowerCase() === targetLower);

      if (isMatchSettings) {
        if (!matchedAccount) {
          matchedAccount = {
            pageId: s.pageId,
            pageName: s.pageName,
            pageToken: s.pageToken,
            instagram: { id: s.instagramId, username: s.instagramUsername }
          };
        }
        if (sPageId) ids.add(sPageId);
        if (sIgId) ids.add(sIgId);
        if (sIgUser) ids.add(sIgUser);
        if (sPageName) names.add(sPageName);
      }
    } catch (err) {
      console.warn('[getAccountMultiIdentifiers] Error revisando settings:', err.message);
    }

    return {
      ids: Array.from(ids),
      names: Array.from(names),
      account: matchedAccount,
      isAll: false
    };
  }

  /**
   * Construye la cláusula WHERE SQL y parámetros para aislar publicaciones multi-id
   */
  buildAccountFilterSql(target, tablePrefix = '') {
    if (!target || target === 'all') {
      return { clause: '1=1', params: [] };
    }

    const { ids, names } = this.getAccountMultiIdentifiers(target);
    const conds = [];
    const params = [];
    const colAccount = tablePrefix ? `${tablePrefix}.account_id` : 'account_id';
    const colName = tablePrefix ? `${tablePrefix}.account_name` : 'account_name';

    if (ids.length > 0) {
      conds.push(`${colAccount} IN (${ids.map(() => '?').join(', ')})`);
      params.push(...ids);
    }
    if (names.length > 0) {
      conds.push(`${colName} IN (${names.map(() => '?').join(', ')})`);
      params.push(...names);
    }

    if (conds.length > 0) {
      return { clause: `(${conds.join(' OR ')})`, params };
    }

    return { clause: `${colAccount} = ?`, params: [String(target)] };
  }

  /**
   * Convierte un User Access Token de corta duración en uno de larga duración (60 días)
   */
  async exchangeForLongLivedUserToken(shortToken, customAppId, customAppSecret) {
    const config = this.getConfig();
    const appId = customAppId || config.appId;
    const appSecret = customAppSecret || config.appSecret;

    if (!appId || !appSecret) {
      throw new Error('Faltan Meta APP_ID y APP_SECRET para intercambiar el token.');
    }

    if (!shortToken) {
      throw new Error('Debes proporcionar un token de usuario.');
    }

    const response = await axios.get(`${this.graphUrl}/oauth/access_token`, {
      params: {
        grant_type: 'fb_exchange_token',
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortToken
      }
    });

    const data = response.data;
    const longLivedToken = data.access_token;
    const expiresInSeconds = data.expires_in || 5184000; // ~60 días
    const expiresDate = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    return {
      accessToken: longLivedToken,
      expiresIn: expiresInSeconds,
      expiresAt: expiresDate
    };
  }

  /**
   * Obtiene las Páginas de Facebook administradas por el usuario y sus cuentas de Instagram vinculadas
   */
  async getManagedPages(userToken, includeHidden = false) {
    const token = userToken || this.getConfig().userToken;
    if (!token) {
      throw new Error('No hay User Access Token configurado.');
    }

    const response = await axios.get(`${this.graphUrl}/me/accounts`, {
      params: {
        access_token: token,
        fields: 'id,name,access_token,category,tasks,instagram_business_account{id,username,name,profile_picture_url}'
      }
    });

    const pages = response.data.data || [];
    let hiddenIds = [];
    try {
      const hiddenStr = getSetting('hidden_account_ids');
      if (hiddenStr) {
        hiddenIds = JSON.parse(hiddenStr);
      }
    } catch (parseErr) {
      // Ignoramos errores de JSON corrupto y restablecemos la lista vacía de cuentas ocultas
      console.warn('Advertencia: No se pudo parsear hidden_account_ids:', parseErr.message);
      hiddenIds = [];
    }

    const mapped = pages.map(p => ({
      pageId: p.id,
      pageName: p.name,
      pageToken: p.access_token,
      category: p.category,
      isHidden: hiddenIds.includes(String(p.id)),
      instagram: p.instagram_business_account ? {
        id: p.instagram_business_account.id,
        username: p.instagram_business_account.username || '',
        name: p.instagram_business_account.name || '',
        profilePictureUrl: p.instagram_business_account.profile_picture_url || ''
      } : null
    }));

    if (includeHidden) {
      return mapped;
    }

    return mapped.filter(p => !p.isHidden);
  }

  /**
   * Valida e inspecciona un token de Meta (permisos, expiración, app asociada)
   */
  async inspectToken(inputToken, customAppId, customAppSecret) {
    const config = this.getConfig();
    const appId = customAppId || config.appId;
    const appSecret = customAppSecret || config.appSecret;

    if (!appId || !appSecret) {
      throw new Error('Se requiere APP_ID y APP_SECRET para validar el token.');
    }

    const appToken = `${appId}|${appSecret}`;
    const response = await axios.get(`${this.graphUrl}/debug_token`, {
      params: {
        input_token: inputToken,
        access_token: appToken
      }
    });

    const d = response.data.data;
    return {
      isValid: d.is_valid,
      appId: d.app_id,
      type: d.type,
      application: d.application,
      expiresAt: d.expires_at ? new Date(d.expires_at * 1000).toISOString() : 'Never / Permanent',
      scopes: d.scopes || [],
      userId: d.user_id
    };
  }

  /**
   * Resuelve la URL pública para subir imágenes a Meta
   * Si la imagen está en localhost, la aloja automáticamente en un CDN público para que Meta la descargue
   */
  async resolveMediaUrl(mediaUrl) {
    if (!mediaUrl) return '';
    if ((mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://')) && !mediaUrl.includes('localhost') && !mediaUrl.includes('127.0.0.1')) {
      return mediaUrl;
    }

    const config = this.getConfig();
    if (config.publicUrlBase && !config.publicUrlBase.includes('localhost')) {
      const base = config.publicUrlBase.endsWith('/') ? config.publicUrlBase.slice(0, -1) : config.publicUrlBase;
      const cleanPath = mediaUrl.startsWith('/') ? mediaUrl : `/${mediaUrl}`;
      return `${base}${cleanPath}`;
    }

    // Subida automática a CDN público puente para que los servidores de Meta puedan descargar la imagen desde localhost
    try {
      let localFilePath = mediaUrl;
      if (mediaUrl.startsWith('http')) {
        const parsed = new URL(mediaUrl);
        localFilePath = parsed.pathname;
      }
      const fullPath = path.join(__dirname, '../../', localFilePath.replace(/^\/+/, ''));
      if (fs.existsSync(fullPath)) {
        const fileBuffer = fs.readFileSync(fullPath);
        const fileName = path.basename(fullPath);
        const form = new FormData();
        form.append('source', new Blob([fileBuffer], { type: 'image/jpeg' }), fileName);
        form.append('action', 'upload');
        form.append('key', '6d207e02198a847aa98d0a2a901485a5');

        const uploadRes = await axios.post('https://freeimage.host/api/1/upload', form, { timeout: 15000 });
        if (uploadRes.data?.image?.url) {
          console.log(`🌐 Imagen local convertida a URL pública para Meta: ${uploadRes.data.image.url}`);
          return uploadRes.data.image.url;
        }
      }
    } catch (bridgeErr) {
      console.warn('⚠️ No se pudo subir imagen al CDN puente:', bridgeErr.message);
    }

    return mediaUrl;
  }

  /**
   * Publica en la Página de Facebook
   */
  async publishToFacebook({ message, mediaUrls = [], postType = 'feed', customPageId, customPageToken }) {
    const config = this.getConfig();
    const pageId = customPageId || config.pageId;
    const pageToken = customPageToken || config.pageToken;

    if (config.simulationMode || !pageToken || !pageId) {
      if (config.simulationMode) {
        return {
          success: true,
          simulated: true,
          platform: 'facebook',
          postId: `sim_fb_${Date.now()}`,
          message: 'Publicado exitosamente en modo simulación (Facebook)'
        };
      }
      throw new Error('Facebook no está configurado (falta PAGE_ID o PAGE_TOKEN).');
    }
    const resolvedMedia = (await Promise.all(mediaUrls.map(url => this.resolveMediaUrl(url)))).filter(Boolean);

    // Caso 1: Solo texto
    if (resolvedMedia.length === 0) {
      const res = await axios.post(`${this.graphUrl}/${pageId}/feed`, null, {
        params: {
          message: message,
          access_token: pageToken
        }
      });
      return {
        success: true,
        platform: 'facebook',
        postId: res.data.id,
        url: `https://facebook.com/${res.data.id}`
      };
    }

    // Caso Historias (Facebook Stories 9:16 para Páginas)
    if (postType === 'story' && resolvedMedia.length >= 1) {
      const isVideo = isVideoUrl(resolvedMedia[0]);
      if (isVideo) {
        // Video Story
        const uploadRes = await axios.post(`${this.graphUrl}/${pageId}/videos`, null, {
          params: {
            file_url: resolvedMedia[0],
            published: false,
            access_token: pageToken
          }
        });
        const videoId = uploadRes.data.id;
        const storyRes = await axios.post(`${this.graphUrl}/${pageId}/video_stories`, null, {
          params: {
            video_id: videoId,
            access_token: pageToken
          }
        });
        return {
          success: true,
          platform: 'facebook',
          postType: 'story',
          postId: storyRes.data.post_id || storyRes.data.id || videoId,
          url: `https://facebook.com/${pageId}`
        };
      } else {
        // Photo Story
        const uploadRes = await axios.post(`${this.graphUrl}/${pageId}/photos`, null, {
          params: {
            url: resolvedMedia[0],
            published: false,
            access_token: pageToken
          }
        });
        const photoId = uploadRes.data.id;
        const storyRes = await axios.post(`${this.graphUrl}/${pageId}/photo_stories`, null, {
          params: {
            photo_id: photoId,
            access_token: pageToken
          }
        });
        return {
          success: true,
          platform: 'facebook',
          postType: 'story',
          postId: storyRes.data.post_id || storyRes.data.id || photoId,
          url: `https://facebook.com/${pageId}`
        };
      }
    }

    // Caso 2A: Una sola imagen (Publicación directa en el Feed / Muro de la Página)
    if (resolvedMedia.length === 1 && postType !== 'reel' && postType !== 'story' && !isVideoUrl(resolvedMedia[0])) {
      try {
        const res = await axios.post(`${this.graphUrl}/${pageId}/photos`, null, {
          params: {
            url: resolvedMedia[0],
            caption: message || '',
            published: true,
            access_token: pageToken
          }
        });
        const publishedId = res.data.post_id || res.data.id;
        return {
          success: true,
          platform: 'facebook',
          postType: 'feed',
          postId: publishedId,
          url: `https://facebook.com/${publishedId}`
        };
      } catch (singleErr) {
        console.warn('⚠️ Error en publicación directa /photos de Facebook:', singleErr.response?.data?.error?.message || singleErr.message);
        throw singleErr;
      }
    }

    // Caso 2B: Múltiples imágenes (Álbum / Carrusel en el Feed de la Página)
    if (resolvedMedia.length > 1 && postType !== 'reel' && postType !== 'story' && !isVideoUrl(resolvedMedia[0])) {
      try {
        const uploadedMediaIds = [];
        for (const imgUrl of resolvedMedia) {
          const uploadRes = await axios.post(`${this.graphUrl}/${pageId}/photos`, null, {
            params: {
              url: imgUrl,
              published: false,
              access_token: pageToken
            }
          });
          if (uploadRes.data?.id) {
            uploadedMediaIds.push({ media_fbid: uploadRes.data.id });
          }
        }

        if (uploadedMediaIds.length > 0) {
          const postData = new URLSearchParams();
          postData.append('message', message || '');
          postData.append('access_token', pageToken);
          uploadedMediaIds.forEach((item, index) => {
            postData.append(`attached_media[${index}]`, JSON.stringify(item));
          });

          const feedRes = await axios.post(`${this.graphUrl}/${pageId}/feed`, postData);

          return {
            success: true,
            platform: 'facebook',
            postType: 'feed',
            postId: feedRes.data.id,
            url: `https://facebook.com/${feedRes.data.id}`
          };
        }
      } catch (feedErr) {
        console.warn('⚠️ Fallback al método directo /photos en Facebook:', feedErr.response?.data?.error?.message || feedErr.message);
        const res = await axios.post(`${this.graphUrl}/${pageId}/photos`, null, {
          params: {
            url: resolvedMedia[0],
            caption: message || '',
            published: true,
            access_token: pageToken
          }
        });
        const publishedId = res.data.post_id || res.data.id;
        return {
          success: true,
          platform: 'facebook',
          postType: 'feed',
          postId: publishedId,
          url: `https://facebook.com/${publishedId}`
        };
      }
    }

    // Caso 4: Video o Reel en Facebook
    if (postType === 'reel' || isVideoUrl(resolvedMedia[0])) {
      const res = await axios.post(`${this.graphUrl}/${pageId}/videos`, null, {
        params: {
          file_url: resolvedMedia[0],
          description: message || '',
          published: true,
          access_token: pageToken
        }
      });
      return {
        success: true,
        platform: 'facebook',
        postType: postType === 'reel' ? 'reel' : 'feed_video',
        postId: res.data.id,
        url: `https://facebook.com/${res.data.id}`
      };
    }

    throw new Error('Tipo de publicación de Facebook no soportado.');
  }

  /**
   * Espera a que un contenedor multimedia de Instagram termine de procesarse
   */
  async waitForInstagramContainer(containerId, igToken, maxAttempts = 30, intervalMs = 2500) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let statusCode = null;
      let statusDetail = null;

      try {
        const statusRes = await axios.get(`${this.graphUrl}/${containerId}`, {
          params: {
            fields: 'status_code,status',
            access_token: igToken
          },
          timeout: 10000
        });

        statusCode = statusRes.data.status_code;
        statusDetail = statusRes.data.status;

        console.log(`[MetaService] ⏳ Verificando contenedor IG ${containerId}: estado "${statusCode || 'DESCONOCIDO'}" (intento ${attempt + 1}/${maxAttempts})`);

        if (statusCode === 'FINISHED') {
          console.log(`[MetaService] ✅ Contenedor IG ${containerId} listo para publicar (FINISHED).`);
          return true;
        }

        if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
          throw new Error(`Error procesando media en Instagram: ${statusDetail || statusCode}`);
        }
      } catch (err) {
        if (err.message && err.message.includes('Error procesando media en Instagram')) {
          throw err;
        }
        console.warn(`[MetaService] Advertencia temporal consultando contenedor IG ${containerId}:`, err.message);
      }

      await new Promise(r => setTimeout(r, intervalMs));
    }

    // Si terminó el bucle y el contenedor sigue sin estar FINISHED, no intentar publicar a ciegas
    // porque la Graph API de Meta lanzará inmediatamente "Media ID is not available"
    throw new Error('El video aún se encuentra en procesamiento en los servidores de Instagram (IN_PROGRESS). Meta no ha finalizado la transcodificación. Puedes pulsar "Publicar Ahora" o "Reintentar" en 1 o 2 minutos para completar la entrega.');
  }

  async createStoryContainer(igUserId, token, mediaUrl) {
    const isVideo = isVideoUrl(mediaUrl);
    const containerParams = {
      media_type: 'STORIES',
      access_token: token
    };
    if (isVideo) {
      containerParams.video_url = mediaUrl;
    } else {
      containerParams.image_url = mediaUrl;
    }

    const containerRes = await axios.post(`${this.graphUrl}/${igUserId}/media`, null, {
      params: containerParams
    });
    const creationId = containerRes.data.id;
    // Videos/historias necesitan más tiempo de procesamiento que imágenes
    await this.waitForInstagramContainer(creationId, token, isVideo ? 60 : 15, isVideo ? 3000 : 2000);
    return creationId;
  }

  async createReelContainer(igUserId, token, videoUrl, message) {
    const containerRes = await axios.post(`${this.graphUrl}/${igUserId}/media`, null, {
      params: {
        media_type: 'REELS',
        video_url: videoUrl,
        caption: message,
        share_to_feed: true,
        access_token: token
      }
    });
    const creationId = containerRes.data.id;
    // Los Reels en Meta toman típicamente entre 45s y 180s en descargarse y transcodificarse (60 intentos x 3s = 180s)
    await this.waitForInstagramContainer(creationId, token, 60, 3000);
    return creationId;
  }

  async createCarouselContainer(igUserId, token, resolvedMedia, message) {
    const itemContainerIds = [];

    for (const mediaUrl of resolvedMedia) {
      const isVideo = isVideoUrl(mediaUrl);
      const itemParams = {
        is_carousel_item: true,
        access_token: token
      };
      if (isVideo) {
        itemParams.media_type = 'VIDEO';
        itemParams.video_url = mediaUrl;
      } else {
        itemParams.image_url = mediaUrl;
      }

      const itemRes = await axios.post(`${this.graphUrl}/${igUserId}/media`, null, {
        params: itemParams
      });
      const itemId = itemRes.data.id;
      // Cada hijo (imagen o video) debe estar FINISHED antes de armar el carrusel
      await this.waitForInstagramContainer(itemId, token, isVideo ? 60 : 20, isVideo ? 3000 : 2000);
      itemContainerIds.push(itemId);
    }

    const carouselRes = await axios.post(`${this.graphUrl}/${igUserId}/media`, null, {
      params: {
        media_type: 'CAROUSEL',
        children: itemContainerIds.join(','),
        caption: message,
        access_token: token
      }
    });
    const carouselId = carouselRes.data.id;
    // El contenedor padre también se procesa: publicarlo antes de FINISHED da "Media ID is not available"
    await this.waitForInstagramContainer(carouselId, token, 40, 3000);
    return carouselId;
  }

  /**
   * media_publish con reintentos: Meta a veces responde "Media ID is not available"
   * (código 9007 / subcódigo 2207027) cuando el contenedor aún no está listo, aunque
   * el estado ya diga FINISHED. Se espera un poco y se reintenta.
   */
  async publishInstagramContainer(igUserId, token, creationId, maxAttempts = 8, intervalMs = 5000) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await axios.post(`${this.graphUrl}/${igUserId}/media_publish`, null, {
          params: { creation_id: creationId, access_token: token }
        });
      } catch (err) {
        lastErr = err;
        const e = err.response && err.response.data && err.response.data.error;
        const notReady = e && (e.code === 9007 || e.error_subcode === 2207027 || /Media ID is not available/i.test(e.message || ''));
        if (!notReady || attempt === maxAttempts) throw err;
        console.warn(`[MetaService] media_publish: contenedor ${creationId} aún no disponible (intento ${attempt}/${maxAttempts}); reintentando en ${intervalMs / 1000}s...`);
        await new Promise(r => setTimeout(r, intervalMs));
      }
    }
    throw lastErr;
  }

  async createSingleFeedContainer(igUserId, token, mediaUrl, message) {
    const isVideo = isVideoUrl(mediaUrl);
    const containerParams = {
      caption: message,
      access_token: token
    };

    if (isVideo) {
      containerParams.media_type = 'REELS';
      containerParams.video_url = mediaUrl;
    } else {
      containerParams.image_url = mediaUrl;
    }

    const containerRes = await axios.post(`${this.graphUrl}/${igUserId}/media`, null, {
      params: containerParams
    });
    const creationId = containerRes.data.id;
    await this.waitForInstagramContainer(creationId, token, isVideo ? 60 : 15, isVideo ? 3000 : 2000);
    return creationId;
  }

  /**
   * Publica en Instagram Business (Feed, Story, Reel, Carousel)
   */
  async publishToInstagram({ message, mediaUrls = [], postType = 'feed', customInstagramId, customPageToken }) {
    const config = this.getConfig();
    const igUserId = customInstagramId || config.instagramId;
    const token = customPageToken || config.pageToken;

    if (config.simulationMode || !igUserId || !token) {
      if (config.simulationMode) {
        return {
          success: true,
          simulated: true,
          platform: 'instagram',
          postId: `sim_ig_${Date.now()}`,
          message: 'Publicado exitosamente en modo simulación (Instagram)'
        };
      }
      throw new Error('Instagram no está configurado (falta INSTAGRAM_ACCOUNT_ID o PAGE_TOKEN).');
    }
    const resolvedMedia = (await Promise.all(mediaUrls.map(url => this.resolveMediaUrl(url)))).filter(Boolean);

    if (resolvedMedia.length === 0) {
      throw new Error('Instagram requiere obligatoriamente al menos una imagen o video para publicar.');
    }

    let creationId = null;

    if (postType === 'story') {
      creationId = await this.createStoryContainer(igUserId, token, resolvedMedia[0]);
    } else if (postType === 'reel') {
      creationId = await this.createReelContainer(igUserId, token, resolvedMedia[0], message);
    } else if (resolvedMedia.length > 1 || postType === 'carousel') {
      creationId = await this.createCarouselContainer(igUserId, token, resolvedMedia, message);
    } else {
      creationId = await this.createSingleFeedContainer(igUserId, token, resolvedMedia[0], message);
    }

    // Publicar el contenedor en Instagram
    const publishRes = await this.publishInstagramContainer(igUserId, token, creationId);

    return {
      success: true,
      platform: 'instagram',
      postId: publishRes.data.id,
      creationId: creationId
    };
  }

  /**
   * Obtiene estadísticas e insights de Facebook e Instagram
   */
  async getInsights() {
    const config = this.getConfig();

    if (config.simulationMode || !config.pageToken) {
      return this.getMockInsights();
    }

    const results = {
      facebook: null,
      instagram: null,
      updatedAt: new Date().toISOString()
    };

    // Insights Facebook Page
    if (config.pageId && config.pageToken) {
      try {
        const fbRes = await axios.get(`${this.graphUrl}/${config.pageId}/insights`, {
          params: {
            metric: 'page_impressions_unique,page_engaged_users,page_post_engagements',
            period: 'day',
            access_token: config.pageToken
          }
        });
        results.facebook = fbRes.data.data || [];
      } catch (err) {
        results.facebookError = err.response ? err.response.data.error.message : err.message;
      }
    }

    // Insights Instagram
    if (config.instagramId && config.pageToken) {
      try {
        const igRes = await axios.get(`${this.graphUrl}/${config.instagramId}/insights`, {
          params: {
            metric: 'impressions,reach,profile_views',
            period: 'day',
            metric_type: 'total_value',
            access_token: config.pageToken
          }
        });
        results.instagram = igRes.data.data || [];
      } catch (err) {
        results.instagramError = err.response ? err.response.data.error.message : err.message;
      }
    }

    return results;
  }

  /**
   * Guarda o actualiza las métricas reales de publicaciones en la tabla post_metrics
   */
  upsertPostMetrics(posts, { accountId, accountName } = {}) {
    if (!Array.isArray(posts) || posts.length === 0) return 0;
    try {
      const { db } = require('../database/db');
      const stmt = db.prepare(`
        INSERT INTO post_metrics (
          meta_media_id, account_id, account_name, caption, media_type, permalink, posted_at, likes, comments, score
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        ON CONFLICT(meta_media_id) DO UPDATE SET
          likes = excluded.likes,
          comments = excluded.comments,
          score = excluded.score,
          caption = excluded.caption,
          account_id = excluded.account_id,
          account_name = excluded.account_name,
          fetched_at = CURRENT_TIMESTAMP
      `);

      let saved = 0;
      for (const p of posts) {
        if (!p || !p.id) continue;
        const likes = p.like_count || 0;
        const comments = p.comments_count || 0;
        const score = likes + comments * 3;
        const postedAt = p.timestamp || null;

        stmt.run(
          p.id,
          accountId || null,
          accountName || null,
          p.caption || null,
          p.media_type || null,
          p.permalink || null,
          postedAt,
          likes,
          comments,
          score
        );
        saved++;
      }
      return saved;
    } catch (err) {
      console.warn('[MetaService] Advertencia al guardar métricas de publicaciones:', err.message);
      return 0;
    }
  }

  /**
   * Calcula las mejores ventanas horarias basadas en métricas reales de publicaciones
   */
  computeBestWindows(scoredPosts) {
    const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const validPosts = (scoredPosts || []).filter(p => p && p.timestamp && !isNaN(new Date(p.timestamp).getTime()));

    if (validPosts.length < 6) {
      return { source: 'general', windows: [] };
    }

    const blocks = {};
    for (const p of validPosts) {
      const d = new Date(p.timestamp);
      const day = dayNames[d.getDay()];
      const hour = d.getHours();
      const blockStart = Math.floor(hour / 2) * 2;
      const key = `${day}_${blockStart}`;

      if (!blocks[key]) {
        blocks[key] = {
          day,
          blockStart,
          scores: []
        };
      }
      blocks[key].scores.push(Number(p.score) || 0);
    }

    const eligible = [];
    for (const b of Object.values(blocks)) {
      if (b.scores.length >= 2) {
        const n = b.scores.length;
        const sum = b.scores.reduce((acc, s) => acc + s, 0);
        const avg = Math.round(sum / n);
        const startStr = String(b.blockStart).padStart(2, '0');
        const endStr = String(b.blockStart + 2).padStart(2, '0');
        const timeWindow = `${startStr}:00 - ${endStr}:00 hrs`;
        eligible.push({
          day: b.day,
          timeWindow,
          avg,
          n,
          reason: `Promedio de ${avg} interacciones en ${n} publicaciones tuyas.`
        });
      }
    }

    if (eligible.length === 0) {
      return { source: 'general', windows: [] };
    }

    eligible.sort((a, b) => b.avg - a.avg);
    const topWindows = eligible.slice(0, 3).map(({ day, timeWindow, reason }) => ({
      day,
      timeWindow,
      reason
    }));

    return { source: 'datos', windows: topWindows };
  }

  /**
   * Calcula analíticas avanzadas: Top Post, rendimiento por formatos, mejores horas y resumen
   */
  async calculateAccountAnalytics() {
    const config = this.getConfig();
    const isCampina = (config.pageName || '').toLowerCase().includes('campiña') || (config.pageName || '').toLowerCase().includes('cabaña');

    let posts = await this.getLiveInstagramPosts(25);
    let metricsSource = 'live';

    // Fallback a base de datos si no hay posts en vivo
    if (!posts || posts.length === 0) {
      metricsSource = 'local_sin_metricas';
      const { db } = require('../database/db');
      const dbPosts = db.prepare(`
        SELECT id, title, content as caption, post_type, media_urls, scheduled_at as timestamp,
               COALESCE(retry_count, 0) as dummy_metric
        FROM posts
        WHERE account_id = ? AND status = 'published'
        ORDER BY published_at DESC LIMIT 25
      `).all(config.pageId);

      posts = dbPosts.map((p, idx) => ({
        id: p.id,
        caption: p.caption,
        media_type: p.post_type === 'reel' ? 'VIDEO' : 'IMAGE',
        media_url: JSON.parse(p.media_urls || '[]')[0] || '',
        like_count: 0,
        comments_count: 0,
        timestamp: p.timestamp
      }));
    } else {
      this.upsertPostMetrics(posts, { accountId: config.pageId, accountName: config.pageName });
    }

    const totalPostsAnalyzed = posts.length;
    let totalLikes = 0;
    let totalComments = 0;

    const formatStats = {
      video: { count: 0, likes: 0, comments: 0, avgLikes: 0 },
      image: { count: 0, likes: 0, comments: 0, avgLikes: 0 },
      carousel: { count: 0, likes: 0, comments: 0, avgLikes: 0 }
    };

    const hourlyActivity = Array(24).fill(0);
    const dailyActivity = { 'Lun': 0, 'Mar': 0, 'Mié': 0, 'Jue': 0, 'Vie': 0, 'Sáb': 0, 'Dom': 0 };
    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

    const scoredPosts = posts.map(p => {
      const likes = p.like_count || 0;
      const comments = p.comments_count || 0;
      const score = likes + comments * 3;
      totalLikes += likes;
      totalComments += comments;

      const type = (p.media_type || '').toUpperCase();
      if (type === 'VIDEO') {
        formatStats.video.count++;
        formatStats.video.likes += likes;
        formatStats.video.comments += comments;
      } else if (type === 'CAROUSEL_ALBUM') {
        formatStats.carousel.count++;
        formatStats.carousel.likes += likes;
        formatStats.carousel.comments += comments;
      } else {
        formatStats.image.count++;
        formatStats.image.likes += likes;
        formatStats.image.comments += comments;
      }

      if (p.timestamp) {
        const d = new Date(p.timestamp);
        const hour = d.getHours();
        const day = dayNames[d.getDay()];
        hourlyActivity[hour] += score;
        if (dailyActivity[day] !== undefined) {
          dailyActivity[day] += score;
        }
      }

      const firstLine = (p.caption || '').split('\n')[0].slice(0, 70);
      const title = firstLine.replace(/[^\w\s\u00C0-\u017F!¿?]/g, '').trim() || 'Publicación destacada';

      return {
        id: p.id,
        title: title,
        caption: p.caption || '',
        mediaType: p.media_type || 'IMAGE',
        mediaUrl: p.media_url || p.thumbnail_url || '',
        permalink: p.permalink || '',
        timestamp: p.timestamp,
        likes,
        comments,
        score
      };
    });

    for (const key of Object.keys(formatStats)) {
      const f = formatStats[key];
      f.avgLikes = f.count > 0 ? Number((f.likes / f.count).toFixed(1)) : 0;
      f.avgComments = f.count > 0 ? Number((f.comments / f.count).toFixed(1)) : 0;
    }

    scoredPosts.sort((a, b) => b.score - a.score);
    const topPost = scoredPosts[0] || null;
    const runnerUps = scoredPosts.slice(1, 4);

    const avgLikes = totalPostsAnalyzed > 0 ? Number((totalLikes / totalPostsAnalyzed).toFixed(1)) : 0;
    const avgComments = totalPostsAnalyzed > 0 ? Number((totalComments / totalPostsAnalyzed).toFixed(1)) : 0;

    let winnerFormat = totalPostsAnalyzed === 0 ? 'En espera de publicaciones para medir tracción' : 'Fotos / Feed (Rendimiento visual constante)';
    if (totalPostsAnalyzed > 0) {
      if (formatStats.video.avgLikes >= formatStats.image.avgLikes && formatStats.video.avgLikes >= formatStats.carousel.avgLikes) {
        winnerFormat = 'Reels / Video (Mayor retención y alcance viral)';
      } else if (formatStats.carousel.avgLikes >= formatStats.image.avgLikes) {
        winnerFormat = 'Carruseles (Mayor tiempo de lectura y guardados)';
      }
    }

    const lowerPageName = (config.pageName || '').toLowerCase();
    const isKmarket = lowerPageName.includes('kmarket');

    const computed = metricsSource === 'live' ? this.computeBestWindows(scoredPosts) : { source: 'general', windows: [] };
    let bestWindows;
    if (computed.source === 'datos') {
      bestWindows = computed.windows;
    } else {
      let heuristicWindows;
      if (isCampina) {
        heuristicWindows = [
          {
            day: 'Miércoles',
            timeWindow: '19:30 - 21:00 hrs',
            score: '98%',
            tag: '🔥 Momento Dorado',
            reason: 'Pico de búsqueda de desconexión y planificación de fin de semana.'
          },
          {
            day: 'Sábado',
            timeWindow: '11:00 - 13:00 hrs',
            score: '92%',
            tag: '🌿 Alto Alcance',
            reason: 'Tiempo libre matutino y visualización relajada en el hogar.'
          },
          {
            day: 'Domingo',
            timeWindow: '18:00 - 20:30 hrs',
            score: '88%',
            tag: '📅 Planificación',
            reason: 'Anticipación de feriados, vacaciones y cotizaciones por WhatsApp.'
          }
        ];
      } else if (isKmarket) {
        heuristicWindows = [
          {
            day: 'Miércoles',
            timeWindow: '18:30 - 20:30 hrs',
            score: '96%',
            tag: '🍜 Pico de Antojo',
            reason: 'Búsqueda de snacks reconfortantes, golosinas y ramen a media semana.'
          },
          {
            day: 'Sábado',
            timeWindow: '11:30 - 14:00 hrs',
            score: '95%',
            tag: '🧃 Fin de Semana & Playa',
            reason: 'Paseo en Espacio Algarrobo: helados Samanco, bebidas frías y snacks coreanos.'
          },
          {
            day: 'Sábado',
            timeWindow: '19:00 - 21:30 hrs',
            score: '90%',
            tag: '🍦 Antojo Nocturno',
            reason: 'Piqueo de helados coreanos, postres y snacks para ver series.'
          }
        ];
      } else {
        heuristicWindows = [
          {
            day: 'Miércoles',
            timeWindow: '19:00 - 20:30 hrs',
            score: '95%',
            tag: '⚡ Mayor Actividad',
            reason: 'Franja vespertina óptima para interacción y visualización de historias y feed.'
          },
          {
            day: 'Sábado',
            timeWindow: '11:00 - 13:30 hrs',
            score: '93%',
            tag: '📱 Alcance Fin de Semana',
            reason: 'Pico de navegación móvil relajada durante la mañana del fin de semana.'
          },
          {
            day: 'Domingo',
            timeWindow: '19:30 - 21:30 hrs',
            score: '89%',
            tag: '🌙 Conexión Nocturna',
            reason: 'Pico de revisión de redes antes de comenzar la semana.'
          }
        ];
      }
      bestWindows = heuristicWindows.map(w => ({
        ...w,
        score: null,
        reason: `${w.reason} (Sugerencia general: aún no hay suficientes datos de tu cuenta.)`
      }));
    }

    return {
      accountName: config.pageName || 'Cuenta Activa',
      metricsSource,
      bestWindowsSource: computed.source === 'datos' ? 'datos' : 'general',
      totalPostsAnalyzed,
      totalLikes,
      totalComments,
      avgLikes,
      avgComments,
      topPost,
      runnerUps,
      formatBreakdown: {
        winner: winnerFormat,
        video: formatStats.video,
        image: formatStats.image,
        carousel: formatStats.carousel
      },
      bestWindows,
      dailyActivity,
      hourlyActivity
    };
  }

  /**
   * Genera métricas sintéticas detalladas para modo de demostración/sandbox
   */
  getMockInsights() {
    const days = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    return {
      simulated: true,
      updatedAt: new Date().toISOString(),
      facebook: {
        pageLikes: 14820,
        pageFollowers: 16540,
        weeklyReach: 48920,
        engagementRate: '4.8%',
        chartData: days.map((d, idx) => ({
          day: d,
          reach: 4000 + ((idx * 650) % 5000),
          engagement: 300 + ((idx * 75) % 600)
        }))
      },
      instagram: {
        followers: 24310,
        following: 420,
        weeklyImpressions: 89400,
        profileViews: 3420,
        avgLikes: 680,
        chartData: days.map((d, idx) => ({
          day: d,
          impressions: 9000 + ((idx * 1100) % 8000),
          reach: 5500 + ((idx * 600) % 4500)
        }))
      }
    };
  }

  /**
   * Obtiene las publicaciones en vivo directamente desde Instagram Graph API
   */
  async getLiveInstagramPosts(limit = 25, targetAccount = null) {
    const config = targetAccount ? this.getAccountCredentials(targetAccount) : this.getConfig();
    if (!config.instagramId || !config.pageToken) {
      return [];
    }

    try {
      const res = await axios.get(`${this.graphUrl}/${config.instagramId}/media`, {
        params: {
          fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count',
          limit: limit,
          access_token: config.pageToken
        }
      });
      return res.data?.data || [];
    } catch (err) {
      console.warn('Error obteniendo posts en vivo de Instagram:', err.response?.data?.error?.message || err.message);
      return [];
    }
  }

  /**
   * Descarga y almacena localmente imágenes o miniaturas de Meta en disco
   * para evitar que expiren las firmas temporales (URL signature expired).
   */
  async cacheRemoteMedia(remoteUrl, metaPostId) {
    if (!remoteUrl || typeof remoteUrl !== 'string') return '';
    if (!remoteUrl.startsWith('http://') && !remoteUrl.startsWith('https://')) {
      return remoteUrl; // Ya es local o relativo
    }

    try {
      const cacheDir = path.join(__dirname, '../../uploads/meta_cache');
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }

      const safeId = String(metaPostId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `ig_${safeId}.jpg`;
      const localPath = path.join(cacheDir, filename);
      const relativeUrl = `/uploads/meta_cache/${filename}`;

      // Si ya existe el archivo en disco con tamaño válido, retornarlo directamente
      if (fs.existsSync(localPath)) {
        const stat = fs.statSync(localPath);
        if (stat.size > 500) {
          return relativeUrl;
        }
      }

      // Descargar imagen desde el CDN de Meta
      const response = await axios.get(remoteUrl, {
        responseType: 'arraybuffer',
        timeout: 12000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
        }
      });

      if (response.status === 200 && response.data) {
        fs.writeFileSync(localPath, Buffer.from(response.data));
        return relativeUrl;
      }
    } catch (err) {
      console.warn(`[MetaCache] No se pudo cachear en disco ${remoteUrl.slice(0, 60)}...: ${err.message}`);
    }

    return remoteUrl;
  }

  async mapLivePostToRecord(p, config) {
    const isVideo = p.media_type === 'VIDEO';
    const postType = isVideo ? 'reel' : 'feed';

    let mediaList = [];
    if (isVideo) {
      // 1. Descargar y cachear miniatura local para renderizado rápido
      const thumbUrl = p.thumbnail_url || p.media_url || '';
      let cachedThumb = thumbUrl;
      if (thumbUrl) {
        cachedThumb = await this.cacheRemoteMedia(thumbUrl, p.id);
      }

      // 2. Video real MP4 para compartir como historia y reproducir
      const videoUrl = p.media_url || '';
      if (videoUrl && cachedThumb && cachedThumb !== videoUrl) {
        // [videoUrl, cachedThumb]: el video para historias/reproducción y el thumb para miniaturas
        mediaList = [videoUrl, cachedThumb];
      } else if (videoUrl) {
        mediaList = [videoUrl];
      } else if (cachedThumb) {
        mediaList = [cachedThumb];
      }
    } else {
      const rawMediaUrl = p.media_url || p.thumbnail_url || '';
      let cachedMedia = rawMediaUrl;
      if (rawMediaUrl) {
        cachedMedia = await this.cacheRemoteMedia(rawMediaUrl, p.id);
      }
      mediaList = cachedMedia ? [cachedMedia] : [];
    }

    const mediaUrlsJson = JSON.stringify(mediaList);
    const publishedAt = p.timestamp ? new Date(p.timestamp).toISOString() : new Date().toISOString();
    const firstLine = (p.caption || '').split('\n')[0].slice(0, 45);
    const title = firstLine ? firstLine.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]/g, '').trim() : (isVideo ? 'Reel de Instagram' : 'Post de Instagram');

    return {
      title,
      content: p.caption || '',
      mediaUrlsJson,
      postType,
      publishedAt,
      metaPostId: p.id,
      accountId: config.pageId || null,
      accountName: config.pageName || null
    };
  }

  /**
   * Sincroniza las publicaciones en vivo de Instagram en la base de datos local SQLite
   */
  async syncLivePostsToDatabase(targetAccount = null) {
    const config = targetAccount ? this.getAccountCredentials(targetAccount) : this.getConfig();
    const livePosts = await this.getLiveInstagramPosts(30, config);
    if (!livePosts || livePosts.length === 0) {
      return { syncedCount: 0, updatedCount: 0, message: 'No se encontraron publicaciones en Instagram o no hay conexión para esta cuenta.' };
    }

    const { db } = require('../database/db');
    let newCount = 0;
    let updatedCount = 0;

    const findExisting = db.prepare('SELECT id, media_urls FROM posts WHERE meta_post_id = ?');
    const insertPost = db.prepare(`
      INSERT INTO posts (
        title, content, media_urls, platforms, post_type, status,
        scheduled_at, published_at, meta_post_id, account_id, account_name, error_message, created_at, updated_at
      ) VALUES (
        ?, ?, ?, '["instagram"]', ?, 'published',
        ?, ?, ?, ?, ?, NULL, ?, ?
      )
    `);
    const updatePostMedia = db.prepare(`
      UPDATE posts SET media_urls = ?, updated_at = ? WHERE id = ?
    `);

    for (const p of livePosts) {
      const existing = findExisting.get(p.id);
      const record = await this.mapLivePostToRecord(p, config);

      if (!existing) {
        insertPost.run(
          record.title,
          record.content,
          record.mediaUrlsJson,
          record.postType,
          record.publishedAt,
          record.publishedAt,
          record.metaPostId,
          record.accountId,
          record.accountName,
          record.publishedAt,
          record.publishedAt
        );
        newCount++;
      } else {
        // Si el post ya existía pero tiene una URL externa o rota, actualizarla con la URL local en caché
        let currentUrls = [];
        try { currentUrls = JSON.parse(existing.media_urls || '[]'); } catch (_) {}
        const firstUrl = currentUrls[0] || '';
        const isExternalOrBroken = !firstUrl || firstUrl.includes('cdninstagram.com') || firstUrl.includes('fbcdn.net');

        if (isExternalOrBroken && record.mediaUrlsJson && record.mediaUrlsJson !== '[]') {
          updatePostMedia.run(record.mediaUrlsJson, new Date().toISOString(), existing.id);
          updatedCount++;
        }
      }
    }

    return {
      syncedCount: newCount,
      updatedCount,
      totalLive: livePosts.length,
      message: `Se sincronizaron ${newCount} publicaciones nuevas y se actualizaron ${updatedCount} miniaturas en caché local.`
    };
  }

  /**
   * Repara todas las publicaciones en la base de datos local que tengan un meta_post_id
   * y cuyas miniaturas apunten a URLs externas de CDN expiradas o rotas.
   */
  async repairPostThumbnails() {
    const { db } = require('../database/db');
    const posts = db.prepare(`
      SELECT id, meta_post_id, media_urls, account_id
      FROM posts
      WHERE meta_post_id IS NOT NULL AND meta_post_id != ''
    `).all();

    let repaired = 0;
    let failed = 0;

    for (const p of posts) {
      let urls = [];
      try { urls = JSON.parse(p.media_urls || '[]'); } catch (_) {}
      const firstUrl = urls[0] || '';

      // Si ya está cacheada localmente, verificar si existe físicamente
      if (firstUrl && firstUrl.startsWith('/uploads/meta_cache/')) {
        const localRel = firstUrl.replace('/uploads/meta_cache/', '');
        const localPath = path.join(__dirname, '../../uploads/meta_cache', localRel);
        if (fs.existsSync(localPath) && fs.statSync(localPath).size > 500) {
          continue; // Archivo intacto en disco
        }
      }

      // Si es una URL externa o archivo faltante, solicitar a Meta una URL nueva y fresca
      try {
        const creds = this.getAccountCredentials(p.account_id);
        if (!creds.pageToken) {
          failed++;
          continue;
        }

        const res = await axios.get(`${this.graphUrl}/${p.meta_post_id}`, {
          params: {
            fields: 'id,media_type,media_url,thumbnail_url',
            access_token: creds.pageToken
          },
          timeout: 10000
        });

        const freshUrl = res.data?.thumbnail_url || res.data?.media_url;
        if (freshUrl) {
          const cachedUrl = await this.cacheRemoteMedia(freshUrl, p.meta_post_id);
          if (cachedUrl && cachedUrl.startsWith('/uploads/')) {
            db.prepare('UPDATE posts SET media_urls = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify([cachedUrl]), new Date().toISOString(), p.id);
            repaired++;
          }
        }
      } catch (err) {
        console.warn(`[MetaRepair] No se pudo renovar miniatura para post ${p.id} (${p.meta_post_id}):`, err.response?.data?.error?.message || err.message);
        failed++;
      }
    }

    return { repaired, failed, totalChecked: posts.length };
  }

  /**
   * Refresca la miniatura de un post individual desde Meta Graph API y la descarga localmente.
   */
  async refreshSinglePostMedia(postId) {
    const { db } = require('../database/db');
    const post = db.prepare('SELECT id, meta_post_id, account_id, media_urls FROM posts WHERE id = ?').get(postId);
    if (!post || !post.meta_post_id) {
      throw new Error('Publicación no encontrada o no posee ID de Meta.');
    }

    const creds = this.getAccountCredentials(post.account_id);
    if (!creds.pageToken) {
      throw new Error('No hay token activo para consultar la API de Meta.');
    }

    const res = await axios.get(`${this.graphUrl}/${post.meta_post_id}`, {
      params: {
        fields: 'id,media_type,media_url,thumbnail_url',
        access_token: creds.pageToken
      },
      timeout: 10000
    });

    const freshUrl = res.data?.thumbnail_url || res.data?.media_url;
    if (!freshUrl) {
      throw new Error('Meta no retornó URL multimedia para este post.');
    }

    const cachedUrl = await this.cacheRemoteMedia(freshUrl, post.meta_post_id);
    if (cachedUrl) {
      db.prepare('UPDATE posts SET media_urls = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify([cachedUrl]), new Date().toISOString(), post.id);
      return cachedUrl;
    }
    return freshUrl;
  }

  /**
   * Obtiene los comentarios recientes de publicaciones en Instagram y Facebook
   */
  async getRecentComments(limit = 30, targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);

    if (config.simulationMode || (!config.pageToken && !config.instagramId)) {
      return this.getSimulationComments(config);
    }

    const commentsList = [];

    // 1. Obtener de Instagram
    if (config.instagramId && config.pageToken) {
      try {
        const res = await axios.get(`${this.graphUrl}/${config.instagramId}/media`, {
          params: {
            fields: 'id,caption,media_url,thumbnail_url,permalink,timestamp,comments{id,text,timestamp,from,username,like_count,replies{id,text,timestamp,from,username}}',
            limit: 15,
            access_token: config.pageToken
          }
        });

        const mediaItems = res.data?.data || [];
        for (const m of mediaItems) {
          const rawComments = m.comments?.data || [];
          for (const c of rawComments) {
            commentsList.push({
              id: c.id,
              platform: 'instagram',
              account_id: config.pageId || config.instagramId,
              account_name: config.pageName || '',
              post_id: m.id,
              post_caption: (m.caption || '').split('\n')[0].slice(0, 80),
              post_media_url: m.media_url || m.thumbnail_url || null,
              post_permalink: m.permalink || null,
              from_id: c.from?.id || 'ig_user',
              from_name: c.from?.username || c.username || 'Usuario de Instagram',
              comment_text: c.text || '',
              created_at: c.timestamp ? new Date(c.timestamp).toISOString() : new Date().toISOString(),
              reply_count: c.replies?.data?.length || 0,
              is_answered: (c.replies?.data?.length || 0) > 0 ? 1 : 0,
              reply_text: c.replies?.data?.[0]?.text || null
            });
          }
        }
      } catch (err) {
        console.warn('[MetaService] Error obteniendo comentarios de IG:', err.response?.data?.error?.message || err.message);
      }
    }

    // 2. Obtener de Facebook
    if (config.pageId && config.pageToken) {
      try {
        const res = await axios.get(`${this.graphUrl}/${config.pageId}/posts`, {
          params: {
            fields: 'id,message,permalink_url,created_time,comments{id,message,created_time,from,comments}',
            limit: 10,
            access_token: config.pageToken
          }
        });

        const posts = res.data?.data || [];
        for (const p of posts) {
          const rawComments = p.comments?.data || [];
          for (const c of rawComments) {
            commentsList.push({
              id: c.id,
              platform: 'facebook',
              account_id: config.pageId,
              account_name: config.pageName || '',
              post_id: p.id,
              post_caption: (p.message || '').split('\n')[0].slice(0, 80),
              post_media_url: null,
              post_permalink: p.permalink_url || null,
              from_id: c.from?.id || 'fb_user',
              from_name: c.from?.name || 'Usuario de Facebook',
              comment_text: c.message || '',
              created_at: c.created_time ? new Date(c.created_time).toISOString() : new Date().toISOString(),
              reply_count: c.comments?.data?.length || 0,
              is_answered: (c.comments?.data?.length || 0) > 0 ? 1 : 0,
              reply_text: c.comments?.data?.[0]?.message || null
            });
          }
        }
      } catch (err) {
        console.warn('[MetaService] Error obteniendo comentarios de FB:', err.response?.data?.error?.message || err.message);
      }
    }

    if (commentsList.length === 0 && config.simulationMode) {
      return this.getSimulationComments(config);
    }

    return commentsList.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, limit);
  }

  /**
   * Responde a un comentario en Instagram o Facebook
   */
  async replyComment(commentId, platform = 'instagram', message, targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);

    if (!message || !message.trim()) {
      throw new Error('El mensaje de respuesta no puede estar vacío.');
    }

    if (config.simulationMode || !config.pageToken) {
      return {
        success: true,
        simulated: true,
        id: `sim_reply_${Date.now()}`,
        commentId,
        platform,
        message: message.trim(),
        createdAt: new Date().toISOString()
      };
    }

    const endpoint = platform === 'instagram'
      ? `${this.graphUrl}/${commentId}/replies`
      : `${this.graphUrl}/${commentId}/comments`;

    try {
      const res = await axios.post(endpoint, null, {
        params: {
          message: message.trim(),
          access_token: config.pageToken
        }
      });
      return {
        success: true,
        id: res.data?.id,
        commentId,
        platform,
        message: message.trim(),
        createdAt: new Date().toISOString()
      };
    } catch (err) {
      const errorDetail = err.response?.data?.error?.message || err.message;
      throw new Error(`Error al responder comentario en Meta: ${errorDetail}`);
    }
  }

  /**
   * Obtiene la lista de conversaciones / hilos de DMs de Instagram y Messenger
   */
  async getConversations(limit = 20, targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);

    if (config.simulationMode || (!config.pageToken && !config.instagramId)) {
      return this.getSimulationConversations(config);
    }

    const conversations = [];

    // 1. Instagram Conversations
    if (config.instagramId && config.pageToken) {
      try {
        const res = await axios.get(`${this.graphUrl}/${config.instagramId}/conversations`, {
          params: {
            platform: 'instagram',
            fields: 'id,updated_time,unread_count,participants,messages.limit(1){id,created_time,from,to,message}',
            limit: 15,
            access_token: config.pageToken
          }
        });

        const items = res.data?.data || [];
        for (const item of items) {
          const participant = (item.participants?.data || []).find(p => p.id !== config.instagramId) || item.participants?.data?.[0] || {};
          const lastMsg = item.messages?.data?.[0] || {};

          conversations.push({
            id: item.id,
            platform: 'instagram',
            account_id: config.pageId || config.instagramId,
            account_name: config.pageName || '',
            participant_id: participant.id || 'unknown',
            participant_name: participant.name || participant.username || 'Cliente Instagram',
            participant_username: participant.username ? `@${participant.username}` : null,
            participant_pic: null,
            last_message_text: lastMsg.message || 'Mensaje nuevo',
            last_message_at: lastMsg.created_time || item.updated_time || new Date().toISOString(),
            unread_count: item.unread_count || 0,
            is_archived: 0
          });
        }
      } catch (err) {
        console.warn('[MetaService] Error obteniendo conversaciones de Instagram:', err.response?.data?.error?.message || err.message);
      }
    }

    // 2. Facebook Conversations
    if (config.pageId && config.pageToken) {
      try {
        const res = await axios.get(`${this.graphUrl}/${config.pageId}/conversations`, {
          params: {
            fields: 'id,updated_time,unread_count,participants,messages.limit(1){id,created_time,from,to,message}',
            limit: 10,
            access_token: config.pageToken
          }
        });

        const items = res.data?.data || [];
        for (const item of items) {
          const participant = (item.participants?.data || []).find(p => p.id !== config.pageId) || item.participants?.data?.[0] || {};
          const lastMsg = item.messages?.data?.[0] || {};

          conversations.push({
            id: item.id,
            platform: 'facebook',
            account_id: config.pageId,
            account_name: config.pageName || '',
            participant_id: participant.id || 'unknown',
            participant_name: participant.name || 'Cliente Facebook',
            participant_username: null,
            participant_pic: null,
            last_message_text: lastMsg.message || 'Mensaje nuevo',
            last_message_at: lastMsg.created_time || item.updated_time || new Date().toISOString(),
            unread_count: item.unread_count || 0,
            is_archived: 0
          });
        }
      } catch (err) {
        console.warn('[MetaService] Error obteniendo conversaciones de Facebook:', err.response?.data?.error?.message || err.message);
      }
    }

    if (conversations.length === 0 && config.simulationMode) {
      return this.getSimulationConversations(config);
    }

    return conversations.sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at)).slice(0, limit);
  }

  /**
   * Obtiene los mensajes de una conversación específica
   */
  async getConversationMessages(conversationId, platform = 'instagram', targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);

    if (config.simulationMode || !config.pageToken || conversationId.startsWith('sim_')) {
      return this.getSimulationMessages(conversationId);
    }

    try {
      const res = await axios.get(`${this.graphUrl}/${conversationId}/messages`, {
        params: {
          fields: 'id,created_time,from,to,message',
          limit: 30,
          access_token: config.pageToken
        }
      });

      const raw = res.data?.data || [];
      const ourIds = [config.instagramId, config.pageId].filter(Boolean);

      const messages = raw.map(m => {
        const isFromPage = ourIds.includes(m.from?.id);
        return {
          id: m.id,
          conversation_id: conversationId,
          platform,
          account_id: config.pageId || null,
          sender_id: m.from?.id || 'unknown',
          sender_name: m.from?.name || m.from?.username || (isFromPage ? (config.pageName || 'Página') : 'Cliente'),
          sender_type: isFromPage ? 'page' : 'customer',
          message_text: m.message || '',
          created_at: m.created_time ? new Date(m.created_time).toISOString() : new Date().toISOString()
        };
      });

      return messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    } catch (err) {
      console.warn('[MetaService] Error obteniendo mensajes de la conversación:', err.response?.data?.error?.message || err.message);
      return [];
    }
  }

  /**
   * Envía un mensaje de respuesta a un hilo de conversación
   */
  async sendDirectMessage(conversationId, recipientId, platform = 'instagram', message, targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);

    if (!message || !message.trim()) {
      throw new Error('El mensaje no puede estar vacío.');
    }

    if (config.simulationMode || !config.pageToken || conversationId.startsWith('sim_')) {
      return {
        success: true,
        simulated: true,
        id: `sim_msg_${Date.now()}`,
        conversationId,
        text: message.trim(),
        sender_type: 'page',
        created_at: new Date().toISOString()
      };
    }

    try {
      const res = await axios.post(`${this.graphUrl}/${conversationId}/messages`, null, {
        params: {
          message: message.trim(),
          access_token: config.pageToken
        }
      });

      return {
        success: true,
        id: res.data?.id || `msg_${Date.now()}`,
        conversationId,
        text: message.trim(),
        sender_type: 'page',
        created_at: new Date().toISOString()
      };
    } catch (err) {
      const errorDetail = err.response?.data?.error?.message || err.message;
      throw new Error(`Error enviando mensaje por Meta API: ${errorDetail}`);
    }
  }

  /**
   * Genera conversaciones de prueba para modo simulación y sandbox
   */
  getSimulationConversations(targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);
    const now = Date.now();
    const pageId = config.pageId || 'sim_acc';
    const pageName = config.pageName || 'Negocio';
    const isCampina = (pageName + ' ' + pageId).toLowerCase().includes('campi') || (pageName + ' ' + pageId).toLowerCase().includes('caba');

    if (isCampina) {
      return [
        {
          id: `sim_conv_${pageId}_1`,
          platform: 'instagram',
          account_id: pageId,
          account_name: pageName,
          participant_id: 'sim_user_camp_1',
          participant_name: 'Camila Valenzuela',
          participant_username: '@camila_valenzuela',
          participant_pic: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=120&auto=format&fit=crop&q=80',
          last_message_text: '¡Hola! ¿Tienen cabaña disponible para 4 personas este fin de semana?',
          last_message_at: new Date(now - 12 * 60 * 1000).toISOString(),
          unread_count: 1,
          is_archived: 0
        },
        {
          id: `sim_conv_${pageId}_2`,
          platform: 'instagram',
          account_id: pageId,
          account_name: pageName,
          participant_id: 'sim_user_camp_2',
          participant_name: 'Rodrigo Mendoza',
          participant_username: '@rodrigo_mza',
          participant_pic: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120&auto=format&fit=crop&q=80',
          last_message_text: '¿El valor incluye acceso a la tinaja caliente? Muchas gracias.',
          last_message_at: new Date(now - 3 * 3600 * 1000).toISOString(),
          unread_count: 0,
          is_archived: 0
        },
        {
          id: `sim_conv_${pageId}_3`,
          platform: 'facebook',
          account_id: pageId,
          account_name: pageName,
          participant_id: 'sim_user_camp_3',
          participant_name: 'Marcela Contreras',
          participant_username: null,
          participant_pic: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?w=120&auto=format&fit=crop&q=80',
          last_message_text: 'Buenas tardes, ¿se aceptan mascotas pequeñas en las cabañas?',
          last_message_at: new Date(now - 6 * 3600 * 1000).toISOString(),
          unread_count: 1,
          is_archived: 0
        }
      ];
    }

    return [
      {
        id: `sim_conv_${pageId}_1`,
        platform: 'instagram',
        account_id: pageId,
        account_name: pageName,
        participant_id: 'sim_user_km_1',
        participant_name: 'Camila Valenzuela',
        participant_username: '@camila_valenzuela',
        participant_pic: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=120&auto=format&fit=crop&q=80',
        last_message_text: '¡Hola! ¿Aún tienen stock del pack promocional publicado hoy?',
        last_message_at: new Date(now - 12 * 60 * 1000).toISOString(),
        unread_count: 1,
        is_archived: 0
      },
      {
        id: `sim_conv_${pageId}_2`,
        platform: 'instagram',
        account_id: pageId,
        account_name: pageName,
        participant_id: 'sim_user_km_2',
        participant_name: 'Rodrigo Mendoza',
        participant_username: '@rodrigo_mza',
        participant_pic: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120&auto=format&fit=crop&q=80',
        last_message_text: 'Perfecto, muchas gracias por la información. Saludos!',
        last_message_at: new Date(now - 3 * 3600 * 1000).toISOString(),
        unread_count: 0,
        is_archived: 0
      },
      {
        id: `sim_conv_${pageId}_3`,
        platform: 'facebook',
        account_id: pageId,
        account_name: pageName,
        participant_id: 'sim_user_km_3',
        participant_name: 'Marcela Contreras',
        participant_username: null,
        participant_pic: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?w=120&auto=format&fit=crop&q=80',
        last_message_text: 'Buenas tardes, ¿tienen servicio de delivery en el sector de Algarrobo?',
        last_message_at: new Date(now - 6 * 3600 * 1000).toISOString(),
        unread_count: 1,
        is_archived: 0
      }
    ];
  }

  /**
   * Genera mensajes de prueba para un chat simulado
   */
  getSimulationMessages(conversationId) {
    const now = Date.now();
    if (conversationId.includes('_1')) {
      return [
        {
          id: 'sim_m_1',
          conversation_id: conversationId,
          platform: 'instagram',
          sender_id: 'sim_user_1',
          sender_name: 'Camila Valenzuela',
          sender_type: 'customer',
          message_text: 'Hola! Vi su publicación reciente 🌟',
          created_at: new Date(now - 35 * 60 * 1000).toISOString()
        },
        {
          id: 'sim_m_2',
          conversation_id: conversationId,
          platform: 'instagram',
          sender_id: 'page_id',
          sender_name: 'Atención al Cliente',
          sender_type: 'page',
          message_text: '¡Hola Camila! Qué alegría saludarte. ¿En qué podemos ayudarte hoy?',
          created_at: new Date(now - 28 * 60 * 1000).toISOString()
        },
        {
          id: 'sim_m_3',
          conversation_id: conversationId,
          platform: 'instagram',
          sender_id: 'sim_user_1',
          sender_name: 'Camila Valenzuela',
          sender_type: 'customer',
          message_text: '¡Hola! ¿Aún tienen disponibilidad / stock de lo publicado hoy?',
          created_at: new Date(now - 12 * 60 * 1000).toISOString()
        }
      ];
    } else if (conversationId.includes('_3')) {
      return [
        {
          id: 'sim_m_4',
          conversation_id: conversationId,
          platform: 'facebook',
          sender_id: 'sim_user_3',
          sender_name: 'Marcela Contreras',
          sender_type: 'customer',
          message_text: 'Buenas tardes, ¿cuánto demoran los despachos o reservas?',
          created_at: new Date(now - 6 * 3600 * 1000).toISOString()
        }
      ];
    }
    return [
      {
        id: 'sim_m_5',
        conversation_id: conversationId,
        platform: 'instagram',
        sender_id: 'sim_user_2',
        sender_name: 'Rodrigo Mendoza',
        sender_type: 'customer',
        message_text: 'Perfecto, muchas gracias por la información. Saludos!',
        created_at: new Date(now - 3 * 3600 * 1000).toISOString()
      }
    ];
  }

  /**
   * Genera comentarios simulados para demostración
   */
  getSimulationComments(targetAccount = null) {
    const config = this.getAccountCredentials(targetAccount);
    const now = Date.now();
    const pageId = config.pageId || 'sim_acc';
    const pageName = config.pageName || 'Negocio';
    const isCampina = (pageName + ' ' + pageId).toLowerCase().includes('campi') || (pageName + ' ' + pageId).toLowerCase().includes('caba');

    if (isCampina) {
      return [
        {
          id: `sim_cmt_${pageId}_1`,
          platform: 'instagram',
          account_id: pageId,
          account_name: pageName,
          post_id: 'post_camp_101',
          post_caption: '🌲 Disfruta de la tranquilidad y naturaleza en Algarrobo. Cabañas equipadas...',
          post_media_url: 'https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?w=200&auto=format&fit=crop&q=80',
          post_permalink: 'https://instagram.com',
          from_id: 'sim_user_c1',
          from_name: 'mariapaz_viajes',
          comment_text: '¿Tienen disponibilidad para el próximo fin de semana largo? Saludos!',
          created_at: new Date(now - 15 * 60 * 1000).toISOString(),
          reply_count: 0,
          is_answered: 0,
          reply_text: null
        },
        {
          id: `sim_cmt_${pageId}_2`,
          platform: 'instagram',
          account_id: pageId,
          account_name: pageName,
          post_id: 'post_camp_101',
          post_caption: '🌲 Disfruta de la tranquilidad y naturaleza en Algarrobo. Cabañas equipadas...',
          post_media_url: 'https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?w=200&auto=format&fit=crop&q=80',
          post_permalink: 'https://instagram.com',
          from_id: 'sim_user_c2',
          from_name: 'esteban_turismo',
          comment_text: 'Valores por noche por favor 🙌',
          created_at: new Date(now - 80 * 60 * 1000).toISOString(),
          reply_count: 1,
          is_answered: 1,
          reply_text: '¡Hola Esteban! Te enviamos los valores y detalles por mensaje privado 😉'
        },
        {
          id: `sim_cmt_${pageId}_3`,
          platform: 'facebook',
          account_id: pageId,
          account_name: pageName,
          post_id: 'post_camp_102',
          post_caption: 'Relax total en nuestras tinajas al aire libre. ¡Reserva con anticipación!',
          post_media_url: null,
          post_permalink: 'https://facebook.com',
          from_id: 'sim_user_c3',
          from_name: 'Loreto Silva Morales',
          comment_text: '¿Hasta qué hora se puede usar la tinaja caliente? Saludos!',
          created_at: new Date(now - 4 * 3600 * 1000).toISOString(),
          reply_count: 0,
          is_answered: 0,
          reply_text: null
        }
      ];
    }

    return [
      {
        id: `sim_cmt_${pageId}_1`,
        platform: 'instagram',
        account_id: pageId,
        account_name: pageName,
        post_id: 'post_km_101',
        post_caption: '⚡ Novedades de la semana en Kmarket: Descubre nuestras ofertas exclusivas...',
        post_media_url: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=200&auto=format&fit=crop&q=80',
        post_permalink: 'https://instagram.com',
        from_id: 'sim_user_c1',
        from_name: 'mariapaz_algarrobo',
        comment_text: '¿Hacen envíos a domicilio en Algarrobo / El Quisco? Me encantó la promo!',
        created_at: new Date(now - 15 * 60 * 1000).toISOString(),
        reply_count: 0,
        is_answered: 0,
        reply_text: null
      },
      {
        id: `sim_cmt_${pageId}_2`,
        platform: 'instagram',
        account_id: pageId,
        account_name: pageName,
        post_id: 'post_km_101',
        post_caption: '⚡ Novedades de la semana en Kmarket: Descubre nuestras ofertas exclusivas...',
        post_media_url: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=200&auto=format&fit=crop&q=80',
        post_permalink: 'https://instagram.com',
        from_id: 'sim_user_c2',
        from_name: 'esteban_gomez',
        comment_text: 'Precio del pack por favor 🙌',
        created_at: new Date(now - 80 * 60 * 1000).toISOString(),
        reply_count: 1,
        is_answered: 1,
        reply_text: '¡Hola Esteban! Te enviamos los detalles y catálogo por mensaje directo 😉'
      },
      {
        id: `sim_cmt_${pageId}_3`,
        platform: 'facebook',
        account_id: pageId,
        account_name: pageName,
        post_id: 'post_km_102',
        post_caption: 'Gran variedad de productos frescos y abarrotes. ¡Visítanos en nuestro local!',
        post_media_url: null,
        post_permalink: 'https://facebook.com',
        from_id: 'sim_user_c3',
        from_name: 'Loreto Silva Morales',
        comment_text: '¿Hasta qué hora atienden hoy domingo? Saludos!',
        created_at: new Date(now - 4 * 3600 * 1000).toISOString(),
        reply_count: 0,
        is_answered: 0,
        reply_text: null
      }
    ];
  }
}

module.exports = new MetaService();
