// Lädt das offizielle Tor Expert Bundle für Windows von torproject.org,
// prüft die SHA-256-Prüfsumme und entpackt es nach ./tor
// Aufruf: npm run get-tor
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const VERSION = process.env.TOR_VERSION || '16.0.3';
const BASE = `https://dist.torproject.org/torbrowser/${VERSION}`;
const FILE = `tor-expert-bundle-windows-x86_64-${VERSION}.tar.gz`;
const root = path.join(__dirname, '..');
const target = path.join(root, 'tor');

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

(async () => {
  if (fs.existsSync(path.join(target, 'tor', 'tor.exe'))) {
    console.log('Tor ist schon da:', target);
    return;
  }
  console.log(`Lade Tor ${VERSION} ...`);
  const [archive, sums] = await Promise.all([
    download(`${BASE}/${FILE}`),
    download(`${BASE}/sha256sums-signed-build.txt`).then((b) => b.toString('utf8')),
  ]);
  const hash = crypto.createHash('sha256').update(archive).digest('hex');
  const line = sums.split('\n').find((l) => l.trim().endsWith(FILE));
  if (!line || !line.startsWith(hash)) throw new Error('Prüfsumme stimmt nicht. Abgebrochen.');
  console.log('Prüfsumme ok:', hash);

  fs.mkdirSync(target, { recursive: true });
  const tmp = path.join(require('os').tmpdir(), FILE);
  fs.writeFileSync(tmp, archive);
  execFileSync('tar', ['-xzf', tmp, '-C', target], { stdio: 'inherit' });
  fs.unlinkSync(tmp);
  console.log('Tor entpackt nach', target);
})().catch((err) => { console.error(err.message); process.exit(1); });
