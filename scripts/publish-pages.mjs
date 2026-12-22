#!/usr/bin/env node
/**
 * 发布拍读到 GitHub Pages（gh-pages 分支）。
 *
 * 用法：
 *   GITHUB_TOKEN=... npm run publish:pages
 *   npm run publish:pages -- --repo gentlepirate/photo-reader --dry-run
 *
 * Pages 根目录布局（https://<owner>.github.io/<repo>/）：
 *   index.html / assets/ / icons/ / manifest.webmanifest / sw.js   ← dist/ 网页版（在线体验 / PWA）
 *   updates/latest.json                                            ← 热更新清单
 *   updates/photo-reader-web-<version>.zip                         ← 热更新包（保留历史 zip）
 *
 * 步骤：校验 release/latest.json 与 package.json 版本一致、zip 与 dist 内容一致 →
 *       拉取已有 gh-pages（保留历史 zip）→ 覆盖网页版与本次 zip/latest.json →
 *       提交并推送 gh-pages → 首次自动开启 Pages → 等构建完成并打印访问地址。
 *
 * 前置：npm run build && npm run pack:update（生成 release/ 下的 zip 与 latest.json）
 * 令牌：环境变量 GITHUB_TOKEN（classic PAT，需 repo 权限）。令牌只用于本次 git/API 请求，不落盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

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
  console.error('[publish-pages] ' + message);
  process.exit(1);
}
function info(message) {
  console.log('[publish-pages] ' + message);
}

const repo = String(args.get('repo') || 'gentlepirate/photo-reader').replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/$/, '');
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('仓库格式应为 owner/name：' + repo);
const [owner, name] = repo.split('/');
const branch = String(args.get('branch') || 'gh-pages');
const dryRun = args.get('dry-run') === 'true';
const token = (process.env.GITHUB_TOKEN || '').trim();
if (!dryRun && !token) fail('缺少环境变量 GITHUB_TOKEN（classic PAT，需 repo 权限）。');

const distDir = path.join(ROOT, 'dist');
const releaseDir = path.join(ROOT, 'release');
const stageDir = path.join(ROOT, '.pages-stage');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// ---------- 1. 校验本地产物 ----------
if (!fs.existsSync(path.join(distDir, 'index.html'))) fail('找不到 dist/index.html，请先运行 npm run build');
const manifestPath = path.join(releaseDir, 'latest.json');
if (!fs.existsSync(manifestPath)) fail('找不到 release/latest.json，请先运行 npm run pack:update');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.version !== pkg.version) {
  fail('release/latest.json 的版本（' + manifest.version + '）与 package.json（' + pkg.version + '）不一致，请重新运行 npm run build && npm run pack:update');
}
const zipName = String(manifest.url || '');
if (!zipName || /^[a-z]+:\/\//i.test(zipName) || zipName.includes('/') || zipName.includes('..')) {
  fail('release/latest.json 的 url 应为同目录下的 zip 文件名：' + JSON.stringify(zipName));
}
const zipPath = path.join(releaseDir, zipName);
if (!fs.existsSync(zipPath)) fail('找不到更新包 ' + zipPath);

// zip 内容必须与当前 dist/ 完全一致，避免发布“清单写了新版本、包还是旧内容”
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
function listZip() {
  return execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.endsWith('/'));
}
function listDist(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listDist(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}
const zipFiles = listZip().sort();
const distFiles = listDist(distDir);
if (JSON.stringify(zipFiles) !== JSON.stringify(distFiles)) {
  fail('更新包内容与 dist/ 文件列表不一致，请重新运行 npm run build && npm run pack:update');
}
for (const rel of distFiles) {
  const fromDist = fs.readFileSync(path.join(distDir, rel));
  const fromZip = execFileSync('unzip', ['-p', zipPath, rel], { maxBuffer: 64 * 1024 * 1024 });
  if (sha256(fromDist) !== sha256(fromZip)) fail('更新包里的 ' + rel + ' 与 dist/ 不一致，请重新运行 npm run pack:update');
}
info('校验通过：v' + manifest.version + '，' + zipName + '（' + (fs.statSync(zipPath).size / 1024).toFixed(1) + ' KB，' + zipFiles.length + ' 个文件）与 dist/ 一致');

// ---------- 2. 组装 gh-pages 内容（保留历史 zip） ----------
const remoteUrl = 'https://github.com/' + repo + '.git';
const authB64 = token ? Buffer.from('x-access-token:' + token, 'utf8').toString('base64') : '';
const mask = (text) => String(text || '').split(token).join('***').split(authB64).join('***');
function git(gitArgs, cwd, { allowFail = false } = {}) {
  const full = token ? ['-c', 'http.extraHeader=AUTHORIZATION: basic ' + authB64, ...gitArgs] : gitArgs;
  try {
    return execFileSync('git', full, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'photo-reader-publish', GIT_AUTHOR_EMAIL: 'noreply@github.com', GIT_COMMITTER_NAME: 'photo-reader-publish', GIT_COMMITTER_EMAIL: 'noreply@github.com' }
    });
  } catch (error) {
    if (allowFail) return null;
    const detail = mask([error.stderr, error.stdout, error.message].filter(Boolean).join('\n')).trim();
    fail('git ' + gitArgs.filter((part) => !String(part).includes(authB64)).slice(0, 4).join(' ') + ' 失败：' + detail.split('\n').slice(-6).join(' | '));
  }
}

fs.rmSync(stageDir, { recursive: true, force: true });
let reused = false;
if (token) {
  // 网络抖动时 clone 可能失败；失败就重试，避免误判为“没有分支”而重建分支、清掉历史包与 downloads/
  for (let attempt = 1; attempt <= 3 && !reused; attempt += 1) {
    const cloned = git(['clone', '--quiet', '--depth', '1', '--branch', branch, '--single-branch', remoteUrl, stageDir], ROOT, { allowFail: true });
    reused = Boolean(cloned) && fs.existsSync(path.join(stageDir, '.git'));
    if (!reused) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      if (attempt < 3) info('拉取 ' + branch + ' 失败，第 ' + attempt + ' 次重试…');
    }
  }
  if (!reused) info('远端还没有 ' + branch + ' 分支，将新建');
}
if (!fs.existsSync(stageDir)) {
  fs.mkdirSync(stageDir, { recursive: true });
  git(['init', '--quiet'], stageDir);
  git(['remote', 'add', 'origin', remoteUrl], stageDir);
  git(['checkout', '--quiet', '-b', branch], stageDir);
}

// 清理旧网页版文件（保留 .git、updates/ 里的历史 zip，以及 downloads/ 里的安卓包 ZIP）
const updatesDir = path.join(stageDir, 'updates');
const keepEntries = new Set(['.git', 'updates', 'downloads']);
for (const entry of fs.readdirSync(stageDir)) {
  if (keepEntries.has(entry)) continue;
  fs.rmSync(path.join(stageDir, entry), { recursive: true, force: true });
}
fs.mkdirSync(updatesDir, { recursive: true });
for (const entry of fs.readdirSync(updatesDir)) {
  if (!entry.endsWith('.zip') || entry === zipName) fs.rmSync(path.join(updatesDir, entry), { recursive: true, force: true });
}
const oldZips = fs.readdirSync(updatesDir).filter((entry) => entry.endsWith('.zip')).sort();

// 写入新内容：网页版放根目录，热更新包与清单放 updates/
fs.cpSync(distDir, stageDir, { recursive: true });
fs.writeFileSync(path.join(stageDir, '.nojekyll'), '');
fs.copyFileSync(zipPath, path.join(updatesDir, zipName));
fs.copyFileSync(manifestPath, path.join(updatesDir, 'latest.json'));

const siteUrl = name.toLowerCase() === owner.toLowerCase() + '.github.io' ? 'https://' + owner + '.github.io/' : 'https://' + owner + '.github.io/' + name + '/';
const manifestUrl = siteUrl + 'updates/latest.json';
const zipUrl = siteUrl + 'updates/' + zipName;
info('站点：' + siteUrl);
info('清单：' + manifestUrl);
info('更新包：' + zipUrl + '（同目录保留历史包：' + oldZips.length + ' 个）');

if (dryRun) {
  info('--dry-run：已组装到 ' + path.relative(ROOT, stageDir) + '，未提交、未推送。');
  process.exit(0);
}

// ---------- 3. 提交并推送 ----------
git(['add', '-A'], stageDir);
const status = git(['status', '--porcelain'], stageDir).trim();
if (status) {
  git(['commit', '--quiet', '-m', '发布 v' + manifest.version + '：网页版 + 热更新包'], stageDir);
  git(['push', '--quiet', '--force', 'origin', 'HEAD:refs/heads/' + branch], stageDir);
  info('已推送 ' + branch + ' 分支');
} else {
  info('内容与远端一致，无需提交');
}

// ---------- 4. 开启 / 确认 Pages，并等待构建 ----------
const api = async (method, apiPath, body) => {
  const response = await fetch('https://api.github.com' + apiPath, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await response.json();
  } catch {}
  return { status: response.status, data };
};

let pagesOk = false;
try {
  const current = await api('GET', '/repos/' + repo + '/pages');
  if (current.status === 404) {
    const created = await api('POST', '/repos/' + repo + '/pages', { source: { branch, path: '/' } });
    if (created.status === 201) {
      pagesOk = true;
      info('已开启 GitHub Pages（' + branch + ' 分支根目录）');
    } else {
      info('⚠ 自动开启 Pages 失败（HTTP ' + created.status + '：' + (created.data?.message || '') + '）。请到仓库 Settings → Pages 选择 ' + branch + ' 分支根目录。');
    }
  } else if (current.status === 200) {
    pagesOk = true;
    const source = current.data?.source || {};
    if (source.branch !== branch || source.path !== '/') {
      const patched = await api('PUT', '/repos/' + repo + '/pages', { source: { branch, path: '/' } });
      info(patched.status === 204 ? '已把 Pages 来源改为 ' + branch + ' 分支根目录' : '⚠ 修改 Pages 来源失败（HTTP ' + patched.status + '），请到 Settings → Pages 手动确认来源为 ' + branch);
    }
  } else {
    info('⚠ 查询 Pages 设置失败（HTTP ' + current.status + '：' + (current.data?.message || '') + '）。请到仓库 Settings → Pages 确认来源为 ' + branch + ' 分支根目录。');
  }
} catch (error) {
  info('⚠ 查询 Pages 设置时网络异常：' + mask(error.message) + '。请到仓库 Settings → Pages 确认来源为 ' + branch + ' 分支根目录。');
}

if (pagesOk) {
  let built = false;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await sleep(5000);
    const latest = await api('GET', '/repos/' + repo + '/pages/builds/latest');
    const statusText = latest.data?.status || ('HTTP ' + latest.status);
    if (latest.status === 200 && statusText === 'built') {
      built = true;
      break;
    }
    if (latest.status === 200 && statusText === 'errored') {
      info('⚠ Pages 构建失败：' + (latest.data?.error?.message || '未知原因') + '。请查看仓库 Actions / Pages 面板。');
      break;
    }
    if (attempt === 0) info('等待 Pages 构建…（当前：' + statusText + '）');
  }
  info(built ? 'Pages 构建完成' : 'Pages 构建尚未确认完成，稍后打开站点确认（首次通常 1 分钟内生效）');
}

info('完成。在线体验：' + siteUrl);
info('安卓端“设置 → 更新清单地址”填：' + manifestUrl);
