# Transcriptome modules (LGVt)

JavaScript files here (`*.js`, in name order) are added after the main code in the transcriptome
build only (`dist/LGVt.html`); the main build (`dist/LGV.html`) holds none of them. Everything of the
main version is therefore in LGVt as well. A module extends the main code through its functions;
when it needs a change in the main code, that change is made in the main code and checked there.
