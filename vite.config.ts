import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// GitHub Pages では https://<user>.github.io/<リポジトリ名>/ で公開されるので、
// base はリポジトリ名に合わせる。
const BASE = '/photo-log/';

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

/**
 * ビルド後に dist の全ファイルを列挙して Service Worker (sw.js) を書き出す。
 * 依存を増やさないため、Workbox などは使わず自前で生成する。
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'photo-log-sw',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const files = listFiles(outDir)
        .map((f) => relative(outDir, f).split('\\').join('/'))
        .filter((f) => f !== 'sw.js')
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync('src/sw-template.js', 'utf8');
      const sw = template
        .replace('__VERSION__', version)
        .replace('__FILES__', JSON.stringify(['./', ...files]));
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}

// 設定画面に出す版の名前（GitHub Actions ではコミットの短い ID）
const BUILD = `${(process.env.GITHUB_SHA ?? 'local').slice(0, 7)} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z`;

export default defineConfig({
  base: BASE,
  define: { __APP_BUILD__: JSON.stringify(BUILD) },
  plugins: [serviceWorker()],
  worker: { format: 'es' },
  build: { target: 'es2020' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
} as Parameters<typeof defineConfig>[0]);
