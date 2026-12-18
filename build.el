(require 'package)
(setq package-user-dir (expand-file-name "./.packages"))
(setq package-archives '(("melpa" . "https://melpa.org/packages/")
                         ("elpa" . "https://elpa.gnu.org/packages/")))

;; Initialize the package system
(package-initialize)
(unless package-archive-contents
  (package-refresh-contents))

;; Install dependencies
(package-install 'htmlize)
(require 'ox-publish)
;;; Code:

(require 'ox-html)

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

(setq org-html-validation-link nil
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
	     :time-stamp-file nil)))

(org-publish-all t)

(message "Build complete!")
