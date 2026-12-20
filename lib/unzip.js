'use strict';
// 最小限の zip 読み取り（追加のライブラリなし）。「保存（無圧縮）」と「deflate」に対応。ZIP64・暗号化には未対応
// 本番データ一式（名簿ファイル・BGM・画像）を運営画面から1回で読み込むために使う
const zlib = require('zlib');

const utf8 = new TextDecoder('utf-8', { fatal: true });
let sjis = null;
try { sjis = new TextDecoder('shift_jis'); } catch (e) { sjis = null; }

// ファイル名：UTF-8 の印があれば UTF-8。なければ UTF-8 として読めるか試し、だめなら Shift_JIS（Windows の日本語 zip）
function decodeName(raw, flags) {
  let s;
  if (flags & 0x800) s = raw.toString('utf8');
  else {
    try { s = utf8.decode(raw); } catch (e) { s = sjis ? sjis.decode(raw) : raw.toString('latin1'); }
  }
  // Mac の zip は濁点が分かれている（NFD）ことがあるので、ふつうの形（NFC）にそろえる
  return s.replace(/\\/g, '/').normalize('NFC');
}

function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('zip ファイルではありません');
  // 末尾の「中央ディレクトリの終わり」を探す
  const min = Math.max(0, buf.length - 0xffff - 22);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip ファイルではありません');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error('この zip の形式（ZIP64）には対応していません。ファイルを分けて zip にしてください');
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip ファイルが壊れています');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = decodeName(buf.subarray(off + 46, off + 46 + nlen), flags);
    off += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue; // フォルダ
    entries.push({ name, method, crc, csize, usize, lho, encrypted: !!(flags & 1) });
  }
  function read(e) {
    if (e.encrypted) throw new Error(`${e.name}：パスワード付きの zip には対応していません`);
    const h = e.lho;
    if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) throw new Error(`${e.name}：zip ファイルが壊れています`);
    const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
    const data = buf.subarray(start, start + e.csize);
    if (data.length !== e.csize) throw new Error(`${e.name}：zip ファイルが途中で切れています`);
    let out;
    if (e.method === 0) out = data; // 無圧縮：コピーしない（zip 全体のバッファの一部）
    else if (e.method === 8) out = e.usize ? zlib.inflateRawSync(data, { maxOutputLength: e.usize }) : Buffer.alloc(0);
    else throw new Error(`${e.name}：対応していない圧縮方式です（${e.method}）`);
    if (out.length !== e.usize) throw new Error(`${e.name}：zip ファイルが壊れています（サイズが違います）`);
    // 中身の検査（CRC32）。古い Node で zlib.crc32 がないときは省略
    if (typeof zlib.crc32 === 'function' && (zlib.crc32(out) >>> 0) !== (e.crc >>> 0)) throw new Error(`${e.name}：zip ファイルが壊れています（中身が一致しません）。もう一度ダウンロードしてください`);
    return out;
  }
  return { entries, read };
}

module.exports = { readZip };
