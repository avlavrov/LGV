// Base counts at one position (coverage card, fetch with opts.countAt) against counting the same
// reads one by one from parsed records, as the card did before. BAM and CRAM demo data, every
// filter set used by the view. Optional: node tools/test-covcount.js deep.bam pos — time on a deep file.
'use strict';
const fs = require('fs'), path = require('path');
const C = require('../src/core.js'), R = require('../src/cram.js');
const D = path.join(__dirname, '..', 'demo'), T = path.join(__dirname, '..', 'test', 'cram');
const src = (d, f) => new C.FileSource(new Blob([fs.readFileSync(path.join(d, f))]), f);
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fails++; };
const BASE = '=ACMGRSVTWYHKDBN';
// the card's former count, from parsed records
function slow(reads, pos) {
  const N = { A: [0, 0, 0, 0], C: [0, 0, 0, 0], G: [0, 0, 0, 0], T: [0, 0, 0, 0], N: [0, 0, 0, 0] }, del = [0, 0], ins = [0, 0];
  for (const r of reads) {
    const s = r.flag & 16 ? 1 : 0;
    let rp = r.pos; for (const cg of r.cigar) { const op = cg & 15, n = cg >>> 4; if (op === 1 && rp === pos + 1) { ins[s]++; break; } if (op === 0 || op === 2 || op === 3 || op === 7 || op === 8) rp += n; if (rp > pos + 1) break; }
    const at = C.queryAt(r, pos); if (!at) continue;
    if (at.del) { del[s]++; continue; }
    if (!r.lseq) continue;
    const by = r.seq[at.qi >> 1]; let b = BASE[at.qi & 1 ? by & 15 : by >> 4]; if (!N[b]) b = 'N';
    N[b][s]++; const q = r.qual[at.qi]; if (q !== 255) { N[b][2] += q; N[b][3]++; }
  }
  return { base: [N.A, N.C, N.G, N.T, N.N], del, ins };
}
const filters = [null, { minMapq: 0, hideDuplicates: true, hideSecondary: true, hideSupplementary: false, hideQcFail: true }, { minMapq: 30, hideDuplicates: true, hideSecondary: true, hideSupplementary: true, hideQcFail: true }];

(async () => {
  if (process.argv[2]) {
    const f = process.argv[2], pos = +process.argv[3];
    const bam = await new C.BamFile(new C.FileSource(new Blob([fs.readFileSync(f)])), new C.FileSource(new Blob([fs.readFileSync(f + '.bai')]))).open();
    for (let k = 0; k < 3; k++) {
      let t = performance.now(); const a = await bam.fetch(0, pos, pos + 1, { filters: filters[1], countAt: pos }); const t1 = performance.now() - t;
      t = performance.now(); const b = await bam.fetch(0, pos, pos + 1, { filters: filters[1] }); const t2 = performance.now() - t;
      ok(JSON.stringify(a.counts) === JSON.stringify(slow(b.reads, pos)), `deep: ${a.total} reads, counts ${Math.round(t1)} ms (reads built: ${Math.round(t2)} ms, before sending them to the page)`);
    }
    process.exit(fails ? 1 : 0);
  }
  const bam = await new C.BamFile(src(D, 'demo.bam'), src(D, 'demo.bam.bai')).open();
  const fa = await new C.IndexedFasta(src(D, 'demo.fa'), src(D, 'demo.fa.fai')).open();
  const files = [['BAM', bam]];
  for (const f of ['g30.cram', 'v30.cram']) {
    const cram = await new R.CramFile(src(T, f), src(T, f + '.crai')).open();
    cram.refProvider = async (id, a, b) => fa.fetch(cram.refs[id].name, a, b);
    files.push([f, cram]);
  }
  // every position around the SNVs, the deletions (3 bp and 3 kb), the insertion, the duplicated segment, both contig ends
  const spots = [[0, 0, 300], [0, 11900, 12100], [0, 14950, 15050], [0, 17900, 18100], [0, 20900, 21100], [0, 24900, 25100], [0, 27950, 28050], [0, 30000, 30100], [0, 39800, 40000], [1, 900, 1200]];
  for (const [name, f] of files) {
    let n = 0, bad = [], depth = 0, nIns = 0, nDel = 0;
    for (const flt of filters) for (const [rid, a, b] of spots) {
      const reads = (await f.fetch(rid, a, b, { filters: flt })).reads;
      for (let pos = a; pos < b; pos++) {
        const want = slow(reads.filter(r => r.pos <= pos + 1 && r.end > pos), pos);
        const got = (await f.fetch(rid, pos, pos + 1, { filters: flt, countAt: pos })).counts;
        n++; if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${rid}:${pos}`);
        depth = Math.max(depth, got.base.reduce((s, v) => s + v[0] + v[1], 0)); nIns += got.ins[0] + got.ins[1]; nDel += got.del[0] + got.del[1];
      }
    }
    ok(!bad.length && nIns > 0 && nDel > 0, `${name}: ${n} positions × filters equal to counting parsed reads (max depth ${depth}, ${nIns} insertions, ${nDel} deletions seen)` + (bad.length ? '; differ at ' + bad.slice(0, 5).join(', ') : ''));
  }
  const r = await bam.fetch(0, 12000, 12001, { countAt: 12000 });
  ok(r.reads.length === 0 && r.total > 0 && !r.cov.blocks.size, 'countAt returns no reads and no coverage, only counts');
  console.log(fails ? `${fails} FAILED` : 'all OK');
  process.exit(fails ? 1 : 0);
})();
