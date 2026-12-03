// Security audit of CGV's own code. Run: node tools/audit.js (part of every check before a release).
// Fails on patterns that are never allowed, and lists the few places that need a human look so a
// reviewer sees every one of them. See SECURITY.md.
'use strict';
const fs = require('fs'), path = require('path');
const R = p => path.join(__dirname, '..', p);
const files = ['src/core.js', 'src/compress.js', 'src/htscodecs.js', 'src/cram.js', 'src/genes.js', 'src/tracks.js', 'src/signal.js', 'src/app.js', 'src/signalview.js', 'src/i18n.js', 'src/index.html',
  // the transcriptome modules (LGVt build) are held to the same rules
  ...(fs.existsSync(R('src/rna')) ? fs.readdirSync(R('src/rna')).filter(f => f.endsWith('.js')).sort().map(f => 'src/rna/' + f) : [])];
let fails = 0;
const fail = (f, n, line, why) => { fails++; console.log(`FAIL ${f}:${n}  ${why}\n       ${line.trim().slice(0, 150)}`); };

// never allowed anywhere in our code
const FORBIDDEN = [
  [/\beval\s*\(/, 'eval runs text as code'],
  [/\bnew\s+Function\s*\(|[^.\w]Function\s*\(/, 'Function() runs text as code'],
  [/\bset(Timeout|Interval)\s*\(\s*['"`]/, 'a timer with a string runs text as code'],
  [/document\.write/, 'document.write'],
  [/\b(outerHTML|insertAdjacentHTML)\b/, 'HTML from strings outside the reviewed places'],
  [/\bimportScripts\s*\(|\bimport\s*\(/, 'loading code at run time'],
  [/\bWebSocket\b|\bEventSource\b|sendBeacon|XMLHttpRequest/, 'a network channel CGV does not use'],
  [/<script[^>]*\bsrc=|<link[^>]*\bhref=["']https?:/i, 'a remote script or stylesheet'],
  [/window\.(opener|parent|top)\b/, 'talking to other windows'],
  [/document\.cookie/, 'cookies'],
  [/credentials\s*:\s*['"]include/, 'requests with cookies to other sites'],
];
// allowed only in the listed files; every other use fails
const PLACES = [
  // a call of the browser's global fetch (methods named fetch on our own classes are not network calls)
  [code => /(^|[^.\w$])fetch\s*\(/.test(code.replace(/\basync\s+fetch\s*\(/g, '')),
    (f, code) => (f === 'src/core.js' && /\bfetch\s*\(\s*this\.url/.test(code)) || (f === 'src/app.js' && /\bfetch\s*\(\s*(UPDATE_URL|SAVE_URL)\b/.test(code)),
    'network request outside UrlSource and the update check (only links the user gave are read)'],
  // cookies only to the page's own server: one place, guarded by the same-origin check (see below)
  [code => /same-origin/.test(code), (f, code) => f === 'src/core.js' && /credentials: own \? 'same-origin' : 'omit'/.test(code), 'credentials other than \'omit\' outside UrlSource\'s same-origin check'],
  [code => /\bcredentials\s*:/.test(code) && !/credentials:\s*'omit'/.test(code), (f, code) => f === 'src/core.js' && /credentials: own \? 'same-origin' : 'omit'/.test(code), 'a request whose credentials are not \'omit\''],
  [code => /localStorage/.test(code), (f, code) => (f === 'src/app.js' && /PROFILE_KEY|LASTREF_KEY/.test(code)) || (f === 'src/signalview.js' && /SIG_PREF_KEY/.test(code)), 'browser storage other than the display profile, the last reference and the signal tracks\' drawing choices'],
  // IndexedDB keeps only the places (folders) the pickers open in
  [code => /indexedDB/.test(code), (f, code) => f === 'src/app.js' && /PLACE_DB/.test(code), 'IndexedDB other than the pickers\' places'],
  [code => /https?:\/\/[^\s'"`)…]/.test(code),
    (f, code, line) => (f === 'src/app.js' && /^\s*(hg38|hg19|chm13):/.test(line)) || (f === 'src/app.js' && /^const (GENE_SITE|LGV_SITE) = 'https:\/\/avlavrov\.github\.io\/LGV\/(genes\/)?';$/.test(line)) || (f === 'src/app.js' && line === "const LGV_SRC = 'https://github.com/avlavrov/LGV';") || (f === 'src/i18n.js') || (f === 'src/index.html' && /placeholder=/.test(line)),
    'a fixed web address (allowed: the public reference presets and LGV\'s own gene files only)'],
];
const reviewed = []; // innerHTML lines: each must pass every value through esc()

for (const f of files) {
  const lines = fs.readFileSync(R(f), 'utf8').split('\n');
  lines.forEach((line, i) => {
    const n = i + 1, code = line.replace(/(^|[^:\\])\/\/.*$/, '$1').replace(/\/\*.*?\*\//g, '');
    if (/^\s*(\/\/|\*)/.test(line) || !code.trim()) return;
    for (const [re, why] of FORBIDDEN) if (re.test(code)) fail(f, n, line, why);
    for (const [hit, allowed, why] of PLACES) if (hit(code) && !allowed(f, code, line)) fail(f, n, line, why);
    if (/innerHTML\s*=/.test(code)) {
      // every ${...} on the line is esc(...), a number/boolean we built, or an already-escaped fragment
      const parts = [...code.matchAll(/\$\{([^}]*)\}/g)].map(m => m[1].trim());
      const loose = parts.filter(x => !/^esc\(/.test(x) && !/^(cols\.length|rows|code|i|kind|on|act|val|\(?on \?|P\.cardPair|!P\.cardPair|cls \?|P\.cardPair \?)/.test(x) && !/^col\.title \?|^goMate \?|^linesHtml\(/.test(x));
      reviewed.push(`${f}:${n}`);
      if (loose.length) fail(f, n, line, 'innerHTML with a value not passed through esc(): ' + loose.join(', '));
    }
  });
}
// file readers report damage only as CgvError (a clear message for the user), never a bare Error
for (const f of ['src/core.js', 'src/compress.js', 'src/htscodecs.js', 'src/cram.js', 'src/tracks.js', 'src/signal.js']) fs.readFileSync(R(f), 'utf8').split('\n').forEach((line, i) => {
  if (/throw\s+(new\s+(?!CgvError\b)\w*Error\b|['"`])/.test(line.replace(/\/\/.*$/, ''))) fail(f, i + 1, line, 'a file reader throws something other than CgvError');
});
// every reader of file data has a fuzzing campaign in the tests
{
  const tests = ['tools/test-fuzz.js', 'tools/test-cram.js', 'tools/test-signal.js'].map(f => fs.readFileSync(R(f), 'utf8')).join('\n');
  const need = { 'BAM records': /BAM records, damage/, 'BAM header': /BAM header, damage/, BAI: /BAI index, damaged/, BGZF: /BGZF block headers/, '.fai': /FASTA index \(\.fai\), damaged/, '.gzi': /FASTA \.gzi, damaged/, 'FASTA indexing': /FASTA indexed in the browser, damaged/, CRAM: /fuzzing records/, 'CRAM codecs': /fuzzing/, locus: /locus field/, profile: /pasted profile/, 'lgv-host block': /lgv-host block:/, 'launch parameters': /launch parameters:/, 'annotation tracks': /Annotation tracks \(BED/, 'TDF and bigWig': /fuzz \$\{name\}/ };
  const miss = Object.keys(need).filter(k => !need[k].test(tests));
  if (miss.length) { fails++; console.log('FAIL no fuzzing campaign for: ' + miss.join(', ')); } else console.log('OK   every file reader has a fuzzing campaign: ' + Object.keys(need).join(', '));
}
// server mode (SECURITY.md): UrlSource sends cookies only when the link's origin is exactly the page's
// own (http/https) origin, and the host block's paths must stay on that origin
{
  const core = fs.readFileSync(R('src/core.js'), 'utf8'), app = fs.readFileSync(R('src/app.js'), 'utf8');
  const need = [
    [core, /const own = isPageOrigin\(this\.url\);/, 'UrlSource decides cookies by isPageOrigin(this.url)'],
    [core, /function isPageOrigin\(u\) \{ if \(!PAGE_ORIGIN\) return false; try \{ return new URL\(u\)\.origin === PAGE_ORIGIN; \}/, 'isPageOrigin compares the exact origin'],
    [core, /let PAGE_ORIGIN = typeof location !== 'undefined' && \/\^https\?:\$\/\.test\(location\.protocol\) \? location\.origin : '';/, 'PAGE_ORIGIN only for http/https pages'],
    [app, /return x\.origin === b\.origin && !\/\^\\\/\\\/\|\\\\\/\.test\(x\.pathname\) \? x\.href : null;/, 'ownPath keeps only paths on the page\'s origin, never one that becomes //host'],
    [app, /if \(HOST && !onDataPath\(u, location\.href, HOST\.dataPaths\)\) return null;/, 'server mode reads only the server\'s data paths'],
    [app, /return r \|\| \{ cfg: Object\.assign\(lockedHost\(location\.href\), \{ locked: true \}\)/, 'a broken lgv-host block fails closed (locked mode)'],
  ];
  const miss = need.filter(([src, re]) => !re.test(src)).map(x => x[2]);
  if (miss.length) { fails++; console.log('FAIL server-mode checks changed: ' + miss.join('; ')); } else console.log('OK   server mode: cookies only to the page\'s own origin; host paths same-origin only');
}
// top-level names must not repeat across the scripts that share one page (core + cram + app + i18n)
{
  const seen = new Map();
  for (const f of ['src/i18n.js', 'src/core.js', 'src/compress.js', 'src/htscodecs.js', 'src/cram.js', 'src/genes.js', 'src/tracks.js', 'src/signal.js', 'src/app.js', 'src/signalview.js']) for (const m of fs.readFileSync(R(f), 'utf8').matchAll(/^(?:const|let|var|class|function|async function) ([A-Za-z_$][\w$]*)/gm)) {
    if (seen.has(m[1])) { fails++; console.log(`FAIL ${f}: top-level name ${m[1]} is also declared in ${seen.get(m[1])}`); } else seen.set(m[1], f);
  }
  console.log('OK   top-level names checked across the page\'s scripts: ' + seen.size);
}
// the local build must carry the strict Content Security Policy
for (const name of ['LGV.html', 'LGVt.html']) {
  const dist = R('dist/' + name);
  if (!fs.existsSync(dist)) continue;
  const h = fs.readFileSync(dist, 'utf8');
  const csp = (h.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  if (!/default-src 'none'/.test(csp) || /unsafe-eval/.test(csp) || !/script-src 'unsafe-inline'/.test(csp)) { fails++; console.log('FAIL dist/' + name + ': the Content Security Policy is missing or weakened: ' + csp); }
  else console.log('OK   dist/' + name + ' carries the strict Content Security Policy');
}
// no third-party packages
if (fs.existsSync(R('package.json'))) { const pj = JSON.parse(fs.readFileSync(R('package.json'))); if (Object.keys(pj.dependencies || {}).length) { fails++; console.log('FAIL package.json lists runtime dependencies'); } }
console.log(`OK   innerHTML places, each checked for esc(): ${reviewed.join(', ')}`);
console.log(fails ? `\n${fails} problem(s)` : '\nAudit passed');
process.exit(fails ? 1 : 0);
