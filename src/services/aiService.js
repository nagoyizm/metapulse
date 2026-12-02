const axios = require('axios');
const fs = require('node:fs');
const path = require('node:path');
const { getSetting, setSetting } = require('../database/db');
const { getCampinaKnowledgePrompt, CAMPINA_VERIFIED_DATA, scrapeCampinaWebsite } = require('../data/campinaKnowledge');
const aiCacheService = require('./aiCacheService');
const editorialPlannerService = require('./editorialPlannerService');
const COPY_RULES = require('../config/copyRules');
const brandProfileService = require('./brandProfileService');
const contentMemoryService = require('./contentMemoryService');
const campaignService = require('./campaignService');
const chileCalendar = require('./chileCalendar');

// Helper para detectar límites de palabra exactos con caracteres en español
function hasWord(text, word) {
  if (!text || !word) return false;
  return new RegExp('(^|[^a-záéíóúñ0-9])' + word + '($|[^a-záéíóúñ0-9])', 'i').test(text);
}

// Modelos de texto gratis verificados (oct 2026). Google retiró 1.x, 2.0 y 2.5 para claves nuevas.
// Orden: mejor primero; si uno está saturado (503) se pasa al siguiente.
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const VALID_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite'
];
const RETIRED_GEMINI_MODEL = /^gemini-(1\.|2\.)|^gemini-flash-latest$/;

// --- Salud de los modelos de Gemini --------------------------------------------------------
// El plan gratis limita cada modelo (p. ej. 20 solicitudes/día) y los modelos se saturan a ratos.
// Se anota qué modelo falló y por qué, para probar primero los que sí responden y no gastar
// hasta 30 s por intento en uno que ya sabemos caído.
const modelBlockedUntil = new Map();   // cuota agotada: hasta cuándo no sirve
const modelRecentFailure = new Map();  // saturado / sin respuesta: última vez que falló
const MODEL_DEMOTE_MS = 3 * 60 * 1000;

function geminiErrorText(err) {
  return String((err && err.response && err.response.data && err.response.data.error && err.response.data.error.message) || (err && err.message) || '');
}
function isQuotaError(err) {
  return (err && err.response && err.response.status) === 429 || /exceeded your current quota|RESOURCE_EXHAUSTED|quota exceeded/i.test(geminiErrorText(err));
}
function isOverloadError(err) {
  return (err && err.response && err.response.status) === 503 || /high demand|overloaded|UNAVAILABLE/i.test(geminiErrorText(err));
}
function isTimeoutError(err) {
  return (err && err.code) === 'ECONNABORTED' || /timeout/i.test(geminiErrorText(err));
}
function parseRetryDelayMs(err) {
  const m = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(geminiErrorText(err));
  if (m && (m[1] || m[2] || m[3])) return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
  const details = (err && err.response && err.response.data && err.response.data.error && err.response.data.error.details) || [];
  const info = details.find(d => d && d.retryDelay);
  const s = info ? parseFloat(String(info.retryDelay)) : 0;
  return s > 0 ? s * 1000 : 0;
}
function noteGeminiFailure(model, err) {
  if (!model || !err) return;
  if (isQuotaError(err)) {
    const wait = Math.min(Math.max(parseRetryDelayMs(err) || 5 * 60 * 1000, 5000), 24 * 3600 * 1000);
    modelBlockedUntil.set(model, Date.now() + wait);
  } else if (isOverloadError(err) || isTimeoutError(err)) {
    modelRecentFailure.set(model, Date.now());
  }
}
function noteGeminiSuccess(model) {
  modelBlockedUntil.delete(model);
  modelRecentFailure.delete(model);
}
function modelPenalty(m, now) {
  if ((modelBlockedUntil.get(m) || 0) > now) return 2;
  if (now - (modelRecentFailure.get(m) || 0) < MODEL_DEMOTE_MS) return 1;
  return 0;
}
function fmtWait(ms) {
  const min = Math.max(Math.ceil(ms / 60000), 1);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const r = min % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
// Error final en español, sin números de milisegundos
function geminiFailure(lastErr, models = []) {
  const now = Date.now();
  const blocked = models.filter(m => (modelBlockedUntil.get(m) || 0) > now);
  let out = null;
  if (models.length && blocked.length === models.length) {
    const wait = Math.max(...blocked.map(m => modelBlockedUntil.get(m) - now));
    out = new Error(`Gemini alcanzó el límite gratuito de hoy en todos los modelos; se renueva en ${fmtWait(wait)}. Prueba más tarde.`);
  } else if (lastErr && (isOverloadError(lastErr) || isTimeoutError(lastErr) || isQuotaError(lastErr))) {
    out = new Error('Gemini está saturado en este momento (respondió "alta demanda" o no contestó a tiempo)'
      + (blocked.length ? ` y ${blocked.length} de ${models.length} modelos agotaron su límite gratuito de hoy` : '')
      + '. Prueba de nuevo en unos minutos.');
  }
  if (!out) return lastErr || new Error('No se pudo contactar a Gemini con ningún modelo.');
  out.geminiUnavailable = true;
  out.cause = lastErr;
  return out;
}

function sanitizeGeminiModels(configuredModel, preferredList = []) {
  const list = [
    ...preferredList,
    configuredModel,
    ...VALID_GEMINI_MODELS
  ].filter(m => m && typeof m === 'string' && !RETIRED_GEMINI_MODEL.test(m));
  const unique = [...new Set(list)];
  // Orden estable: primero los sanos, luego los que fallaron hace poco, al final los sin cuota.
  const now = Date.now();
  return unique
    .map((m, i) => ({ m, i, p: modelPenalty(m, now) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map(x => x.m);
}

const circuitBreaker = {
  state: 'CLOSED', // 'CLOSED', 'OPEN', 'HALF-OPEN'
  consecutiveFailures: 0,
  failureThreshold: 3,
  cooldownPeriodMs: 30000,
  lastFailureTime: 0,
  recordSuccess() {
    this.consecutiveFailures = 0;
    this.state = 'CLOSED';
  },
  recordFailure() {
    this.consecutiveFailures++;
    this.lastFailureTime = Date.now();
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      console.warn(`[CircuitBreaker] ⚠️ Tripped OPEN! Fallos consecutivos en Gemini API: ${this.consecutiveFailures}. Cooldown de ${this.cooldownPeriodMs / 1000}s.`);
    }
  },
  canExecute() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureTime > this.cooldownPeriodMs) {
        this.state = 'HALF-OPEN';
        console.log('[CircuitBreaker] 🔄 Entrando en estado HALF-OPEN (prueba).');
        return true;
      }
      return false;
    }
    return true; // HALF-OPEN
  }
};

function logAiMetric({ operation, durationMs, cacheHit = false, provider = 'gemini', model = '', status = 'success', error = null }) {
  console.log('[AI Metrics]', JSON.stringify({
    timestamp: new Date().toISOString(),
    operation,
    duration_ms: durationMs,
    cache_hit: cacheHit,
    provider,
    model,
    status,
    error: error ? (error.message || String(error)) : null,
    circuit_breaker_state: circuitBreaker.state
  }));
}

async function retryWithBackoff(fn, { maxRetries = 2, baseDelay = 600 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      const isRetryable = err.response?.status === 429 ||
                          err.response?.status === 503 ||
                          err.code === 'ECONNRESET' ||
                          err.code === 'ETIMEDOUT' ||
                          err.message?.includes('timeout');
      if (attempt > maxRetries || !isRetryable) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 300);
      const delay = Math.pow(2, attempt - 1) * baseDelay + jitter;
      console.warn(`[AI Retry] Reintentando llamada (${err.message}) en ${delay}ms (intento ${attempt}/${maxRetries})...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

class AIService {
  getCircuitBreakerStatus() {
    return {
      state: circuitBreaker.state,
      consecutiveFailures: circuitBreaker.consecutiveFailures,
      lastFailureTime: circuitBreaker.lastFailureTime ? new Date(circuitBreaker.lastFailureTime).toISOString() : null
    };
  }

  getApiKey() {
    return getSetting('ai_api_key') || process.env.GEMINI_API_KEY || '';
  }

  getImageApiKey() {
    return getSetting('ai_image_api_key') || getSetting('ai_api_key') || process.env.GEMINI_API_KEY || '';
  }

  /**
   * Helper para generar respuestas estructuradas en JSON con Gemini
   */
  async generateJSON({ prompt, temperature = 0.4, maxOutputTokens = 4096 }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('No hay clave de Gemini configurada');
    }

    const models = sanitizeGeminiModels(getSetting('ai_model'));
    let lastError = null;

    for (const m of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
        const res = await axios.post(url, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature,
            maxOutputTokens
          }
        }, { timeout: 30000 });

        const parts = res.data?.candidates?.[0]?.content?.parts || [];
        const rawJson = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
        if (!rawJson) {
          throw new Error('Respuesta vacía de Gemini');
        }
        const data = JSON.parse(rawJson);
        noteGeminiSuccess(m);
        return { data, model: m };
      } catch (err) {
        lastError = err;
        noteGeminiFailure(m, err);
        console.warn(`[generateJSON] Falló llamada con modelo ${m}:`, err.response?.data?.error?.message || err.message);
      }
    }

    throw geminiFailure(lastError, models);
  }

  /**
   * Llamada multimodal estructurada en JSON con imágenes para Gemini
   */
  async generateJSONWithImages({ prompt, images = [], temperature = 0.4, maxOutputTokens = 4096 }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('No hay clave de Gemini configurada');
    }

    const parts = [];
    if (Array.isArray(images)) {
      for (const img of images) {
        if (!img) continue;
        if (img.label) {
          parts.push({ text: String(img.label) });
        }
        if (img.data && img.mime_type) {
          parts.push({
            inline_data: {
              mime_type: img.mime_type,
              data: img.data
            }
          });
        }
      }
    }
    parts.push({ text: prompt });

    const models = sanitizeGeminiModels(getSetting('ai_model'));
    let lastError = null;

    for (const m of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
        const res = await axios.post(
          url,
          {
            contents: [{ parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature,
              maxOutputTokens
            }
          },
          { timeout: 60000 }
        );

        const cand = res.data?.candidates?.[0];
        const resParts = cand?.content?.parts || [];
        const rawJson = resParts.find(p => !p.thought)?.text || resParts[resParts.length - 1]?.text;

        if (!rawJson) {
          throw new Error('Respuesta vacía de Gemini');
        }
        if (cand?.finishReason === 'MAX_TOKENS' || this.looksLikeLeakedReasoning(rawJson)) {
          throw new Error('Gemini devolvió razonamiento interno o texto cortado (' + (cand?.finishReason || 'sin motivo') + '); se descarta');
        }

        let clean = rawJson.trim();
        if (clean.startsWith('```json')) clean = clean.slice(7);
        if (clean.startsWith('```')) clean = clean.slice(3);
        if (clean.endsWith('```')) clean = clean.slice(0, -3);
        clean = clean.trim();

        const data = JSON.parse(clean);
        noteGeminiSuccess(m);
        return { data, model: m };
      } catch (err) {
        lastError = err;
        noteGeminiFailure(m, err);
        console.warn(`[generateJSONWithImages] Falló llamada con modelo ${m}:`, err.response?.data?.error?.message || err.message);
      }
    }

    throw geminiFailure(lastError, models);
  }

  /**
   * Sugiere una propuesta visual y prompt para Gemini a partir del copy y perfil de marca
   */
  async suggestImagePrompt({ caption, accountName = '', accountId = '', format = 'feed' }) {
    if (!caption || !caption.trim()) {
      throw new Error('El parámetro "caption" es requerido para sugerir un prompt de imagen.');
    }

    const normFormat = (format === 'story' || format === 'reel') ? '9:16 vertical' : '4:5 vertical';
    const profile = brandProfileService.getProfile(accountName, accountId) || this.getBusinessProfile(accountName, accountId) || {};
    const brandName = profile.name || accountName || 'Marca';
    const brandVoice = profile.voice ? `Voz y personalidad de marca: ${profile.voice}` : '';
    const visualGuidance = profile.visual ? `Directrices visuales de la marca: ${JSON.stringify(profile.visual)}` : '';

    const activeCampaigns = campaignService.getActive({ accountName, accountId, brandId: profile.id });
    const campaignBlock = campaignService.buildCampaignBlock(activeCampaigns);

    const isCampina = (brandName || '').toLowerCase().includes('campi') || (profile.id || '').toLowerCase().includes('campi');
    const knowledgeBlock = isCampina ? getCampinaKnowledgePrompt() : '';

    const prompt = `Actúa como un Director de Arte y Fotógrafo Comercial Senior para redes sociales de alta gama (estilo Kinfolk, Architectural Digest, Airbnb Plus, marcas editoriales de prestigio).

Tu misión es crear una propuesta visual y un prompt para Gemini optimizado para generar una FOTOGRAFÍA o ESCENA COMERCIAL auténtica, basado en la siguiente publicación:

MARCA / NEGOCIO: "${brandName}"
${brandVoice ? brandVoice + '\n' : ''}${visualGuidance ? visualGuidance + '\n' : ''}${knowledgeBlock ? knowledgeBlock + '\n' : ''}${campaignBlock ? campaignBlock + '\n' : ''}
TEXTO / COPY DE LA PUBLICACIÓN:
"""
${caption.trim()}
"""

FORMATO DE ASPECTO DESEADO: ${normFormat}

REGLAS ESTRICTAS DE DIRECCIÓN DE ARTE:
1. FOTOGRAFÍA LIMPIA SIN TEXTO NI LOGOS: El prompt para Gemini debe describir ÚNICAMENTE una fotografía escénica o comercial real. NUNCA pidas a Gemini que renderice texto, letras, tipografía, cifras ni logotipos dentro de la imagen. Todo texto va exclusivamente en el campo "overlay".
2. ESTÉTICA EDITORIAL Y REAL: Fotografía con iluminación natural cinematográfica (luz suave de mañana o golden hour cálido), texturas orgánicas, profundidad de campo sutil y composición profesional. PROHIBIDO "estilo stock", modelos genéricos posando artificialmente, renders 3D plásticos o caricaturas.
3. RESPIRO VISUAL PARA TEXTO (Negative Space): La composición fotográfica DEBE dejar una zona limpia o despejada (aire visual con fondo desenfocado u oscuro) arriba o abajo para que después se pueda montar el titular de overlay sin tapar el elemento principal.
4. CERO INVENTOS DE INSTALACIONES: Respeta estrictamente lo que la marca ofrece. Si es Cabañas La Campiña: CERO tinajas, CERO jacuzzis, CERO hot tubs. Describe cabañas rústicas familiares, suites de descanso, quinchos privados con parrilla, o senderos boscosos de pinos y jardines temáticos de Algarrobo.
5. FOTO BASE RECOMENDADA (attachHint): Si conviene que el usuario adjunte una foto real del negocio en Gemini (por ejemplo, para que mantenga la fachada real de la cabaña, o el producto real en mesa), indícalo en "attachHint" (ej: "foto exterior de la cabaña familiar al atardecer" o "foto del empaque del producto"). Si no aplica o es una escena generalizable, déjalo como "".

Debes devolver ÚNICAMENTE un objeto JSON válido con la siguiente estructura exacta:
{
  "concept": "idea visual en una frase",
  "geminiPrompt": "prompt en español listo para pegar en Gemini: fotografía/escena SIN TEXTO NI LOGOS, encuadre, luz, paleta, ambiente, formato ${normFormat}, dejar zona despejada arriba o abajo para el titular",
  "attachHint": "qué foto real de la marca conviene adjuntar en Gemini como base (p.ej. 'foto exterior de la cabaña familiar al atardecer') o '' si no aplica",
  "overlay": {
    "headline": "titular corto (máx 6 palabras)",
    "sub": "línea secundaria opcional (p.ej. '25% off lunes a jueves')"
  },
  "variants": ["concepto alternativo 1", "concepto alternativo 2"]
}`;

    const { data } = await this.generateJSON({ prompt, temperature: 0.4 });
    return data;
  }

  /**
   * Genera copys atractivos y hashtags según el tema, tono y objetivo
   */
  async generateCopy({ topic, tone = 'engaging', goal = 'engagement', platform = 'both', brandName = '', customInstructions = '', bypassCache = false }) {
    const provider = getSetting('ai_provider') || 'local';
    const apiKey = getSetting('ai_api_key') || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY;

    // Si hay una API Key configurada para Gemini
    if (provider === 'gemini' && apiKey) {
      try {
        return await this.generateWithGemini({ topic, tone, goal, platform, brandName, customInstructions, apiKey, bypassCache });
      } catch (err) {
        console.warn('⚠️ Falló llamada a Gemini API, usando generador inteligente local:', err.message);
      }
    }

    // Si hay una API Key configurada para OpenAI
    if (provider === 'openai' && apiKey) {
      try {
        return await this.generateWithOpenAI({ topic, tone, goal, platform, brandName, customInstructions, apiKey });
      } catch (err) {
        console.warn('⚠️ Falló llamada a OpenAI API, usando generador inteligente local:', err.message);
      }
    }

    // Si hay una API Key configurada para Claude / Anthropic
    if (provider === 'claude' && apiKey) {
      try {
        return await this.generateWithClaude({ topic, tone, goal, platform, brandName, customInstructions, apiKey });
      } catch (err) {
        console.warn('⚠️ Falló llamada a Claude API, usando generador inteligente local:', err.message);
      }
    }

    // Generador inteligente de plantillas copywriting de alto impacto
    return this.generateSmartTemplate({ topic, tone, goal, platform, brandName, customInstructions });
  }

  /**
   * Generación mediante Google Gemini API con Caching L1/L2, Circuit Breaker y Reintentos
   */
  async generateWithGemini({ topic, tone, goal, platform, brandName, customInstructions, apiKey, bypassCache = false }) {
    const startTime = Date.now();

    // Comprobar Circuit Breaker
    if (!circuitBreaker.canExecute()) {
      logAiMetric({
        operation: 'generateWithGemini',
        durationMs: Date.now() - startTime,
        cacheHit: false,
        provider: 'circuit_breaker',
        model: 'none',
        status: 'circuit_open_fallback'
      });
      throw new Error('Circuit Breaker OPEN: Gemini API temporalmente en enfriamiento para prevenir saturación.');
    }

    const prompt = this.buildPrompt({ topic, tone, goal, platform, brandName, customInstructions });
    const configuredModel = getSetting('ai_model') || DEFAULT_GEMINI_MODEL;
    const uniqueModels = sanitizeGeminiModels(configuredModel);

    let lastError = null;
    for (const model of uniqueModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await retryWithBackoff(() => axios.post(url, {
          systemInstruction: {
            parts: [{ text: 'Eres un copywriter experto en marketing digital para redes sociales (Facebook e Instagram). Genera directamente el texto final listo para copiar y publicar. No incluyas introducciones como "Aquí tienes tu post", ni notas de explicación ni meta-comentarios.' }]
          },
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.9,
            maxOutputTokens: 4096
          }
        }, { timeout: 20000 }), { maxRetries: 1 });

        const parts = response.data?.candidates?.[0]?.content?.parts || [];
        const actualPart = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
        const finishReason = response.data?.candidates?.[0]?.finishReason;
        // Si el modelo se quedó sin tokens o filtró su razonamiento interno, el texto no es un post: se descarta.
        if (actualPart && (finishReason === 'MAX_TOKENS' || this.looksLikeLeakedReasoning(actualPart))) {
          throw new Error('Gemini devolvió razonamiento interno o texto cortado (' + (finishReason || 'sin motivo') + '); se descarta');
        }
        if (actualPart) {
          const parsed = this.parseAIResponse(actualPart, topic);
          circuitBreaker.recordSuccess();
          noteGeminiSuccess(model);

          logAiMetric({
            operation: 'generateWithGemini',
            durationMs: Date.now() - startTime,
            cacheHit: false,
            provider: 'gemini',
            model,
            status: 'success'
          });

          return parsed;
        }
      } catch (err) {
        lastError = err;
        noteGeminiFailure(model, err);
        console.warn(`[Gemini API] Falló intento con modelo ${model}:`, err.response?.data?.error?.message || err.message);
      }
    }

    circuitBreaker.recordFailure();
    logAiMetric({
      operation: 'generateWithGemini',
      durationMs: Date.now() - startTime,
      cacheHit: false,
      provider: 'gemini',
      status: 'error',
      error: lastError
    });

    throw lastError || new Error('No se pudo generar respuesta con ningún modelo de Gemini.');
  }

  /**
   * Generación mediante OpenAI API
   */
  async generateWithOpenAI({ topic, tone, goal, platform, brandName, customInstructions, apiKey }) {
    const prompt = this.buildPrompt({ topic, tone, goal, platform, brandName, customInstructions });
    const model = getSetting('ai_model') || 'gpt-4o-mini';

    const response = await axios.post('https://api.openai.com/v1/chat/completions', {
      model: model,
      messages: [
        { role: 'system', content: 'Eres un copywriter experto en redes sociales (Facebook e Instagram) especializado en engagement y conversiones.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.7
    }, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });

    const candidate = response.data?.choices?.[0]?.message?.content;
    if (!candidate) throw new Error('No se recibió texto de OpenAI.');

    return this.parseAIResponse(candidate, topic);
  }

  /**
   * Generación mediante Anthropic Claude API
   */
  async generateWithClaude({ topic, tone, goal, platform, brandName, customInstructions, apiKey }) {
    const prompt = this.buildPrompt({ topic, tone, goal, platform, brandName, customInstructions });
    const model = getSetting('ai_model') || 'claude-3-5-sonnet-20241022';

    const response = await axios.post('https://api.anthropic.com/v1/messages', {
      model: model,
      max_tokens: 1000,
      messages: [{ role: 'user', content: prompt }]
    }, {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      }
    });

    const candidate = response.data?.content?.[0]?.text;
    if (!candidate) throw new Error('No se recibió texto de Claude.');

    return this.parseAIResponse(candidate, topic);
  }

  /**
   * Construye el prompt estructurado para los modelos de lenguaje
   */
  buildPrompt({ topic, tone, goal, platform, brandName, customInstructions }) {
    if (customInstructions && customInstructions.length > 50) {
      return `
Negocio / Marca: "${brandName || 'Redes Sociales'}"
Plataforma: ${platform === 'both' ? 'Facebook e Instagram' : platform}
Tema: "${topic}"

${customInstructions}
`;
    }

    const profile = this.getBusinessProfile(brandName, '');
    const resolvedProfile = (profile && profile.contact) ? profile : (brandProfileService.getProfile(brandName) || profile);
    const contactBlock = brandProfileService.buildContactBlock(resolvedProfile);
    const recentCaptions = contentMemoryService.getRecentCaptions({ accountName: brandName, limit: 15 });
    const memoryBlock = contentMemoryService.buildMemoryBlock(recentCaptions);
    const hashtagLine = profile.hashtagBank ? contentMemoryService.pickHashtags(profile, recentCaptions).join(' ') : '';
    const voiceLine = profile.voice ? `VOZ DE LA MARCA: ${profile.voice}` : '';

    const isAgendio = (brandName || '').toLowerCase().includes('agendio');

    if (isAgendio) {
      return `
Eres el estratega y copywriter oficial de Agendio (www.agendio.cl), plataforma de gestión integral para cabañas, hostales y alojamientos turísticos en Chile.
Negocio / Marca: "Agendio (@agendio.cl)"
Plataforma: ${platform === 'both' ? 'Facebook e Instagram' : platform}
Tema: "${topic}"
Tono: cercano, chileno, empático, directo y sin tecnicismos
Objetivo: ${goal || 'calma operativa, cotizaciones y reservas directas 24/7'}
${customInstructions ? `- Instrucciones adicionales: ${customInstructions}` : ''}

${voiceLine}
REGLAS DE ORO DE AGENDIO:
1. PROPUESTA: Vende erradicar los 4 dolores operativos (doble reserva, llamada perdida de noche, planilla de Excel perdida, cobro olvidado), NO funciones técnicas. Taglines: "Nunca más pierdas una reserva." y "La calma de operar bien."
2. GANCHO INICIAL: MENOS de 120 caracteres antes del primer salto de línea para evitar el corte "... más" de Instagram. Ataca el dolor o la oportunidad directamente.
3. VOZ CHILENA Y HUMANA: CERO guiones largos ("—" o "--"). Si necesitas una pausa, usa ".." o saltos de línea.
4. PROHIBIDO CLICHÉS DE IA: Cero "sumérgete", "revolucionario", "en el ajetreado mundo". Habla como un anfitrión chileno conversando con otro.
5. CIERRE CON LLAMADO CLARO: Invita a cotizar en agendio.cl o escribir por WhatsApp (+56 9 7900 4253 / link en bio).
6. HASHTAGS (poner al final, exactamente estos): ${hashtagLine}
7. FORMATO: texto plano para Instagram/Facebook. PROHIBIDO usar markdown (asteriscos, almohadillas de título, guiones de lista); usa saltos de línea y, si hace falta, viñetas con emoji.

${contactBlock ? contactBlock + '\n\n' : ''}${(() => { try { const b = campaignService.buildCampaignBlock(campaignService.getActive({ accountName: brandName })); return b ? b + '\n\n' : ''; } catch (_) { return ''; } })()}${contentMemoryService.buildExamplesBlock(contentMemoryService.getTopExamples({ accountName: brandName, limit: 3 }))}

${memoryBlock}

Entrega ÚNICAMENTE el texto final listo para publicar, sin introducciones ni comentarios explicativos.
`;
    }

    const generalPlan = editorialPlannerService.planStrategy({
      brandName,
      topic,
      tone,
      goal,
      format: 'post'
    });

    const hashtagRule = hashtagLine
      ? `6. HASHTAGS: al final usa exactamente estos: ${hashtagLine}`
      : `6. HASHTAGS 2026: Al final, incluye estrictamente entre 3 y 5 hashtags dimensionados (1 amplio, 2 de nicho/categoría, 1 micro-local ej: #${brandName ? brandName.replace(/[^a-zA-Z0-9]/g, '') : 'Chile'}). NUNCA pongas más de 5 hashtags.`;

    return `
Eres un estratega y copywriter de élite para Instagram y Facebook (Metodología Instagram Skills 2026).
Negocio / Marca: "${brandName || 'Redes Sociales'}"
Plataforma: ${platform === 'both' ? 'Facebook e Instagram' : platform}
Tema: "${topic}"
Tono: ${tone}
Objetivo: ${goal}
${brandName ? `- Negocio / Marca: "${brandName}"` : ''}
- Estrategia Editorial Planificada: "${generalPlan.angleName}" (${generalPlan.intent})
- Enfoque del gancho: "${generalPlan.hookConcept}"
${customInstructions ? `- Instrucciones adicionales: ${customInstructions}` : ''}

${voiceLine}
REGLAS DE ORO OBLIGATORIAS (2026 Instagram Voice & Algorithm Rules):
1. GANCHO INICIAL (Línea 1): DEBE tener MENOS de 120 caracteres antes del primer salto de línea. El algoritmo de Instagram corta con "... más", por lo que la primera línea debe atrapar por sí sola (usa curiosidad, dato numérico específico o verdad contraria).
2. VOZ HUMANA NATURAL Y EQUILIBRADA: CERO guiones largos ("—" o "--"). Si necesitas una pausa, usa ".." o un salto de línea. Nada de frialdad corporativa ni tecnicismos distantes.
3. PROHIBIDO VOCABULARIO DE IA: NO uses "sumérgete", "en el ajetreado mundo de hoy", "descubre", "revolucionario", "desbloquea", "eleva", "un viaje", "no es solo X, es Y", "un tapiz". Habla como una persona real conversando con otra.
4. EMOJIS EQUILIBRADOS Y CÁLIDOS (MODERADOS, 3 A 5 EN TODO EL TEXTO): Usa un número equilibrado de 3 a 5 emojis cálidos, amables y elegantes que aporten cercanía visual (por ejemplo: 🌿, 🏡, ☕, 📍 o un ícono discreto de contacto 📲). PROHIBIDO llenar el post de emojis chillones (cero 🚨, cero 👀, cero 💥), PROHIBIDO colocar emojis al inicio y final de una misma frase (framing).
5. OBJETIVO DE ALCANCE (Sends & Saves): Diseña el cierre para que la gente quiera GUARDAR el post o ENVIÁRSELO a un amigo por DM (los factores #1 del algoritmo actual).
${hashtagRule}
7. CERO FALSAS URGENCIAS NI CLICHÉS REPETITIVOS: PROHIBIDO TERMINANTEMENTE usar expresiones como "Pero ojo...", "Ojo...", "quedan pocas reservas", "apúrate que se acaban" o tácticas artificiales de urgencia. Comunica el llamado a la acción con calidez, confianza, serenidad y hospitalidad.
8. FORMATO: texto plano para Instagram/Facebook. PROHIBIDO usar markdown (asteriscos, almohadillas de título, guiones de lista); usa saltos de línea y, si hace falta, viñetas con emoji.

${contactBlock ? contactBlock + '\n\n' : ''}${(() => { try { const b = campaignService.buildCampaignBlock(campaignService.getActive({ accountName: brandName })); return b ? b + '\n\n' : ''; } catch (_) { return ''; } })()}${contentMemoryService.buildExamplesBlock(contentMemoryService.getTopExamples({ accountName: brandName, limit: 3 }))}

${memoryBlock}

Entrega ÚNICAMENTE el texto final listo para publicar, sin introducciones ni comentarios explicativos.
`;
  }

  /**
   * Parsea la respuesta del LLM a un formato estructurado
   */
  looksLikeLeakedReasoning(text) {
    return /(->|→)\s*\d+\s+characters?\b|\bPasses\.|\bNo dashes\b|\bNo forbidden\b|\bConstraint check\b|\bDraft\s*\d*:/i.test(String(text || ''));
  }

  parseAIResponse(rawText, topic) {
    const cleanText = this.cleanCaptionAI(rawText);
    const cleanedLines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);
    const hook = cleanedLines.length > 0 ? cleanedLines[0] : '';
    const hashtagLine = cleanedLines.filter(l => l.startsWith('#')).join(' ');

    return {
      raw: rawText,
      fullPost: cleanText,
      hook: hook,
      hashtags: hashtagLine || '',
      topic: topic,
      generatedAt: new Date().toISOString()
    };
  }

  /**
   * Limpia y audita un texto con las reglas de Instagram Skills 2026 (ig-humanizer / voice-rules)
   */
  cleanCaptionAI(text) {
    if (!text) return '';
    let cleaned = text;

    // 0. Quitar marcadores markdown no deseados en Instagram/Facebook
    cleaned = cleaned.replace(/\*\*(.*?)\*\*/gs, '$1')
      .replace(/__(.*?)__/gs, '$1')
      .replace(/\*([^\*\n]+)\*/g, '$1');

    // Encabezados markdown (# o ## seguido de espacio) al inicio de línea (sin tocar hashtags como #Algarrobo)
    cleaned = cleaned.replace(/^#{1,6}\s+(.*)$/gm, '$1');

    // Viñetas markdown (- o *) al inicio de línea -> viñeta con punto
    cleaned = cleaned.replace(/^[ \t]*[-\*]\s+/gm, '• ');

    // 1. Reemplazar guiones largos y dobles por salto de línea o ".." de forma lineal sin backtracking
    cleaned = cleaned.replaceAll('—', '.. ')
      .replaceAll('–', '.. ')
      .replaceAll('--', '.. ')
      .replace(/[ \t]{2,}/g, ' ');

    // 2. Limpieza de vocabulario robótico típico
    const buzzwords = [
      { regex: /en el (vertiginoso|ajetreado|acelerado) mundo de hoy[,.]?\s*/gi, rep: '' },
      { regex: /en la era digital[,.]?\s*/gi, rep: '' },
      { regex: /sumérgete en\s+/gi, rep: 'conoce ' },
      { regex: /descubre un mundo de\s+/gi, rep: 'descubre ' },
      { regex: /un tapiz de\s+/gi, rep: 'una variedad de ' },
      { regex: /eleva tus?\s+/gi, rep: 'mejora tus ' },
      { regex: /desbloquea tus?\s+/gi, rep: 'logra tus ' },
      { regex: /un viaje hacia\s+/gi, rep: 'el camino a ' }
    ];

    buzzwords.forEach(bw => {
      cleaned = cleaned.replace(bw.regex, bw.rep);
    });

    // 3. Erradicación de fórmulas repetitivas de escasez y "pero ojo"
    cleaned = cleaned.replace(/pero ojo[….,\s]*[\p{Extended_Pictographic}\s]*¡?(nos van quedando|nos quedan) las últimas cabañas y suites disponibles!?[^\n]*/giu, 'Para asegurar tus fechas preferidas con tranquilidad, te sugerimos coordinar tu estadía con anticipación.');
    cleaned = cleaned.replace(/pero ojo[….,\s]*[\p{Extended_Pictographic}\s]*/giu, '');
    cleaned = cleaned.replace(/ojo con esto[….,\s]*/giu, '');
    cleaned = cleaned.replace(/ojo[….,\s]+¡nos van quedando/giu, 'Nos van quedando');

    // 4. Desarmar framing de emojis al inicio y final de una misma línea (solo espacios horizontales)
    cleaned = cleaned.replace(/^[ \t]*[\p{Extended_Pictographic}]+[ \t]*(.*?)[ \t]*[\p{Extended_Pictographic}]+[ \t]*$/gmu, (match, inner) => {
      return inner.trim().length > 3 ? inner.trim() : match;
    });

    // 5. Eliminar únicamente emojis chillones de alarma o urgencia artificial (conservando los cálidos: 🏡, 🌿, ☕, 🥩, ❤️, etc.)
    cleaned = cleaned.replace(/[👀🚨💥]/gu, '');

    // 6. Presupuesto equilibrado de emojis: permitir hasta 5 emojis cálidos y conservar siempre iconos funcionales de contacto
    let emojiCount = 0;
    cleaned = cleaned.replace(/\p{Extended_Pictographic}/gu, (match) => {
      if (/^[📲📍📞💬✉️]$/u.test(match)) return match;
      emojiCount++;
      return emojiCount <= COPY_RULES.MAX_EMOJIS ? match : '';
    });

    // 7. Eliminar líneas que solo contienen puntuación, guiones, puntos y espacios (ej: '.. -', '--', '...')
    cleaned = cleaned.replace(/^[ \t]*[.\-–—_\s]*[.\-–—_][.\-–—_\s]*$/gm, '');

    // 8. RECORTAR HASHTAGS DETERMINÍSTICAMENTE (MÁXIMO 5 HASHTAGS)
    const hashtagMatches = cleaned.match(/#[a-zA-Z0-9_áéíóúñÁÉÍÓÚÑ]+/g);
    if (hashtagMatches && hashtagMatches.length > COPY_RULES.HASHTAGS_MAX) {
      const keepTags = hashtagMatches.slice(0, COPY_RULES.HASHTAGS_MAX);
      cleaned = cleaned.replace(/(#[a-z0-9_áéíóúñ]+\s*)+$/gi, '').trim();
      cleaned += '\n\n' + keepTags.join(' ');
    }

    // 9. Normalizar espacios horizontales y saltos de línea
    cleaned = cleaned.replace(/[ \t]{2,}/g, ' ')
      .replace(/^[ \t]+/gm, '')
      .replace(/\n{3,}/g, '\n\n');

    return cleaned.trim();
  }

  /**
   * Reescribe un texto siguiendo una instrucción libre del dueño ("enfócalo en X", "evita Y").
   */
  async rewriteCaption({ caption, instruction, brandName = '' }) {
    if (!caption || !instruction) throw new Error('Faltan el texto y la instrucción.');
    const apiKey = this.getApiKey();
    if (!apiKey) throw new Error('No hay API key de Gemini configurada.');
    const prompt = `Eres el community manager de ${brandName || 'la marca'} en Chile. Reescribe esta publicación de Instagram/Facebook aplicando la instrucción del dueño.

TEXTO ACTUAL:
"""
${caption}
"""

INSTRUCCIÓN DEL DUEÑO (es una DIRECCIÓN para ti, no texto para copiar. Cumple su intención; si pide evitar algo, no lo menciones ni lo insinúes):
"${String(instruction).slice(0, 500)}"

CÓMO TRABAJAR (piensa antes de escribir):
1. Entiende qué quiere lograr el dueño con la instrucción (nuevo enfoque, otro público, otro tono, evitar un tema).
2. Elige un ángulo nuevo y concreto para ese enfoque. Escribe una publicación distinta, no un parche sobre el texto anterior: gancho nuevo, estructura distinta, frases nuevas.
3. PROHIBIDO pegar frases de la instrucción tal cual en el post ni copiar oraciones del texto actual. Expresa las ideas con tus propias palabras, como lo diría una persona real al contarlo.
4. Aprovecha solo los hechos reales del texto actual (servicios, lugar, contacto); lo demás debe sonar fresco.

REGLAS:
- Mantén tono cálido y natural de persona real. Sin guiones largos (—, –, --).
- Primera línea: gancho de máximo 120 caracteres.
- Conserva EXACTOS los datos de contacto (teléfono, web, dirección) y pon 3 a 5 hashtags al final, coherentes con el nuevo enfoque.
- No inventes servicios, precios ni datos que no estén en el texto actual.
- Responde SOLO con el texto final, sin notas, listas de verificación ni explicaciones.`;
    const grams = (t, n = 5) => {
      const w = String(t || '').toLowerCase().replace(/[^a-záéíóúñü0-9\s]/gi, ' ').split(/\s+/).filter(Boolean);
      const set = new Set();
      for (let i = 0; i + n <= w.length; i++) set.add(w.slice(i, i + n).join(' '));
      return set;
    };
    const instrGrams = grams(instruction, 4);
    const origGrams = grams(caption, 5);
    const tooSimilar = (out) => {
      const og = grams(out, 5);
      if (og.size === 0) return false;
      let fromOrig = 0;
      og.forEach(g => { if (origGrams.has(g)) fromOrig++; });
      const copiesInstruction = [...grams(out, 4)].some(g => instrGrams.has(g));
      return copiesInstruction || fromOrig / og.size > 0.35;
    };
    let lastErr = null;
    let firstValid = null;
    for (const m of sanitizeGeminiModels(getSetting('ai_model'))) {
      try {
        const res = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 1.0, maxOutputTokens: 4096 }
        }, { timeout: 30000 });
        const cand = res.data?.candidates?.[0];
        const parts = cand?.content?.parts || [];
        const text = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
        if (!text || cand?.finishReason === 'MAX_TOKENS' || this.looksLikeLeakedReasoning(text)) {
          throw new Error('Respuesta cortada o inválida');
        }
        const cleaned = this.cleanCaptionAI(text.trim());
        if (tooSimilar(cleaned)) {
          // Repite la instrucción o el texto original: se guarda como respaldo y se prueba con el siguiente modelo
          if (!firstValid) firstValid = cleaned;
          console.warn(`[rewriteCaption] ${m} devolvió texto muy parecido al original o a la instrucción; reintentando`);
          continue;
        }
        return cleaned;
      } catch (e) {
        lastErr = e;
        console.warn(`[rewriteCaption] Falló con ${m}:`, e.response?.data?.error?.message || e.message);
      }
    }
    if (firstValid) return firstValid;
    throw lastErr || new Error('No se pudo reescribir el texto.');
  }

  /**
   * Auditoría y humanización avanzada con IA (ig-humanizer)
   */
  async humanizeCaption({ caption, brandName = '' }) {
    if (!caption) return { success: false, error: 'Se requiere un texto para auditar.' };

    const firstLine = caption.split('\n').map(l => l.trim()).find(Boolean) || '';
    const hookLength = firstLine.length;
    const hasEmDash = /[—–]|--/.test(caption);
    const aiBuzzwordsFound = [];
    const blacklist = ['sumérgete', 'vertiginoso', 'ajetreado', 'tapiz', 'desbloquea', 'eleva', 'revolucionario', 'leverage', 'delve', 'paradigma'];
    blacklist.forEach(w => {
      if (new RegExp(w, 'i').test(caption)) aiBuzzwordsFound.push(w);
    });

    const hashtags = caption.match(/#[a-zA-Z0-9_áéíóúñÁÉÍÓÚÑ]+/g) || [];
    const emojis = caption.match(/\p{Extended_Pictographic}/gu) || [];

    let score = 100;
    const issues = [];
    if (hookLength > 125) {
      score -= 25;
      issues.push(`El gancho inicial tiene ${hookLength} caracteres (debe tener menos de 125 antes de que Instagram corte con "... más").`);
    }
    if (hasEmDash) {
      score -= 20;
      issues.push('Contiene guiones largos ("—" o "--"), el principal delator de textos generados por IA.');
    }
    if (aiBuzzwordsFound.length > 0) {
      score -= 20;
      issues.push(`Usa palabras cliché de bot: ${aiBuzzwordsFound.join(', ')}.`);
    }
    if (hashtags.length > 6) {
      score -= 15;
      issues.push(`Tiene ${hashtags.length} hashtags. En 2026 el algoritmo penaliza el exceso; lo óptimo son de 5 a 6 tags selectos.`);
    }
    if (emojis.length > 6) {
      score -= 15;
      issues.push(`Tiene ${emojis.length} emojis. Para un tono equilibrado y cálido sin parecer spam, se recomienda un rango de 3 a 5 emojis bien colocados.`);
    }

    let humanizedRewrite = this.cleanCaptionAI(caption);
    const apiKey = this.getApiKey();

    if (apiKey) {
      const modelsToTry = sanitizeGeminiModels(getSetting('ai_model'));
      for (const m of modelsToTry) {
        try {
          const prompt = `
Eres un editor humano experto en redes sociales aplicando el skill "ig-humanizer 2026".
Reescribe la siguiente publicación para que suene 100% como una persona real conversando en Instagram:
Texto original:
"""
${caption}
"""

REGLAS DE ORO OBLIGATORIAS:
1. Línea 1 (Hook): MÁXIMO 120 caracteres. Debe atrapar antes del corte "... más".
2. CERO guiones largos ("—", "–", "--"). Usa ".." o saltos de línea.
3. CERO palabras cliché de IA ("sumérgete", "revolucionario", "eleva", "desbloquea", "un viaje", etc.).
4. Si el post incluye dirección ("📍 Encuéntralo en Kmarket Algarrobo\nEl Boldo 366, local 13, Espacio Algarrobo, Algarrobo"), CONSÉRVALA EXACTA.
5. AL FINAL, ENTRE 3 Y 5 HASHTAGS SELECTOS (elimina todos los demás hashtags sobrantes).
6. Cierre cálido y natural.

Devuelve ÚNICAMENTE el texto final reescrito, sin notas ni explicaciones.
`;
          const res = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
            contents: [{ parts: [{ text: prompt }] }]
          }, { timeout: 12000 });

          const parts = res.data?.candidates?.[0]?.content?.parts || [];
          const resultText = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
          if (resultText) {
            humanizedRewrite = this.cleanCaptionAI(resultText.trim());
            break;
          }
        } catch (e) {
          console.warn(`Intento de humanización con ${m} falló:`, e.message);
        }
      }
    }

    return {
      success: true,
      original: caption,
      humanized: humanizedRewrite,
      hookLength,
      hookStatus: hookLength <= 125 ? 'optimal' : 'too_long',
      hasEmDash,
      aiBuzzwordsFound,
      hashtagCount: hashtags.length,
      emojiCount: emojis.length,
      score: Math.max(10, score),
      issues
    };
  }

  /**
   * Planificador de Carruseles Slide a Slide (ig-carousel-planner / carousel-structure.md)
   */
  async planCarousel({ topic, slidesCount = 6, goal = 'saves', brandName = '' }) {
    const apiKey = this.getApiKey();
    const prompt = `
Eres un diseñador de carruseles de Instagram viral 2026 (Skill: ig-carousel-planner).
Tema: "${topic}"
Negocio / Marca: "${brandName || 'Instagram'}"
Cantidad de diapositivas: ${slidesCount}
Objetivo algorítmico: ${goal} (saves = guardados, shares = compartir a amigos)

Genera la estructura slide a slide exacta para un carrusel de alta retención.
Devuelve un JSON válido con esta estructura:
{
  "title": "Título del Carrusel",
  "slides": [
    {
      "slideNumber": 1,
      "type": "hook_cover",
      "visualIdea": "Descripción visual de la imagen o diseño 4:5",
      "headline": "Texto grande gancho en la imagen (menos de 8 palabras)",
      "subtext": "Subtítulo intrigante"
    },
    {
      "slideNumber": 2,
      "type": "context_problem",
      "visualIdea": "Descripción visual",
      "headline": "El problema o contexto real",
      "subtext": "Detalle breve"
    }
  ],
  "caption": "Copy para el texto del post con gancho < 125 caracteres y 3-5 hashtags",
  "recommendedAudio": "Sugerencia de estilo de audio en tendencia"
}
`;

    if (apiKey) {
      for (const m of sanitizeGeminiModels(getSetting('ai_model'))) {
        try {
          const res = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" }
          }, { timeout: 20000 });

          const parts = res.data?.candidates?.[0]?.content?.parts || [];
          const rawJson = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
          if (rawJson) {
            return JSON.parse(rawJson);
          }
        } catch (err) {
          console.warn(`Fallo llamada JSON carrusel en Gemini (${m}):`, err.response?.data?.error?.message || err.message);
        }
      }
    }

    // Plantilla de Carrusel 2026 local
    return {
      title: `${topic}: Guía Paso a Paso`,
      slides: [
        { slideNumber: 1, type: 'hook_cover', headline: `Lo que nadie te dijo sobre ${topic.slice(0, 30)}`, subtext: 'Desliza para ver la verdad 👉', visualIdea: 'Foto limpia de producto o espacio con tipografía grande y centrada.' },
        { slideNumber: 2, type: 'context_problem', headline: 'El error común que todos cometen', subtext: 'Creer que más es mejor...', visualIdea: 'Comparativa visual o gráfico de atención.' },
        { slideNumber: 3, type: 'value_step_1', headline: 'Paso 1: La base fundamental', subtext: 'Empieza por lo simple y de calidad.', visualIdea: 'Foto en primer plano del producto.' },
        { slideNumber: 4, type: 'value_step_2', headline: 'Paso 2: El secreto del sabor / experiencia', subtext: 'El detalle que marca la diferencia.', visualIdea: 'Detalle de uso o preparación.' },
        { slideNumber: 5, type: 'payoff_summary', headline: 'En resumen', subtext: 'Todo se reduce a estos 2 puntos clave.', visualIdea: 'Lista de verificación limpia.' },
        { slideNumber: 6, type: 'cta_save', headline: '¿Te sirvió este dato?', subtext: '💾 Guarda este post para después y compártelo con alguien que lo necesite.', visualIdea: 'Fondo de marca con icono grande de Guardar y Compartir.' }
      ],
      caption: `Lo que nadie te dijo sobre ${topic}.\n\nTe dejamos la guía completa en las diapositivas de arriba para que no cometas los mismos errores..\n\n💾 Guarda este carrusel para tenerlo a mano cuando lo necesites.\n\n#${topic.replace(/[^a-zA-Z0-9]/g, '')} #TipsInstagram #Algarrobo`,
      recommendedAudio: 'Audio suave lofi o chill hop instrumental sin letra'
    };
  }

  /**
   * Estrategia de Hashtags 2026 (3 a 5 tags por tamaño / ig-hashtag-strategist)
   */
  async generateHashtagStrategy({ topic, brandName = '', location = 'Algarrobo Chile' }) {
    const cleanTopic = (topic || '').replace(/[^a-zA-Z0-9]/g, '');
    const cleanBrand = (brandName || '').replace(/[^a-zA-Z0-9]/g, '');

    const broad = [`#${cleanTopic || 'Lifestyle'}`, '#InstagramTips', '#KFood', '#TurismoChile'];
    const mid = [`#${cleanTopic}Chile`, `#${cleanTopic}Oficial`, '#SaboresDelMundo', '#EscapadaPerfecta'];
    const niche = [`#${cleanBrand || 'Algarrobo'}`, '#AlgarroboChile', '#ElQuisco', '#LitoralCentral'];

    return {
      strategy: '3-5 Sized Hashtags (2026 Algorithm Standard)',
      broad: broad[0],
      mid: [mid[0], mid[1] || '#PanoramasChile'],
      niche: niche.slice(0, 2),
      recommendedBlock: `${broad[0]} ${mid[0]} ${niche[0]} ${niche[1] || ''}`.trim(),
      reason: 'En 2026 los hashtags funcionan como etiquetas de categorización. 1 tag amplio sitúa el tema general, 2 tags de nicho alcanzan a usuarios interesados y 1-2 locales conectan con tu público geográfico real.'
    };
  }

  /**
   * Generador de plantillas copywriting inteligentes con planificación editorial (100% offline / local)
   */
  generateSmartTemplate({ topic, tone = 'engaging', goal = 'engagement', platform = 'both', brandName = '' }) {
    const brand = brandName ? ` en ${brandName}` : '';
    
    // 🧠 Planificación editorial automática para generación offline
    const plan = editorialPlannerService.planStrategy({
      brandName,
      topic,
      tone,
      goal,
      format: 'post'
    });

    if (plan.isCampina) {
      const campinaPost = editorialPlannerService.getFallbackCopy(plan, {
        theme: topic,
        topic,
        brandName: 'Cabañas La Campiña - Algarrobo'
      });
      return {
        fullPost: campinaPost,
        hook: campinaPost.split('\n')[0] || `Descubre el descanso en Cabañas La Campiña 🏡`,
        cta: '📲 Reservas y consultas por WhatsApp: +56 9 7900 4253',
        editorialPlan: plan,
        hashtags: '#cabañaslacampiña #algarrobo #descanso #naturaleza #litoralcentral',
        topic,
        generatedAt: new Date().toISOString()
      };
    }

    // Conjuntos de ganchos sobrios y elegantes (máx 1 emoji sutil)
    const hooks = {
      sales: [
        `Lo que estabas buscando para tu día a día ya está disponible${brand}.`,
        `Si buscas resultados auténticos con ${topic}, hay detalles que marcan la diferencia.`,
        `Una propuesta pensada para quienes valoran la calidad y el buen servicio${brand}.`
      ],
      educational: [
        `3 claves esenciales que conviene tener en cuenta sobre ${topic}:`,
        `Una guía rápida y práctica sobre ${topic} para guardar y revisar con calma.`,
        `El aspecto más relevante al momento de evaluar ${topic} (y cómo abordarlo bien):`
      ],
      inspirational: [
        `Cada cambio significativo comienza con una decisión consciente${brand}.`,
        `La constancia y el cuidado en los detalles superan cualquier atajo en ${topic}.`,
        `La tranquilidad de hacer las cosas bien empieza con una pausa necesaria.`
      ],
      engaging: [
        `Hablemos con sinceridad sobre ${topic}: ¿cuál ha sido tu mayor experiencia?`,
        `¿Qué valoras más al momento de elegir una propuesta como esta? Cuéntanos.`,
        `Una mirada diferente sobre ${topic} que te puede interesar compartir.`
      ]
    };

    const selectedHooks = hooks[tone] || hooks.engaging;
    const hook = selectedHooks[Math.floor(Math.random() * selectedHooks.length)];

    // Llamados a la acción sobrios y directos
    const ctas = [
      `Guarda esta publicación para revisarla cuando lo necesites o compártela con quien le sea útil.`,
      `Déjanos tu opinión en los comentarios: nos interesa conocer tu experiencia.`,
      `Para consultas directas o más detalles, puedes visitar el enlace en nuestra biografía.`,
      `Si deseas más información sobre fechas o disponibilidad, escríbenos un mensaje directo.`
    ];
    const cta = ctas[Math.floor(Math.random() * ctas.length)];

    // Hashtags limpios y temáticos (máximo 5)
    const cleanTag = topic.toLowerCase().replace(/[^a-záéíóúñ0-9]/g, '');
    const hashtags = [
      `#${cleanTag}`,
      '#socialmedia',
      '#comunidad',
      '#calidad',
      '#experiencia'
    ].join(' ');

    const soberEmoji = plan.soberEmojis?.[0] || '🌿';

    const postContent = `${soberEmoji} ${hook}

Cuando se trata de ${topic}, la claridad y el cuidado en cada detalle son fundamentales para construir una relación cercana y de confianza.

Aspectos clave para tener en cuenta:
• Calidad y coherencia en cada paso que das
• Escuchar a tu comunidad y atender sus necesidades reales
• Avanzar con tranquilidad manteniendo siempre tu esencia

${cta}

${hashtags}`;

    return {
      fullPost: postContent,
      hook: hook,
      cta: cta,
      editorialPlan: plan,
      hashtags: hashtags,
      topic: topic,
      generatedAt: new Date().toISOString()
    };
  }

  /**
   * Generador Especializado para Kmarket: Diseñador Gráfico 4:5 + Copy
   */
  async generateKmarketProduct({ productName, description = '', extraNotes = '' }) {
    const descSection = description ? `\nDetalles: ${description}` : '';
    const notesSection = extraNotes ? `\nNotas: ${extraNotes}` : '';
    const masterImagePrompt = `Actúa como diseñador gráfico senior experto en marketing. Crea una imagen publicitaria de este producto ("${productName}"), 4:5 vertical para Instagram, usando la foto adjunta como referencia obligatoria del producto.

REGLAS:
1. ENVASE INTOCABLE: NO redibujes, rediseñes ni reinterpretes el envase de la foto. Si aparece en la imagen, debe ser idéntico al de la foto: misma forma, ilustraciones, logo, textos y colores. Si no puedes conservarlo exacto, muestra solo el producto (sin envase) en vez de inventar un envase nuevo.
2. ESCENA NUEVA: crea una escena publicitaria apetitosa alrededor del producto (fondo, luz y composición propios); no copies la foto tal cual. Puedes buscar online cómo luce el producto por fuera del envase, solo para representarlo con fidelidad.
3. TITULAR: el nombre del producto en español, con un lettering inspirado en el logo del envase (mismo carácter, proporciones y color), limpio y elegante: sin redondear, sin estilo cómic, sin contornos gruesos ni bordes de color, sin sombras fuertes ni efectos 3D y sin tipografías genéricas.
4. SUBTÍTULO: una línea corta, en fuente más pequeña, sobria y coherente con el titular.
5. Todo el texto en español y con ortografía correcta. No menciones ninguna tienda ni pongas frases como "comprar ahora". La marca y el "sabor coreano" solo de forma pequeña y discreta.\n\nProducto: ${productName}${descSection}${notesSection}`;

    const kmarketProfile = brandProfileService.getProfile('Kmarket') || this.getBusinessProfile('Kmarket', '');
    const contactBlock = brandProfileService.buildContactBlock(kmarketProfile);

    const promptForCopy = `
Eres el copywriter oficial de "Kmarket - Algarrobo". Debes redactar la publicación siguiendo EXACTAMENTE la estructura, tono sobrio, dirección física y moderación de hashtags de este post oficial de Kmarket:

FORMATO OFICIAL DE REFERENCIA OBLIGATORIA:
"""
Descubre el auténtico sabor del matcha en Kmarket Algarrobo 🍵

El té Matcha es una de las bebidas más tradicionales y apreciadas de Asia. Elaborado a partir de hojas de té verde finamente molidas, destaca por su intenso color verde, su sabor suave con notas vegetales y su gran versatilidad.

✨ ¿Qué lo hace especial?
A diferencia de un té tradicional, con el matcha disfrutas la hoja completa, obteniendo una bebida de sabor intenso y textura cremosa al prepararlo correctamente.

☕ Perfecto para disfrutar como:
• Matcha latte caliente o frío
• Té tradicional japonés
• Smoothies y frappés
• Postres, galletas, queques y helados

🌿 Su sabor único lo ha convertido en uno de los ingredientes más populares para quienes disfrutan de nuevas experiencias gastronómicas.

📍 Encuéntralo en Kmarket Algarrobo
El Boldo 366, local 13, Espacio Algarrobo, Algarrobo

🧡 Descubre por qué el matcha ha conquistado a millones de personas alrededor del mundo.

#KmarketAlgarrobo #Matcha #TeMatcha #MatchaLover #KFood
"""

DATOS DEL PRODUCTO A REDACTAR AHORA:
- Producto: "${productName}"
- Características: "${description}"
${extraNotes ? `- Notas adicionales: "${extraNotes}"` : ''}

REGLAS DE ORO OBLIGATORIAS:
1. Primera línea: Título llamativo + "en Kmarket Algarrobo" con COMO MÁXIMO un emoji temático (nunca emojis al inicio y al final de la misma línea).
2. Párrafo 1 (Presentación): Qué es el producto, de dónde proviene y qué destaca de su textura o sabor.
3. Sección "✨ ¿Qué lo hace especial?": 1 párrafo conciso explicando su valor o autenticidad.
4. Sección con viñetas: "[Emoji temático] Perfecto para disfrutar como:" (o "Ideal para disfrutar:"), seguido de 3 a 4 opciones prácticas con viñeta "•".
5. Párrafo breve de conexión y experiencia gastronómica.
6. SIEMPRE INCLUIR LA DIRECCIÓN FÍSICA EXACTA:
📍 Encuéntralo en Kmarket Algarrobo
El Boldo 366, local 13, Espacio Algarrobo, Algarrobo
7. Cierre cálido con emoji 🧡 invitando a probarlo o descubrirlo.
8. ENTRE 3 Y 5 HASHTAGS. Incluye siempre #KmarketAlgarrobo #KFood y los específicos del producto.
9. FORMATO: texto plano para Instagram/Facebook. PROHIBIDO usar markdown (asteriscos, almohadillas de título, guiones de lista); usa saltos de línea y, si hace falta, viñetas con emoji.

${contactBlock ? contactBlock + '\n\n' : ''}${(() => { try { const b = campaignService.buildCampaignBlock(campaignService.getActive({ accountName: 'Kmarket' })); return b ? b + '\n\n' : ''; } catch (_) { return ''; } })()}${contentMemoryService.buildExamplesBlock(contentMemoryService.getTopExamples({ accountName: 'Kmarket', limit: 3 }))}

${contentMemoryService.buildMemoryBlock(contentMemoryService.getRecentCaptions({ accountName: 'Kmarket', limit: 15 }))}

Entrega ÚNICAMENTE el texto final listo para publicar en Instagram.
`;

    let postCopy = '';
    const apiKey = getSetting('ai_api_key') || process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        const res = await this.generateWithGemini({
          topic: `Producto destacado: ${productName}. ${description}`,
          tone: 'sobrio y apetitoso',
          goal: 'ventas en tienda',
          platform: 'both',
          brandName: 'Kmarket - Algarrobo',
          customInstructions: promptForCopy,
          apiKey
        });
        postCopy = res.fullPost;
      } catch (err) {
        // En caso de fallo o timeout de la API externa de Gemini, se utiliza el copy local estándar verificado
        console.warn('Fallo llamada a Gemini en generateKmarketProduct, usando fallback local:', err.message);
        postCopy = `🥢✨ Descubre ${productName} en Kmarket Algarrobo ✨🥢\n\n${description || 'Un producto tradicional y apreciado, perfecto para disfrutar de la gastronomía asiática en casa.'}\n\n✨ ¿Qué lo hace especial?\nSu calidad auténtica, sabor inconfundible y la frescura que lo convierten en un favorito indiscutido.\n\n🍜 Perfecto para disfrutar como:\n• Snack o antojo en cualquier momento\n• Para compartir con amigos y familia\n• Acompañando tus momentos de descanso y series\n\n🌿 Una experiencia culinaria única que ahora tienes a pasos de la playa.\n\n📍 Encuéntralo en Kmarket Algarrobo\nEl Boldo 366, local 13, Espacio Algarrobo, Algarrobo\n\n🧡 ¡Ven a conocerlo y déjate sorprender!\n\n#KmarketAlgarrobo #${productName.replace(/[^a-zA-Z0-9]/g, '')} #KFood #SnacksCoreanos #AlgarroboMoments`;
      }
    } else {
      postCopy = `🥢✨ Descubre ${productName} en Kmarket Algarrobo ✨🥢\n\n${description || 'Un producto tradicional y apreciado, perfecto para disfrutar de la gastronomía asiática en casa.'}\n\n✨ ¿Qué lo hace especial?\nSu calidad auténtica, sabor inconfundible y la frescura que lo convierten en un favorito indiscutido.\n\n🍜 Perfecto para disfrutar como:\n• Snack o antojo en cualquier momento\n• Para compartir con amigos y familia\n• Acompañando tus momentos de descanso y series\n\n🌿 Una experiencia culinaria única que ahora tienes a pasos de la playa.\n\n📍 Encuéntralo en Kmarket Algarrobo\nEl Boldo 366, local 13, Espacio Algarrobo, Algarrobo\n\n🧡 ¡Ven a conocerlo y déjate sorprender!\n\n#KmarketAlgarrobo #${productName.replace(/[^a-zA-Z0-9]/g, '')} #KFood #SnacksCoreanos #AlgarroboMoments`;
    }

    // Asegurar que pase por el sanitizador para garantizar menos de 7 hashtags
    postCopy = this.cleanCaptionAI(postCopy);

    return {
      productName,
      masterImagePrompt,
      postCopy
    };
  }

  /**
   * Catálogo Maestro de Estilos Tipográficos para Cabañas La Campiña
   * Erradica las fuentes genéricas y "AI Slop", aplicando dirección de arte publicitaria con carácter.
   */
  getCampinaTypographyStyles() {
    return [
      {
        id: 'auto',
        name: '✨ Auto-detectar por IA según el tema',
        shortName: 'Auto-detectar',
        vibe: 'La IA analiza el enfoque y escoge la tipografía óptima',
        icon: '✨',
        badgeColor: 'rgba(59, 130, 246, 0.15)',
        textColorCss: '#3b82f6',
        description: 'Analiza si el tema es quincho, escapada de pareja, naturaleza o festivo y selecciona la fuente ideal.',
        fontFamilies: ['']
      },
      {
        id: 'rustic_timber',
        name: '🪵 Rústico Noble & Madera Tallada (Lodge Craft)',
        shortName: 'Rústico Noble',
        vibe: 'Cabañas rústicas, quinchos privados, asados al fuego',
        icon: '🪵',
        badgeColor: 'rgba(217, 119, 6, 0.15)',
        textColorCss: '#d97706',
        description: 'Tipografía display robusta inspirada en rótulos tallados en madera noble o forja rústica. Bisel cálido y sombra natural proyectada.',
        fontFamilies: ['Bebas Neue', 'Oswald', 'Barlow Condensed']
      },
      {
        id: 'kinfolk_luxury',
        name: '✨ Serif Editorial Boutique (Kinfolk / Vogue Living)',
        shortName: 'Serif Boutique',
        vibe: 'Suites de pareja, descanso sereno, lujo silencioso',
        icon: '✨',
        badgeColor: 'rgba(168, 85, 247, 0.15)',
        textColorCss: '#a855f7',
        description: 'Serif de altísimo contraste con ligaduras refinadas y elegancia editorial contemporánea. Tono blanco marfil y resplandor sutil.',
        fontFamilies: ['Cormorant Garamond', 'Playfair Display', 'Lora']
      },
      {
        id: 'natgeo_adventure',
        name: '🏔️ Display Bold Naturaleza (National Geographic / Adventure)',
        shortName: 'Bold Naturaleza',
        vibe: 'Senderos de pinos, aire libre, vacaciones familiares enérgicas',
        icon: '🏔️',
        badgeColor: 'rgba(16, 185, 129, 0.15)',
        textColorCss: '#10b981',
        description: 'Sans-serif condensada monumental, mayúsculas geométricas de gran peso visual, trazo limpio y sombra arquitectónica sólida.',
        fontFamilies: ['Anton', 'Oswald', 'League Gothic']
      },
      {
        id: 'botanical_minimal',
        name: '🌿 Botánica Minimalista & Zen (Estilo Aēsop / Cereal)',
        shortName: 'Botánica Zen',
        vibe: 'Jardines temáticos, silencio, desconexión sin pantallas',
        icon: '🌿',
        badgeColor: 'rgba(14, 165, 233, 0.15)',
        textColorCss: '#0ea5e9',
        description: 'Sans-serif geométrica refinada, ligera y sumamente espaciada (letter-spacing amplio). Elegancia zen y máximo respiro visual.',
        fontFamilies: ['Montserrat', 'Josefin Sans', 'Lato']
      },
      {
        id: 'patria_heritage',
        name: '🇨🇱 Tradición & Folclor Noble (Fiestas Patrias & Campo Chileno)',
        shortName: 'Tradición Chilena',
        vibe: '18 de septiembre, fonda familiar, asados dieciocheros',
        icon: '🇨🇱',
        badgeColor: 'rgba(239, 68, 68, 0.15)',
        textColorCss: '#ef4444',
        description: 'Tipografía display con carácter de imprenta tradicional chilena estilizada. Remates firmes, calidez campestre y celebración auténtica.',
        fontFamilies: ['Alfa Slab One', 'Rye', 'Bevan']
      },
      {
        id: 'handcraft_script',
        name: '✍️ Rotulado a Mano & Sans de Apoyo (Handcraft Script)',
        shortName: 'Handcraft Script',
        vibe: 'Cálido, artesanal, toques humanos y espontáneos',
        icon: '✍️',
        badgeColor: 'rgba(245, 158, 11, 0.15)',
        textColorCss: '#f59e0b',
        description: 'Rotulado a mano cálido con sans de apoyo. Trazos caligráficos fluidos combinados con una tipografía sans-serif limpia para un equilibrio orgánico.',
        fontFamilies: ['Caveat Brush', 'Kaushan Script', 'Montserrat']
      },
      {
        id: 'retro_travel_70s',
        name: '🏕️ Cartel de Viaje Años 70 & Curvas Vintage (Retro Travel)',
        shortName: 'Retro Travel 70s',
        vibe: 'Nostalgia de vacaciones, viajes por carretera, aventura vintage',
        icon: '🏕️',
        badgeColor: 'rgba(234, 88, 12, 0.15)',
        textColorCss: '#ea580c',
        description: 'Tipografía redondeada retro inspirada en carteles de viaje de los años 70. Curvas generosas, peso rotundo y personalidad relajada.',
        fontFamilies: ['Chewy', 'Fredoka', 'Righteous']
      },
      {
        id: 'art_deco_geometric',
        name: '🍸 Art Déco Geométrico de Resort (Boutique Heritage)',
        shortName: 'Art Déco Resort',
        vibe: 'Hotelería boutique clásica, geometría refinada, glamour sereno',
        icon: '🍸',
        badgeColor: 'rgba(99, 102, 241, 0.15)',
        textColorCss: '#6366f1',
        description: 'Art Déco geométrico de resort. Líneas estilizadas, proporciones elegantes y detalles arquitectónicos de cartelería clásica de descanso.',
        fontFamilies: ['Poiret One', 'Josefin Sans', 'Limelight']
      },
      {
        id: 'celebration_modern',
        name: '🥂 Sans Geométrica Gruesa & Serif Cursiva (Celebration Modern)',
        shortName: 'Celebration Modern',
        vibe: 'Año Nuevo, Navidad, celebraciones familiares y fechas festivas',
        icon: '🥂',
        badgeColor: 'rgba(217, 70, 239, 0.15)',
        textColorCss: '#d946ef',
        description: 'Sans geométrica gruesa combinada con serif cursiva de autor, pensada para Año Nuevo y Navidad con impacto visual y sofisticación festiva.',
        fontFamilies: ['Poppins', 'Playfair Display Italic', 'Montserrat']
      }
    ];
  }

  detectCampinaTypographyStyle(theme = '', targetDate = '') {
    const text = `${theme} ${targetDate}`.toLowerCase();
    if (/(año nuevo|ano nuevo|fin de año|navidad|nochebuena|navideñ)/i.test(text)) {
      return 'celebration_modern';
    }
    const has18Patria = (hasWord(text, '18') && (text.includes('septiembre') || text.includes('patria') || text.includes('dieciocho'))) || /(^|[^a-záéíóúñ0-9])el 18($|[^a-záéíóúñ0-9])/i.test(text);
    if (has18Patria || text.includes('septiembre') || text.includes('patria') || text.includes('chilenidad') || text.includes('fonda') || hasWord(text, 'fiesta')) {
      return 'patria_heritage';
    }
    if (text.includes('asado') || text.includes('quincho') || text.includes('parrilla') || text.includes('carne') || text.includes('fuego') || text.includes('leña')) {
      return 'rustic_timber';
    }
    if (text.includes('pareja') || text.includes('suite') || text.includes('romántic') || text.includes('dos') || text.includes('aniversario') || text.includes('vino')) {
      return 'kinfolk_luxury';
    }
    if (text.includes('sendero') || text.includes('caminar') || text.includes('aventura') || text.includes('bosque') || text.includes('familia') || text.includes('niño') || text.includes('juego') || text.includes('vacaciones')) {
      return 'natgeo_adventure';
    }
    if (text.includes('silencio') || text.includes('pantalla') || text.includes('paz') || text.includes('jardín') || text.includes('zen') || text.includes('lectura') || text.includes('desconex')) {
      return 'botanical_minimal';
    }
    return 'rustic_timber';
  }

  /**
   * Extrae la jerarquía tipográfica y publicitaria óptima para Cabañas La Campiña
   * (Hero Headline de 2 a 3 palabras + Subtítulo editorial con respiro + Alternativas de Eslogan)
   */
  extractCampinaVisualHierarchy(theme = '', targetDate = '') {
    const text = `${theme} ${targetDate}`.toLowerCase();
    const detectedStyle = this.detectCampinaTypographyStyle(theme, targetDate);

    let primaryHero = 'TU REFUGIO NATURAL';
    let primaryKeyword = 'REFUGIO';
    let primarySubline = 'Cabañas, quinchos privados y bosque en Algarrobo';
    let alternatives = [];

    const isFestive = /(año nuevo|ano nuevo|fin de año|navidad|nochebuena|navideñ)/i.test(text);
    const hasAvailability = /(últim[oa]s|quedan|disponib|agotad|cupos? limitad|reserva|suites disponibles|cabañas disponibles)/i.test(text);
    const has18Patria = (hasWord(text, '18') && (text.includes('septiembre') || text.includes('patria') || text.includes('dieciocho'))) || /(^|[^a-záéíóúñ0-9])el 18($|[^a-záéíóúñ0-9])/i.test(text);
    const isPatria = !isFestive && (has18Patria || text.includes('septiembre') || text.includes('patria') || text.includes('chilenidad') || text.includes('fonda') || hasWord(text, 'fiesta'));
    const isPareja = text.includes('pareja') || text.includes('suite') || text.includes('romántic') || text.includes('dos');

    if (isFestive && hasAvailability) {
      const isAnoNuevo = /(año nuevo|ano nuevo|fin de año|2026)/i.test(text);
      if (text.includes('suite') && text.includes('cabaña')) {
        primaryHero = 'ÚLTIMAS CABAÑAS Y SUITES';
        primaryKeyword = 'ÚLTIMAS';
      } else if (text.includes('suite')) {
        primaryHero = 'ÚLTIMAS SUITES DISPONIBLES';
        primaryKeyword = 'ÚLTIMAS';
      } else {
        primaryHero = 'ÚLTIMAS CABAÑAS DISPONIBLES';
        primaryKeyword = 'ÚLTIMAS';
      }
      primarySubline = isAnoNuevo ? 'Recibe el año nuevo entre bosque y tranquilidad' : 'Descanso natural y desconexión en Algarrobo';
      alternatives = [
        { hero: primaryHero, subline: primarySubline, style: 'kinfolk_luxury' },
        { hero: isAnoNuevo ? 'AÑO NUEVO EN EL BOSQUE' : 'FIESTAS EN LA CAMPIÑA', subline: 'Últimas cabañas y suites familiares en Algarrobo', style: 'rustic_timber' },
        { hero: 'ÚLTIMA DISPONIBILIDAD', subline: isAnoNuevo ? 'Asegura tu inicio de año en plena naturaleza' : 'Cupos limitados para tu estadía de descanso', style: 'botanical_minimal' }
      ];
    } else if (isFestive) {
      const isAnoNuevo = /(año nuevo|ano nuevo|fin de año|2026)/i.test(text);
      primaryHero = isAnoNuevo ? 'AÑO NUEVO EN EL BOSQUE' : 'FIESTAS EN LA CAMPIÑA';
      primaryKeyword = isAnoNuevo ? 'AÑO NUEVO' : 'FIESTAS';
      primarySubline = isAnoNuevo ? 'Recibe el 2026 entre bosque, tranquilidad y descanso' : 'Celebra en familia con quinchos y naturaleza';
      alternatives = [
        { hero: isAnoNuevo ? 'AÑO NUEVO EN EL BOSQUE' : 'FIESTAS EN LA CAMPIÑA', subline: primarySubline, style: 'kinfolk_luxury' },
        { hero: 'DESPIDE EL AÑO EN CALMA', subline: 'Cabañas familiares y suites en Algarrobo', style: 'botanical_minimal' },
        { hero: 'CELEBRA EN FAMILIA', subline: 'Quinchos privados y bosque nativo a minutos del mar', style: 'rustic_timber' }
      ];
    } else if (hasAvailability) {
      primaryHero = text.includes('suite') ? 'ÚLTIMAS SUITES DISPONIBLES' : 'ÚLTIMAS CABAÑAS DISPONIBLES';
      primaryKeyword = 'ÚLTIMAS';
      primarySubline = 'Asegura tu descanso rodeado de bosque en Algarrobo';
      alternatives = [
        { hero: primaryHero, subline: primarySubline, style: 'kinfolk_luxury' },
        { hero: 'ÚLTIMOS CUPOS EN EL BOSQUE', subline: 'Cabañas con quincho privado y suites para dos', style: 'rustic_timber' },
        { hero: 'ASEGURA TU DESCANSO', subline: 'Tranquilidad, aire puro y desconexión en Algarrobo', style: 'botanical_minimal' }
      ];
    } else if (isPatria && isPareja) {
      primaryHero = '18 EN PAREJA';
      primaryKeyword = '18';
      primarySubline = 'Suites acogedoras y descanso íntimo en Algarrobo';
      alternatives = [
        { hero: '18 EN PAREJA', subline: 'Suites acogedoras y descanso íntimo en Algarrobo', style: 'patria_heritage' },
        { hero: 'ESCAPADA DIECIOCHERA', subline: 'Tranquilidad, asado y naturaleza para dos', style: 'rustic_timber' },
        { hero: 'FIESTAS EN SUITES', subline: 'El 18 a minutos del mar en Cabañas La Campiña', style: 'kinfolk_luxury' }
      ];
    } else if (text.includes('asado') || text.includes('quincho') || text.includes('parrilla') || text.includes('carne') || text.includes('fuego')) {
      primaryHero = 'MOMENTOS AL FUEGO';
      primaryKeyword = 'AL FUEGO';
      primarySubline = 'Quinchos privados y bosque nativo en Algarrobo';
      alternatives = [
        { hero: 'MOMENTOS AL FUEGO', subline: 'Quinchos privados y bosque nativo en Algarrobo', style: 'rustic_timber' },
        { hero: 'EL ARTE DEL ASADO', subline: 'Tu quincho exclusivo entre pinos y tranquilidad', style: 'rustic_timber' },
        { hero: 'SABOR Y CALMA', subline: 'Tardes de asado y encuentro familiar en Algarrobo', style: 'kinfolk_luxury' }
      ];
    } else if (text.includes('desconex') || text.includes('descanso') || text.includes('pantalla') || text.includes('silencio') || text.includes('zen') || text.includes('estrés')) {
      primaryHero = 'DESCONEXIÓN TOTAL';
      primaryKeyword = 'DESCONEXIÓN';
      primarySubline = 'Senderos de pinos y jardines temáticos sin pantallas';
      alternatives = [
        { hero: 'DESCONEXIÓN TOTAL', subline: 'Senderos de pinos y jardines temáticos sin pantallas', style: 'botanical_minimal' },
        { hero: 'RESPIRA NATURALEZA', subline: 'Paz absoluta y descanso a minutos del mar', style: 'botanical_minimal' },
        { hero: 'PAUSA Y SILENCIO', subline: 'El refugio que tu mente necesita en Algarrobo', style: 'kinfolk_luxury' }
      ];
    } else if (text.includes('pareja') || text.includes('suite') || text.includes('romántic') || text.includes('dos')) {
      primaryHero = 'ESCAPADA EN PAREJA';
      primaryKeyword = 'ESCAPADA';
      primarySubline = 'Suites acogedoras y tranquilidad a minutos del mar';
      alternatives = [
        { hero: 'ESCAPADA EN PAREJA', subline: 'Suites acogedoras y tranquilidad a minutos del mar', style: 'kinfolk_luxury' },
        { hero: 'SOLO USTEDES DOS', subline: 'Atardeceres cálidos y descanso íntimo en Algarrobo', style: 'kinfolk_luxury' },
        { hero: 'REFUGIO ROMÁNTICO', subline: 'Noches estrelladas y bosque en Cabañas La Campiña', style: 'rustic_timber' }
      ];
    } else if (text.includes('familia') || text.includes('niño') || text.includes('juego') || text.includes('hijos')) {
      primaryHero = 'TIEMPO EN FAMILIA';
      primaryKeyword = 'EN FAMILIA';
      primarySubline = 'Cabañas amplias de 2 a 8 personas y áreas verdes';
      alternatives = [
        { hero: 'TIEMPO EN FAMILIA', subline: 'Cabañas amplias de 2 a 8 personas y áreas verdes', style: 'natgeo_adventure' },
        { hero: 'RECUERDOS DE BOSQUE', subline: 'Juegos al aire libre, quinchos y naturaleza en Algarrobo', style: 'rustic_timber' },
        { hero: 'COMPARTIR EN CALMA', subline: 'Espacio, tranquilidad y desconexión para todos', style: 'botanical_minimal' }
      ];
    } else if (isPatria) {
      primaryHero = 'VIVE EL 18';
      primaryKeyword = 'EL 18';
      primarySubline = 'El mejor asado campestre en tu quincho privado';
      alternatives = [
        { hero: 'VIVE EL 18', subline: 'El mejor asado campestre en tu quincho privado', style: 'patria_heritage' },
        { hero: '18 EN LA CAMPIÑA', subline: 'Tradición familiar, asados y naturaleza en Algarrobo', style: 'patria_heritage' },
        { hero: 'FIESTAS EN FAMILIA', subline: 'Cabañas y quinchos privados para celebrar en grande', style: 'rustic_timber' }
      ];
    } else if (text.includes('verano') || text.includes('playa') || text.includes('sol') || text.includes('vacaciones')) {
      primaryHero = 'TU VERANO EN CALMA';
      primaryKeyword = 'VERANO';
      primarySubline = 'Naturaleza y brisa marina en Algarrobo';
      alternatives = [
        { hero: 'TU VERANO EN CALMA', subline: 'Naturaleza y brisa marina en Algarrobo', style: 'natgeo_adventure' },
        { hero: 'REFUGIO DE VERANO', subline: 'El frescor del bosque a minutos de la playa', style: 'kinfolk_luxury' },
        { hero: 'DESCANSO COSTEÑO', subline: 'Cabañas familiares y tardes de quincho en Algarrobo', style: 'rustic_timber' }
      ];
    } else {
      alternatives = [
        { hero: 'TU REFUGIO NATURAL', subline: 'Cabañas, quinchos privados y bosque en Algarrobo', style: 'rustic_timber' },
        { hero: 'DESCONEXIÓN Y CALMA', subline: 'Descanso sin pantallas entre pinos y aire puro', style: 'botanical_minimal' },
        { hero: 'MOMENTOS ÚNICOS', subline: 'Cabañas de descanso y quinchos en Algarrobo', style: 'kinfolk_luxury' }
      ];
    }

    return {
      hero: primaryHero,
      keyword: primaryKeyword,
      subline: primarySubline,
      detectedStyle,
      alternatives
    };
  }

  /**
   * Catálogo de Tratamientos y Acabados de Marca para el Eslogan Publicitario
   * Añade trazos gestuales, pan de oro, pirograbado o ribetes de autor para evitar letras planas.
   */
  getCampinaBrandTreatments() {
    return [
      {
        id: 'auto',
        name: '✨ Auto-seleccionar acabado de marca',
        shortName: 'Auto Acabado',
        description: 'La IA analiza el concepto y selecciona el tratamiento de rótulo que mejor ensamble con el ambiente de la fotografía.'
      },
      {
        id: 'minimal_sober',
        name: '🌿 Máxima Sobriedad & Lujo Silencioso (Editorial Kinfolk)',
        shortName: 'Máxima Sobriedad',
        artDirection: 'Diseño ultra-sobrio y refinado estilo revista de arquitectura o lodge boutique de alta gama. Tipografía limpia, ligera y pura con generoso interletreado (letter-spacing abierto) y respiración visual. CERO efectos estridentes: sin pinceladas gruesas, sin dorados reflectantes, sin neón, sin sombras duras ni ribetes pesados. Se integra a la fotografía con sombra ambiental sutil y máxima serenidad.'
      },
      {
        id: 'brush_stroke',
        name: '🖌️ Trazo Gestual & Pincelada Orgánica (Marca Artesanal)',
        shortName: 'Trazo de Pincel',
        artDirection: 'Incorpora un trazo gestual orgánico de pincel seco ("dry brushstroke") en tono tierra cálido, terracota o carbón sutil que subraya o enmarca la palabra clave. Aporta dinamismo de marca artesanal contemporánea y textura viva. El trazo debe ser del mismo tono del acento de la paleta o de su color profundo, jamás un verde saturado sobre un trazo café/terracota; el texto principal mantiene alto contraste con el trazo.'
      },
      {
        id: 'gold_foil',
        name: '⚜️ Pan de Oro & Relieve de Viña Boutique (Lujo Sutil)',
        shortName: 'Pan de Oro',
        artDirection: 'Aplica a las letras una textura luminosa de pan de oro envejecido o foil dorado sutil con bisel pulido ("warm gold foil embossing"). Refleja la luz dorada del atardecer con elegancia de etiqueta de vino reserva de alta gama.'
      },
      {
        id: 'timber_burn',
        name: '🪵 Pirograbado & Madera Tallada 3D (Lodge Noble)',
        shortName: 'Madera Tallada',
        artDirection: 'Trata el titular con volumen de pirograbado o grabado en bajorrelieve sobre madera noble, con sombra interna cálida y micro-textura de fibra de pino o roble, luciendo como una talla arquitectónica real del lodge.'
      },
      {
        id: 'editorial_lockup',
        name: '📐 Lockup Editorial con Filetes Finos (Revista)',
        shortName: 'Ribetes Editoriales',
        artDirection: 'Compón el titular como un lockup de portada de revista de diseño, con finos filetes geométricos (hairlines de 1px), micro-divisores elegantes y equilibrio arquitectónico que enmarcan la frase con sofisticación.'
      },
      {
        id: 'solar_rim',
        name: '☀️ Retroiluminación Solar (Luz Cinematográfica)',
        shortName: 'Luz Solar Rim',
        artDirection: 'Integra las letras en la atmósfera de la foto con un halo de luz solar volumétrica ("backlit golden rim lighting") que baña los bordes del texto, como si el sol filtrado entre los árboles iluminara físicamente el rótulo.'
      },
      {
        id: 'letterpress_emboss',
        name: '📜 Imprenta Letterpress & Bajorrelieve (Papel Artesanal)',
        shortName: 'Letterpress',
        artDirection: 'Aplica a las letras un efecto de tipografía de imprenta tradicional con bajorrelieve táctil sobre papel de alto gramaje ("debossed letterpress effect"), con micro-sombras internas y textura de fibra natural.'
      },
      {
        id: 'paper_cutout',
        name: '✂️ Letras de Papel Recortado en Capas (Paper Cutout)',
        shortName: 'Papel Recortado',
        artDirection: 'Compón los caracteres como siluetas de papel grueso recortado a mano dispuestas en capas superpuestas con sombra suave y profundidad tridimensional orgánica ("layered papercut craft").'
      },
      {
        id: 'warm_neon',
        name: '✨ Letrero Luminoso Cálido Tenue (Warm Neon)',
        shortName: 'Neón Cálido',
        artDirection: 'Trata el rótulo con la estética de un letrero luminoso cálido tenue ("soft warm ambient neon glow") en filamentos ámbar o blanco cálido, ideal para escenas crepusculares o nocturnas en el bosque.'
      },
      {
        id: 'chalk_hand',
        name: '✏️ Tiza sobre Pizarra con Trazo Vivo (Chalk Hand)',
        shortName: 'Tiza Viva',
        artDirection: 'Integra el titular con textura de tiza blanca y pigmentada sobre pizarra o madera oscura ("hand-drawn chalkboard lettering"), con polvo de tiza sutil y trazos espontáneos de autor.'
      }
    ];
  }

  /**
   * Catálogo de Paletas Cromáticas Publicitarias adaptadas a la ocasión y entorno
   * Evita dorados genéricos y aporta pertinencia cultural (ej: Fiestas Patrias en Rojo Carmesí y Azul Prusia)
   */
  getCampinaColorPalettes() {
    return [
      {
        id: 'auto',
        name: '✨ Auto-analizar paleta según ocasión',
        shortName: 'Auto Paleta',
        description: 'La IA analiza la ocasión, cultura y entorno de la foto para asignar colores armónicos sin forzar tonos dorados genéricos.'
      },
      {
        id: 'patria_chilena',
        name: '🇨🇱 Fiestas Patrias: Rojo Carmesí Noble, Blanco Hueso & Azul Prusia',
        shortName: 'Tradición Chilena',
        vibe: 'Fiestas Patrias, 18 de septiembre, fondas familiares',
        primaryColor: 'Blanco Hueso de Imprenta Serigráfica (#F8FAFC) o Rojo Carmesí Chileno Profundo (#B91C1C)',
        accentColor: 'Azul Prusia / Marino Mate (#1E293B) y Rojo Lacre (#991B1B)',
        forbiddenColors: 'PROHIBIDO TERMINANTEMENTE usar dorado, amarillo brillante o texturas tipo glitter/oro plástico. La cartelería del 18 chileno es noble, serigráfica y de imprenta artesanal.',
        artDirection: 'Colores inspirados en la cartelería patrimonial chilena y ferias costeras de mediados del siglo XX: tipografía en blanco hueso serigráfico o rojo carmesí profundo sobre la escena fotográfica, con trazo o cinta en azul prusia mate. Cero dorado artificial.'
      },
      {
        id: 'tierra_bosque',
        name: '🌲 Bosque & Lodge: Verde Musgo Profundo, Corteza de Pino & Tiza',
        shortName: 'Bosque & Lodge',
        vibe: 'Senderos naturales, bosque de pinos, desconexión y silencio',
        primaryColor: 'Blanco Tiza Natural (#F1F5F9) con sombras verde musgo (#14532D)',
        accentColor: 'Terracota apagado (#B5522E) y Verde pino profundo (#1F3D2B)',
        forbiddenColors: 'Evitar dorados chillones o rojos estridentes. PROHIBIDO verde brillante o saturado en el texto o sobre trazos café/terracota.',
        artDirection: 'Inspirado en la cartelería vintage de Parques Nacionales y botánica alpina: tonos terrosos orgánicos, blanco tiza desgastado y verde bosque profundo que se camuflan elegantemente con la vegetación.',
        swatches: ['#F1F5F9', '#B5522E', '#1F3D2B']
      },
      {
        id: 'fuego_quincho',
        name: '🔥 Quincho & Brasa: Carbón Ahumado, Brasa Ámbar & Hierro Fundido',
        shortName: 'Brasa & Fuego',
        vibe: 'Asados dieciocheros, quinchos privados, parrilla y leña',
        primaryColor: 'Carbón Mate Ahumado (#1C1917) con borde blanco marfil (#FFFBEB)',
        accentColor: 'Brasa Encendida / Ámbar Fuego (#EA580C / #D97706)',
        forbiddenColors: 'Evitar colores pasteles o dorados de joyería.',
        artDirection: 'Inspirado en carteles de maestros ahumadores y herrería tradicional: letras con fuerza de forja al fuego, acentos en naranja brasa cálido y trazos de humo tenue.'
      },
      {
        id: 'kinfolk_ivory',
        name: '✨ Kinfolk Lujo Silencioso: Blanco Marfil, Lino Suave & Carbón Neutro',
        shortName: 'Kinfolk Marfil',
        vibe: 'Suites de pareja, descanso íntimo, estética boutique serena',
        primaryColor: 'Blanco Marfil Puro (#FEFDFB)',
        accentColor: 'Gris Carbón Neutro (#27272A) con micro-bisel en ocre mineral sutil',
        forbiddenColors: 'Evitar colores neón o saturaciones excesivas.',
        artDirection: 'Inspirado en las revistas Kinfolk y Architectural Digest: blanco marfil de altísimo contraste con textura de papel de algodón de 300g, sombra de aireación limpia y cero dorados chillones.'
      },
      {
        id: 'costa_marina',
        name: '🌊 Costa & Brisa: Índigo Marino, Arena Cálida & Blanco Salitre',
        shortName: 'Costa Algarrobo',
        vibe: 'Verano, costa litoral, brisa marina y atardecer en Algarrobo',
        primaryColor: 'Blanco Espuma Marina (#F8FAFC)',
        accentColor: 'Azul Índigo Profundo (#0369A1) y Arena Costera (#FDE68A)',
        forbiddenColors: 'Evitar tonos oscuros fúnebres.',
        artDirection: 'Inspirado en cartelería náutica clásica de balnearios chilenos de los años 60: frescura marina, tipografía limpia en blanco salitre con acentos en azul océano y arena.'
      },
      {
        id: 'ano_nuevo',
        name: '🎆 Año Nuevo: Azul Medianoche, Blanco Champán & Ámbar Cobre',
        shortName: 'Año Nuevo',
        vibe: 'Año Nuevo, bienvenida al nuevo año, celebraciones nocturnas sobrias',
        primaryColor: 'Blanco Champán Cálido (#FBF8F1) y Azul Medianoche Profundo (#0F172A)',
        accentColor: 'Cobre Cálido y Ámbar Suave (#D97706 / #B45309)',
        forbiddenColors: 'PROHIBIDO TERMINANTEMENTE glitter, dorado estridente tipo cotillón o amarillo reflectante. Mantener elegancia nocturna sobria.',
        artDirection: 'Inspirado en la celebración sobria de fin de año en la costa: contraste majestuoso de azul medianoche con blanco champán perlado y acentos en cobre o ámbar cálido.'
      },
      {
        id: 'navidad_bosque',
        name: '🎄 Navidad en el Bosque: Verde Abeto, Rojo Bayas & Crema Lana',
        shortName: 'Navidad Bosque',
        vibe: 'Navidad, Nochebuena, celebraciones familiares de fin de año',
        primaryColor: 'Crema Lana Natural (#FDFBF7) y Verde Abeto (#14532D)',
        accentColor: 'Rojo Bayas Silvestres (#991B1B) y Canela Cálida (#78350F)',
        forbiddenColors: 'Evitar dorados de cotillón plástico, verdes flúor o escarcha artificial.',
        artDirection: 'Inspirado en la Navidad botánica en medio de los pinos: verde abeto profundo, rojo bayas de invierno y blanco crema de lana pura con calidez hogareña.'
      },
      {
        id: 'primavera_floral',
        name: '🌸 Primavera Floral: Verde Fresco, Blanco Flor & Acento Durazno',
        shortName: 'Primavera Floral',
        vibe: 'Primavera, floración, jardines temáticos de Algarrobo, brisa de octubre y noviembre',
        primaryColor: 'Blanco Flor Silvestre (#FFFFFF) y Verde Brote Fresco (#15803D)',
        accentColor: 'Durazno Cálido (#FB923C) y Amarillo Polen Suave (#FDE047)',
        forbiddenColors: 'Evitar colores oscuros fúnebres o tonos neón sintéticos.',
        artDirection: 'Inspirado en el despertar de los jardines de La Campiña en primavera: verdes luminosos de hojas tiernas, blanco flor y toques frutales de durazno suave.'
      },
      {
        id: 'invierno_chimenea',
        name: '🔥 Invierno & Chimenea: Gris Humo, Rojo Ladrillo & Crema Lana',
        shortName: 'Invierno Chimenea',
        vibe: 'Invierno, lluvia, chimenea encendida, tardes frías y refugio cálido',
        primaryColor: 'Crema Lana Acogedora (#F8FAFC) y Gris Humo de Leña (#334155)',
        accentColor: 'Rojo Ladrillo Refractario (#9A3412) y Madera Tostada (#451A03)',
        forbiddenColors: 'Evitar colores pasteles veraniegos, tonos flúor o dorados.',
        artDirection: 'Inspirado en el refugio invernal de las cabañas con estufa o chimenea encendida: tonos ahumados, rojo ladrillo reconfortante y crema de abrigo.'
      },
      {
        id: 'pino_crema_terracota',
        name: '🌲 Pino, Crema & Terracota: Bosque, Quinchos y Otoño',
        shortName: 'Pino, Crema & Terracota',
        vibe: 'Bosque, quinchos, otoño, descanso general',
        primaryColor: 'Crema (#F6EEDF)',
        accentColor: 'Terracota (#B5522E) y Verde pino profundo (#1F3D2B)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Armonía orgánica para bosque, quinchos y descanso: texto crema luminoso sobre fondo natural con acento terracota o verde pino profundo en trazos y ribetes.',
        swatches: ['#F6EEDF', '#B5522E', '#1F3D2B'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'lino_carbon_ocre',
        name: '🕯️ Lino, Carbón & Ocre Mineral: Boutique y Suites de Parejas',
        shortName: 'Lino, Carbón & Ocre',
        vibe: 'Boutique, suites, parejas',
        primaryColor: 'Lino (#F2EBDD)',
        accentColor: 'Ocre mineral (#B88A44) y Carbón profundo (#2A2724)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Atmósfera boutique y serena para suites y parejas: texto lino cálido con acento ocre mineral y fondo carbón profundo en ribetes.',
        swatches: ['#F2EBDD', '#B88A44', '#2A2724'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'atardecer_ambar',
        name: '🔥 Atardecer & Ámbar: Asado, Tardes y Fuego',
        shortName: 'Atardecer Ámbar',
        vibe: 'Asado, tardes, fuego',
        primaryColor: 'Crema (#FFF4E0)',
        accentColor: 'Ámbar quemado (#D9822B) y Chocolate profundo (#4A2C1D)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Calidez de atardecer y fuego de quincho: texto crema cálido, acentos en ámbar quemado y trazos en chocolate profundo.',
        swatches: ['#FFF4E0', '#D9822B', '#4A2C1D'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'salvia_durazno',
        name: '🌸 Salvia & Durazno: Primavera, Familia y Jardines',
        shortName: 'Salvia & Durazno',
        vibe: 'Primavera, familia, jardines',
        primaryColor: 'Blanco (#FFFFFF)',
        accentColor: 'Durazno (#F2A58E) y Salvia profundo (#3F5A48)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Frescura botánica primaveral y familiar: texto blanco puro con toques en durazno suave y acentos en verde salvia profundo.',
        swatches: ['#FFFFFF', '#F2A58E', '#3F5A48'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'azul_profundo_arena',
        name: '🌊 Azul Profundo & Arena: Verano, Costa y Piscina',
        shortName: 'Azul & Arena',
        vibe: 'Verano, costa, piscina',
        primaryColor: 'Blanco espuma (#F8FAFC)',
        accentColor: 'Arena (#E3C9A0) y Azul profundo (#1D3B53)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Frescura costera y luminosidad estival: texto blanco espuma marina con acentos arena y fondo azul profundo en filetes o ribetes.',
        swatches: ['#F8FAFC', '#E3C9A0', '#1D3B53'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'bosque_niebla_laton',
        name: '🌲 Bosque, Niebla & Latón: Naturaleza, Senderos y Calma',
        shortName: 'Niebla & Latón',
        vibe: 'Naturaleza, senderos, calma',
        primaryColor: 'Niebla (#F3F5F2)',
        accentColor: 'Latón apagado (#A98B5A) y Verde profundo (#24402F)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Serenidad de senderos y bosque matinal: texto tono niebla suave con acento latón apagado y verde profundo.',
        swatches: ['#F3F5F2', '#A98B5A', '#24402F'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      },
      {
        id: 'vino_crema_rosa',
        name: '🍷 Vino, Crema & Rosa Viejo: Aniversarios, Parejas y San Valentín',
        shortName: 'Vino, Crema & Rosa',
        vibe: 'Aniversarios, parejas, San Valentín',
        primaryColor: 'Crema (#FBF3E8)',
        accentColor: 'Rosa viejo (#C98E8A) y Burdeos profundo (#6B2737)',
        forbiddenColors: 'PROHIBIDO verdes brillantes/neón (incluido #22C55E), amarillo limón, y cualquier color fuera de los tres de swatches más sus tintes/sombras.',
        artDirection: 'Elegancia íntima y festiva para aniversarios y parejas: texto crema suave con acentos en rosa viejo y burdeos profundo.',
        swatches: ['#FBF3E8', '#C98E8A', '#6B2737'],
        harmony: 'Regla 60/30/10: 60% foto, 30% color de texto, 10% acento; el trazo o ribete usa el acento o el profundo, nunca un verde saturado sobre un tono café/terracota'
      }
    ];
  }

  detectCampinaColorPalette(theme = '', targetDate = '') {
    const text = `${theme} ${targetDate}`.toLowerCase();
    if (/(navidad|nochebuena|navideñ)/i.test(text)) {
      return 'navidad_bosque';
    }
    if (/(año nuevo|ano nuevo|fin de año)/i.test(text)) {
      return 'ano_nuevo';
    }
    const has18Patria = (hasWord(text, '18') && (text.includes('septiembre') || text.includes('patria') || text.includes('dieciocho'))) || /(^|[^a-záéíóúñ0-9])el 18($|[^a-záéíóúñ0-9])/i.test(text);
    if (has18Patria || text.includes('septiembre') || text.includes('patria') || text.includes('chilenidad') || text.includes('fonda') || hasWord(text, 'fiesta')) {
      return 'patria_chilena';
    }
    if (text.includes('invierno') || text.includes('lluvia') || text.includes('chimenea') || text.includes('frío') || text.includes('frio')) {
      return 'invierno_chimenea';
    }
    if (text.includes('primavera') || text.includes('flor') || text.includes('flores')) {
      return 'salvia_durazno';
    }
    if (text.includes('pareja') || text.includes('suite') || text.includes('romántic') || text.includes('aniversario') || text.includes('dos')) {
      return 'lino_carbon_ocre';
    }
    if (text.includes('asado') || text.includes('quincho') || text.includes('parrilla') || text.includes('fuego') || text.includes('brasa')) {
      return 'atardecer_ambar';
    }
    if (text.includes('playa') || text.includes('verano') || text.includes('costa') || text.includes('piscina') || hasWord(text, 'mar') || hasWord(text, 'sol')) {
      return 'azul_profundo_arena';
    }
    return 'pino_crema_terracota';
  }

  /**
   * Catálogo de Referencias Históricas y Editoriales de Afiches Publicitarios
   */
  getCampinaPosterReferences() {
    return [
      {
        id: 'auto',
        name: '✨ Auto-detectar referencia según temática',
        shortName: 'Auto Referencia'
      },
      {
        id: 'chilean_heritage_print',
        name: '🇨🇱 Cartelería Patrimonial Chilena & Serigrafía Tradicional',
        shortName: 'Cartelería Chilena',
        movement: 'Cartelería de imprenta tipográfica y serigrafía campesina chilena (mediados de siglo XX, ferias de campo tradicionales y vendimias nobles del valle central)',
        details: 'Tipografía display con remates contundentes, composición central simétrica inspirada en etiquetas de empaque y boletos de fonda patrimonial, trazos de pincelada seca en rojo lacre y azul prusia mate sobre la escena fotográfica.',
        mood: 'Celebración auténtica, orgullo campestre y festividad familiar dieciochera.'
      },
      {
        id: 'kinfolk_editorial',
        name: '📖 Editorial Kinfolk & Hospitalidad Boutique Contemporánea',
        shortName: 'Kinfolk Boutique',
        movement: 'Minimalismo nórdico-mediterráneo de revistas de arquitectura y viajes (Kinfolk / Cereal Magazine)',
        details: 'Tipografía serif de transición con altísimo contraste fino/grueso, ligaduras sutiles, amplios márgenes de aireación visual, blanco marfil puro y sofisticación relajada.',
        mood: 'Descanso íntimo, desconexión contemplativa y elegancia atemporal.'
      },
      {
        id: 'national_park_vintage',
        name: '🏔️ Afiches WPA de Parques Naturales & Senderos Outdoor',
        shortName: 'Parques Naturales',
        movement: 'Estilo gráfico de carteles serigráficos de parques nacionales (WPA / Anderson Design Group)',
        details: 'Tipografía condensada bold con mayúsculas monumentales, trazos limpios de corte geométrico, sombras arquitectónicas duras o biseladas, paleta de verdes de pino y arcilla.',
        mood: 'Aventura en la naturaleza, senderismo y aire libre.'
      },
      {
        id: 'rustic_smokehouse',
        name: '🪵 Rótulos de Madera Rústica & Maestros del Fuego',
        shortName: 'Maestros del Fuego',
        movement: 'Branding artesanal de lodges de montaña y asadores patagónicos / de campo',
        details: 'Letras talladas con textura de veta de madera, bordes ligeramente orgánicos, acentos de carbón y brasa ardiente.',
        mood: 'Encuentro alrededor del asado, calidez del fuego y quincho rústico.'
      },
      {
        id: 'swiss_modern',
        name: '🇨🇭 Grilla Suiza & Tipografía Grotesk Limpia (Swiss Modernism)',
        shortName: 'Grilla Suiza',
        movement: 'Estilo Tipográfico Internacional / Escuela Suiza (Josef Müller-Brockmann, Armin Hofmann)',
        details: 'Grilla rigurosa asimétrica, tipografía grotesk bold con legibilidad cristalina, fuerte contraste de escala tipográfica y amplios blancos de diseño.',
        mood: 'Modernidad limpia, orden arquitectónico y claridad comunicativa.'
      },
      {
        id: 'retro_travel_poster',
        name: '🧳 Cartel de Viaje Años 70 & Ilustración Gráfica Vintage',
        shortName: 'Viaje Años 70',
        movement: 'Cartelería de aerolíneas y turismo costero de los años 70',
        details: 'Tipografía display de líneas redondeadas y generosas, sombras en bloque de color cálido, composición panorámica y sensación nostálgica de escapada por carretera.',
        mood: 'Aventura nostálgica, calidez de viaje y espíritu libre de vacaciones.'
      },
      {
        id: 'celebration_editorial',
        name: '✨ Editorial Festivo Contemporáneo (Holiday Boutique)',
        shortName: 'Editorial Festivo',
        movement: 'Diseño editorial contemporáneo para ediciones especiales de fin de año y festividades boutique',
        details: 'Composición tipográfica dual (grotesk arquitectónica con serif cursiva de autor), detalles de espaciado refinado, acentos gráficos sobrios y balance visual de alta gama.',
        mood: 'Celebración sofisticada, calidez familiar de fin de año y distinción serena.'
      }
    ];
  }

  detectCampinaPosterReference(theme = '', targetDate = '') {
    const text = `${theme} ${targetDate}`.toLowerCase();
    if (/(año nuevo|ano nuevo|fin de año|navidad|nochebuena|navideñ)/i.test(text)) {
      return 'celebration_editorial';
    }
    const has18Patria = (hasWord(text, '18') && (text.includes('septiembre') || text.includes('patria') || text.includes('dieciocho'))) || /(^|[^a-záéíóúñ0-9])el 18($|[^a-záéíóúñ0-9])/i.test(text);
    if (has18Patria || text.includes('septiembre') || text.includes('patria') || text.includes('chilenidad') || text.includes('fonda') || hasWord(text, 'fiesta')) {
      return 'chilean_heritage_print';
    }
    if (text.includes('asado') || text.includes('quincho') || text.includes('parrilla') || text.includes('fuego') || text.includes('brasa')) {
      return 'rustic_smokehouse';
    }
    if (text.includes('pareja') || text.includes('suite') || text.includes('romántic')) {
      return 'kinfolk_editorial';
    }
    if (text.includes('bosque') || text.includes('sendero') || text.includes('naturaleza') || text.includes('árbol')) {
      return 'national_park_vintage';
    }
    return 'kinfolk_editorial';
  }

  /**
   * Análisis Autónomo de Dirección de Arte con IA (Gemini)
   * Analiza la temática, busca referencias visuales de afiches y define paleta cromática sin sesgos de dorado
   */
  async analyzeCampinaArtDirection({ theme, targetDate = '', apiKey, bypassCache = false }) {
    if (!apiKey) return null;
    const cacheKey = aiCacheService.generateKey('campina_art_direction', { theme, targetDate });
    if (!bypassCache) {
      const cached = aiCacheService.get(cacheKey);
      if (cached.hit) {
        return cached.data;
      }
    }

    try {
      const prompt = `Actúa como un Director de Arte y Diseñador Gráfico Publicitario Senior especializado en branding, cartelería comercial y diseño editorial para turismo de naturaleza y hotelería boutique ("Cabañas La Campiña", Algarrobo, Chile).
      
El usuario quiere crear un afiche publicitario comercial para Instagram (1080x1350 px) con la siguiente temática:
- Tema: "${theme}"
- Ocasión/Fecha próxima: "${targetDate || 'Fin de semana'}"

Debes analizar autónomamente referencias históricas y contemporáneas de afiches de alta gama (cartelería patrimonial chilena, serigrafía tradicional, afiches de imprenta, diseño editorial de viajes, festivales outdoor, etc.) y proponer la mejor dirección de arte visual.

REGLA DE ORO DE PALETA CROMÁTICA (CERO DORADO GENÉRICO):
- PROHIBIDO sugerir dorado o amarillo oro a menos que sea estrictamente coherente (ej: Kinfolk luxury).
- Si es 18 de septiembre / Fiestas Patrias: los colores deben ser de cartelería tradicional chilena (Rojo Carmesí Noble / Lacre, Blanco Hueso de Imprenta, Azul Prusia / Marino Mate).
- Si es Quincho / Asado: carbón vegetal, brasa ámbar encendida, hierro forjado.
- Si es Bosque / Senderos: verde pino, tierra arcillosa, corteza, blanco tiza.
- Si es Pareja / Suites: blanco marfil, lino suave, carbón neutro.

Entrega tu respuesta EXCLUSIVAMENTE en JSON válido con esta estructura:
{
  "posterReference": "Nombre de la referencia gráfica de afiche (ej: Cartelería Patrimonial Chilena & Serigrafía Tradicional)",
  "posterReferenceDetails": "1-2 líneas explicando en qué afiches y movimientos visuales se inspira el diseño",
  "colorPaletteName": "Nombre evocador de la paleta (ej: 🇨🇱 Rojo Carmesí Noble, Blanco Hueso & Azul Prusia)",
  "primaryTextColor": "Color exacto o nombre del color para el titular principal (ej: Blanco Hueso de Imprenta #F8FAFC o Rojo Carmesí)",
  "accentColor": "Color del número o trazo destacado (ej: Rojo Carmesí Chileno #B91C1C y Azul Prusia #1E293B)",
  "forbiddenColors": "Qué colores están prohibidos para esta pieza (ej: PROHIBIDO dorado o tonos glitter tipo cotillón)",
  "artDirectionVibe": "Resumen de estilo visual (ej: Imprenta de autor chilena contemporánea)",
  "recommendedTreatment": "brush_stroke | gold_foil | timber_burn | editorial_lockup | solar_rim",
  "heroHeadline": "Titular de máximo 2 a 3 palabras clave",
  "keyword": "La palabra o cifra clave a resaltar",
  "sublineHeadline": "Subtítulo editorial de máximo 6 palabras"
}`;

      const configuredModel = getSetting('ai_model') || DEFAULT_GEMINI_MODEL;
      const uniqueModels = sanitizeGeminiModels(configuredModel);

      for (const model of uniqueModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const response = await axios.post(url, {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.5,
              maxOutputTokens: 1024,
              responseMimeType: 'application/json'
            }
          }, { timeout: 8000 });

          const text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            const parsed = JSON.parse(text);
            if (parsed.heroHeadline) {
              aiCacheService.set(cacheKey, parsed, 86400, 'gemini', model);
              return parsed;
            }
          }
        } catch (e) {
          // continuar con el siguiente modelo
        }
      }
    } catch (err) {
      console.warn('[Campina] Error en analyzeCampinaArtDirection:', err.message);
    }
    return null;
  }

  /**
   * Resuelve estilo, paleta, acabado y referencia de afiche (única fuente de verdad)
   */
  resolveCampinaVisualSelection({ theme, targetDate = '', hierarchy, typographyStyle = 'auto', brandTreatment = 'auto', colorPalette = 'auto', posterReference = 'auto', aiAnalysis = null }) {
    if (!hierarchy) hierarchy = this.extractCampinaVisualHierarchy(theme, targetDate);
    const stylesCatalog = this.getCampinaTypographyStyles();
    const activeStyleKey = (!typographyStyle || typographyStyle === 'auto')
      ? hierarchy.detectedStyle
      : typographyStyle;
    const matchedStyle = stylesCatalog.find(s => s.id === activeStyleKey) || stylesCatalog[1];

    const palettesCatalog = this.getCampinaColorPalettes();
    const activePaletteKey = (!colorPalette || colorPalette === 'auto')
      ? this.detectCampinaColorPalette(theme, targetDate)
      : colorPalette;
    const matchedPalette = palettesCatalog.find(p => p.id === activePaletteKey) || palettesCatalog[1];

    const paletteForbidsGold = Boolean(matchedPalette?.forbiddenColors && /dorado/i.test(matchedPalette.forbiddenColors));

    const treatmentsCatalog = this.getCampinaBrandTreatments();
    const detectedTreatment = (activeStyleKey === 'patria_heritage')
      ? 'brush_stroke'
      : (activeStyleKey === 'rustic_timber')
          ? 'timber_burn'
          : 'minimal_sober';
    let activeTreatmentKey = (!brandTreatment || brandTreatment === 'auto')
      ? (aiAnalysis?.recommendedTreatment || detectedTreatment)
      : brandTreatment;
    if (activeTreatmentKey === 'gold_foil' && paletteForbidsGold && (!brandTreatment || brandTreatment === 'auto')) {
      activeTreatmentKey = 'minimal_sober';
    }
    const matchedTreatment = treatmentsCatalog.find(t => t.id === activeTreatmentKey) || treatmentsCatalog[1];

    const posterRefsCatalog = this.getCampinaPosterReferences();
    const activePosterRefKey = (!posterReference || posterReference === 'auto')
      ? this.detectCampinaPosterReference(theme, targetDate)
      : posterReference;
    const matchedPosterRef = posterRefsCatalog.find(r => r.id === activePosterRefKey) || posterRefsCatalog[1];

    return {
      activeStyleKey, matchedStyle,
      activePaletteKey, matchedPalette,
      activeTreatmentKey, matchedTreatment,
      activePosterRefKey, matchedPosterRef,
      stylesCatalog, treatmentsCatalog, palettesCatalog, posterRefsCatalog
    };
  }

  /**
   * Genera el Prompt Maestro para Gemini: Diseñador Senior Publicitario 4:5 sobre Imagen de Fondo Real
   * CERO AI-SLOP: Mantiene la foto real intacta, limita el texto gráfico a Hero + Subline y aplica dirección de arte tipográfica de autor
   */
  buildCampinaImagePrompt({
    theme,
    targetDate = '',
    extraNotes = '',
    heroHeadline = '',
    sublineHeadline = '',
    respectBackground = true,
    extraElements = '',
    typographyStyle = 'auto',
    brandTreatment = 'auto',
    colorPalette = 'auto',
    posterReference = 'auto',
    aiAnalysis = null,
    isOffer = false,
    offerText = '',
    posterType = 'standard',
    isAvailability = false,
    availabilityBadge = '',
    eyebrowText = ''
  }) {
    const isAvail = Boolean(isAvailability || posterType === 'availability');
    const cleanEyebrow = (eyebrowText || targetDate || 'AÑO NUEVO 2026 • ALGARROBO').trim().toUpperCase();
    const cleanAvailBadge = (availabilityBadge || '').trim().toUpperCase();

    const hierarchy = this.extractCampinaVisualHierarchy(theme, targetDate);
    const hero = (heroHeadline || aiAnalysis?.heroHeadline || hierarchy.hero).toUpperCase().trim();
    const subline = sublineHeadline || aiAnalysis?.sublineHeadline || hierarchy.subline;

    // Extraer la palabra clave REAL del titular actual (evita discrepancias con el tema)
    let keyword = aiAnalysis?.keyword || hierarchy.keyword;
    if (heroHeadline && heroHeadline.trim()) {
      const cleanWords = heroHeadline.trim().replace(/[^\w\s\dáéíóúÁÉÍÓÚñÑ]/g, '').split(/\s+/).filter(Boolean);
      const numWord = cleanWords.find(w => /\d+/.test(w));
      if (numWord) {
        keyword = numWord;
      } else {
        const sorted = [...cleanWords].sort((a, b) => b.length - a.length);
        keyword = sorted[0] || hero;
      }
    }

    const {
      activeStyleKey, matchedStyle,
      activePaletteKey, matchedPalette,
      activeTreatmentKey, matchedTreatment,
      activePosterRefKey, matchedPosterRef
    } = this.resolveCampinaVisualSelection({ theme, targetDate, hierarchy, typographyStyle, brandTreatment, colorPalette, posterReference, aiAnalysis });

    const backgroundDirective = respectBackground
      ? `1. REGLA ESTRICTA DE CONSERVACIÓN FOTOGRÁFICA (100% FIDELIDAD):
- CONSERVA LA FOTOGRAFÍA ADJUNTA INTACTA: La imagen adjunta muestra las instalaciones reales del recinto (cabaña de madera rústica, quincho, terraza o vegetación nativa de Algarrobo).
- PROHIBIDO redibujar la arquitectura, cambiar las maderas, inventar muebles, agregar cabañas ficticias o alterar la vegetación. Mantén el fondo fotográfico 100% real sin alucinaciones de IA.
- Solo aplica etalonaje cinematográfico cálido y natural ("golden hour" sutil o luz matinal diáfana), mejorando nitidez orgánica y profundidad sin modificar la escena.`
      : `1. BASE ESCÉNICA REAL CON ELEMENTOS AUTORIZADOS:
- Toma la fotografía adjunta como base escénica del lugar.
- Si incorporas elementos adicionales, únicamente agrega: "${extraElements || 'humo suave de asado a las brasas o iluminación cálida de atardecer'}". CERO modificaciones al resto de la arquitectura ni a la vegetación.`;

    const posterRefSection = aiAnalysis?.posterReference
      ? `- INSPIRACIÓN DE AFICHE: ${aiAnalysis.posterReference} (${aiAnalysis.posterReferenceDetails || ''})`
      : `- INSPIRACIÓN DE AFICHE: ${matchedPosterRef.name}
  ${matchedPosterRef.details || matchedPosterRef.movement || ''}
  Mood: ${matchedPosterRef.mood || ''}`;

    const colorPaletteSection = aiAnalysis?.colorPaletteName
      ? `- PALETA CROMÁTICA PUBLICITARIA: ${aiAnalysis.colorPaletteName}
  * Color principal del titular: ${aiAnalysis.primaryTextColor}
  * Colores de trazos y acentos gráficos: ${aiAnalysis.accentColor}
  * Restricción estricta de color: ${aiAnalysis.forbiddenColors}`
      : `- PALETA CROMÁTICA PUBLICITARIA: ${matchedPalette.name}
  * Color principal del titular: ${matchedPalette.primaryColor}
  * Colores de trazos y acentos gráficos: ${matchedPalette.accentColor}
  * Restricción estricta de color: ${matchedPalette.forbiddenColors}
  ${matchedPalette.artDirection || ''}`;

    const offerBlock = isOffer ? `

8. TOQUE DE OFERTA / PROMOCIÓN (agregado de diseño; no reemplaza nada de lo indicado antes):
- Todo lo anterior se mantiene igual: la foto real, las personas y las acciones indicadas en las indicaciones de escena, la paleta y la jerarquía del afiche. La oferta es SOLO un elemento gráfico adicional, bien integrado al diseño.
- Debe notarse que es una promoción, pero con la sobriedad de la marca: un único sello pequeño y elegante, del mismo lenguaje visual que el resto del afiche. Nada de estilo liquidación, estallidos, explosiones, cintas gigantes, neón ni colores chillones.
- Usa EXCLUSIVAMENTE los datos de la oferta que se indican (porcentajes, precios, fechas). PROHIBIDO inventar cifras o condiciones.
- El sello ocupa poco espacio y no tapa personas, producto ni zonas clave de la foto.` : '';

    const availabilityBlock = isAvail ? `

8. TOQUE DE DISPONIBILIDAD Y TEMPORADA (afiche de venta de temporada; no reemplaza la foto real, integra los elementos con sobriedad de lodge boutique):
- Este es un afiche de venta y disponibilidad real de temporada (ej. Año Nuevo / Fiestas / Vacaciones).
- Estructura visual de hospitalidad boutique: integra el cintillo superior de ocasión "${cleanEyebrow}", el titular hero de disponibilidad "${hero}", el subtítulo y la cápsula o pastilla de fechas "${cleanAvailBadge || 'NAVIDAD: AGOTADA • AÑO NUEVO: ÚLTIMAS CABAÑAS Y SUITES'}".
- Todo el conjunto tipográfico debe verse como una cartelera o afiche editorial de un lodge o resort de alta gama (estilo Relais & Châteaux o Kinfolk), perfectamente integrado al fondo con sombra de contacto natural.
- Nada de estilo supermercado, sin carteles de neón ni estallidos de descuento. Elegancia, contraste y lectura impecable.` : '';

    const contentHierarchySection = isAvail
      ? `5. JERARQUÍA DE CONTENIDO (AFICHE EDITORIAL DE DISPONIBILIDAD & TEMPORADA):
- CINTILLO SUPERIOR (Ocasión/Fecha próxima en letras espaciadas y refinadas):
  "${cleanEyebrow}"
  Tipografía: Sans-serif limpia o serif clásica pequeña, con amplio espaciado entre letras (letter-spacing abierto) en la zona superior de la foto.

- TITULAR HERO DE DISPONIBILIDAD (Rótulo publicitario dominante):
  "${hero}" (jerarquizando con fuerza "${keyword.toUpperCase()}")

- SUBTÍTULO EDITORIAL (1 sola línea corta con respiro visual):
  "${subline}"
  Tipografía: Sans-serif limpia, ligera y con amplio espaciado entre letras.
${cleanAvailBadge ? `- CÁPSULA / SELLO DE ESTADO DE FECHAS (Badge comercial sobrio y refinado):
  "${cleanAvailBadge}"
  Formato: Placa, cápsula o pastillero elegante de esquinas redondeadas, trazo fino, relleno semitransparente de la paleta de la marca (verde bosque o crema cálido), tipografía nítida y equilibrada.\n` : ''}
- IDENTIDAD & RESERVAS:
  En la parte inferior o junto al rótulo: "CABAÑAS LA CAMPIÑA • RESERVAS POR WHATSAPP".

- DETALLES COMPLEMENTARIOS:
  Quinchos, valores y teléfonos van en el copy/pie de publicación de Instagram.`
      : `5. JERARQUÍA DE CONTENIDO:
- TITULAR HERO (Rótulo publicitario dominante):
  "${hero}" (jerarquizando con fuerza "${keyword.toUpperCase()}")

- SUBTÍTULO EDITORIAL (1 sola línea corta con respiro visual, máximo 6 palabras):
  "${subline}"
  Tipografía: Sans-serif limpia, ligera y con amplio espaciado entre letras (letter-spacing elegante).

- IDENTIDAD DISCRETA:
  En la parte superior o inferior de forma sobria: "CABAÑAS LA CAMPIÑA • ALGARROBO".

- CERO TEXTO DE RELLENO: Todo el resto de la información (quinchos, número de cabañas, fechas y WhatsApp) irá en el copy/pie de publicación de Instagram, NUNCA dentro de la foto.`;

    return `Actúa como un Director de Arte y Diseñador Gráfico Publicitario Senior especializado en branding y publicidad editorial para hotelería boutique y turismo de naturaleza (estilo Kinfolk / Architectural Digest / Campañas de Marcas Outdoor de Alta Gama).

OBJETIVO: Crear un AFICHE PUBLICITARIO COMERCIAL 4:5 VERTICAL (1080x1350 px) para Instagram de "Cabañas La Campiña" (Algarrobo, Chile), utilizando la fotografía adjunta.

${backgroundDirective}
- PROHIBIDO TERMINANTEMENTE: inventar tinajas de agua caliente, hot tubs o piscinas falsas (no existen en el recinto).
- PRECEDENCIA DE LAS INDICACIONES DEL POST: si al final de este prompt aparece el bloque "INDICACIONES DE ESCENA DE ESTE POST", puedes sumar SOLO lo que ese bloque declara (personas pequeñas, ambiente, luz). La arquitectura, la vegetación y la distribución del recinto siguen intactas.

2. REFERENCIA GRÁFICA DE AFICHE COMERCIAL (INSPIRACIÓN DE MARCA):
${posterRefSection}

3. DIRECCIÓN CROMÁTICA PUBLICITARIA OBLIGATORIA (CERO DORADOS O COLORES FUERA DE CONTEXTO):
${colorPaletteSection}
- REGLA DE ARMONÍA: usa SOLO los colores indicados y sus tintes; máximo 3 colores en el rótulo (60/30/10); el trazo y los ribetes toman el acento o el profundo de la paleta; prohibido un verde saturado sobre un tono café/terracota.

4. COMPOSICIÓN TIPOGRÁFICA PUBLICITARIA (MÁXIMA SOBRIEDAD & LUJO SILENCIOSO):
- FILOSOFÍA VISUAL: Hospitalidad boutique, serenidad de bosque y elegancia contenida (estilo Kinfolk, Architectural Digest, Relais & Châteaux o Aman Resorts).
  La fotografía del bosque, las cabañas de madera noble y el entorno natural es la protagonista indiscutible. El afiche publicitario debe sentirse sobrio, refinado, liviano y arquitectónico, NUNCA sobrecargado ni estridente.
- CERO ESTRIDENCIAS COMERCIALES:
  PROHIBIDO terminantemente:
  - Estilo supermercado o liquidación (sin cintas rojas, sin sellos amarillos de rebaja, sin fuegos artificiales ni destellos).
  - Pinceladas gruesas o trazos de pintura que manchen la fotografía o tapen el paisaje.
  - Tipografías de cómic, caligrafías pesadas o letras derretidas.
  - Efectos 3D plásticos o neón chillón.
- TRATAMIENTO DEL TITULAR:
  - Tipografía refinada, limpia y con generoso aire visual (interletreado abierto en mayúsculas).
  - Jerarquía clara pero contenida: la palabra clave "${keyword.toUpperCase()}" se destaca con sutileza y nobleza de peso o tono de la paleta, sin recurrir a contrastes estridentes.
  - Tonos nobles y armónicos: blanco marfil, crema cálido, arena o carbón vegetal suave con sombra de contacto sutil ("soft ambient contact shadow") que garantiza lectura nítida sin invadir la escena.
  - Tratamiento seleccionado: "${matchedTreatment.name}" (${matchedTreatment.artDirection}).
- ESTILO TIPOGRÁFICO BASE: "${matchedStyle.name}" (${matchedStyle.vibe}).
  ${matchedStyle.description}
  Familias tipográficas de referencia: ${(matchedStyle.fontFamilies || []).filter(Boolean).join(' / ') || 'sans-serif editorial limpia / serif boutique clásica'}.
  CERO letras derretidas, fuentes infantiles o tipografías sintéticas genéricas de IA.

${contentHierarchySection}

6. ZONAS SEGURAS Y POSICIÓN DEL TITULAR:
- Elige tú la posición del titular según el espacio libre REAL de la foto (tercio superior, tercio inferior o franja lateral). Nunca lo pongas sobre el elemento principal (cabaña, quincho, personas) ni fuerces siempre el centro.
- Deja un margen de seguridad de al menos 8% en todos los bordes: ninguna letra pegada al borde ni cortada.
- Todo el texto debe seguir legible si el afiche se recorta a cuadrado (1:1) para la grilla de Instagram; evita la franja inferior y superior extrema donde la interfaz de Instagram tapa contenido.
- Contraste suficiente entre el texto y el fondo; si la zona es muy clara o muy recargada, añade una sombra suave o un velo sutil detrás del titular, sin cajas ni paneles pesados.

7. CONTROL DE CALIDAD ANTES DE ENTREGAR:
- Entrega UNA sola imagen 4:5 (1080x1350 px).
- Revisa que cada palabra del titular y del subtítulo esté escrita exactamente como se indica, con tildes y ñ correctas; si una letra queda deforme, corrígela.
- PROHIBIDO: manos o rostros deformados, dedos de más, personas duplicadas, logos o marcas de agua inventados, texto adicional, números sueltos, bordes o marcos falsos, y elementos que no existan en el recinto.

Tono: Sereno, exclusivo, cálido y acogedor. Máxima sobriedad editorial de lodge boutique y naturaleza. Todo texto en español impecable. Resultado: Afiche publicitario 4:5 elegante y minimalista, con tipografía refinada, respiración visual, colores 100% armónicos y respeto total por la fotografía.${offerBlock}${availabilityBlock}`.trim();
  }

  /**
   * Registra el titular Hero en el historial de los últimos 30 usados para evitar repeticiones
   */
  recordCampinaRecentHero(hero) {
    if (!hero || typeof hero !== 'string') return;
    const normalized = hero.trim().toUpperCase();
    if (!normalized) return;
    let recent = [];
    try {
      const raw = getSetting('campina_recent_heroes');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) recent = parsed;
      }
    } catch (_) {
      recent = [];
    }
    const updated = [normalized, ...recent.filter(h => String(h).toUpperCase().trim() !== normalized)].slice(0, 30);
    try {
      setSetting('campina_recent_heroes', JSON.stringify(updated));
    } catch (err) {
      console.warn('[recordCampinaRecentHero] Error guardando recent heroes:', err.message);
    }
  }

  /**
   * Construye el Brief estratégico de un post combinando datos del post, campaña y calendario de Chile
   */
  async buildPostBrief({ post, campaign = null }) {
    if (!post) {
      throw new Error('El parámetro post es requerido para buildPostBrief');
    }

    const title = (post.title || '').trim();
    const content = (post.content || '').trim();
    const scheduledAt = post.scheduled_at || post.scheduledAt || null;

    const calendarInfo = chileCalendar.describe(scheduledAt);

    let planContext = post.plan_context || {};
    if (typeof planContext === 'string') {
      try {
        planContext = JSON.parse(planContext);
      } catch (_) {
        planContext = {};
      }
    }

    // 1. Construir promo en CÓDIGO (nunca inventado por IA)
    let promo = null;
    let promoDetails = campaign?.details || {};
    if (typeof promoDetails === 'string') {
      try {
        promoDetails = JSON.parse(promoDetails);
      } catch (_) {
        promoDetails = {};
      }
    }
    if (promoDetails && typeof promoDetails.oferta === 'string' && promoDetails.oferta.trim()) {
      promo = {
        oferta: promoDetails.oferta.trim(),
        condiciones: typeof promoDetails.condiciones === 'string' ? promoDetails.condiciones.trim() : '',
        dias: typeof promoDetails.dias === 'string' ? promoDetails.dias.trim() : ''
      };
    }

    const campinaKnowledge = getCampinaKnowledgePrompt();

    const planParts = [];
    if (planContext.angle) planParts.push(`Ángulo: "${planContext.angle}"`);
    if (planContext.hook) planParts.push(`Gancho: "${planContext.hook}"`);
    if (planContext.why) planParts.push(`Por qué estratégico: "${planContext.why}"`);
    if (planContext.occasion) planParts.push(`Ocasión del plan: "${planContext.occasion}"`);
    const planBlock = planParts.length > 0 ? planParts.join('\n- ') : 'Sin datos específicos de planContext';

    let campaignBlock = 'Sin campaña asociada';
    if (campaign) {
      const campParts = [
        `Título: "${campaign.title || ''}"`,
        `Directriz: "${campaign.directive || ''}"`,
        `Oferta / Promoción: ${promo ? `"${promo.oferta}" (Días: "${promo.dias}", Condiciones: "${promo.condiciones}")` : 'Ninguna (NO hay descuentos ni promociones autorizadas)'}`,
        `Público objetivo: "${promoDetails.publico || ''}"`,
        `Llamado a la acción (CTA): "${promoDetails.cta || ''}"`
      ];
      campaignBlock = campParts.join('\n- ');
    }

    const holidaysText = calendarInfo.nearHolidays && calendarInfo.nearHolidays.length > 0
      ? calendarInfo.nearHolidays.map(h => `${h.name} (${h.date}, ${h.daysAway === 0 ? 'hoy' : (h.daysAway > 0 ? `en ${h.daysAway} días` : `hace ${Math.abs(h.daysAway)} días`)})`).join('; ')
      : 'No hay feriados cercanos (-2 a +21 días)';

    const prompt = `Actúa como un Director Estratégico y Creativo de Redes Sociales para "Cabañas La Campiña" (Algarrobo, Chile).
Tu objetivo es analizar la publicación y formular un BRIEF ESTRATÉGICO Y DE ARTE detallado, razonando por pasos.

DATOS OFICIALES DEL RECINTO (CABAÑAS LA CAMPIÑA):
${campinaKnowledge}

DATOS DEL POST:
- Título: "${title}"
- Copy / Contenido actual:
"""
${content || '(Sin copy redactado aún)'}
"""
- Fecha programada: ${calendarInfo.dateLabel}
- Estación del año: ${calendarInfo.season} (hemisferio sur)
- Feriados cercanos: ${holidaysText}
- Fin de semana largo: ${calendarInfo.longWeekend ? 'SÍ' : 'No'}
- Nota de calendario: ${calendarInfo.note}

CONTEXTO DEL PLAN EDITORIAL:
- ${planBlock}

FICHA DE CAMPAÑA:
- ${campaignBlock}

REGLAS ESTRICTAS DEL DUEÑO:
1. PROMOCIONES: Solo existen los datos declarados en "Oferta / Promoción" arriba. Si es "Ninguna", está TERMINANTEMENTE PROHIBIDO inventar promociones, descuentos, cifras, porcentajes o condiciones.
2. PERSONAS EN LA ESCENA: Gente chilena de rasgos comunes en Chile, sin estereotipos (ni bastón/caricatura en adultos mayores, ni poses de stock), nunca en primer plano: pequeñas, de espaldas o de perfil, habitando el espacio (caminando, conversando, jugando, comiendo), pocas personas.
3. ESPACIO RECOMENDADO: Debe ser estrictamente uno de los siguientes: "pastizal/áreas verdes", "cabaña", "suite", "quincho", "sendero de pinos", "terraza", "piscina" (piscina SOLO si la fecha cae entre dic y Semana Santa), u "otro". CERO tinajas, jacuzzis ni hot tubs (NO existen).
4. OCASIÓN: Texto corto y concreto basado SOLO en los hechos del calendario (nunca "fin de semana normal" vacío: si no hay feriado cercano, usar estación + contexto del post).
5. TEMA TRABAJADO: 1 o 2 frases explicando qué se comunica y a quién. NO repetir el título tal cual.
6. FOTO SUGERIDA: Frase en segunda persona para el dueño ("Sube una foto de ... con encuadre ...").
7. MÚSICA: musicMood descriptivo y musicKeywords (3 a 5 palabras clave EN INGLÉS más 1 o 2 en español, para buscar música libre: ej. "acoustic", "warm", "family", "gentle").

Devuelve ESTRICTAMENTE un JSON con esta estructura exacta:
{
  "temaTrabajado": "1 o 2 frases explicando qué se comunica y a quién (sin repetir el título)",
  "ocasion": "texto corto y concreto basado solo en hechos del calendario",
  "publico": "público objetivo deducido",
  "beneficio": "beneficio emocional o práctico deducido",
  "tono": "tono de comunicación (ej: cálido, acogedor, familiar)",
  "espacioRecomendado": "cabaña | suite | quincho | pastizal/áreas verdes | sendero de pinos | terraza | piscina | otro",
  "fotoSugerida": "Sube una foto de ... con encuadre ...",
  "musicMood": "estado de ánimo musical sugerido",
  "musicKeywords": ["acoustic", "warm", "family", "gentle", "tranquilidad"],
  "notasPersonas": "cómo mostrar personas respetando las reglas de personas chilenas no estereotipadas habitando el espacio"
}`;

    const { data } = await this.generateJSON({ prompt, temperature: 0.6 });

    const temaTrabajado = (data?.temaTrabajado && typeof data.temaTrabajado === 'string' && data.temaTrabajado.trim())
      ? data.temaTrabajado.trim()
      : (title || 'Descanso en la naturaleza de Algarrobo');

    let ocasion = (data?.ocasion && typeof data.ocasion === 'string' && data.ocasion.trim())
      ? data.ocasion.trim()
      : '';
    if (!ocasion || ocasion.toLowerCase().includes('fin de semana normal')) {
      ocasion = calendarInfo.longWeekend
        ? `Fin de semana largo de ${calendarInfo.season}`
        : (calendarInfo.nearHolidays?.[0] ? calendarInfo.nearHolidays[0].name : `Temporada de ${calendarInfo.season} en Algarrobo`);
    }

    const publico = (data?.publico && typeof data.publico === 'string' && data.publico.trim())
      ? data.publico.trim()
      : 'Familias y parejas que buscan descanso en la naturaleza';

    const beneficio = (data?.beneficio && typeof data.beneficio === 'string' && data.beneficio.trim())
      ? data.beneficio.trim()
      : 'Desconexión genuina y descanso en entorno natural';

    const tono = (data?.tono && typeof data.tono === 'string' && data.tono.trim())
      ? data.tono.trim()
      : 'Cálido, entrañable y acogedor';

    const espacioRecomendado = (data?.espacioRecomendado && typeof data.espacioRecomendado === 'string' && data.espacioRecomendado.trim())
      ? data.espacioRecomendado.trim()
      : 'cabaña';

    const fotoSugerida = (data?.fotoSugerida && typeof data.fotoSugerida === 'string' && data.fotoSugerida.trim())
      ? data.fotoSugerida.trim()
      : 'Sube una foto de las cabañas o jardines con encuadre horizontal amplio y luz natural.';

    const musicMood = (data?.musicMood && typeof data.musicMood === 'string' && data.musicMood.trim())
      ? data.musicMood.trim()
      : 'Acoustic / Warm';

    let musicKeywords = [];
    if (Array.isArray(data?.musicKeywords)) {
      musicKeywords = data.musicKeywords;
    } else if (typeof data?.musicKeywords === 'string') {
      musicKeywords = data.musicKeywords.split(',').map(s => s.trim());
    }
    musicKeywords = musicKeywords.map(s => String(s).trim()).filter(Boolean).slice(0, 6);
    if (musicKeywords.length === 0) {
      musicKeywords = ['acoustic', 'warm', 'nature', 'calm'];
    }

    const notasPersonas = (data?.notasPersonas && typeof data.notasPersonas === 'string' && data.notasPersonas.trim())
      ? data.notasPersonas.trim()
      : 'Personas de rasgos comunes en Chile, sin estereotipos ni poses de stock, en segundo plano o de perfil habitando el espacio con naturalidad.';

    return {
      temaTrabajado,
      ocasion,
      publico,
      beneficio,
      tono,
      espacioRecomendado,
      fotoSugerida,
      musicMood,
      musicKeywords,
      promo,
      notasPersonas
    };
  }

  /**
   * Generador generativo de titulares de alto impacto para Cabañas La Campiña
   * Entrega 5 opciones con ángulos distintos (emocional, beneficio, imperativo, pregunta, lugar)
   */
  async generateCampinaHeadlines({ theme, targetDate = '', caption = '', planContext = null, brief = null }) {
    if (!theme || typeof theme !== 'string' || !theme.trim()) {
      throw new Error('El campo theme es requerido');
    }

    // 1. Memoria anti-repetición: leer últimos 30 heroes de settings
    let recentHeroes = [];
    try {
      const raw = getSetting('campina_recent_heroes');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) recentHeroes = parsed;
      }
    } catch (_) {
      recentHeroes = [];
    }

    // 2. Extraer fallbacks en código de extractCampinaVisualHierarchy
    const catalogHeroes = new Set(['TU REFUGIO NATURAL']);
    const sampleThemes = [
      '', 'pareja suite', 'asado quincho', 'desconexion descanso',
      'familia niños', '18 septiembre', '18 pareja', 'verano playa'
    ];
    for (const st of sampleThemes) {
      try {
        const vh = this.extractCampinaVisualHierarchy(st, '');
        if (vh?.hero) catalogHeroes.add(vh.hero.toUpperCase().trim());
        if (Array.isArray(vh?.alternatives)) {
          for (const a of vh.alternatives) {
            if (a?.hero) catalogHeroes.add(a.hero.toUpperCase().trim());
          }
        }
      } catch (_) {}
    }

    const forbiddenList = [...new Set([
      ...recentHeroes.map(h => String(h).toUpperCase().trim()),
      ...Array.from(catalogHeroes)
    ])].filter(Boolean);

    let planInfo = '';
    if (planContext && typeof planContext === 'object') {
      const parts = [];
      if (planContext.angle) parts.push(`Ángulo: "${planContext.angle}"`);
      if (planContext.hook) parts.push(`Gancho: "${planContext.hook}"`);
      if (planContext.why) parts.push(`Por qué / Razón estratégica: "${planContext.why}"`);
      if (planContext.campaign_title) parts.push(`Campaña: "${planContext.campaign_title}"`);
      if (parts.length > 0) planInfo = `\nCONTEXTO EDITORIAL DEL PLAN:\n- ${parts.join('\n- ')}`;
    }

    let briefInfo = '';
    if (brief && typeof brief === 'object') {
      const bParts = [];
      if (brief.temaTrabajado) bParts.push(`Tema trabajado: "${brief.temaTrabajado}"`);
      if (brief.publico) bParts.push(`Público objetivo: "${brief.publico}"`);
      if (brief.beneficio) bParts.push(`Beneficio: "${brief.beneficio}"`);
      if (brief.ocasion) bParts.push(`Ocasión: "${brief.ocasion}"`);
      if (brief.promo) {
        bParts.push(`Promoción autorizada: "${brief.promo.oferta || ''}" ${brief.promo.condiciones ? `(Condiciones: ${brief.promo.condiciones})` : ''} ${brief.promo.dias ? `(Días: ${brief.promo.dias})` : ''} -> REGLA ESTRICTA: No inventes cifras, descuentos ni condiciones que no estén en esta promoción.`);
      }
      if (bParts.length > 0) briefInfo = `\nCONTEXTO DEL BRIEF:\n- ${bParts.join('\n- ')}`;
    }

    const captionInfo = caption ? `\nCOPY/CAPTION:\n"""${caption}"""` : '';

    const prompt = `Eres un redactor publicitario senior especializado en campañas de hospitalidad y turismo boutique para "Cabañas La Campiña" (Algarrobo, Chile).
Tu misión es redactar titulares publicitarios generativos de alto impacto para la cartelería comercial de redes sociales.

DATOS DEL POST:
- Tema o enfoque: "${theme}"
- Ocasión / Fecha próxima: "${targetDate || 'Fin de semana normal'}"${planInfo}${briefInfo}${captionInfo}

INSTRUCCIONES CLAVE DE REDACCIÓN:
1. Entrega EXACTAMENTE 5 opciones con ángulos distintos:
   - "emocional" (afecto, memoria familiar o de pareja, nostalgia, calidez)
   - "beneficio" (descanso genuino, desconexión sin pantallas, aire puro)
   - "imperativo" (invitación contundente a escapar o desconectar)
   - "pregunta" (interrogante que detiene el scroll y despierta el deseo)
   - "lugar" (evocación de las cabañas, senderos entre pinos, terraza o Algarrobo)
2. Para cada opción entrega:
   - "hero": Titular en MAYÚSCULAS, de 2 a 3 palabras (máximo 4 palabras).
   - "keyword": La palabra o cifra principal a destacar visualmente (DEBE estar contenida dentro de hero).
   - "subline": Subtítulo editorial de MÁXIMO 6 PALABRAS, complementario y sin repetir palabras del hero.
   - "angle": Uno de los 5 ángulos indicados ("emocional", "beneficio", "imperativo", "pregunta", "lugar").
3. RESTRICCIONES ESTRICTAS:
   - PROHIBIDO usar "TU REFUGIO NATURAL".
   - PROHIBIDO usar cualquier hero de la siguiente lista de PROHIBIDOS (usados recientemente o fijos del catálogo):
     ${forbiddenList.join(', ')}
   - PROHIBIDO inventar cifras o descuentos que no estén autorizados explícitamente en el brief de la promoción.
   - PROHIBIDO terminantemente mencionar tinajas, jacuzzis o hot tubs (NO existen en el recinto).
   - PROHIBIDO falsas urgencias ("últimos cupos", "quedan pocas", "apúrate").

Devuelve ESTRICTAMENTE un JSON con este formato:
{
  "options": [
    {
      "hero": "DOS O TRES PALABRAS",
      "keyword": "PALABRA",
      "subline": "Subtítulo de máximo seis palabras",
      "angle": "emocional"
    }
  ]
}`;

    const result = await this.generateJSON({ prompt, temperature: 1.0 });
    const rawOptions = Array.isArray(result?.data?.options) ? result.data.options : [];
    const recentSet = new Set(recentHeroes.map(h => String(h).toUpperCase().trim()));
    const seenHeroes = new Set();
    const validOptions = [];

    for (const opt of rawOptions) {
      if (!opt || typeof opt.hero !== 'string') continue;
      let hero = opt.hero.trim().toUpperCase();
      if (!hero) continue;

      // Recortar a 4 palabras
      const words = hero.split(/\s+/).filter(Boolean);
      if (words.length > 4) {
        hero = words.slice(0, 4).join(' ');
      }

      const lowerHero = hero.toLowerCase();
      // Descartar opciones repetidas (case-insensitive) o presentes en recientes
      if (seenHeroes.has(lowerHero) || recentSet.has(hero)) {
        continue;
      }
      seenHeroes.add(lowerHero);

      // Si keyword no está contenida en hero, usar la palabra más larga
      let keyword = typeof opt.keyword === 'string' ? opt.keyword.trim().toUpperCase() : '';
      if (!keyword || !hero.includes(keyword)) {
        const sortedWords = [...words].sort((a, b) => b.length - a.length);
        keyword = sortedWords[0] || hero;
      }

      const subline = typeof opt.subline === 'string' ? opt.subline.trim() : '';
      const angle = typeof opt.angle === 'string' ? opt.angle.trim() : 'general';

      validOptions.push({
        hero,
        keyword,
        subline,
        angle
      });
    }

    return { options: validOptions };
  }

  /**
   * Generador Especializado para Cabañas La Campiña: Guión Reel / Video + Copy de Fechas + Prompt Maestro 4:5
   * Fundamentado 100% en la información oficial de www.cabanaslacampina.cl
   */
  async generateCampinaContent({
    theme,
    format = 'reel',
    targetDate = '',
    extraNotes = '',
    heroHeadline = '',
    sublineHeadline = '',
    respectBackground = true,
    extraElements = '',
    typographyStyle = 'auto',
    brandTreatment = 'auto',
    colorPalette = 'auto',
    posterReference = 'auto',
    bypassCache = false,
    planContext = null
  }) {
    const isReel = format === 'reel';
    const apiKey = getSetting('ai_api_key') || process.env.GEMINI_API_KEY;
    const campinaKnowledge = getCampinaKnowledgePrompt();
    const campinaProfile = brandProfileService.getProfile('Campiña') || this.getBusinessProfile('Campiña', '');
    const contactBlock = brandProfileService.buildContactBlock(campinaProfile);

    // 🧠 ACTIVACIÓN DE LA MENTE PLANIFICADORA EDITORIAL
    const editorialPlan = editorialPlannerService.planStrategy({
      brandName: 'Cabañas La Campiña - Algarrobo',
      topic: theme,
      targetDate,
      format,
      tone: 'cálido, entrañable, acogedor y familiar',
      goal: 'reservas y consultas cordiales'
    });

    const editorialDirectives = editorialPlannerService.buildPromptDirectives(editorialPlan, {
      topic: theme,
      targetDate,
      format
    });

    const systemPrompt = `
${campinaKnowledge}

${editorialDirectives}

Eres el redactor oficial de "Cabañas La Campiña - Algarrobo".
Tu misión es redactar un copy de Instagram cálido, entrañable, acogedor, humano y equilibrado para: "${theme}".

INFORMACIÓN CLAVE Y REGLAS DE NEGOCIO (LEER BIEN LA PÁGINA Y TOMAR LO IMPORTANTE):
- Negocio: Cabañas La Campiña (Algarrobo, desde 1993: más de 30 años creando recuerdos familiares).
- Instalaciones reales (www.cabanaslacampina.cl):
  * Cabañas familiares de 2 a 8 personas: totalmente equipadas (cocina completa, living-comedor, DirecTV, calefacción en invierno), terraza con quincho privado para asados, estacionamiento, admiten mascotas pequeñas/medianas.
  * Suites para parejas (Jardín, Balcón, Clásica): ambiente acogedor con cama matrimonial, frigobar, coffee bar de cortesía, DirecTV, acceso a quinchos comunitarios grandes (no admiten mascotas, mayores de 12 años).
  * Recinto natural: amplios jardines y senderos temáticos (Puente Rojo, Duendecitos, Pinos, Virgen) para pasear con calma y respirar bosque a minutos del mar.
  * Juegos infantiles en áreas verdes seguras (camas saltarinas, columpios, resbalines).
  * Desconexión genuina: NO cuenta con Wi-Fi (diseñado para descansar de verdad, mirarse a los ojos y reconectar en familia).
  * Descanso nocturno apacible: silencio a partir de las 21:00 hrs para un sueño reparador.
  * Piscinas al aire libre: operativas SOLO de diciembre a Semana Santa (verano).
- ❌ CERO INVENTOS: PROHIBIDO TERMINANTEMENTE mencionar tinajas, jacuzzis o hot tubs (NO existen).
- Contacto oficial obligatorio al final: 📲 Reservas y consultas: +56 9 7900 4253 | www.cabanaslacampina.cl

DIRECTRICES EDITORIALES, VOZ Y EQUILIBRIO:
- VOZ ENTRAÑABLE, CÁLIDA Y CERCANA: Ni frío ni corporativo ni solemne. Habla con cariño, cercanía y hospitalidad sincera, como el anfitrión de una casa de campo que recibe con amor a su familia. Evoca momentos reconfortantes (el asadito pausado en la terraza, el café mañanero con vista a los jardines, las risas de los niños en el pasto, el silencio del bosque).
- EQUILIBRIO DE EMOJIS (NI SATURACIÓN NI SEQUÍA): Incluye entre 3 y 5 emojis cálidos y acogedores bien colocados a lo largo del post (ej: 🏡, 🌿, ☕, 🥩, 🌲, 📲). CERO spam de emojis, CERO framing estridente al inicio y final de una misma frase.
- CERO FALSAS URGENCIAS: PROHIBIDO TERMINANTEMENTE usar "Pero ojo…", "Ojo…", "nos van quedando pocas reservas", "apúrate que se acaban". Invita a coordinar la estadía con calma, simpatía y calidez.
- FORMATO: texto plano para Instagram/Facebook. PROHIBIDO usar markdown (asteriscos, almohadillas de título, guiones de lista); usa saltos de línea y, si hace falta, viñetas con emoji.

${contactBlock ? contactBlock + '\n\n' : ''}${(() => { try { const b = campaignService.buildCampaignBlock(campaignService.getActive({ accountName: 'Campiña' })); return b ? b + '\n\n' : ''; } catch (_) { return ''; } })()}${contentMemoryService.buildExamplesBlock(contentMemoryService.getTopExamples({ accountName: 'Campiña', limit: 3 }))}

${contentMemoryService.buildMemoryBlock(contentMemoryService.getRecentCaptions({ accountName: 'Campiña', limit: 15 }))}

${isReel ? `
Estructura a entregar:
🎬 GUION DE REEL (Audiovisual):
- 0-2s (Hook Visual): Toma de inicio limpia y llamativa.
- 2-8s (Tomas clave): Recorrido cálido y entrañable por el espacio según el ángulo "${editorialPlan.angleName}".
- 8-15s (Cierre & CTA): Toma final con invitación acogedora a coordinar estadía.
- 💬 Frase en pantalla: Texto conciso y llamativo.
- 🎵 Música recomendada: Estilo acústico o lofi relajante.

📝 COPY PARA EL PIE DEL POST:
(Aplica el ángulo planificado "${editorialPlan.angleName}", con narrativa entrañable de 2-3 párrafos, entre 3 y 5 emojis cálidos bien colocados, contacto de WhatsApp +56 9 7900 4253 y bloque final de 5 hashtags oficiales).
` : `
Estructura a entregar:
(Desarrolla el copy completo aplicando el ángulo planificado "${editorialPlan.angleName}", con gancho cálido, narrativa entrañable de 2-3 párrafos que evoque la belleza real del lugar, entre 3 y 5 emojis cálidos bien colocados, invitación afectuosa a coordinar por WhatsApp: 📲 Reservas y consultas: +56 9 7900 4253 y bloque final de 5 hashtags oficiales).
`}
`;

    // PIPELINE CONCURRENTE: Lanzar análisis de arte, redactor de copy y titulares generativos en paralelo
    const artPromise = apiKey
      ? this.analyzeCampinaArtDirection({ theme, targetDate, apiKey, bypassCache })
      : Promise.resolve(null);

    const copyPromise = apiKey
      ? this.generateWithGemini({
          topic: `${theme} en Cabañas La Campiña Algarrobo (${targetDate || 'próximo fin de semana'}) [Estrategia: ${editorialPlan.angleName}]`,
          tone: 'cálido, entrañable, acogedor y familiar',
          goal: 'reservas y consultas cordiales',
          platform: 'both',
          brandName: 'Cabañas La Campiña - Algarrobo',
          customInstructions: systemPrompt,
          apiKey,
          bypassCache
        })
      : Promise.resolve(null);

    const headlinesPromise = apiKey
      ? this.generateCampinaHeadlines({ theme, targetDate, caption: '', planContext }).catch(err => {
          console.warn('[generateCampinaContent] Falló generateCampinaHeadlines:', err.message);
          return { options: [] };
        })
      : Promise.resolve({ options: [] });

    const [artResult, copyResult, headlinesResult] = await Promise.allSettled([artPromise, copyPromise, headlinesPromise]);

    const aiAnalysis = artResult.status === 'fulfilled' ? artResult.value : null;
    const headlinesData = headlinesResult.status === 'fulfilled' ? headlinesResult.value : null;
    const headlineOptions = Array.isArray(headlinesData?.options) ? headlinesData.options : [];

    let generatedText = '';
    if (copyResult.status === 'fulfilled' && copyResult.value?.fullPost) {
      generatedText = copyResult.value.fullPost;
    } else {
      if (copyResult.status === 'rejected') {
        console.warn('Fallo llamada a Gemini en generateCampinaPost, usando planificador editorial local:', copyResult.reason?.message);
      }
      generatedText = editorialPlannerService.getFallbackCopy(editorialPlan, {
        theme,
        targetDate,
        isReel
      });
    }
    generatedText = this.cleanCaptionAI(generatedText);

    const hierarchy = this.extractCampinaVisualHierarchy(theme, targetDate);

    let chosenOption = null;
    let adoptedFromHeadlines = false;

    let finalHero = '';
    let finalSubline = '';
    let finalKeyword = '';

    if (heroHeadline && heroHeadline.trim()) {
      finalHero = heroHeadline.trim().toUpperCase();
      finalSubline = sublineHeadline || aiAnalysis?.sublineHeadline || hierarchy.subline;
      const cleanWords = finalHero.replace(/[^\w\s\dáéíóúÁÉÍÓÚñÑ]/g, '').split(/\s+/).filter(Boolean);
      const numWord = cleanWords.find(w => /\d+/.test(w));
      if (numWord) {
        finalKeyword = numWord;
      } else {
        const sorted = [...cleanWords].sort((a, b) => b.length - a.length);
        finalKeyword = sorted[0] || finalHero;
      }
    } else if (headlineOptions.length > 0 && headlineOptions[0]?.hero) {
      chosenOption = headlineOptions[0];
      finalHero = chosenOption.hero.trim().toUpperCase();
      finalSubline = sublineHeadline || chosenOption.subline || aiAnalysis?.sublineHeadline || hierarchy.subline;
      finalKeyword = chosenOption.keyword || finalHero;
      adoptedFromHeadlines = true;
    } else if (aiAnalysis?.heroHeadline) {
      finalHero = aiAnalysis.heroHeadline.trim().toUpperCase();
      finalSubline = sublineHeadline || aiAnalysis.sublineHeadline || hierarchy.subline;
      finalKeyword = aiAnalysis.keyword || hierarchy.keyword;
    } else {
      finalHero = hierarchy.hero.toUpperCase();
      finalSubline = sublineHeadline || hierarchy.subline;
      finalKeyword = hierarchy.keyword;
    }

    if (adoptedFromHeadlines && chosenOption?.hero) {
      this.recordCampinaRecentHero(chosenOption.hero);
    }

    const {
      activeStyleKey, matchedStyle,
      activePaletteKey, matchedPalette,
      activeTreatmentKey, matchedTreatment,
      activePosterRefKey, matchedPosterRef,
      stylesCatalog, treatmentsCatalog, palettesCatalog, posterRefsCatalog
    } = this.resolveCampinaVisualSelection({ theme, targetDate, hierarchy, typographyStyle, brandTreatment, colorPalette, posterReference, aiAnalysis });

    const effectiveAiAnalysis = {
      ...(aiAnalysis || {}),
      heroHeadline: finalHero,
      sublineHeadline: finalSubline,
      keyword: finalKeyword
    };

    const masterImagePrompt = this.buildCampinaImagePrompt({
      theme,
      targetDate,
      extraNotes,
      heroHeadline: finalHero,
      sublineHeadline: finalSubline,
      respectBackground,
      extraElements,
      typographyStyle: activeStyleKey,
      brandTreatment: activeTreatmentKey,
      colorPalette: activePaletteKey,
      posterReference: activePosterRefKey,
      aiAnalysis: effectiveAiAnalysis
    });

    const sloganAlternatives = headlineOptions.length > 0
      ? headlineOptions.map(opt => ({
          hero: opt.hero,
          subline: opt.subline,
          style: activeStyleKey
        }))
      : hierarchy.alternatives;

    return {
      theme,
      format,
      editorialPlan,
      masterImagePrompt,
      heroHeadline: finalHero,
      sublineHeadline: finalSubline,
      typographyStyle: activeStyleKey,
      typographyStyleName: matchedStyle.name,
      typographyVibe: matchedStyle.vibe,
      brandTreatment: activeTreatmentKey,
      brandTreatmentName: matchedTreatment.name,
      colorPalette: activePaletteKey,
      colorPaletteName: aiAnalysis?.colorPaletteName || matchedPalette.name,
      posterReference: activePosterRefKey,
      posterReferenceName: aiAnalysis?.posterReference || matchedPosterRef.name,
      artDirectionAnalysis: effectiveAiAnalysis,
      sloganAlternatives,
      allTypographyStyles: stylesCatalog,
      allBrandTreatments: treatmentsCatalog,
      allColorPalettes: palettesCatalog,
      allPosterReferences: posterRefsCatalog,
      content: generatedText
    };
  }

  /**
   * Generador Directo de Afiche 4:5 con Gemini sobre Foto de Fondo para Cabañas La Campiña
   */
  async generateCampinaDesignerPoster({
    baseImageUrl,
    theme = '',
    targetDate = '',
    extraNotes = '',
    heroHeadline = '',
    sublineHeadline = '',
    respectBackground = true,
    extraElements = '',
    typographyStyle = 'auto',
    brandTreatment = 'auto',
    colorPalette = 'auto',
    posterReference = 'auto',
    customPrompt = ''
  }) {
    const designerPrompt = customPrompt?.trim() || this.buildCampinaImagePrompt({
      theme,
      targetDate,
      extraNotes,
      heroHeadline,
      sublineHeadline,
      respectBackground,
      extraElements,
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference
    });

    return await this.generateDirectImage({
      prompt: designerPrompt,
      format: 'feed',
      model: 'gemini-3.1-flash-image',
      accountName: 'Cabañas La Campiña',
      baseImageUrl
    });
  }

  /**
   * Carga y valida una imagen local en /uploads/ para su envío como inline_data a Gemini
   * Devuelve { mime_type, data } o null si no hay imagen; lanza error si la ruta es inválida.
   */
  async loadUploadImageInline(imageUrl) {
    if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.trim()) {
      return null;
    }

    const trimmedUrl = imageUrl.trim();
    if (!trimmedUrl.startsWith('/uploads/')) {
      throw new Error('Ruta de imagen inválida: debe comenzar por /uploads/');
    }

    const uploadsRoot = path.resolve(__dirname, '../../uploads');
    const resolvedPath = path.resolve(path.join(__dirname, '../../', trimmedUrl));

    if (!resolvedPath.startsWith(uploadsRoot + path.sep) && resolvedPath !== uploadsRoot) {
      throw new Error('Ruta de imagen inválida: no permitida fuera de /uploads/');
    }

    if (!fs.existsSync(resolvedPath)) {
      throw new Error('La imagen especificada no existe en disco');
    }

    const stats = fs.statSync(resolvedPath);
    if (stats.size > 40 * 1024 * 1024) {
      throw new Error('La imagen excede el tamaño máximo permitido de 40 MB');
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
      throw new Error(`Formato de imagen no soportado (${ext}). Permitidos: jpg, jpeg, png, webp`);
    }

    // Se reduce a 1280 px y JPEG para que el análisis sea rápido y liviano sin importar el peso original
    const sharp = require('sharp');
    const buf = await sharp(resolvedPath)
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return {
      mime_type: 'image/jpeg',
      data: buf.toString('base64')
    };
  }

  /**
   * Dirección de Arte con IA para Cabañas La Campiña:
   * Elige paleta curada, tipografía y acabado con razonamiento (mirando la foto si existe).
   */
  async chooseCampinaArtDirection({ theme = '', targetDate = '', brief = null, imageUrl = '' }) {
    const cleanTheme = (theme || 'Descanso en la naturaleza').trim();
    const stylesCatalog = this.getCampinaTypographyStyles();
    const treatmentsCatalog = this.getCampinaBrandTreatments();
    const palettesCatalog = this.getCampinaColorPalettes();
    const posterRefsCatalog = this.getCampinaPosterReferences();

    // Selección determinista por reglas para fallback
    const hierarchy = this.extractCampinaVisualHierarchy(cleanTheme, targetDate);
    const deterministic = this.resolveCampinaVisualSelection({
      theme: cleanTheme,
      targetDate,
      hierarchy,
      typographyStyle: 'auto',
      brandTreatment: 'auto',
      colorPalette: 'auto',
      posterReference: 'auto'
    });

    let inlineData = null;
    try {
      inlineData = await this.loadUploadImageInline(imageUrl);
    } catch (imgErr) {
      console.warn('[chooseCampinaArtDirection] Imagen no utilizable, se decide sin foto:', imgErr.message);
    }

    // Memoria de paletas recientes (máx 5)
    let recentPalettes = [];
    try {
      const raw = getSetting('campina_recent_palettes');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) recentPalettes = parsed;
      }
    } catch (_) {
      recentPalettes = [];
    }

    const stylesDesc = stylesCatalog
      .filter(s => s.id !== 'auto')
      .map(s => `- "${s.id}": ${s.name} (${s.vibe}). Familias: ${(s.fontFamilies || []).filter(Boolean).join(', ')}`)
      .join('\n');

    const treatmentsDesc = treatmentsCatalog
      .filter(t => t.id !== 'auto')
      .map(t => `- "${t.id}": ${t.name}`)
      .join('\n');

    const palettesDesc = palettesCatalog
      .filter(p => p.id !== 'auto')
      .map(p => {
        let sw = p.swatches;
        if (!Array.isArray(sw) || sw.length === 0) {
          const m = `${p.primaryColor || ''} ${p.accentColor || ''}`.match(/#[0-9A-Fa-f]{6}/g);
          sw = m ? [...new Set(m.map(h => h.toUpperCase()))] : [];
        }
        return `- "${p.id}": ${p.name} (${p.vibe}). Swatches: [${sw.join(', ')}]. Principal: ${p.primaryColor}, Acento: ${p.accentColor}. Prohibidos: ${p.forbiddenColors}`;
      })
      .join('\n');

    const posterRefsDesc = posterRefsCatalog
      .filter(r => r.id !== 'auto')
      .map(r => `- "${r.id}": ${r.name}`)
      .join('\n');

    let briefInfo = '';
    if (brief && typeof brief === 'object') {
      const bParts = [];
      if (brief.temaTrabajado) bParts.push(`Tema trabajado: "${brief.temaTrabajado}"`);
      if (brief.publico) bParts.push(`Público objetivo: "${brief.publico}"`);
      if (brief.espacioRecomendado) bParts.push(`Espacio recomendado: "${brief.espacioRecomendado}"`);
      if (brief.beneficio) bParts.push(`Beneficio: "${brief.beneficio}"`);
      if (bParts.length > 0) briefInfo = `\nCONTEXTO DEL BRIEF:\n- ${bParts.join('\n- ')}`;
    }

    const prompt = `Actúa como un Director de Arte Publicitario Senior especializado en branding y diseño gráfico editorial para turismo y hotelería boutique ("Cabañas La Campiña", Algarrobo, Chile).
Tu misión es seleccionar con criterio profesional y dirección de arte la mejor combinación de paleta cromática, estilo tipográfico, tratamiento de marca y referencia de afiche para este post publicitario.

DATOS DEL POST:
- Tema: "${cleanTheme}"
- Ocasión / Fecha: "${targetDate || 'Fin de semana normal'}"${briefInfo}
${inlineData ? '- Foto adjunta: Sí (analiza la imagen proporcionada minuciosamente).' : '- Foto adjunta: No hay foto adjunta (básate en el tema, ocasión y público).'}

CATÁLOGO DE OPCIONES DISPONIBLES (debes elegir únicamente IDs de esta lista):

1. PALETAS CROMÁTICAS (colorPalette):
${palettesDesc}

2. ESTILOS TIPOGRÁFICOS (typographyStyle):
${stylesDesc}

3. TRATAMIENTOS DE MARCA (brandTreatment):
${treatmentsDesc}

4. REFERENCIAS DE AFICHE (posterReference):
${posterRefsDesc}

PALETAS USADAS RECIENTEMENTE (evitar repetir estas últimas 5 paletas salvo que sea claramente la única adecuada):
${recentPalettes.slice(0, 5).join(', ') || 'Ninguna'}

INSTRUCCIONES DE RAZONAMIENTO OBLIGATORIAS:
(1) Evaluar foto (si hay): analiza color dominante, luminosidad y espacio libre donde iría el titular.
(2) Considerar tema, ocasión/estación, público objetivo y campaña.
(3) Elegir colorPalette cuyo color de texto principal contraste fuertemente (≥ 4.5:1) con la zona del titular de la foto.
(4) Elegir typographyStyle, brandTreatment y posterReference coherentes conceptual y estéticamente con la paleta.
(5) Verificar armonía estricta: máximo 3 colores en el rótulo (regla 60/30/10), nada de verdes saturados sobre tonos café o terracota.
(6) Variar: evitar repetir las últimas 5 paletas usadas (${recentPalettes.slice(0, 5).join(', ') || 'ninguna'}) salvo que sea imprescindible.

Devuelve ESTRICTAMENTE un JSON con este formato exacto:
{
  "typographyStyle": "id_del_catalogo",
  "brandTreatment": "id_del_catalogo",
  "colorPalette": "id_del_catalogo",
  "posterReference": "id_del_catalogo",
  "reason": "1 o 2 frases en español explicando la elección de paleta y tipografía (mencionar la foto si se analizó)."
}`;

    let parsed = null;

    try {
      if (inlineData) {
        const apiKey = this.getApiKey();
        if (apiKey) {
          const models = sanitizeGeminiModels(getSetting('ai_model'));
          for (const m of models) {
            try {
              const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
              const res = await axios.post(
                url,
                {
                  contents: [{
                    parts: [
                      {
                        inline_data: {
                          mime_type: inlineData.mime_type,
                          data: inlineData.data
                        }
                      },
                      { text: prompt }
                    ]
                  }],
                  generationConfig: {
                    responseMimeType: 'application/json',
                    temperature: 0.8
                  }
                },
                { timeout: 30000 }
              );

              const parts = res.data?.candidates?.[0]?.content?.parts || [];
              const textPart = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
              if (textPart) {
                let clean = textPart.trim();
                if (clean.startsWith('```json')) clean = clean.slice(7);
                if (clean.startsWith('```')) clean = clean.slice(3);
                if (clean.endsWith('```')) clean = clean.slice(0, -3);
                clean = clean.trim();
                parsed = JSON.parse(clean);
                break;
              }
            } catch (err) {
              console.warn(`[chooseCampinaArtDirection] Falló con modelo ${m}:`, err.response?.data?.error?.message || err.message);
            }
          }
        }
      } else {
        const result = await this.generateJSON({ prompt, temperature: 0.8 });
        parsed = result?.data;
      }
    } catch (iaErr) {
      console.warn('[chooseCampinaArtDirection] Falló la IA:', iaErr.message);
    }

    let typographyStyle = deterministic.activeStyleKey;
    let brandTreatment = deterministic.activeTreatmentKey;
    let colorPalette = deterministic.activePaletteKey;
    let posterReference = deterministic.activePosterRefKey;
    let reason = 'Selección automática por reglas (la IA no respondió).';

    if (parsed && typeof parsed === 'object') {
      let isAiValid = false;
      if (parsed.typographyStyle && stylesCatalog.some(s => s.id === parsed.typographyStyle)) {
        typographyStyle = parsed.typographyStyle;
        isAiValid = true;
      }
      if (parsed.brandTreatment && treatmentsCatalog.some(t => t.id === parsed.brandTreatment)) {
        brandTreatment = parsed.brandTreatment;
        isAiValid = true;
      }
      if (parsed.colorPalette && palettesCatalog.some(p => p.id === parsed.colorPalette)) {
        colorPalette = parsed.colorPalette;
        isAiValid = true;
      }
      if (parsed.posterReference && posterRefsCatalog.some(r => r.id === parsed.posterReference)) {
        posterReference = parsed.posterReference;
        isAiValid = true;
      }
      if (isAiValid && typeof parsed.reason === 'string' && parsed.reason.trim()) {
        reason = parsed.reason.trim();
      } else if (isAiValid) {
        reason = 'Dirección de arte curada por la IA según el tema y la armonía visual.';
      }
    }

    const matchedStyle = stylesCatalog.find(s => s.id === typographyStyle) || deterministic.matchedStyle;
    const matchedTreatment = treatmentsCatalog.find(t => t.id === brandTreatment) || deterministic.matchedTreatment;
    const matchedPalette = palettesCatalog.find(p => p.id === colorPalette) || deterministic.matchedPalette;
    const matchedPosterRef = posterRefsCatalog.find(r => r.id === posterReference) || deterministic.matchedPosterRef;

    let swatches = matchedPalette.swatches;
    if (!Array.isArray(swatches) || swatches.length === 0) {
      const combined = `${matchedPalette.primaryColor || ''} ${matchedPalette.accentColor || ''}`;
      const matches = combined.match(/#[0-9A-Fa-f]{6}/g);
      swatches = matches ? [...new Set(matches.map(h => h.toUpperCase()))] : [];
    }

    this.recordCampinaRecentPalette(colorPalette);

    return {
      typographyStyle,
      brandTreatment,
      colorPalette,
      posterReference,
      paletteName: matchedPalette.name,
      swatches,
      styleName: matchedStyle.name,
      treatmentName: matchedTreatment.name,
      fontFamilies: matchedStyle.fontFamilies || [],
      reason
    };
  }

  /**
   * Registra la paleta usada en el historial reciente (máximo 5)
   */
  recordCampinaRecentPalette(paletteId) {
    if (!paletteId || typeof paletteId !== 'string') return;
    const clean = paletteId.trim();
    if (!clean || clean === 'auto') return;
    let recent = [];
    try {
      const raw = getSetting('campina_recent_palettes');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) recent = parsed;
      }
    } catch (_) {
      recent = [];
    }
    const updated = [clean, ...recent.filter(p => p !== clean)].slice(0, 5);
    try {
      setSetting('campina_recent_palettes', JSON.stringify(updated));
    } catch (err) {
      console.warn('[recordCampinaRecentPalette] Error guardando recent palettes:', err.message);
    }
  }

  /**
   * Genera indicaciones de escena deducidas con razonamiento por pasos para Cabañas La Campiña
   * Admite imagen base local (/uploads/...) o deducción contextual solo con texto
   */
  /**
   * Directiva de escena sin IA, solo con lo que el usuario escribió (situación, personas, acción).
   * Devuelve '' si no escribió nada: sin indicaciones propias no hay nada fiable que armar.
   */
  buildLocalSceneDirective({ sceneSituation = '', scenePeople = '', sceneAction = '', sceneHint = '' } = {}) {
    const clean = v => String(v || '').replace(/\s+/g, ' ').trim().replace(/[.;]+$/, '');
    const situation = clean(sceneSituation);
    const people = clean(scenePeople);
    const action = clean(sceneAction);
    const hint = clean(sceneHint);
    if (!situation && !people && !action && !hint) return '';

    const bullets = [];
    if (situation) bullets.push(`Momento y luz: ${situation}. El cielo, la luz y las sombras deben corresponder a este momento.`);
    if (people) {
      bullets.push(/\bsin\s+(personas|gente)\b/i.test(people)
        ? 'No colocar personas en la escena.'
        : `Personas: ${people}. Chilenas, de rasgos comunes y sin estereotipos, de espaldas o de perfil, nunca en primer plano, en la cantidad y grupo exactos que se indican.`);
    }
    if (action) bullets.push(`Acción: ${action}. Reflejarla de forma natural y cálida, con los elementos que esa acción necesita (por ejemplo mesa, platos o copas si es una comida o brindis).`);
    if (hint) bullets.push(`Otras indicaciones: ${hint}.`);
    bullets.push('Colocar personas y objetos solo en zonas libres de la foto (pasto, terraza, camino, banca), nunca delante de puertas o ventanas; sin texto ni logotipos dentro de la imagen.');

    return 'INDICACIONES DE ESCENA DE ESTE POST (tienen prioridad sobre "conservar la foto" solo en lo que se declara aquí):\n'
      + bullets.map(b => `- ${b}`).join('\n')
      + '\nTodo lo demás de la foto permanece idéntico.';
  }

  async buildCampinaSceneDirective({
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
  }) {
    if (!theme || typeof theme !== 'string' || !theme.trim()) {
      throw new Error('El campo theme es requerido');
    }

    const inlineData = await this.loadUploadImageInline(imageUrl);

    let planInfo = '';
    if (planContext && typeof planContext === 'object') {
      const parts = [];
      if (planContext.angle) parts.push(`Ángulo: "${planContext.angle}"`);
      if (planContext.hook) parts.push(`Gancho: "${planContext.hook}"`);
      if (planContext.why) parts.push(`Razón estratégica: "${planContext.why}"`);
      if (planContext.campaign_title) parts.push(`Campaña: "${planContext.campaign_title}"`);
      if (parts.length > 0) planInfo = `\nCONTEXTO EDITORIAL DEL PLAN:\n- ${parts.join('\n- ')}`;
    }

    let briefInfo = '';
    if (brief && typeof brief === 'object') {
      const bParts = [];
      if (brief.temaTrabajado) bParts.push(`Tema trabajado: "${brief.temaTrabajado}"`);
      if (!scenePeople && brief.publico) bParts.push(`Público objetivo: "${brief.publico}"`);
      if (brief.espacioRecomendado) bParts.push(`Espacio recomendado: "${brief.espacioRecomendado}"`);
      if (!scenePeople && !sceneAction && brief.notasPersonas) bParts.push(`Indicaciones de personas: "${brief.notasPersonas}"`);
      if (bParts.length > 0) briefInfo = `\nCONTEXTO DEL BRIEF:\n- ${bParts.join('\n- ')}`;
    }

    const captionInfo = caption ? `\nCOPY/CAPTION:\n"""${caption}"""` : '';

    const userDirectives = [];
    if (sceneSituation && typeof sceneSituation === 'string' && sceneSituation.trim()) {
      userDirectives.push(`SITUACIÓN Y MOMENTO DEL DÍA (OBLIGATORIO): "${sceneSituation.trim()}" -> La iluminación, cielo y atmósfera de la escena deben corresponder a este momento. Si dice 'atardecer', la luz DEBE ser cálida y dorada de puesta de sol con sombras suaves de crepúsculo. PROHIBIDO mantener o forzar luz de mediodía si se pide atardecer o noche.`);
    }
    if (scenePeople && typeof scenePeople === 'string' && scenePeople.trim()) {
      userDirectives.push(`CANTIDAD Y TIPO DE PERSONAS (OBLIGATORIO): "${scenePeople.trim()}" -> Debes incorporar exactamente este grupo de personas en la escena. Si dice 'una familia grande', describe a una familia numerosa (de 4 a 7 personas: adultos, jóvenes y niños) reunida en el espacio. ESTÁ TERMINANTEMENTE PROHIBIDO reducir la escena a una pareja o a 2 personas cuando el usuario pidió una familia grande o un grupo numeroso. Si dice 'sin personas', no coloques a nadie.`);
    }
    if (sceneAction && typeof sceneAction === 'string' && sceneAction.trim()) {
      userDirectives.push(`CELEBRACIÓN O ACCIÓN EN CURSO (OBLIGATORIO): "${sceneAction.trim()}" -> La escena debe reflejar activamente esta acción. Si es una comida, almuerzo, cena o celebración en el quincho o terraza, la mesa debe tener elementos de esa comida (fuentes para compartir, platos, copas o vasos para brindar, comida dispuesta con naturalidad y calidez). ESTÁ PROHIBIDO decir 'no añadir copas, botellas ni comida' cuando el usuario pidió celebrar una comida o brindis.`);
    }
    if (sceneHint && typeof sceneHint === 'string' && sceneHint.trim()) {
      userDirectives.push(`OTRAS INDICACIONES: "${sceneHint.trim()}"`);
    }

    const userHintInfo = userDirectives.length > 0
      ? `\nINDICACIONES DIRECTAS DEL USUARIO PARA LA ESCENA (TIENEN MÁXIMA PRIORIDAD ABSOLUTA - DEBES ACATARLAS EXACTAMENTE Y ANULAN CUALQUIER RESTRICCIÓN PREVIA DEL BRIEF O DE LA FOTO):\n- ${userDirectives.join('\n- ')}\n`
      : '';

    const photoRule = inlineData
      ? '\nLA FOTO ADJUNTA MANDA: es el fondo real que el dueño usará. Si el espacio recomendado, el brief o el plan sugieren un espacio o elementos que NO aparecen en la foto, ignóralos y adapta la escena a lo que la foto realmente muestra. Solo coloca personas y objetos en zonas que existan y estén libres en la foto (suelo, pasto, terraza, camino, banca); nunca delante de puertas, ventanas o elementos clave, ni donde no hay espacio físico.\n'
      : '';

    const prompt = `Actúa como un Director de Arte y Fotógrafo Publicitario Senior para "Cabañas La Campiña" (Algarrobo, Chile).
Tu misión es deducir las indicaciones de escena precisas para la imagen de un post publicitario, mediante razonamiento por pasos.${photoRule}

DATOS DEL POST:
- Tema o enfoque: "${theme}"
- Ocasión / Fecha próxima: "${targetDate || 'Fin de semana normal'}"${userHintInfo}${planInfo}${briefInfo}${captionInfo}

RAZONAMIENTO POR PASOS OBLIGATORIO:
Debes resolver y reportar en el array "reasoning" (un string explicativo por cada paso del 1 al 5):
(1) IDENTIFICAR el espacio: La pista del usuario (${userDirectives.length > 0 ? userDirectives.join('; ') : 'ninguna'}) manda; si no hay, dedúcelo de la foto o contexto (pastizal/áreas verdes, cabaña, suite, quincho, sendero de pinos, terraza, piscina, otro) -> spaceType.
(2) DEDUCIR el enfoque/público de la publicación desde tema, ocasión, planContext (angle, hook, why, campaña) y caption (familia, pareja, amigos, descanso solo, celebración) -> audienceFocus.
(3) ELEGIR elementos humanos y de ambiente coherentes con (1) y (2): Si el usuario especificó cantidad de gente, situación o acción (${userDirectives.length > 0 ? userDirectives.join('; ') : 'ninguna'}), DEBES acatarlas estrictamente sin excepciones (ej: si indica 'una familia grande chilena', describe una familia amplia de 4 a 7 personas —adultos, jóvenes, niños— sentados o reunidos en torno a la mesa o bancos; si indica 'una pareja', exactamente 2 personas; si indica 'sin personas', no coloques a nadie). En lo demás, usa solo hechos reales del recinto: cabañas de 2 a 8 personas, suites para parejas (sin mascotas), quinchos privados o comunitarios, jardines y senderos temáticos, juegos infantiles en áreas verdes, silencio nocturno apacible desde las 21:00 hrs, piscinas solo dic–Semana Santa. PROHIBIDO terminantemente tinajas, jacuzzis, hot tubs y cualquier construcción que no esté en la foto.
(4) FIJAR RESTRICCIONES Y ELEMENTOS: Personas chilenas de rasgos comunes en Chile, sin estereotipos, nunca en primer plano invasivo: de espaldas o de perfil, habitando el espacio de forma creíble (conversando, compartiendo la comida, brindando, jugando), en la cantidad y grupo exacto pedido por el usuario (si es familia grande, toda la familia reunida). Poses naturales y relajadas, sin primeros planos de rostros, sin texto ni logotipos dentro de la imagen. La iluminación debe corresponder exactamente a la situación solicitada por el usuario (si indicó atardecer, luz cálida y dorada de atardecer; si no indicó nada, iluminación natural de la foto). Si el usuario pidió una comida o celebración, se deben detallar los elementos sobre la mesa (platos, fuentes, vasos o copas) de forma cálida y acogedora, quedando PROHIBIDO prohibir comida o copas si la acción es comer o celebrar. La arquitectura y vegetación del fondo se mantienen intactas.
(5) REDACTAR "sceneDirective": Bloque en español, listo para pegar en Gemini, que empieza con:
INDICACIONES DE ESCENA DE ESTE POST (tienen prioridad sobre "conservar la foto" solo en lo que se declara aquí):
seguido de 3 a 6 viñetas concretas (qué personas/acciones/objetos añadir, exactamente en qué zona de la escena, con qué luz, qué NO añadir).
Debe terminar exactamente con la línea:
Todo lo demás de la foto permanece idéntico.

Devuelve ESTRICTAMENTE un JSON con esta estructura:
{
  "photoSummary": "SOLO si hay foto adjunta: 1 a 3 frases con lo que ves (espacio, elementos principales, luz) y las zonas libres donde caben personas (ej: 'Quincho con mesa larga al centro; pasto libre a la izquierda y camino al fondo. Personas: junto a la mesa y en el pasto'). Si no hay foto, cadena vacía.",
  "spaceType": "espacio identificado (ej: quincho, suite, cabaña, sendero de pinos, terraza, pastizal/áreas verdes)",
  "audienceFocus": "enfoque de público (ej: familia, pareja, amigos, descanso solo, celebración)",
  "reasoning": [
    "Paso 1: ...",
    "Paso 2: ...",
    "Paso 3: ...",
    "Paso 4: ...",
    "Paso 5: ..."
  ],
  "sceneDirective": "INDICACIONES DE ESCENA DE ESTE POST (tienen prioridad sobre \"conservar la foto\" solo en lo que se declara aquí):\\n- ...\\n- ...\\n- ...\\nTodo lo demás de la foto permanece idéntico."
}`;

    let parsed = null;

    if (inlineData) {
      const apiKey = this.getApiKey();
      if (!apiKey) {
        throw new Error('No hay clave de Gemini configurada');
      }

      const models = sanitizeGeminiModels(getSetting('ai_model'));
      let lastErr = null;
      // Tope total: con 4 modelos saturados el usuario esperaba hasta 2 min para ver un error.
      const deadline = Date.now() + 70000;

      for (const m of models) {
        const remaining = deadline - Date.now();
        if (remaining < 6000) break;
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
          const res = await axios.post(
            url,
            {
              contents: [{
                parts: [
                  {
                    inline_data: {
                      mime_type: inlineData.mime_type,
                      data: inlineData.data
                    }
                  },
                  { text: prompt }
                ]
              }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.7
              }
            },
            { timeout: Math.min(30000, remaining) }
          );

          const parts = res.data?.candidates?.[0]?.content?.parts || [];
          const textPart = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
          if (textPart) {
            let clean = textPart.trim();
            if (clean.startsWith('```json')) clean = clean.slice(7);
            if (clean.startsWith('```')) clean = clean.slice(3);
            if (clean.endsWith('```')) clean = clean.slice(0, -3);
            clean = clean.trim();
            parsed = JSON.parse(clean);
            noteGeminiSuccess(m);
            break;
          }
        } catch (err) {
          lastErr = err;
          noteGeminiFailure(m, err);
          console.warn(`[buildCampinaSceneDirective] Falló con modelo ${m}:`, err.response?.data?.error?.message || err.message);
        }
      }

      if (!parsed) {
        const failure = geminiFailure(lastErr, models);
        // Gemini caído o sin cuota: si el usuario ya indicó situación/personas/acción, armar la
        // directiva solo con eso (sin mirar la foto) en vez de dejarlo sin nada.
        if (failure.geminiUnavailable) {
          const local = this.buildLocalSceneDirective({ sceneSituation, scenePeople, sceneAction, sceneHint });
          if (local) {
            console.warn('[buildCampinaSceneDirective] Gemini no disponible; se usa directiva local con las indicaciones del usuario.');
            return { spaceType: '', audienceFocus: '', reasoning: [], sceneDirective: local, photoSummary: '', fallback: true, fallbackReason: failure.message };
          }
        }
        throw failure;
      }
    } else {
      try {
        const result = await this.generateJSON({ prompt, temperature: 0.7 });
        parsed = result.data;
      } catch (err) {
        if (!err.geminiUnavailable) throw err;
        const local = this.buildLocalSceneDirective({ sceneSituation, scenePeople, sceneAction, sceneHint });
        if (!local) throw err;
        console.warn('[buildCampinaSceneDirective] Gemini no disponible; se usa directiva local con las indicaciones del usuario.');
        return { spaceType: '', audienceFocus: '', reasoning: [], sceneDirective: local, photoSummary: '', fallback: true, fallbackReason: err.message };
      }
    }

    if (!parsed || typeof parsed.sceneDirective !== 'string' || !parsed.sceneDirective.trim()) {
      throw new Error('La IA no devolvió una directiva de escena válida');
    }

    return {
      spaceType: parsed.spaceType || 'otro',
      audienceFocus: parsed.audienceFocus || 'familia',
      reasoning: Array.isArray(parsed.reasoning) ? parsed.reasoning : [],
      sceneDirective: parsed.sceneDirective.trim(),
      photoSummary: (inlineData && typeof parsed.photoSummary === 'string') ? parsed.photoSummary.trim() : ''
    };
  }

  /**
   * Construye el bloque del post determinista para la imagen (escena + texto exacto)
   */
  buildCampinaPostBlock({ scene, hero = '', subline = '', offer = null, availability = null }) {
    const cleanHero = (hero || '').trim().toUpperCase();
    const cleanSubline = (subline || '').trim();
    const sceneDirective = (scene && typeof scene.sceneDirective === 'string') ? scene.sceneDirective.trim() : '';

    const offerText = offer ? String(offer.text || '').replace(/\s+/g, ' ').trim().slice(0, 60).toUpperCase() : '';
    const offerLine = offer ? `\n- Sello de oferta: "${offerText || 'OFERTA'}"` : '';
    const offerVisual = offer ? `

AGREGADO DE OFERTA (suma esto a todo lo anterior sin quitar nada: mantén las personas, las acciones y la escena indicadas arriba, y respeta "Todo lo demás de la foto permanece idéntico"):
- Integra UN solo sello de oferta, pequeño y elegante, con el texto exacto "${offerText || 'OFERTA'}". Formato: círculo o rectángulo de esquinas suavemente redondeadas, de trazo fino, relleno semitransparente en un tono de la paleta de la marca (o crema/blanco cálido) y texto en la tipografía del afiche, en una sola o dos líneas, con buen interlineado y mucho aire interior.
- Tamaño discreto: aprox. 12 a 16% del ancho de la imagen. Ubicación: en una esquina con un margen generoso, o alineado con el titular, en una zona de la foto despejada y sin personas. Debe leerse bien pero sin competir con el titular.
- Estilo sobrio, premium: sin cintas, sin explosiones ni destellos, sin sombras duras, sin colores neón ni saturados, sin cajas pesadas. Basta una pequeña pieza limpia que se perciba como parte del diseño.
- Las reglas de "sin texto adicional" y "sin números sueltos" no aplican a este sello: su texto y sus cifras deben aparecer exactamente como se indican.` : '';

    const isAvail = Boolean(availability);
    const eyebrowText = isAvail ? String(availability.eyebrow || '').replace(/\s+/g, ' ').trim().slice(0, 80).toUpperCase() : '';
    const badgeText = isAvail ? String(availability.badge || '').replace(/\s+/g, ' ').trim().slice(0, 100).toUpperCase() : '';

    const eyebrowLine = eyebrowText ? `\n- Ocasión / Ceja superior: "${eyebrowText}"` : '';
    const badgeLine = badgeText ? `\n- Cápsula de disponibilidad: "${badgeText}"` : '';

    const availVisual = isAvail ? `

AGREGADO DE DISPONIBILIDAD & TEMPORADA (mantén la escena, la arquitectura y las personas idénticas):
- Estructura editorial en bloque limpio y legible:
  1. Ceja superior (eyebrow) en mayúsculas pequeñas con tracking generoso: "${eyebrowText || 'AÑO NUEVO 2026 • ALGARROBO'}".
  2. Titular hero dominante: "${cleanHero}".
  3. Subtítulo complementario con respiro visual: "${cleanSubline}".
${badgeText ? `  4. Cápsula de disponibilidad sobria: un contenedor tipo píldora o marco rectangular fino de esquinas redondeadas con fondo semitransparente oscuro o crema cálido, con el texto exacto "${badgeText}".` : ''}
  5. Cierre discreto de identidad: "CABAÑAS LA CAMPIÑA • RESERVAS POR WHATSAPP".
- Dirección de arte: Afiche de boutique lodge o viña exclusiva. Sin carteles amarillos de descuento, sin números de teléfono deformados, sin sellos de remate agresivos. Máxima elegancia tipográfica y legibilidad.` : '';

    const baseIdentity = isAvail ? 'CABAÑAS LA CAMPIÑA • RESERVAS POR WHATSAPP' : 'CABAÑAS LA CAMPIÑA • ALGARROBO';

    const bloqueTexto = `TEXTO EXACTO EN LA IMAGEN (cópialo letra por letra, con tildes y ñ, sin cambiar nada):${eyebrowLine}
- Titular: "${cleanHero}"
- Subtítulo: "${cleanSubline}"${badgeLine}
- Identidad discreta: "${baseIdentity}"${offerLine}
No escribas ningún otro texto, número, logo ni marca de agua${(offer || isAvail) ? ' fuera de los indicados arriba' : ''}. Si una palabra queda con error ortográfico o letras deformes, corrígela antes de entregar. Entrega UNA sola imagen 4:5 (1080x1350).${offerVisual}${availVisual}`;

    return [sceneDirective, bloqueTexto].filter(Boolean).join('\n\n');
  }

  /**
   * Une el prompt maestro con el bloque del post
   */
  buildCampinaFullPrompt({ masterImagePrompt, postBlock }) {
    const master = (masterImagePrompt || '').trim();
    const block = (postBlock || '').trim();
    return [master, block].filter(Boolean).join('\n\n');
  }

  /**
   * Extrae la jerarquía de diseño y hooks publicitarios de alto impacto para Agendio.cl
   */
  extractAgendioMarketingHierarchy({ topic = '', pillar = 'dolor_real', targetAudience = 'duenos' }) {
    const t = (topic || '').toLowerCase();

    if (t.includes('doble') || t.includes('overbooking') || t.includes('duplicad')) {
      return {
        hero: '¿OTRA VEZ DOBLE RESERVA?',
        keyword: 'DOBLE RESERVA',
        subline: 'La calma de operar tu alojamiento con calendario en vivo',
        badge: 'AGENDIO.CL · CERO DOBLES RESERVAS',
        callout: 'Calendario en Vivo 24/7'
      };
    }
    if (t.includes('medianoche') || t.includes('dorm') || t.includes('llamada') || t.includes('deshora') || t.includes('whatsapp')) {
      return {
        hero: 'CERO LLAMADAS A MEDIANOCHE',
        keyword: 'A MEDIANOCHE',
        subline: 'Tus pasajeros cotizan y reservan solos en tu link 24/7',
        badge: 'AGENDIO.CL · LINK PÚBLICO 24/7',
        callout: 'Cotización Automática'
      };
    }
    if (t.includes('excel') || t.includes('cuaderno') || t.includes('planilla') || t.includes('papel') || t.includes('enred')) {
      return {
        hero: 'ADIÓS AL EXCEL PERDIDO',
        keyword: 'EXCEL PERDIDO',
        subline: 'Centraliza reservas, pagos y huéspedes en un solo panel',
        badge: 'AGENDIO.CL · UN SOLO PANEL',
        callout: 'Todo en un Solo Lugar'
      };
    }
    if (t.includes('aseo') || t.includes('recep') || t.includes('turno') || t.includes('equipo') || t.includes('check-in') || t.includes('checkout')) {
      return {
        hero: 'RECEPCIÓN Y ASEO ALINEADOS',
        keyword: 'ALINEADOS',
        subline: 'Coordinación impecable entre turnos sin planillas de papel',
        badge: 'AGENDIO.CL · EQUIPO Y OPERACIONES',
        callout: 'Roles Claros en Celular'
      };
    }
    if (t.includes('bio') || t.includes('link') || t.includes('instagram') || t.includes('web')) {
      return {
        hero: 'TU LINK EN BIO 24/7',
        keyword: 'LINK EN BIO',
        subline: 'Tus pasajeros reservan directo desde Instagram sin intermediarios',
        badge: 'AGENDIO.CL · RESERVAS DIRECTAS',
        callout: 'Cero Comisiones'
      };
    }
    if (t.includes('temporada') || t.includes('verano') || t.includes('invierno') || t.includes('feriado') || t.includes('fiesta')) {
      return {
        hero: 'PREPARA TU TEMPORADA ALTA',
        keyword: 'TEMPORADA ALTA',
        subline: 'Asegura máxima ocupación y tarifas sin estrés operativo',
        badge: 'AGENDIO.CL · TURISMO CHILE',
        callout: 'Tarifas y Fechas en Vivo'
      };
    }

    const byPillar = {
      dolor_real: {
        hero: 'NUNCA MÁS PIERDAS UNA RESERVA',
        keyword: 'NUNCA MÁS',
        subline: 'La calma de operar con calendario en vivo y reservas directas',
        badge: 'AGENDIO.CL · OPERA EN CALMA',
        callout: 'Sin Dobles Reservas'
      },
      funcionalidad: {
        hero: 'CALENDARIO EN VIVO SIEMPRE',
        keyword: 'EN VIVO',
        subline: 'Disponibilidad sincronizada y reservas automáticas 24/7',
        badge: 'AGENDIO.CL · LINK PÚBLICO',
        callout: 'Cotizador en Celular'
      },
      para_quien: targetAudience === 'equipo' ? {
        hero: 'OPERACIÓN CON EQUIPO EN CALMA',
        keyword: 'EQUIPO EN CALMA',
        subline: 'Aseo, recepción y administración alineados en tiempo real',
        badge: 'AGENDIO.CL · MULTI-USUARIO',
        callout: 'Roles y Turnos Claros'
      } : {
        hero: 'LA CALMA DE OPERAR BIEN',
        keyword: 'OPERAR BIEN',
        subline: 'Diseñado para dueños de cabañas y hostales que valoran su tiempo',
        badge: 'AGENDIO.CL · CABAÑAS CHILE',
        callout: 'Fácil desde tu Celular'
      },
      prueba_social: {
        hero: 'ORDEN Y PAZ MENTAL',
        keyword: 'PAZ MENTAL',
        subline: 'Cabañas en todo Chile operando sin planillas enredadas',
        badge: 'AGENDIO.CL · CASOS REALES',
        callout: '100% Tranquilidad'
      },
      faq: {
        hero: 'FÁCIL DESDE TU CELULAR',
        keyword: 'TU CELULAR',
        subline: 'Sin instalaciones complejas: listo para operar en minutos',
        badge: 'AGENDIO.CL · FÁCIL Y DIRECTO',
        callout: 'Listo en Minutos'
      },
      educativo: {
        hero: 'MÁS RESERVAS DIRECTAS',
        keyword: 'DIRECTAS',
        subline: 'Tips de gestión y hospitalidad para dueños de alojamientos',
        badge: 'AGENDIO.CL · HOSPITALIDAD',
        callout: 'Claves de Gestión'
      }
    };

    return byPillar[pillar] || byPillar.dolor_real;
  }

  /**
   * Análisis inteligente con Gemini para formular hooks y dirección de arte a medida
   */
  async analyzeAgendioMarketingDesign({ topic, pillar = 'dolor_real', targetAudience = 'duenos', apiKey, bypassCache = false }) {
    if (!apiKey) return null;
    const cacheKey = aiCacheService.generateKey('agendio_hierarchy', { topic, pillar, targetAudience });
    if (!bypassCache) {
      const cached = aiCacheService.get(cacheKey);
      if (cached.hit) {
        return cached.data;
      }
    }

    try {
      const prompt = `Actúa como un Diseñador Gráfico Publicitario y Director de Arte Senior especializado en marketing y cartelería comercial para plataformas de hospitalidad y cabañas turísticas en Chile ("Agendio.cl").

El usuario solicita un afiche publicitario comercial para Instagram (1080x1350 px, vertical 4:5):
- Tema o Guía: "${topic}"
- Pilar de Contenido: "${pillar}"
- Audiencia: "${targetAudience}"

Formula la jerarquía de diseño publicitario de autor más contundente, visual y persuasiva para este afiche:
1. "heroHeadline": Titular Hero de alto impacto (EXACTAMENTE DE 2 A 4 PALABRAS EN MAYÚSCULAS) con ritmo publicitario (ej: "¿OTRA VEZ DOBLE RESERVA?", "NUNCA MÁS PIERDAS RESERVAS", "LA CALMA DE OPERAR BIEN", "TU LINK EN BIO 24/7", "CERO LLAMADAS A MEDIANOCHE", "RECEPCIÓN Y ASEO ALINEADOS", "ADIÓS AL EXCEL PERDIDO"). PROHIBIDO oraciones largas.
2. "keyword": La palabra o frase clave exacta del titular hero que irá destacada en color Dorado Ámbar (#D99A2B).
3. "sublineHeadline": Subtítulo editorial o frase llamativa (1 sola línea corta, máximo 6 a 8 palabras) en estilo sans-serif contemporáneo.
4. "badgeText": Pastilla o badge superior institucional (ej: "AGENDIO.CL · CERO DOBLES RESERVAS", "AGENDIO.CL · LINK PÚBLICO 24/7", "AGENDIO.CL · GESTIÓN INTEGRAL").
5. "calloutText": Frase de acción corta o micro-botón en pastilla dorada (ej: "Calendario en Vivo 24/7", "Cotización Automática", "Sin Comisiones").

Entrega tu respuesta EXCLUSIVAMENTE en JSON válido con esta estructura:
{
  "heroHeadline": "TITULAR HERO EN MAYÚSCULAS",
  "keyword": "PALABRA CLAVE",
  "sublineHeadline": "Subtítulo editorial corto",
  "badgeText": "AGENDIO.CL · TAG",
  "calloutText": "Llamado corto"
}`;

      const configuredModel = getSetting('ai_model') || DEFAULT_GEMINI_MODEL;
      const uniqueModels = sanitizeGeminiModels(configuredModel);

      for (const model of uniqueModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const response = await axios.post(url, {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 512,
              responseMimeType: 'application/json'
            }
          }, { timeout: 8000 });

          const text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            const parsed = JSON.parse(text);
            if (parsed.heroHeadline && parsed.sublineHeadline) {
              const result = {
                hero: parsed.heroHeadline.toUpperCase().trim(),
                keyword: (parsed.keyword || '').toUpperCase().trim(),
                subline: parsed.sublineHeadline.trim(),
                badge: (parsed.badgeText || 'AGENDIO.CL · GESTIÓN INTEGRAL').toUpperCase().trim(),
                callout: parsed.calloutText || 'Calendario en Vivo'
              };
              aiCacheService.set(cacheKey, result, 86400, 'gemini', model);
              return result;
            }
          }
        } catch (_) {
          // continuar con siguiente modelo
        }
      }
    } catch (err) {
      console.warn('[Agendio] Error en analyzeAgendioMarketingDesign:', err.message);
    }
    return null;
  }

  /**
   * Generador de Prompt Maestro para Gemini (Diseñador Gráfico Publicitario Senior 4:5)
   */
  buildAgendioImagePrompt({
    topic,
    format = 'feed',
    pillar = 'dolor_real',
    targetAudience = 'duenos',
    baseImageUrl = '',
    heroHeadline = '',
    keyword = '',
    sublineHeadline = '',
    badgeText = '',
    calloutText = ''
  }) {
    const isReel = format === 'reel';
    const isStory = format === 'story';
    const aspect = (isReel || isStory) ? '9:16 vertical (1080x1920px)' : '4:5 vertical (1080x1350px)';

    const defaultHierarchy = this.extractAgendioMarketingHierarchy({ topic, pillar, targetAudience });
    const finalHero = (heroHeadline || defaultHierarchy.hero).toUpperCase().trim();
    const finalKeyword = (keyword || defaultHierarchy.keyword || finalHero.split(' ').slice(-1)[0] || 'RESERVAS').toUpperCase().trim();
    const finalSubline = (sublineHeadline || defaultHierarchy.subline).trim();
    const finalBadge = (badgeText || defaultHierarchy.badge).toUpperCase().trim();
    const finalCallout = calloutText || defaultHierarchy.callout;

    let scenicDirective = '';
    if (baseImageUrl) {
      scenicDirective = `- BASE ESCÉNICA FOTOGRÁFICA REAL:
  * Utiliza la fotografía de fondo adjunta (cabaña, bosque o entorno de hospitalidad) como base real de la escena, manteniendo su arquitectura nativa intacta.
  * Aplica un etalonaje cinematográfico sutil con iluminación crepuscular o luz cálida de atardecer, integrando la paleta de Verde Noche (#0B1B12) y resplandor Dorado Ámbar (#D99A2B).
  * Monta el lockup publicitario y titular sobre esta escena con alto contraste y legibilidad cristalina.`;
    } else {
      scenicDirective = `- PUESTA EN ESCENA FOTOGRÁFICA Y ARQUITECTÓNICA:
  * Fotografía arquitectónica y comercial de alta gama: Hermosa cabaña de madera nativa chilena (roble, ciprés y piedra volcánica) rodeada de un frondoso bosque nativo chileno en iluminación "golden hour" de atardecer o noche serena templada.
  * Iluminación: Cálida y acogedora, con resplandor dorado ámbar (#D99A2B, #EEBE6C) emanando a través de ventanales vidriados de la cabaña, transmitiendo refugio, serenidad y hospitalidad de alto estándar.
  * Vegetación y entorno en tonos verdes profundos (#0B1B12, #142B1E), contrastando con la luz interior dorada.`;
    }

    return `Actúa como un Diseñador Gráfico Publicitario y Director de Arte Senior especializado en marketing visual para marcas de hospitalidad, alojamientos turísticos y plataformas de software de alto impacto (estilo Linear, Stripe, Airbnb Host, Kinfolk).

OBJETIVO: Crear un AFICHE PUBLICITARIO COMERCIAL ${aspect} para redes sociales (Instagram Feed 4:5) de la plataforma "Agendio.cl", siguiendo estrictamente su identidad visual oficial y jerarquía de diseño publicitario de autor.

1. JERARQUÍA TIPOGRÁFICA Y HOOKS DE TEXTO VISUAL (OBLIGATORIO RENDERIZAR EN LA IMAGEN):
El afiche DEBE incluir diseño tipográfico publicitario nítido, legible y profesional:
- BADGE DE MARCA / EYEBROW SUPERIOR: "${finalBadge}"
  * Pastilla pequeña con micro-borde dorado fino (#D99A2B) y fondo verde noche (#0B1B12), tipografía sans-serif "Outfit" bold en mayúsculas doradas (#EEBE6C).
- TITULAR HERO PRINCIPAL (H1): "${finalHero}"
  * Tipografía: "Spectral" (Google Fonts), serif editorial sobria, peso 700 bold, letras grandes, elegantes y de alto impacto publicitario.
  * Estilo cromático: Texto en blanco marfil / crema cálido (#FBF7F0), con la palabra/frase clave "${finalKeyword}" destacada con brillo cálido en dorado ámbar (#D99A2B).
  * Ubicación: Tercio superior o tercio central de la composición, montado con contraste perfecto e impecable legibilidad.
- SUBTÍTULO EDITORIAL / FRASE LLAMATIVA (H2): "${finalSubline}"
  * Tipografía: "Outfit" (Google Fonts), sans-serif geométrica moderna y limpia, peso 500 medium, tamaño medio equilibrado.
  * Color: Crema suave (#FBF7F0) o verde claro sutil (#C9DCC9).
  * Ubicación: Justo debajo del titular principal.

2. PALETA CROMÁTICA OFICIAL DE AGENDIO.CL:
- Fondo predominante y sombras: Verde noche profundo (#0B1B12) y verde bosque oscuro (#142B1E).
- Acentos luminosos y llamadas a la acción: Dorado ámbar (#D99A2B, #EEBE6C).
- Textos principales y titulares: Blanco marfil (#FBF7F0 / #FFFFFF).
- Elementos de orden y disponibilidad: Verde esmeralda (#34D399) y rojo coral (#F87171).

3. COMPOSICIÓN ESCÉNICA Y ARTE COMERCIAL:
${scenicDirective}
- Integración publicitaria: La composición no es una simple foto vacía; combina una fotografía arquitectónica cálida y aspiracional con una tarjeta publicitaria o lockup gráfico contemporáneo ("Glassmorphism Dark" en verde noche con borde sutil dorado), donde el titular "${finalHero}" y el subtítulo "${finalSubline}" tienen protagonismo absoluto.
- Detalle visual sutil de software: Incluye en la escena una tarjeta o pantalla limpia con un micro-mockup del calendario de Agendio en perspectiva elegante, con fechas disponibles marcadas en esmeralda (#34D399) y ocupadas en coral (#F87171), o un botón de llamado a la acción con pastilla dorada (#D99A2B) que dice "${finalCallout}" o "Cotizar 24/7".

4. REGLAS ESTRICTAS DE CALIDAD PUBLICITARIA:
- TODO TEXTO en español con acentos y ortografía impecable.
- CERO texto de relleno ("Lorem ipsum"), CERO garabatos o letras deformes.
- Renderizar exactamente los textos entrecomillados ("${finalHero}", "${finalSubline}", "${finalBadge}").
- Acabado publicitario de revista premium, iluminación cinematográfica, 8k de nitidez, diseño digno de una agencia de marketing top tier.`.trim();
  }

  /**
   * Generador Especializado de Contenido para Agendio.cl:
   * Copy para redes + Prompt para Gemini + Desglose estructurado (Carrusel o Reel)
   */
  async generateAgendioContent({
    topic,
    format = 'feed',
    targetAudience = 'duenos',
    pillar = 'dolor_real',
    extraNotes = '',
    baseImageUrl = '',
    bypassCache = false
  }) {
    const apiKey = this.getApiKey();
    const isCarousel = format === 'carousel';
    const isReel = format === 'reel';

    const pillarDescriptions = {
      dolor_real: 'Pilar 1: Dolor real (La doble reserva, la llamada perdida a medianoche, la planilla de Excel perdida, el cobro que se olvida cobrar).',
      funcionalidad: 'Pilar 2: Funcionalidad resuelta (Calendario en vivo, link público de cotización directa 24/7, confirmación por WhatsApp en 1 solo panel).',
      para_quien: 'Pilar 3: Para quién es (Dueños solos/familiares vs Operaciones con equipo, recepcionistas y aseo).',
      prueba_social: 'Pilar 4: Prueba social y testimonios (Tranquilidad operativa y control del anfitrión).',
      faq: 'Pilar 5: FAQ y objeciones resueltas (Facilidad de uso, operación desde el celular, pagos).',
      educativo: 'Pilar 6: Educativo del nicho (Preparación de temporada alta, tips de hospitalidad y turismo chileno).'
    };

    const audiencePrompt = targetAudience === 'equipo'
      ? 'Público: Alojamientos con equipo operativo (recepción, aseo, múltiples unidades). Tono: Estructurado, profesional, centrado en coordinación y turnos sin roces.'
      : 'Público: Dueños de cabañas y hostales (operan solos o con su familia). Tono: Cercano, chileno, empático, sin tecnicismos, enfocado en recuperar tiempo y evitar el caos manual.';

    const agendioProfile = this.getBusinessProfile('Agendio', '');
    const contactBlock = brandProfileService.buildContactBlock(brandProfileService.getProfile('Agendio') || agendioProfile);
    const agendioRecentCaptions = contentMemoryService.getRecentCaptions({ accountName: 'Agendio', limit: 15 });
    const agendioHashtagLine = agendioProfile.hashtagBank ? contentMemoryService.pickHashtags(agendioProfile, agendioRecentCaptions).join(' ') : '';

    const systemPrompt = `
Eres el redactor y estratega oficial de redes sociales de Agendio (www.agendio.cl), la plataforma de gestión integral para cabañas, hostales y alojamientos turísticos en Chile.

IDENTIDAD Y VOZ DE MARCA:
- Tagline principal: "Nunca más pierdas una reserva."
- Tagline de cierre: "La calma de operar bien."
- Propuesta de valor: Agendio vende el fin de dolores operativos concretos (doble reserva, llamadas perdidas, planillas enredadas, cobros olvidados), NO funciones frías de software.
- Tono: Cercano, chileno, directo, empático y profesional, sin tecnicismos ni palabras rimbombantes.
- Frase de referencia real del sitio: "Operar un alojamiento no debería ser perseguir problemas."

${audiencePrompt}
${pillarDescriptions[pillar] || pillarDescriptions.dolor_real}
${extraNotes ? `Notas adicionales del usuario: "${extraNotes}"` : ''}

REGLAS DE COPY OBLIGATORIAS:
1. HOOK (Línea 1): MÁXIMO 120 caracteres antes del primer salto de línea. Debe atrapar antes del corte "... más" de Instagram atacando el dolor o la oportunidad en una frase corta.
2. CUERPO: 1 o 2 frases breves y contundentes ampliando el dolor o la solución ("todo eso cabe en un solo panel").
3. CTA: Variante clara como "Cotiza tu plan en agendio.cl o escríbenos por WhatsApp para ordenar tu temporada".
4. HASHTAGS (poner al final, exactamente estos): ${agendioHashtagLine}
5. PROHIBIDO: CERO guiones largos ("—" o "--"), CERO palabras cliché de bot ("sumérgete", "revolucionario", "en el vertiginoso mundo"), CERO hashtags de creadores (#viral, #fyp), CERO lenguaje de e-commerce ("oferta imperdible", "compra ya").
6. FORMATO: texto plano para Instagram/Facebook. PROHIBIDO usar markdown (asteriscos, almohadillas de título, guiones de lista); usa saltos de línea y, si hace falta, viñetas con emoji.
${contactBlock ? `\n${contactBlock}\n` : ''}

${isCarousel ? `
COMO EL FORMATO ES CARRUSEL:
Genera un desglose slide a slide para 5 diapositivas con esta estructura exacta:
--- SLIDES ---
Slide 1 | [Titular corto Spectral] | [Texto Outfit] | [Idea visual fotográfica]
Slide 2 | [Titular corto Spectral] | [Texto Outfit] | [Idea visual fotográfica]
Slide 3 | [Titular corto Spectral] | [Texto Outfit] | [Idea visual fotográfica]
Slide 4 | [Titular corto Spectral] | [Texto Outfit] | [Idea visual fotográfica]
Slide 5 | [Titular corto Spectral] | [Texto Outfit] | [Idea visual fotográfica]
--- FIN SLIDES ---
` : ''}

${isReel ? `
COMO EL FORMATO ES REEL:
Genera una estructura de guión dinámico de 30 a 35 segundos:
- 0 a 3s (Gancho visual y texto en pantalla)
- 4 a 15s (El problema real del anfitrión chileno con reservas manuales)
- 16 a 28s (Solución en vivo en Agendio en pantalla o celular)
- 29 a 35s (Llamado a la acción con link en bio)
` : ''}

${(() => { try { const b = campaignService.buildCampaignBlock(campaignService.getActive({ accountName: 'Agendio' })); return b ? b + '\n\n' : ''; } catch (_) { return ''; } })()}${contentMemoryService.buildExamplesBlock(contentMemoryService.getTopExamples({ accountName: 'Agendio', limit: 3 }))}

${contentMemoryService.buildMemoryBlock(contentMemoryService.getRecentCaptions({ accountName: 'Agendio', limit: 15 }))}

Entrega el texto final listo para publicar.
`;

    // PIPELINE CONCURRENTE: Lanzar análisis de jerarquía de marketing y copywriting en paralelo
    const hierarchyPromise = apiKey
      ? this.analyzeAgendioMarketingDesign({ topic, pillar, targetAudience, apiKey, bypassCache })
      : Promise.resolve(null);

    const copyPromise = apiKey
      ? this.generateWithGemini({
          topic: `Publicación sobre "${topic || 'Gestión de reservas de cabañas'}" para Agendio.cl`,
          tone: 'cercano, chileno y empático',
          goal: 'conversión y consultas de cotización',
          platform: 'both',
          brandName: 'Agendio',
          customInstructions: systemPrompt,
          apiKey,
          bypassCache
        })
      : Promise.resolve(null);

    const [hierarchyResult, copyResult] = await Promise.allSettled([hierarchyPromise, copyPromise]);

    let marketingHierarchy = hierarchyResult.status === 'fulfilled' && hierarchyResult.value ? hierarchyResult.value : null;
    if (!marketingHierarchy) {
      marketingHierarchy = this.extractAgendioMarketingHierarchy({ topic, pillar, targetAudience });
    }

    // Generar prompt maestro para Gemini con estricta dirección de arte publicitaria (< 1ms sincrónico)
    const masterImagePrompt = this.buildAgendioImagePrompt({
      topic,
      format,
      pillar,
      targetAudience,
      baseImageUrl,
      heroHeadline: marketingHierarchy.hero,
      keyword: marketingHierarchy.keyword,
      sublineHeadline: marketingHierarchy.subline,
      badgeText: marketingHierarchy.badge,
      calloutText: marketingHierarchy.callout
    });

    let generatedText = '';
    let carouselSlides = [];
    let reelScript = null;

    if (copyResult.status === 'fulfilled' && copyResult.value?.fullPost) {
      generatedText = copyResult.value.fullPost;
    } else {
      if (copyResult.status === 'rejected') {
        console.warn('Fallo llamada a Gemini en generateAgendioContent, usando fallback inteligente:', copyResult.reason?.message);
      }
      generatedText = this.getAgendioFallbackCopy({ topic, pillar, targetAudience });
    }

    if (isCarousel) {
      carouselSlides = this.parseAgendioCarouselSlides(generatedText, topic);
    }

    if (isReel) {
      reelScript = this.parseAgendioReelScript(generatedText, topic);
    }

    const cleanPost = this.cleanCaptionAI(
      generatedText.replace(/--- SLIDES ---[\s\S]*?--- FIN SLIDES ---/gi, '').trim()
    );

    const cleanPhotoPart = masterImagePrompt.includes('[2.')
      ? masterImagePrompt.split('[2.')[0].replace('[1. FOTOGRAFÍA COMERCIAL LIMPIA PARA GEMINI (SIN TEXTO NI LOGOS)]', '').trim()
      : masterImagePrompt;

    const designGuidePart = masterImagePrompt.includes('[2.')
      ? ('[2.' + masterImagePrompt.split('[2.')[1]).trim()
      : '';

    return {
      success: true,
      topic,
      format,
      pillar,
      targetAudience,
      copy: cleanPost,
      masterImagePrompt,
      heroHeadline: marketingHierarchy.hero,
      keyword: marketingHierarchy.keyword,
      sublineHeadline: marketingHierarchy.subline,
      badgeText: marketingHierarchy.badge,
      calloutText: marketingHierarchy.callout,
      cleanPhotoPrompt: masterImagePrompt,
      designGuide: '',
      carouselSlides,
      reelScript,
      tokens: {
        colors: {
          bgDark: '#0B1B12',
          bgHeader: '#142B1E',
          bgLight: '#FBF7F0',
          accentCta: '#D99A2B',
          accentHover: '#E5A63F',
          accentEyebrow: '#EEBE6C',
          textDark: '#FFFFFF',
          textMuted: '#C9DCC9',
          successGreen: '#34D399',
          alertRed: '#F87171'
        },
        fonts: {
          heading: 'Spectral (700 bold / 600 semibold)',
          body: 'Outfit (400 normal / 500 medium)',
          cta: 'Outfit (700 bold)'
        },
        borderRadius: '2px (rounded-xs / 0.125rem)'
      }
    };
  }

  /**
   * Fallback inteligente de alta fidelidad para Agendio
   */
  getAgendioFallbackCopy({ topic, pillar, targetAudience }) {
    if (pillar === 'funcionalidad') {
      return `¿Cuántas reservas se te han escapado por no responder WhatsApp a tiempo?..\n\nCon Agendio tus pasajeros cotizan y reservan solos en tu link público 24/7. Las fechas se bloquean en vivo y la confirmación llega automática.\n\nSin dobles reservas ni clientes esperando respuesta.. la calma de operar bien.\n\n📲 Escríbenos por WhatsApp o cotiza tu plan en agendio.cl\n\n#gestiondealojamientos #turismochile #cabañaschile #hostalchile #alojamientoturistico #turismorural #airbnbchile #bookingchile #emprendimientoturistico #cabañas #hospedaje`;
    }

    if (targetAudience === 'equipo') {
      return `Coordinar aseo, recepción y check-ins no debería ser un dolor de cabeza diario..\n\nEn Agendio cada miembro de tu equipo tiene su rol claro: aseo sabe qué cabaña está lista y recepción ve en tiempo real qué pasajeros ingresan.\n\nMenos roces internos y una operación impecable para tus huéspedes..\n\n📲 Solicita tu cotización en agendio.cl o conversemos por WhatsApp.\n\n#gestiondealojamientos #turismochile #cabañaschile #hostalchile #alojamientoturistico #turismorural #airbnbchile #bookingchile #emprendimientoturistico #cabañas #hospedaje`;
    }

    return `¿Te ha pasado que te entra una reserva mientras dormías y la cabaña ya estaba ocupada?..\n\nCada vez que la información vive en un cuaderno, WhatsApp y Excel a la vez, el riesgo de una doble reserva lo pagas tú con estrés y clientes molestos.\n\nCon Agendio centralizas reservas, huéspedes, finanzas y aseo en un solo panel intuitivo..\n\n📲 Escríbenos por WhatsApp o cotiza tu plan en agendio.cl y recupera la calma de operar bien.\n\n#gestiondealojamientos #turismochile #cabañaschile #hostalchile #alojamientoturistico #turismorural #airbnbchile #bookingchile #emprendimientoturistico #cabañas #hospedaje`;
  }

  /**
   * Parsea diapositivas de carrusel para Agendio
   */
  parseAgendioCarouselSlides(text, topic) {
    const slides = [];
    const blockMatch = text.match(/--- SLIDES ---([\s\S]*?)--- FIN SLIDES ---/i);
    if (blockMatch) {
      const lines = blockMatch[1].split('\n').map(l => l.trim()).filter(Boolean);
      lines.forEach((line, idx) => {
        const parts = line.split('|').map(p => p.trim());
        if (parts.length >= 3) {
          slides.push({
            slideNumber: idx + 1,
            headline: parts[1] || `Paso ${idx + 1}`,
            subtext: parts[2] || '',
            visualIdea: parts[3] || 'Cabaña de madera nativa con paleta Agendio #0B1B12 y #D99A2B'
          });
        }
      });
    }

    if (slides.length >= 3) return slides;

    // Fallback estructurado de 5 slides
    return [
      {
        slideNumber: 1,
        headline: '¿Por qué sigues persiguiendo problemas en tu alojamiento?',
        subtext: 'El estrés de gestionar reservas a mano no es parte del trabajo.',
        visualIdea: 'Cabaña de madera cálida al anochecer con tenue luz ámbar #D99A2B y fondo verde noche #0B1B12.'
      },
      {
        slideNumber: 2,
        headline: 'El caos invisible de cada temporada',
        subtext: 'Un cuaderno en recepción, 4 chats de WhatsApp y un Excel que nadie actualizó.',
        visualIdea: 'Detalle de libreta de reservas y celular recibiendo mensajes a deshora.'
      },
      {
        slideNumber: 3,
        headline: 'El costo real: dobles reservas y llamadas perdidas',
        subtext: 'Una llamada a medianoche sin responder significa un pasajero que reservó al lado.',
        visualIdea: 'Plano cinematográfico de cabaña vacía con iluminación suave.'
      },
      {
        slideNumber: 4,
        headline: 'Todo eso cabe en un solo panel',
        subtext: 'Disponibilidad en vivo 24/7, cotización directa y confirmación automática por WhatsApp.',
        visualIdea: 'Mockup limpio de Agendio (reserva.agendio.cl) con días libres en esmeralda #34D399.'
      },
      {
        slideNumber: 5,
        headline: 'La calma de operar bien',
        subtext: 'Automatiza tu temporada hoy. Cotiza tu plan en agendio.cl o escríbenos por WhatsApp.',
        visualIdea: 'Paisaje amplio de bosque nativo chileno con cabaña iluminada y logo Agendio.'
      }
    ];
  }

  /**
   * Parsea guión de Reel para Agendio
   */
  parseAgendioReelScript(text, topic) {
    return {
      hook: '0 a 3s: "¿Te ha pasado que te entra una reserva mientras dormías y la cabaña ya estaba ocupada?" (Texto en Spectral bold, corte rápido a pantalla de celular).',
      agitation: '4 a 15s: Muestra la libreta con tachones, 3 chats de WhatsApp abiertos y la planilla de Excel desactualizada: "El desorden te cuesta tiempo, estrés y pasajeros perdidos".',
      solution: '16 a 28s: Transición fluida a la pantalla de Agendio en celular: "Con Agendio tus clientes cotizan y reservan solos en tu link 24/7. Las fechas se bloquean en vivo y tú operas tranquilo".',
      cta: '29 a 35s: "Cotiza tu plan en agendio.cl o escríbenos por WhatsApp y ten tu sistema listo en minutos".',
      visualStyle: 'Tomas limpias de cabañas en el sur de Chile, iluminación ámbar cálida (#D99A2B) y verde bosque (#0B1B12).'
    };
  }

  /**
   * Sugerencias Proactivas Semanales (Miércoles & Sábados)
   * 100% adaptadas a la realidad de cada negocio
   */
  getProactiveSuggestions(brandName = '') {
    const lower = (brandName || '').toLowerCase();
    const isCampina = lower.includes('campiña') || lower.includes('cabaña');
    const isKmarket = lower.includes('kmarket');
    const isTestAccount = lower.includes('prueba') || lower.includes('test') || lower.includes('yarur');
    const isAgendio = lower.includes('agendio');

    if (isAgendio) {
      return {
        brand: 'Agendio App',
        accountType: 'agendio',
        days: [
          {
            dayName: 'Miércoles (Slot de Operación & Calma)',
            slot: '13:00 / 19:00',
            type: 'feed',
            title: '⚡ Fin de la Doble Reserva y de las Llamadas a Medianoche',
            suggestion: 'Muestra cómo el calendario interactivo de Agendio bloquea fechas en tiempo real para operar sin dobles reservas ni planillas de Excel desactualizadas.',
            presetTopic: 'Cómo evitar la doble reserva y las llamadas a deshora en cabañas y alojamientos turísticos'
          },
          {
            dayName: 'Sábado (Slot de Ventas Directas 24/7)',
            slot: '11:00 / 18:00',
            type: 'carousel',
            title: '🚀 Tus Pasajeros Cotizan y Reservan Solos en Vivo 24/7',
            suggestion: 'Carrusel paso a paso mostrando el link público de Agendio en la Bio de Instagram para que los clientes elijan fechas y confirmen sin esperas.',
            presetTopic: 'Cómo automatizar reservas directas de cabañas y hostales con el link de cotización 24/7 de Agendio'
          }
        ]
      };
    }

    if (isCampina) {
      return {
        brand: 'Cabañas La Campiña',
        accountType: 'campina',
        days: [
          {
            dayName: 'Miércoles (Slot Mitad de Semana)',
            slot: '13:00 / 19:00',
            type: 'reel',
            title: '🎥 Reel: Desconexión Real & Jardines Temáticos (Sin Wi-Fi)',
            suggestion: 'Muestra los senderos naturales (Puente Rojo, Jardín de los Duendecitos, Pinos) y la desconexión total para inspirar una escapada de fin de semana.',
            presetTopic: 'Desconexión de pantallas y descanso en los jardines temáticos y senderos de Cabañas La Campiña Algarrobo'
          },
          {
            dayName: 'Sábado (Slot Fin de Semana)',
            slot: '11:00 / 18:00',
            type: 'feed',
            title: '🏡 Cabañas Familiares con Quincho Privado & Suites para Parejas',
            suggestion: 'Promociona la comodidad de las cabañas con terraza y asado privado, o las suites de descanso para planificar el próximo viaje o feriado.',
            presetTopic: 'Cabañas familiares equipadas con quincho privado en terraza y suites de descanso en el bosque de Algarrobo'
          }
        ]
      };
    }

    if (isKmarket) {
      return {
        brand: 'Kmarket - Algarrobo',
        accountType: 'kmarket',
        days: [
          {
            dayName: 'Miércoles (Slot de Novedades K-Food)',
            slot: '13:00 / 19:00',
            type: 'feed',
            title: '🍜 Ramyun en Cup o Novedad Coreana (Diseño 4:5)',
            suggestion: 'Crea una imagen publicitaria 4:5 de un ramen coreano (Buldak, Shin Ramyun o Garak Mac & Cheese) con diseño dinámico para antojo de mitad de semana.',
            presetTopic: 'Ramen Buldak Carbonara y ramyuns en cup coreanos recién llegados a Kmarket Algarrobo'
          },
          {
            dayName: 'Sábado (Slot de Bebidas, Helados & Snacks)',
            slot: '11:30 / 18:30',
            type: 'carousel',
            title: '🧃 Helado Samanco, Bebidas & Golosinas Coreanas',
            suggestion: 'Promociona helados Samanco en forma de pez, bebidas Milkis o Bon Bon de uva, y galletas Pepero para el fin de semana en la playa.',
            presetTopic: 'Helados coreanos Samanco, refrescos Bon Bon de uva y snacks asiáticos exclusivos en Espacio Algarrobo'
          }
        ]
      };
    }

    if (isTestAccount) {
      const displayBrand = brandName || 'Cuenta de Pruebas';
      return {
        brand: displayBrand,
        accountType: 'test',
        days: [
          {
            dayName: 'Miércoles (Slot de Pruebas de Feed & Stories)',
            slot: '13:00 / 19:00',
            type: 'feed',
            title: '🧪 Prueba de Entrega: Post Feed 4:5 + Historia 9:16',
            suggestion: 'Verifica la publicación cruzada simultánea en Feed e Historias automáticas de Meta en esta cuenta de pruebas.',
            presetTopic: `Test de publicación automatizada en feed e historia para ${displayBrand}`
          },
          {
            dayName: 'Sábado (Slot de Pruebas de Carrusel & Métricas)',
            slot: '11:30 / 18:30',
            type: 'carousel',
            title: '📊 Prueba de Engagement & Carrusel Multi-Foto',
            suggestion: 'Prueba la sincronización de analíticas y el rendimiento de publicaciones múltiples antes de replicar en tus cuentas oficiales.',
            presetTopic: `Experimento de carrusel interactivo y medición de alcance en ${displayBrand}`
          }
        ]
      };
    }

    // Cuenta personalizada general
    const displayBrand = brandName || 'Tu Negocio';
    return {
      brand: displayBrand,
      accountType: 'custom',
      days: [
        {
          dayName: 'Miércoles (Slot de Valor & Contenido)',
          slot: '13:00 / 19:00',
          type: 'feed',
          title: `✨ Novedad y Oferta Destacada de ${displayBrand}`,
          suggestion: `Destaca tu producto o servicio principal de la semana en ${displayBrand} con un titular atractivo y llamado a la acción.`,
          presetTopic: `Novedad y propuesta de valor de ${displayBrand}`
        },
        {
          dayName: 'Sábado (Slot de Comunidad & Fin de Semana)',
          slot: '11:30 / 18:30',
          type: 'carousel',
          title: `🚀 Experiencia y Testimonios en ${displayBrand}`,
          suggestion: `Comparte casos de éxito, consejos de uso o promociones de fin de semana para conectar con tu audiencia.`,
          presetTopic: `Promoción de fin de semana y comunidad para ${displayBrand}`
        }
      ]
    };
  }

  /**
   * Genera una auditoría estratégica de analíticas basada en el algoritmo actual de redes sociales
   */
  async generateSocialAudit({ accountName, analyticsSummary, customFocus }) {
    const provider = getSetting('ai_provider') || 'local';
    const apiKey = getSetting('ai_api_key') || process.env.GEMINI_API_KEY;

    let result = null;
    if (provider === 'gemini' && apiKey) {
      try {
        result = await this.generateAuditWithGemini({ accountName, analyticsSummary, customFocus, apiKey });
      } catch (err) {
        console.warn('⚠️ Falló llamada a Gemini para auditoría, usando generador inteligente:', err.message);
      }
    }

    if (!result) {
      result = this.generateSmartAuditTemplate({ accountName, analyticsSummary });
    }

    // Asegurar que siempre contenga las estrategias desarrolladas ejecutables
    if (!result.actionableStrategies || result.actionableStrategies.length === 0) {
      result.actionableStrategies = this.getDevelopedStrategiesForAccount(accountName, analyticsSummary);
    }

    return result;
  }

  /**
   * Genera el conjunto de estrategias completamente desarrolladas y listas para llevar al editor
   */
  getDevelopedStrategiesForAccount(accountName, analyticsSummary) {
    const isCampina = (accountName || '').toLowerCase().includes('campiña') || (accountName || '').toLowerCase().includes('cabaña');

    if (isCampina) {
      return [
        {
          id: 'campina_reel_forest',
          category: 'Retención & Compartidos (DM Sends)',
          title: 'Reel: El sonido del bosque vs. el ruido de la ciudad',
          format: 'reel',
          scheduleHint: 'Miércoles 19:30 hrs',
          algorithmicGoal: 'Multiplicador #1: Envíos por DM a parejas y grupos familiares',
          hook: '🌲✨ ¿Cuándo fue la última vez que escuchaste el silencio del bosque?',
          fullCopy: `🌲✨ ¿Cuándo fue la última vez que escuchaste el silencio del bosque? 🏡💚

A solo 90 minutos de Santiago, el ruido de la ciudad desaparece y da paso a los senderos de Cabañas La Campiña. 🍃

Ven a desconectarte de verdad: sin Wi-Fi en las cabañas para volver a conversar, disfrutar un asado en tu quincho privado y caminar por el Puente Rojo y el Jardín de los Duendecitos. 🥩🔥

🌿 Cabañas familiares y suites de descanso en Algarrobo
🔥 Quincho privado en terraza para tu asado
🌲 Áreas verdes y senderos entre pinos
📲 Reservas directas por WhatsApp: +56 9 7900 4253

¿Con quién te escaparías este fin de semana? Envíale este video a tu persona favorita. 👇❤️

#cabanaslacampina #algarrobo #escapada #descanso #naturaleza #desconexion #asado #quincho #litoralcentral #findesemana`,
          topic: 'Reel de desconexión y naturaleza en Cabañas La Campiña Algarrobo',
          visualPrompt: 'Video vertical 9:16 con tomas de senderos naturales de pinos, Puente Rojo y quincho privado con leña y parrilla al atardecer.',
          whyThisWorks: 'El algoritmo de Meta premia los videos que se comparten por mensaje directo entre parejas o familias planificando su descanso.'
        },
        {
          id: 'campina_carousel_guide',
          category: 'Valor Permanente & Guardados (Saves)',
          title: 'Carrusel: Guía de 48 horas de desconexión en Algarrobo',
          format: 'carousel',
          scheduleHint: 'Sábado 11:00 hrs',
          algorithmicGoal: 'Multiplicador de Guardados (Saves) y Tiempo de Pantalla',
          hook: '🏡✨ Tu guía de 48 horas para recargar energías en Algarrobo 🌊🌲',
          fullCopy: `🏡✨ Tu guía de 48 horas para recargar energías en Algarrobo 🌊🌲

Guarda este post para tu próxima escapada. Te dejamos el itinerario perfecto:

📍 Día 1:
15:00 - Llegada a tu cabaña en La Campiña y bienvenida en el bosque.
18:00 - Caminata por los senderos temáticos (Puente Rojo y Duendecitos).
20:30 - Asado familiar o en pareja en tu quincho privado en terraza. 🥩🔥

📍 Día 2:
10:00 - Desayuno al aire libre rodeado de naturaleza. ☕🌿
12:00 - Paseo por el borde costero de Algarrobo y caleta de pescadores.
17:00 - Tarde de lectura y descanso sin pantallas ni interrupciones. 📖✨

📲 Asegura tu estadía y cotiza directo al WhatsApp: +56 9 7900 4253

#cabanaslacampina #algarrobo #escapada #turismochile #guiaviajera #descanso #naturaleza #litoralcentral`,
          topic: 'Guía de 48 horas y descanso en Cabañas La Campiña',
          visualPrompt: 'Secuencia de 4 láminas elegantes mostrando cabaña, quincho privado, senderos Puente Rojo y playa de Algarrobo.',
          whyThisWorks: 'Los carruseles tipo guía generan altas tasas de guardado (Saves) que el algoritmo utiliza para recomendar tu perfil en Explorar.'
        },
        {
          id: 'campina_story_weekend',
          category: 'Nutrición de Comunidad & Conversión Directa',
          title: 'Story: ¿Escapada improvisada este finde? (Link a WhatsApp)',
          format: 'story',
          scheduleHint: 'Viernes 17:30 hrs',
          algorithmicGoal: 'Clics de Conversión Directa & Interacción en Historias',
          hook: '🌲🔥 ¿Escapada improvisada a Algarrobo este fin de semana?',
          fullCopy: `🌲🔥 ¿Escapada improvisada a Algarrobo este fin de semana? Últimas cabañas y suites disponibles en el bosque. Toca el botón para cotizar directo por WhatsApp: +56 9 7900 4253 🏡✨`,
          topic: 'Historia de reservas de última hora para fin de semana',
          visualPrompt: 'Lienzo vertical 9:16 con cabaña rústica iluminada al atardecer y espacio central para sticker de enlace de WhatsApp.',
          whyThisWorks: 'Las historias en la tarde del viernes capturan reservas espontáneas con baja fricción mediante WhatsApp directo.'
        },
        {
          id: 'campina_feed_holidays',
          category: 'Anticipación de Feriados & Vacaciones (FOMO)',
          title: 'Post 4:5: Asegura tu cabaña para el próximo feriado',
          format: 'feed',
          scheduleHint: 'Miércoles 20:00 hrs',
          algorithmicGoal: 'Interacción en Feed y Conversión Preventiva',
          hook: '🇨🇱🔥 ¡No dejes para el final asegurar tu escapada de descanso!',
          fullCopy: `🇨🇱🔥 ¡No dejes para el final asegurar tu escapada de descanso! 🏡✨

Los feriados y fines de semana largos se llenan rápido en Algarrobo. Si buscas tranquilidad, amplias áreas verdes y disfrutar un buen asado en familia, Cabañas La Campiña es tu lugar. 🥩🌿

🏡 Cabañas familiares y suites exclusivas para parejas
🔥 Quinchos privados en terraza
🌿 Senderos temáticos entre árboles
📲 Consulta fechas y reserva al WhatsApp: +56 9 7900 4253

¡Asegura tu lugar y respira aire puro! 🌲❤️

#cabanaslacampina #algarrobo #vacaciones #feriado #familia #asado #descanso #litoralcentral`,
          topic: 'Anticipación de reservas para feriados y fines de semana largos',
          visualPrompt: 'Fotografía 4:5 de cabaña acogedora rodeada de naturaleza con letrero sutil de Reserva tu Feriado.',
          whyThisWorks: 'Aprovecha el sesgo de urgencia (FOMO) antes de que se agoten las suites y cabañas con quincho.'
        }
      ];
    }

    // Caso Kmarket
    return [
      {
        id: 'kmarket_reel_samanco',
        category: 'Atracción Viral & Compartidos (DM Sends)',
        title: 'Reel: ¿Helado con forma de pez? Samanco en Algarrobo',
        format: 'reel',
        scheduleHint: 'Miércoles 18:30 hrs',
        algorithmicGoal: 'Multiplicador de Shares por DM entre amigos (Antojo visual)',
        hook: '🐟🍦 ¡El helado más viral de Corea está en Algarrobo! 🇰🇷✨',
        fullCopy: `🐟 ¡Un clásico coreano que tienes que probar! 🇰🇷✨

¿Helado con forma de pez? 👀🐟 ¡Sí! Conoce Samanco, uno de los helados más queridos de Corea. 🇰🇷💛

Su tradicional masa en forma de pez envuelve un delicioso relleno cremoso que lo convierte en una combinación simplemente irresistible. 🤤

🍦 Helado suave y cremoso
🐟 La clásica forma de pez
🍫 Dulce y delicioso en cada bocado
❄️ ¡Perfecto para disfrutar bien frío!

Un clásico de las calles y tiendas de conveniencia coreanas que ahora puedes disfrutar en Kmarket Algarrobo. ✨

📍 ¡Ven por el tuyo y descubre este curioso y delicioso helado coreano! 🇰🇷💛

#KmarketAlgarrobo #Samanco #HeladoCoreano #Binggrae #KFood #ComidaCoreana #SnacksCoreanos #Algarrobo`,
        topic: 'Helado coreano Samanco en forma de pez en Kmarket Algarrobo',
        visualPrompt: 'Video 9:16 abriendo el paquete de Samanco, mostrando la textura de pez y partiéndolo con helado cremoso y música dinámica.',
        whyThisWorks: 'El factor curiosidad y antojo ("¿viste esto?") es el disparador #1 de compartidos por mensaje privado en Instagram.'
      },
      {
        id: 'kmarket_post_ramen',
        category: 'Novedades de Producto & Antojo Vespertino (4:5)',
        title: 'Post 4:5: Noche de Ramen Buldak & Variedades Coreanas',
        format: 'feed',
        scheduleHint: 'Miércoles 19:30 hrs',
        algorithmicGoal: 'Interacción en Feed y Posicionamiento de Novedades',
        hook: '🍜🔥 ¿Noche de ramen en casa? En Kmarket tenemos todas las variedades coreanas 🇰🇷✨',
        fullCopy: `🍜🔥 ¿Noche de ramen en casa? En Kmarket tenemos todas las variedades coreanas 🇰🇷✨

Desde los clásicos y reconfortantes de carne y mariscos, hasta el legendario Buldak Carbonara y picante extremo. 🌶️🤤

🍜 Fideos gruesos y de textura perfecta
🔥 Variedades en cup listas en 3 minutos
🧀 Opciones suaves, cremosas y ultra picantes
🥢 Palillos y complementos asiáticos

📍 Visítanos en Kmarket Algarrobo y arma tu combo de ramyun perfecto.

¿Cuál es tu nivel de picante? Cuéntanos en los comentarios. 👇🇰🇷

#KmarketAlgarrobo #RamenCoreano #Buldak #RamenBuldak #KFood #ComidaCoreana #Algarrobo`,
        topic: 'Variedades de ramen coreano y buldak carbonara en Kmarket',
        visualPrompt: 'necesito que te comportes como un diseñador grafico senior experto en marketing. hacer una imagen publicitaria de este producto de dimensiones 4:5 vertical para instagram , el titulo debe ser una reproduccion fiel del logotipo/nombre del producto tal como esta impreso en su envase y en su publicidad oficial (buscar online la publicidad y el logo del producto): mismas letras, proporciones, peso, remates, inclinacion y colores originales, sin redondear ni suavizar las formas, sin estilo comic ni infantil. Acabado limpio y elegante: SIN contornos gruesos, SIN bordes de color, SIN sombras exageradas ni efectos 3D; solo el color de las letras del original, con a lo mas una sombra sutil para legibilidad. Prohibido usar tipografias genericas (Arial, Impact, sans-serif comun o fuentes de plantilla). El subtitulo con una fuente de menor tamaño, elegante y sobria, coherente con el titulo, y un diseño similar al del envase para poner el titulo de lo que es, buscar info online del producto e imagenes de referencia de este mismo (es decir no usar exactamente la imagen que te di) . Todo texto en español. No hacer referencia a ninguna tienda en especial. ni poner nada como comprar ahora . no dar tanto enfasis a lo de "sabor coreano" ni a la marca, si es que, solo de manera pequeña',
        whyThisWorks: 'El formato 4:5 ocupa un 78% más de pantalla en el feed del móvil que una foto cuadrada, elevando el dwell time.'
      },
      {
        id: 'kmarket_carousel_top5',
        category: 'Educación de Producto & Guardados (Saves)',
        title: 'Carrusel: Top 5 Snacks Coreanos que debes probar',
        format: 'carousel',
        scheduleHint: 'Sábado 12:00 hrs',
        algorithmicGoal: 'Multiplicador de Guardados (Saves) para compras de fin de semana',
        hook: '🇰🇷✨ Los 5 snacks coreanos que no te puedes perder en tu visita a Kmarket 💛',
        fullCopy: `🇰🇷✨ Los 5 snacks coreanos que no te puedes perder en tu próxima visita a Kmarket 💛

Guarda este post para tu próxima compra en Algarrobo:

1️⃣ Helado Samanco: Galleta crujiente de pez con helado cremoso.
2️⃣ Choco Pie: El clásico bizcocho suave con marshmallow.
3️⃣ Pepero de Almendras: Palitos crujientes cubiertos de chocolate y frutos secos.
4️⃣ Bebidas Milkis y Bon Bon de Uva: Refrescantes y con sabor único.
5️⃣ Snacks de alga tostada sazonada: El piqueo adictivo y ligero.

📍 Encuentra todo esto y mucho más en Kmarket Algarrobo.

¿Cuál ya probaste y cuál te falta probar? 👇🤤

#KmarketAlgarrobo #SnacksCoreanos #KFood #ChocoPie #Pepero #Samanco #Algarrobo`,
        topic: 'Top 5 snacks asiáticos imperdibles de Kmarket',
        visualPrompt: 'Carrusel de 5 láminas dinámicas mostrando cada snack con su nombre y características en español.',
        whyThisWorks: 'Las listas de recomendaciones tipo Top 5 son las que más se guardan para consultar en tienda al momento de comprar.'
      },
      {
        id: 'kmarket_story_kfood',
        category: 'Refrescos & Bebidas Importadas para el Fin de Semana',
        title: 'Story: Bebidas Coreanas & Kombucha para la Playa',
        format: 'story',
        scheduleHint: 'Sábado 11:30 hrs',
        algorithmicGoal: 'Interacción Rápida y Visita a Tienda Física en Algarrobo',
        hook: '🫧☀️ ¡Día perfecto para refrescarte con bebidas coreanas en Algarrobo!',
        fullCopy: `🫧☀️ ¿Buscando algo diferente para el fin de semana? En Kmarket tenemos las bebidas más famosas de Corea: Milkis suave carbonatada, Bon Bon de uva con trozos de fruta real y Kombucha Seven Berries 🍇✨

📍 Encuéntralas frías y listas en Kmarket Algarrobo:
El Boldo 366, local 13, Espacio Algarrobo.

🧡 ¿Cuál es tu favorita para llevar a la playa?
#KmarketAlgarrobo #BebidasCoreanas #Milkis #BonBon #Kombucha #KFood #AlgarroboMoments`,
        topic: 'Bebidas coreanas frías Milkis, Bon Bon y Kombucha en Espacio Algarrobo',
        visualPrompt: 'Imagen vertical 9:16 con latas frías de Milkis y Bon Bon condensando frío con fondo veraniego y sticker de ubicación en Espacio Algarrobo.',
        whyThisWorks: 'Conecta con el plan del sábado de quienes buscan refrescarse en Algarrobo con productos exclusivos importados.'
      }
    ];
  }

  /**
   * Auditoría de crecimiento con Gemini basada en el algoritmo de Meta (Instagram/Facebook)
   */
  async generateAuditWithGemini({ accountName, analyticsSummary, customFocus, apiKey }) {
    const isCampina = (accountName || '').toLowerCase().includes('campiña') || (accountName || '').toLowerCase().includes('cabaña');
    
    const prompt = `Actúa como un Director de Estrategia de Redes Sociales (Meta Growth Strategist & Algorithm Specialist).
Realiza una auditoría analítica y estratégica exhaustiva para la cuenta: "${accountName}".

DATOS REALES DE RENDIMIENTO ANALIZADOS:
- Total publicaciones analizadas: ${analyticsSummary.totalPostsAnalyzed || 20}
- Promedio de Likes: ${analyticsSummary.avgLikes || 0}
- Promedio de Comentarios: ${analyticsSummary.avgComments || 0}
- Formato con mejor desempeño: ${analyticsSummary.formatBreakdown?.winner || 'Reels / Video'}
- Publicación más exitosa (Top Post): "${analyticsSummary.topPost?.title || 'Contenido audiovisual destacado'}" (${analyticsSummary.topPost?.likes || 0} likes, ${analyticsSummary.topPost?.comments || 0} comentarios, Formato: ${analyticsSummary.topPost?.mediaType || 'VIDEO'})
- Frecuencia habitual del usuario: 2 posts por semana (Miércoles y Sábado).
- Enfoque opcional del usuario: ${customFocus || 'Maximizar alcance orgánico, retención y conversiones locales en Algarrobo'}.

CONTEXTO DEL NEGOCIO:
${isCampina ? 
`- Negocio: Cabañas La Campiña (Algarrobo, Chile).
- Propuesta de valor: Cabañas y suites familiares/parejas en entorno natural, quinchos privados en terraza para asados, senderos temáticos (Puente Rojo, Duendecitos), desconexión real (sin Wi-Fi en cabañas). Reservas directas por WhatsApp.` : 
`- Negocio: Kmarket Algarrobo (@kmarket_algarrobo).
- Ubicación física exacta: El Boldo 366, local 13, Espacio Algarrobo, Algarrobo, Chile.
- Giro comercial: TIENDA EXCLUSIVA DE PRODUCTOS ENVASADOS DE COREA DEL SUR E IMPORTADOS (K-FOOD).
- IMPORTANTE: NO es carnicería, NO vende carbón ni carne para asados. Son exclusivamente productos coreanos envasados de alta demanda y curiosidad.
- Catálogo real comprobado:
  * Ramyun / Ramen coreano: Samyang Buldak Carbonara, Buldak Cuatro Quesos, Garak Mac & Cheese (sin lactosa), Shin Ramyun en cup y paquete, Jin Ramen, Chapagetti.
  * Helados y dulces coreanos: Helado Samanco en forma de pez con galleta crujiente y crema (Binggrae), Pepero de almendras y chocolate, Choco Pie Orion.
  * Bebidas e infusiones coreanas: Milkis (refresco lácteo carbonatado), Bon Bon de Uva con fruta real, Sac Sac, Kombucha Danongwon Seven Berries, café KANU Matcha Espresso Latte, crema vegetal FRIMA.
  * Básicos de cocina coreana envasados: Spam de cerdo en lata para Budae-Jjigae, algas tostadas sazonadas (Gim), Tteokbokki instantáneo.`}

DIRECTRICES DEL ALGORITMO ACTUAL DE META (INSTAGRAM & FACEBOOK 2025/2026):
1. La métrica reina es "SENDS / SHARES" (compartir por mensaje directo a un amigo/pareja/grupo). Supera con creces a los simples likes.
2. Los "SAVES" (guardados) indican valor permanente y posicionan el contenido en el feed de recomendaciones.
3. En Reels, los primeros 2 a 3 segundos (Visual + Hook Text) definen el 80% de la retención del video.
4. Los Carruseles aumentan el tiempo de pantalla y otorgan una segunda oportunidad en el feed.
5. Las Historias diarias nutren a la comunidad fidelizada y elevan la prioridad del perfil en la barra superior.

ESTRUCTURA DE RESPUESTA REQUERIDA (en formato Markdown claro y profesional):
### 1. 📊 Diagnóstico del Algoritmo & Salud del Perfil
(Evaluación concisa de las métricas actuales, qué tan alineada está la cuenta con las dinámicas de recomendación de Meta).

### 2. 🏆 Disección del Mejor Post
(Por qué la publicación ganadora tuvo éxito y la fórmula exacta de gancho y formato que debes replicar).

### 3. ⚡ Mecánicas Clave del Algoritmo para tu Negocio
(Cómo activar los "Shares" por DM y "Saves" específicos para ${isCampina ? 'escapadas y reservas en cabañas' : 'snacks virales y compras en tienda'}).

### 4. ⏰ Ventanas de Publicación de Alto Rendimiento
(Por qué el ritmo de Miércoles por la tarde y Sábados por la mañana/tarde es estratégico y cómo potenciarlo con Stories intermedias).

### 5. 🚀 Plan Táctico Recomendado (3 Ideas Listas para Publicar)
(3 propuestas concretas con: Formato, Gancho de 2 segundos, Idea de contenido y Llamado a la Acción).`;

    const configuredModel = getSetting('ai_model') || DEFAULT_GEMINI_MODEL;
    const uniqueModels = sanitizeGeminiModels(configuredModel);

    for (const model of uniqueModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await axios.post(url, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 2500
          }
        }, { timeout: 15000 });

        const parts = response.data?.candidates?.[0]?.content?.parts || [];
        const text = parts.find(p => !p.thought)?.text || parts[parts.length - 1]?.text;
        if (text) {
          return {
            success: true,
            provider: 'gemini',
            model: model,
            auditMarkdown: text.trim(),
            actionableStrategies: this.getDevelopedStrategiesForAccount(accountName, analyticsSummary)
          };
        }
      } catch (err) {
        console.warn(`Intento de auditoría con modelo ${model} falló:`, err.message);
      }
    }

    return this.generateSmartAuditTemplate({ accountName, analyticsSummary });
  }

  /**
   * Generador heurístico de auditoría estratégica en caso de no disponer de conexión a API
   */
  generateSmartAuditTemplate({ accountName, analyticsSummary }) {
    const isCampina = (accountName || '').toLowerCase().includes('campiña') || (accountName || '').toLowerCase().includes('cabaña');
    const topPost = analyticsSummary?.topPost;
    const topLikes = topPost?.likes || (isCampina ? 27 : 22);

    const strategies = this.getDevelopedStrategiesForAccount(accountName, analyticsSummary);

    if (isCampina) {
      return {
        success: true,
        provider: 'smart_heuristic',
        auditMarkdown: `### 1. 📊 Diagnóstico del Algoritmo & Salud del Perfil
- **Retención audiovisual superior:** Las publicaciones en formato **Reel / Video** superan con creces a las imágenes estáticas, registrando un pico de **${topLikes} reacciones** en contenidos de ambiente natural.
- **Factor Algorítmico Crítico:** En turismo y escapadas en Algarrobo, el algoritmo de Instagram premia el **"Share to DM"** (cuando un usuario le envía el Reel a su pareja o familia diciendo *"mira qué lindo para el fin de semana"*). Ese envío directo es el multiplicador #1 de alcance.

### 2. 🏆 Disección del Mejor Post
- **Publicación destacada:** *"${topPost?.title || 'Tu próxima escapada comienza en Cabañas La Campiña'}"*.
- **Por qué funcionó:** Conectó directamente con el deseo de descanso, aire libre y naturaleza. Los primeros 2 segundos mostraron vegetación y arquitectura rústica, frenando el scroll inmediato.
- **Fórmula a replicar:** Gancho visual de tranquilidad + música envolvente de baja frecuencia + llamado claro a cotizar o reservar por WhatsApp.

### 3. ⚡ Mecánicas Clave del Algoritmo Actual para Cabañas La Campiña
- **Impulso a los "Saves" (Guardados):** Crea carruseles tipo *"Guía de Fin de Semana en Algarrobo: Dónde comer, pasear y descansar sin pantallas"*. Los usuarios guardan este contenido para sus vacaciones.
- **Enfoque Anti-Estrés (Sin Wi-Fi):** La desconexión digital de las cabañas es un diferenciador de lujo hoy en día. Destaca el valor de conversar alrededor del fuego o hacer un asado en terraza sin pantallas.
- **Historias de Jueves y Viernes:** Publica historias con el sticker interactivo *"¿Escapada improvisada este finde?"* con link directo al WhatsApp de reservas (+56 9 7900 4253).

### 4. ⏰ Ventanas de Publicación de Alto Rendimiento
- **Miércoles (19:30 - 21:00 hrs):** La gente comienza a cansarse de la semana laboral y busca refugio mental para el fin de semana. Es el momento dorado para Reels de cabañas y naturaleza.
- **Sábado (11:00 - 13:00 hrs):** Ideal para carruseles de fotos detalladas de las suites y quinchos privados.
- **Domingo (18:00 - 20:30 hrs):** Momento de planificación para feriados y próximas vacaciones.

### 5. 🚀 Plan Táctico Recomendado (Listo para Ejecutar)
Abajo encontrarás cada una de las estrategias desarrolladas con su copy completo, gancho y botón directo para llevarlas al Editor.`,
        actionableStrategies: strategies
      };
    }

    // Caso Kmarket
    return {
      success: true,
      provider: 'smart_heuristic',
      auditMarkdown: `### 1. 📊 Diagnóstico del Algoritmo & Salud del Perfil
- **Atracción por Curiosidad & Antojo:** Las publicaciones con productos asiáticos únicos (helado Samanco, ramen picante, snacks virales) generan una tasa de interacción destacada, alcanzando **${topLikes} reacciones**.
- **Factor Algorítmico Crítico:** En retail de snacks y comida rápida, el algoritmo premia el **efecto antojo ("Food Porn")** y el envío por DM a amigos con la clásica frase: *"¿Vamos a comprar esto hoy?"*.

### 2. 🏆 Disección del Mejor Post
- **Publicación destacada:** *"${topPost?.title || 'Un rincón de Corea te espera en Kmarket Algarrobo'}"*.
- **Por qué funcionó:** Apeló al factor exótico y aspiracional de los productos coreanos en el Litoral Central. La claridad del producto en formato vertical (4:5) generó deseo visual inmediato.
- **Fórmula a replicar:** Producto en primer plano + tip curioso o historia de origen + llamada a visitarnos en la tienda de Algarrobo.

### 3. ⚡ Mecánicas Clave del Algoritmo Actual para Kmarket
- **Micro-Videos de Preparación (Reels de 7 a 12 segundos):** Muestra el vertido de agua caliente en un ramen o el primer mordisco crujiente de un helado Samanco. Los videos cortos con audio en tendencia generan repeticiones automáticas (loop), lo que dispara el algoritmo de Instagram.
- **Carruseles de "Nivel de Picante" o "Top 4 Snacks":** Deslizar fotos aumenta el tiempo de permanencia en la cuenta (*dwell time*), indicándole a Meta que tu perfil retiene usuarios.
- **Historias con Encuesta:** Todos los viernes a las 17:00 publica una historia con encuesta: *"¿Team Picante 🌶️ o Team Dulce 🍫?"*. Los clics en encuestas elevan tus historias a los primeros puestos del feed de tus clientes.

### 4. ⏰ Ventanas de Publicación de Alto Rendimiento
- **Miércoles (18:30 - 20:30 hrs):** El "bajón" o antojo de media tarde/noche. Perfecto para ramens y bebidas reconfortantes.
- **Sábado (11:30 - 13:30 hrs):** Salidas y paseos de fin de semana en Espacio Algarrobo: helados Samanco, bebidas frías y snacks coreanos para la playa.
- **Sábado (19:00 - 21:00 hrs):** Noche de maratón de K-Dramas, ramens picantes y golosinas coreanas.

### 5. 🚀 Plan Táctico Recomendado (Listo para Ejecutar)
Abajo encontrarás cada una de las estrategias desarrolladas con su copy completo, gancho y botón directo para llevarlas al Editor.`,
      actionableStrategies: strategies
    };
  }

  /**
   * Genera una imagen publicitaria profesional
   * Motor Primario: Gemini 3.1 Flash Lite Image (La opción más económica y ligera de Google)
   * Fallback: Gemini 3.1 Flash Image / Gemini 2.5 Flash Image
   * Fallback secundario: Flux (Pollinations AI)
   */
  async generateDirectImage({ prompt, format = 'feed', model = 'gemini-3.1-flash-image', accountName = '', baseImageUrl = null }) {
    const startTime = Date.now();
    let width = 864;
    let height = 1080; // 4:5 vertical ideal para feed de Instagram
    if (format === 'story' || format === 'reel') {
      width = 720;
      height = 1280; // 9:16 vertical
    } else if (format === 'square') {
      width = 1024;
      height = 1024;
    }

    let optimizedPrompt = prompt;
    // Si el usuario ya envió un prompt estructurado (como el prompt maestro de diseñador senior), respetarlo 100% íntegro
    const isCustomMasterPrompt = prompt.toLowerCase().includes('diseñador') || prompt.length > 80;

    if (!isCustomMasterPrompt) {
      const isAgendio = (accountName || '').toLowerCase().includes('agendio');
      if (isAgendio) {
        optimizedPrompt = `High quality commercial social media advertising poster for Agendio (agendio.cl hospitality management), 4:5 vertical aspect ratio. Modern editorial poster design featuring Chilean wooden cabin in lush native forest, warm golden hour glowing interior light (#D99A2B), deep dark green night background (#0B1B12, #142B1E). Bold editorial typography with Spectral serif and Outfit sans-serif fonts, sharp advertising headline in Spanish with striking marketing hooks, pristine 8k resolution, cinematic lighting. Subject: ${prompt}`;
      } else if (baseImageUrl) {
        optimizedPrompt = `Commercial product advertising poster, 4:5 vertical aspect ratio. Using this reference photo as the hero product subject, create a clean commercial advertising flyer with striking typography in Spanish, appetizing studio presentation, vibrant colors, premium packaging, 8k resolution, photorealistic, cinematic lighting. Subject: ${prompt}`;
      } else {
        optimizedPrompt = `High quality commercial social media advertising poster, 4:5 vertical aspect ratio, striking typography in Spanish, ${prompt}, 8k resolution, cinematic lighting, photorealistic`;
      }
    }

    const destDir = path.join(__dirname, '../../uploads/generated');
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    // 1. INTENTO CON GOOGLE GEMINI / IMAGEN (TIMEOUT ACOTADO 25s)
    const apiKey = this.getImageApiKey();
    if (apiKey) {
      const freeMode = getSetting('ai_free_mode') !== 'false';
      console.log(`[generateDirectImage] Modo gratis: ${freeMode ? 'activado (sin modelos imagen-*)' : 'desactivado'}`);
      const requestedModel = (model && !model.includes('3.1') && !model.includes('3-pro')) ? model : 'imagen-3.0-generate-002';
      let geminiModels = [...new Set([
        requestedModel,
        'imagen-3.0-generate-002',
        'gemini-3.1-flash-image'
      ])];

      if (freeMode) {
        geminiModels = geminiModels.filter(m => !m.startsWith('imagen-'));
        if (geminiModels.length === 0) {
          geminiModels = ['gemini-3.1-flash-image'];
        }
      }

      for (const gm of geminiModels) {
        try {
          console.log(`Intentando generación con ${gm}...`);
          const parts = [];

          // Si hay imagen base, incluirla como inlineData multimodal
          if (baseImageUrl) {
            let localAbsPath = baseImageUrl;
            if (baseImageUrl.startsWith('http')) {
              try {
                const parsed = new URL(baseImageUrl);
                localAbsPath = parsed.pathname;
              } catch (_) {
                // Si la URL no es parseable como URL completa, se mantiene baseImageUrl
              }
            }
            const cleanRel = localAbsPath.replace(/^[/\\]+/, '');

            const candidates = [
              path.join(__dirname, '../../', cleanRel),
              path.join(__dirname, '../../uploads', path.basename(cleanRel)),
              path.join(__dirname, '../../uploads/processed', path.basename(cleanRel)),
              path.join(__dirname, '../../uploads/generated', path.basename(cleanRel)),
              path.join(__dirname, '../../uploads/watermarks', path.basename(cleanRel)),
              localAbsPath
            ];

            let fullPath = null;
            for (const c of candidates) {
              if (c && fs.existsSync(c)) {
                fullPath = c;
                break;
              }
            }

            console.log(`[Gemini Image] baseImageUrl: "${baseImageUrl}" -> Resuelto: "${fullPath}" (Existe: ${Boolean(fullPath)})`);

            if (fullPath && fs.existsSync(fullPath)) {
              const fileBuf = fs.readFileSync(fullPath);
              const ext = path.extname(fullPath).toLowerCase();
              let mimeType = 'image/jpeg';
              if (ext === '.png') {
                mimeType = 'image/png';
              } else if (ext === '.webp') {
                mimeType = 'image/webp';
              }
              parts.push({
                inlineData: {
                  mimeType,
                  data: fileBuf.toString('base64')
                }
              });
              console.log(`[Gemini Image] ✅ Imagen de referencia adjuntada correctamente (${fileBuf.length} bytes, ${mimeType})`);
            } else {
              console.warn(`[Gemini Image] ⚠️ ATENCIÓN: El archivo de referencia no se pudo encontrar en disco: ${baseImageUrl}`);
            }
          }

          parts.push({ text: optimizedPrompt });

          const geminiRes = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${gm}:generateContent?key=${apiKey}`,
            {
              contents: [{ parts }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
            },
            { timeout: 25000 }
          );

          const imgPart = geminiRes.data.candidates?.[0]?.content?.parts?.find(p => p.inlineData);
          if (imgPart?.inlineData?.data) {
            const ext = imgPart.inlineData.mimeType?.includes('png') ? 'png' : 'jpg';
            const filename = `gemini_${Date.now()}.${ext}`;
            const destPath = path.join(destDir, filename);
            const imgBuffer = Buffer.from(imgPart.inlineData.data, 'base64');
            fs.writeFileSync(destPath, imgBuffer);

            console.log(`✅ Imagen generada con éxito con ${gm}: ${filename}`);
            const result = {
              success: true,
              filename,
              url: `/uploads/generated/${filename}`,
              width,
              height,
              model: gm,
              engine: 'Google Imagen / Gemini AI',
              prompt: optimizedPrompt
            };
            logAiMetric({
              operation: 'generateDirectImage',
              durationMs: Date.now() - startTime,
              provider: 'gemini',
              model: gm,
              status: 'success'
            });
            return result;
          }
        } catch (geminiErr) {
          console.warn(`Aviso: Error con modelo ${gm}:`, geminiErr.response?.data?.error?.message || geminiErr.message);
        }
      }
    }

    // 2. FALLBACK SECUNDARIO CON FLUX (POLLINATIONS) CON TIMEOUT ACOTADO (20s)
    console.log('Utilizando motor secundario Flux (Pollinations)...');
    const encoded = encodeURIComponent(optimizedPrompt);
    const seed = Math.floor(Math.random() * 1000000);
    let fluxUrl = `https://image.pollinations.ai/prompt/${encoded}?width=${width}&height=${height}&model=flux&nologo=true&seed=${seed}`;

    if (baseImageUrl?.startsWith('http')) {
      fluxUrl += `&image=${encodeURIComponent(baseImageUrl)}`;
    }

    const filename = `ai_flux_${Date.now()}.jpg`;
    const destPath = path.join(destDir, filename);

    const response = await axios.get(fluxUrl, { responseType: 'arraybuffer', timeout: 20000 });
    fs.writeFileSync(destPath, response.data);

    const result = {
      success: true,
      filename,
      url: `/uploads/generated/${filename}`,
      width,
      height,
      model: 'flux',
      engine: 'Flux / Pollinations',
      prompt: optimizedPrompt
    };
    logAiMetric({
      operation: 'generateDirectImage',
      durationMs: Date.now() - startTime,
      provider: 'flux',
      model: 'flux',
      status: 'success'
    });
    return result;
  }

  /**
   * Genera afiche publicitario para Kmarket usando el prompt maestro exacto del usuario
   * enriquecido con principios de diseño editorial Canvas Design (pulcritud, jerarquía, artesanía)
   * y máxima fidelidad al empaque original entregado por el usuario.
   */
  async generateKmarketDesignerPoster({ baseImageUrl, productName = '', extraNotes = '', scannedData = null }) {
    const prod = (productName || scannedData?.productName || '').trim();
    const brand = scannedData?.brand || '';
    const details = extraNotes || scannedData?.details || scannedData?.description || '';
    const descSection = (details ? `\nDetalles: ${details}` : '');

    // Prompt Maestro Oficial de Kmarket con las indicaciones buenas exactas
    const designerPrompt = `Actúa como diseñador gráfico senior experto en marketing. Crea una imagen publicitaria de este producto ("${prod || 'este producto'}"), 4:5 vertical para Instagram, usando la foto adjunta como referencia obligatoria del producto.

REGLAS:
1. ENVASE INTOCABLE: NO redibujes, rediseñes ni reinterpretes el envase de la foto. Si aparece en la imagen, debe ser idéntico al de la foto: misma forma, ilustraciones, logo, textos y colores. Si no puedes conservarlo exacto, muestra solo el producto (sin envase) en vez de inventar un envase nuevo.
2. ESCENA NUEVA: crea una escena publicitaria apetitosa alrededor del producto (fondo, luz y composición propios); no copies la foto tal cual. Puedes buscar online cómo luce el producto por fuera del envase, solo para representarlo con fidelidad.
3. TITULAR: el nombre del producto en español, con un lettering inspirado en el logo del envase (mismo carácter, proporciones y color), limpio y elegante: sin redondear, sin estilo cómic, sin contornos gruesos ni bordes de color, sin sombras fuertes ni efectos 3D y sin tipografías genéricas.
4. SUBTÍTULO: una línea corta, en fuente más pequeña, sobria y coherente con el titular.
5. Todo el texto en español y con ortografía correcta. No menciones ninguna tienda ni pongas frases como "comprar ahora". La marca y el "sabor coreano" solo de forma pequeña y discreta.\n\nProducto: ${prod || 'este producto'}${brand ? ` (${brand})` : ''}${descSection}`.trim();

    return await this.generateDirectImage({
      prompt: designerPrompt,
      format: 'feed',
      model: 'gemini-3.1-flash-image',
      accountName: '',
      baseImageUrl
    });
  }

  /**
   * Escanea una foto de producto real, investiga sus detalles, extrae su ficha técnica,
   * redacta el copy de Instagram y formula los títulos del afiche 4:5.
   */
  async scanProductFromImage(imagePath) {
    let cleanRel = imagePath;
    if (imagePath.startsWith('http')) {
      try {
        const parsed = new URL(imagePath);
        cleanRel = parsed.pathname;
      } catch (_) {
        // Si la URL no es parseable como URL completa, se mantiene la ruta provista
      }
    }
    try {
      cleanRel = decodeURIComponent(cleanRel);
    } catch (_) {}
    cleanRel = cleanRel.replace(/^[/\\]+/, '');

    const candidates = [
      imagePath,
      path.join(__dirname, '../../', cleanRel),
      path.join(__dirname, '../../public', cleanRel),
      path.join(__dirname, '../../uploads', path.basename(cleanRel)),
      path.join(__dirname, '../../uploads/processed', path.basename(cleanRel)),
      path.join(__dirname, '../../uploads/generated', path.basename(cleanRel)),
      path.join(__dirname, '../../uploads/watermarks', path.basename(cleanRel))
    ];

    let fullPath = null;
    for (const c of candidates) {
      if (c && fs.existsSync(c)) {
        fullPath = c;
        break;
      }
    }

    let fileBuf = null;
    let mimeType = 'image/jpeg';

    if (fullPath) {
      fileBuf = fs.readFileSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      if (ext === '.png') {
        mimeType = 'image/png';
      } else if (ext === '.webp') {
        mimeType = 'image/webp';
      } else if (ext === '.gif') {
        mimeType = 'image/gif';
      }
    } else if (imagePath.startsWith('http')) {
      try {
        const dlRes = await axios.get(imagePath, { responseType: 'arraybuffer', timeout: 15000 });
        fileBuf = Buffer.from(dlRes.data);
        const ct = (dlRes.headers['content-type'] || '').toLowerCase();
        if (ct.includes('png')) mimeType = 'image/png';
        else if (ct.includes('webp')) mimeType = 'image/webp';
        else if (ct.includes('gif')) mimeType = 'image/gif';
      } catch (dlErr) {
        throw new Error(`No se pudo cargar la imagen del producto desde internet: ${dlErr.message}`);
      }
    } else {
      throw new Error(`La imagen del producto no existe en disco: ${cleanRel}`);
    }

    const apiKey = this.getApiKey();
    const imageKey = this.getImageApiKey();
    const keysToTry = [apiKey];
    if (imageKey && imageKey !== apiKey) keysToTry.push(imageKey);
    const validKeys = keysToTry.filter(Boolean);

    if (validKeys.length === 0) {
      throw new Error('No hay una clave de API configurada para Gemini (ai_api_key o GEMINI_API_KEY). Configúrala en Ajustes.');
    }

    const prompt = String.raw`Actúa como un Director Creativo Senior y Copywriter publicitario de clase mundial para Kmarket Algarrobo.
Analiza minuciosamente la imagen del empaque de este producto y extrae la información real del producto.
Responde estrictamente en formato JSON con la siguiente estructura:
{
  "brand": "Marca del fabricante (ej: CJ Bibigo, Lotte, Nongshim, Samyang, Binggrae, etc.)",
  "productName": "Nombre comercial oficial del producto en español e internacional",
  "category": "Categoría (ej: Dumplings Congelados, Snacks Dulces, Ramen Instantáneo, Helados Coreanos, Bebidas, etc.)",
  "productShape": "Forma física exacta del producto según aparece ilustrado en el empaque (ej: 'barra rectangular de sándwich', 'helado con forma de pez', 'paleta cilíndrica con palito', 'bolsa con papas onduladas', 'dumplings al vapor', 'tazón de fideos', etc.)",
  "details": "Ficha detallada con ingredientes clave, notas sensoriales de sabor, textura y cómo se consume realmente",
  "packagingTypography": "Descripcion breve y sobria (1-2 frases) de las letras del NOMBRE/logo del producto en el envase: tipo de letra (serif, sans, condensada, manuscrita, etc.), grosor, proporciones y colores de las letras. NO describas contornos ni sombras salvo que sean muy evidentes. Si no se ve, cadena vacia.",
  "adHeadline": "Titular publicitario comercial de alto impacto: EXACTAMENTE DE 2 A 4 PALABRAS con gancho publicitario y ritmo (ej: '¡CRUJIENTE & CREMOSO!', 'PURITITA VAINILLA', 'AMOR AL PRIMER MORDISCO', 'WAFFLE DORADO', 'ANTOJO COREANO'). PROHIBIDO oraciones largas o textos de catálogo aburridos.",
  "adSubtitle": "Subtítulo editorial corto (1 sola línea, máximo 5 a 7 palabras) en tono sensorial y aspiracional (ej: 'Masa suave y corazón cremoso de vainilla').",
  "copyPost": "Texto completo para post de Instagram siguiendo estrictamente la fórmula oficial de Kmarket: 1) Título entre emojis temáticos: '[Emojis] [Nombre] en Kmarket Algarrobo [Emojis]'; 2) Breve párrafo descriptivo de textura/sabor; 3) '✨ ¿Qué lo hace especial?' (1 párrafo); 4) '[Emoji] Perfecto para disfrutar como:' con 3-4 viñetas '•'; 5) Párrafo breve de conexión; 6) Dirección exacta obligatoria: '📍 Encuéntralo en Kmarket Algarrobo\\nEl Boldo 366, local 13, Espacio Algarrobo, Algarrobo'; 7) Cierre cálido '🧡 Descubre por qué...'; 8) EXACTAMENTE ENTRE 5 Y 7 HASHTAGS (#KmarketAlgarrobo #KFood y los del producto; NUNCA más de 7)."
}`;

    const modelsToTry = sanitizeGeminiModels(getSetting('ai_model'));
    let lastErr = null;

    for (const currentKey of validKeys) {
      for (const m of modelsToTry) {
        try {
          const res = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${currentKey}`,
            {
              contents: [{
                parts: [
                  { inlineData: { mimeType, data: fileBuf.toString('base64') } },
                  { text: prompt }
                ]
              }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.4
              }
            },
            { timeout: 35000 }
          );

          const textResponse = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (textResponse) {
            let clean = textResponse.trim();
            if (clean.startsWith('```json')) clean = clean.slice(7);
            if (clean.startsWith('```')) clean = clean.slice(3);
            if (clean.endsWith('```')) clean = clean.slice(0, -3);
            clean = clean.trim();

            let parsed;
            try {
              parsed = JSON.parse(clean);
            } catch (jsonErr) {
              const match = clean.match(/\{[\s\S]*\}/);
              if (match) {
                parsed = JSON.parse(match[0]);
              } else {
                throw jsonErr;
              }
            }

            if (parsed.copyPost) {
              parsed.copyPost = this.cleanCaptionAI(parsed.copyPost);
            }

            const productName = parsed.productName || parsed.name || 'Producto Kmarket';
            const brand = parsed.brand || 'Corea';
            const details = parsed.details || parsed.description || '';
            const flavorNotes = parsed.flavorNotes || details;
            const origin = parsed.origin || 'Corea del Sur';
            const copyPost = parsed.copyPost || parsed.suggestedCopy || '';

            const descSection = (details ? `\nDetalles: ${details}` : '');
            const masterPrompt = `Actúa como diseñador gráfico senior experto en marketing. Crea una imagen publicitaria de este producto ("${productName}"), 4:5 vertical para Instagram, usando la foto adjunta como referencia obligatoria del producto.

REGLAS:
1. ENVASE INTOCABLE: NO redibujes, rediseñes ni reinterpretes el envase de la foto. Si aparece en la imagen, debe ser idéntico al de la foto: misma forma, ilustraciones, logo, textos y colores. Si no puedes conservarlo exacto, muestra solo el producto (sin envase) en vez de inventar un envase nuevo.
2. ESCENA NUEVA: crea una escena publicitaria apetitosa alrededor del producto (fondo, luz y composición propios); no copies la foto tal cual. Puedes buscar online cómo luce el producto por fuera del envase, solo para representarlo con fidelidad.
3. TITULAR: el nombre del producto en español, con un lettering inspirado en el logo del envase (mismo carácter, proporciones y color), limpio y elegante: sin redondear, sin estilo cómic, sin contornos gruesos ni bordes de color, sin sombras fuertes ni efectos 3D y sin tipografías genéricas.
4. SUBTÍTULO: una línea corta, en fuente más pequeña, sobria y coherente con el titular.
5. Todo el texto en español y con ortografía correcta. No menciones ninguna tienda ni pongas frases como "comprar ahora". La marca y el "sabor coreano" solo de forma pequeña y discreta.\n\nProducto: ${productName}${brand ? ` (${brand})` : ''}${descSection}`.trim();

            const normalizedData = {
              name: productName,
              productName: productName,
              brand: brand,
              category: parsed.category || 'Alimentos Coreanos',
              productShape: parsed.productShape || '',
              origin: origin,
              flavorNotes: flavorNotes,
              description: details,
              details: details,
              packagingTypography: parsed.packagingTypography || '',
              adHeadline: parsed.adHeadline || '',
              adSubtitle: parsed.adSubtitle || '',
              suggestedCopy: copyPost,
              copyPost: copyPost,
              masterImagePrompt: masterPrompt
            };

            return {
              success: true,
              data: normalizedData
            };
          }
        } catch (err) {
          lastErr = err;
          console.warn(`[scanProductFromImage] Falló con ${m}:`, err.response?.data?.error?.message || err.message);
          if (err.response?.status === 503 || err.response?.status === 429) {
            await new Promise(r => setTimeout(r, 600));
          }
        }
      }
    }

    throw new Error(lastErr ? (lastErr.response?.data?.error?.message || lastErr.message) : 'No se pudo analizar la imagen del producto');
  }

  /**
   * Obtiene el perfil de negocio estructurado (Campiña, Kmarket o General)
   */
  getBusinessProfile(accountName = '', accountId = '') {
    let targetName = accountName;
    let targetId = accountId;
    if (!targetName && !targetId) {
      targetName = getSetting('meta_page_name') || '';
      targetId = getSetting('meta_page_id') || getSetting('meta_instagram_username') || '';
    }

    const stored = brandProfileService.getProfile(targetName, targetId);
    if (stored) {
      if (stored.id === 'campina' && !stored.knowledge) {
        stored.knowledge = typeof getCampinaKnowledgePrompt === 'function' ? getCampinaKnowledgePrompt() : '';
      }
      return stored;
    }

    return {
      id: 'general',
      name: accountName || defaultPageName || 'MetaPulse Store',
      tag: accountName || 'Negocio',
      emoji: '✨',
      rules: [
        'Atención sumamente cálida, empática, profesional y rápida.',
        'Respuestas claras, concisas (máximo 2 a 3 oraciones) y con llamados a la acción precisos.'
      ]
    };
  }

  /**
   * Generador heurístico inteligente local para respuestas de Inbox & Comentarios
   */
  generateLocalInboxSuggestions({
    type = 'comment',
    text = '',
    customerName = 'Cliente',
    platform = 'instagram',
    profile,
    postCaption = ''
  }) {
    const cleanText = (text || '').toLowerCase();
    const cleanCaption = (postCaption || '').toLowerCase();
    const rawFirst = (customerName || 'amig@').replace(/^@/, '').split(/[\s_.]+/)[0] || 'amig@';
    const firstName = rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1);
    const greeting = `¡Hola ${firstName}!`;

    let postTopicMention = '';
    if (cleanCaption.includes('buldak') || cleanCaption.includes('carbonara') || cleanCaption.includes('ramen') || cleanCaption.includes('ramyun')) {
      postTopicMention = 'de nuestros ramyun coreanos';
    } else if (cleanCaption.includes('samanco') || cleanCaption.includes('helado')) {
      postTopicMention = 'de los helados Samanco';
    } else if (cleanCaption.includes('milkis') || cleanCaption.includes('bon bon') || cleanCaption.includes('bebida')) {
      postTopicMention = 'de nuestras bebidas coreanas';
    } else if (cleanCaption.includes('cabaña') || cleanCaption.includes('escapada') || cleanCaption.includes('alojamiento')) {
      postTopicMention = 'de nuestras cabañas en Algarrobo';
    } else if (cleanCaption.includes('suite') || cleanCaption.includes('pareja')) {
      postTopicMention = 'de nuestras suites para parejas';
    }

    // Caso Cabañas La Campiña
    if (profile.id === 'campina') {
      const isTinaja = cleanText.includes('tinaja') || cleanText.includes('hot tub') || cleanText.includes('jacuzzi') || cleanText.includes('spa');
      const isWifi = cleanText.includes('wifi') || cleanText.includes('wi-fi') || cleanText.includes('internet');
      const isPet = cleanText.includes('mascota') || cleanText.includes('perro') || cleanText.includes('gato') || cleanText.includes('pet');
      const isPrice = cleanText.includes('precio') || cleanText.includes('cuanto') || cleanText.includes('cuánto') || cleanText.includes('valor') || cleanText.includes('tarifa') || cleanText.includes('costo') || cleanText.includes('$');
      const isBooking = cleanText.includes('disponib') || cleanText.includes('reserva') || cleanText.includes('fin de semana') || cleanText.includes('fecha') || cleanText.includes('noche') || cleanText.includes('cupo');
      const isPool = cleanText.includes('piscina') || cleanText.includes('pileta');

      if (isTinaja) {
        return [
          {
            id: 'opt_rec',
            badge: 'Aclaración importante',
            tone: 'Resolutiva y amable',
            text: `${greeting} Te contamos que en Cabañas La Campiña no contamos con tinajas ni hot tubs 🌿 Nuestro concepto está enfocado en el descanso natural, jardines temáticos y quinchos privados para asados. ¡Cualquier otra duda te ayudamos con gusto!`
          },
          {
            id: 'opt_cta',
            badge: 'WhatsApp / Reservas',
            tone: 'Orientada a estadía',
            text: `${greeting} No tenemos servicio de tinajas, pero sí cómodas cabañas y suites rodeadas de naturaleza y senderos para relajarse. Escríbenos a nuestro WhatsApp +56 9 7900 4253 y te enviamos fotos y disponibilidad 📲✨`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} No disponemos de tinajas de agua caliente. Te invitamos a conocer nuestras cabañas y jardines escribiéndonos al WhatsApp +56 9 7900 4253 😊`
          }
        ];
      }

      if (isWifi) {
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Concepto descanso',
            text: `${greeting} En Cabañas La Campiña promovemos una desconexión real y descanso genuino, por lo que no contamos con Wi-Fi en el recinto 🌲 Es el lugar ideal para compartir en familia, leer y desconectarse de la rutina.`
          },
          {
            id: 'opt_cta',
            badge: 'WhatsApp / Reservas',
            tone: 'Comercial',
            text: `${greeting} Nuestro concepto desde 1993 es descanso total sin Wi-Fi, para disfrutar la naturaleza de Algarrobo. Si deseas cotizar fechas para tu visita, contáctanos por WhatsApp al +56 9 7900 4253 🌿📲`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} No tenemos Wi-Fi, ¡nuestra propuesta es 100% desconexión y naturaleza! Escríbenos al WhatsApp +56 9 7900 4253 para coordinar tu estadía ✨`
          }
        ];
      }

      if (isPet) {
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Política de mascotas',
            text: `${greeting} ¡Sí! Aceptamos mascotas pequeñas y medianas exclusivamente en nuestras cabañas familiares (con un recargo adicional) 🐾 (En suites y área de piscinas no se admiten). ¡Serán muy bienvenidos!`
          },
          {
            id: 'opt_cta',
            badge: 'WhatsApp / Reservas',
            tone: 'Coordinación por WhatsApp',
            text: `${greeting} Puedes venir con tu mascota a nuestras cabañas familiares. Para ver las opciones y condiciones exactas, escríbenos directamente a nuestro WhatsApp +56 9 7900 4253 y lo coordinamos 🐶📲`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} Sí, admitimos mascotas pequeñas y medianas en cabañas con recargo. ¡Escríbenos al WhatsApp +56 9 7900 4253 para reservar con tu regalón! ✨`
          }
        ];
      }

      if (isPool) {
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Temporada piscinas',
            text: `${greeting} Nuestras piscinas al aire libre están habilitadas durante la temporada de verano (desde diciembre hasta Semana Santa) ☀️ ¡El resto del año nuestros jardines, senderos y quinchos te esperan para descansar!`
          },
          {
            id: 'opt_cta',
            badge: 'WhatsApp / Reservas',
            tone: 'Comercial',
            text: `${greeting} Las piscinas funcionan en temporada veraniega. Para consultar disponibilidad de cabañas o suites en cualquier época del año, escríbenos a nuestro WhatsApp oficial +56 9 7900 4253 🏊‍♂️📲`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} Las piscinas operan exclusivamente en temporada de verano. ¡Escríbenos al WhatsApp +56 9 7900 4253 para planificar tu viaje! 🌿`
          }
        ];
      }

      if (isPrice || isBooking) {
        const cabinRef = postTopicMention ? ` respecto a esta publicación ${postTopicMention}` : '';
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Cálida y resolutiva',
            text: `${greeting} Con mucho gusto te enviamos las tarifas y disponibilidad exacta${cabinRef}. Por favor escríbenos directo a nuestro WhatsApp oficial +56 9 7900 4253 con tus fechas estimadas y número de personas para cotizarte al instante 📲🌲`
          },
          {
            id: 'opt_cta',
            badge: 'WhatsApp / Reservas',
            tone: 'Llamado a la acción directo',
            text: `${greeting} Para cotizaciones y reservas inmediatas, te atendemos de forma personalizada por WhatsApp al +56 9 7900 4253 o en www.cabanaslacampina.cl. ¡Te esperamos en Algarrobo para un descanso inolvidable! ✨`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} Puedes revisar valores y reservar al instante escribiéndonos a nuestro WhatsApp +56 9 7900 4253. ¡Quedamos muy atentos! 🙌`
          }
        ];
      }

      // Default Campiña
      return [
        {
          id: 'opt_rec',
          badge: 'Recomendada',
          tone: 'Cálida y acogedora',
          text: `${greeting} Muchas gracias por tu mensaje y por el cariño 🌿 En Cabañas La Campiña te esperamos con el mejor entorno natural de Algarrobo. Si deseas planear tu descanso o consultar fechas, escríbenos al WhatsApp +56 9 7900 4253 ✨`
        },
        {
          id: 'opt_cta',
          badge: 'WhatsApp / Reservas',
          tone: 'Invitación a reservar',
          text: `${greeting} ¡Gracias por escribirnos! Estamos a tu completa disposición para coordinar tu próxima escapada. Contáctanos al WhatsApp +56 9 7900 4253 y te ayudamos con todo 📲🏡`
        },
        {
          id: 'opt_quick',
          badge: 'Rápida',
          tone: 'Agradecimiento breve',
          text: `${greeting} ¡Muchas gracias por tu comentario! Te esperamos pronto en Cabañas La Campiña para disfrutar y desconectarse 😊🌲`
        }
      ];
    }

    // Caso Kmarket Algarrobo
    if (profile.id === 'kmarket') {
      const isWhere = cleanText.includes('donde') || cleanText.includes('dónde') || cleanText.includes('ubicacion') || cleanText.includes('ubicación') || cleanText.includes('direccion') || cleanText.includes('dirección') || cleanText.includes('llegar') || cleanText.includes('queda');
      const isPrice = cleanText.includes('precio') || cleanText.includes('cuanto') || cleanText.includes('cuánto') || cleanText.includes('valor') || cleanText.includes('cuesta') || cleanText.includes('$');
      const isDelivery = cleanText.includes('envio') || cleanText.includes('envío') || cleanText.includes('delivery') || cleanText.includes('despacho') || cleanText.includes('domicilio');
      const isStock = cleanText.includes('stock') || cleanText.includes('tienen') || cleanText.includes('queda') || cleanText.includes('hay') || cleanText.includes('llego') || cleanText.includes('llegó');

      if (isWhere) {
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Ubicación clara',
            text: `${greeting} ¡Estamos ubicados en El Boldo 366, local 13, Espacio Algarrobo (Algarrobo, Chile)! 📍 Ven a visitarnos y descubre todas las novedades de snacks, ramyun y bebidas coreanas exclusivas 🍜🇰🇷`
          },
          {
            id: 'opt_cta',
            badge: 'Visítanos en Algarrobo',
            tone: 'Invitación a tienda',
            text: `${greeting} ¡Te esperamos en Espacio Algarrobo! Nuestro local es el número 13 en El Boldo 366. ¡Ven a probar los mejores sabores de Corea aquí mismo en el litoral! 🛍️✨`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} Nos encuentras en El Boldo 366, local 13, Espacio Algarrobo. ¡Te esperamos! 🙌`
          }
        ];
      }

      if (isDelivery) {
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Atención en tienda y DM',
            text: `${greeting} Por ahora nuestra atención principal es directa en nuestra tienda de Espacio Algarrobo (El Boldo 366, local 13). Si necesitas consultar disponibilidad o coordinar algún producto especial, ¡escríbenos por DM y te ayudamos! 🛍️✨`
          },
          {
            id: 'opt_cta',
            badge: 'Consultar por DM',
            tone: 'Comercial DM',
            text: `${greeting} Te atendemos felices en nuestra tienda de El Boldo 366, local 13. Para coordinaciones de productos, envíanos un mensajito directo por interno y te asesoramos al instante 📩🇰🇷`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} Por el momento atendemos en nuestra tienda en Espacio Algarrobo. ¡Escríbenos por DM para cualquier consulta específica! 😊`
          }
        ];
      }

      if (isPrice || isStock) {
        const prodMention = postTopicMention ? ` de ${postTopicMention}` : ' de nuestros productos coreanos';
        return [
          {
            id: 'opt_rec',
            badge: 'Recomendada',
            tone: 'Entusiasta y precisa',
            text: `${greeting} ¡Sí, tenemos variedad disponible en nuestra tienda${prodMention}! 🍜🇰🇷 Para confirmar valores exactos de cada variedad o apartar el tuyo, escríbenos por DM o visítanos en El Boldo 366, local 13 (Espacio Algarrobo) ✨`
          },
          {
            id: 'opt_cta',
            badge: 'Visítanos en Algarrobo',
            tone: 'Invitación a tienda',
            text: `${greeting} ¡Están deliciosos! Encuéntralos directo en Kmarket Algarrobo (El Boldo 366, local 13, Espacio Algarrobo). Si quieres consultar stock de algún sabor específico, ¡mándanos un DM y te respondemos de inmediato! 🛍️`
          },
          {
            id: 'opt_quick',
            badge: 'Rápida',
            tone: 'Corta y directa',
            text: `${greeting} ¡Disponible en tienda! Te esperamos en Espacio Algarrobo local 13 o consúltanos por DM. ¡Te va a encantar! 🙌`
          }
        ];
      }

      // Default Kmarket
      return [
        {
          id: 'opt_rec',
          badge: 'Recomendada',
          tone: 'Cálida y cercana',
          text: `${greeting} ¡Muchas gracias por tu comentario! Nos encanta compartir lo mejor de Corea en Algarrobo 🇰🇷✨ Te esperamos en El Boldo 366, local 13 (Espacio Algarrobo) para que pruebes tus favoritos.`
        },
        {
          id: 'opt_cta',
          badge: 'Visítanos en Algarrobo',
          tone: 'Invitación comercial',
          text: `${greeting} Cuando andes por Algarrobo, pasa a visitarnos a Espacio Algarrobo local 13. ¡Tenemos ramyun, helados Samanco, bebidas y muchas cositas virales esperándote! 🍜🍧`
        },
        {
          id: 'opt_quick',
          badge: 'Rápida',
          tone: 'Agradecimiento breve',
          text: `${greeting} ¡Muchas gracias! Te esperamos con mucho gusto en Kmarket Algarrobo 😊🙌`
        }
      ];
    }

    // Caso General
    return [
      {
        id: 'opt_rec',
        badge: 'Recomendada',
        tone: 'Cálida y profesional',
        text: `${greeting} ¡Muchas gracias por escribirnos! Con mucho gusto te ayudamos con tu consulta. ¿Nos puedes indicar más detalles para orientarte de inmediato? 😊`
      },
      {
        id: 'opt_cta',
        badge: 'Contacto directo',
        tone: 'Llamado a la acción',
        text: `${greeting} Si deseas mayor información o atención directa, envíanos un mensajito directo por interno y te asesoramos paso a paso 📲✨`
      },
      {
        id: 'opt_quick',
        badge: 'Rápida',
        tone: 'Corta y cordial',
        text: `${greeting} ¡Gracias por tu mensaje! Quedamos muy atentos para ayudarte en lo que necesites 🙌`
      }
    ];
  }

  /**
   * Construye el prompt para Gemini / LLM para respuestas contextuales
   */
  buildInboxReplyPrompt({ type, text, customerName, platform, profile, postCaption, conversationHistory }) {
    const isComment = type === 'comment';
    const channelName = platform === 'facebook' ? 'Facebook' : 'Instagram';
    const commenter = customerName || 'un seguidor';

    let historyText = '- Sin mensajes previos';
    if (conversationHistory && conversationHistory.length > 0) {
      historyText = conversationHistory.map(m => {
        const sender = m.sender_name || (m.sender_type === 'page' ? 'Nosotros' : 'Cliente');
        return `- ${sender}: ${m.message_text}`;
      }).join('\n');
    }

    let ctaBadge = 'Llamado a la acción';
    if (profile.id === 'campina') {
      ctaBadge = 'WhatsApp / Reservas';
    } else if (profile.id === 'kmarket') {
      ctaBadge = 'Visítanos en Algarrobo';
    }

    const contextSection = isComment
      ? `CONTEXTO DE LA PUBLICACIÓN DONDE SE HIZO EL COMENTARIO:\n- Texto del Post (Caption): "${postCaption || 'Publicación en redes sociales sobre novedades de la marca'}"`
      : `HISTORIAL RECIENTE DE LA CONVERSACIÓN:\n${historyText}`;

    const businessKnowledge = profile.id === 'campina'
      ? profile.knowledge
      : `Negocio: ${profile.name}\nUbicación / Datos: ${profile.address || 'Algarrobo, Chile'}\nEspecialidad: ${profile.specialty || 'Comercio local'}\nReglas críticas:\n${profile.rules.join('\n')}`;

    const targetTypeStr = isComment ? 'un COMENTARIO en una publicación' : 'un MENSAJE DIRECTO (DM)';

    return `Eres el Community Manager y Asistente de Atención al Cliente de "${profile.name}" en ${channelName}.
Tu objetivo es sugerir respuestas impecables, cordiales, atractivas, humanas y vendedoras para ${targetTypeStr}.

DATOS OFICIALES DEL NEGOCIO:
${businessKnowledge}

${contextSection}

MENSAJE O PREGUNTA DEL CLIENTE (${commenter}):
"${text || 'Hola'}"

INSTRUCCIONES CLAVE:
1. Responde de forma precisa a lo que pregunta o comenta el cliente, relacionándolo directamente con el contenido de la publicación y las políticas reales del negocio.
2. Si es Cabañas La Campiña: NUNCA inventes tinajas ni wifi. Para reservas/precios exactos refiere cordialmente al WhatsApp +56 9 7900 4253 o www.cabanaslacampina.cl.
3. Si es Kmarket Algarrobo: Menciona que nos encontramos en El Boldo 366, local 13, Espacio Algarrobo, o resuelve con entusiasmo la duda sobre el snack/ramen/bebida coreana.
4. Genera exactamente 3 opciones estilizadas y listas para enviar:
   - Opción 1: "Recomendada" -> Cálida, empática, resolutiva y con 1-2 emojis adecuados.
   - Opción 2: "Comercial / Llamado a la acción" -> Enfocada en invitar a visitar la tienda o escribir al WhatsApp / DM.
   - Opción 3: "Corta y Rápida" -> 1 o 2 oraciones breves, fresca y directa.

IMPORTANTE: Devuelve ÚNICAMENTE un array JSON válido con la siguiente estructura exacta (sin markdown de código adicional ni explicaciones):
[
  {
    "id": "opt_rec",
    "badge": "Recomendada",
    "tone": "Cálida y resolutiva",
    "text": "..."
  },
  {
    "id": "opt_cta",
    "badge": "${ctaBadge}",
    "tone": "Comercial con CTA",
    "text": "..."
  },
  {
    "id": "opt_quick",
    "badge": "Rápida",
    "tone": "Corta y directa",
    "text": "..."
  }
]`;
  }

  /**
   * Genera respuestas contextuales y estilizadas para Inbox (DMs) y Comentarios
   */
  async generateInboxReplySuggestions({
    type = 'comment',
    text = '',
    customerName = 'Cliente',
    platform = 'instagram',
    accountName = '',
    accountId = '',
    postCaption = '',
    postPermalink = '',
    conversationHistory = []
  }) {
    const profile = this.getBusinessProfile(accountName, accountId);
    const apiKey = this.getApiKey();

    if (apiKey) {
      try {
        const prompt = this.buildInboxReplyPrompt({
          type,
          text,
          customerName,
          platform,
          profile,
          postCaption,
          conversationHistory
        });

        const uniqueModels = sanitizeGeminiModels(getSetting('ai_model'));

        for (const m of uniqueModels) {
          try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
            const res = await axios.post(
              url,
              {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                  responseMimeType: 'application/json',
                  temperature: 0.6,
                  maxOutputTokens: 1024
                }
              },
              { timeout: 9000 }
            );

            const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (rawText) {
              let clean = rawText.trim();
              if (clean.startsWith('```json')) clean = clean.slice(7);
              if (clean.startsWith('```')) clean = clean.slice(3);
              if (clean.endsWith('```')) clean = clean.slice(0, -3);
              clean = clean.trim();

              const parsed = JSON.parse(clean);
              if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].text) {
                return {
                  success: true,
                  source: 'ai_model',
                  model: m,
                  businessProfile: {
                    id: profile.id,
                    name: profile.name,
                    tag: profile.tag,
                    emoji: profile.emoji
                  },
                  suggestions: parsed
                };
              }
            }
          } catch (mErr) {
            console.warn(`[AI Inbox Reply] Falló modelo ${m}:`, mErr.message);
          }
        }
      } catch (err) {
        console.warn('[AI Inbox Reply] Error llamando a Gemini, aplicando generador local enriquecido:', err.message);
      }
    }

    // Fallback enriquecido garantizado
    const localSuggestions = this.generateLocalInboxSuggestions({
      type,
      text,
      customerName,
      platform,
      profile,
      postCaption
    });

    return {
      success: true,
      source: 'smart_local',
      businessProfile: {
        id: profile.id,
        name: profile.name,
        tag: profile.tag,
        emoji: profile.emoji
      },
      suggestions: localSuggestions
    };
  }
}

module.exports = new AIService();



