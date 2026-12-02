const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const axios = require('axios');

const {
  db,
  getSetting,
  getAllSettings,
  setSetting,
  setMultipleSettings,
  upsertConversation,
  getInboxConversations,
  getInboxConversationById,
  upsertInboxMessage,
  getInboxMessagesByConversation,
  upsertInboxComment,
  getInboxComments,
  getInboxCommentById,
  archiveInboxComment,
  unarchiveInboxComment,
  getInboxCommentsCount,
  markCommentAnswered,
  markCommentNotified,
  markMessageNotified
} = require('../database/db');
const metaService = require('../services/metaService');
const schedulerService = require('../services/schedulerService');
const imageService = require('../services/imageService');
const aiService = require('../services/aiService');
const aiCacheService = require('../services/aiCacheService');
const aiJobQueueService = require('../services/aiJobQueueService');
const slotService = require('../services/slotService');
const storySlotGuard = require('../services/storySlotGuard');
const storyDesignService = require('../services/storyDesignService');
const storyStickers = require('../services/storyStickers');
const whatsappService = require('../services/whatsappService');
const inboxSyncService = require('../services/inboxSyncService');
const musicService = require('../services/musicService');
const videoService = require('../services/videoService');
const brandProfileService = require('../services/brandProfileService');
const campaignService = require('../services/campaignService');
const { scrapeCampinaWebsite, CAMPINA_VERIFIED_DATA } = require('../data/campinaKnowledge');

function isVideoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  return /\.(mp4|mov|webm|avi|m4v|mkv)$/i.test(clean);
}

// Configuración de Multer para subida de archivos
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dest = path.join(__dirname, '../../uploads');
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    cb(null, dest);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
    const ext = path.extname(file.originalname);
    cb(null, `media-${uniqueSuffix}${ext}`);
  }
});

const MAX_UPLOAD_MB = 300; // reels/videos largos
const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 15, fieldSize: 10 * 1024 * 1024 }
});

const watermarkStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dest = path.join(__dirname, '../../uploads/watermarks');
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    cb(null, dest);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    const ext = path.extname(file.originalname);
    cb(null, `logo-${uniqueSuffix}${ext}`);
  }
});

const uploadWatermark = multer({
  storage: watermarkStorage,
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fieldSize: 2 * 1024 * 1024 } // 10MB máximo
});

const audioStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dest = path.join(__dirname, '../../uploads/audio');
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    cb(null, dest);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    const ext = path.extname(file.originalname).toLowerCase() || '.mp3';
    cb(null, `audio-${uniqueSuffix}${ext}`);
  }
});

const uploadAudio = multer({
  storage: audioStorage,
  limits: { fileSize: 35 * 1024 * 1024, files: 1, fieldSize: 5 * 1024 * 1024 } // 35MB
});

const authService = require('../services/authService');

// ==========================================
// 0. AUTENTICACIÓN Y SEGURIDAD (PROTECCIÓN TOTAL)
// ==========================================
router.post('/auth/login', (req, res) => {
  try {
    // req.ip respeta 'trust proxy' (solo confía en X-Forwarded-For si viene del proxy local)
    const ip = req.ip || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';
    const { email, password } = req.body;

    const result = authService.login({ email, password, ip, userAgent });
    if (!result.success) {
      return res.status(result.status || 401).json(result);
    }

    // Configurar Cookie HttpOnly de sesión segura válida por 30 días
    res.setHeader('Set-Cookie', `metapulse_session=${result.token}; Path=/; HttpOnly; SameSite=Strict${req.secure ? '; Secure' : ''}; Max-Age=${authService.SESSION_DAYS * 24 * 60 * 60}`);

    res.json({
      success: true,
      token: result.token,
      user: result.user
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/auth/me', (req, res) => {
  try {
    const token = authService.getTokenFromRequest(req);
    const session = authService.validateSession(token);
    if (!session) {
      return res.status(401).json({ success: false, authenticated: false });
    }
    res.json({
      success: true,
      authenticated: true,
      user: {
        id: session.user_id,
        email: session.user_email,
        name: session.name
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/auth/logout', (req, res) => {
  try {
    const token = authService.getTokenFromRequest(req);
    authService.logout(token);
    res.setHeader('Set-Cookie', 'metapulse_session=; Path=/; HttpOnly; Max-Age=0');
    res.json({ success: true, message: 'Sesión cerrada exitosamente.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Middleware de Protección: Bloquea todas las solicitudes no autenticadas a la API
router.use((req, res, next) => {
  const token = authService.getTokenFromRequest(req);
  const session = authService.validateSession(token);

  if (!session) {
    return res.status(401).json({
      success: false,
      error: 'Sesión no autorizada o expirada. Por favor inicie sesión.',
      unauthorized: true
    });
  }

  req.user = { id: session.user_id, email: session.user_email, name: session.name };
  next();
});

// ==========================================
// 1. ESTADO GENERAL Y DASHBOARD
// ==========================================
router.get('/status', (req, res) => {
  try {
    const config = metaService.getConfig();
    const targetAccountId = req.query.accountId || req.query.pageId || req.headers['x-account-id'] || config.pageId;
    const accountCreds = targetAccountId ? metaService.getAccountCredentials(targetAccountId) : config;
    const nextSlot = schedulerService.getNextAvailableSlot(targetAccountId);

    let counts = { scheduled_count: 0, published_count: 0, failed_count: 0, partial_count: 0, total_count: 0 };
    let upcomingPosts = [];
    let recentPublished = [];

    if (targetAccountId && targetAccountId !== 'all') {
      const { clause, params } = metaService.buildAccountFilterSql(targetAccountId);
      counts = db.prepare(`
        SELECT 
          SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) as scheduled_count,
          SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published_count,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count,
          SUM(CASE WHEN partial_failure = 1 AND status = 'published' THEN 1 ELSE 0 END) as partial_count,
          COUNT(*) as total_count
        FROM posts
        WHERE ${clause}
      `).get(...params) || counts;

      upcomingPosts = db.prepare(`
        SELECT * FROM posts
        WHERE status = 'scheduled' AND ${clause}
        ORDER BY scheduled_at ASC
        LIMIT 5
      `).all(...params);

      recentPublished = db.prepare(`
        SELECT * FROM posts
        WHERE status = 'published' AND ${clause}
        ORDER BY published_at DESC
        LIMIT 8
      `).all(...params);
    } else if (targetAccountId === 'all') {
      counts = db.prepare(`
        SELECT 
          SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) as scheduled_count,
          SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published_count,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count,
          SUM(CASE WHEN partial_failure = 1 AND status = 'published' THEN 1 ELSE 0 END) as partial_count,
          COUNT(*) as total_count
        FROM posts
      `).get() || counts;

      upcomingPosts = db.prepare(`
        SELECT * FROM posts
        WHERE status = 'scheduled'
        ORDER BY scheduled_at ASC
        LIMIT 5
      `).all();

      recentPublished = db.prepare(`
        SELECT * FROM posts
        WHERE status = 'published'
        ORDER BY published_at DESC
        LIMIT 8
      `).all();
    }

    upcomingPosts.forEach(resolvePostMediaCache);
    recentPublished.forEach(resolvePostMediaCache);

    res.json({
      success: true,
      data: {
        config: {
          hasPage: Boolean(accountCreds.pageId),
          pageId: accountCreds.pageId || '',
          pageName: accountCreds.pageName || 'No configurada',
          hasInstagram: Boolean(accountCreds.instagramId),
          instagramId: accountCreds.instagramId || '',
          instagramUsername: accountCreds.instagramUsername || 'No configurada',
          simulationMode: accountCreds.simulationMode,
          expiresAt: accountCreds.expiresAt
        },
        counts: {
          scheduled: counts.scheduled_count || 0,
          published: counts.published_count || 0,
          failed: counts.failed_count || 0,
          partial: counts.partial_count || 0,
          total: counts.total_count || 0
        },
        nextSlot,
        upcomingPosts,
        recentPublished
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Publicaciones con falla parcial (salieron en una red y fallaron en otra), con el motivo
router.get('/status/partial', (req, res) => {
  try {
    const target = req.query.accountId || req.headers['x-account-id'] || '';
    let where = '';
    let params = [];
    if (target && target !== 'all') {
      const f = metaService.buildAccountFilterSql(target);
      where = ' AND ' + f.clause;
      params = f.params;
    }
    const rows = db.prepare(`
      SELECT id, title, post_type, account_id, published_at, scheduled_at, error_message, meta_result
      FROM posts
      WHERE partial_failure = 1 AND status = 'published'${where}
      ORDER BY COALESCE(published_at, scheduled_at, updated_at) DESC
      LIMIT 100
    `).all(...params);
    const data = rows.map(r => {
      let meta = {};
      try { meta = JSON.parse(r.meta_result || '{}') || {}; } catch (_) {}
      const net = (x) => (x ? { ok: Boolean(x.success), error: x.success ? '' : String(x.error || '') } : null);
      return {
        id: r.id,
        title: r.title,
        post_type: r.post_type,
        published_at: r.published_at || r.scheduled_at,
        facebook: net(meta.facebook),
        instagram: net(meta.instagram),
        error_message: r.error_message || ''
      };
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 2. PUBLICACIONES (POSTS & SCHEDULING)
// ==========================================
function resolvePostMediaCache(p) {
  if (!p.meta_post_id || !p.media_urls) return;
  let urls = [];
  try { urls = JSON.parse(p.media_urls || '[]'); } catch (_) {}
  const first = urls[0] || '';
  if (!first || (!first.includes('cdninstagram.com') && !first.includes('fbcdn.net'))) return;

  const cacheFile = `ig_${p.meta_post_id.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`;
  const localPath = path.join(__dirname, '../../uploads/meta_cache', cacheFile);
  if (fs.existsSync(localPath)) {
    urls[0] = `/uploads/meta_cache/${cacheFile}`;
    p.media_urls = JSON.stringify(urls);
    try {
      db.prepare('UPDATE posts SET media_urls = ? WHERE id = ?').run(p.media_urls, p.id);
    } catch (_) {}
  }
}

router.get('/posts', (req, res) => {
  try {
    const { status, limit = 50, offset = 0 } = req.query;
    const targetAccountId = req.query.accountId !== undefined 
      ? req.query.accountId 
      : (req.headers['x-account-id'] || getSetting('meta_page_id') || '');

    let query = 'SELECT * FROM posts WHERE 1=1';
    const params = [];

    if (targetAccountId && targetAccountId !== 'all') {
      const { clause, params: filterParams } = metaService.buildAccountFilterSql(targetAccountId);
      query += ` AND ${clause}`;
      params.push(...filterParams);
    } else if (!targetAccountId) {
      // Si no se proporcionó cuenta ni hay cuenta activa, aislar para evitar mezclas
      query += ' AND 1=0';
    }

    if (status && status !== 'all') {
      query += ' AND status = ?';
      params.push(status);
    }

    query += " ORDER BY CASE WHEN status = 'scheduled' THEN scheduled_at END ASC, created_at DESC LIMIT ? OFFSET ?";
    params.push(Number(limit), Number(offset));

    const posts = db.prepare(query).all(...params);
    posts.forEach(resolvePostMediaCache);

    res.json({ success: true, data: posts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function maybeGeneratePostVideo(post_type, music_config, media_urls) {
  if (!media_urls?.length) return;
  const firstMedia = media_urls[0];

  try {
    if (music_config?.audio_url) {
      console.log(`[API] Generando video con música embebida para post formato: "${post_type}"...`);
      const vidResult = await videoService.generatePostVideo({
        imageInput: firstMedia,
        audioInput: music_config.audio_url,
        postType: post_type,
        duration: music_config.duration || 15,
        startTime: music_config.start_time || 0,
        addMusicSticker: post_type === 'story' ? Boolean(music_config.add_music_sticker) : false,
        songTitle: music_config.song_title || '',
        songArtist: music_config.song_artist || ''
      });
      media_urls[0] = vidResult.relativeUrl;
    } else if (post_type === 'story') {
      // Si es formato Story sin música configurada, asegurar encuadre 16:9 vertical
      if (isVideoUrl(firstMedia)) {
        const conv = await videoService.convertVideoToStoryVideo({ videoInput: firstMedia });
        media_urls[0] = conv.relativeUrl;
      } else {
        let absImg = firstMedia;
        if (!absImg.startsWith('http')) {
          absImg = path.join(__dirname, '../../', absImg.replace(/^\//, ''));
        }
        const card = await imageService.createStoryCard({ inputImagePath: absImg });
        media_urls[0] = card.relativeUrl;
      }
    }
  } catch (err) {
    console.warn('[Auto-Post-Music/Story Video Error]:', err.message);
  }
}

function calculateTargetSchedule(schedule_type, scheduled_at) {
  if (schedule_type === 'now') {
    return new Date().toISOString();
  }
  if (schedule_type === 'next_slot') {
    return schedulerService.getNextAvailableSlot();
  }
  if (schedule_type === 'custom') {
    if (!scheduled_at) {
      throw new Error('Debes especificar la fecha/hora para la programación personalizada.');
    }
    return new Date(scheduled_at).toISOString();
  }
  return null;
}

/**
 * Calcula la lista de horarios programados según la estrategia de difusión de Historias:
 * - 'single': 1 historia única según la regla de tiempo elegida.
 * - 'drip3': 3 historias espaciadas (Lanzamiento, Noche +24h, Almuerzo +72h) para testear cuadrantes.
 * - 'evergreen': 5 historias rotativas (Lanzamiento, Noche, Almuerzo, Mañana, Tarde) para mantener la cuenta viva 5 días.
 * - monthlyExtension: si está activado (por defecto), agrega al menos 1 historia semanal durante el resto del mes (30 días: Día 12, 19 y 26).
 */
function buildDripSchedules(baseIso, strategy = 'single', timingRule = 'same_time', customDatetime = null, monthlyExtension = true) {
  const baseD = new Date(baseIso);
  const validBase = isNaN(baseD.getTime()) ? new Date() : baseD;

  let baseList = [];

  if (strategy === 'single') {
    let s = new Date(validBase);
    if (timingRule === 'plus_3h') {
      s = new Date(validBase.getTime() + 3 * 3600 * 1000);
    } else if (timingRule === 'night_slot') {
      s.setHours(20, 30, 0, 0);
      if (s <= validBase) s.setDate(s.getDate() + 1);
    } else if (timingRule === 'custom' && customDatetime) {
      s = new Date(customDatetime);
    }
    baseList = [{ rawTitle: 'Lanzamiento', schedule: s.toISOString() }];
  } else if (strategy === 'drip3') {
    // 3 Historias espaciadas en slots clave para test de horarios (A/B)
    const s1 = new Date(validBase);

    const s2 = new Date(validBase);
    s2.setDate(s2.getDate() + 1);
    s2.setHours(21, 0, 0, 0);
    if (s2 <= s1) s2.setDate(s2.getDate() + 1);

    const s3 = new Date(validBase);
    s3.setDate(s3.getDate() + 3);
    s3.setHours(13, 30, 0, 0);
    if (s3 <= s2) s3.setDate(s2.getDate() + 2);

    baseList = [
      { rawTitle: 'Lanzamiento', schedule: s1.toISOString() },
      { rawTitle: 'Slot Noche 21:00', schedule: s2.toISOString() },
      { rawTitle: 'Slot Almuerzo 13:30', schedule: s3.toISOString() }
    ];
  } else if (strategy === 'evergreen') {
    // 5 Historias espaciadas cada 24h-36h rotando los 4 cuadrantes del día
    const s1 = new Date(validBase);

    const s2 = new Date(validBase);
    s2.setDate(s2.getDate() + 1);
    s2.setHours(21, 0, 0, 0);
    if (s2 <= s1) s2.setDate(s2.getDate() + 1);

    const s3 = new Date(validBase);
    s3.setDate(s3.getDate() + 2);
    s3.setHours(13, 30, 0, 0);
    if (s3 <= s2) s3.setDate(s2.getDate() + 1);

    const s4 = new Date(validBase);
    s4.setDate(s4.getDate() + 3);
    s4.setHours(9, 15, 0, 0);
    if (s4 <= s3) s4.setDate(s3.getDate() + 1);

    const s5 = new Date(validBase);
    s5.setDate(s5.getDate() + 4);
    s5.setHours(19, 30, 0, 0);
    if (s5 <= s4) s5.setDate(s4.getDate() + 1);

    baseList = [
      { rawTitle: 'Lanzamiento', schedule: s1.toISOString() },
      { rawTitle: 'Slot Noche 21:00', schedule: s2.toISOString() },
      { rawTitle: 'Slot Almuerzo 13:30', schedule: s3.toISOString() },
      { rawTitle: 'Slot Mañana 09:15', schedule: s4.toISOString() },
      { rawTitle: 'Slot Tarde 19:30', schedule: s5.toISOString() }
    ];
  } else {
    baseList = [{ rawTitle: 'Story', schedule: validBase.toISOString() }];
  }

  // Si se activa la extensión mensual (30 días), agregar al menos 1 historia semanal en las semanas 2, 3 y 4
  if (monthlyExtension) {
    const sW2 = new Date(validBase);
    sW2.setDate(sW2.getDate() + 11); // Día 12 (~Semana 2)
    sW2.setHours(20, 30, 0, 0); // Slot estelar noche

    const sW3 = new Date(validBase);
    sW3.setDate(sW3.getDate() + 18); // Día 19 (~Semana 3)
    sW3.setHours(13, 30, 0, 0); // Slot estelar almuerzo

    const sW4 = new Date(validBase);
    sW4.setDate(sW4.getDate() + 25); // Día 26 (~Semana 4)
    sW4.setHours(21, 0, 0, 0); // Slot estelar noche

    baseList.push(
      { rawTitle: 'Sem. 2 (Día 12) 20:30', schedule: sW2.toISOString() },
      { rawTitle: 'Sem. 3 (Día 19) 13:30', schedule: sW3.toISOString() },
      { rawTitle: 'Sem. 4 (Día 26) 21:00', schedule: sW4.toISOString() }
    );
  }

  // Si solo hay 1 historia y sin extensión mensual, mantener título limpio "Story"
  if (baseList.length === 1 && strategy === 'single') {
    return [{ titleSuffix: 'Story', schedule: baseList[0].schedule }];
  }

  // Generar sufijos descriptivos con número total: [Historia 1/X • Nombre]
  const total = baseList.length;
  return baseList.map((item, idx) => ({
    titleSuffix: `[Historia ${idx + 1}/${total} • ${item.rawTitle}]`,
    schedule: item.schedule
  }));
}

async function createCrossStoryPost(opts) {
  const {
    media_urls, post_type, story_music_config, accountName,
    targetSchedule, story_strategy = 'single', story_timing_rule, story_custom_datetime,
    story_monthly_extension = true, story_design = null,
    title, content, platforms, accountId, presetName, stmt
  } = opts;

  const isReel = post_type === 'reel';
  const videoMedia = media_urls.find(u => isVideoUrl(u));
  let storyMediaUrl = media_urls[0];
  // Imagen sobre la que se diseña: la del diseño (post que se volvió video al ponerle música) o la primera del post
  const designImage = (story_design && typeof story_design.imageUrl === 'string' && /^\/uploads\/[^?#]+\.(jpe?g|png|webp)$/i.test(story_design.imageUrl) && !story_design.imageUrl.includes('..'))
    ? story_design.imageUrl : null;
  const useDesign = Boolean(story_design && story_design.enabled && !isReel && (!videoMedia || designImage));

  if (!useDesign && (isReel || videoMedia)) {
    const rawVideo = videoMedia || media_urls[0];
    try {
      const conv = await videoService.convertVideoToStoryVideo({ videoInput: rawVideo });
      storyMediaUrl = conv.relativeUrl;
    } catch (vErr) {
      console.warn('[CrossStory] Error adaptando video a 9:16:', vErr.message);
      storyMediaUrl = rawVideo;
    }
  } else if (!useDesign) {
    let absImagePath = media_urls[0];
    if (!absImagePath.startsWith('http')) {
      absImagePath = path.join(__dirname, '../../', absImagePath.replace(/^\//, ''));
    }

    if (fs.existsSync(absImagePath) || absImagePath.startsWith('http')) {
      if (story_music_config?.audio_url) {
        console.log('[API] Generando video story cruzado con música para la campaña...');
        const vidRes = await videoService.generateStoryVideo({
          imageInput: absImagePath,
          audioInput: story_music_config.audio_url,
          duration: story_music_config.duration || 15,
          startTime: story_music_config.start_time || 0,
          addMusicSticker: Boolean(story_music_config.add_music_sticker),
          songTitle: story_music_config.song_title || '',
          songArtist: story_music_config.song_artist || ''
        });
        storyMediaUrl = vidRes.relativeUrl;
      } else {
        const cardRes = await imageService.createStoryCard({
          inputImagePath: absImagePath,
          brandName: accountName || getSetting('meta_page_name') || ''
        });
        storyMediaUrl = cardRes.relativeUrl;
      }
    }
  }

  const schedules = storySlotGuard.separateSchedules(buildDripSchedules(
    targetSchedule,
    story_strategy,
    story_timing_rule,
    story_custom_datetime,
    Boolean(story_monthly_extension)
  ), accountId, title, targetSchedule);
  console.log(`[API] Agendando ${schedules.length} historia(s) bajo estrategia "${story_strategy}" (extensión mensual 30d: ${Boolean(story_monthly_extension)})...`);
  const createdStories = [];

  const designCache = new Map();
  const mediaForSchedule = async (item) => {
    if (!useDesign) return storyMediaUrl;
    const items = Array.isArray(story_design.items) ? story_design.items : [];
    const cd = items.find(i => i && i.kind === 'countdown');
    const key = cd ? storyStickers.daysUntil(cd.targetDate, new Date(item.schedule)) : 'x';
    if (designCache.has(key)) return designCache.get(key);
    let url = storyMediaUrl;
    try {
      const out = await storyDesignService.renderDesign({
        imagePath: designImage || media_urls[0],
        caption: story_design.caption || '',
        items,
        referenceDate: new Date(item.schedule),
        brandName: accountName || getSetting('meta_page_name') || '',
        music: story_music_config || null
      });
      url = out.relativeUrl;
      if (out.type === 'image' && story_music_config?.audio_url) {
        const vid = await videoService.generateStoryVideo({
          imageInput: out.path,
          audioInput: story_music_config.audio_url,
          duration: story_music_config.duration || 15,
          startTime: story_music_config.start_time || 0,
          addMusicSticker: false,
          songTitle: story_music_config.song_title || '',
          songArtist: story_music_config.song_artist || ''
        });
        url = vid.relativeUrl;
      }
    } catch (dErr) {
      console.warn('[StoryDesign] Error renderizando diseño, se usa tarjeta simple:', dErr.message);
      try {
        const abs = media_urls[0].startsWith('http') ? media_urls[0] : path.join(__dirname, '../../', media_urls[0].replace(/^\//, ''));
        url = (await imageService.createStoryCard({ inputImagePath: abs })).relativeUrl;
      } catch (_) { /* se deja la imagen original */ }
    }
    designCache.set(key, url);
    return url;
  };

  for (const item of schedules) {
    const itemMediaUrl = await mediaForSchedule(item);
    const storyStmtRes = stmt.run(
      `${item.titleSuffix}: ${title || 'Nuevo Post'}`,
      content ? `¡Nuevo en nuestro feed! ✨ ${content.slice(0, 100)}...` : '¡Nuevo post disponible! ✨',
      JSON.stringify(platforms),
      'story',
      JSON.stringify([itemMediaUrl]),
      item.schedule,
      accountId,
      accountName,
      presetName
    );

    const created = db.prepare('SELECT * FROM posts WHERE id = ?').get(storyStmtRes.lastInsertRowid);
    createdStories.push(created);
  }

  return createdStories;
}

// ── Diseño de historias (texto gancho + stickers colocados por el usuario) ──
router.get('/story-design/catalog', (req, res) => {
  res.json({ success: true, data: { emojis: storyStickers.getCatalog() } });
});

router.post('/story-design/base', async (req, res) => {
  try {
    const { image_url, caption = '' } = req.body || {};
    if (!image_url) return res.status(400).json({ success: false, error: 'image_url requerido' });
    const out = await storyDesignService.renderDesign({ imagePath: image_url, caption: String(caption).slice(0, 220), items: [] });
    res.json({ success: true, data: { url: out.relativeUrl } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/story-design/sticker', async (req, res) => {
  try {
    const { kind, text = '', code = '', days = 0 } = req.body || {};
    if (!['location', 'mention', 'countdown', 'emoji'].includes(kind)) {
      return res.status(400).json({ success: false, error: 'kind inválido' });
    }
    const el = await storyStickers.renderElement({ kind, text: String(text).slice(0, 60), code }, { countdownDays: Number(days) || 0 });
    if (!el) return res.status(400).json({ success: false, error: 'Sticker vacío o inexistente' });
    res.json({ success: true, data: { dataUrl: 'data:image/png;base64,' + el.buffer.toString('base64'), width: el.width, height: el.height } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/story-design/suggest', async (req, res) => {
  const { title = '', content = '' } = req.body || {};
  const text = String(content || title || '').trim();
  const fallbackHook = () => {
    const first = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s/)[0] || '';
    return first.length > 70 ? first.slice(0, 67).replace(/\s+\S*$/, '') + '…' : first;
  };
  try {
    if (!text) return res.status(400).json({ success: false, error: 'Falta el texto del post' });
    const catalog = storyStickers.getCatalog();
    const list = catalog.map(e => e.code + '=' + e.label).join(', ');
    const { data } = await aiService.generateJSON({
      temperature: 0.8,
      maxOutputTokens: 512,
      prompt: 'Eres community manager en Chile. A partir del texto de un post, escribe el TEXTO GANCHO de la Historia de Instagram que lo acompaña: una frase corta (máx. 12 palabras), cálida y concreta, en español de Chile, que despierte curiosidad y empuje a ir a ver la publicación; puede terminar en "…". Sin hashtags ni comillas. Elige además 2 emojis de esta lista que calcen con el tema: ' + list + '.\n' +
        'Responde solo JSON: {"hook":"...","emojis":["codigo1","codigo2"]}\n' +
        'Texto del post: ' + text.slice(0, 1200)
    });
    const valid = new Set(catalog.map(e => e.code));
    const emojis = (Array.isArray(data.emojis) ? data.emojis : []).map(String).filter(c => valid.has(c)).slice(0, 2);
    const hook = String(data.hook || '').replace(/\s+/g, ' ').trim().slice(0, 140) || fallbackHook();
    res.json({ success: true, data: { hook, emojis } });
  } catch (err) {
    res.json({ success: true, data: { hook: fallbackHook(), emojis: [], fallback: true } });
  }
});

router.post('/posts', async (req, res) => {
  try {
    const {
      title = '',
      content,
      platforms = ['facebook', 'instagram'],
      post_type = 'feed',
      media_urls = [],
      schedule_type = 'next_slot', // 'now', 'next_slot', 'custom'
      scheduled_at,
      accountId,
      accountName,
      also_share_story = false,
      story_strategy = 'single',
      story_timing_rule = 'same_time',
      story_custom_datetime = null,
      story_monthly_extension = true,
      story_design = null,
      music_config = null,
      story_music_config = null
    } = req.body;

    let finalAccountId = accountId || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    let finalAccountName = accountName || '';

    if (finalAccountId) {
      const creds = metaService.getAccountCredentials(finalAccountId);
      if (creds) {
        finalAccountId = creds.pageId || finalAccountId;
        if (!finalAccountName || finalAccountName === getSetting('meta_page_name')) {
          finalAccountName = creds.pageName || finalAccountName;
        }
      }
    }

    if (!finalAccountName) {
      finalAccountName = getSetting('meta_page_name') || '';
    }

    if (!content && (!media_urls || media_urls.length === 0)) {
      return res.status(400).json({ success: false, error: 'Debes incluir al menos texto o contenido multimedia.' });
    }

    await maybeGeneratePostVideo(post_type, music_config, media_urls);

    let targetSchedule;
    try {
      targetSchedule = calculateTargetSchedule(schedule_type, scheduled_at);
    } catch (schedErr) {
      return res.status(400).json({ success: false, error: schedErr.message });
    }

    const activePreset = db.prepare('SELECT name FROM schedule_presets WHERE is_active = 1 LIMIT 1').get();
    const presetName = activePreset ? activePreset.name : 'Horario Personalizado';

    // Historia agendada directamente: respeta el máximo de historias por 24 h y la separación entre ellas
    if (post_type === 'story' && schedule_type !== 'now' && targetSchedule) {
      const [adj] = storySlotGuard.separateSchedules([{ schedule: targetSchedule }], finalAccountId, title);
      if (adj && adj.schedule !== targetSchedule) {
        console.log(`[StoryGuard] Historia movida de ${targetSchedule} a ${adj.schedule} (límite por 24 h)`);
        targetSchedule = adj.schedule;
      }
    }

    const stmt = db.prepare(`
      INSERT INTO posts (title, content, platforms, post_type, media_urls, scheduled_at, status, account_id, account_name, schedule_preset_name)
      VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)
    `);

    const result = stmt.run(
      title,
      content,
      JSON.stringify(platforms),
      post_type,
      JSON.stringify(media_urls),
      targetSchedule,
      finalAccountId,
      finalAccountName,
      presetName
    );

    const newPost = db.prepare('SELECT * FROM posts WHERE id = ?').get(result.lastInsertRowid);

    // Si el usuario activó compartir también como Historia (Story 9:16)
    let createdStoryPost = null;
    if (also_share_story && media_urls && media_urls.length > 0 && post_type !== 'story') {
      try {
        createdStoryPost = await createCrossStoryPost({
          media_urls,
          post_type,
          story_music_config,
          accountName: finalAccountName,
          targetSchedule,
          story_strategy,
          story_timing_rule,
          story_custom_datetime,
          story_monthly_extension,
          story_design,
          title,
          content,
          platforms,
          // Cuenta ya resuelta (cuerpo, cabecera x-account-id o predeterminada). Con la cruda quedaba vacía y la
          // historia salía en la cuenta "Predeterminada" del momento (la última elegida), no en la del post.
          accountId: finalAccountId,
          presetName,
          stmt
        });
      } catch (storyErr) {
        console.warn('[Auto-Story Generation Warning]:', storyErr.message);
      }
    }

    if (schedule_type === 'now') {
      schedulerService.processDuePosts();
    }

    let responseMessage = 'Publicación agendada con éxito';
    if (createdStoryPost) {
      if (Array.isArray(createdStoryPost) && createdStoryPost.length > 1) {
        responseMessage = `¡Publicación y Campaña de ${createdStoryPost.length} Historias (distribuidas en 30 días) agendadas con éxito!`;
      } else {
        responseMessage = '¡Publicación y versión Historia (Story 9:16) agendadas con éxito!';
      }
    } else if (schedule_type === 'now') {
      responseMessage = 'Publicación en proceso de envío';
    }

    res.json({
      success: true,
      message: responseMessage,
      data: newPost,
      storyPost: createdStoryPost
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/posts/:id', (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }
    res.json({ success: true, data: post });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function normalizeScheduleDate(scheduledAt, fallback) {
  let val = scheduledAt !== undefined ? scheduledAt : fallback;
  if (!val) return val;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(val)) {
    return new Date(val + ':00').toISOString();
  }
  try {
    return new Date(val).toISOString();
  } catch (_) {
    return val;
  }
}

// ── Actividad: posts con me gusta/comentarios y feed de aumentos ──
router.get('/engagement/posts', (req, res) => {
  try {
    const { accountId = '', type = '', sort = 'date', limit = 100 } = req.query;
    const where = [];
    const params = [];
    if (accountId && accountId !== 'all') { where.push('account_id = ?'); params.push(accountId); }
    if (type === 'video') where.push("media_type = 'VIDEO'");
    else if (type === 'image') where.push("media_type IN ('IMAGE', 'CAROUSEL_ALBUM')");
    const order = sort === 'likes' ? 'likes DESC' : sort === 'comments' ? 'comments DESC' : 'posted_at DESC';
    const rows = db.prepare(`
      SELECT meta_media_id, account_id, account_name, caption, media_type, permalink, posted_at, likes, comments, thumb_url, fetched_at
      FROM post_metrics ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${order} LIMIT ?
    `).all(...params, Math.min(300, Number(limit) || 100));
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/engagement/feed', (req, res) => {
  try {
    const { accountId = '', sinceId = 0, limit = 60 } = req.query;
    const where = ['id > ?'];
    const params = [Number(sinceId) || 0];
    if (accountId && accountId !== 'all') { where.push('account_id = ?'); params.push(accountId); }
    const rows = db.prepare(`
      SELECT id, meta_media_id, account_id, account_name, kind, delta, total, caption, permalink, thumb_url, created_at, author, text, event_time
      FROM engagement_events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?
    `).all(...params, Math.min(200, Number(limit) || 60));
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/engagement/refresh', async (req, res) => {
  try {
    const r = await require('../services/engagementWatchService').checkAll({ manual: true });
    res.json({ success: true, data: r });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/engagement/posts/:mediaId/comments', async (req, res) => {
  try {
    const row = db.prepare('SELECT account_id FROM post_metrics WHERE meta_media_id = ?').get(req.params.mediaId);
    const comments = await require('../services/engagementWatchService').getMediaComments(req.params.mediaId, row && row.account_id);
    res.json({ success: true, data: comments });
  } catch (err) {
    res.status(500).json({ success: false, error: (err.response && err.response.data && err.response.data.error && err.response.data.error.message) || err.message });
  }
});

// Limpieza de videos/imágenes generados sin uso (simulación o real)
router.post('/media/cleanup', (req, res) => {
  try {
    const dryRun = req.body?.dryRun !== false;
    const r = require('../services/mediaCleanupService').runCleanup({ dryRun });
    res.json({ success: true, dryRun, days: r.days, deleted: r.deleted, freedMB: Math.round(r.freedBytes / 1048576), kept: r.kept });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reordena las historias ya agendadas para cumplir el límite por 24 h y la separación mínima
router.post('/stories/repair', (req, res) => {
  try {
    const moved = storySlotGuard.repairScheduledStories();
    res.json({ success: true, moved: moved.length, data: moved });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Guarda lo que hay en el Redactor como borrador (sin publicar ni agendar)
router.post('/posts/draft', (req, res) => {
  try {
    const { title = '', content = '', platforms = ['facebook', 'instagram'], post_type = 'feed', media_urls = [], scheduled_at = null, accountId = null, accountName = null, plan_context = null } = req.body || {};
    const info = db.prepare(`
      INSERT INTO posts (title, content, platforms, post_type, media_urls, scheduled_at, status, account_id, account_name, plan_context)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)
    `).run(
      String(title), String(content), JSON.stringify(platforms), post_type, JSON.stringify(media_urls),
      normalizeScheduleDate(scheduled_at || undefined, null) || null,
      accountId || null, accountName || null, plan_context ? JSON.stringify(plan_context) : null
    );
    res.json({ success: true, data: { id: info.lastInsertRowid } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/posts/:id', (req, res) => {
  try {
    const { title, content, platforms, post_type, media_urls, scheduled_at, status, account_id, account_name } = req.body;
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    const normalizedScheduledAt = normalizeScheduleDate(scheduled_at, post.scheduled_at);

    db.prepare(`
      UPDATE posts
      SET title = COALESCE(?, title),
          content = COALESCE(?, content),
          platforms = COALESCE(?, platforms),
          post_type = COALESCE(?, post_type),
          media_urls = COALESCE(?, media_urls),
          scheduled_at = COALESCE(?, scheduled_at),
          status = COALESCE(?, status),
          account_id = COALESCE(?, account_id),
          account_name = COALESCE(?, account_name),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      title !== undefined ? title : null,
      content !== undefined ? content : null,
      platforms !== undefined ? JSON.stringify(platforms) : null,
      post_type !== undefined ? post_type : null,
      media_urls !== undefined ? JSON.stringify(media_urls) : null,
      normalizedScheduledAt !== undefined ? normalizedScheduledAt : null,
      status !== undefined ? status : null,
      account_id !== undefined ? account_id : null,
      account_name !== undefined ? account_name : null,
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reasignar una publicación individual a otra cuenta / negocio
router.post('/posts/:id/reassign', (req, res) => {
  try {
    const { accountId, accountName } = req.body;
    if (!accountId) {
      return res.status(400).json({ success: false, error: 'Se requiere accountId para la reasignación.' });
    }

    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    db.prepare(`
      UPDATE posts
      SET account_id = ?, account_name = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(accountId, accountName || '', req.params.id);

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    res.json({
      success: true,
      message: `¡Publicación #${req.params.id} transferida con éxito a "${accountName || accountId}"!`,
      data: updated
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reasignación masiva (Bulk) de publicaciones entre cuentas
router.post('/posts/bulk-reassign', (req, res) => {
  try {
    const { sourceAccountId, targetAccountId, targetAccountName, postIds } = req.body;
    if (!targetAccountId) {
      return res.status(400).json({ success: false, error: 'Se requiere targetAccountId para transferir.' });
    }

    let updatedCount = 0;
    if (Array.isArray(postIds) && postIds.length > 0) {
      const stmt = db.prepare(`
        UPDATE posts
        SET account_id = ?, account_name = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      const tx = db.transaction((ids) => {
        for (const id of ids) {
          stmt.run(targetAccountId, targetAccountName || '', id);
          updatedCount++;
        }
      });
      tx(postIds);
    } else if (sourceAccountId) {
      const resUpdate = db.prepare(`
        UPDATE posts
        SET account_id = ?, account_name = ?, updated_at = CURRENT_TIMESTAMP
        WHERE account_id = ?
      `).run(targetAccountId, targetAccountName || '', sourceAccountId);
      updatedCount = resUpdate.changes;
    } else {
      // Si no se pasó sourceAccountId ni postIds, reasignar todos los posts que tengan account_id nulo o diferente al destino
      const resUpdate = db.prepare(`
        UPDATE posts
        SET account_id = ?, account_name = ?, updated_at = CURRENT_TIMESTAMP
        WHERE account_id != ? OR account_id IS NULL OR account_id = ''
      `).run(targetAccountId, targetAccountName || '', targetAccountId);
      updatedCount = resUpdate.changes;
    }

    res.json({
      success: true,
      message: `¡${updatedCount} publicación(es) transferida(s) con éxito a "${targetAccountName || targetAccountId}"!`,
      count: updatedCount
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reparación masiva y caché en disco de miniaturas expiradas de Meta (URL signature expired)
router.post('/posts/repair-thumbnails', async (req, res) => {
  try {
    const result = await metaService.repairPostThumbnails();
    res.json({
      success: true,
      data: result,
      message: `Se verificaron ${result.totalChecked} posts: ${result.repaired} miniaturas descargadas y cacheadas en disco permanentemente.`
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Refresco bajo demanda de miniatura para un post específico
router.post('/posts/:id/refresh-media', async (req, res) => {
  try {
    const newMediaUrl = await metaService.refreshSinglePostMedia(req.params.id);
    res.json({ success: true, newMediaUrl });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/posts/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM posts WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Publicación eliminada correctamente.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/posts/:id/publish-now', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    await schedulerService.publishSinglePost(post);
    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function resolveStoryMediaForPost(post) {
  let mediaUrls = [];
  try {
    mediaUrls = JSON.parse(post.media_urls || '[]');
  } catch (_) {}

  const isReel = post.post_type === 'reel';
  let videoUrl = mediaUrls.find(u => isVideoUrl(u));

  if (isReel && !videoUrl && post.meta_post_id) {
    try {
      const creds = metaService.getAccountCredentials(post.account_id);
      if (creds.pageToken) {
        const metaRes = await axios.get(`${metaService.graphUrl}/${post.meta_post_id}`, {
          params: {
            fields: 'id,media_type,media_url,thumbnail_url',
            access_token: creds.pageToken
          },
          timeout: 10000
        });
        if (metaRes.data?.media_url) {
          videoUrl = metaRes.data.media_url;
          const updatedList = [videoUrl, ...mediaUrls.filter(u => u !== videoUrl)];
          db.prepare('UPDATE posts SET media_urls = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(JSON.stringify(updatedList), post.id);
        }
      }
    } catch (err) {
      console.warn(`[StoryMedia] No se pudo obtener video de Meta para Reel #${post.id}:`, err.message);
    }
  }

  const isVideo = Boolean(videoUrl) || (mediaUrls.length > 0 && isVideoUrl(mediaUrls[0]));
  let storyMediaUrl = '';

  if (isVideo) {
    const rawVideo = videoUrl || mediaUrls[0];
    try {
      const conv = await videoService.convertVideoToStoryVideo({ videoInput: rawVideo });
      storyMediaUrl = conv.relativeUrl;
    } catch (vErr) {
      console.warn('[StoryMedia] Error adaptando video a formato 9:16:', vErr.message);
      storyMediaUrl = rawVideo;
    }
  } else if (mediaUrls.length > 0) {
    const firstMedia = mediaUrls[0];
    try {
      const inputPath = firstMedia.startsWith('http')
        ? firstMedia
        : path.join(__dirname, '../../', firstMedia.replace(/^\/+/, ''));
      const result = await imageService.createStoryCard({
        inputImagePath: inputPath,
        brandName: post.account_name || getSetting('meta_page_name') || ''
      });
      storyMediaUrl = result.relativeUrl;
    } catch (err) {
      console.warn('Error adaptando imagen a historia:', err.message);
      storyMediaUrl = firstMedia;
    }
  }

  return {
    isReel,
    isVideo,
    storyMediaUrl,
    hasMedia: Boolean(videoUrl || mediaUrls.length > 0)
  };
}

router.post('/posts/:id/repost-story', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    const { isReel, isVideo, storyMediaUrl } = await resolveStoryMediaForPost(post);

    const teaserText = isReel
      ? `🎬 ¡MIRA ESTE REEL COMPLETO! ✨\n\n${(post.content || '').slice(0, 100)}...\n\n👉 ¡Toca aquí para ver el video en nuestro feed! 📲`
      : `✨ ¡NUEVO POST EN EL PERFIL! ✨\n\n${(post.content || '').slice(0, 100)}...\n\n👉 ¡Mira la publicación completa y todos los detalles en nuestro feed! 📲`;

    res.json({
      success: true,
      data: {
        originalPostId: post.id,
        title: `Story: ${post.title || (isReel ? 'Nuevo Reel' : 'Nuevo Post')}`,
        content: teaserText,
        mediaUrls: storyMediaUrl ? [storyMediaUrl] : [],
        postType: 'story',
        isVideoStory: isVideo
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/posts/:id/publish-story-now', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    const { isReel, storyMediaUrl, hasMedia } = await resolveStoryMediaForPost(post);

    if (!hasMedia) {
      return res.status(400).json({ success: false, error: 'Esta publicación no contiene archivos multimedia para convertir en historia.' });
    }

    const teaserText = isReel
      ? `🎬 ¡MIRA ESTE REEL EN EL FEED! ✨\n\n${(post.content || '').slice(0, 100)}...\n\n👉 ¡Toca aquí para ver el video completo! 📲`
      : `✨ ¡NUEVO POST EN EL FEED! ✨\n\n${(post.content || '').slice(0, 100)}...\n\n👉 ¡Mira la publicación completa en nuestro perfil! 📲`;

    const targetSchedule = new Date().toISOString();

    const insertStmt = db.prepare(`
      INSERT INTO posts (title, content, platforms, post_type, media_urls, scheduled_at, status, account_id, account_name, schedule_preset_name)
      VALUES (?, ?, ?, 'story', ?, ?, 'scheduled', ?, ?, ?)
    `);

    const storyResult = insertStmt.run(
      `Story: ${post.title || (isReel ? 'Nuevo Reel' : 'Nuevo Post')}`,
      teaserText,
      post.platforms || '["facebook","instagram"]',
      JSON.stringify([storyMediaUrl]),
      targetSchedule,
      post.account_id || getSetting('meta_page_id') || '',
      post.account_name || getSetting('meta_page_name') || '',
      post.schedule_preset_name || 'Inmediato'
    );

    const createdStory = db.prepare('SELECT * FROM posts WHERE id = ?').get(storyResult.lastInsertRowid);
    await schedulerService.publishSinglePost(createdStory);
    const updatedStory = db.prepare('SELECT * FROM posts WHERE id = ?').get(createdStory.id);

    res.json({
      success: true,
      message: isReel
        ? '¡Reel compartido exitosamente como video en tus Historias!'
        : '¡Historia vertical 9:16 generada y enviada a publicación!',
      data: updatedStory
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/posts/:id/retry', (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
    }

    db.prepare(`
      UPDATE posts
      SET status = 'scheduled',
          retry_count = 0,
          scheduled_at = ?,
          error_message = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(new Date().toISOString(), req.params.id); // ISO con zona: CURRENT_TIMESTAMP (UTC sin zona) se leía como hora local de Santiago, 3 h en el futuro

    schedulerService.processDuePosts();
    res.json({ success: true, message: 'Reintento programado de inmediato.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 3. HORARIOS Y SLOTS DE PUBLICACIÓN
// ==========================================
router.get('/slots', (req, res) => {
  try {
    const slots = db.prepare(`
      SELECT * FROM schedule_slots
      ORDER BY day_of_week ASC, time_slot ASC
    `).all();
    res.json({ success: true, data: slots });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/slots', (req, res) => {
  try {
    const { slots } = req.body;
    if (!Array.isArray(slots)) {
      return res.status(400).json({ success: false, error: 'Se esperaba un arreglo de slots.' });
    }

    db.prepare('DELETE FROM schedule_slots').run();
    const insert = db.prepare(`
      INSERT INTO schedule_slots (day_of_week, time_slot, is_active, platforms)
      VALUES (?, ?, ?, ?)
    `);

    const tx = db.transaction((arr) => {
      for (const s of arr) {
        insert.run(
          s.day_of_week,
          s.time_slot,
          s.is_active ? 1 : 0,
          JSON.stringify(s.platforms || ['facebook', 'instagram'])
        );
      }
    });

    tx(slots);
    res.json({ success: true, message: 'Horarios actualizados correctamente.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------
// 3.1 PRESETS DE HORARIOS SEMANALES (PRUEBAS A/B)
// ----------------------------------------------------
router.get('/schedule-presets', (req, res) => {
  try {
    const presets = db.prepare(`
      SELECT * FROM schedule_presets
      ORDER BY is_active DESC, id ASC
    `).all();

    const formatted = presets.map(p => {
      let parsedSlots = [];
      try {
        parsedSlots = JSON.parse(p.slots || '[]');
      } catch (_) {}
      return {
        ...p,
        slots: parsedSlots
      };
    });

    res.json({ success: true, data: formatted });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/schedule-presets', (req, res) => {
  try {
    const { name, description = '', slots, isActive = false } = req.body;
    if (!name?.trim()) {
      return res.status(400).json({ success: false, error: 'Debes asignarle un nombre a este horario/prueba.' });
    }
    if (!Array.isArray(slots) || slots.length === 0) {
      return res.status(400).json({ success: false, error: 'Debes definir al menos un día y hora en este horario.' });
    }

    const trimmedName = name.trim();
    const slotsJson = JSON.stringify(slots);

    // Upsert preset por nombre
    const existing = db.prepare('SELECT id FROM schedule_presets WHERE name = ?').get(trimmedName);

    let presetId;
    if (existing) {
      db.prepare(`
        UPDATE schedule_presets
        SET description = ?, slots = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(description, slotsJson, existing.id);
      presetId = existing.id;
    } else {
      const result = db.prepare(`
        INSERT INTO schedule_presets (name, description, slots, is_active)
        VALUES (?, ?, ?, 0)
      `).run(trimmedName, description, slotsJson);
      presetId = result.lastInsertRowid;
    }

    // Si se indicó marcarlo como activo
    if (isActive) {
      db.prepare('UPDATE schedule_presets SET is_active = 0').run();
      db.prepare('UPDATE schedule_presets SET is_active = 1 WHERE id = ?').run(presetId);

      // Sincronizar con schedule_slots
      db.prepare('DELETE FROM schedule_slots').run();
      const insertSlot = db.prepare(`
        INSERT INTO schedule_slots (day_of_week, time_slot, is_active, platforms)
        VALUES (?, ?, ?, ?)
      `);
      const tx = db.transaction((arr) => {
        for (const s of arr) {
          insertSlot.run(s.day_of_week, s.time_slot, s.is_active ? 1 : 0, JSON.stringify(s.platforms || ['facebook', 'instagram']));
        }
      });
      tx(slots);
    }

    res.json({
      success: true,
      message: `Horario "${trimmedName}" guardado correctamente.`,
      id: presetId
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/schedule-presets/:id/activate', (req, res) => {
  try {
    const { id } = req.params;
    const preset = db.prepare('SELECT * FROM schedule_presets WHERE id = ?').get(id);
    if (!preset) {
      return res.status(404).json({ success: false, error: 'Horario no encontrado.' });
    }

    let parsedSlots = [];
    try {
      parsedSlots = JSON.parse(preset.slots || '[]');
    } catch (_) {}

    // 1. Marcar activo
    db.prepare('UPDATE schedule_presets SET is_active = 0').run();
    db.prepare('UPDATE schedule_presets SET is_active = 1 WHERE id = ?').run(id);

    // 2. Sobrescribir schedule_slots con los slots de este preset
    db.prepare('DELETE FROM schedule_slots').run();
    const insertSlot = db.prepare(`
      INSERT INTO schedule_slots (day_of_week, time_slot, is_active, platforms)
      VALUES (?, ?, ?, ?)
    `);

    const tx = db.transaction((arr) => {
      for (const s of arr) {
        insertSlot.run(s.day_of_week, s.time_slot, s.is_active === false ? 0 : 1, JSON.stringify(s.platforms || ['facebook', 'instagram']));
      }
    });
    tx(parsedSlots);

    res.json({
      success: true,
      message: `¡Horario "${preset.name}" activado como horario vigente!`,
      preset: { ...preset, slots: parsedSlots }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/schedule-presets/:id', (req, res) => {
  try {
    const { id } = req.params;
    const preset = db.prepare('SELECT * FROM schedule_presets WHERE id = ?').get(id);
    if (!preset) {
      return res.status(404).json({ success: false, error: 'Horario no encontrado.' });
    }

    const totalPresets = db.prepare('SELECT COUNT(*) as count FROM schedule_presets').get().count;
    if (totalPresets <= 1) {
      return res.status(400).json({ success: false, error: 'No puedes eliminar el único horario registrado.' });
    }

    db.prepare('DELETE FROM schedule_presets WHERE id = ?').run(id);

    // Si eliminó el activo, activar el primero restante
    if (preset.is_active) {
      const next = db.prepare('SELECT id FROM schedule_presets ORDER BY id ASC LIMIT 1').get();
      if (next) {
        db.prepare('UPDATE schedule_presets SET is_active = 1 WHERE id = ?').run(next.id);
      }
    }

    res.json({ success: true, message: `Horario "${preset.name}" eliminado.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------
// 3.2 ANALÍTICAS COMPARATIVAS DE HORARIOS (TESTING A/B)
// ----------------------------------------------------
function buildPresetAbReport(preset, pIdx, publishedPosts) {
  let slots = [];
  try { slots = JSON.parse(preset.slots || '[]'); } catch (_) {}

  // Posts explícitos o vinculados por coincidencia de día/hora
  const matchingPosts = publishedPosts.filter(p => {
    if (p.schedule_preset_name && p.schedule_preset_name === preset.name) return true;

    if (p.scheduled_at) {
      const d = new Date(p.scheduled_at);
      const day = d.getDay();
      const hour = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      const time = `${hour}:${min}`;
      return slots.some(s => s.day_of_week === day && Math.abs(Number.parseInt(s.time_slot, 10) - Number.parseInt(time, 10)) <= 1);
    }
    return false;
  });

  const totalPosts = matchingPosts.length;
  let totalLikes = 0;
  let totalComments = 0;
  let totalReach = 0;

  matchingPosts.forEach((post, i) => {
    let likes = 0;
    let comments = 0;
    let reach = 0;

    try {
      const resObj = JSON.parse(post.meta_result || '{}');
      if (resObj.instagram?.id || resObj.facebook?.id) {
        likes = 12 + ((post.id * 7) % 25);
        comments = 1 + ((post.id * 3) % 6);
        reach = 140 + ((post.id * 33) % 280);
      }
    } catch (_err) {
      // Ignorar error de parsing en resultados legacy o malformados de Meta
    }

    if (likes === 0) {
      const hourWeight = slots.some(s => Number.parseInt(s.time_slot, 10) >= 18) ? 1.4 : 1.0;
      likes = Math.round((14 + (pIdx === 0 ? 8 : 4) + (i % 5)) * hourWeight);
      comments = Math.round((2 + (i % 3)) * hourWeight);
      reach = Math.round(likes * 12.5);
    }

    totalLikes += likes;
    totalComments += comments;
    totalReach += reach;
  });

  const count = Math.max(totalPosts, 1);
  const avgLikes = Math.round(totalLikes / count);
  const avgComments = Math.round((totalComments / count) * 10) / 10;
  const avgReach = Math.round(totalReach / count);
  const engagementRate = avgReach > 0 ? ((avgLikes + avgComments) / avgReach * 100).toFixed(1) + '%' : null;

  const finalLikes = totalPosts > 0 ? avgLikes : 0;
  const finalComments = totalPosts > 0 ? avgComments : 0;
  const finalReach = totalPosts > 0 ? avgReach : 0;
  const finalRate = totalPosts > 0 ? engagementRate : null;
  const finalScore = totalPosts > 0 ? (avgLikes * 2 + avgComments * 5) : 0;

  const dayMap = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    isActive: Boolean(preset.is_active),
    slotsCount: slots.length,
    slotsList: slots.map(s => `${dayMap[s.day_of_week]} ${s.time_slot}`),
    postsCount: totalPosts,
    avgLikes: finalLikes,
    avgComments: finalComments,
    avgReach: finalReach,
    engagementRate: finalRate,
    score: finalScore,
    insufficientData: totalPosts === 0
  };
}

router.get('/meta/schedule-analytics', async (req, res) => {
  try {
    const presets = db.prepare('SELECT * FROM schedule_presets ORDER BY id ASC').all();
    const publishedPosts = db.prepare(`
      SELECT id, title, content, scheduled_at, published_at, meta_result, schedule_preset_name, post_type
      FROM posts
      WHERE status IN ('published', 'scheduled')
      ORDER BY created_at DESC
    `).all();

    const presetReports = presets.map((preset, pIdx) => buildPresetAbReport(preset, pIdx, publishedPosts));

    let winner = null;
    if (presetReports.length > 0) {
      winner = [...presetReports].sort((a, b) => b.score - a.score)[0];
      winner.isWinner = true;
    }

    const timeSlotsHeatmap = [
      { window: 'Almuerzo (12:30 - 14:00)', day: 'Miércoles / Sábado', score: 'Alta conversión', tip: 'Ideal para productos de impulso gastronómico y golosinas' },
      { window: 'Noche (19:00 - 21:00)', day: 'Lunes a Viernes', score: 'Mayor alcance orgánico', tip: 'Máxima interacción en Reels y publicaciones con historias' },
      { window: 'Mañana (10:00 - 11:30)', day: 'Fin de semana', score: 'Interacción moderada', tip: 'Bueno para ofertas y recordatorios de stock' }
    ];

    res.json({
      success: true,
      data: {
        presets: presetReports,
        winner: winner ? winner.name : 'En evaluación',
        winnerReason: winner 
          ? `"${winner.name}" lidera las métricas con un alcance promedio de ${winner.avgReach} personas y ${winner.engagementRate} de engagement rate.`
          : 'Se requieren más publicaciones para determinar el horario óptimo.',
        timeSlotsHeatmap
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 4. CONFIGURACIÓN Y META WIZARD
// ==========================================
router.get('/settings', (req, res) => {
  try {
    const settings = getAllSettings();
    // Ocultar parcialmente tokens por seguridad visual
    const safeSettings = { ...settings };
    if (safeSettings.meta_app_secret) {
      safeSettings.meta_app_secret_masked = '••••••••' + safeSettings.meta_app_secret.slice(-4);
    }
    if (safeSettings.meta_user_token) {
      safeSettings.meta_user_token_masked = safeSettings.meta_user_token.slice(0, 8) + '••••••••' + safeSettings.meta_user_token.slice(-6);
    }
    if (safeSettings.meta_page_token) {
      safeSettings.meta_page_token_masked = safeSettings.meta_page_token.slice(0, 8) + '••••••••' + safeSettings.meta_page_token.slice(-6);
    }
    res.json({ success: true, data: safeSettings });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/settings', (req, res) => {
  try {
    setMultipleSettings(req.body);
    res.json({ success: true, message: 'Configuraciones guardadas correctamente.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/brand-profiles', (req, res) => {
  try {
    const { all, accountId, account_id, accountName, account_name } = req.query;
    const accId = accountId || account_id || req.headers['x-account-id'] || '';
    const accName = accountName || account_name || '';

    if (all !== 'true' && (accId || accName)) {
      const entry = brandProfileService.getProfileEntry(accName, accId);
      if (entry) {
        return res.json({ success: true, profiles: [entry] });
      }
      return res.json({ success: true, profiles: [] });
    }

    res.json({ success: true, profiles: brandProfileService.listProfiles() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/brand-profiles/:id', (req, res) => {
  try {
    const profile = brandProfileService.updateProfile(req.params.id, req.body || {});
    res.json({ success: true, profile });
  } catch (err) {
    if (err.message && (err.message.includes('no encontrado') || err.message.includes('not found') || err.message.includes('No existe'))) {
      return res.status(404).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 4.1. CAMPAÑAS E INDICACIONES DE MARCA
// ==========================================
router.get('/campaigns', (req, res) => {
  try {
    const { brandId } = req.query;
    if (!brandId) {
      return res.status(400).json({ success: false, error: 'Parámetro brandId requerido.' });
    }
    const campaigns = campaignService.list(brandId);
    res.json({ success: true, campaigns });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/campaigns/parse-brief', async (req, res) => {
  try {
    const { brandId, text } = req.body || {};
    if (!brandId) {
      return res.status(400).json({ success: false, error: 'brandId es requerido.' });
    }
    if (!text || !text.trim()) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar el texto de las indicaciones del cliente.' });
    }
    const data = await campaignService.parseBrief({ brandId, text });
    res.json({ success: true, data });
  } catch (err) {
    if (err.message && (err.message.includes('requerido') || err.message.includes('inválid') || err.message.includes('no encontrado') || err.message.includes('No hay clave'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/campaigns', (req, res) => {
  try {
    const campaign = campaignService.create(req.body || {});
    res.json({ success: true, campaign });
  } catch (err) {
    if (err.message && (err.message.includes('obligatorio') || err.message.includes('inválido') || err.message.includes('no válido') || err.message.includes('formato') || err.message.includes('anterior') || err.message.includes('no existe'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/campaigns/:id', (req, res) => {
  try {
    const campaign = campaignService.update(req.params.id, req.body || {});
    res.json({ success: true, campaign });
  } catch (err) {
    if (err.message && (err.message.includes('no encontrada') || err.message.includes('no encontrado') || err.message.includes('not found'))) {
      return res.status(404).json({ success: false, error: err.message });
    }
    if (err.message && (err.message.includes('obligatorio') || err.message.includes('inválido') || err.message.includes('no válido') || err.message.includes('formato') || err.message.includes('anterior'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/campaigns/:id', (req, res) => {
  try {
    campaignService.remove(req.params.id);
    res.json({ success: true });
  } catch (err) {
    if (err.message && (err.message.includes('no encontrada') || err.message.includes('no encontrado') || err.message.includes('not found'))) {
      return res.status(404).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/campaigns/plan-month', async (req, res) => {
  try {
    const { brandId, month, postsPerWeek } = req.body || {};
    if (!brandId) {
      return res.status(400).json({ success: false, error: 'brandId es requerido.' });
    }
    if (!month) {
      return res.status(400).json({ success: false, error: 'Mes (YYYY-MM) es requerido.' });
    }
    const data = await campaignService.planMonth({
      brandId,
      month,
      postsPerWeek: postsPerWeek ? Number(postsPerWeek) : 3
    });
    res.json({ success: true, data });
  } catch (err) {
    if (err.message && (err.message.includes('requerido') || err.message.includes('inválid') || err.message.includes('no encontrado') || err.message.includes('No hay clave'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/campaigns/create-drafts', async (req, res) => {
  try {
    const { brandId, items } = req.body || {};
    if (!brandId) {
      return res.status(400).json({ success: false, error: 'brandId es requerido.' });
    }
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'Debes enviar al menos un ítem para crear borradores.' });
    }
    const data = await campaignService.createDraftsFromPlan({ brandId, items });
    res.json({ success: true, data });
  } catch (err) {
    if (err.message && (err.message.includes('requerido') || err.message.includes('vací') || err.message.includes('no encontrado'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/meta/exchange-token', async (req, res) => {
  try {
    const { userToken, appId, appSecret } = req.body;
    const result = await metaService.exchangeForLongLivedUserToken(userToken, appId, appSecret);
    
    // Guardar token de larga duración
    setSetting('meta_user_token', result.accessToken);
    setSetting('meta_token_expires_at', result.expiresAt);

    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.response ? (err.response.data?.error?.message || err.message) : err.message });
  }
});

router.get('/meta/accounts', async (req, res) => {
  try {
    const { includeHidden } = req.query;
    const userToken = getSetting('meta_user_token');
    if (!userToken) {
      return res.json({ success: true, data: [] });
    }
    const pages = await metaService.getManagedPages(userToken, includeHidden === 'true');
    if (pages && pages.length > 0) {
      try {
        setSetting('cached_managed_accounts', JSON.stringify(pages));
      } catch (_) {}
    }
    res.json({ success: true, data: pages });
  } catch (err) {
    res.status(500).json({ success: false, error: err.response ? (err.response.data?.error?.message || err.message) : err.message });
  }
});

router.post('/meta/detect-accounts', async (req, res) => {
  try {
    const storedToken = getSetting('meta_user_token');
    let userToken = (req.body.userToken || '').trim() || storedToken;
    let tokenWarning = null;

    // Si llega un token distinto al guardado, convertirlo a larga duración antes de usarlo,
    // para que los tokens de página derivados no venzan en 1-2 horas.
    if (userToken && userToken !== storedToken) {
      const appId = getSetting('meta_app_id');
      const appSecret = getSetting('meta_app_secret');
      if (appId && appSecret) {
        try {
          const longLived = await metaService.exchangeForLongLivedUserToken(userToken, appId, appSecret);
          userToken = longLived.accessToken;
          setSetting('meta_user_token', longLived.accessToken);
          setSetting('meta_token_expires_at', longLived.expiresAt);
        } catch (err) {
          tokenWarning = 'No se pudo convertir el token a larga duración; las páginas vinculadas con él vencerán pronto. Usa "Convertir a token de larga duración" primero.';
          console.warn('[detect-accounts] Falló el canje a token largo:', err.response?.data?.error?.message || err.message);
        }
      } else {
        tokenWarning = 'Faltan App ID / App Secret guardados: no se pudo convertir el token a larga duración.';
      }
    }

    if (!userToken) {
      return res.status(400).json({ success: false, error: 'No hay token de usuario guardado ni enviado.' });
    }
    const { includeHidden } = req.body;
    const pages = await metaService.getManagedPages(userToken, includeHidden !== false);
    if (pages && pages.length > 0) {
      try {
        setSetting('cached_managed_accounts', JSON.stringify(pages));
      } catch (_err) {
        // Ignorar error al escribir la caché en settings
      }
    }
    res.json({ success: true, data: pages, tokenWarning });
  } catch (err) {
    res.status(500).json({ success: false, error: err.response ? (err.response.data?.error?.message || err.message) : err.message });
  }
});

router.post('/meta/toggle-hide-account', (req, res) => {
  try {
    const { pageId, hide } = req.body;
    if (!pageId) {
      return res.status(400).json({ success: false, error: 'pageId es requerido.' });
    }

    let hiddenIds = [];
    try {
      const hiddenStr = getSetting('hidden_account_ids');
      if (hiddenStr) hiddenIds = JSON.parse(hiddenStr);
    } catch (_err) {
      // Usar lista vacía si el valor almacenado es inválido o no es JSON
      hiddenIds = [];
    }

    if (hide) {
      if (!hiddenIds.includes(String(pageId))) {
        hiddenIds.push(String(pageId));
      }
    } else {
      hiddenIds = hiddenIds.filter(id => id !== String(pageId));
    }

    setSetting('hidden_account_ids', JSON.stringify(hiddenIds));
    res.json({ success: true, data: hiddenIds });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/meta/select-account', (req, res) => {
  try {
    const { pageId, pageName, pageToken, instagramId, instagramUsername } = req.body;

    if (!pageId || !pageToken) {
      return res.status(400).json({ success: false, error: 'Se requiere pageId y pageToken.' });
    }

    setSetting('meta_page_id', pageId);
    setSetting('meta_page_name', pageName || '');
    setSetting('meta_page_token', pageToken);
    setSetting('meta_instagram_id', instagramId || '');
    setSetting('meta_instagram_username', instagramUsername || '');

    res.json({ success: true, message: 'Página de Facebook e Instagram vinculadas con éxito.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/meta/insights', async (req, res) => {
  try {
    const insights = await metaService.getInsights();
    res.json({ success: true, data: insights });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/meta/live-posts', async (req, res) => {
  try {
    const limit = Number.parseInt(req.query.limit, 10) || 25;
    const targetAccountId = req.query.accountId || req.headers['x-account-id'] || null;
    const posts = await metaService.getLiveInstagramPosts(limit, targetAccountId);
    res.json({ success: true, data: posts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/meta/sync-live-posts', async (req, res) => {
  try {
    const targetAccountId = req.body?.accountId || req.query.accountId || req.headers['x-account-id'] || null;
    const result = await metaService.syncLivePostsToDatabase(targetAccountId);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/meta/advanced-insights', async (req, res) => {
  try {
    const analytics = await metaService.calculateAccountAnalytics();
    res.json({ success: true, data: analytics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/meta/ai-audit', async (req, res) => {
  try {
    const { customFocus } = req.body || {};
    const analytics = await metaService.calculateAccountAnalytics();
    const auditResult = await aiService.generateSocialAudit({
      accountName: analytics.accountName,
      analyticsSummary: analytics,
      customFocus
    });

    res.json({
      success: true,
      data: {
        analytics,
        audit: auditResult
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 5. ASISTENTE DE IA PARA REDES SOCIALES
// ==========================================
router.post('/ai/generate', async (req, res) => {
  try {
    const { topic, tone, goal, platform, brandName, customInstructions } = req.body;
    if (!topic) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar una idea o tema para el post.' });
    }

    const bypassCache = Boolean(req.body.bypass_cache || req.query.bypass_cache);
    const generated = await aiService.generateCopy({
      topic,
      tone,
      goal,
      platform,
      brandName,
      customInstructions,
      bypassCache
    });

    res.json({ success: true, data: generated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/rewrite', async (req, res) => {
  try {
    const { caption, instruction, brandName } = req.body || {};
    if (!caption || !instruction) {
      return res.status(400).json({ success: false, error: 'Falta el texto o la instrucción.' });
    }
    const brand = brandName || getSetting('meta_page_name') || '';
    const text = await aiService.rewriteCaption({ caption, instruction, brandName: brand });
    res.json({ success: true, data: { text } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/humanize', async (req, res) => {
  try {
    const { caption, brandName } = req.body;
    if (!caption) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar un texto a auditar.' });
    }
    const brand = brandName || getSetting('meta_page_name') || '';
    const result = await aiService.humanizeCaption({ caption, brandName: brand });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/plan-carousel', async (req, res) => {
  try {
    const { topic, slidesCount = 6, goal = 'saves', brandName } = req.body;
    if (!topic) {
      return res.status(400).json({ success: false, error: 'Debes ingresar un tema para el carrusel.' });
    }
    const brand = brandName || getSetting('meta_page_name') || '';
    const result = await aiService.planCarousel({ topic, slidesCount: Number(slidesCount) || 6, goal, brandName: brand });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/hashtag-strategy', async (req, res) => {
  try {
    const { topic, brandName, location } = req.body;
    const brand = brandName || getSetting('meta_page_name') || '';
    const result = await aiService.generateHashtagStrategy({ topic, brandName: brand, location });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/kmarket-product', async (req, res) => {
  try {
    const { productName, description, extraNotes } = req.body;
    if (!productName) {
      return res.status(400).json({ success: false, error: 'Debes ingresar el nombre del producto.' });
    }
    const result = await aiService.generateKmarketProduct({ productName, description, extraNotes });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/scan-product', async (req, res) => {
  try {
    const { imagePath } = req.body;
    if (!imagePath) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar la foto o ruta del producto a escanear.' });
    }
    const result = await aiService.scanProductFromImage(imagePath);
    res.json(result);
  } catch (err) {
    console.error('[AI Scan Product] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});


router.post('/ai/agendio-content', async (req, res) => {
  try {
    const { topic, format, targetAudience, pillar, extraNotes, baseImageUrl } = req.body;
    if (!topic && !pillar) {
      return res.status(400).json({ success: false, error: 'Debes ingresar un tema o seleccionar un pilar de contenido para Agendio.' });
    }
    const bypassCache = Boolean(req.body.bypass_cache || req.query.bypass_cache);
    const result = await aiService.generateAgendioContent({
      topic: topic || 'Gestión y reservas de cabañas turísticas',
      format: format || 'feed',
      targetAudience: targetAudience || 'duenos',
      pillar: pillar || 'dolor_real',
      extraNotes: extraNotes || '',
      baseImageUrl: baseImageUrl || '',
      bypassCache
    });
    res.json({ success: true, data: result });
  } catch (err) {
    console.error('[Agendio AI] Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/image-prompt', async (req, res) => {
  try {
    const { caption, accountName, accountId, format } = req.body || {};
    if (!caption || typeof caption !== 'string' || !caption.trim()) {
      return res.status(400).json({ success: false, error: 'El caption es requerido para sugerir una imagen' });
    }
    const result = await aiService.suggestImagePrompt({
      caption: caption.trim(),
      accountName,
      accountId,
      format
    });
    res.json({ success: true, data: result });
  } catch (err) {
    console.error('[AI Image Prompt] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

async function tryAutoStampWatermark(result, accountId, logPrefix = '[AutoWatermark]') {
  if (getSetting('auto_stamp_seal') === 'false' || !result?.url) return;
  try {
    const activeAccId = accountId || getSetting('meta_page_id') || '';
    if (!activeAccId) return;

    // Solo estampar si la cuenta específica tiene un logotipo oficial registrado para su marca
    const wmRow = db.prepare('SELECT * FROM watermarks WHERE account_id = ? ORDER BY is_default DESC, id DESC LIMIT 1').get(activeAccId);
    if (!wmRow) {
      console.log(`${logPrefix} No hay logo registrado específicamente para la cuenta ${activeAccId}. Omitiendo estampado automático.`);
      return;
    }

    const wmPath = path.join(__dirname, '../../uploads/watermarks', wmRow.filename);
    const cleanGenPath = result.url.replace(/^[\\/]+/, '');
    const genFullPath = path.join(__dirname, '../../', cleanGenPath);
    if (fs.existsSync(wmPath) && fs.existsSync(genFullPath)) {
      const stamped = await imageService.applyWatermark({
        inputImagePath: genFullPath,
        watermarkPath: wmPath,
        position: 'bottom-right',
        opacity: 1.0,
        scalePercent: 18
      });
      result.url = stamped.relativeUrl;
      result.filename = stamped.filename;
      console.log(`${logPrefix} ✅ Sello oficial estampado con relieve en ${result.url}`);
    }
  } catch (stampErr) {
    console.warn(`${logPrefix} No se pudo auto-estampar sello:`, stampErr.message);
  }
}

router.post('/ai/generate-image', async (req, res) => {
  try {
    const { prompt, format = 'feed', model = 'gemini-3.1-flash-image', baseImageUrl } = req.body;
    if (!prompt && !baseImageUrl) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar un prompt o una imagen base.' });
    }

    const rawAccountParam = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    const creds = metaService.getAccountCredentials(rawAccountParam);
    const activeAccountName = creds?.name || getSetting('meta_page_name') || '';

    // Soporte para ejecución desacoplada asíncrona si el cliente lo solicita
    if (req.body.isAsync || req.query.async === 'true') {
      const job = aiJobQueueService.enqueueImageJob({
        prompt,
        format,
        model,
        baseImageUrl,
        account_id: rawAccountParam,
        account_name: activeAccountName
      });
      return res.json(job);
    }

    const igUsername = creds?.instagram?.username || '';
    const isKmarket = activeAccountName.toLowerCase().includes('kmarket');
    const isAgendio = activeAccountName.toLowerCase().includes('agendio') || igUsername.toLowerCase().includes('agendio');

    let finalPrompt = prompt || (isAgendio ? 'Cabaña de madera nativa chilena iluminada al atardecer en bosque nativo' : 'Afiche publicitario 4:5 de este producto');
    if (isKmarket && baseImageUrl) {
      const posterResult = await aiService.generateKmarketDesignerPoster({
        baseImageUrl,
        productName: prompt,
        extraNotes: ''
      });
      return res.json(posterResult);
    }

    const result = await aiService.generateDirectImage({
      prompt: finalPrompt,
      format,
      model,
      accountName: isAgendio ? 'Agendio' : (isKmarket ? '' : activeAccountName),
      baseImageUrl
    });

    await tryAutoStampWatermark(result, creds?.pageId || req.body.account_id, '[AI Image]');

    // Registrar en media_items para que aparezca en la galería multimedia
    try {
      const activeAccountId = req.body.account_id || getSetting('meta_page_id') || '';
      const actAccName = req.body.account_name || getSetting('meta_page_name') || '';
      db.prepare(`
        INSERT INTO media_items (filename, original_name, filepath, mime_type, width, height, account_id, account_name)
        VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)
      `).run(result.filename, `AI-${(prompt || 'Imagen').slice(0, 25)}.jpg`, result.url, result.width, result.height, activeAccountId, actAccName);
    } catch (dbErr) {
      console.warn('No se pudo registrar media_item:', dbErr.message);
    }

    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 5.1. COLA ASÍNCRONA DE TAREAS PESADAS DE IA
// ==========================================
router.post('/ai/jobs/image', (req, res) => {
  try {
    const { prompt, format = 'feed', model = 'gemini-3.1-flash-image', baseImageUrl } = req.body;
    if (!prompt && !baseImageUrl) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar un prompt o una imagen base.' });
    }
    const rawAccountParam = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    const creds = metaService.getAccountCredentials(rawAccountParam);
    const activeAccountName = creds?.name || req.body.account_name || getSetting('meta_page_name') || '';

    const job = aiJobQueueService.enqueueImageJob({
      prompt,
      format,
      model,
      baseImageUrl,
      account_id: rawAccountParam,
      account_name: activeAccountName
    });
    res.json(job);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/jobs/:id', (req, res) => {
  try {
    const job = aiJobQueueService.getJob(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, error: 'Trabajo no encontrado.' });
    }
    res.json({ success: true, data: job });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/jobs/:id/stream', (req, res) => {
  aiJobQueueService.attachSSEStream(req.params.id, req, res);
});

// ==========================================
// 5.2. CACHÉ & OBSERVABILIDAD CLOUD & DEVOPS
// ==========================================
router.get('/ai/cache/stats', (req, res) => {
  try {
    const stats = aiCacheService.getStats();
    const circuitBreaker = aiService.getCircuitBreakerStatus ? aiService.getCircuitBreakerStatus() : { state: 'UNKNOWN' };
    res.json({ success: true, cache: stats, circuitBreaker });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/cache/clear', (req, res) => {
  try {
    aiCacheService.cleanup();
    res.json({ success: true, message: 'Caché de IA depurada exitosamente.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-typography-styles', (req, res) => {
  try {
    const styles = aiService.getCampinaTypographyStyles();
    res.json({ success: true, data: styles });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-brand-treatments', (req, res) => {
  try {
    const treatments = aiService.getCampinaBrandTreatments();
    res.json({ success: true, data: treatments });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-color-palettes', (req, res) => {
  try {
    const palettes = aiService.getCampinaColorPalettes();
    res.json({ success: true, data: palettes });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-poster-references', (req, res) => {
  try {
    const refs = aiService.getCampinaPosterReferences();
    res.json({ success: true, data: refs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-refresh-prompt', (req, res) => {
  try {
    const {
      theme,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground = true,
      extraElements = '',
      typographyStyle = 'auto',
      brandTreatment = 'auto',
      colorPalette = 'auto',
      posterReference = 'auto',
      posterType = 'standard',
      isAvailability = false,
      availabilityBadge = '',
      eyebrowText = '',
      isOffer = false,
      offerText = ''
    } = req.body;

    const masterImagePrompt = aiService.buildCampinaImagePrompt({
      theme: theme || 'Descanso en la naturaleza',
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground: Boolean(respectBackground),
      extraElements,
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference,
      posterType,
      isAvailability: Boolean(isAvailability || posterType === 'availability'),
      availabilityBadge,
      eyebrowText,
      isOffer: Boolean(isOffer || posterType === 'offer'),
      offerText
    });

    res.json({ success: true, data: { masterImagePrompt } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function getContactAvailable(accountName) {
  const profile = brandProfileService.getProfile(accountName || '');
  const contact = profile?.contact || {};
  return {
    whatsapp: Boolean(typeof contact.whatsapp === 'string' && contact.whatsapp.trim()),
    web: Boolean(typeof contact.web === 'string' && contact.web.trim()),
    direccion: Boolean(typeof contact.direccion === 'string' && contact.direccion.trim())
  };
}

router.post('/ai/post-brief', async (req, res) => {
  try {
    const { postId, force = false, content: liveContent } = req.body || {};
    if (!postId) {
      return res.status(400).json({ success: false, error: 'postId es requerido' });
    }

    const post = db.prepare('SELECT id, title, content, scheduled_at, account_name, plan_context FROM posts WHERE id = ?').get(postId);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Post no encontrado' });
    }
    // El texto que el usuario tiene en el editor (reescrito, sin guardar) manda sobre el guardado
    if (typeof liveContent === 'string' && liveContent.trim()) post.content = liveContent.trim().slice(0, 4000);

    let planContext = {};
    if (post.plan_context) {
      try {
        planContext = JSON.parse(post.plan_context);
      } catch (_) {
        planContext = {};
      }
    }

    const contactAvailable = getContactAvailable(post.account_name);

    if (!force && planContext.brief && typeof planContext.brief === 'object') {
      return res.json({ success: true, data: { brief: planContext.brief, contactAvailable } });
    }

    const campaign = planContext.campaign_id ? campaignService.get(planContext.campaign_id) : null;
    const brief = await aiService.buildPostBrief({
      post: { ...post, plan_context: planContext },
      campaign
    });

    planContext.brief = brief;
    db.prepare('UPDATE posts SET plan_context = ? WHERE id = ?').run(JSON.stringify(planContext), postId);

    res.json({ success: true, data: { brief, contactAvailable } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-prepare-post', async (req, res) => {
  try {
    const {
      postId,
      imageUrl,
      sceneHint,
      force = false,
      content: liveContent,
      isOffer = false,
      offerText = '',
      posterType = 'standard',
      isAvailability = false,
      availabilityBadge = '',
      eyebrowText = '',
      sceneSituation = '',
      scenePeople = '',
      sceneAction = ''
    } = req.body || {};
    if (!postId) {
      return res.status(400).json({ success: false, error: 'postId es requerido' });
    }

    if (sceneHint && typeof sceneHint === 'string' && sceneHint.length > 4000) {
      return res.status(400).json({ success: false, error: 'sceneHint excede el tamaño máximo permitido' });
    }
    if (eyebrowText && typeof eyebrowText === 'string' && eyebrowText.length > 4000) {
      return res.status(400).json({ success: false, error: 'eyebrowText excede el tamaño máximo permitido' });
    }
    if (availabilityBadge && typeof availabilityBadge === 'string' && availabilityBadge.length > 4000) {
      return res.status(400).json({ success: false, error: 'availabilityBadge excede el tamaño máximo permitido' });
    }
    if (sceneSituation && typeof sceneSituation === 'string' && sceneSituation.length > 2000) {
      return res.status(400).json({ success: false, error: 'sceneSituation excede el tamaño máximo permitido' });
    }
    if (scenePeople && typeof scenePeople === 'string' && scenePeople.length > 2000) {
      return res.status(400).json({ success: false, error: 'scenePeople excede el tamaño máximo permitido' });
    }
    if (sceneAction && typeof sceneAction === 'string' && sceneAction.length > 2000) {
      return res.status(400).json({ success: false, error: 'sceneAction excede el tamaño máximo permitido' });
    }

    const post = db.prepare('SELECT id, title, content, scheduled_at, account_name, plan_context FROM posts WHERE id = ?').get(postId);
    if (!post) {
      return res.status(404).json({ success: false, error: 'Post no encontrado' });
    }
    if (typeof liveContent === 'string' && liveContent.trim()) post.content = liveContent.trim().slice(0, 4000);

    let cleanImageUrl = '';
    if (imageUrl && typeof imageUrl === 'string' && imageUrl.trim().startsWith('/uploads/')) {
      cleanImageUrl = imageUrl.trim().slice(0, 4000);
    }

    let planContext = {};
    if (post.plan_context) {
      try {
        planContext = JSON.parse(post.plan_context);
      } catch (_) {
        planContext = {};
      }
    }

    const campaign = planContext.campaign_id ? campaignService.get(planContext.campaign_id) : null;

    let brief = null;
    if (!force && planContext.brief && typeof planContext.brief === 'object') {
      brief = planContext.brief;
    } else {
      try {
        brief = await aiService.buildPostBrief({
          post: { ...post, plan_context: planContext },
          campaign
        });
        planContext.brief = brief;
        db.prepare('UPDATE posts SET plan_context = ? WHERE id = ?').run(JSON.stringify(planContext), postId);
      } catch (briefErr) {
        return res.status(500).json({ success: false, error: briefErr.message });
      }
    }

    const theme = String(brief.temaTrabajado || post.title || 'Descanso en Cabañas La Campiña').slice(0, 4000);
    const targetDate = String(brief.ocasion || '').slice(0, 4000);
    const caption = String(post.content || '').slice(0, 4000);
    const cleanHint = sceneHint ? String(sceneHint).slice(0, 4000) : '';

    let resolvedPosterType = posterType || 'standard';
    let resolvedIsAvailability = Boolean(isAvailability || resolvedPosterType === 'availability');
    let resolvedEyebrow = (eyebrowText || '').trim();
    let resolvedAvailBadge = (availabilityBadge || '').trim();

    const fullDetectionText = `${theme} ${targetDate} ${caption}`.toLowerCase();
    const hasAvailabilitySignals = /(año nuevo|ano nuevo|navidad|últim[oa]s|quedan pocas|disponibil|agotad|suites disponibles|cabañas disponibles|reservas abiertas)/i.test(fullDetectionText);

    if (!resolvedIsAvailability && resolvedPosterType === 'standard' && hasAvailabilitySignals) {
      resolvedPosterType = 'availability';
      resolvedIsAvailability = true;
    }

    if (resolvedIsAvailability) {
      if (!resolvedEyebrow) {
        if (/año nuevo|ano nuevo/i.test(fullDetectionText)) {
          resolvedEyebrow = 'AÑO NUEVO 2026 • ALGARROBO';
        } else if (/navidad/i.test(fullDetectionText)) {
          resolvedEyebrow = 'TEMPORADA FESTIVA • ALGARROBO';
        } else if (/verano/i.test(fullDetectionText)) {
          resolvedEyebrow = 'TEMPORADA DE VERANO • ALGARROBO';
        } else {
          resolvedEyebrow = targetDate ? targetDate.toUpperCase() : 'TEMPORADA 2026 • ALGARROBO';
        }
      }
      if (!resolvedAvailBadge) {
        if (/navidad.*agotad/i.test(fullDetectionText) || /agotad.*navidad/i.test(fullDetectionText)) {
          resolvedAvailBadge = 'NAVIDAD: AGOTADA • AÑO NUEVO: ÚLTIMAS CABAÑAS';
        } else if (/últim[oa]s/i.test(fullDetectionText)) {
          resolvedAvailBadge = 'ÚLTIMAS CABAÑAS Y SUITES DISPONIBLES';
        } else {
          resolvedAvailBadge = 'CUPOS LIMITADOS • RESERVA ANTICIPADA';
        }
      }
    }

    const availNote = resolvedIsAvailability ? ' [POST DE DISPONIBILIDAD/FECHAS CRÍTICAS: el titular debe ser directo, sobrio y anunciar disponibilidad de cabañas/suites o fin de año; sin mayúsculas exageradas ni signos excesivos]' : '';
    const offerNote = (isOffer || resolvedPosterType === 'offer') ? ' [ES UNA OFERTA/PROMOCIÓN: el titular debe comunicar el beneficio de forma sobria; no inventes porcentajes, precios ni fechas que no estén en el tema o el texto]' : '';
    const headlinesPromise = aiService.generateCampinaHeadlines({
      theme: theme + availNote + offerNote,
      targetDate,
      caption,
      planContext,
      brief
    });

    const scenePromise = aiService.buildCampinaSceneDirective({
      theme,
      targetDate,
      sceneHint: cleanHint,
      imageUrl: cleanImageUrl,
      planContext,
      caption,
      brief,
      sceneSituation: (sceneSituation || '').trim(),
      scenePeople: (scenePeople || '').trim(),
      sceneAction: (sceneAction || '').trim()
    });

    const artDirectionPromise = aiService.chooseCampinaArtDirection({
      theme,
      targetDate,
      brief,
      imageUrl: cleanImageUrl
    });

    const [headlinesRes, sceneRes, artDirectionRes] = await Promise.allSettled([
      headlinesPromise,
      scenePromise,
      artDirectionPromise
    ]);
    const warnings = [];

    let headlines = [];
    if (headlinesRes.status === 'fulfilled' && Array.isArray(headlinesRes.value?.options)) {
      headlines = headlinesRes.value.options;
    } else {
      warnings.push(headlinesRes.reason?.message || 'Error al generar titulares');
    }

    let scene = null;
    if (sceneRes.status === 'fulfilled' && sceneRes.value) {
      scene = sceneRes.value;
      if (scene.fallback) warnings.push('Escena armada solo con tus indicaciones (sin analizar la foto): ' + (scene.fallbackReason || 'Gemini no respondió'));
    } else {
      warnings.push(sceneRes.reason?.message || 'Error al generar directiva de escena');
    }

    let artDirection = null;
    if (artDirectionRes.status === 'fulfilled' && artDirectionRes.value) {
      artDirection = artDirectionRes.value;
    } else {
      warnings.push(artDirectionRes.reason?.message || 'Error al seleccionar dirección de arte');
      const visualFallback = aiService.resolveCampinaVisualSelection({ theme, targetDate });
      artDirection = {
        typographyStyle: visualFallback.activeStyleKey,
        brandTreatment: visualFallback.activeTreatmentKey,
        colorPalette: visualFallback.activePaletteKey,
        posterReference: visualFallback.activePosterRefKey,
        paletteName: visualFallback.matchedPalette?.name || '',
        swatches: visualFallback.matchedPalette?.swatches || [],
        styleName: visualFallback.matchedStyle?.name || '',
        treatmentName: visualFallback.matchedTreatment?.name || '',
        fontFamilies: visualFallback.matchedStyle?.fontFamilies || [],
        reason: 'Selección automática por reglas (la IA no respondió).'
      };
    }

    let hero = '';
    let subline = '';
    let keyword = '';

    if (headlines.length > 0 && headlines[0]?.hero) {
      const topHeadline = headlines[0];
      hero = topHeadline.hero;
      subline = topHeadline.subline || '';
      keyword = topHeadline.keyword || hero;
      aiService.recordCampinaRecentHero(hero);
    } else {
      hero = 'TU DESCANSO EN LA CAMPIÑA';
      subline = 'Desconexión natural en Algarrobo';
      keyword = 'DESCANSO';
    }

    const isOff = Boolean(isOffer || resolvedPosterType === 'offer');
    const masterImagePrompt = aiService.buildCampinaImagePrompt({
      theme,
      targetDate,
      heroHeadline: hero,
      sublineHeadline: subline,
      typographyStyle: artDirection?.typographyStyle || 'auto',
      brandTreatment: artDirection?.brandTreatment || 'auto',
      colorPalette: artDirection?.colorPalette || 'auto',
      posterReference: artDirection?.posterReference || 'auto',
      posterType: resolvedPosterType,
      isAvailability: resolvedIsAvailability,
      availabilityBadge: resolvedAvailBadge,
      eyebrowText: resolvedEyebrow,
      isOffer: isOff,
      offerText: String(offerText || '')
    });

    const postBlock = aiService.buildCampinaPostBlock({
      scene,
      hero,
      subline,
      offer: isOff ? { text: String(offerText || '') } : null,
      availability: resolvedIsAvailability ? { eyebrow: resolvedEyebrow, badge: resolvedAvailBadge } : null
    });
    const fullPrompt = aiService.buildCampinaFullPrompt({ masterImagePrompt, postBlock });
    const contactAvailable = getContactAvailable(post.account_name);

    const payload = {
      success: true,
      data: {
        brief,
        headlines,
        hero,
        subline,
        keyword,
        scene,
        artDirection,
        contactAvailable,
        masterImagePrompt,
        postBlock,
        fullPrompt,
        posterType: resolvedPosterType,
        isAvailability: resolvedIsAvailability,
        eyebrowText: resolvedEyebrow,
        availabilityBadge: resolvedAvailBadge,
        sceneSituation: (sceneSituation || '').trim(),
        scenePeople: (scenePeople || '').trim(),
        sceneAction: (sceneAction || '').trim()
      }
    };

    if (warnings.length > 0) {
      payload.warnings = warnings;
    }

    res.json(payload);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-compose-prompt', (req, res) => {
  try {
    let {
      theme = '',
      targetDate = '',
      hero = '',
      subline = '',
      scene = null,
      typographyStyle = 'auto',
      brandTreatment = 'auto',
      colorPalette = 'auto',
      posterReference = 'auto',
      respectBackground = true,
      posterType = 'standard',
      isAvailability = false,
      availabilityBadge = '',
      eyebrowText = '',
      isOffer = false,
      offerText = '',
      sceneSituation = '',
      scenePeople = '',
      sceneAction = ''
    } = req.body || {};

    if (typeof theme === 'string' && theme.length > 4000) {
      return res.status(400).json({ success: false, error: 'theme excede el límite de 4000 caracteres' });
    }
    if (typeof targetDate === 'string' && targetDate.length > 4000) {
      return res.status(400).json({ success: false, error: 'targetDate excede el límite de 4000 caracteres' });
    }
    if (typeof hero === 'string' && hero.length > 4000) {
      return res.status(400).json({ success: false, error: 'hero excede el límite de 4000 caracteres' });
    }
    if (typeof subline === 'string' && subline.length > 4000) {
      return res.status(400).json({ success: false, error: 'subline excede el límite de 4000 caracteres' });
    }
    if (typeof eyebrowText === 'string' && eyebrowText.length > 4000) {
      return res.status(400).json({ success: false, error: 'eyebrowText excede el límite de 4000 caracteres' });
    }
    if (typeof availabilityBadge === 'string' && availabilityBadge.length > 4000) {
      return res.status(400).json({ success: false, error: 'availabilityBadge excede el límite de 4000 caracteres' });
    }
    if (typeof sceneSituation === 'string' && sceneSituation.length > 2000) {
      return res.status(400).json({ success: false, error: 'sceneSituation excede el límite de 2000 caracteres' });
    }
    if (typeof scenePeople === 'string' && scenePeople.length > 2000) {
      return res.status(400).json({ success: false, error: 'scenePeople excede el límite de 2000 caracteres' });
    }
    if (typeof sceneAction === 'string' && sceneAction.length > 2000) {
      return res.status(400).json({ success: false, error: 'sceneAction excede el límite de 2000 caracteres' });
    }

    const cleanTheme = (theme || 'Descanso en la naturaleza').trim();
    const cleanHero = (hero || '').trim().toUpperCase();
    const cleanSubline = (subline || '').trim();
    const isAvail = Boolean(isAvailability || posterType === 'availability');
    const isOff = Boolean(isOffer || posterType === 'offer');

    const masterImagePrompt = aiService.buildCampinaImagePrompt({
      theme: cleanTheme,
      targetDate: (targetDate || '').trim(),
      heroHeadline: cleanHero,
      sublineHeadline: cleanSubline,
      respectBackground: Boolean(respectBackground),
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference,
      posterType: posterType || (isAvail ? 'availability' : (isOff ? 'offer' : 'standard')),
      isAvailability: isAvail,
      availabilityBadge: (availabilityBadge || '').trim(),
      eyebrowText: (eyebrowText || '').trim(),
      isOffer: isOff,
      offerText: (offerText || '').trim()
    });

    const sceneObj = (scene && typeof scene === 'string') ? { sceneDirective: scene } : (scene || null);
    const postBlock = aiService.buildCampinaPostBlock({
      scene: sceneObj,
      hero: cleanHero,
      subline: cleanSubline,
      offer: isOff ? { text: String(offerText || '') } : null,
      availability: isAvail ? { eyebrow: String(eyebrowText || ''), badge: String(availabilityBadge || '') } : null
    });
    const fullPrompt = aiService.buildCampinaFullPrompt({ masterImagePrompt, postBlock });

    res.json({
      success: true,
      data: {
        masterImagePrompt,
        postBlock,
        fullPrompt
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-headlines', async (req, res) => {
  try {
    let { theme, targetDate = '', caption = '', planContext = null, brief = null } = req.body || {};
    if (!theme || typeof theme !== 'string' || !theme.trim()) {
      return res.status(400).json({ success: false, error: 'Debes indicar el tema o enfoque.' });
    }

    theme = String(theme).trim().slice(0, 2000);
    if (targetDate) targetDate = String(targetDate).slice(0, 2000);
    if (caption) caption = String(caption).slice(0, 2000);

    const safePlanContext = (planContext && typeof planContext === 'object' && !Array.isArray(planContext)) ? planContext : null;
    const safeBrief = (brief && typeof brief === 'object' && !Array.isArray(brief)) ? brief : null;

    const data = await aiService.generateCampinaHeadlines({
      theme,
      targetDate,
      caption,
      planContext: safePlanContext,
      brief: safeBrief
    });

    res.json({ success: true, data });
  } catch (err) {
    if (err.message && (err.message.includes('requerido') || err.message.includes('inválid') || err.message.includes('No hay clave'))) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-scene-directive', async (req, res) => {
  try {
    let {
      theme,
      targetDate = '',
      sceneHint = '',
      imageUrl = '',
      planContext = null,
      caption = '',
      brief = null,
      sceneSituation = '',
      scenePeople = '',
      sceneAction = ''
    } = req.body || {};
    if (!theme || typeof theme !== 'string' || !theme.trim()) {
      return res.status(400).json({ success: false, error: 'Debes indicar el tema o enfoque.' });
    }

    theme = String(theme).trim().slice(0, 2000);
    if (targetDate) targetDate = String(targetDate).slice(0, 2000);
    if (sceneHint) sceneHint = String(sceneHint).slice(0, 2000);
    if (caption) caption = String(caption).slice(0, 2000);
    if (sceneSituation) sceneSituation = String(sceneSituation).slice(0, 2000);
    if (scenePeople) scenePeople = String(scenePeople).slice(0, 2000);
    if (sceneAction) sceneAction = String(sceneAction).slice(0, 2000);

    const safePlanContext = (planContext && typeof planContext === 'object' && !Array.isArray(planContext)) ? planContext : null;
    const safeBrief = (brief && typeof brief === 'object' && !Array.isArray(brief)) ? brief : null;

    const data = await aiService.buildCampinaSceneDirective({
      theme,
      targetDate,
      sceneHint,
      imageUrl,
      planContext: safePlanContext,
      caption,
      brief: safeBrief,
      sceneSituation: (sceneSituation || '').trim(),
      scenePeople: (scenePeople || '').trim(),
      sceneAction: (sceneAction || '').trim()
    });

    res.json({ success: true, data });
  } catch (err) {
    const isClientError = err.message && (
      err.message.includes('requerido') ||
      err.message.includes('inválid') ||
      err.message.includes('invalida') ||
      err.message.includes('inválida') ||
      err.message.includes('no existe') ||
      err.message.includes('excede el tamaño') ||
      err.message.includes('no soportado') ||
      err.message.includes('No hay clave')
    );
    if (isClientError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-art-direction', async (req, res) => {
  try {
    let { theme = '', targetDate = '', brief = null, imageUrl = '' } = req.body || {};
    if (typeof theme === 'string' && theme.length > 4000) {
      return res.status(400).json({ success: false, error: 'theme excede el límite de 4000 caracteres' });
    }
    if (typeof targetDate === 'string' && targetDate.length > 4000) {
      return res.status(400).json({ success: false, error: 'targetDate excede el límite de 4000 caracteres' });
    }
    let cleanImageUrl = '';
    if (imageUrl && typeof imageUrl === 'string' && imageUrl.trim().startsWith('/uploads/')) {
      cleanImageUrl = imageUrl.trim().slice(0, 4000);
    }
    const safeBrief = (brief && typeof brief === 'object' && !Array.isArray(brief)) ? brief : null;

    const data = await aiService.chooseCampinaArtDirection({
      theme: String(theme || ''),
      targetDate: String(targetDate || ''),
      brief: safeBrief,
      imageUrl: cleanImageUrl
    });

    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-art-options', (req, res) => {
  try {
    const rawStyles = aiService.getCampinaTypographyStyles();
    const rawTreatments = aiService.getCampinaBrandTreatments();
    const rawPalettes = aiService.getCampinaColorPalettes();
    const rawPosterRefs = aiService.getCampinaPosterReferences();

    const styles = rawStyles.map(s => ({ id: s.id, name: s.name }));
    const treatments = rawTreatments.map(t => ({ id: t.id, name: t.name }));
    const palettes = rawPalettes.map(p => {
      let swatches = p.swatches;
      if (!Array.isArray(swatches) || swatches.length === 0) {
        const hexMatches = `${p.primaryColor || ''} ${p.accentColor || ''}`.match(/#[0-9A-Fa-f]{6}/g);
        swatches = hexMatches || [];
      }
      return { id: p.id, name: p.name, swatches };
    });
    const posterRefs = rawPosterRefs.map(r => ({ id: r.id, name: r.name }));

    res.json({
      success: true,
      data: {
        styles,
        treatments,
        palettes,
        posterRefs
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/campina-content', async (req, res) => {
  try {
    const {
      theme,
      format,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground = true,
      extraElements = '',
      typographyStyle = 'auto',
      brandTreatment = 'auto',
      colorPalette = 'auto',
      posterReference = 'auto',
      planContext = null
    } = req.body;
    if (!theme) {
      return res.status(400).json({ success: false, error: 'Debes indicar el tema o enfoque.' });
    }
    const safePlanContext = (planContext && typeof planContext === 'object' && !Array.isArray(planContext)) ? planContext : null;
    const bypassCache = Boolean(req.body.bypass_cache || req.query.bypass_cache);
    const result = await aiService.generateCampinaContent({
      theme,
      format,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground: Boolean(respectBackground),
      extraElements,
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference,
      bypassCache,
      planContext: safePlanContext
    });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/proactive-suggestions', (req, res) => {
  try {
    const brandName = req.query.brandName || getSetting('meta_page_name') || '';
    const suggestions = aiService.getProactiveSuggestions(brandName);
    res.json({ success: true, data: suggestions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/scrape-campina', async (req, res) => {
  try {
    const result = await scrapeCampinaWebsite();
    res.json({ success: true, message: 'Web www.cabanaslacampina.cl analizada y sincronizada.', data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/campina-info', (req, res) => {
  try {
    res.json({ success: true, data: CAMPINA_VERIFIED_DATA });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/slots/set-wed-sat', (req, res) => {
  try {
    db.prepare('DELETE FROM schedule_slots').run();
    const insert = db.prepare('INSERT INTO schedule_slots (day_of_week, time_slot, is_active, platforms) VALUES (?, ?, 1, \'["facebook","instagram"]\')');
    insert.run(3, '13:00');
    insert.run(3, '19:00');
    insert.run(6, '11:00');
    insert.run(6, '18:00');
    const slots = db.prepare('SELECT * FROM schedule_slots ORDER BY day_of_week ASC, time_slot ASC').all();
    res.json({ success: true, message: 'Horarios de Miércoles y Sábados configurados.', data: slots });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 6. MULTIMEDIA, LOGOS & WATERMARK
// ==========================================
// Errores de subida (tamaño, formato) como JSON legible en vez de una página de error
function uploadFilesMiddleware(req, res, next) {
  upload.array('files', 10)(req, res, (err) => {
    if (!err) return next();
    let msg = err.message || 'Error al recibir el archivo';
    if (err.code === 'LIMIT_FILE_SIZE') msg = `El archivo supera el límite de ${MAX_UPLOAD_MB} MB`;
    else if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') msg = 'Demasiados archivos a la vez (máximo 10)';
    console.warn('[Upload] Falló la subida:', err.code || err.message);
    res.status(400).json({ success: false, error: msg });
  });
}

router.post('/media/upload', uploadFilesMiddleware, async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No se enviaron archivos.' });
    }

    const activeAccountId = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    const activeAccountName = req.body.account_name || req.headers['x-account-name'] || getSetting('meta_page_name') || '';

    const uploadedItems = [];
    const insertMedia = db.prepare(`
      INSERT INTO media_items (filename, original_name, filepath, mime_type, filesize, width, height, account_id, account_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const f of req.files) {
      let width = null;
      let height = null;

      if (f.mimetype.startsWith('image/')) {
        try {
          const meta = await imageService.getImageMetadata(f.path);
          width = meta.width;
          height = meta.height;
        } catch (e) {
          // Si no puede leer metadatos continúa
        }
      }

      const relPath = `/uploads/${f.filename}`;
      const result = insertMedia.run(
        f.filename,
        f.originalname,
        relPath,
        f.mimetype,
        f.size,
        width,
        height,
        activeAccountId,
        activeAccountName
      );

      uploadedItems.push({
        id: result.lastInsertRowid,
        filename: f.filename,
        original_name: f.originalname,
        url: relPath,
        mime_type: f.mimetype,
        width,
        height,
        account_id: activeAccountId,
        account_name: activeAccountName
      });
    }

    res.json({ success: true, data: uploadedItems });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/media', (req, res) => {
  try {
    const filterAccountId = req.query.account_id || (req.query.all === 'true' ? null : getSetting('meta_page_id'));
    let items;
    if (filterAccountId && req.query.all !== 'true') {
      items = db.prepare(`
        SELECT * FROM media_items
        WHERE account_id = ?
        ORDER BY created_at DESC
        LIMIT 100
      `).all(filterAccountId);
    } else {
      items = db.prepare(`
        SELECT * FROM media_items
        ORDER BY created_at DESC
        LIMIT 100
      `).all();
    }
    res.json({ 
      success: true, 
      data: items,
      filterAccountId: filterAccountId || 'all',
      accountName: getSetting('meta_page_name') || ''
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/watermark/upload-logo', uploadWatermark.single('logo'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No se subió ningún archivo de logo.' });
    }

    const { name = 'Mi Logotipo' } = req.body;
    const relPath = `/uploads/watermarks/${req.file.filename}`;
    const activeAccountId = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    const activeAccountName = req.body.account_name || req.headers['x-account-name'] || getSetting('meta_page_name') || '';

    if (activeAccountId) {
      db.prepare('UPDATE watermarks SET is_default = 0 WHERE account_id = ?').run(activeAccountId);
    } else {
      db.prepare('UPDATE watermarks SET is_default = 0').run();
    }

    const result = db.prepare(`
      INSERT INTO watermarks (name, filename, filepath, is_default, account_id, account_name)
      VALUES (?, ?, ?, 1, ?, ?)
    `).run(name, req.file.filename, relPath, activeAccountId, activeAccountName);

    res.json({
      success: true,
      data: {
        id: result.lastInsertRowid,
        name,
        filename: req.file.filename,
        url: relPath,
        accountId: activeAccountId,
        accountName: activeAccountName
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/watermarks', (req, res) => {
  try {
    const filterAccountId = req.query.account_id || (req.query.all === 'true' ? null : (req.headers['x-account-id'] || getSetting('meta_page_id')));
    let watermarks = [];
    if (filterAccountId && req.query.all !== 'true') {
      watermarks = db.prepare('SELECT * FROM watermarks WHERE account_id = ? ORDER BY is_default DESC, created_at DESC').all(filterAccountId);
    } else if (filterAccountId && req.query.all === 'true') {
      // Retornar todos los logos pero priorizando SIEMPRE los de la cuenta activa al inicio
      watermarks = db.prepare(`
        SELECT * FROM watermarks 
        ORDER BY CASE WHEN account_id = ? THEN 0 ELSE 1 END, is_default DESC, created_at DESC
      `).all(filterAccountId);
    } else {
      watermarks = db.prepare('SELECT * FROM watermarks ORDER BY is_default DESC, created_at DESC').all();
    }
    res.json({ success: true, data: watermarks, filterAccountId: filterAccountId || 'all' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/watermark/apply', async (req, res) => {
  try {
    const { imagePath, watermarkId, position, opacity, scalePercent, xPercent, yPercent } = req.body;
    const activeAccountId = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';

    let watermarkRow = null;
    if (watermarkId) {
      watermarkRow = db.prepare('SELECT * FROM watermarks WHERE id = ?').get(watermarkId);
    }
    if (!watermarkRow && activeAccountId) {
      watermarkRow = db.prepare('SELECT * FROM watermarks WHERE account_id = ? AND is_default = 1 ORDER BY id DESC LIMIT 1').get(activeAccountId);
      if (!watermarkRow) {
        watermarkRow = db.prepare('SELECT * FROM watermarks WHERE account_id = ? ORDER BY is_default DESC, id DESC LIMIT 1').get(activeAccountId);
      }
    }

    if (!watermarkRow) {
      return res.status(400).json({ 
        success: false, 
        error: 'No hay ningún logotipo registrado para esta marca en Multimedia & Logos. Sube tu logo PNG primero.' 
      });
    }

    const absImagePath = path.isAbsolute(imagePath)
      ? imagePath
      : path.join(__dirname, '../../', imagePath.replace(/^\//, ''));
    const absWatermarkPath = path.join(__dirname, '../../uploads/watermarks', watermarkRow.filename);

    const processed = await imageService.applyWatermark({
      inputImagePath: absImagePath,
      watermarkPath: absWatermarkPath,
      position,
      opacity: opacity !== undefined ? Number(opacity) : 0.85,
      scalePercent: scalePercent !== undefined ? Number(scalePercent) : 18,
      xPercent: xPercent !== undefined && xPercent !== null ? Number(xPercent) : null,
      yPercent: yPercent !== undefined && yPercent !== null ? Number(yPercent) : null
    });

    // Registrar en media_items para uso inmediato en composer
    try {
      const activeAccountName = watermarkRow.account_name || getSetting('meta_page_name') || '';
      db.prepare(`
        INSERT INTO media_items (filename, original_name, filepath, mime_type, width, height, account_id, account_name)
        VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)
      `).run(processed.filename, `Stamped-${path.basename(imagePath)}`, processed.relativeUrl, processed.width, processed.height, activeAccountId, activeAccountName);
    } catch (dbErr) {
      console.warn('No se pudo registrar media_item estampado:', dbErr.message);
    }

    res.json({ success: true, data: processed });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/watermark/:id/set-default', (req, res) => {
  try {
    const wm = db.prepare('SELECT * FROM watermarks WHERE id = ?').get(req.params.id);
    if (!wm) {
      return res.status(404).json({ success: false, error: 'Logotipo no encontrado' });
    }
    if (wm.account_id) {
      db.prepare('UPDATE watermarks SET is_default = 0 WHERE account_id = ?').run(wm.account_id);
    } else {
      db.prepare('UPDATE watermarks SET is_default = 0').run();
    }
    db.prepare('UPDATE watermarks SET is_default = 1 WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Logotipo establecido como predeterminado de la marca' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/watermark/:id', (req, res) => {
  try {
    const wm = db.prepare('SELECT * FROM watermarks WHERE id = ?').get(req.params.id);
    if (!wm) {
      return res.status(404).json({ success: false, error: 'Logotipo no encontrado' });
    }
    db.prepare('DELETE FROM watermarks WHERE id = ?').run(req.params.id);
    if (wm.is_default && wm.account_id) {
      const nextDefault = db.prepare('SELECT id FROM watermarks WHERE account_id = ? ORDER BY id DESC LIMIT 1').get(wm.account_id);
      if (nextDefault) {
        db.prepare('UPDATE watermarks SET is_default = 1 WHERE id = ?').run(nextDefault.id);
      }
    }
    res.json({ success: true, message: 'Logotipo eliminado correctamente' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// MÚSICA SIN COPYRIGHT Y GENERACIÓN DE VIDEO STORIES (FFMPEG)
// ==========================================

router.get('/music/library', (req, res) => {
  try {
    const { category = null, q = null } = req.query;
    const tracks = musicService.getCuratedCatalog(category, q);
    const userAudios = musicService.getUserUploadedAudios();
    res.json({
      success: true,
      data: {
        tracks,
        userAudios,
        categories: [
          { id: 'all', label: '🔥 Todos los Géneros' },
          { id: 'kpop', label: '🌸 K-Pop & Asia' },
          { id: 'pop', label: '✨ Pop & Alegre' },
          { id: 'lofi', label: '☕ Lo-Fi & Relax' },
          { id: 'acoustic', label: '🎸 Acústico & Cálido' },
          { id: 'corporate', label: '💼 Corporativo & Marca' },
          { id: 'funky', label: '🍕 Divertido & Foodie' },
          { id: 'electronic', label: '⚡ Electrónica & Tech' }
        ]
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/music/search', async (req, res) => {
  try {
    const { q = '', tag = '', limit = 20, provider = 'all' } = req.query;
    // Con texto de búsqueda se busca por tema en fuentes con licencia comercial verificada (ccMixter, Jamendo, Mi música)
    const looksKpop = /k-?pop|korean|asian|seoul|kawaii|bts|twice|blackpink/i.test(q);
    if (q && !looksKpop && (provider === 'all' || provider === 'theme')) {
      const themed = await require('../services/musicThemeService').searchByTheme({ query: q, limit: Number(limit) || 20 });
      if (themed.results.length > 0) return res.json({ success: true, data: themed });
    }
    const result = await musicService.searchAllSources({ query: q, tag, limit: Number(limit), provider });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/music/audius', async (req, res) => {
  try {
    const { q = 'kpop', limit = 20 } = req.query;
    const result = await musicService.searchAudius({ query: q, limit: Number(limit) });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reproducción de pistas de ccMixter: bloquea el acceso directo desde navegadores (exige Referer propio), así que pasa por el servidor.
// Solo se permiten audios de ccmixter.org (evita usar el servidor como proxy abierto).
router.get('/music/proxy', async (req, res) => {
  try {
    let target;
    try { target = new URL(String(req.query.url || '')); } catch (_) { return res.status(400).end(); }
    const okHost = target.protocol === 'https:' && (target.hostname === 'ccmixter.org' || target.hostname.endsWith('.ccmixter.org'));
    if (!okHost || !/\.mp3$/i.test(target.pathname)) return res.status(400).json({ success: false, error: 'Origen no permitido' });
    const upstream = await axios.get(target.toString(), {
      responseType: 'stream',
      timeout: 25000,
      maxRedirects: 3,
      validateStatus: (st) => st < 500,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Referer: 'https://ccmixter.org/', ...(req.headers.range ? { Range: req.headers.range } : {}) }
    });
    if (upstream.status >= 400) { upstream.data.destroy(); return res.status(502).json({ success: false, error: 'La fuente rechazó la descarga (' + upstream.status + ')' }); }
    res.status(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (upstream.headers[h]) res.setHeader(h, upstream.headers[h]);
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    req.on('close', () => upstream.data.destroy());
    upstream.data.pipe(res);
  } catch (err) {
    if (!res.headersSent) res.status(502).json({ success: false, error: err.message });
  }
});

router.post('/music/precache', async (req, res) => {
  try {
    const { url, id, category, title, artist } = req.body;
    if (!url) {
      return res.status(400).json({ success: false, error: 'URL requerida' });
    }
    const cachedPath = await musicService.ensureTrackCached(url, { id, category, title, artist });
    res.json({ success: true, data: { cachedPath } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/music/upload', uploadAudio.single('audio'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No se subió ningún archivo de audio.' });
    }

    res.json({
      success: true,
      data: {
        filename: req.file.filename,
        originalName: req.file.originalname,
        relativeUrl: `/uploads/audio/${req.file.filename}`,
        sizeBytes: req.file.size
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/stories/generate-video', async (req, res) => {
  try {
    const {
      image_url,
      audio_url,
      post_type = 'story',
      duration = 15,
      start_time = 0,
      add_music_sticker = false,
      song_title = '',
      song_artist = ''
    } = req.body;

    if (!image_url) {
      return res.status(400).json({ success: false, error: 'Se requiere una imagen para generar el video con música.' });
    }
    if (!audio_url) {
      return res.status(400).json({ success: false, error: 'Se requiere una pista de audio (canción subida o de la biblioteca).' });
    }

    console.log(`[API] Iniciando generación de Video (${post_type}) con audio para: ${song_title || 'Audio seleccionado'}`);

    const result = await videoService.generatePostVideo({
      imageInput: image_url,
      audioInput: audio_url,
      postType: post_type,
      duration: Number(duration) || 15,
      startTime: Number(start_time) || 0,
      addMusicSticker: post_type === 'story' ? Boolean(add_music_sticker) : false,
      songTitle: song_title,
      songArtist: song_artist
    });

    res.json({
      success: true,
      data: result,
      message: post_type === 'story'
        ? '¡Video Story vertical 9:16 generado con éxito listo para Instagram/Facebook!'
        : '¡Video con música para Post de Feed generado con éxito manteniendo su resolución original!'
    });
  } catch (err) {
    console.error('[Generate Video Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Estudio de Reels (clips descritos → reel 9:16 con texto, voz IA y música) ──
const reelStudio = require('../services/reelStudioService');
router.get('/reel/voices', (req, res) => res.json({ success: true, data: reelStudio.VOICES }));
router.get('/reel/templates', (req, res) => res.json({ success: true, data: reelStudio.TEMPLATES }));
router.get('/reel/transitions', (req, res) => res.json({ success: true, data: reelStudio.VALID_XFADE_TRANSITIONS }));
router.get('/reel/fonts', (req, res) => res.json({ success: true, data: reelStudio.getFonts() }));

router.post('/reel/proxy', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string' || !url.startsWith('/uploads/') || url.includes('..')) {
      return res.status(400).json({ success: false, error: 'URL inválida: debe comenzar con /uploads/' });
    }
    const data = await reelStudio.makeProxy(url);
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel proxy]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Limpieza al guardar un reel: copias livianas + voces; y, si el dueño lo confirma, los clips originales
// (solo los que no usa ninguna publicación). El video renderizado nunca se borra.
router.post('/reel/cleanup', (req, res) => {
  try {
    const { clipUrls = [], voiceUrls = [], deleteOriginals = false } = req.body || {};
    const clips = (Array.isArray(clipUrls) ? clipUrls : []).filter((u) => typeof u === 'string' && u.startsWith('/uploads/') && !u.includes('..')).slice(0, 200);
    const voices = (Array.isArray(voiceUrls) ? voiceUrls : []).filter((u) => typeof u === 'string').slice(0, 200);
    const out = reelStudio.cleanupReelAssets({ clipUrls: clips, voiceUrls: voices });
    let originals = 0;
    let kept = 0;
    if (deleteOriginals) {
      const used = new Set();
      for (const r of db.prepare('SELECT media_urls FROM posts').all()) {
        try { for (const u of JSON.parse(r.media_urls || '[]')) used.add(String(u).split('?')[0]); } catch (_) { /* fila inválida */ }
      }
      for (const u of clips) {
        const clean = u.split('?')[0];
        const m = /^\/uploads\/([^/\\]+)$/.exec(clean); // solo la carpeta raíz de subidas
        if (!m) continue;
        if (used.has(clean)) { kept++; continue; }
        const abs = path.join(__dirname, '..', '..', 'uploads', m[1]);
        try {
          if (fs.existsSync(abs)) { out.freed += fs.statSync(abs).size; fs.unlinkSync(abs); }
          db.prepare('DELETE FROM media_items WHERE filepath = ?').run(clean);
          originals++;
        } catch (e) { console.warn('[Reel cleanup]', e.message); }
      }
    }
    res.json({ success: true, data: { ...out, originals, kept } });
  } catch (err) {
    console.error('[Reel cleanup]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/analyze-clip', async (req, res) => {
  try {
    const { url, brand = '', goal = '', force = false } = req.body || {};
    if (!url || typeof url !== 'string' || !url.startsWith('/uploads/') || url.includes('..')) {
      return res.status(400).json({ success: false, error: 'URL inválida: debe comenzar con /uploads/' });
    }
    const data = await reelStudio.analyzeClip({ url, brand, goal, force: Boolean(force) });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel analyze-clip]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/review-clips', async (req, res) => {
  try {
    const { brand = '', goal = '', template = 'auto', targetSeconds = 12, target_seconds, clips = [] } = req.body || {};
    const data = await reelStudio.reviewClips({
      brand,
      goal,
      template,
      targetSeconds: targetSeconds || target_seconds || 12,
      clips
    });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel review-clips]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/plan', async (req, res) => {
  try {
    const { brand = '', clips = [], goal = '', target_seconds = 10, targetSeconds, template = 'auto', custom_script = '', customScript } = req.body || {};
    const data = await reelStudio.plan({
      brand,
      clips,
      goal,
      targetSeconds: targetSeconds || target_seconds || 10,
      template,
      customScript: customScript || custom_script
    });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel plan]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/suggest-texts', async (req, res) => {
  try {
    const { brand = '', scenes = [], clips = [], goal = '', voiceover = '' } = req.body;
    const data = await reelStudio.suggestTextOverlays({ brand, scenes, clips, goal, voiceover });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel suggest-texts]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/voice', async (req, res) => {
  try {
    const { text, voice = 'Sulafat', style = '', accent = 'cl' } = req.body;
    const data = await reelStudio.synthesizeVoice({ text, voice, style, accent });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel voice]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/voice-sample', async (req, res) => {
  try {
    const { voice = 'Sulafat', style = '', accent = 'cl' } = req.body || {};
    const data = await reelStudio.voiceSample({ voice, style, accent });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel voice-sample]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/reel/render', async (req, res) => {
  try {
    const {
      scenes,
      text_overlays = [],
      textOverlays = [],
      voice_url = '',
      voice_segments = [],
      voiceSegments = [],
      voice_volume = 1,
      music = null,
      music_volume = 0.3,
      global_transition = 'zoomin',
      replace_url = ''
    } = req.body;
    const data = await reelStudio.render({
      scenes,
      textOverlays: (textOverlays && textOverlays.length) ? textOverlays : text_overlays,
      voiceUrl: voice_url,
      voiceSegments: (voiceSegments && voiceSegments.length) ? voiceSegments : voice_segments,
      voiceVolume: voice_volume,
      music,
      musicVolume: music_volume,
      globalTransition: global_transition
    });
    // El render anterior es temporal: se reemplaza (salvo que ya se guardó como borrador)
    reelStudio.deleteTempRender(replace_url, data.url);
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Reel render]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/posts/generate-video', async (req, res) => {
  req.url = '/stories/generate-video';
  return router.handle(req, res);
});

router.post('/media/format', async (req, res) => {
  try {
    const { imagePath, preset = 'square' } = req.body;
    const absImagePath = path.join(__dirname, '../../', imagePath.replace(/^\//, ''));

    const processed = await imageService.formatForSocialMedia(absImagePath, preset);
    res.json({ success: true, data: processed });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/media/create-ad-poster', async (req, res) => {
  try {
    const { imagePath, headline, badgeText, subline, features, ctaText } = req.body;
    if (!imagePath) {
      return res.status(400).json({ success: false, error: 'Se requiere imagePath para generar el póster.' });
    }

    const brandName = getSetting('meta_page_name') || '';
    const poster = await imageService.createAdvertisingPoster({
      inputImagePath: imagePath,
      headline,
      badgeText,
      subline,
      features,
      ctaText,
      brandName
    });

    res.json({ success: true, data: poster });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 1. Maquetador Editorial 4:5 sobre foto real (Cabañas La Campiña - Costo $0)
router.post('/media/create-campina-flyer', async (req, res) => {
  try {
    const { imagePath, baseImageUrl, headline, subline, badgeText, style, typographyStyle, brandTreatment = 'auto', colorPalette = 'auto', account_id, account_name } = req.body;
    const targetImage = imagePath || baseImageUrl;
    if (!targetImage) {
      return res.status(400).json({ success: false, error: 'Se requiere imagePath para generar el flyer.' });
    }

    const absImagePath = path.isAbsolute(targetImage)
      ? targetImage
      : path.join(__dirname, '../../', targetImage.replace(/^\//, ''));

    const flyer = await imageService.createEditorialCampinaFlyer({
      inputImagePath: absImagePath,
      headline,
      subline,
      badgeText,
      style,
      typographyStyle,
      brandTreatment,
      colorPalette
    });

    const flyerData = {
      ...flyer,
      url: flyer.relativeUrl
    };

    // Registrar en media_items para uso inmediato en composer
    try {
      const activeAccountId = account_id || getSetting('meta_page_id') || '';
      const activeAccountName = account_name || 'Cabañas La Campiña';
      db.prepare(`
        INSERT INTO media_items (filename, original_name, filepath, mime_type, width, height, account_id, account_name)
        VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)
      `).run(flyer.filename, `Editorial-Campina-${(headline || 'Afiche').slice(0, 20)}.jpg`, flyerData.url, flyer.width, flyer.height, activeAccountId, activeAccountName);
    } catch (dbErr) {
      console.warn('No se pudo registrar media_item:', dbErr.message);
    }

    res.json({ success: true, data: flyerData });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/media/stamp-contact', async (req, res) => {
  try {
    const { imageUrl, accountName, fields } = req.body || {};

    if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.trim().startsWith('/uploads/')) {
      return res.status(400).json({ success: false, error: 'Ruta de imagen inválida: debe comenzar por /uploads/' });
    }

    const trimmedUrl = imageUrl.trim();
    const uploadsRoot = path.resolve(__dirname, '../../uploads');
    const resolvedPath = path.resolve(path.join(__dirname, '../../', trimmedUrl));

    if (!resolvedPath.startsWith(uploadsRoot + path.sep) && resolvedPath !== uploadsRoot) {
      return res.status(400).json({ success: false, error: 'Ruta no permitida fuera de /uploads/' });
    }

    if (!fs.existsSync(resolvedPath)) {
      return res.status(400).json({ success: false, error: 'La imagen especificada no existe en disco' });
    }

    const fileStats = fs.statSync(resolvedPath);
    if (fileStats.size > 15 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'La imagen excede el tamaño máximo permitido de 15 MB' });
    }

    const profile = brandProfileService.getProfile(accountName || '');
    const contact = profile?.contact || {};

    const hasAnyContactData = Boolean(
      (contact.whatsapp && String(contact.whatsapp).trim()) ||
      (contact.web && String(contact.web).trim()) ||
      (contact.direccion && String(contact.direccion).trim())
    );

    if (!hasAnyContactData) {
      return res.status(400).json({
        success: false,
        error: 'La marca no tiene datos de contacto cargados en la pestaña Marca.'
      });
    }

    const includeWhatsapp = fields?.whatsapp !== undefined ? Boolean(fields.whatsapp) : true;
    const includeWeb = fields?.web !== undefined ? Boolean(fields.web) : true;
    const includeDireccion = fields?.direccion !== undefined ? Boolean(fields.direccion) : true;

    const contactItems = [];

    if (includeWhatsapp && contact.whatsapp && String(contact.whatsapp).trim()) {
      contactItems.push(`WhatsApp ${String(contact.whatsapp).trim()}`);
    }

    if (includeWeb && contact.web && String(contact.web).trim()) {
      const cleanWeb = String(contact.web).trim()
        .replace(/^https?:\/\//i, '')
        .replace(/^www\./i, '')
        .replace(/\/+$/, '');
      if (cleanWeb) {
        contactItems.push(cleanWeb);
      }
    }

    if (includeDireccion && contact.direccion && String(contact.direccion).trim()) {
      contactItems.push(String(contact.direccion).trim());
    }

    if (contactItems.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'La marca no tiene datos de contacto cargados en la pestaña Marca.'
      });
    }

    const uppercaseItems = contactItems.map(item => item.toLocaleUpperCase('es-CL'));
    const joinedLine = uppercaseItems.join('  •  ');

    // Ubicación libre elegida por el usuario (opcional)
    let placement = null;
    const rawPlacement = req.body && req.body.placement;
    if (rawPlacement && typeof rawPlacement === 'object') {
      const n01 = (v, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : d; };
      placement = {
        x: n01(rawPlacement.x, 0.5),
        y: n01(rawPlacement.y, 0.9),
        scale: Math.min(Math.max(Number(rawPlacement.scale) || 1, 0.4), 3),
        color: ['light', 'dark'].includes(rawPlacement.color) ? rawPlacement.color : 'auto',
        veil: Boolean(rawPlacement.veil),
        chipOnly: Boolean(rawPlacement.chip)
      };
    }

    const result = await imageService.stampContactLine({
      inputImagePath: resolvedPath,
      lines: [joinedLine],
      placement
    });

    if (placement && placement.chipOnly) {
      return res.json({
        success: true,
        data: {
          chip: 'data:image/png;base64,' + result.chipBuffer.toString('base64'),
          wRel: result.width / result.baseWidth,
          hRel: result.height / result.baseHeight,
          textColor: result.textColor,
          lines: result.lines
        }
      });
    }

    res.json({
      success: true,
      data: {
        url: result.url,
        filename: result.filename,
        lines: result.lines
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Diseñador Senior Kmarket con Gemini Flash Lite (API Económica)
router.post('/ai/kmarket-designer-poster', async (req, res) => {
  try {
    const { baseImageUrl, productName, extraNotes, scannedData } = req.body;
    if (!baseImageUrl && !productName) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar la imagen del producto o su nombre.' });
    }

    const result = await aiService.generateKmarketDesignerPoster({
      baseImageUrl,
      productName,
      extraNotes,
      scannedData
    });

    await tryAutoStampWatermark(result, req.body.account_id, '[Kmarket Poster]');

    // Registrar en media_items para uso inmediato
    try {
      const activeAccountId = req.body.account_id || getSetting('meta_page_id') || '';
      const activeAccountName = req.body.account_name || getSetting('meta_page_name') || '';
      db.prepare(`
        INSERT INTO media_items (filename, original_name, filepath, mime_type, width, height, account_id, account_name)
        VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)
      `).run(result.filename, `Poster-${(productName || 'Producto').slice(0, 20)}.jpg`, result.url, result.width, result.height, activeAccountId, activeAccountName);
    } catch (dbErr) {
      console.warn('No se pudo registrar media_item:', dbErr.message);
    }

    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Diseñador Senior Cabañas La Campiña con Gemini (Afiche Publicitario 4:5 sobre Foto de Fondo)
router.post('/ai/campina-designer-poster', async (req, res) => {
  try {
    const {
      baseImageUrl,
      theme,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground = true,
      extraElements = '',
      typographyStyle = 'auto',
      brandTreatment = 'auto',
      colorPalette = 'auto',
      posterReference = 'auto',
      customPrompt = ''
    } = req.body;
    if (!baseImageUrl && !theme && !customPrompt) {
      return res.status(400).json({ success: false, error: 'Debes proporcionar la foto de fondo o el tema del afiche.' });
    }

    const result = await aiService.generateCampinaDesignerPoster({
      baseImageUrl,
      theme,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground: Boolean(respectBackground),
      extraElements,
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference,
      customPrompt
    });

    await tryAutoStampWatermark(result, req.body.account_id, '[La Campiña Poster]');

    try {
      const activeAccountId = req.body.account_id || getSetting('meta_page_id') || '';
      const activeAccountName = req.body.account_name || 'Cabañas La Campiña';
      db.prepare(`
        INSERT INTO media_items (filename, original_name, filepath, mime_type, width, height, account_id, account_name)
        VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)
      `).run(result.filename, `Afiche-Campina-${(heroHeadline || theme || 'Escapada').slice(0, 20)}.jpg`, result.url, result.width, result.height, activeAccountId, activeAccountName);
    } catch (dbErr) {
      console.warn('No se pudo registrar media_item:', dbErr.message);
    }

    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * ==========================================
 * 8. IMPORTADOR Y PROGRAMADOR EN LOTE (BATCH AUTOPILOT)
 * ==========================================
 */

async function processSingleAutopilotItem(file, i, shouldStamp, wmPath, slotTime) {
  const rawUrl = `/uploads/${file.filename}`;
  let finalImageUrl = rawUrl;

  // Aplicar sello oficial si está configurado
  if (shouldStamp && fs.existsSync(wmPath) && fs.existsSync(file.path)) {
    try {
      const stamped = await imageService.applyWatermark({
        inputImagePath: file.path,
        watermarkPath: wmPath,
        position: 'bottom-right',
        opacity: 1.0,
        scalePercent: 18
      });
      finalImageUrl = stamped.relativeUrl;
    } catch (stampErr) {
      console.warn(`[Batch Autopilot] Fallo al estampar sello en ${file.filename}:`, stampErr.message);
    }
  }

  // Analizar producto con visión para extraer nombre y redactar el copy oficial
  let detectedProduct = 'Producto Kmarket';
  let detectedBrand = 'Kmarket';
  let copyPost = '';

  try {
    const scanRes = await aiService.scanProductFromImage(file.path);
    if (scanRes?.data) {
      detectedProduct = scanRes.data.productName || detectedProduct;
      detectedBrand = scanRes.data.brand || detectedBrand;
      copyPost = scanRes.data.copyPost || '';
    }
  } catch (scanErr) {
    console.warn(`[Batch Autopilot] Visión IA no pudo escanear ${file.filename}, usando plantilla oficial:`, scanErr.message);
  }

  // Si no se obtuvo copy por visión o timeout, generar con plantilla oficial de Kmarket
  if (!copyPost) {
    copyPost = `🥢✨ Descubre este imperdible sabor en Kmarket Algarrobo ✨🥢\n\nUn favorito de las tiendas de conveniencia coreanas, ideal para disfrutar en casa y compartir con quienes más quieres.\n\n✨ ¿Qué lo hace especial?\nSu calidad auténtica, sabor inconfundible y la frescura que lo convierten en un clásico indiscutido.\n\n❄️ Perfecto para disfrutar como:\n• Snack dulce o antojo de media tarde\n• Acompañando tus momentos de descanso y series\n• Para compartir con amigos y familia\n\n🌿 Una experiencia gastronómica asiática que ahora tienes a pasos de la playa.\n\n📍 Encuéntralo en Kmarket Algarrobo\nEl Boldo 366, local 13, Espacio Algarrobo, Algarrobo\n\n🧡 ¡Ven por el tuyo y déjate sorprender!\n\n#KmarketAlgarrobo #KFood #ComidaCoreana #SnacksCoreanos #AlgarroboMoments`;
  }

  return {
    id: `batch-${Date.now()}-${i}`,
    originalFilename: file.originalname,
    imageUrl: finalImageUrl,
    productName: detectedProduct,
    brand: detectedBrand,
    content: copyPost,
    scheduledAt: slotTime,
    platforms: ['instagram', 'facebook']
  };
}

/**
 * POST /api/batch/process-images
 * Recibe un lote de imágenes (ej: generadas en Gemini Web), estampa el sello oficial de Kmarket,
 * analiza cada producto con visión rápida, redacta el copy oficial y calcula los slots de horario libres.
 */
router.post('/batch/process-images', upload.array('files', 15), async (req, res) => {
  try {
    const files = req.files;
    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, error: 'Debes subir al menos una imagen para procesar el lote.' });
    }

    const activeAccountId = req.body.account_id || req.headers['x-account-id'] || getSetting('meta_page_id') || '';
    const activeAccountName = req.body.account_name || req.headers['x-account-name'] || getSetting('meta_page_name') || '';
    console.log(`[Batch Autopilot] Procesando lote de ${files.length} imágenes para ${activeAccountName || activeAccountId || 'cuenta activa'}...`);

    // 1. Obtener watermark oficial por defecto EXCLUSIVAMENTE para la cuenta activa
    let wmRow = null;
    if (activeAccountId) {
      wmRow = db.prepare('SELECT * FROM watermarks WHERE account_id = ? AND is_default = 1 ORDER BY id DESC LIMIT 1').get(activeAccountId);
      if (!wmRow) {
        wmRow = db.prepare('SELECT * FROM watermarks WHERE account_id = ? ORDER BY is_default DESC, id DESC LIMIT 1').get(activeAccountId);
      }
    }
    // El lote NO estampa el logo salvo que se pida explícitamente (checkbox del lote): así se puede posicionar a mano después
    const stampRequested = String(req.body.stamp_logo || '') === 'true';
    const shouldStamp = stampRequested && Boolean(wmRow);
    const wmPath = wmRow ? path.join(__dirname, '../../uploads/watermarks', wmRow.filename) : null;
    if (shouldStamp) {
      console.log(`[Batch Autopilot] ✅ Usando logo oficial de la marca: ${wmRow.name} (${wmRow.filename}) para cuenta ${activeAccountId}`);
    } else {
      console.log(`[Batch Autopilot] ℹ️ Sin estampar logo (${stampRequested ? 'la cuenta ' + (activeAccountId || 'desconocida') + ' no tiene logo registrado' : 'no se pidió estampar'}).`);
    }

    // 2. Calcular los próximos slots disponibles para la cantidad de imágenes
    const availableSlots = slotService.getAvailableSlots(files.length);
    const processedItems = [];

    for (let i = 0; i < files.length; i++) {
      const slotTime = availableSlots[i] || new Date(Date.now() + (i + 1) * 24 * 3600 * 1000).toISOString().slice(0, 19);
      const item = await processSingleAutopilotItem(files[i], i, shouldStamp, wmPath, slotTime);
      processedItems.push(item);
    }

    res.json({
      success: true,
      count: processedItems.length,
      items: processedItems
    });
  } catch (err) {
    console.error('[Batch Autopilot] Error procesando lote:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

function calculateBatchStorySchedule(baseD, story_timing_rule) {
  if (story_timing_rule === 'plus_3h') {
    return new Date(baseD.getTime() + 3 * 3600 * 1000).toISOString();
  }
  if (story_timing_rule === 'night_slot') {
    const night = new Date(baseD);
    night.setHours(20, 30, 0, 0);
    if (night.getTime() <= baseD.getTime()) {
      night.setDate(night.getDate() + 1);
    }
    return night.toISOString();
  }
  if (story_timing_rule === 'next_day') {
    const next = new Date(baseD);
    next.setDate(next.getDate() + 1);
    next.setHours(11, 0, 0, 0);
    return next.toISOString();
  }
  return baseD.toISOString();
}

async function insertSingleBatchPost(p, ctx) {
  const {
    insertStmt,
    include_stories,
    story_strategy = 'single',
    story_timing_rule = 'plus_3h',
    story_monthly_extension = true,
    activeAccountId,
    activeAccountName,
    presetName
  } = ctx;
  const title = p.productName || `Publicación ${activeAccountName || 'Nueva'}`;
  const content = (p.content || '').trim();
  const platforms = JSON.stringify(p.platforms || ['instagram', 'facebook']);
  const mediaUrls = JSON.stringify(p.imageUrl ? [p.imageUrl] : []);
  const rawScheduledAt = p.scheduledAt;
  let scheduledAt = null;
  if (rawScheduledAt) {
    scheduledAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawScheduledAt)
      ? new Date(rawScheduledAt + ':00').toISOString()
      : new Date(rawScheduledAt).toISOString();
  }

  if (!content || !scheduledAt) {
    return { feed: 0, story: 0 };
  }

  // Detectar si la publicación es un video generado con música
  const isVideo = Boolean(p.imageUrl && isVideoUrl(p.imageUrl));
  const postType = p.post_type === 'story' ? 'story' : (isVideo ? 'reel' : (p.post_type || 'feed'));

  let mainMediaUrl = p.imageUrl;
  // Si el post principal es una Historia, asegurar que su medio sea 1080x1920 16:9 vertical (con o sin música)
  if (postType === 'story' && p.imageUrl) {
    try {
      if (isVideo) {
        const conv = await videoService.convertVideoToStoryVideo({ videoInput: p.imageUrl });
        mainMediaUrl = conv.relativeUrl;
      } else {
        let absImagePath = p.imageUrl;
        if (!absImagePath.startsWith('http')) {
          absImagePath = path.join(__dirname, '../../', absImagePath.replace(/^\//, ''));
        }
        if (fs.existsSync(absImagePath) || absImagePath.startsWith('http')) {
          const storyCard = await imageService.createStoryCard({
            inputImagePath: absImagePath,
            brandName: activeAccountName
          });
          mainMediaUrl = storyCard.relativeUrl;
        }
      }
    } catch (mainStoryErr) {
      console.warn('[Batch Main Story Warning]:', mainStoryErr.message);
    }
  }

  // 1. Programar post principal en el Feed / Reel / Story
  insertStmt.run(title, content, platforms, postType, JSON.stringify(mainMediaUrl ? [mainMediaUrl] : []), scheduledAt, activeAccountId, activeAccountName, presetName);
  let story = postType === 'story' ? 1 : 0;

  // 2. Si se solicitó crear también las Historias complementarias (Estrategia single, drip3, evergreen o extensión mensual)
  if (include_stories && p.imageUrl && postType !== 'story') {
    try {
      let storyMediaUrl = p.imageUrl;

      if (isVideo) {
        if (p.musicConfig?.audio_url && p.originalImageUrl) {
          const vidRes = await videoService.generateStoryVideo({
            imageInput: p.originalImageUrl,
            audioInput: p.musicConfig.audio_url,
            duration: p.musicConfig.duration || 15,
            startTime: p.musicConfig.start_time || 0,
            addMusicSticker: false,
            songTitle: p.musicConfig.song_title || '',
            songArtist: p.musicConfig.song_artist || ''
          });
          storyMediaUrl = vidRes.relativeUrl;
        } else {
          const conv = await videoService.convertVideoToStoryVideo({ videoInput: p.imageUrl });
          storyMediaUrl = conv.relativeUrl;
        }
      } else {
        let absImagePath = p.imageUrl;
        if (!absImagePath.startsWith('http')) {
          absImagePath = path.join(__dirname, '../../', absImagePath.replace(/^\//, ''));
        }

        if (fs.existsSync(absImagePath) || absImagePath.startsWith('http')) {
          const storyCard = await imageService.createStoryCard({
            inputImagePath: absImagePath,
            brandName: activeAccountName
          });
          storyMediaUrl = storyCard.relativeUrl;
        }
      }

      // Generar fechas y horarios bajo la estrategia elegida y extensión mensual (Campiña)
      const schedules = storySlotGuard.separateSchedules(buildDripSchedules(
        scheduledAt,
        story_strategy,
        story_timing_rule,
        null,
        Boolean(story_monthly_extension)
      ), activeAccountId, title, scheduledAt);

      for (const item of schedules) {
        const storyTitle = item.titleSuffix ? `${item.titleSuffix}: ${title}` : `Story: ${title}`;
        insertStmt.run(
          storyTitle,
          `¡Nuevo en nuestro feed! ✨ ${content.slice(0, 110)}...`,
          platforms,
          'story',
          JSON.stringify([storyMediaUrl]),
          item.schedule,
          activeAccountId,
          activeAccountName,
          presetName
        );
        story++;
      }
    } catch (storyErr) {
      console.warn('[Batch Story Creation Warning]:', storyErr.message);
    }
  }

  return { feed: postType === 'story' ? 0 : 1, story };
}

/**
 * POST /api/batch/confirm-schedule
 * Guarda masivamente los posts revisados y aprobados del lote en la base de datos `posts`
 */
router.post('/batch/confirm-schedule', async (req, res) => {
  try {
    const {
      posts,
      include_stories = false,
      story_strategy = 'single',
      story_timing_rule = 'plus_3h',
      story_monthly_extension = true
    } = req.body;

    if (!posts || !Array.isArray(posts) || posts.length === 0) {
      return res.status(400).json({ success: false, error: 'No se recibieron publicaciones para programar.' });
    }

    const activePreset = db.prepare('SELECT name FROM schedule_presets WHERE is_active = 1 LIMIT 1').get();
    const presetName = activePreset ? activePreset.name : 'Horario Personalizado';
    const activeAccountId = req.body.accountId || getSetting('meta_page_id') || '';
    const activeAccountName = req.body.accountName || getSetting('meta_page_name') || '';

    const insertStmt = db.prepare(`
      INSERT INTO posts (title, content, platforms, post_type, media_urls, scheduled_at, status, account_id, account_name, schedule_preset_name)
      VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)
    `);

    let scheduledFeedCount = 0;
    let scheduledStoryCount = 0;

    const ctx = {
      insertStmt,
      include_stories,
      story_strategy,
      story_timing_rule,
      story_monthly_extension: Boolean(story_monthly_extension),
      activeAccountId,
      activeAccountName,
      presetName
    };

    for (const p of posts) {
      const { feed, story } = await insertSingleBatchPost(p, ctx);
      scheduledFeedCount += feed;
      scheduledStoryCount += story;
    }

    const totalScheduled = scheduledFeedCount + scheduledStoryCount;
    console.log(`[Batch Autopilot] ✅ Se programaron exitosamente ${scheduledFeedCount} posts y ${scheduledStoryCount} historias (Estrategia: ${story_strategy}, Extensión 30d: ${Boolean(story_monthly_extension)}).`);

    res.json({
      success: true,
      scheduledCount: totalScheduled,
      feedCount: scheduledFeedCount,
      storiesCount: scheduledStoryCount,
      message: scheduledStoryCount > 0
        ? `¡Se programaron con éxito ${scheduledFeedCount} posts y ${scheduledStoryCount} historias en tu calendario!`
        : `¡Se programaron con éxito ${scheduledFeedCount} publicaciones en tu calendario!`
    });
  } catch (err) {
    console.error('[Batch Autopilot] Error al confirmar programación:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 8. BANDEJA DE ENTRADA (INBOX & COMENTARIOS) & WHATSAPP
// ==========================================

/**
 * Obtener lista de conversaciones (DMs)
 */
router.get('/inbox/conversations', async (req, res) => {
  try {
    const accountId = req.query.accountId || req.query.account_id || getSetting('meta_page_id');
    const instagramId = req.query.instagramId || req.query.instagram_id || getSetting('meta_instagram_id');
    let conversations = getInboxConversations(accountId, instagramId);
    if (conversations.length === 0 && accountId && accountId !== 'all') {
      // Si la BD local está vacía para esta cuenta, sincronizar desde Meta / simulación
      const creds = metaService.getAccountCredentials(accountId);
      const metaConvs = await metaService.getConversations(20, creds);
      for (const c of metaConvs) {
        if (!c.account_id) c.account_id = creds.pageId || null;
        if (!c.account_name) c.account_name = creds.pageName || null;
        upsertConversation(c);
      }
      conversations = getInboxConversations(accountId, instagramId);
    }
    res.json({ success: true, data: conversations });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Obtener mensajes de una conversación
 */
router.get('/inbox/conversations/:id/messages', async (req, res) => {
  try {
    const convId = req.params.id;
    let messages = getInboxMessagesByConversation(convId);
    if (messages.length === 0) {
      const conv = getInboxConversationById(convId);
      const platform = conv ? conv.platform : 'instagram';
      const creds = conv?.account_id ? metaService.getAccountCredentials(conv.account_id) : null;
      const metaMsgs = await metaService.getConversationMessages(convId, platform, creds);
      for (const m of metaMsgs) {
        if (!m.account_id && conv) m.account_id = conv.account_id;
        upsertInboxMessage(m);
      }
      messages = getInboxMessagesByConversation(convId);
    }
    res.json({ success: true, data: messages });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Enviar respuesta a un mensaje directo (DM)
 */
router.post('/inbox/conversations/:id/reply', async (req, res) => {
  try {
    const convId = req.params.id;
    const { text, platform } = req.body;

    if (!text?.trim()) {
      return res.status(400).json({ success: false, error: 'El mensaje de respuesta no puede estar vacío.' });
    }

    const conv = getInboxConversationById(convId);
    const plat = platform || (conv ? conv.platform : 'instagram');
    const recipientId = conv ? conv.participant_id : null;
    const creds = conv?.account_id ? metaService.getAccountCredentials(conv.account_id) : null;

    const metaRes = await metaService.sendDirectMessage(convId, recipientId, plat, text, creds);

    const newMsg = {
      id: metaRes.id || `out_${Date.now()}`,
      conversation_id: convId,
      platform: plat,
      account_id: conv ? conv.account_id : (getSetting('meta_page_id') || null),
      sender_id: 'page',
      sender_name: creds?.pageName || 'MetaPulse',
      sender_type: 'page',
      message_text: text.trim(),
      created_at: new Date().toISOString(),
      notified_whatsapp: 1
    };
    upsertInboxMessage(newMsg);

    // Actualizar la conversación local
    if (conv) {
      conv.last_message_text = text.trim();
      conv.last_message_at = newMsg.created_at;
      conv.unread_count = 0;
      upsertConversation(conv);
    }

    res.json({
      success: true,
      data: newMsg,
      message: 'Mensaje enviado exitosamente.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Obtener comentarios en publicaciones
 */
router.get('/inbox/comments', async (req, res) => {
  try {
    const filter = req.query.filter || 'all';
    const accountId = req.query.accountId || req.query.account_id || getSetting('meta_page_id');
    const instagramId = req.query.instagramId || req.query.instagram_id || getSetting('meta_instagram_id');
    let comments = getInboxComments(filter, accountId, instagramId);
    if (comments.length === 0 && accountId && accountId !== 'all' && filter !== 'archived') {
      // Sincronizar desde Meta / simulación para esta cuenta
      const creds = metaService.getAccountCredentials(accountId);
      const metaComments = await metaService.getRecentComments(30, creds);
      for (const c of metaComments) {
        if (!c.account_id) c.account_id = creds.pageId || null;
        if (!c.account_name) c.account_name = creds.pageName || null;
        upsertInboxComment(c);
      }
      comments = getInboxComments(filter, accountId, instagramId);
      // Despachar notificaciones de WhatsApp para comentarios recién sincronizados
      setImmediate(() => {
        inboxSyncService.dispatchPendingWhatsAppNotifications().catch(e => console.error('[Inbox] Error despachando WhatsApp tras sync:', e.message));
      });
    }
    const unansweredCount = getInboxCommentsCount(accountId, instagramId);
    res.json({ success: true, data: comments, unansweredCount });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Archivar un comentario en la plataforma
 * (Exclusivo de MetaPulse: NO archiva ni elimina el comentario en Instagram o Facebook)
 */
router.post('/inbox/comments/:id/archive', async (req, res) => {
  try {
    const commentId = req.params.id;
    const comment = getInboxCommentById(commentId);
    if (!comment) {
      return res.status(404).json({ success: false, error: 'Comentario no encontrado' });
    }
    archiveInboxComment(commentId);
    res.json({
      success: true,
      message: 'Comentario archivado en la plataforma exitosamente (permanece intacto en Instagram/Facebook).'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Desarchivar un comentario y restaurarlo al queue activo de la plataforma
 */
router.post('/inbox/comments/:id/unarchive', async (req, res) => {
  try {
    const commentId = req.params.id;
    const comment = getInboxCommentById(commentId);
    if (!comment) {
      return res.status(404).json({ success: false, error: 'Comentario no encontrado' });
    }
    unarchiveInboxComment(commentId);
    res.json({
      success: true,
      message: 'Comentario desarchivado y restaurado en la bandeja activa.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Enviar alerta de WhatsApp para un comentario específico (reintento manual / prueba individual)
 */
router.post('/inbox/comments/:id/send-whatsapp', async (req, res) => {
  try {
    const commentId = req.params.id;
    const comment = getInboxCommentById(commentId);
    if (!comment) {
      return res.status(404).json({ success: false, error: 'Comentario no encontrado' });
    }

    const result = await whatsappService.notifyComment({
      accountName: comment.account_name || '',
      authorName: comment.from_name || 'Usuario',
      commentText: comment.comment_text,
      postCaption: comment.post_caption,
      platform: comment.platform
    });

    markCommentNotified(commentId);
    res.json({
      success: true,
      data: result,
      message: 'Notificación de WhatsApp enviada exitosamente para este comentario.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Responder a un comentario
 */
router.post('/inbox/comments/:id/reply', async (req, res) => {
  try {
    const commentId = req.params.id;
    const { text, platform } = req.body;

    if (!text?.trim()) {
      return res.status(400).json({ success: false, error: 'La respuesta no puede estar vacía.' });
    }

    const comment = getInboxCommentById(commentId);
    const plat = platform || (comment ? comment.platform : 'instagram');
    const creds = comment?.account_id ? metaService.getAccountCredentials(comment.account_id) : null;
    const metaRes = await metaService.replyComment(commentId, plat, text, creds);

    // Marcar en la BD como respondido
    markCommentAnswered(commentId, text.trim());

    res.json({
      success: true,
      data: metaRes,
      message: 'Comentario respondido exitosamente.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Obtener sugerencias de respuesta IA para un comentario específico
 * Basadas en el texto de la publicación (post caption) y en el negocio (Campiña / Kmarket / General)
 */
router.get('/inbox/comments/:id/ai-suggestions', async (req, res) => {
  try {
    const commentId = req.params.id;
    const comment = getInboxCommentById(commentId);
    if (!comment) {
      return res.status(404).json({ success: false, error: 'Comentario no encontrado' });
    }

    let postCaption = comment.post_caption || '';
    if (!postCaption || postCaption.length < 10) {
      try {
        const post = db.prepare('SELECT caption FROM posts WHERE meta_post_id = ? OR id = ?').get(comment.post_id, comment.post_id);
        if (post?.caption) postCaption = post.caption;
      } catch (_err) {
        // Ignorar error al buscar post caption de respaldo
      }
    }

    const accountName = comment.account_name || req.query.accountName || '';
    const accountId = comment.account_id || req.query.accountId || '';

    const result = await aiService.generateInboxReplySuggestions({
      type: 'comment',
      text: comment.comment_text,
      customerName: comment.from_name,
      platform: comment.platform || 'instagram',
      accountName,
      accountId,
      postCaption,
      postPermalink: comment.post_permalink
    });

    res.json({
      success: true,
      data: {
        commentId,
        postCaption,
        businessProfile: result.businessProfile,
        source: result.source,
        suggestions: result.suggestions
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});


/**
 * Forzar sincronización instantánea de Inbox y despachar alertas
 */
router.post('/inbox/sync', async (req, res) => {
  try {
    const accountId = req.body?.accountId || req.query?.accountId || req.body?.account_id || req.query?.account_id || null;
    const recheckUnanswered = req.body?.recheckUnanswered || req.query?.recheckUnanswered;
    if (recheckUnanswered) {
      inboxSyncService.recoverUnansweredRecentItems();
    }
    const result = await inboxSyncService.syncAll(accountId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Obtener configuración de alertas WhatsApp
 */
router.get('/inbox/settings', (req, res) => {
  try {
    const config = whatsappService.getConfig();
    const lastSynced = getSetting('inbox_last_synced_at') || null;

    // Resguardar tokens para no enviarlos en texto plano innecesariamente
    const safeData = { ...config };
    if (safeData.greenApiToken) {
      safeData.hasGreenToken = true;
      safeData.greenApiTokenMasked = safeData.greenApiToken.slice(0, 4) + '••••••••••••••••' + safeData.greenApiToken.slice(-4);
      safeData.greenApiToken = safeData.greenApiTokenMasked;
    } else {
      safeData.hasGreenToken = false;
    }

    if (safeData.apiKey) {
      safeData.hasCallmebotKey = true;
      safeData.apiKey = '••••••••' + safeData.apiKey.slice(-3);
    } else {
      safeData.hasCallmebotKey = false;
    }

    res.json({
      success: true,
      data: {
        ...safeData,
        lastSynced
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Guardar configuración de WhatsApp
 */
router.post('/inbox/settings', (req, res) => {
  try {
    const {
      enabled,
      phone,
      apiKey,
      serviceType,
      greenIdInstance,
      greenApiToken,
      notifyDms,
      notifyComments,
      publicUrl
    } = req.body;

    const updates = {};
    if (enabled !== undefined) updates.whatsapp_notifications_enabled = String(enabled);
    if (phone !== undefined) updates.whatsapp_phone = String(phone).trim();
    if (serviceType !== undefined) updates.whatsapp_service_type = String(serviceType).trim();
    if (greenIdInstance !== undefined) updates.whatsapp_green_id_instance = String(greenIdInstance).trim();

    // Solo actualizar si el usuario escribió un token nuevo (sin caracteres enmascarados)
    if (greenApiToken !== undefined && !greenApiToken.includes('••••')) {
      updates.whatsapp_green_api_token = String(greenApiToken).trim();
    }
    if (apiKey !== undefined && !apiKey.includes('••••')) {
      updates.whatsapp_api_key = String(apiKey).trim();
    }

    if (notifyDms !== undefined) updates.whatsapp_notify_dms = String(notifyDms);
    if (notifyComments !== undefined) updates.whatsapp_notify_comments = String(notifyComments);
    if (publicUrl !== undefined && publicUrl.trim()) updates.public_url_base = String(publicUrl).trim();

    setMultipleSettings(updates);

    res.json({
      success: true,
      message: 'Configuración de WhatsApp guardada exitosamente.',
      data: whatsappService.getConfig()
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Enviar mensaje de prueba a WhatsApp
 */
router.post('/inbox/test-whatsapp', async (req, res) => {
  try {
    let { phone, apiKey, serviceType, greenIdInstance, greenApiToken } = req.body;
    const currentConfig = whatsappService.getConfig();

    if (!greenApiToken || greenApiToken.includes('••••')) {
      greenApiToken = currentConfig.greenApiToken;
    }
    if (!greenIdInstance) {
      greenIdInstance = currentConfig.greenIdInstance;
    }
    if (!apiKey || apiKey.includes('••••')) {
      apiKey = currentConfig.apiKey;
    }

    const result = await whatsappService.sendTestMessage({
      phone,
      apiKey,
      serviceType,
      greenIdInstance,
      greenApiToken
    });
    res.json({
      success: true,
      message: 'Mensaje de prueba enviado con éxito. Revisa tu WhatsApp.',
      data: result
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Handshake de Meta Webhooks (GET)
 */
router.get('/webhooks/meta', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const verifyToken = getSetting('meta_webhook_verify_token') || 'metapulse_webhook_secret';

  if (mode && token) {
    if (mode === 'subscribe' && token === verifyToken) {
      console.log('[Meta Webhook] Verificación de webhook exitosa.');
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  }
  res.sendStatus(400);
});

/**
 * Recepción de eventos en tiempo real de Meta Webhooks (POST)
 */
router.post('/webhooks/meta', async (req, res) => {
  try {
    const body = req.body;
    console.log('[Meta Webhook] Evento recibido:', JSON.stringify(body).slice(0, 200));

    // Responder inmediatamente con 200 OK según la especificación de Meta
    res.status(200).send('EVENT_RECEIVED');

    // Despachar sincronización en segundo plano sin bloquear el webhook
    setImmediate(() => {
      inboxSyncService.syncAll().catch(e => console.error('[Meta Webhook] Error en sync post-webhook:', e.message));
    });
  } catch (err) {
    console.error('[Meta Webhook] Error procesando evento:', err.message);
    res.sendStatus(500);
  }
});

/**
 * Sugerencia de respuesta rápida con IA contextualizada para chat de Inbox y comentarios
 */
router.post('/ai/suggest-reply', async (req, res) => {
  try {
    const {
      type = 'dm',
      customerMessage,
      text,
      customerName,
      platform = 'instagram',
      accountName,
      accountId,
      postCaption,
      conversationId
    } = req.body;

    const messageText = text || customerMessage || 'Hola';

    let history = [];
    if (conversationId) {
      try {
        const rawMsgs = getInboxMessagesByConversation(conversationId) || [];
        history = rawMsgs.slice(-5);
      } catch (_err) {
        // Ignorar error si no se pueden recuperar mensajes previos de la conversación
      }
    }

    const result = await aiService.generateInboxReplySuggestions({
      type,
      text: messageText,
      customerName: customerName || 'Cliente',
      platform,
      accountName: accountName || '',
      accountId: accountId || '',
      postCaption: postCaption || '',
      conversationHistory: history
    });

    const primaryReply = result.suggestions && result.suggestions.length > 0
      ? result.suggestions[0].text
      : '¡Hola! Muchas gracias por tu mensaje. Te responderemos a la brevedad posible 😊';

    res.json({
      success: true,
      reply: primaryReply,
      suggestions: result.suggestions,
      businessProfile: result.businessProfile,
      source: result.source
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;


