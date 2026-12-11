// Runs in the public Pages repository. Fetches only anonymous public sitemap URLs.
import { mkdir, readFile, writeFile, copyFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = process.env.STENKA_WEB_BUILD_ROOT || '.';
const out = path.join(root, 'site');
const source = process.env.STENKA_WEB_SOURCE || 'https://cf-stenka.furry.by';
if (!['https://cf-stenka.furry.by', 'https://dns.furry.by'].includes(source))
  throw Error('Unexpected source');
const template = await readFile(path.join(root, 'site-template.html'), 'utf8');
const get = async (pathname) => {
  const response = await fetch(source + pathname, {
    headers: { Accept: 'application/xml' },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw Error('Public sitemap unavailable: ' + response.status);
  return response.text();
};
const locations = (xml) =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => {
    const url = new URL(match[1].replaceAll('&amp;', '&'));
    if (
      url.origin !== 'https://stenka.furry.by' ||
      url.search ||
      url.hash ||
      url.pathname.includes('..')
    )
      throw Error('Invalid sitemap location');
    return url.pathname;
  });
const escape = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const pagePath = (pathname) => pathname.replace(/\/+$/, '') || '/';
const publicUrl = (pathname) =>
  'https://stenka.furry.by' + (pathname === '/' ? '/' : pagePath(pathname) + '/');
const canonicalUrl = (pathname) => {
  const page = pagePath(pathname);
  return /^\/(?:about$|support$|rules$|privacy$|wall\d{1,16}$|(?:u|photo)\/[a-zA-Z0-9_]{3,30}$)/.test(page)
    ? 'https://furry.by' + page
    : publicUrl(pathname);
};
const mediaUrl = /^https:\/\/cf-stenka\.furry\.by\/media\/[a-zA-Z0-9-]{1,80}\/(?:main|thumb)$/;
const duration = (milliseconds) => 'PT' + milliseconds / 1000 + 'S';
// Hidden video posters otherwise download before the normal app iframe is ready.
const activateMedia =
  "document.addEventListener('DOMContentLoaded',()=>{if(document.documentElement.getAttribute('data-entry')==='public'){document.querySelectorAll('template[data-public-media]').forEach(media=>media.replaceWith(media.content.cloneNode(true))) }},{once:true});";
const jsonForHtml = (value) =>
  JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
const mediaName = (page, media) => media.alt || page.title.replace(/ — Фурри Стенка$/, '');
function validateMedia(page) {
  const media = page.media || [];
  if (!Array.isArray(media) || media.length > 32 || (page.noindex && media.length))
    throw Error('Invalid public media');
  for (const item of media) {
    if (
      !/^[a-zA-Z0-9-]{1,80}$/.test(item.id) ||
      !['image', 'video'].includes(item.kind) ||
      item.url !== 'https://cf-stenka.furry.by/media/' + item.id + '/main' ||
      item.thumbnail !== 'https://cf-stenka.furry.by/media/' + item.id + '/thumb' ||
      !mediaUrl.test(item.url) ||
      typeof item.alt !== 'string' ||
      item.alt.length > 500 ||
      !Number.isInteger(item.width) ||
      item.width <= 0 ||
      item.width > 32768 ||
      !Number.isInteger(item.height) ||
      item.height <= 0 ||
      item.height > 32768 ||
      !Number.isFinite(item.duration_ms) ||
      item.duration_ms < 0 ||
      item.duration_ms > 86400000 ||
      typeof item.uploadedAt !== 'string' ||
      !Number.isFinite(Date.parse(item.uploadedAt))
    )
      throw Error('Invalid public media');
  }
  return media;
}
function renderMedia(page, media) {
  const canonical = canonicalUrl(page.path);
  const markup = [
    ...media.filter((item) => item.kind === 'video'),
    ...media.filter((item) => item.kind === 'image'),
  ]
    .map((item) => {
      const name = escape(mediaName(page, item));
      const caption = item.alt ? '<figcaption>' + escape(item.alt) + '</figcaption>' : '';
      if (item.kind === 'image')
        return `<figure id="media-${item.id}" itemscope itemtype="https://schema.org/ImageObject"><a href="${escape(item.url)}"><img itemprop="contentUrl" src="${escape(item.url)}" alt="${name}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async"></a>${caption}</figure>`;
      return `<figure id="media-${item.id}" itemscope itemtype="https://schema.org/VideoObject"><meta itemprop="name" content="${name}"><meta itemprop="description" content="${escape(page.description)}"><link itemprop="url" href="${escape(canonical)}"><meta itemprop="uploadDate" content="${escape(item.uploadedAt)}"><meta itemprop="isFamilyFriendly" content="true">${item.duration_ms > 0 ? `<meta itemprop="duration" content="${duration(item.duration_ms)}">` : ''}<meta itemprop="thumbnailUrl" content="${escape(item.thumbnail)}"><span itemprop="thumbnail" itemscope itemtype="https://schema.org/ImageObject"><meta itemprop="contentUrl" content="${escape(item.thumbnail)}"></span><video itemprop="contentUrl" src="${escape(item.url)}" poster="${escape(item.thumbnail)}" width="${item.width}" height="${item.height}" controls playsinline preload="none" aria-label="${name}"></video>${caption}</figure>`;
    })
    .join('');
  const nodes = media.map((item) => ({
    '@type': item.kind === 'video' ? 'VideoObject' : 'ImageObject',
    '@id': canonical + '#media-' + item.id,
    name: mediaName(page, item),
    description: page.description,
    url: canonical,
    contentUrl: item.url,
    width: item.width,
    height: item.height,
    ...(item.kind === 'video'
      ? {
          thumbnailUrl: [item.thumbnail],
          uploadDate: item.uploadedAt,
          encodingFormat: 'video/mp4',
          isFamilyFriendly: true,
          ...(item.duration_ms > 0 ? { duration: duration(item.duration_ms) } : {}),
        }
      : { encodingFormat: 'image/webp' }),
  }));
  const json = nodes.length
    ? jsonForHtml({ '@context': 'https://schema.org', '@graph': nodes })
    : '';
  const video = media.find((item) => item.kind === 'video');
  const tags = video
    ? `<meta property="og:video" content="${escape(video.url)}"><meta property="og:video:secure_url" content="${escape(video.url)}"><meta property="og:video:type" content="video/mp4"><meta property="og:video:width" content="${video.width}"><meta property="og:video:height" content="${video.height}"><meta property="ya:ovs:upload_date" content="${escape(video.uploadedAt)}"><meta property="ya:ovs:adult" content="false">${video.duration_ms > 0 ? `<meta property="video:duration" content="${Math.max(1, Math.round(video.duration_ms / 1000))}">` : ''}`
    : '';
  const sitemap = media
    .map((item) =>
      item.kind === 'image'
        ? `<image:image><image:loc>${escape(item.url)}</image:loc></image:image>`
        : `<video:video><video:thumbnail_loc>${escape(item.thumbnail)}</video:thumbnail_loc><video:title>${escape(mediaName(page, item).slice(0, 100))}</video:title><video:description>${escape(page.description.slice(0, 2048))}</video:description><video:content_loc>${escape(item.url)}</video:content_loc><video:publication_date>${escape(item.uploadedAt)}</video:publication_date>${item.duration_ms >= 1000 && item.duration_ms <= 28800000 ? `<video:duration>${Math.round(item.duration_ms / 1000)}</video:duration>` : ''}</video:video>`,
    )
    .join('');
  return { markup, json, tags, sitemap, video };
}
const catalog = JSON.parse(await get('/site-metadata?batch=1'));
if (!Array.isArray(catalog.pages) || catalog.pages.length > 500)
  throw Error('Invalid public metadata catalog');
const metadataByPath = new Map();
const paragraphs = (text) => text.split(/\n\s*\n/).filter(Boolean).map((paragraph) => '<p>' + escape(paragraph) + '</p>').join('');
const deferredMedia = (markup, id = '') => markup
  ? `<template${id ? ` id="${id}"` : ''} data-public-media>${markup}</template><noscript>${markup}</noscript>`
  : '';
function renderSections(sections = []) {
  if (!Array.isArray(sections) || sections.length > 20 || JSON.stringify(sections).length > 16384)
    throw Error('Invalid public sections');
  return sections.map((section) => {
    if (typeof section.heading !== 'string' || section.heading.length > 200 ||
        !Array.isArray(section.paragraphs) || section.paragraphs.length > 20 ||
        section.paragraphs.some((text) => typeof text !== 'string' || text.length > 4096))
      throw Error('Invalid public section');
    return '<section><h2>' + escape(section.heading) + '</h2>' + section.paragraphs.map(paragraphs).join('') + '</section>';
  }).join('');
}
function renderLinks(links = []) {
  return links.map((link, index) => {
    if (!/^\/wall\d{1,16}$/.test(link.path) ||
        typeof link.title !== 'string' || link.title.length > 4096 ||
        typeof link.description !== 'string' || link.description.length > 4096 ||
        (link.text !== undefined && (typeof link.text !== 'string' || link.text.length > 4096)) ||
        (link.author !== undefined && (typeof link.author.name !== 'string' || link.author.name.length > 200 ||
          !/^\/u\/[a-zA-Z0-9_]{3,30}$/.test(link.author.path))) ||
        (link.media !== undefined && (!Array.isArray(link.media) || link.media.length > 1 || index >= 12)))
      throw Error('Invalid public link');
    const thumbnail = validateMedia({ media: link.media || [] })[0];
    const image = thumbnail ? deferredMedia(`<a href="${escape(link.path + '/')}"><img src="${escape(thumbnail.thumbnail)}" alt="${escape(thumbnail.alt || link.title)}" width="${thumbnail.width}" height="${thumbnail.height}" loading="lazy" decoding="async"></a>`) : '';
    return `<article><h2><a href="${escape(link.path + '/')}">${escape(link.title)}</a></h2>${link.author ? `<a rel="author" href="${escape(link.author.path + '/')}">${escape(link.author.name)}</a>` : ''}${paragraphs(link.text || link.description)}${image}</article>`;
  }).join('');
}
for (const page of catalog.pages) {
  if (
    !/^\/(?:$|about$|support$|rules$|privacy$|wall\d{1,16}$|(?:u|photo)\/[a-zA-Z0-9_]{3,30}$)/.test(
      page.path,
    ) ||
    !['https://stenka.furry.by' + page.path, publicUrl(page.path)].includes(page.canonical) ||
    !['article', 'website'].includes(page.type) ||
    typeof page.title !== 'string' ||
    page.title.length > 4096 ||
    typeof page.description !== 'string' ||
    page.description.length > 4096 ||
    typeof page.image !== 'string' ||
    typeof page.text !== 'string' ||
    (page.noindex !== undefined && typeof page.noindex !== 'boolean') ||
    page.text.length > 4096 ||
    (page.links !== undefined && (!Array.isArray(page.links) || page.links.length > 50)) ||
    (page.image &&
      !/^https:\/\/cf-stenka\.furry\.by\/media\/[a-zA-Z0-9-]+\/(?:main|thumb)$/.test(page.image)) ||
    metadataByPath.has(page.path)
  )
    throw Error('Invalid public metadata');
  const media = renderMedia(page, validateMedia(page));
  const sections = renderSections(page.sections);
  const links = renderLinks(page.links);
  const image = media.video?.thumbnail || page.image || page.media?.[0]?.url;
  // Generate only the whitelist. Never retain raw source HTML or arbitrary attributes.
  metadataByPath.set(page.path, {
    title: '<title>' + escape(page.title) + '</title>',
    tags: `${page.noindex ? '<meta name="robots" content="noindex,follow">' : ''}<meta name="description" content="${escape(page.description)}"><meta name="robots" content="max-image-preview:large,max-video-preview:-1"><meta property="og:type" content="${media.video ? 'video.other' : page.type}"><meta property="og:title" content="${escape(page.title)}"><meta property="og:description" content="${escape(page.description)}"><meta property="og:url" content="${escape(canonicalUrl(page.path))}">${image ? `<meta property="og:image" content="${escape(image)}">` : ''}<meta name="twitter:card" content="summary_large_image">${media.tags}${media.json ? `<script type="application/ld+json">${media.json}</script>` : ''}`,
    media,
    hasDeferredMedia: Boolean(media.markup || links.includes('data-public-media')),
    content: `<section id="public-content" aria-label="Содержание страницы"><h1>${escape(page.title)}</h1>${paragraphs(page.text || page.description)}${deferredMedia(media.markup, 'public-media')}${sections}${links ? '<section aria-label="Публикации"><h2>Публикации</h2>' + links + '</section>' : ''}<!--noindex--><div data-nosnippet><nav aria-label="О сайте"><a href="/">Главная</a> · <a href="/about/">О проекте</a> · <a href="/rules/">Правила</a> · <a href="/privacy/">Приватность</a></nav></div><!--/noindex--></section>`,
  });
}
await mkdir(out, { recursive: true });
for (const name of await readdir(root))
  if (
    /^(?:launch-[a-f0-9]{16}\.js|favicon(?:-dfl|-pxl)\.svg|favicon(?:-pxl)?\.(?:svg|png|ico)|apple-touch-icon(?:-pxl)?\.png|google[0-9a-f]{16}\.html|CNAME|\.nojekyll)$/.test(
      name,
    )
  )
    await copyFile(path.join(root, name), path.join(out, name));
// Keep APK delivery independent of the runtime and of scheduled sitemap refreshes.
const androidRoot = path.join(root, 'android');
try {
  const directory = await lstat(androidRoot);
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('Invalid Android public directory');
  const metadata = JSON.parse(await readFile(path.join(androidRoot, 'latest.json'), 'utf8'));
  const filename = `stenka-${metadata.versionName}-${metadata.versionCode}.apk`;
  if (metadata.packageName !== 'by.furry.stenka' || metadata.schema !== 1 || metadata.minSdk !== 26 ||
      !/^stenka-[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*\.apk$/.test(filename) ||
      metadata.url !== 'https://stenka.furry.by/android/releases/' + filename) throw Error('Invalid Android release metadata');
  const bytes = await readFile(path.join(androidRoot, 'releases', filename));
  if (bytes.length !== metadata.sizeBytes || bytes.length > 50 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== metadata.sha256) throw Error('Android APK integrity mismatch');
  await mkdir(path.join(out, 'android/releases'), { recursive: true });
  for (const file of await readdir(androidRoot)) {
    if (file === 'releases') continue;
    if (!['index.html', 'latest.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'].includes(file) || !(await lstat(path.join(androidRoot, file))).isFile()) throw Error('Unexpected Android public file');
    await copyFile(path.join(androidRoot, file), path.join(out, 'android', file));
  }
  for (const file of await readdir(path.join(androidRoot, 'releases'))) {
    if (!/^stenka-[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*\.apk$/.test(file) || !(await lstat(path.join(androidRoot, 'releases', file))).isFile()) throw Error('Unexpected Android APK file');
    await copyFile(path.join(androidRoot, 'releases', file), path.join(out, 'android/releases', file));
  }
  await mkdir(path.join(out, '.well-known'), { recursive: true });
  await copyFile(path.join(root, '.well-known/assetlinks.json'), path.join(out, '.well-known/assetlinks.json'));
} catch (error) { if (error.code !== 'ENOENT' || (await readdir(root)).includes('android')) throw error; }
const index = await get('/sitemap.xml');
await writeFile(path.join(out, 'sitemap.xml'), index, 'utf8');
const pages = new Set(['/', '/about', '/support', '/rules', '/privacy']);
for (const entry of catalog.pages) if (entry.path.startsWith('/photo/')) pages.add(entry.path);
for (const pathname of locations(index)) {
  if (/^\/sitemaps\/maps-(?:pages|profiles-[1-9][0-9]*)\.xml$/.test(pathname)) {
    const xml = await get(pathname);
    if (xml.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml) || !/<urlset(?:\s|>)/.test(xml) || !xml.trimEnd().endsWith('</urlset>')) throw Error('Invalid map sitemap');
    for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const url = new URL(loc.replaceAll('&amp;', '&'));
      if (url.origin !== 'https://maps.furry.by' || url.search || url.hash || url.username || url.password || !/^\/(?:$|city\/(?:[a-zA-Z0-9_%.-]+\/?)?|profiles\/[a-zA-Z0-9_.-]+\/?)$/.test(url.pathname)) throw Error('Invalid map page');
    }
    await mkdir(path.dirname(path.join(out, pathname)), { recursive: true });
    await writeFile(path.join(out, pathname), xml, 'utf8');
    continue;
  }
  if (!/^\/sitemaps\/(?:pages|posts-\d+)\.xml$/.test(pathname))
    throw Error('Unexpected child sitemap');
  const sourceXml = await get(pathname);
  let xml = sourceXml.replace(/<loc>([^<]+)<\/loc>/g, (_match, value) => {
    const [location] = locations('<loc>' + value + '</loc>');
    return '<loc>' + canonicalUrl(location) + '</loc>';
  });
  xml = xml.replace(/<url>([\s\S]*?)<\/url>/g, (entry, body) => {
    const location = body.match(/<loc>([^<]+)<\/loc>/)?.[1];
    if (!location) return entry;
    const media = metadataByPath.get(
      pagePath(new URL(location.replaceAll('&amp;', '&')).pathname),
    )?.media;
    return '<url>' + body + (media?.sitemap || '') + '</url>';
  });
  if (xml.includes('<image:image>') || xml.includes('<video:video>'))
    xml = xml.replace(
      '<urlset',
      '<urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"',
    );
  await mkdir(path.dirname(path.join(out, pathname)), { recursive: true });
  await writeFile(path.join(out, pathname), xml, 'utf8');
  for (const location of locations(sourceXml)) pages.add(pagePath(location));
}
if (pages.size > 500) throw Error('Public metadata refresh exceeds the free-tier request ceiling');
for (const pathname of pages) {
  if (
    !/^\/(?:$|about$|support$|rules$|privacy$|search$|wall\d+$|(?:u|photo)\/[a-zA-Z0-9_.-]+$|p\/[a-zA-Z0-9-]+(?:\/[a-zA-Z0-9_.-]+)?$|t\/[a-zA-Z0-9_.-]+$)/.test(
      pathname,
    )
  )
    throw Error('Unexpected public page');
  const metadata = metadataByPath.get(pathname);
  if (!metadata) continue; // A deletion/ban during the refresh never gets a generated page.
  const directory = path.join(out, pathname);
  await mkdir(directory, { recursive: true });
  let page = template.replace(
    'href="https://stenka.furry.by/"',
    'href="' + canonicalUrl(pathname) + '"',
  );
  // Escape approved plain text; never export source documents, CSRF or private content.
  if (metadata.title) page = page.replace(/<title>[^<]*<\/title>/, () => metadata.title);
  page = page
    .replace(/<meta name="description"[^>]*>/, '')
    .replace('</head>', () => metadata.tags + '</head>');
  if (pathname === '/') {
    const schema = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Фурри Стенка',
      alternateName: 'FurryWall',
      url: canonicalUrl('/'),
    });
    const hash = createHash('sha256').update(schema).digest('base64');
    page = page
      .replace("script-src 'self'", "script-src 'self' 'sha256-" + hash + "'")
      .replace('</head>', '<meta property="og:site_name" content="Фурри Стенка"><script type="application/ld+json">' + schema + '</script></head>');
  }
  if (metadata.media.json) {
    const hash = createHash('sha256').update(metadata.media.json).digest('base64');
    page = page.replace("script-src 'self'", "script-src 'self' 'sha256-" + hash + "'");
  }
  if (metadata.hasDeferredMedia) {
    const activationHash = createHash('sha256').update(activateMedia).digest('base64');
    page = page.replace(
      "script-src 'self'",
      "script-src 'self' 'sha256-" + activationHash + "'",
    );
    page = page.replace('</head>', '<script>' + activateMedia + '</script></head>');
  }
  // Public content must be outside the loading UI's noindex / data-nosnippet boundary.
  const contentEnd = page.includes('<script data-website-launcher>')
    ? '<script data-website-launcher>'
    : '</body>';
  page = page.replace(contentEnd, () => metadata.content + contentEnd);
  await writeFile(path.join(directory, 'index.html'), page, 'utf8');
}
await writeFile(
  path.join(out, '404.html'),
  template.replace(
    '<meta name="description"',
    '<meta name="robots" content="noindex"><meta name="description"',
  ),
  'utf8',
);
// These application routes are intentionally absent from the public sitemap,
// but a direct visit or reload must still receive a real 200 launcher page.
for (const pathname of [
  '/search',
  '/communities',
  '/login',
  '/settings',
  '/my',
  '/saved',
  '/notifications',
  '/new',
  '/admin',
  '/app',
]) {
  const directory = path.join(out, pathname);
  await mkdir(directory, { recursive: true });
  const page = template
    .replace('href="https://stenka.furry.by/"', 'href="https://stenka.furry.by' + pathname + '"')
    .replace('</head>', '<meta name="robots" content="noindex"></head>');
  await writeFile(path.join(directory, 'index.html'), page, 'utf8');
}
// Build the HTTP map from the same approved pages without changing HTTPS canonicals.
const httpPages = [...pages].filter((pathname) => metadataByPath.has(pathname));
await writeFile(
  path.join(out, 'sitemap-http.xml'),
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    httpPages
      .map(
        (pathname) =>
          '<url><loc>' + publicUrl(pathname).replace('https:', 'http:') + '</loc></url>',
      )
      .join('') +
    '</urlset>\n',
  'utf8',
);
await writeFile(
  path.join(out, 'robots.txt'),
  'User-agent: *\nAllow: /\nSitemap: https://furry.by/sitemap.xml\nSitemap: https://maps.furry.by/sitemap.xml\n',
  'utf8',
);
console.log(
  'Public entry routes, approved content and sitemap refreshed: ' +
    pages.size +
    ' pages. No sessions or private content exported.',
);
