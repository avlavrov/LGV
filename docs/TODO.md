# LGV development to-do

Decisions, the queue and all ideas: the plans doc "LGV — plans and ideas"
(https://claude.ai/artifact/1x7MjGHwjGsXDad19e4tZJ). This file keeps technical notes.

Ideas and agreed work for later. Items move to the user guide and README when done.

## Agreed, not started

- **Read card in its own window** (for a second monitor): Chrome and Edge can open an always-on-top
  window with page content (Document Picture-in-Picture); the card would be rendered there and
  updated on every click. About 100 lines; Chrome / Edge only, local `LGV.html` only (claude.ai
  will likely not allow it). A plain pop-up window was rejected: two windows talking to each other
  goes against the security rule "the page does not talk to other windows". (2026-11-01: postponed)
- **IGV read-menu features**: the user marks which to add in the Google Sheet
  "LGV — меню ридов IGV: что добавить".

- **PNG with drawings and labels** (asked 2026-11-26): after **PNG**, an editor over the picture —
  arrows, boxes, free lines, text labels — then save. Possible in the web page too (a canvas layer,
  no new dependencies, ~300–400 lines); in the desktop version it could also save next to the data.
  To be planned after the desktop shell is chosen.

- **Large gene annotations** (asked 2026-11-27): done by the Ensembl gene tracks (bigBed by region,
  updated monthly) and bigBed files of the user. A GTF / GFF3 over 512 MB unpacked is not opened;
  the message points to the gene tracks (decided 2026-11-28: streaming a whole-genome GTF would add
  only ~5 KB of code, but cost 20–40 s and 0.5–1 GB of memory per opening, for data now built in).
  If users need their own huge annotations: tabix-indexed GTF / GFF3 / BED read by region.

## Offered, waiting for a decision

- Check how IGV desktop (htsjdk) handles damaged CRAM files (igv.js does not check CRC by default).
- BLAT (removed 2026-11-26: this version sends nothing anywhere). From a web page UCSC's hgBlat
  cannot be read (no CORS); igv.js (IGV-Web) sends BLAT to its own proxy, igv.org/services/
  blatUCSC.php, which forwards to UCSC (companies can point it at their own); JBrowse 2 uses its own
  proxy holding a UCSC API key. Options if it comes back: an own proxy (a company's server or a small
  cloud function), the user's UCSC API key, or the desktop version (no CORS there). Each sends read
  bases outside the computer: needs the user's decision and a Privacy note.
- Wide windows on a slow link: read depth-only windows from the index's own statistics or a
  coverage file (bigWig / TDF next to the BAM) instead of the reads.
- Report to htscodecs upstream: its JavaScript decoders hang or return wrong data on cut-off
  blocks (details in SECURITY.md, Findings).

## Annotation tracks, next steps

- Large indexed files read in pieces: VCF / BED / GTF with tabix `.tbi` / `.csi` (now: whole file in
  memory, up to 512 MB). TDF, bigWig and bigBed are read in pieces (done).
- Signal tracks: a TDF whole-genome view (its `/All` datasets); bigWig settings from a track hub or a
  track line given with the link; overlaying several rows in one (UCSC multiWig); a scale shared by
  the rows of a file.
- VCF: more than 8 genotype rows (scrolling), coloring by allele frequency.
- Tracks in the display profile / share link.

## Product stages ahead

- Desktop version (native file access: the index next to a file without asking).
- Company-server version (data stays on the server; viewing through the browser).
