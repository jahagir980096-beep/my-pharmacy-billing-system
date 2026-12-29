import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// Bundle TypeScript SPA with Bun
execFileSync('bun', ['build', path.join(ROOT, 'src/main.ts'), '--outdir', DIST, '--target', 'browser', '--minify'], {
  stdio: 'inherit',
  cwd: ROOT,
});

// Copy CSS
fs.copyFileSync(path.join(ROOT, 'src/styles.css'), path.join(DIST, 'styles.css'));

// Copy static public assets (supports nested subdirectories cleanly)
const PUBLIC_DIR = path.join(ROOT, 'public');
if (fs.existsSync(PUBLIC_DIR)) {
  for (const name of fs.readdirSync(PUBLIC_DIR)) {
    fs.cpSync(path.join(PUBLIC_DIR, name), path.join(DIST, name), { recursive: true });
  }
}

// Copy index.html pointing to bundled main.js & styles.css
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
fs.writeFileSync(path.join(DIST, 'index.html'), html);

console.log('Build complete -> dist/');
