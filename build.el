(require 'package)
(setq package-user-dir (expand-file-name "./.packages"))
(setq package-archives '(("melpa" . "https://melpa.org/packages/")
                         ("elpa" . "https://elpa.gnu.org/packages/")))

;; Initialize the package system
(package-initialize)

;; Install dependencies
(let ((packages '(htmlize citeproc)))
  ;; A saved package list may name versions MELPA no longer has.
  (unless (seq-every-p #'package-installed-p packages)
    (package-refresh-contents))
  (mapc #'package-install packages))
(require 'ox-publish)
;; Citations ([cite:@key]) in Chicago author-date style, the one Org comes with.
(require 'oc-csl)
(setq org-cite-export-processors '((t csl)))
;;; Code:

(require 'ox-html)

(defun site-citation-backlinks (html backend _info)
  "Link each reference in the page HTML back to the places that cite it.
The citations only link forwards.  A reference cited once ends in an arrow;
one cited several times, in an arrow and a letter for each place."
  (if (not (org-export-derived-backend-p backend 'html))
      html
    (let ((places (make-hash-table :test 'equal))) ; reference number -> how many citations so far
      (with-temp-buffer
        (insert html)
        (goto-char (point-min))
        (while (re-search-forward "<a href=\"#citeproc_bib_item_\\([0-9]+\\)\"" nil t)
          (let* ((ref (match-string 1))
                 (k (1+ (gethash ref places 0))))
            (puthash ref k places)
            (replace-match (format "<a id=\"cite-%s-%d\" href=\"#citeproc_bib_item_%s\"" ref k ref) t t)))
        (goto-char (point-min))
        (while (re-search-forward "<div class=\"csl-entry\"><a id=\"citeproc_bib_item_\\([0-9]+\\)\"" nil t)
          (let* ((ref (match-string 1))
                 (n (gethash ref places 0))
                 (link (lambda (k text)
                         (format "<a href=\"#cite-%s-%d\" aria-label=\"Back to citation %d\">%s</a>" ref k k text))))
            (when (and (> n 0) (search-forward "</div>" nil t))
              (goto-char (match-beginning 0))
              (insert " <span class=\"cite-back\">"
                      (if (= n 1)
                          (funcall link 1 "↩")
                        (concat "↩ " (mapconcat (lambda (k) (funcall link k (string (+ ?a k -1))))
                                                (number-sequence 1 n) " ")))
                      "</span>"))))
        (buffer-string)))))
(add-to-list 'org-export-filter-final-output-functions #'site-citation-backlinks)

(defun site-heading-slug (headline)
  "HEADLINE's text as the end of a link: \"Execution of Circuits\" as execution-of-circuits."
  (let ((text (downcase (org-element-property :raw-value headline))))
    (dolist (r '(("\\\\rightarrow\\b" . "to") ("['’]" . "") ("[^[:alnum:]]+" . "-") ("\\`-\\|-\\'" . "")))
      (setq text (replace-regexp-in-string (car r) (cdr r) text)))
    text))

(defun site-name-headings (tree _backend _info)
  "Give each heading without a CUSTOM_ID one made from its text.
Org's own are random, and new in every build, so links to a section would break."
  (let ((used (list "" "preamble" "content" "postamble" "footnotes" "site-quote"))) ; the page's own
    (org-element-map tree 'headline
      (lambda (h) (when-let* ((id (org-element-property :CUSTOM_ID h))) (push id used))))
    (org-element-map tree 'headline
      (lambda (h)
        (unless (org-element-property :CUSTOM_ID h)
          (let* ((slug (site-heading-slug h))
                 (parent (org-element-lineage h '(headline)))
                 (id slug)
                 (n 1))
            ;; A second heading with the same text is named after its parent too.
            (when (and (member id used) parent)
              (setq slug (concat (site-heading-slug parent) "-" slug)
                    id slug))
            (while (member id used)
              (setq n (1+ n)
                    id (format "%s-%d" (if (string-empty-p slug) "section" slug) n)))
            (push id used)
            (org-element-put-property h :CUSTOM_ID id))))))
  tree)
(add-to-list 'org-export-filter-parse-tree-functions #'site-name-headings)

(defun site-quote-org-to-html (org)
  "One line of ORG markup (*bold*, /italic/, ~code~, links...) as inline HTML."
  (let ((html (org-export-string-as
               ;; ^:{} -- only a_{b} is a subscript, so a_b stays as typed.
               (concat "#+OPTIONS: ^:{}\n" org) 'html t)))
    ;; The exporter wraps it in a paragraph; the page supplies its own.
    (string-trim
     (replace-regexp-in-string "\\`[ \t\n]*<p>\\|</p>[ \t\n]*\\'" "" html))))

(defun site-quotes ()
  "The quotes in quotes.org, as a vector of [QUOTE AUTHOR], both HTML.
Each top-level list item, as Org parses it, is one quote: `QUOTE -- AUTHOR',
or just `QUOTE'; Org markup in either works.  An item may wrap over several lines; sub-items, and lists
inside comments or blocks, are not quotes."
  (with-temp-buffer
    (insert-file-contents (expand-file-name "quotes.org"))
    (org-mode)
    (vconcat
     (org-element-map (org-element-parse-buffer) 'item
       (lambda (item)
         ;; The item's own text: its first paragraph, unless it sits in another item.
         (let ((para (and (not (org-element-lineage item '(item)))
                          (org-element-map item 'paragraph #'identity nil t 'plain-list))))
           (when para
             (let ((text (string-clean-whitespace
                          (buffer-substring-no-properties
                           (org-element-property :contents-begin para)
                           (org-element-property :contents-end para)))))
               ;; Split at the last ` -- ', so a dash inside the quote is safe.
               ;; Take both parts before exporting: the exporter clobbers the match data.
               (if (string-match "\\`\\(.+\\) +-- +\\(.+\\)\\'" text)
                   (let ((words (match-string 1 text))
                         (who (match-string 2 text)))
                     (vector (site-quote-org-to-html words)
                             (site-quote-org-to-html who)))
                 (vector (site-quote-org-to-html text) ""))))))))))

(defun site-quote-html ()
  "Header markup that shows one of `site-quotes' at random, chosen as the page loads.
The inline script runs before the first paint, so the quote never flashes in;
nav.js calls its `siteQuote' again to pick a new one after each page change."
  (let ((json (json-serialize (site-quotes))))
    ;; `</' could end the <script> early; `%' is special to
    ;; `org-html-preamble-format', which goes through `format-spec'.
    (setq json (replace-regexp-in-string "</" "<\\\\/" json))
    (setq json (replace-regexp-in-string "%" "%%" json t t))
    (concat
     "<figure class=\"site-quote\" id=\"site-quote\">
                  <p class=\"site-quote-text\"></p>
                  <figcaption class=\"site-quote-author\"></figcaption>
                </figure>
                <script>
                  (function () {
                    var quotes = " json ";
                    var box = document.getElementById(\"site-quote\");
                    if (!quotes.length) { box.remove(); return; }
                    // Also called by nav.js after each in-place page change.
                    window.siteQuote = function () {
                      var q = quotes[Math.floor(Math.random() * quotes.length)];
                      box.querySelector(\".site-quote-text\").innerHTML = q[0];
                      box.querySelector(\".site-quote-author\").innerHTML = q[1] ? \"— \" + q[1] : \"\";
                    };
                    window.siteQuote();
                  })();
                </script>")))

;; Source code gets CSS classes (org-keyword, org-type...) coloured by
;; template.css: the default, inline styles, has no colours in --batch.
(setq org-html-htmlize-output-type 'css)
;; asm-mode, which colours asm src blocks, takes `;' as the comment marker;
;; RISC-V (and GNU as generally) uses `#'.
(setq asm-comment-char ?#)
;; verilog-mode colours an instance's name and its ports, but not the module
;; it is an instance of: colour that like a type.  Keywords already have a
;; colour by then, and keep it.
(font-lock-add-keywords
 'verilog-mode
 '(("^[ \t]*\\([a-zA-Z_][a-zA-Z0-9_$]*\\)[ \t]+[a-zA-Z_][a-zA-Z0-9_$]*[ \t]*(" 1 font-lock-type-face))
 'append)

;; Diagrams: a `latex' src block with `:file NAME.svg :exports results' is
;; drawn by LaTeX when the page is built, and the page shows the picture.
;; Each block holds just its picture (usually a circuitikz environment);
;; the preamble below gives them all the site's look: light lines and
;; text for the black page, Latin Modern, and \sv{...} for code.
(require 'ob-latex)
(setq org-confirm-babel-evaluate nil
      ;; LaTeX makes a PDF; pdftocairo (poppler) turns it into an SVG,
      ;; with the text as shapes, so it looks the same without the fonts.
      org-babel-latex-pdf-svg-process "pdftocairo -svg %f %O"
      org-babel-latex-preamble
      (lambda (_)
        "\\documentclass[border=4pt]{standalone}
\\usepackage[T1]{fontenc}
\\usepackage{lmodern}
\\usepackage{textcomp}
\\usepackage{circuitikz}
\\usetikzlibrary{arrows.meta, decorations.markings, decorations.pathreplacing}
\\definecolor{fg}{HTML}{BDBDBD}
\\newcommand{\\sv}[1]{\\texttt{#1}}
% Open pins are filled with the page's colour, not white.
\\ctikzset{open poles fill=black}
\\tikzset{every picture/.style={color=fg, line width=0.6pt},
         % A wire, with an arrowhead halfway along: input pin to output pin.
         wire/.style={postaction={decorate, decoration={markings,
             mark=at position 0.5 with {\\arrow{Straight Barb[length=3pt, width=6.5pt]}}}}},
         brace/.style={decorate, decoration={brace, amplitude=5pt}},
         caption/.style={font=\\small}}
"))

(setq org-html-validation-link nil
      ;; Org's own footnotes section, without the colon it puts after "Footnotes".
      org-html-footnotes-section "<div id=\"footnotes\">
<h2 class=\"footnotes\">%s</h2>
<div id=\"text-footnotes\">
%s
</div>
</div>"
      org-html-preamble t
      org-html-head "
      <meta name=\"color-scheme\" content=\"dark\">
      <meta name=\"darkreader-lock\">
      <link rel=\"preload\" href=\"/static/AdwaitaMono-Regular.ttf\" as=\"font\" type=\"font/ttf\" crossorigin>
      <link rel=\"icon\" type=\"image/x-icon\" href=\"/favicon.ico\">
      <link rel=\"stylesheet\" href=\"/static/template.css\" />
      <script src=\"/static/nav.js\" defer></script>"
      org-html-preamble-format
      (list
       (list "en"
	     
	     (concat
	      ;; The background picture, as an <img> rather than a CSS background:
	      ;; decoding=\"sync\" makes Firefox decode it before drawing the page, so
	      ;; it doesn't flash black on every click.  Narrow windows match no
	      ;; <source> and get a 1-pixel placeholder, so phones never download it.
	      "<picture class=\"backdrop\">
                <source media=\"(min-width: 1261px)\" srcset=\"/img/header.jpg\">
                <img src=\"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7\" alt=\"\" decoding=\"sync\">
              </picture>
              <header class = \"site-header\">
              <div class=\"container\">
                <div class=\"site-title\">
                  <img class=\"logo\" src=\"/img/tribute.png\" width=\"999\" height=\"249\" alt=\"A tribute to lost friends.\">
                </div>
                "
	      (site-quote-html)
	      "
              </div>
              <div class=\"site-masthead\">
                <div class=\"container\">
                  <nav class=\"nav\">
                    <a class=\"nav-link\" href=\"/\">Home</a>
                    <a class=\"nav-link\" href=\"/blog.html\">Blog</a>
                    <a class=\"nav-link\" href=\"/facts.html\">About</a>
                  </nav>
                </div>
              </div>
              </header>")
	))
      )
(setq org-publish-project-alist
      (list
       (list "satiscugcat.github.io"
	     :recursive t
	     :base-directory "./org-content"
	     :publishing-directory "./public"
	     :publishing-function 'org-html-publish-to-html
	     :with-author nil
	     :with-creator t
	     :with-latex t
	     :with-emphasize t
	     :with-title nil
	     ;; No title heading, so a page's top-level (*) heading is its <h1>
	     ;; (Org starts at <h2>, leaving <h1> to the title).  One * heading
	     ;; per page keeps it to one <h1>, as accessibility guidelines ask.
	     :html-toplevel-hlevel 1
	     :with-toc nil
	     :section-numbers nil
	     :time-stamp-file nil)
       ;; The diagrams drawn while publishing the pages above, copied next
       ;; to them; so this comes second.
       (list "diagrams"
	     :recursive t
	     :base-directory "./org-content"
	     :base-extension "svg"
	     :publishing-directory "./public"
	     :publishing-function 'org-publish-attachment)))

(org-publish-all t)

(message "Build complete!")
