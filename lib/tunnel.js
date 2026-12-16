'use strict';
// インターネット公開（Cloudflare の無料クイックトンネル）
// `npm run online` で起動すると、このPCのシステムに https://xxxx.trycloudflare.com で入れるようになる。
// 参加者はモバイル回線のまま参加できる（会場 Wi-Fi 不要）。
// cloudflared が無ければ GitHub の公式リリースから bin/ に自動ダウンロードする。
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, spawnSync } = require('child_process');

const RELEASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
// 本物は「単語-単語-….trycloudflare.com」。エラー文中の api.trycloudflare.com は除外
const URL_RE = /https:\/\/(?!api\.)[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/i;

function assetName() {
  const arm = process.arch === 'arm64';
  if (process.platform === 'win32') return 'cloudflared-windows-amd64.exe';
  if (process.platform === 'darwin') return arm ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
  if (process.platform === 'linux') return arm ? 'cloudflared-linux-arm64' : 'cloudflared-linux-amd64';
  return null;
}

function onPath() {
  const r = spawnSync('cloudflared', ['--version'], { stdio: 'ignore', windowsHide: true });
  return !r.error && r.status === 0;
}

function download(url, dest, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 6) return reject(new Error('リダイレクトが多すぎます'));
    https.get(url, { headers: { 'User-Agent': 'livant-zero-system' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const tmp = dest + '.download';
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve(); }));
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}

// cloudflared の実行ファイルを用意して、そのパスを返す
async function ensureBinary(binDir, log) {
  if (onPath()) return 'cloudflared';
  const exe = path.join(binDir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(exe)) return exe;
  const asset = assetName();
  if (!asset) throw new Error('この OS には自動ダウンロードできません。cloudflared を手動で入れてください');
  fs.mkdirSync(binDir, { recursive: true });
  log(`  cloudflared をダウンロードしています（初回のみ・約30MB）… ${asset}`);
  if (asset.endsWith('.tgz')) {
    const tgz = path.join(binDir, asset);
    await download(RELEASE + asset, tgz);
    const r = spawnSync('tar', ['-xzf', tgz, '-C', binDir], { stdio: 'inherit' });
    fs.rmSync(tgz, { force: true });
    if (r.status !== 0 || !fs.existsSync(exe)) throw new Error('展開に失敗しました');
  } else {
    await download(RELEASE + asset, exe);
  }
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  return exe;
}

// トンネルを起動する。URL が決まる／変わる／切れるたびに onUrl(url|null) を呼ぶ。
// 切れたら自動で張り直す（URL は毎回変わるが、QR は自動で追従する）。
function start({ port, binDir, onUrl, log = console.log }) {
  let child = null;
  let stopped = false;
  let retry = 0;
  let current = null;
  const set = (u) => { if (u !== current) { current = u; onUrl(u); } };

  const run = async () => {
    let exe;
    try { exe = await ensureBinary(binDir, log); } catch (e) {
      log(`  ⚠ インターネット公開を開始できません：${e.message}`);
      log('    Windows: winget install --id Cloudflare.cloudflared ／ Mac: brew install cloudflared で入れてから、もう一度起動してください。');
      log('    （Wi-Fi 経由の参加はこのまま使えます）');
      return;
    }
    if (stopped) return;
    const startedAt = Date.now();
    let tail = '';
    child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const scan = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-2000);
      const m = s.match(URL_RE);
      if (m) { retry = 0; set(m[0].toLowerCase()); }
    };
    child.stdout.on('data', scan);
    child.stderr.on('data', scan);
    child.on('error', (e) => log('  ⚠ cloudflared を起動できません：' + e.message));
    child.on('exit', () => {
      child = null;
      set(null);
      if (stopped) return;
      if (Date.now() - startedAt < 15000 && /config\.ya?ml/i.test(tail)) {
        log('  ⚠ ~/.cloudflared/config.yml があるとクイックトンネルは使えません。そのファイルを別名にしてから起動し直してください。');
      }
      retry += 1;
      const wait = Math.min(60, 5 * retry);
      log(`  ⚠ インターネット公開が切れました。${wait}秒後に張り直します（URLが変わり、QRは自動で切り替わります）`);
      setTimeout(() => { if (!stopped) run(); }, wait * 1000);
    });
  };
  run();
  const stop = () => { stopped = true; if (child) { try { child.kill(); } catch (e) { /* noop */ } } };
  process.on('exit', stop);
  return { stop, url: () => current };
}

module.exports = { start, URL_RE };
