#!/usr/bin/env node
/**
 * 热更新包打包工具。
 *
 * 用法：
 *   npm run build && npm run pack:update
 *   npm run pack:update -- --version 1.1.0 --notes "修复了 xxx"
 *   npm run pack:update -- --out-dir release                     （默认输出目录）
 *
 * 产出（默认在 <项目>/release/）：
 *   photo-reader-web-<version>.zip   内容为 dist/ 里的全部文件，index.html 在根目录
 *   latest.json                      { version, url, notes, publishedAt }  ← 上传到 HTTPS 目录即可
 *
 * 依赖系统里的 zip 命令（Debian 自带 zip/unzip）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith('--')) continue;
  const eq = arg.indexOf('=');
  if (eq > 2) {
    args.set(arg.slice(2, eq), arg.slice(eq + 1));
    continue;
  }
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith('--')) {
    args.set(arg.slice(2), next);
    i += 1;
  } else {
    args.set(arg.slice(2), 'true');
  }
}

function fail(message) {
  console.error('[pack-update] ' + message);
  process.exit(1);
}

function normalizeVersion(value) {
  const version = String(value || '').trim().replace(/^v/i, '');
  if (!/^\d+(\.\d+){1,3}(-[0-9A-Za-z.-]+)?$/.test(version)) {
    fail('版本号格式无效：' + JSON.stringify(value) + '，应类似 1.1.0');
  }
  return version;
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = normalizeVersion(args.get('version') || pkg.version);
const notes = String(args.get('notes') || '').slice(0, 500);
const distDir = path.join(ROOT, 'dist');
const outDir = path.resolve(ROOT, args.get('out-dir') || 'release');
const zipName = 'photo-reader-web-' + version + '.zip';
const zipPath = path.join(outDir, zipName);

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  fail('找不到 dist/index.html，请先运行 npm run build');
}
for (const name of ['zip', 'unzip']) {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
  } catch {
    fail('缺少系统命令 ' + name + '（Debian: apt-get install zip unzip）');
  }
}

fs.mkdirSync(outDir, { recursive: true });
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

// 注意：cwd 为 dist，打包内容不带外层 dist/ 目录，index.html 在 zip 根目录。
execFileSync('zip', ['-rqX', zipPath, '.'], { cwd: distDir });

// 自检：zip 必须包含根目录 index.html，且不包含 dist/ 前缀。
const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
if (!listing.includes('index.html')) fail('zip 根目录缺少 index.html');
if (listing.some((line) => line.startsWith('dist/'))) fail('zip 里不应包含 dist/ 外层目录');
if (listing.some((line) => /\.map$/.test(line) && args.get('sourcemaps') !== 'true')) {
  // source map 可以保留，仅提示体积
  console.warn('[pack-update] 提示：zip 中包含 .map 源映射文件（如不需要可关闭 vite build 的 sourcemap）');
}

const manifest = {
  version,
  url: zipName,
  notes,
  publishedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');

const zipBytes = fs.readFileSync(zipPath);
const sha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');

console.log('[pack-update] 版本：' + version);
console.log('[pack-update] 文件：' + zipPath + '（' + listing.length + ' 个条目，' + (zipBytes.length / 1024).toFixed(1) + ' KB，sha256 ' + sha256.slice(0, 16) + '…）');
console.log('[pack-update] 清单：' + path.join(outDir, 'latest.json'));
console.log('[pack-update] 下一步：把 ' + zipName + ' 与 latest.json 上传到你的 HTTPS 静态目录，并在应用“设置 → 更新清单地址”填入 latest.json 的完整 URL。');
