// Builds one self-contained HTML: template + i18n + core + app + demo data (base64).
'use strict';
const fs = require('fs'), path = require('path');
const R = p => path.join(__dirname, '..', p);
const b64 = f => fs.readFileSync(R('demo/' + f)).toString('base64');
const demo = `const DEMO = ${JSON.stringify({ bam: b64('demo.bam'), bai: b64('demo.bam.bai'), fa: b64('demo.fa'), fai: b64('demo.fa.fai') })};`;
const safe = s => s.replace(/<\/script/gi, '<\\/script');
// Two builds from the same sources (one branch, so everything of the main version is in both):
// - LGV.html: the main version;
// - LGVt.html: the transcriptome version = the main version + the modules in src/rna/ (RNA-seq). The
//   main build holds none of their code, so they cannot break it. It says LGVt in its title and top bar.
const BUILD_ID = new Date().toISOString(), BUILD_DATE = BUILD_ID.slice(0, 10);
const MANE_VER = (fs.readFileSync(R('data/mane.grch38.tsv'), 'utf8').match(/^#(?:CGV|LGV) MANE \S+ (v[\d.]+)/m) || [, ''])[1];
const maneTsv = fs.readFileSync(R('data/mane.grch38.tsv'), 'utf8');
const RNA_DIR = R('src/rna'), rnaFiles = fs.existsSync(RNA_DIR) ? fs.readdirSync(RNA_DIR).filter(f => f.endsWith('.js')).sort() : [];
const rd = f => fs.readFileSync(R(f), 'utf8');
function build(flavor) {
  let html = rd('src/index.html');
  if (flavor === 't') html = html.replace('<title>LGV</title>', '<title>LGVt</title>').replace('title="About LGV">LGV</button>', 'title="About LGV">LGVt</button>');
  const rna = flavor === 't' ? rnaFiles.map(f => '\n' + rd('src/rna/' + f)).join('') : '';
  html = html.replace('/*DEMO*/', () => demo).replace('/*I18N*/', () => safe(rd('src/i18n.js')))
    .replace('/*CORE*/', () => safe(rd('src/core.js') + '\n' + rd('src/compress.js') + '\n' + rd('src/htscodecs.js') + '\n' + rd('src/cram.js')))
    .replace('/*APP*/', () => safe((rd('src/genes.js') + '\n' + rd('src/tracks.js') + '\n' + rd('src/signal.js') + '\n' + rd('src/app.js') + '\n' + rd('src/signalview.js') + rna).replace('__MANE__', MANE_VER).replace("'__FLAVOR__'", JSON.stringify(flavor === 't' ? 'LGVt' : 'LGV'))))
    .replace('/*CYTO*/', () => safe(rd('data/cytoband.grch38.tsv')));
  // the build's content id: the same sources and data give the same id wherever and whenever they are
  // built (here or by the site's workflow), so a saved copy is told about a new version only when the
  // program itself changed (the inputs are hashed, not the packed output, which depends on zlib)
  const hash = require('crypto').createHash('sha256').update(html).update('\0').update(maneTsv).digest('hex').slice(0, 12);
  html = html.replace('__BUILD_DATE__', BUILD_DATE).replace('__BUILD_ID__', BUILD_ID).replace('__BUILD_HASH__', hash)
    // MANE transcripts (data/mane.grch38.tsv), packed (tools/pack-genes.js) + base64: read by src/genes.js at start
    .replace('/*MANE*/', () => require('./pack-genes.js').packGenes(maneTsv).toString('base64'));
  // every inline script must compile: a syntax error would leave the page blank
  const vm = require('vm');
  for (const m of html.matchAll(/<script(?![^>]*type="text\/plain")[^>]*>([\s\S]*?)<\/script>/g)) {
    try { new vm.Script(m[1]); } catch (e) { console.error('Build stopped: a script does not compile (' + (flavor || 'main') + '):', e.message); process.exit(1); }
  }
  // for local use and any web server: a full document with a strict CSP
  const local = '<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; connect-src https: http://localhost:* http://127.0.0.1:*; worker-src blob:">\n'
    + '<style>body{margin:0}</style>\n</head>\n<body>\n' + html + '\n</body>\n</html>\n';
  return { html, local, hash };
}
fs.mkdirSync(R('dist'), { recursive: true });
const M = build(''), Tt = build('t');
// for claude.ai: no <html>/<head> of its own — the platform adds them
fs.writeFileSync(R('dist/artifact.html'), M.html);
fs.writeFileSync(R('dist/LGV.html'), M.local);
fs.writeFileSync(R('dist/artifact-t.html'), Tt.html);
fs.writeFileSync(R('dist/LGVt.html'), Tt.local);
const BUILD_HASH = M.hash, local = M.local, html = M.html;
// what the update check of saved copies compares (published next to LGV.html)
const VERS = fs.existsSync(R('data/versions.json')) ? JSON.parse(fs.readFileSync(R('data/versions.json'), 'utf8')) : {};
fs.writeFileSync(R('dist/version.json'), JSON.stringify({ build: BUILD_ID, hash: BUILD_HASH, mane: MANE_VER, gencode: VERS.gencode || '' }) + '\n');
console.log('build ' + BUILD_HASH + ':', 'dist/LGV.html', (local.length / 1024).toFixed(0), 'KB; dist/artifact.html', (html.length / 1024).toFixed(0), 'KB; dist/LGVt.html', (Tt.local.length / 1024).toFixed(0), 'KB (' + rnaFiles.length + ' RNA modules)');
