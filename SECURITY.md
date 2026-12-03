# Security in LGV

LGV shows patients' genomic data, so the rule is simple: **data goes only between the source the
user chose and the user's device.** LGV sends nothing anywhere by itself.

## Rules for all code

1. **No third-party packages at run time.** Nothing is installed from npm. Code from others is used
   only as a copy of a fixed, reviewed version inside this repository, with its license, read line by
   line before it is added (see "Code from others" below).
2. **No code from text.** No `eval`, `new Function`, timers with strings, or code loaded at run time.
3. **Text from files is text.** Read names, tags, sample names and file names are shown with
   `textContent` or passed through `esc()`; HTML is built from strings only in a few reviewed places.
4. **Network only to what the user gave.** The only network call is `UrlSource` reading the links the
   user typed, plus the public reference presets: GRCh38 opens at start by default (sequence only,
   from the IGV team's public bucket; View → "At start open" changes it or turns it off). Gene search
   needs no network: the MANE gene table is bundled with LGV, so typed gene names never leave the
   computer. Two calls go to LGV's own site only: parts of the public Ensembl gene files when
   those tracks are on (`GENE_SITE`), and one `version.json` request from a copy opened off the site
   (`UPDATE_URL`, no credentials or referrer; the answer is checked before use). Requests carry no
   cookies, except to the page's own server (server mode, below). No telemetry, no CDN, no
   fonts from the web. The local build carries a strict Content Security Policy
   (`default-src 'none'`, no `unsafe-eval`, connections only over HTTPS or to this computer).
5. **Little storage, no access kept.** Saved in the browser: the display profile; the last reference
   (`lgv.lastRef`: a public preset, a link without a key — signed links with `X-Amz-*`, `sig`,
   `token`, `key` and the like are not kept — or a file's name only); the places the file pickers open
   in (IndexedDB `lgv-places`: a file or folder handle used only as the picker's `startIn`, which gives
   no access by itself; permission is never requested for it). Tokens, links to samples and access to
   files are never saved. Folders the user lets LGV read (Chrome, Edge: to find the index next to a
   chosen file) are read only and kept in memory for the session. The audit allows storage only for
   these keys.
6. **Every file is untrusted.** Parsers check every read against the data's bounds, check sizes from
   the file against limits before allocating, verify checksums where the format has them, and turn
   any damage into a clear error instead of a crash or a hang. Heavy reading runs in Web Workers.

## Automatic checks

- `node tools/audit.js` fails on any forbidden pattern above (eval, Function, network calls outside
  `UrlSource`, storage other than the profile, fixed web addresses, HTML built with values not
  passed through `esc()`), checks that the build carries the Content Security Policy, and lists every
  place where HTML is built so a reviewer sees each one.
- `node tools/test-fuzz.js` fuzzes BGZF, the BAM header and records, BAI, FASTA with .fai and .gzi,
  FASTA indexing in the browser, the locus field and a pasted profile (see stage 7 below).
- `node tools/test-cram.js` includes fuzzing: hundreds of randomly damaged CRAM files must each end
  in a clear error, never an unexpected exception or a hang; with checksums switched off the damage
  reaches the record decoder itself.
- Sizes are capped before anything is allocated (`CRAM_LIMITS`): blocks, containers, read length and
  bases per slice, so values that cost no input (a one-symbol Huffman code) cannot inflate memory.
- The audit also checks that the page's scripts declare no top-level name twice.
- CRAM: the CRC32 of every block and container header is always verified (there is no switch to
  turn it off in the page), and each slice's MD5 of its reference stretch is compared with the loaded
  reference, so a different reference cannot silently change the bases shown.
- CRAM and BAM are decoded in Web Workers; the page owns the reference and answers the workers'
  requests for bases, so the workers see only the sample files and the bases they ask for.

- bzip2 and xz/LZMA2 (`src/compress.js`) are LGV's own code: output never grows past the size the
  CRAM block states, distances and table entries are checked, and bzip2 block/stream CRCs and xz
  CRC32/CRC64 are verified. An xz stream written without a check (CRAM's never are: htslib uses
  CRC32) is still covered by the CRAM block's own CRC32.
- `test/codecs`: each codec against its reference encoder (htscodecs' tools in every mode, Python's
  bz2 and lzma), and damaged copies of each.

## Review of all of LGV (stage 7)

Every reader of file data outside CRAM was reviewed line by line and fuzzed the same way as CRAM
(`node tools/test-fuzz.js`, 300 cases per campaign by default, the same seed every run).

- **BGZF** (BAM, bgzip FASTA): every header field is checked (magic, XLEN, BSIZE, ISIZE ≤ 64 KB); the
  CRC32 and length of every inflated block are compared with the block's trailer, as htslib does;
  inflating stops as soon as the output passes the block size, so a tiny "deflate bomb" (51 KB that
  inflates to 50 MB) ends at 64 KB with an error. Before, a damaged block was inflated without any
  check, and damaged data could reach the screen as real reads. Cost: about 20 ms per 1 Mb window.
- **BAM header**: text length, number of contigs, name lengths and contig lengths are checked before
  use (before, a negative length read the header from the wrong place).
- **BAM records**: block_size is capped at 64 MB and must hold the fields it declares; the read name
  must end in NUL; CIGAR operations must be valid; a stored sequence must be as long as the CIGAR
  says (htslib's rule); read length ≤ 8 Mb. Before, a damaged record made LGV buffer the rest of the
  file looking for its end, or loop over a 268-million-base CIGAR operation: the fuzzer ran the old
  code out of memory (checked by switching the record check off).
- **Coverage** visits only the part of an alignment inside the window, so a huge deletion or match
  costs nothing outside it (BAM and CRAM).
- **Tags**: a tag area that ends early or a `B` array longer than the record ends the tag list
  instead of throwing; what was read before is kept.
- **BAI**: every count (contigs, bins, chunks, intervals) is checked against the bytes left before it
  is used (before, a negative count walked backwards through the index).
- **FASTA**: `.fai` lines must be whole numbers with bytes per line = bases + 1 or 2, else an error
  names the line; `.gzi` entries must increase and blocks hold at most 64 KB; an ordinary gzip FASTA
  is unpacked to at most 4 GB.
- **Links**: a server that ignores Range, or sends more than was asked for, cannot make LGV
  download more than it needs: bodies are read in pieces and cut at the requested length; a file
  read whole (an index) is capped at 512 MB; reading past 256 MB of a server without Range support is
  an error that says so.
- **Workers**: a worker that does not answer in 60 s (30 s for opening) is stopped and replaced, the
  user sees an error, and the track opens its file again in the new worker on the next read. The page
  does not retry the same data itself, so a stuck decoder never freezes the view.
- **Locus field**: positions are clamped to the contig, `500-100` is read as `100-500`, and numbers
  too large to be exact are refused.
- **Pasted or stored profile**: besides own keys only, every value must have the default's type, numbers
  are clamped to a range (read height 1–24 px, and so on), choices must be one of the known ones and
  tags two characters; unknown keys are dropped.
- **Audit additions**: file readers may throw only `CgvError`; every reader must have a fuzzing
  campaign in the tests (the audit fails if one is removed).
- Found while fixing: a record without a stored sequence (SEQ `*`, common for secondary alignments)
  was drawn with every base as a mismatch; it now shows no mismatches.

## Data from others

| Data | Source | Version | Terms | Use |
| --- | --- | --- | --- | --- |
| Chromosome bands, GRCh38 (`data/cytoband.grch38.tsv`) | ideogram by Eric Weitz, `data/bands/native/homo-sapiens.json` | 850-band resolution, NCBI | CC0 (public domain) | chromosome map |
| MANE Select and MANE Plus Clinical transcripts, GRCh38 (`data/mane.grch38.tsv`, made by `tools/make-mane.py`) | MANE summary (NCBI / EMBL-EBI) and Ensembl 111 exon coordinates, as exported by genome-nexus-importer (`data/common_input/MANE.GRCh38.v1.2.summary.txt`, `data/grch38_ensembl111/export/ensembl_biomart_transcripts.json.gz`) | MANE v1.2 | public data, no restrictions (NCBI, Ensembl) | gene track and gene search; all 19,268 transcripts on chr1–22, X, Y; every Ensembl transcript version matched the MANE summary |

## Opening from a link

`LGV.html#ref=…&file=…&index=…&locus=…` opens data named in the address. Only https links (and http on
this computer) and paths starting with `/` on the page's own server (any path of it in the normal
mode, e.g. `/data/x.bam`; resolved against the page; `//host`, backslashes, spaces and other schemes
are refused; in server mode only the server's data paths, see below) are read, at most 50 files; access tokens are never taken from or put into a link;
LGV still sends nothing anywhere — the links are only read. The "Link" button builds such a link from
what was opened by link; files from the computer are left out.

## Server mode

A company server (LGV server) may serve LGV.html behind its sign-in. It adds one data block to the
page, `<script type="application/json" id="lgv-host">` (data, never run; it does not change the
hashes of the page's scripts), placed before LGV's scripts. Rules:

- **Cookies only to the page's own origin.** `UrlSource` sends `credentials: 'same-origin'` only when
  the link's origin is exactly the page's origin (scheme, host and port) and the page itself was
  served over http or https; every other request keeps `credentials: 'omit'`. A page opened from
  disk sends cookies nowhere. Workers run from `blob:` URLs, so the page tells them its origin. The
  browser enforces the same rule on its side ('same-origin' never sends cookies to another origin).
  The audit allows `same-origin` in this one place only and forbids `include`.
- **The block is checked field by field**: a JSON object of at most 64 KB; known keys only
  (`references`, `geneBase`, `catalogUrl`, `linkTemplate`, `loginUrl`, `updateCheck: false`,
  `dataPaths`); every address must be a path starting with one `/` that resolves to the page's own
  origin and never to a path starting with `//`; reference ids
  `[A-Za-z0-9._-]`, at most 50 references, labels without control characters; the link template may
  hold `{sample}`, `{locus}` and `{ref}` only as whole values of query parameters. A bad field is
  dropped and named (only its name) in the diagnostic log. A block that is present but broken (not a
  JSON object, over 64 KB, the wrong element, or a page not served over http/https) **fails closed**:
  LGV runs locked — the default data paths of this server only, no public presets, no gene tracks,
  no update check, no Link or Catalog — and says so. Only a page with no block at all is the normal
  LGV. Values from the block are shown as text (`textContent`, `esc()`).
- **Data paths only.** In server mode a link given at launch or typed is read only when it lies under
  one of the block's `dataPaths` (default `/d/` and `/ref/`), checked on the path as written: no `.`
  or `..` segment, no `//`, no backslash, no encoded `/`, `\`, `.` or `%`, and the path decoded once
  must equal the path the browser requests. So a crafted link cannot make LGV send a request with the
  session cookie to another endpoint of the server (`/logout`, `/admin/…`). The server's references
  and gene files (named by the block itself) are read as given.
- **No request outside the origin.** With the block, the public reference presets are replaced by the
  server's, gene tracks come from `geneBase` (or are off), the update check and the links to LGV's
  site are off, and links typed or given at launch are read only when they are on the page's origin.
  The server's own CSP (`connect-src 'self'`) enforces the same in the browser.
- **No tokens in links.** In server mode Link builds the server's link from its template with sample
  ids taken from data paths `/d/<token>/<sampleId>/<file>` — the token is never copied — and the
  loci. A 401 from the page's own server shows "Session expired — sign in again" with a link to the
  server's sign-in page whose `next` is that same token-free link (or the page's path) and always
  starts with one `/` and a path character; nothing is retried.
- **Nothing kept.** In server mode LGV stores no last reference (`lgv.lastRef`): data paths carry
  tokens. In the normal mode a link on the page's own origin under `/d/` or `/ref/` is not stored
  either.
- **What the server must do** (LGV relies on it):
  - put the block before LGV's scripts and escape `<` in its JSON as `\u003c`, so it cannot end the
    `<script>` element;
  - answer data and reference requests without a valid session with **401**, never a redirect to the
    sign-in page (a redirect would be read as file data);
  - never change state on GET (sign-out, deletions, settings: POST with a CSRF check) — LGV's reads are
    GETs that carry the session cookie;
  - check `next` after sign-in: one `/` followed by a path character, no `//`, no `\`, no scheme;
  - send its own CSP header (`connect-src 'self'`) as the second barrier.
- **Tests**: `tools/test-fuzz.js` fuzzes the block parser, own paths, the link template and the launch
  parameters (every kept address must stay on the origin); `tools/test-core.js` checks the cookie
  rule; `tools/test-server-mode.py` runs LGV against `tools/test-server.js` in headless Chromium and
  records every request.

## Annotation tracks (BED, bedGraph, VCF, GTF, GFF3)

`src/tracks.js`, own code. A file is read whole, capped at 512 MB unpacked (gzip output stops at the
cap; bgzip blocks are checked like BAM's) and 5 million features. Every coordinate must be a plain
whole number with end ≥ start; BED blocks must be in order and inside the feature; text fields are
cut to a fixed length. A line that does not parse is skipped and counted. Text from the file is
drawn on the canvas or shown through esc(). Fuzzed in tools/test-fuzz.js.

## Signal tracks (TDF, bigWig)

`src/signal.js` (reading) and `src/signalview.js` (drawing), own code; the layouts were taken from
IGV's TDF reader and writer and from UCSC's bbiFile.h, the drawing rules from UCSC's wigTrack.c, no
code copied. The file is read by region, never whole. Every count, offset and size is checked against
the bytes actually read before it is used; a block is capped at 64 MB before and after
decompression; tree walks are capped in depth (24) and nodes (100,000); contig and track counts are
capped. One view reads at most 16 MB of full-resolution data (4 MB over a link) and at most 3,000 TDF
tiles; beyond that the file's summaries are used. Reads run a few at a time; requests the view no
longer needs are dropped. A track line is parsed by a fixed list of known keys, each value checked;
everything else is ignored. Rows are painted into an image buffer, so drawing time does not grow with
the number of values. The drawing choices a user makes are kept in `localStorage` per file name
(`lgv.signal.v1`, at most 100 files). `tools/test-signal.js` checks the readers against files made by
igvtools, UCSC tools and bigtools and fuzzes both.

## Code from others

| Code | From | Version | License | Status |
| --- | --- | --- | --- | --- |
| CRAM block decoders (`src/htscodecs.js`): rANS 4x8, rANS 4x16, arithmetic, FQZcomp, name tokeniser | htscodecs `javascript/` rans.js, rans4x16.js, arith_gen.js, arith_sh.js, byte_model.js, fqzcomp.js, tok3.js, iostream.js (Genome Research Ltd, James Bonfield) | commit 0a487b5 | BSD 3-clause, notice kept in the file | decoding only; read line by line and changed as below |
| Test data only: SAM test cases | htslib `test/` | commit 446b29a | MIT/Expat (test/cram/htslib/LICENSE-htslib) | used by tools/test-cram.js, not shipped |

### Changes made to htscodecs code

- The byte reader checks every read against the end of the data and throws a clear error. The
  original returned `undefined` past the end; the frequency tables are read in loops that stop only
  on a 0 byte, so a cut-off block made the original loop forever (checked: the original
  `rans.js` still runs after 5 s on a 10-byte block; LGV stops at once with an error).
- Frequencies are checked: each at most 4096, their sum at most 4096; codes above the sum and
  contexts without frequencies are errors instead of writing symbol 256 or reading undefined tables.
- A table running past symbol 255, an unknown rANS order and sizes in the block header that differ
  from the CRAM block's are errors.
- rANS 4x16 and arithmetic: run lengths, packed data, nested stripes and output sizes are checked;
  a packed block with more than 16 symbols is an error (the original returned uninitialised memory);
  a range that reaches zero is an error (the renormalising loop would never end); arithmetic models
  of order 1 and FQZcomp's 65,536 quality models are made on first use instead of all up front.
- FQZcomp: the parameter selector count read `gflags.nparam` (always undefined) and a duplicated
  record decoded its flag twice and copied with an undefined length; both now follow htscodecs' C
  decoder. Tables that never end, record lengths outside the block and missing selectors are errors.
- Name tokeniser: references to missing token streams or to names that are not there are errors
  (the original crashed with a TypeError); the name count is checked against the block size.
- Node's `Buffer` replaced by `Uint8Array`; 32-bit values read unsigned.
- Encoders, command-line tools and the `bzip2` package are not taken.

## Findings

| Date | Finding | Fixed |
| --- | --- | --- |
| 2026-10-21 | htscodecs' JavaScript rANS decoder loops forever on a cut-off block (no bounds checks) | LGV's copy checks every read; reported here, upstream report to consider |
| 2026-10-21 | htscodecs' JavaScript decoders on cut-off blocks: rANS 4x16 and arithmetic return a full-size block of wrong data without an error, FQZcomp loops forever, the name tokeniser crashes | LGV's copies stop with a clear error; tested on blocks cut to 12, 40 and 100 bytes |
| 2026-10-21 | A pasted display profile with a `__proto__` key could replace the profile object's prototype (no effect outside it, but not allowed) | only the profile's own keys are taken |
| 2026-10-28 | BAM, BAI, BGZF and FASTA readers trusted sizes and counts from the file: a damaged record could exhaust memory, a damaged BGZF block could show wrong reads, a negative count misread the index | all checked (stage 7); fuzzed in tools/test-fuzz.js |
| 2026-10-28 | Inflating was unbounded: a small damaged or hostile block could expand to gigabytes | output capped at the declared size (BGZF, CRAM gzip, .crai, gzip FASTA) |
| 2026-10-28 | A stuck worker would never answer and the track would wait forever | worker timeout, replaced worker, clear error |
