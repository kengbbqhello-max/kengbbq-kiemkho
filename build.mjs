// Dựng dist cho Cloudflare Pages (project kengbbq-kiemkho): node build.mjs. Gộp CSS, minify JS/CSS bằng esbuild.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, basename, join } from 'node:path';
import { transformSync } from 'esbuild';

rmSync('dist', { recursive: true, force: true }); mkdirSync('dist/assets', { recursive: true });
cpSync('public', 'dist', { recursive: true });

// Minify JS/CSS bằng esbuild, gộp CSS theo từng trang, và content-hash (/assets/<name>.<hash8>.<ext>) lặp cố định điểm
const hash8 = buf => createHash('sha256').update(buf).digest('hex').slice(0, 8);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootFiles = readdirSync('dist', { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
const jsFiles = rootFiles.filter(f => f.endsWith('.js'));
const cssFiles = rootFiles.filter(f => f.endsWith('.css'));
const htmlFiles = rootFiles.filter(f => f.endsWith('.html'));

const contents = new Map(jsFiles.map(f => [f, transformSync(readFileSync(join('dist', f), 'utf8'), { loader: 'js', minify: true, target: 'es2022' }).code]));
const applyMap = (text, map) => {
  let out = text;
  for (const [oldUrl, newUrl] of map) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
let finalMap = new Map(jsFiles.map(f => ['/' + f, '/' + f]));
let finalContents = new Map(contents);
let converged = false;
for (let pass = 0; pass < 8; pass++) {
  const nextContents = new Map();
  const nextMap = new Map();
  for (const f of jsFiles) {
    const out = applyMap(contents.get(f), finalMap);
    const ext = extname(f), base = basename(f, ext);
    nextContents.set(f, out);
    nextMap.set('/' + f, `/assets/${base}.${hash8(out)}${ext}`);
  }
  const same = [...nextMap].every(([k, v]) => finalMap.get(k) === v);
  finalMap = nextMap;
  finalContents = nextContents;
  if (same) { converged = true; break; }
}
if (!converged) throw new Error('Không hội tụ hash asset sau 8 lượt (có import vòng tròn?)');

const writtenAssets = new Set();
for (const f of jsFiles) {
  const newUrl = finalMap.get('/' + f);
  writeFileSync(join('dist', newUrl.slice(1)), finalContents.get(f));
  writtenAssets.add(newUrl);
  unlinkSync(join('dist', f));
}

const cssRaw = new Map(cssFiles.map(f => [f, readFileSync(join('dist', f), 'utf8')]));
const cssBundles = new Map();
const cssLinkRe = /(?:<link\s+rel=["']stylesheet["']\s+href=["']\/([^"'/?#]+\.css)["']\s*\/?>\s*)+/gi;
const bundleCssInHtml = (html, label) => html.replace(cssLinkRe, block => {
  const hrefs = [...block.matchAll(/href=["']\/([^"'/?#]+\.css)["']/gi)].map(m => m[1]);
  const key = hrefs.join('+');
  if (!cssBundles.has(key)) {
    for (const h of hrefs) if (!cssRaw.has(h)) throw new Error(`Thiếu file CSS /${h} trong ${label}`);
    const min = transformSync(hrefs.map(h => cssRaw.get(h)).join('\n'), { loader: 'css', minify: true }).code;
    const name = hrefs.length === 1 ? basename(hrefs[0], '.css') : 'app';
    const url = `/assets/${name}.${hash8(min)}.css`;
    writeFileSync(join('dist', url.slice(1)), min);
    writtenAssets.add(url);
    cssBundles.set(key, { url, css: min });
  }
  return `<link rel="stylesheet" href="${cssBundles.get(key).url}">\n`;
});

const oldUrls = [...finalMap.keys(), ...cssFiles.map(f => '/' + f)];
const verifyText = (label, text) => {
  for (const oldUrl of oldUrls) {
    if (new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`).test(text)) {
      throw new Error(`Chưa đổi hết đường dẫn ${oldUrl} trong ${label}`);
    }
  }
  for (const m of text.matchAll(/\/assets\/[A-Za-z0-9_.-]+/g)) {
    if (!writtenAssets.has(m[0]) || !existsSync(join('dist', m[0].slice(1)))) {
      throw new Error(`Thiếu file đích ${m[0]} trong ${label}`);
    }
  }
  for (const m of text.matchAll(/\/(?:vendor|fonts|img)\/[A-Za-z0-9_./-]+\.(?:js|css|wasm|woff2?|png|webp|svg|jpg|jpeg|ico)/g)) {
    if (!existsSync(join('dist', m[0].slice(1)))) {
      throw new Error(`Thiếu tài nguyên tĩnh ${m[0]} trong ${label}`);
    }
  }
};

for (const f of htmlFiles) {
  const htmlPath = join('dist', f);
  const updated = applyMap(bundleCssInHtml(readFileSync(htmlPath, 'utf8'), f), finalMap);
  writeFileSync(htmlPath, updated);
  verifyText(f, updated);
}
for (const f of cssFiles) unlinkSync(join('dist', f));
for (const { url, css } of cssBundles.values()) verifyText(url, css);
for (const f of jsFiles) verifyText(finalMap.get('/' + f), finalContents.get(f));

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', '/internal/*', '/sso'], exclude: [] }, null, 1));
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "kengbbq-kiemkho"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy gần database (Supabase Tokyo), đỡ mỗi truy vấn một vòng xa
[placement]
mode = "smart"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
writeFileSync('dist/_headers', `/assets/*
  Cache-Control: public, max-age=31536000, immutable
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/vendor/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=86400
/img/*
  Cache-Control: public, max-age=604800
/logo.png
  Cache-Control: public, max-age=604800
/*.html
  Cache-Control: public, max-age=0, must-revalidate
/
  Cache-Control: public, max-age=0, must-revalidate
`);
console.log('Đã dựng dist (' + writtenAssets.size + ' assets đã minify & hash)');
