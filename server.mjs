#!/usr/bin/env node
/**
 * CloudNav 宝塔适配服务（零依赖，Node 18+）
 *
 * 作用：
 *   1. 托管 dist/ 里的前端静态文件
 *   2. 实现原 Cloudflare Pages Functions 的三个接口：/api/storage、/api/link、/api/webdav
 *   3. 用本地 JSON 文件（data/kv.json）代替 Cloudflare KV，支持过期时间
 *
 * 配置：同目录 .env 或系统环境变量
 *   PORT=3000          监听端口（默认 3000）
 *   HOST=127.0.0.1     监听地址（默认只监听本机，由宝塔 Nginx 反代）
 *   PASSWORD=xxx       访问密码（必填，否则登录后无法保存数据）
 *   DATA_FILE=data/kv.json   数据文件位置
 *   DIST_DIR=dist      前端静态目录
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- 读取 .env ----------
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx < 1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadDotEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PASSWORD = process.env.PASSWORD || '';
const DIST_DIR = path.resolve(__dirname, process.env.DIST_DIR || 'dist');
const DATA_FILE = path.resolve(__dirname, process.env.DATA_FILE || 'data/kv.json');

// ---------- 本地 KV（JSON 文件存储） ----------
class LocalKV {
  constructor(file) {
    this.file = file;
    this.items = new Map();
    this.load();
  }
  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === 'object' && 'value' in v) this.items.set(k, v);
      }
      console.log(`[KV] 已加载数据文件 ${this.file}（${this.items.size} 个键）`);
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[KV] 读取数据文件失败，将使用空数据：${e.message}`);
    }
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.items)), 'utf8');
    fs.renameSync(tmp, this.file);
  }
  async get(key) {
    const item = this.items.get(key);
    if (!item) return null;
    if (item.exp && Date.now() > item.exp) {
      this.items.delete(key);
      this.persist();
      return null;
    }
    return item.value;
  }
  async put(key, value, opts = {}) {
    const item = { value: String(value) };
    if (opts.expirationTtl) item.exp = Date.now() + opts.expirationTtl * 1000;
    this.items.set(key, item);
    this.persist();
  }
}
const CLOUDNAV_KV = new LocalKV(DATA_FILE);
const env = { CLOUDNAV_KV, PASSWORD };

// ---------- 工具 ----------
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-auth-password',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, obj, status = 200, withCors = true) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...(withCors ? corsHeaders : {}),
  });
  res.end(body);
}

function sendRawJson(res, text, status = 200, withCors = true) {
  const body = typeof text === 'string' ? text : JSON.stringify(text);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...(withCors ? corsHeaders : {}),
  });
  res.end(body);
}

function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

// ---------- /api/storage (GET) ----------
async function handleStorageGet(req, res, url) {
  const checkAuth = url.searchParams.get('checkAuth');
  const getConfig = url.searchParams.get('getConfig');

  if (checkAuth === 'true') {
    return sendJson(res, { hasPassword: !!env.PASSWORD, requiresAuth: !!env.PASSWORD });
  }
  if (getConfig === 'ai') {
    const password = req.headers['x-auth-password'];
    if (!env.PASSWORD || password !== env.PASSWORD) {
      return sendJson(res, { error: 'Unauthorized' }, 401);
    }
    return sendRawJson(res, (await CLOUDNAV_KV.get('ai_config')) || '{}');
  }
  if (getConfig === 'search') {
    return sendRawJson(res, (await CLOUDNAV_KV.get('search_config')) || '{}');
  }
  if (getConfig === 'website') {
    return sendRawJson(res, (await CLOUDNAV_KV.get('website_config')) || JSON.stringify({ passwordExpiryDays: 7 }));
  }
  if (getConfig === 'theme') {
    const rawTheme = await CLOUDNAV_KV.get('theme_config');
    let parsedTheme = {};
    if (rawTheme) {
      try {
        parsedTheme = JSON.parse(rawTheme);
      } catch {}
    }
    return sendJson(res, parsedTheme && typeof parsedTheme === 'object' ? parsedTheme : {});
  }
  if (getConfig === 'favicon') {
    const domain = url.searchParams.get('domain');
    if (!domain) return sendJson(res, { error: 'Domain parameter is required' }, 400);
    const cachedIcon = await CLOUDNAV_KV.get(`favicon:${domain}`);
    if (cachedIcon) return sendJson(res, { icon: cachedIcon, cached: true });
    return sendJson(res, { icon: null, cached: false });
  }

  const data = await CLOUDNAV_KV.get('app_data');

  if (getConfig === 'true') {
    const password = req.headers['x-auth-password'];
    if (!password || password !== env.PASSWORD) {
      return sendJson(res, { error: '密码错误' }, 401);
    }
    const websiteConfigStr = await CLOUDNAV_KV.get('website_config');
    const websiteConfig = websiteConfigStr ? JSON.parse(websiteConfigStr) : { passwordExpiryDays: 7 };
    const passwordExpiryDays = websiteConfig.passwordExpiryDays || 7;
    if (passwordExpiryDays > 0) {
      const lastAuthTime = await CLOUDNAV_KV.get('last_auth_time');
      if (lastAuthTime) {
        const lastTime = parseInt(lastAuthTime, 10);
        const expiryMs = passwordExpiryDays * 24 * 60 * 60 * 1000;
        if (Date.now() - lastTime > expiryMs) {
          return sendJson(res, { error: '密码已过期，请重新输入' }, 401);
        }
      }
    }
    await CLOUDNAV_KV.put('last_auth_time', Date.now().toString());
  }

  if (!data) return sendJson(res, { links: [], categories: [] });
  return sendRawJson(res, data);
}

// ---------- /api/storage (POST) ----------
async function handleStoragePost(req, res) {
  const providedPassword = req.headers['x-auth-password'];
  const serverPassword = env.PASSWORD;

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, { error: 'Failed to save data' }, e.statusCode === 413 ? 413 : 500);
  }

  try {
    // 只验证密码
    if (body.authOnly) {
      if (!serverPassword) return sendJson(res, { error: 'Server misconfigured: PASSWORD not set' }, 500);
      if (providedPassword !== serverPassword) return sendJson(res, { error: 'Unauthorized' }, 401);
      await CLOUDNAV_KV.put('last_auth_time', Date.now().toString());
      return sendJson(res, { success: true });
    }

    // 除登录校验外，所有写入都必须带正确密码
    if (!serverPassword) {
      return sendJson(res, { error: 'Server misconfigured: PASSWORD not set' }, 500);
    }
    if (!providedPassword || providedPassword !== serverPassword) {
      return sendJson(res, { error: 'Unauthorized' }, 401);
    }

    // 保存搜索配置
    if (body.saveConfig === 'search') {
      await CLOUDNAV_KV.put('search_config', JSON.stringify(body.config));
      return sendJson(res, { success: true });
    }

    // 保存图标
    if (body.saveConfig === 'favicon') {
      const { domain, icon } = body;
      if (!domain || !icon) return sendJson(res, { error: 'Domain and icon are required' }, 400);
      await CLOUDNAV_KV.put(`favicon:${domain}`, icon, { expirationTtl: 30 * 24 * 60 * 60 });
      return sendJson(res, { success: true });
    }

    if (body.saveConfig === 'ai') {
      await CLOUDNAV_KV.put('ai_config', JSON.stringify(body.config));
      return sendJson(res, { success: true });
    }
    if (body.saveConfig === 'theme') {
      const theme = body.theme === 'dark' ? 'dark' : body.theme === 'light' ? 'light' : null;
      if (!theme) return sendJson(res, { error: 'Invalid theme' }, 400);
      await CLOUDNAV_KV.put('theme_config', JSON.stringify({ theme }));
      return sendJson(res, { success: true });
    }
    if (body.saveConfig === 'website') {
      await CLOUDNAV_KV.put('website_config', JSON.stringify(body.config));
      return sendJson(res, { success: true });
    }

    await CLOUDNAV_KV.put('app_data', JSON.stringify(body));
    return sendJson(res, { success: true });
  } catch (err) {
    console.error('[storage POST]', err);
    return sendJson(res, { error: 'Failed to save data' }, 500);
  }
}

// ---------- /api/link (POST) ----------
async function handleLinkPost(req, res) {
  const providedPassword = req.headers['x-auth-password'];
  const serverPassword = env.PASSWORD;
  if (!serverPassword || providedPassword !== serverPassword) {
    return sendJson(res, { error: 'Unauthorized' }, 401);
  }

  try {
    const newLinkData = await readJson(req);
    if (!newLinkData.title || !newLinkData.url) {
      return sendJson(res, { error: 'Missing title or url' }, 400);
    }

    const currentDataStr = await CLOUDNAV_KV.get('app_data');
    let currentData = { links: [], categories: [] };
    if (currentDataStr) currentData = JSON.parse(currentDataStr);
    currentData.links = currentData.links || [];
    currentData.categories = currentData.categories || [];

    let targetCatId = '';
    let targetCatName = '';

    if (newLinkData.categoryId) {
      const explicitCat = currentData.categories.find((c) => c.id === newLinkData.categoryId);
      if (explicitCat) {
        targetCatId = explicitCat.id;
        targetCatName = explicitCat.name;
      }
    }

    if (!targetCatId) {
      if (currentData.categories.length > 0) {
        const keywords = ['收集', '未分类', 'inbox', 'temp', 'later'];
        const match = currentData.categories.find((c) =>
          keywords.some((k) => String(c.name || '').toLowerCase().includes(k))
        );
        if (match) {
          targetCatId = match.id;
          targetCatName = match.name;
        } else {
          const common = currentData.categories.find((c) => c.id === 'common');
          if (common) {
            targetCatId = 'common';
            targetCatName = common.name;
          } else {
            targetCatId = currentData.categories[0].id;
            targetCatName = currentData.categories[0].name;
          }
        }
      } else {
        targetCatId = 'common';
        targetCatName = '默认';
      }
    }

    const newLink = {
      id: Date.now().toString(),
      title: newLinkData.title,
      url: newLinkData.url,
      description: newLinkData.description || '',
      categoryId: targetCatId,
      createdAt: Date.now(),
      pinned: false,
      icon: newLinkData.icon || undefined,
    };

    currentData.links = [newLink, ...currentData.links];
    await CLOUDNAV_KV.put('app_data', JSON.stringify(currentData));

    return sendJson(res, { success: true, link: newLink, categoryName: targetCatName });
  } catch (err) {
    console.error('[link POST]', err);
    return sendJson(res, { error: err.message || 'Internal Server Error' }, 500);
  }
}

// ---------- /api/webdav (POST) ----------
function decodeXmlEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractDavBackupFiles(xml, folderUrl, pathPrefix = '') {
  const folderPath = decodeURIComponent(new URL(folderUrl).pathname).replace(/\/+$/, '') + '/';
  const files = [];
  const responseRe = /<(?:[A-Za-z0-9_.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?response>/gi;
  let match;
  while ((match = responseRe.exec(xml))) {
    const block = match[1];
    if (/<(?:[A-Za-z0-9_.-]+:)?collection\b/i.test(block)) continue;
    const hrefMatch = block.match(/<(?:[A-Za-z0-9_.-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?href>/i);
    if (!hrefMatch) continue;
    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    let hrefPath;
    try {
      hrefPath = decodeURIComponent(new URL(rawHref, folderUrl).pathname);
    } catch {
      continue;
    }
    if (!hrefPath.startsWith(folderPath)) continue;
    const rel = hrefPath.slice(folderPath.length);
    if (!rel || rel.includes('/') || rel.endsWith('/')) continue;
    if (!/^cloudnav_backup.*\.json$/i.test(rel)) continue;

    const sizeText = (block.match(/<(?:[A-Za-z0-9_.-]+:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?getcontentlength>/i) || [])[1];
    const modifiedText = (block.match(/<(?:[A-Za-z0-9_.-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?getlastmodified>/i) || [])[1];
    const size = sizeText && /^\d+$/.test(sizeText.trim()) ? Number(sizeText.trim()) : null;
    let lastModified = null;
    if (modifiedText) {
      const d = new Date(decodeXmlEntities(modifiedText.trim()));
      if (!Number.isNaN(d.getTime())) lastModified = d.toISOString();
    }
    files.push({ name: rel, path: pathPrefix + rel, size, lastModified });
  }
  return files;
}

async function handleWebdavPost(req, res) {
  const providedPassword = req.headers['x-auth-password'];
  if (!env.PASSWORD || providedPassword !== env.PASSWORD) {
    return sendJson(res, { error: 'Unauthorized' }, 401);
  }
  try {
    const body = await readJson(req);
    const { operation, config, payload, filename } = body;
    if (!config || !config.url || !config.username || !config.password) {
      return sendJson(res, { error: 'Missing configuration' }, 400);
    }

    let baseUrl = String(config.url).trim();
    if (!baseUrl.endsWith('/')) baseUrl += '/';
    const rawFilename = filename || 'cloudnav_backup.json';
    const safePath = String(rawFilename).replace(/\\/g, '/');
    if (!/^(?:cloudnav\/)?[A-Za-z0-9._-]+\.json$/i.test(safePath)) {
      return sendJson(res, { error: 'Invalid filename' }, 400);
    }
    const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
    const safeName = safePath.split('/').pop();
    const fileUrl = baseUrl + encodedPath;
    const authHeader = 'Basic ' + Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64');

    const sendDav = (url, method, extraHeaders = {}, requestBody) =>
      fetch(url, {
        method,
        headers: {
          Authorization: authHeader,
          'User-Agent': 'CloudNav/1.0',
          Accept: '*/*',
          ...extraHeaders,
        },
        body: requestBody,
        signal: AbortSignal.timeout(30000),
      });

    if (operation === 'check') {
      const response = await sendDav(baseUrl, 'PROPFIND', { Depth: '0' });
      if (!response.ok && response.status !== 207) {
        console.warn(`[webdav] check ${baseUrl} -> ${response.status}`);
        return sendJson(res, {
          success: false,
          status: response.status,
          error: `WebDAV 返回 HTTP ${response.status}`,
        });
      }
      return sendJson(res, { success: true, status: response.status });
    }

    if (operation === 'list') {
      const propfindBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/></d:prop></d:propfind>';
      const listFolder = async (folderUrl, prefix) => {
        const response = await sendDav(folderUrl, 'PROPFIND', {
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        }, propfindBody);
        if (!response.ok && response.status !== 207) return { status: response.status };
        return { files: extractDavBackupFiles(await response.text(), folderUrl, prefix) };
      };

      const rootResult = await listFolder(baseUrl, '');
      if (rootResult.status) {
        console.warn(`[webdav] list ${baseUrl} -> ${rootResult.status}`);
        return sendJson(res, {
          success: false,
          status: rootResult.status,
          error: `WebDAV 返回 HTTP ${rootResult.status}`,
        });
      }
      const files = [...rootResult.files];
      if (!baseUrl.endsWith('/cloudnav/')) {
        try {
          const subResult = await listFolder(baseUrl + 'cloudnav/', 'cloudnav/');
          if (subResult.files) {
            for (const f of subResult.files) {
              if (!files.some((x) => x.path === f.path)) files.push(f);
            }
          }
        } catch {}
      }
      files.sort((a, b) => {
        const ta = a.lastModified ? new Date(a.lastModified).getTime() : 0;
        const tb = b.lastModified ? new Date(b.lastModified).getTime() : 0;
        if (tb !== ta) return tb - ta;
        return b.name.localeCompare(a.name);
      });
      return sendJson(res, { success: true, files });
    }

    if (operation === 'upload') {
      const requestBody = JSON.stringify(payload);
      const uploadHeaders = { 'Content-Type': 'application/json' };
      let response = await sendDav(fileUrl, 'PUT', uploadHeaders, requestBody);

      // 部分网盘（如坚果云）根目录不允许直接写入文件，自动创建 cloudnav 子目录后重试
      if (!response.ok && [403, 405, 409].includes(response.status)) {
        const mkcol = await sendDav(baseUrl + 'cloudnav/', 'MKCOL');
        if (mkcol.ok || mkcol.status === 405) {
          const retry = await sendDav(baseUrl + 'cloudnav/' + encodeURIComponent(safeName), 'PUT', uploadHeaders, requestBody);
          if (retry.ok) response = retry;
        }
      }

      if (!response.ok) {
        console.warn(`[webdav] upload ${fileUrl} -> ${response.status}`);
        return sendJson(res, {
          success: false,
          status: response.status,
          error: `WebDAV 返回 HTTP ${response.status}`,
        });
      }
      return sendJson(res, { success: true, status: response.status });
    }

    if (operation === 'delete') {
      const candidates = safePath.startsWith('cloudnav/')
        ? [fileUrl, baseUrl + encodeURIComponent(safeName)]
        : [fileUrl, baseUrl + 'cloudnav/' + encodeURIComponent(safeName)];
      let response = await sendDav(candidates[0], 'DELETE');
      if (response.status === 404) {
        const alt = await sendDav(candidates[1], 'DELETE');
        if (alt.ok || alt.status === 404) response = alt;
      }
      if (!response.ok) {
        console.warn(`[webdav] delete ${fileUrl} -> ${response.status}`);
        return sendJson(res, {
          success: false,
          status: response.status,
          error: `WebDAV 返回 HTTP ${response.status}`,
        });
      }
      return sendJson(res, { success: true, status: response.status });
    }

    if (operation === 'download') {
      const candidates = safePath.startsWith('cloudnav/')
        ? [fileUrl, baseUrl + encodeURIComponent(safeName)]
        : [fileUrl, baseUrl + 'cloudnav/' + encodeURIComponent(safeName)];
      let response = await sendDav(candidates[0], 'GET');
      if (response.status === 404) {
        const alt = await sendDav(candidates[1], 'GET');
        if (alt.ok) response = alt;
      }
      if (!response.ok) {
        if (response.status === 404) return sendJson(res, { error: 'Backup file not found' }, 404);
        return sendJson(res, { error: `WebDAV Error: ${response.status}` }, response.status);
      }
      const data = await response.json();
      return sendJson(res, data);
    }

    return sendJson(res, { error: 'Invalid operation' }, 400);
  } catch (err) {
    console.error('[webdav POST]', err);
    return sendJson(res, { error: err.message || 'WebDAV proxy error' }, 500);
  }
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }
  if (decoded.includes('\0')) {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const rel = decoded.replace(/^\/+/, '');
  let filePath = path.resolve(DIST_DIR, rel);
  if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {}

  if (stat && stat.isDirectory()) {
    filePath = path.join(filePath, 'index.html');
    try {
      stat = fs.statSync(filePath);
    } catch {
      stat = null;
    }
  }

  // SPA 回退：非资源路径找不到文件时返回 index.html
  if (!stat) {
    if (rel === '' || !path.extname(rel)) {
      return serveFile(req, res, path.join(DIST_DIR, 'index.html'));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }
  return serveFile(req, res, filePath, stat);
}

function serveFile(req, res, filePath, stat) {
  if (!stat) {
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const isAsset = filePath.startsWith(path.join(DIST_DIR, 'assets') + path.sep);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

// ---------- HTTP 服务 ----------
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }
  const p = url.pathname;

  res.on('finish', () => {
    if (p.startsWith('/api/')) {
      console.log(`[${new Date().toISOString()}] ${req.method} ${p}${url.search} -> ${res.statusCode} (${Date.now() - started}ms)`);
    }
  });

  try {
    if (p === '/api/geo') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        return res.end();
      }
      const ip = url.searchParams.get('ip') || '';
      if (!/^[0-9a-fA-F:.]+$/.test(ip)) {
        return sendJson(res, { success: false, error: 'Invalid IP' }, 400);
      }
      try {
        const geoRes = await fetch(
          `http://ip-api.com/json/${encodeURIComponent(ip)}?lang=zh-CN&fields=status,country,regionName,city`,
          { signal: AbortSignal.timeout(5000) }
        );
        const geo = await geoRes.json();
        if (geo && geo.status === 'success') {
          return sendJson(res, {
            success: true,
            country: geo.country || '',
            region: geo.regionName || '',
            city: geo.city || '',
          });
        }
      } catch {}
      try {
        const geoRes = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?lang=zh-CN`, {
          signal: AbortSignal.timeout(5000),
        });
        const geo = await geoRes.json();
        if (geo && geo.success !== false) {
          return sendJson(res, {
            success: true,
            country: geo.country || '',
            region: geo.region || '',
            city: geo.city || '',
          });
        }
      } catch {}
      return sendJson(res, { success: false }, 404);
    }

    if (p === '/api/storage' || p === '/api/link' || p === '/api/webdav') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        return res.end();
      }
      if (p === '/api/storage') {
        if (req.method === 'GET') return await handleStorageGet(req, res, url);
        if (req.method === 'POST') return await handleStoragePost(req, res);
        return sendJson(res, { error: 'Method Not Allowed' }, 405);
      }
      if (p === '/api/link') {
        if (req.method === 'POST') return await handleLinkPost(req, res);
        return sendJson(res, { error: 'Method Not Allowed' }, 405);
      }
      if (p === '/api/webdav') {
        if (req.method === 'POST') return await handleWebdavPost(req, res);
        return sendJson(res, { error: 'Method Not Allowed' }, 405);
      }
    }

    if (p === '/api/health') {
      return sendJson(res, { ok: true, passwordSet: !!PASSWORD, time: new Date().toISOString() }, 200, false);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, p);
    }

    return sendJson(res, { error: 'Not Found' }, 404, false);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendJson(res, { error: 'Internal Server Error' }, 500);
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log('==============================================');
  console.log(' CloudNav 宝塔适配服务已启动');
  console.log(` 地址     : http://${HOST}:${PORT}`);
  console.log(` 静态目录 : ${DIST_DIR}`);
  console.log(` 数据文件 : ${DATA_FILE}`);
  console.log(` 访问密码 : ${PASSWORD ? '已设置' : '未设置（请在 .env 中设置 PASSWORD）'}`);
  console.log('==============================================');
  if (!PASSWORD) console.warn('[警告] 未设置 PASSWORD，登录与保存数据会失败！');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`收到 ${sig}，正在关闭服务...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}