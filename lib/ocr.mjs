// The one place Garage starts another program: Windows PowerShell, to run scripts/ocr.ps1, which
// reads a screenshot with Windows' built-in OCR (Windows.Media.Ocr). No shell is involved: the
// arguments go straight to powershell.exe, and the image path is a single argument, so a file
// name can never be read as a command. Tests inject a fake runner instead of calling this.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OCR_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ocr.ps1');
export const OCR_TIMEOUT_MS = 45_000;

/** Turn the script's JSON lines into { width, height, language, lines: [{ text, x, y, w, h }] }. Throws on an error line. */
export function parseOcrOutput(stdout) {
  const out = { width: 0, height: 0, language: '', lines: [] };
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const t = raw.trim();
    if (!t.startsWith('{')) continue;
    let o;
    try { o = JSON.parse(t); } catch { continue; }
    if (o.type === 'error') throw new Error(String(o.message ?? 'Windows OCR failed.').slice(0, 300));
    if (o.type === 'image') Object.assign(out, { width: Number(o.width) || 0, height: Number(o.height) || 0, language: String(o.language ?? '') });
    if (o.type === 'line' && typeof o.text === 'string' && out.lines.length < 500) {
      out.lines.push({ text: o.text.slice(0, 200), x: Number(o.x) || 0, y: Number(o.y) || 0, w: Number(o.w) || 0, h: Number(o.h) || 0 });
    }
  }
  return out;
}

/**
 * Read one image with Windows OCR. Resolves to the parsed output above, or rejects with a plain
 * message (not Windows, PowerShell missing, OCR unavailable, timed out).
 */
export function windowsOcr(imagePath, { timeoutMs = OCR_TIMEOUT_MS, platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.reject(new Error('Screenshot reading uses Windows\' built-in OCR, so it only works on Windows.'));
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, path.resolve(imagePath)];
  return new Promise((resolve, reject) => {
    run('powershell.exe', args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      try {
        const parsed = parseOcrOutput(stdout);
        if (err) throw new Error(err.killed ? 'Windows OCR took too long and was stopped.' : err.code === 'ENOENT' ? 'PowerShell was not found on this PC.' : `Windows OCR failed (${err.message.split('\n')[0].slice(0, 200)}).`);
        resolve(parsed);
      } catch (e) {
        reject(e);
      }
    });
  });
}
