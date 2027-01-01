import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const front = 'front/onchain';
const dist = `${front}/dist`;
await mkdir(dist, { recursive: true });

const options = {
  bundle: true, platform: 'browser', format: 'iife', target: 'es2022',
  minify: true, sourcemap: false, write: false, external: ['/assets/*'],
};
const versions = new Map();
const builds = await Promise.all([
  build({ ...options, entryPoints: [`${front}/app.mjs`], outfile: `${dist}/app.js`, define: { global: 'globalThis' } }),
  build({ ...options, entryPoints: [`${front}/presale.mjs`], outfile: `${dist}/presale.js` }),
  build({ ...options, entryPoints: [`${front}/practice.mjs`], outfile: `${dist}/practice.js` }),
]);
for (const { outputFiles } of builds) {
  for (const file of outputFiles) {
    const name = file.path.split('/').at(-1);
    const digest = createHash('sha256').update(file.contents).digest('hex').slice(0, 12);
    const versioned = name.replace(/(\.[^.]+)$/, `-${digest}$1`);
    await writeFile(`${dist}/${versioned}`, file.contents);
    // The alpha gateway uses the stable CSS/JS names to serve its prefixed routes.
    await writeFile(file.path, file.contents);
    versions.set(`/assets/${name}`, `/assets/${versioned}`);
  }
}
const guideCss = await readFile(`${front}/architecture.css`);
const guideDigest = createHash('sha256').update(guideCss).digest('hex').slice(0, 12);
await writeFile(`${dist}/architecture-${guideDigest}.css`, guideCss);
versions.set('/architecture/style.css', `/assets/architecture-${guideDigest}.css`);

// Share the actual Race panel with the simulator without loading the wallet app.
const deck = await readFile(`${front}/index.html`, 'utf8');
function deckSection(name) {
  const section = deck.split(`<!-- ${name}:start -->`)[1]?.split(`<!-- ${name}:end -->`);
  if (section?.length !== 2) throw new Error(`Missing flight deck section: ${name}`);
  return section[0];
}
for (const page of ['index.html', 'presale.html', 'practice.html', 'architecture.html']) {
  let html = await readFile(`${front}/${page}`, 'utf8');
  if (page === 'practice.html') {
    // Skip the hidden full-resolution wallet preview, even during browser preloading.
    const panel = deckSection('race-panel').replace('src="/assets/ship-skins/racer1.png"', '');
    html = html.replace('<!-- race-panel -->', panel)
      .replace('<!-- race-result -->', deckSection('race-result'));
  }
  const versioned = html.replace(/\b(src|href)="([^"?]+)(?:\?[^\"]*)?"/g, (original, attribute, url) =>
    versions.has(url) ? `${attribute}="${versions.get(url)}"` : original);
  await writeFile(`${dist}/${page}.next`, versioned);
  await rename(`${dist}/${page}.next`, `${dist}/${page}`);
}
