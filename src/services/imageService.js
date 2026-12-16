const sharp = require('sharp');
const path = require('path');
const fs = require('fs');

class ImageService {
  constructor() {
    this.uploadsDir = path.join(__dirname, '../../uploads');
    this.watermarksDir = path.join(this.uploadsDir, 'watermarks');
    this.processedDir = path.join(this.uploadsDir, 'processed');

    [this.uploadsDir, this.watermarksDir, this.processedDir].forEach(dir => {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    });
  }

  /**
   * Meta (sobre todo Instagram) solo acepta bien JPEG/PNG: una imagen WebP, AVIF, HEIC, TIFF o BMP
   * falla con "Only photo or video can be accepted as media type" / "Missing or invalid image file".
   * Si la imagen local es de otro formato, devuelve la ruta pública (/uploads/processed/...) de una copia JPEG;
   * si ya es compatible, remota o no existe, devuelve la misma URL sin tocar nada.
   */
  async ensureMetaImageFormat(mediaUrl) {
    if (typeof mediaUrl !== 'string' || !mediaUrl || /^https?:\/\//i.test(mediaUrl)) return mediaUrl;
    const clean = mediaUrl.split('?')[0].split('#')[0];
    if (!/\.(webp|avif|heic|heif|tiff?|bmp)$/i.test(clean)) return mediaUrl;

    const rel = clean.replace(/^\/+/, '');
    const abs = path.resolve(path.join(__dirname, '../../', rel));
    if (!abs.startsWith(path.resolve(this.uploadsDir) + path.sep) || !fs.existsSync(abs)) return mediaUrl;

    const outName = `meta_${path.basename(abs, path.extname(abs))}.jpg`;
    const outPath = path.join(this.processedDir, outName);
    if (!fs.existsSync(outPath)) {
      await sharp(abs)
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 92, mozjpeg: true })
        .toFile(outPath);
    }
    return `/uploads/processed/${outName}`;
  }

  /**
   * Obtiene metadatos de una imagen (ancho, alto, formato, peso)
   */
  async getImageMetadata(inputPath) {
    const meta = await sharp(inputPath).metadata();
    const stats = fs.statSync(inputPath);
    return {
      width: meta.width,
      height: meta.height,
      format: meta.format,
      size: stats.size,
      aspectRatio: (meta.width / meta.height).toFixed(2)
    };
  }

  /**
   * Aplica un logotipo o marca de agua sobre una imagen base
   * @param {Object} options
   * @param {string} options.inputImagePath - Ruta a la imagen base
   * @param {string} options.watermarkPath - Ruta al logo PNG
   * @param {string} [options.position='bottom-right'] - 'bottom-right', 'bottom-left', 'top-right', 'top-left', 'center'
   * @param {number} [options.opacity=0.85] - Opacidad del logo (0.1 a 1.0)
   * @param {number} [options.scalePercent=18] - Porcentaje del ancho de la imagen para el logo
   * @param {number} [options.marginPercent=3] - Margen respecto al borde en porcentaje
   */
  async applyWatermark({
    inputImagePath,
    watermarkPath,
    position = 'bottom-right',
    opacity = 0.85,
    scalePercent = 18,
    marginPercent = 3,
    xPercent = null,
    yPercent = null
  }) {
    // 1. Resolver ruta de imagen base con soporte para URLs y rutas relativas
    let resolvedInputPath = inputImagePath;
    if (resolvedInputPath.startsWith('http://') || resolvedInputPath.startsWith('https://')) {
      try {
        const parsedUrl = new URL(resolvedInputPath);
        resolvedInputPath = path.join(__dirname, '../../', parsedUrl.pathname.replace(/^\/+/, ''));
      } catch (_) {}
    } else if (!path.isAbsolute(resolvedInputPath)) {
      resolvedInputPath = path.join(__dirname, '../../', resolvedInputPath.replace(/^\/+/, ''));
    }

    if (!fs.existsSync(resolvedInputPath)) {
      const baseFilename = path.basename(resolvedInputPath);
      const candidates = [
        path.join(this.processedDir, baseFilename),
        path.join(this.uploadsDir, baseFilename),
        path.join(this.uploadsDir, 'generated', baseFilename),
        path.join(this.uploadsDir, 'media', baseFilename),
        path.join(this.uploadsDir, 'watermarks', baseFilename)
      ];
      const found = candidates.find(c => fs.existsSync(c));
      if (found) {
        resolvedInputPath = found;
      } else {
        throw new Error(`La imagen base no existe: ${inputImagePath}`);
      }
    }

    // 2. Resolver ruta de marca de agua / logotipo
    let resolvedWatermarkPath = watermarkPath;
    if (!path.isAbsolute(resolvedWatermarkPath)) {
      resolvedWatermarkPath = path.join(__dirname, '../../', resolvedWatermarkPath.replace(/^\/+/, ''));
    }
    if (!fs.existsSync(resolvedWatermarkPath)) {
      const fallbackWm = path.join(__dirname, '../../uploads/watermarks', path.basename(resolvedWatermarkPath));
      if (fs.existsSync(fallbackWm)) {
        resolvedWatermarkPath = fallbackWm;
      } else {
        throw new Error(`El logotipo/marca de agua no existe: ${watermarkPath}`);
      }
    }

    const baseMeta = await sharp(resolvedInputPath).metadata();
    const baseWidth = baseMeta.width;
    const baseHeight = baseMeta.height;

    // Calcular tamaño proporcional del logo
    const targetLogoWidth = Math.max(30, Math.round(baseWidth * (scalePercent / 100)));
    const margin = Math.round(baseWidth * (marginPercent / 100));

    // Redimensionar logo y asegurar canal alpha
    let logoBuffer = await sharp(watermarkPath)
      .resize({ width: targetLogoWidth, fit: 'inside' })
      .ensureAlpha()
      .toBuffer();

    // Aplicar opacidad real con multiplicación de canal alpha si opacity < 1
    const parsedOpacity = Number(opacity);
    if (!isNaN(parsedOpacity) && parsedOpacity < 1 && parsedOpacity > 0) {
      const alphaVal = Math.max(0, Math.min(255, Math.round(parsedOpacity * 255)));
      const alphaMask = Buffer.from([255, 255, 255, alphaVal]);
      logoBuffer = await sharp(logoBuffer)
        .composite([{ input: alphaMask, raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'dest-in' }])
        .png()
        .toBuffer();
    }

    const logoMeta = await sharp(logoBuffer).metadata();
    const logoWidth = logoMeta.width;
    const logoHeight = logoMeta.height;

    // Calcular coordenadas [left, top]
    let left = margin;
    let top = margin;

    if (xPercent !== null && xPercent !== undefined && yPercent !== null && yPercent !== undefined) {
      left = Math.round(baseWidth * (Number(xPercent) / 100));
      top = Math.round(baseHeight * (Number(yPercent) / 100));
    } else {
      switch (position) {
        case 'top-left':
          left = margin;
          top = margin;
          break;
        case 'top-right':
          left = baseWidth - logoWidth - margin;
          top = margin;
          break;
        case 'bottom-left':
          left = margin;
          top = baseHeight - logoHeight - margin;
          break;
        case 'center':
          left = Math.round((baseWidth - logoWidth) / 2);
          top = Math.round((baseHeight - logoHeight) / 2);
          break;
        case 'bottom-right':
        default:
          left = baseWidth - logoWidth - margin;
          top = baseHeight - logoHeight - margin;
          break;
      }
    }

    // Asegurar que no quede fuera de los límites
    left = Math.max(0, Math.min(left, baseWidth - logoWidth));
    top = Math.max(0, Math.min(top, baseHeight - logoHeight));

    // Generar archivo de salida único
    const outputFilename = `wm_${Date.now()}_${path.basename(inputImagePath)}`;
    const outputPath = path.join(this.processedDir, outputFilename);

    // Crear sombra suave y realista bajo el logo (estilo sticker comercial integrado)
    const compositeLayers = [];
    if (parsedOpacity > 0.35) {
      try {
        const shadowBuffer = await sharp(logoBuffer)
          .ensureAlpha()
          .linear(0, 0)
          .blur(Math.max(3, Math.round(targetLogoWidth * 0.025)))
          .png()
          .toBuffer();

        compositeLayers.push({
          input: shadowBuffer,
          top: Math.min(baseHeight - logoHeight, Math.round(top + Math.max(2, Math.round(targetLogoWidth * 0.015)))),
          left: Math.min(baseWidth - logoWidth, Math.round(left + Math.max(1, Math.round(targetLogoWidth * 0.01)))),
          blend: 'over'
        });
      } catch (sErr) {
        console.warn('No se pudo generar sombra de marca de agua:', sErr.message);
      }
    }

    compositeLayers.push({
      input: logoBuffer,
      top: Math.round(top),
      left: Math.round(left),
      blend: 'over'
    });

    await sharp(resolvedInputPath)
      .composite(compositeLayers)
      .jpeg({ quality: 92 })
      .toFile(outputPath);

    return {
      outputPath,
      filename: outputFilename,
      relativeUrl: `/uploads/processed/${outputFilename}`,
      width: baseWidth,
      height: baseHeight
    };
  }

  /**
   * Ajusta el formato de una imagen para redes sociales (1:1, 4:5, 9:16)
   */
  async formatForSocialMedia(inputImagePath, preset = 'square') {
    let targetWidth = 1080;
    let targetHeight = 1080;

    if (preset === 'portrait' || preset === 'feed-4-5') {
      targetWidth = 1080;
      targetHeight = 1350; // Instagram Portrait 4:5
    } else if (preset === 'story' || preset === 'reel' || preset === '9-16') {
      targetWidth = 1080;
      targetHeight = 1920; // Instagram Story / Reel 9:16
    }

    const outputFilename = `fit_${preset}_${Date.now()}_${path.basename(inputImagePath)}`;
    const outputPath = path.join(this.processedDir, outputFilename);

    await sharp(inputImagePath)
      .resize(targetWidth, targetHeight, {
        fit: 'contain',
        background: { r: 15, g: 23, b: 42, alpha: 1 } // Fondo oscuro refinado
      })
      .jpeg({ quality: 90 })
      .toFile(outputPath);

    return {
      outputPath,
      filename: outputFilename,
      relativeUrl: `/uploads/processed/${outputFilename}`
    };
  }

  /**
   * Crea una imagen vertical 9:16 (1080x1920) estilo Historia a partir de un post
   * con fondo artístico difuminado y el post centrado listo para Instagram / Facebook Story.
   * NOTA CLAVE: La imagen del post ya contiene su logotipo oficial de marca incorporado al crearse;
   * por diseño, esta función NUNCA superpone ningún logo adicional ni ajeno para evitar duplicados.
   */
  async createStoryCard({ inputImagePath, brandName = '', caption = '', extraLayers = [] }) {
    let inputBuffer = null;
    let baseName = 'story';

    if (inputImagePath.startsWith('http://') || inputImagePath.startsWith('https://')) {
      const axios = require('axios');
      const resp = await axios.get(inputImagePath, { responseType: 'arraybuffer' });
      inputBuffer = Buffer.from(resp.data);
      baseName = 'remote_post';
    } else {
      if (!fs.existsSync(inputImagePath)) {
        throw new Error(`La imagen no existe: ${inputImagePath}`);
      }
      inputBuffer = fs.readFileSync(inputImagePath);
      baseName = path.basename(inputImagePath, path.extname(inputImagePath));
    }

    const storyWidth = 1080;
    const storyHeight = 1920;

    const meta = await sharp(inputBuffer).metadata();
    if (meta.width === storyWidth && meta.height === storyHeight) {
      if (typeof inputImagePath === 'string' && inputImagePath.replace(/\\/g, '/').includes('/uploads/processed/story_')) {
        return {
          outputPath: inputImagePath,
          filename: path.basename(inputImagePath),
          // Siempre ruta pública relativa: si llega una ruta absoluta del disco (/var/www/...), devolverla
          // tal cual rompe la URL que Meta descarga (404) en los reintentos del agendador.
          relativeUrl: `/uploads/processed/${path.basename(inputImagePath)}`
        };
      }
    }

    // 1. Crear fondo difuminado 1080x1920
    const bgBuffer = await sharp(inputBuffer)
      .resize(storyWidth, storyHeight, { fit: 'cover' })
      .blur(25)
      .modulate({ brightness: 0.6 })
      .toBuffer();

    // 2. Redimensionar la imagen del post para centrarla dentro del espacio 16:9 sin recortar
    const postBuffer = await sharp(inputBuffer)
      .resize(920, 1300, { fit: 'inside' })
      .toBuffer();

    const postMeta = await sharp(postBuffer).metadata();
    const captionBox = await this._buildStoryCaptionBox(caption, postMeta.width);
    const groupHeight = postMeta.height + (captionBox ? captionBox.height : 0);
    const left = Math.round((storyWidth - postMeta.width) / 2);
    const top = Math.round((storyHeight - groupHeight) / 2);

    // Máscara con esquinas redondeadas estilo Instagram Story Share
    const radius = 24;
    const maskSvg = Buffer.from(
      captionBox
        ? `<svg width="${postMeta.width}" height="${postMeta.height}"><path d="M0 ${radius}a${radius} ${radius} 0 0 1 ${radius} -${radius}H${postMeta.width - radius}a${radius} ${radius} 0 0 1 ${radius} ${radius}V${postMeta.height}H0Z" fill="white"/></svg>`
        : `<svg width="${postMeta.width}" height="${postMeta.height}"><rect x="0" y="0" width="${postMeta.width}" height="${postMeta.height}" rx="${radius}" ry="${radius}" fill="white"/></svg>`
    );

    const roundedPost = await sharp(postBuffer)
      .composite([{ input: maskSvg, blend: 'dest-in' }])
      .png()
      .toBuffer();

    const shadowMargin = 15;
    const shadowSvg = Buffer.from(
      `<svg width="${postMeta.width + shadowMargin * 2}" height="${postMeta.height + shadowMargin * 2}">
        <defs>
          <filter id="storyCardShadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="10" stdDeviation="15" flood-color="#000000" flood-opacity="0.55"/>
          </filter>
        </defs>
        <rect x="${shadowMargin}" y="${shadowMargin}" width="${postMeta.width}" height="${postMeta.height}" rx="${radius}" ry="${radius}" fill="rgba(0,0,0,0.3)" filter="url(#storyCardShadow)"/>
        <rect x="${shadowMargin}" y="${shadowMargin}" width="${postMeta.width}" height="${postMeta.height}" rx="${radius}" ry="${radius}" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
      </svg>`
    );

    const outputFilename = `story_${Date.now()}_${baseName.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`;
    const outputPath = path.join(this.processedDir, outputFilename);

    const layers = [
      { input: shadowSvg, top: top - shadowMargin, left: left - shadowMargin, blend: 'over' },
      { input: roundedPost, top: top, left: left, blend: 'over' }
    ];

    if (captionBox) layers.push({ input: captionBox.buffer, left, top: top + postMeta.height, blend: 'over' });
    layers.push(...extraLayers);

    await sharp(bgBuffer)
      .composite(layers)
      .jpeg({ quality: 95 })
      .toFile(outputPath);

    return {
      outputPath,
      filename: outputFilename,
      relativeUrl: `/uploads/processed/${outputFilename}`
    };
  }

  /**
   * Cuadro blanco pegado al borde inferior de la imagen (estilo texto de historia de Instagram).
   * Devuelve { buffer, width, height } o null si no hay texto.
   */
  async _buildStoryCaptionBox(caption, postWidth, radius = 24) {
    const text = String(caption || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const fontfile = path.resolve(__dirname, '../../assets/fonts/Montserrat-Medium.ttf');
    const padX = 44;
    const padY = 34;

    const textBuf = await sharp({
      text: {
        text: `<span foreground="#262626" size="31000">${esc(text)}</span>`,
        font: 'Montserrat Medium',
        fontfile,
        rgba: true,
        width: postWidth - padX * 2,
        align: 'centre',
        wrap: 'word'
      }
    }).png().toBuffer();
    const tm = await sharp(textBuf).metadata();

    const boxH = tm.height + padY * 2;
    // Rectángulo con solo las esquinas inferiores redondeadas
    const boxSvg = Buffer.from(
      `<svg width="${postWidth}" height="${boxH}"><path d="M0 0H${postWidth}V${boxH - radius}a${radius} ${radius} 0 0 1 -${radius} ${radius}H${radius}a${radius} ${radius} 0 0 1 -${radius} -${radius}Z" fill="#ffffff"/></svg>`
    );
    const buffer = await sharp(boxSvg)
      .composite([{ input: textBuf, left: Math.round((postWidth - tm.width) / 2), top: padY }])
      .png()
      .toBuffer();
    return { buffer, width: postWidth, height: boxH };
  }

  /**
   * Genera un póster publicitario profesional vertical 4:5 (1080x1350)
   * Realza la foto del producto, añade fondo envolvente difuminado y monta tipografía publicitaria vectorial nítida
   */
  async createAdvertisingPoster({
    inputImagePath,
    headline = 'PRODUCTO DESTACADO',
    badgeText = '',
    subline = '',
    features = [],
    ctaText = '',
    brandName = ''
  }) {
    let inputBuffer = null;
    let baseName = 'poster';

    if (inputImagePath.startsWith('http://') || inputImagePath.startsWith('https://')) {
      const axios = require('axios');
      const resp = await axios.get(inputImagePath, { responseType: 'arraybuffer' });
      inputBuffer = Buffer.from(resp.data);
      baseName = 'remote_product';
    } else {
      const absPath = path.isAbsolute(inputImagePath) ? inputImagePath : path.join(__dirname, '../../', inputImagePath.replace(/^\/+/, ''));
      if (!fs.existsSync(absPath)) {
        throw new Error(`La imagen no existe: ${absPath}`);
      }
      inputBuffer = fs.readFileSync(absPath);
      baseName = path.basename(absPath, path.extname(absPath));
    }

    const width = 1080;
    const height = 1350; // Proporción 4:5 vertical ideal para Instagram

    const isCampina = (brandName || '').toLowerCase().includes('campiña') || (brandName || '').toLowerCase().includes('cabaña');

    // 1. Fondo difuminado con realce de atmósfera
    const bgBuffer = await sharp(inputBuffer)
      .resize(width, height, { fit: 'cover' })
      .blur(35)
      .modulate({ brightness: 0.42, saturation: 1.25 })
      .toBuffer();

    // 2. Foto principal del producto/cabaña centrada y optimizada
    const maxProductWidth = 920;
    const maxProductHeight = 840;
    const productBuffer = await sharp(inputBuffer)
      .resize(maxProductWidth, maxProductHeight, { fit: 'inside' })
      .modulate({ brightness: 1.06, saturation: 1.15 })
      .toBuffer();

    const prodMeta = await sharp(productBuffer).metadata();
    const prodLeft = Math.round((width - prodMeta.width) / 2);
    const prodTop = 235;

    // Colores de marca
    const accentGradStart = isCampina ? '#10B981' : '#F59E0B';
    const accentGradEnd = isCampina ? '#059669' : '#EA580C';
    const badgeStroke = isCampina ? '#10B981' : '#F59E0B';
    const badgeTextFill = isCampina ? '#6EE7B7' : '#FBBF24';

    const defaultBadge = isCampina ? '🌲 CABAÑAS LA CAMPIÑA · ALGARROBO' : '🇰🇷 K-FOOD EXCLUSIVO EN ALGARROBO';
    const finalBadge = (badgeText || defaultBadge).toUpperCase();

    const defaultCta = isCampina
      ? '📲 Reservas WhatsApp: +56 9 7900 4253 · Algarrobo'
      : '📍 El Boldo 366, Local 13 · Espacio Algarrobo';
    const finalCta = ctaText || defaultCta;

    // Renderizado de pastillas de características
    let featuresXml = '';
    const safeFeatures = features && features.length > 0 ? features.slice(0, 3) : (
      isCampina
        ? ['🔥 Quincho en Terraza', '🌲 Áreas Verdes', '✨ Desconexión']
        : ['🍦 Suave & Cremoso', '🐟 100% Coreano', '❄️ ¡Bien Frío!']
    );

    const pillWidth = 200;
    const totalPillsWidth = safeFeatures.length * (pillWidth + 16);
    const startX = Math.round((width - totalPillsWidth) / 2);

    featuresXml = safeFeatures.map((f, i) => {
      const px = startX + i * (pillWidth + 16);
      return `
        <g transform="translate(${px}, ${height - 145})">
          <rect x="0" y="-18" width="${pillWidth}" height="36" rx="18" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.32)" stroke-width="1.5"/>
          <text x="${pillWidth / 2}" y="6" font-family="'Segoe UI', Roboto, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF" text-anchor="middle">
            ${f.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}
          </text>
        </g>
      `;
    }).join('');

    const safeHeadline = (headline || 'PRODUCTO DESTACADO')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeSubline = (subline || (isCampina ? 'Vive una experiencia única en el Litoral Central' : 'El auténtico sabor importado que tienes que probar'))
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // 3. Capa vectorial SVG con sombras y tipografía
    const svgOverlay = `
      <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="topShadow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#000000" stop-opacity="0.88"/>
            <stop offset="60%" stop-color="#000000" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="bottomShadow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
            <stop offset="40%" stop-color="#000000" stop-opacity="0.65"/>
            <stop offset="100%" stop-color="#000000" stop-opacity="0.95"/>
          </linearGradient>
          <linearGradient id="ctaGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="${accentGradStart}"/>
            <stop offset="100%" stop-color="${accentGradEnd}"/>
          </linearGradient>
        </defs>

        <!-- Sombra superior para legibilidad -->
        <rect x="0" y="0" width="${width}" height="280" fill="url(#topShadow)"/>

        <!-- Sombra inferior para textos -->
        <rect x="0" y="${height - 390}" width="${width}" height="390" fill="url(#bottomShadow)"/>

        <!-- Pastilla Badge Superior -->
        <g transform="translate(${width / 2}, 65)">
          <rect x="-260" y="-22" width="520" height="44" rx="22" fill="#111827" stroke="${badgeStroke}" stroke-width="2.5"/>
          <text x="0" y="7" font-family="'Segoe UI', Roboto, sans-serif" font-size="19" font-weight="900" fill="${badgeTextFill}" text-anchor="middle" letter-spacing="1.5">
            ${finalBadge}
          </text>
        </g>

        <!-- Titular Principal Superior -->
        <text x="${width / 2}" y="172" font-family="'Segoe UI', Impact, Arial, sans-serif" font-size="50" font-weight="900" fill="#FFFFFF" text-anchor="middle" letter-spacing="1.5">
          ${safeHeadline}
        </text>

        <!-- Borde sutil del producto -->
        <rect x="${prodLeft - 6}" y="${prodTop - 6}" width="${prodMeta.width + 12}" height="${prodMeta.height + 12}" rx="14" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>

        <!-- Subtítulo inferior -->
        <text x="${width / 2}" y="${height - 200}" font-family="'Segoe UI', Roboto, sans-serif" font-size="28" font-weight="700" fill="#F3F4F6" text-anchor="middle">
          ${safeSubline}
        </text>

        <!-- Pastillas de características -->
        ${featuresXml}

        <!-- Barra inferior CTA -->
        <g transform="translate(0, ${height - 75})">
          <rect x="0" y="0" width="${width}" height="75" fill="url(#ctaGrad)"/>
          <text x="${width / 2}" y="47" font-family="'Segoe UI', Roboto, sans-serif" font-size="24" font-weight="900" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.8">
            ${finalCta.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}
          </text>
        </g>
      </svg>
    `;

    const svgBuffer = Buffer.from(svgOverlay);

    const outputFilename = `poster_4x5_${Date.now()}_${baseName.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`;
    const outputPath = path.join(this.processedDir, outputFilename);

    await sharp(bgBuffer)
      .composite([
        {
          input: productBuffer,
          top: prodTop,
          left: prodLeft
        },
        {
          input: svgBuffer,
          top: 0,
          left: 0
        }
      ])
      .jpeg({ quality: 92 })
      .toFile(outputPath);

    return {
      outputPath,
      filename: outputFilename,
      relativeUrl: `/uploads/processed/${outputFilename}`,
      width,
      height
    };
  }

  /**
   * Genera un Flyer Editorial 4:5 sobre una foto real (Especial para Cabañas La Campiña)
   * Inspirado en la estética sobria, tipografía limpia y jerarquía visual de canvas-design.
   */
  async createEditorialCampinaFlyer({
    inputImagePath,
    headline = 'DESCONEXIÓN TOTAL',
    subline = 'Quinchos privados • Cabañas familiares y suites • Algarrobo',
    badgeText = 'CABAÑAS LA CAMPIÑA • ALGARROBO',
    style = 'editorial',
    typographyStyle = 'rustic_timber',
    brandTreatment = 'auto',
    colorPalette = 'auto'
  }) {
    if (!fs.existsSync(inputImagePath)) {
      throw new Error(`La imagen base no existe: ${inputImagePath}`);
    }

    const width = 1080;
    const height = 1350; // Relación 4:5 ideal para Feed de Instagram

    // 1. Redimensionar y ajustar la foto real a 1080x1350 con recorte inteligente centrado
    const basePhotoBuffer = await sharp(inputImagePath)
      .resize(width, height, { fit: 'cover', position: 'center' })
      .toBuffer();

    const safeHeadline = (headline || 'DESCONEXIÓN EN LA NATURALEZA')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeSubline = (subline || 'Quinchos privados • Bosque de pinos • Desconexión familiar')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeBadge = (badgeText || 'CABAÑAS LA CAMPIÑA • ALGARROBO')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // 2. Configuración específica según estilo tipográfico seleccionado
    const chosenStyle = typographyStyle || (style === 'rustic' ? 'rustic_timber' : (style === 'nature' ? 'natgeo_adventure' : 'kinfolk_luxury'));
    const isPatriaTopic = chosenStyle === 'patria_heritage' || safeHeadline.includes('18') || safeHeadline.toLowerCase().includes('patria');
    const activePalette = (!colorPalette || colorPalette === 'auto')
      ? (isPatriaTopic ? 'patria_chilena' : (chosenStyle === 'kinfolk_luxury' ? 'kinfolk_ivory' : (chosenStyle === 'rustic_timber' ? 'fuego_quincho' : 'tierra_bosque')))
      : colorPalette;

    const activeTreatment = (!brandTreatment || brandTreatment === 'auto')
      ? (activePalette === 'kinfolk_ivory' ? 'gold_foil' : (activePalette === 'patria_chilena' || activePalette === 'fuego_quincho' ? 'brush_stroke' : 'editorial_lockup'))
      : brandTreatment;
    
    let titleFont = "'Instrument Serif', 'Georgia', 'Playfair Display', serif";
    let titleSize = 60;
    let titleWeight = 700;
    let titleLetterSpacing = '2px';
    let titleColor = '#FFFFFF';
    let badgeBorder = 'rgba(255, 255, 255, 0.35)';
    let dividerColor = 'rgba(255, 255, 255, 0.45)';
    let filterDefs = '';
    let filterAttr = 'filter="url(#subtleGlow)"';

    if (chosenStyle === 'rustic_timber') {
      titleFont = "'Cinzel Decorative', 'Cinzel', 'Georgia', serif";
      titleSize = 54;
      titleWeight = 800;
      titleLetterSpacing = '2.5px';
      titleColor = '#FFF8EE';
      badgeBorder = 'rgba(217, 119, 6, 0.6)';
      dividerColor = 'rgba(217, 119, 6, 0.7)';
      filterDefs = `
        <filter id="timberShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#220D00" flood-opacity="0.95"/>
          <feDropShadow dx="0" dy="1" stdDeviation="1" flood-color="#000000" flood-opacity="0.9"/>
        </filter>
      `;
      filterAttr = 'filter="url(#timberShadow)"';
    } else if (chosenStyle === 'kinfolk_luxury') {
      titleFont = "'Instrument Serif', 'Playfair Display', 'Bodoni MT', serif";
      titleSize = 64;
      titleWeight = 400;
      titleLetterSpacing = '3.5px';
      titleColor = '#FFFFFF';
      badgeBorder = 'rgba(255, 255, 255, 0.4)';
      dividerColor = 'rgba(255, 255, 255, 0.55)';
      filterDefs = `
        <filter id="luxuryGlow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="2" stdDeviation="6" flood-color="#000000" flood-opacity="0.85"/>
        </filter>
      `;
      filterAttr = 'filter="url(#luxuryGlow)"';
    } else if (chosenStyle === 'natgeo_adventure') {
      titleFont = "'Outfit', 'Impact', 'Arial Black', sans-serif";
      titleSize = 66;
      titleWeight = 900;
      titleLetterSpacing = '0.5px';
      titleColor = '#FFFFFF';
      badgeBorder = 'rgba(16, 185, 129, 0.7)';
      dividerColor = 'rgba(16, 185, 129, 0.85)';
      filterDefs = `
        <filter id="deepSolidShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#000000" flood-opacity="0.95"/>
        </filter>
      `;
      filterAttr = 'filter="url(#deepSolidShadow)"';
    } else if (chosenStyle === 'botanical_minimal') {
      titleFont = "'Plus Jakarta Sans', 'Inter', 'Segoe UI', sans-serif";
      titleSize = 42;
      titleWeight = 300;
      titleLetterSpacing = '7px';
      titleColor = '#F8FAFC';
      badgeBorder = 'rgba(14, 165, 233, 0.5)';
      dividerColor = 'rgba(14, 165, 233, 0.6)';
      filterDefs = `
        <filter id="zenGlow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.75"/>
        </filter>
      `;
      filterAttr = 'filter="url(#zenGlow)"';
    } else if (chosenStyle === 'patria_heritage') {
      titleFont = "'Cinzel', 'Playfair Display', serif";
      titleSize = 56;
      titleWeight = 800;
      titleLetterSpacing = '2.5px';
      titleColor = '#FFF7ED';
      badgeBorder = 'rgba(185, 28, 28, 0.75)';
      dividerColor = 'rgba(185, 28, 28, 0.85)';
      filterDefs = `
        <filter id="heritageShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#1A0000" flood-opacity="0.9"/>
        </filter>
      `;
      filterAttr = 'filter="url(#heritageShadow)"';
    }

    // Configuración de Paleta Cromática y Acentos
    let brushStops = `
      <stop offset="0%" stop-color="#DC2626" stop-opacity="0.90"/>
      <stop offset="50%" stop-color="#EA580C" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.85"/>
    `;

    if (activePalette === 'patria_chilena') {
      titleColor = '#FFFDF5';
      badgeBorder = 'rgba(185, 28, 28, 0.80)';
      dividerColor = 'rgba(185, 28, 28, 0.90)';
      brushStops = `
        <stop offset="0%" stop-color="#B91C1C" stop-opacity="0.95"/>
        <stop offset="55%" stop-color="#991B1B" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="#1E293B" stop-opacity="0.92"/>
      `;
    } else if (activePalette === 'tierra_bosque') {
      titleColor = '#F1F5F9';
      badgeBorder = 'rgba(34, 197, 94, 0.65)';
      dividerColor = 'rgba(34, 197, 94, 0.85)';
      brushStops = `
        <stop offset="0%" stop-color="#14532D" stop-opacity="0.92"/>
        <stop offset="60%" stop-color="#166534" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="#78350F" stop-opacity="0.88"/>
      `;
    } else if (activePalette === 'fuego_quincho') {
      titleColor = '#FFFBEB';
      badgeBorder = 'rgba(234, 88, 12, 0.75)';
      dividerColor = 'rgba(234, 88, 12, 0.85)';
      brushStops = `
        <stop offset="0%" stop-color="#EA580C" stop-opacity="0.95"/>
        <stop offset="50%" stop-color="#D97706" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="#1C1917" stop-opacity="0.90"/>
      `;
    } else if (activeTreatment === 'gold_foil') {
      titleColor = 'url(#goldFoilGrad)';
      badgeBorder = 'rgba(212, 175, 55, 0.65)';
      dividerColor = 'rgba(212, 175, 55, 0.85)';
    } else if (activeTreatment === 'timber_burn') {
      titleColor = 'url(#timberGrad)';
      badgeBorder = 'rgba(217, 119, 6, 0.65)';
      dividerColor = 'rgba(217, 119, 6, 0.75)';
    }

    // Trazo de apoyo gráfico según tratamiento
    let brushStrokeSvg = '';
    if (activeTreatment === 'brush_stroke') {
      brushStrokeSvg = `
        <!-- Trazo gestual orgánico de autor (Dynamic Brush Ribbon) -->
        <path d="M -180 18 C -100 10, 60 22, 180 12 C 150 28, 30 32, -160 30 Z" fill="url(#brushGrad)" opacity="0.9" filter="url(#subtleGlow)"/>
      `;
    }

    // Composición Dual-Weight para titulares de marca (ej: "18 EN PAREJA")
    const words = safeHeadline.trim().split(/\s+/);
    let headlineSvgContent = '';
    if (words.length > 1 && /^\d+$/.test(words[0])) {
      const numPart = words[0];
      const restPart = words.slice(1).join(' ').toUpperCase();
      const numColor = activePalette === 'patria_chilena' ? '#B91C1C' : (activeTreatment === 'gold_foil' ? 'url(#goldFoilGrad)' : '#FFF');
      headlineSvgContent = `
        <tspan font-size="${Math.round(titleSize * 1.3)}" font-weight="900" fill="${numColor}">${numPart} </tspan>
        <tspan font-size="${Math.round(titleSize * 0.88)}" font-weight="600" letter-spacing="4px" fill="${titleColor}">${restPart}</tspan>
      `;
    } else {
      headlineSvgContent = `<tspan>${safeHeadline.toUpperCase()}</tspan>`;
    }

    // 3. Crear overlay SVG vectorial de alta jerarquía visual (estilo revista Kinfolk / Canvas Design)
    const svgOverlay = `
      <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="topVignette" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#000000" stop-opacity="0.75"/>
            <stop offset="60%" stop-color="#000000" stop-opacity="0.20"/>
            <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="bottomVignette" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
            <stop offset="30%" stop-color="#050B0A" stop-opacity="0.55"/>
            <stop offset="65%" stop-color="#050B0A" stop-opacity="0.88"/>
            <stop offset="100%" stop-color="#020504" stop-opacity="0.98"/>
          </linearGradient>
          <linearGradient id="goldFoilGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#F7E08B"/>
            <stop offset="25%" stop-color="#D4AF37"/>
            <stop offset="50%" stop-color="#FFF8D6"/>
            <stop offset="75%" stop-color="#AA771C"/>
            <stop offset="100%" stop-color="#E5C158"/>
          </linearGradient>
          <linearGradient id="brushGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            ${brushStops}
          </linearGradient>
          <linearGradient id="timberGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#FEF3C7"/>
            <stop offset="55%" stop-color="#F59E0B"/>
            <stop offset="100%" stop-color="#92400E"/>
          </linearGradient>
          <filter id="subtleGlow" x="-10%" y="-10%" width="120%" height="120%">
            <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.8"/>
          </filter>
          ${filterDefs}
        </defs>

        <!-- Sombra superior para el badge -->
        <rect x="0" y="0" width="${width}" height="200" fill="url(#topVignette)"/>

        <!-- Sombra inferior profunda para jerarquía de texto -->
        <rect x="0" y="${height - 480}" width="${width}" height="480" fill="url(#bottomVignette)"/>

        <!-- Marco fino interior (Margen elegante de imprenta) -->
        <rect x="36" y="36" width="${width - 72}" height="${height - 72}" rx="6" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1.2"/>

        <!-- Badge Superior Sobrio -->
        <g transform="translate(${width / 2}, 80)">
          <rect x="-195" y="-17" width="390" height="34" rx="17" fill="rgba(15, 23, 42, 0.70)" stroke="${badgeBorder}" stroke-width="1.2"/>
          <text x="0" y="5" font-family="'Outfit', 'Segoe UI', sans-serif" font-size="12" font-weight="700" fill="#E2E8F0" text-anchor="middle" letter-spacing="3">
            ${safeBadge.toUpperCase()}
          </text>
        </g>

        <!-- Titular Principal Hero con máxima jerarquía visual y acabados de marca -->
        <g transform="translate(${width / 2}, ${height - 250})" ${filterAttr}>
          ${brushStrokeSvg}
          <text x="0" y="0" font-family="${titleFont}" font-size="${titleSize}" font-weight="${titleWeight}" fill="${titleColor}" text-anchor="middle" letter-spacing="${titleLetterSpacing}">
            ${headlineSvgContent}
          </text>
        </g>

        <!-- Línea divisoria minimalista -->
        <line x1="${width / 2 - 60}" y1="${height - 200}" x2="${width / 2 + 60}" y2="${height - 200}" stroke="${dividerColor}" stroke-width="1.5"/>

        <!-- Subtítulo editorial con respiro visual (1 sola línea limpia) -->
        <g transform="translate(${width / 2}, ${height - 150})">
          <text x="0" y="0" font-family="'Outfit', 'Segoe UI', sans-serif" font-size="22" font-weight="400" fill="#E2E8F0" text-anchor="middle" letter-spacing="1.2">
            ${safeSubline}
          </text>
        </g>

        <!-- Pie de flyer: Ubicación & WhatsApp Reservas -->
        <g transform="translate(${width / 2}, ${height - 85})">
          <text x="0" y="0" font-family="'Outfit', 'Segoe UI', sans-serif" font-size="14" font-weight="600" fill="#94A3B8" text-anchor="middle" letter-spacing="2">
            ALGARROBO, CHILE • RESERVAS WHATSAPP: +56 9 7900 4253
          </text>
        </g>
      </svg>
    `;

    const svgBuffer = Buffer.from(svgOverlay);
    const baseName = path.basename(inputImagePath, path.extname(inputImagePath));
    const outputFilename = `campina_flyer_${Date.now()}_${baseName.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`;
    const outputPath = path.join(this.processedDir, outputFilename);

    await sharp(basePhotoBuffer)
      .composite([{ input: svgBuffer, top: 0, left: 0 }])
      .jpeg({ quality: 95 })
      .toFile(outputPath);

    return {
      outputPath,
      filename: outputFilename,
      relativeUrl: `/uploads/processed/${outputFilename}`,
      width,
      height
    };
  }

  /**
   * Estampa una línea sutil de datos de contacto en la parte inferior de una imagen ya generada.
   * @param {Object} options
   * @param {string} options.inputImagePath - Ruta relativa (/uploads/...) o absoluta a la imagen
   * @param {string[]|string} options.lines - Array de líneas o elementos de contacto, o texto ya unido
   * @param {string} [options.fontPath] - Ruta al archivo de fuente TTF (default: Lato-Regular.ttf)
   */
  async stampContactLine({ inputImagePath, lines, fontPath, placement = null }) {
    if (!inputImagePath || typeof inputImagePath !== 'string' || !inputImagePath.trim()) {
      throw new Error('inputImagePath es requerido');
    }

    let cleanPath = inputImagePath.trim();
    if (cleanPath.startsWith('http://') || cleanPath.startsWith('https://')) {
      try {
        const parsed = new URL(cleanPath);
        cleanPath = parsed.pathname;
      } catch (_) {}
    }

    const uploadsRoot = path.resolve(__dirname, '../../uploads');
    let resolvedPath;
    if (path.isAbsolute(cleanPath)) {
      resolvedPath = path.resolve(cleanPath);
    } else {
      if (!cleanPath.startsWith('/uploads/') && !cleanPath.startsWith('uploads/')) {
        throw new Error('Ruta de imagen inválida: debe comenzar por /uploads/');
      }
      resolvedPath = path.resolve(path.join(__dirname, '../../', cleanPath.replace(/^\/+/, '')));
    }

    if (!resolvedPath.startsWith(uploadsRoot + path.sep) && resolvedPath !== uploadsRoot) {
      throw new Error('Ruta no permitida fuera de /uploads/');
    }

    if (!fs.existsSync(resolvedPath)) {
      throw new Error('La imagen especificada no existe en disco');
    }

    const fileStats = fs.statSync(resolvedPath);
    if (fileStats.size > 15 * 1024 * 1024) {
      throw new Error('La imagen excede el tamaño máximo permitido de 15 MB');
    }

    const resolvedFontPath = fontPath
      ? path.resolve(fontPath)
      : path.resolve(__dirname, '../../assets/fonts/Lato-Regular.ttf');

    if (!fs.existsSync(resolvedFontPath)) {
      throw new Error(`Archivo de fuente no encontrado: ${resolvedFontPath}`);
    }

    // Leer metadatos de la imagen base con sharp
    const baseMeta = await sharp(resolvedPath).metadata();
    const baseWidth = baseMeta.width;
    const baseHeight = baseMeta.height;

    // Calcular luminosidad media de la franja inferior (12% del alto) con sharp.stats()
    const stripHeight = Math.max(1, Math.round(baseHeight * 0.12));
    const stripTop = baseHeight - stripHeight;

    const clampN = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
    // Con ubicación libre se mide la luminosidad alrededor de donde irá el texto
    let statRegion = { left: 0, top: stripTop, width: baseWidth, height: stripHeight };
    if (placement) {
      const rw = Math.max(1, Math.round(baseWidth * 0.5));
      const rh = Math.max(1, Math.round(baseHeight * 0.1));
      statRegion = {
        left: clampN(Math.round(placement.x * baseWidth - rw / 2), 0, baseWidth - rw),
        top: clampN(Math.round(placement.y * baseHeight - rh / 2), 0, baseHeight - rh),
        width: rw,
        height: rh
      };
    }
    const stripStats = await sharp(resolvedPath)
      .extract(statRegion)
      .stats();

    const rMean = stripStats.channels[0]?.mean || 0;
    const gMean = stripStats.channels[1]?.mean || 0;
    const bMean = stripStats.channels[2]?.mean || 0;
    const luminosity = (0.2126 * rMean + 0.7152 * gMean + 0.0722 * bMean) / 255;

    const isDark = luminosity < 0.55;
    let textColor = isDark ? '#F6EEDF' : '#1F1A17';
    if (placement && placement.color === 'light') textColor = '#F6EEDF';
    if (placement && placement.color === 'dark') textColor = '#1F1A17';
    const veilColor = textColor === '#F6EEDF' ? '#000000' : '#FFFFFF';

    // Normalizar elementos de contacto recibidos
    let items = [];
    if (Array.isArray(lines)) {
      items = lines.map(l => String(l).trim()).filter(Boolean);
      if (items.length === 1 && items[0].includes('•')) {
        items = items[0].split(/\s*•\s*/).map(s => s.trim()).filter(Boolean);
      }
    } else if (typeof lines === 'string' && lines.trim()) {
      items = lines.split(/\s*•\s*/).map(s => s.trim()).filter(Boolean);
    }

    if (items.length === 0) {
      throw new Error('No se proporcionaron líneas de texto de contacto');
    }

    const escapeXml = (str) => String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const targetLetterHeight = Math.max(10, Math.round(baseHeight * 0.017));
    const maxTextWidth = Math.round(baseWidth * 0.86);

    // Intento 1: Una sola línea unida por '  •  '
    const singleLineText = items.join('  •  ');
    const singleMarkup = `<span foreground="${textColor}" letter_spacing="2200">${escapeXml(singleLineText)}</span>`;

    const singleRawBuffer = await sharp({
      text: {
        text: singleMarkup,
        font: 'Lato',
        fontfile: resolvedFontPath,
        rgba: true,
        dpi: 300,
        align: 'centre'
      }
    }).png().toBuffer();

    const singleMeta = await sharp(singleRawBuffer).metadata();
    const initialScale = targetLetterHeight / singleMeta.height;
    const scaledWidth = Math.round(singleMeta.width * initialScale);

    let finalTextBuffer = null;
    let finalWidth = 0;
    let finalHeight = 0;
    let renderedLines = [singleLineText];

    if (scaledWidth <= maxTextWidth) {
      // Cabe perfectamente en 1 línea a tamaño normal (1.7%)
      finalWidth = scaledWidth;
      finalHeight = targetLetterHeight;
      finalTextBuffer = await sharp(singleRawBuffer)
        .resize(finalWidth, finalHeight, { kernel: 'lanczos3' })
        .png()
        .toBuffer();
    } else {
      // Reducir hasta un 70% del tamaño para ver si cabe
      const minScale = initialScale * 0.70;
      const minWidth = Math.round(singleMeta.width * minScale);

      if (minWidth <= maxTextWidth) {
        // Cabe reduciendo el tamaño (entre 70% y 100%)
        const fitScale = maxTextWidth / singleMeta.width;
        finalWidth = maxTextWidth;
        finalHeight = Math.max(1, Math.round(singleMeta.height * fitScale));
        finalTextBuffer = await sharp(singleRawBuffer)
          .resize(finalWidth, finalHeight, { kernel: 'lanczos3' })
          .png()
          .toBuffer();
      } else {
        // No cabe en una línea ni al 70%: dividir en dos líneas por el separador
        let line1 = '';
        let line2 = '';

        if (items.length >= 2) {
          const mid = Math.ceil(items.length / 2);
          line1 = items.slice(0, mid).join('  •  ');
          line2 = items.slice(mid).join('  •  ');
        } else {
          const words = singleLineText.split(' ');
          const midW = Math.ceil(words.length / 2);
          line1 = words.slice(0, midW).join(' ');
          line2 = words.slice(midW).join(' ');
        }

        renderedLines = [line1, line2];
        const twoLinesText = `${escapeXml(line1)}\n${escapeXml(line2)}`;
        const twoLinesMarkup = `<span foreground="${textColor}" letter_spacing="2200">${twoLinesText}</span>`;

        const twoLinesRawBuffer = await sharp({
          text: {
            text: twoLinesMarkup,
            font: 'Lato',
            fontfile: resolvedFontPath,
            rgba: true,
            dpi: 300,
            align: 'centre'
          }
        }).png().toBuffer();

        const twoMeta = await sharp(twoLinesRawBuffer).metadata();
        let twoScale = (targetLetterHeight * 2) / twoMeta.height;
        let twoW = Math.round(twoMeta.width * twoScale);

        if (twoW > maxTextWidth) {
          twoScale = Math.max(twoScale * 0.70, maxTextWidth / twoMeta.width);
          twoW = Math.min(maxTextWidth, Math.round(twoMeta.width * twoScale));
        }

        finalWidth = twoW;
        finalHeight = Math.max(1, Math.round(twoMeta.height * twoScale));
        finalTextBuffer = await sharp(twoLinesRawBuffer)
          .resize(finalWidth, finalHeight, { kernel: 'lanczos3' })
          .png()
          .toBuffer();
      }
    }

    // Ubicación elegida por el usuario (centro del texto en x,y de 0 a 1, tamaño y fondo suave opcionales)
    if (placement) {
      if (placement.chipOnly) {
        return { chipBuffer: finalTextBuffer, width: finalWidth, height: finalHeight, baseWidth, baseHeight, lines: renderedLines, textColor };
      }
      const scale = Math.min(Math.max(Number(placement.scale) || 1, 0.4), 3);
      const tw = Math.min(Math.round(finalWidth * scale), Math.round(baseWidth * 0.96));
      const th = Math.max(1, Math.round(finalHeight * (tw / finalWidth)));
      const textBuf = tw === finalWidth
        ? finalTextBuffer
        : await sharp(finalTextBuffer).resize(tw, th, { kernel: 'lanczos3' }).png().toBuffer();
      const pLeft = clampN(Math.round(placement.x * baseWidth - tw / 2), 0, baseWidth - tw);
      const pTop = clampN(Math.round(placement.y * baseHeight - th / 2), 0, baseHeight - th);
      const layers = [];
      if (placement.veil) {
        const pad = Math.round(Math.max(th * 0.8, baseHeight * 0.012));
        const veilFull = `<svg width="${baseWidth}" height="${baseHeight}" xmlns="http://www.w3.org/2000/svg">
  <defs><filter id="softBlur" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="${(pad / 2.2).toFixed(1)}"/></filter></defs>
  <rect x="${pLeft - Math.round(pad * 0.4)}" y="${pTop - Math.round(pad * 0.4)}" width="${tw + Math.round(pad * 0.8)}" height="${th + Math.round(pad * 0.8)}" rx="${pad}" fill="${veilColor}" fill-opacity="0.45" filter="url(#softBlur)"/>
</svg>`;
        layers.push({ input: Buffer.from(veilFull), top: 0, left: 0 });
      }
      layers.push({ input: textBuf, top: pTop, left: pLeft });
      const placedName = `contact-${Date.now()}.jpg`;
      await sharp(resolvedPath)
        .composite(layers)
        .jpeg({ quality: 92, mozjpeg: true })
        .toFile(path.join(this.uploadsDir, placedName));
      return { url: `/uploads/${placedName}`, filename: placedName, lines: renderedLines };
    }

    // Posición del texto: centrado horizontalmente, base a 4.2% del borde inferior
    const bottomMargin = Math.round(baseHeight * 0.042);
    const textTop = Math.max(0, baseHeight - bottomMargin - finalHeight);
    const textLeft = Math.max(0, Math.round((baseWidth - finalWidth) / 2));

    // Velo degradado sutil en la franja inferior (de transparente a 0.35 de opacidad)
    const veilSvg = `<svg width="${baseWidth}" height="${stripHeight}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bottomVeil" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${veilColor}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${veilColor}" stop-opacity="0.35"/>
    </linearGradient>
  </defs>
  <rect width="${baseWidth}" height="${stripHeight}" fill="url(#bottomVeil)"/>
</svg>`;
    const veilBuffer = Buffer.from(veilSvg);

    // Filete horizontal de 1px al 40% de opacidad, ancho 14% centrado, 1.6% por encima del texto
    const dividerWidth = Math.max(10, Math.round(baseWidth * 0.14));
    const dividerLeft = Math.max(0, Math.round((baseWidth - dividerWidth) / 2));
    const dividerTop = Math.max(0, Math.round(textTop - (baseHeight * 0.016) - 1));

    const dividerSvg = `<svg width="${dividerWidth}" height="1" xmlns="http://www.w3.org/2000/svg">
  <rect width="${dividerWidth}" height="1" fill="${textColor}" fill-opacity="0.4"/>
</svg>`;
    const dividerBuffer = Buffer.from(dividerSvg);

    // Componer capas manteniendo dimensiones originales exactas
    const outputFilename = `contact-${Date.now()}.jpg`;
    const outputPath = path.join(this.uploadsDir, outputFilename);

    await sharp(resolvedPath)
      .composite([
        { input: veilBuffer, top: stripTop, left: 0 },
        { input: dividerBuffer, top: dividerTop, left: dividerLeft },
        { input: finalTextBuffer, top: textTop, left: textLeft }
      ])
      .jpeg({ quality: 92, mozjpeg: true })
      .toFile(outputPath);

    return {
      url: `/uploads/${outputFilename}`,
      filename: outputFilename,
      lines: renderedLines
    };
  }
}

module.exports = new ImageService();
