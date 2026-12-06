/* Moves between this site's pages without loading a new page.

   Firefox sometimes shows one blank frame when it switches from one page to
   the next, even on bare pages, and here that wipes out the background
   picture and the white edges for a moment.  So a click on a link to another
   page of this site fetches that page, and only its column (#content and
   #postamble) and title are swapped in: the background, logo and menu are
   never redrawn.  The address bar, Back and Forward work as usual.

   After each swap: a new header quote is picked, math is typeset (MathJax is
   loaded the first time a page with math is shown), and focus moves to the
   new page's heading, so screen readers announce it.

   Anything unusual gets an ordinary page load instead: links elsewhere, to
   files, opened in a new tab or with a modifier key, and pages whose head
   differs from this one (its own styles or scripts, apart from MathJax) or
   whose column has scripts of its own.  Without JavaScript the links simply
   work as normal links. */
(function () {
  if (!window.fetch || !window.DOMParser || !history.pushState) return;

  // Back/Forward put the reader back where they were on that page.
  history.scrollRestoration = "manual";
  var latest = 0;   // only the newest click wins if several are in flight
  var shown = location.pathname + location.search;   // the page on screen

  // Org adds MathJax's settings and loader to the head of pages with math only.
  function isMathJax(el) {
    return el.tagName === "SCRIPT" &&
      (el.id === "MathJax-script" || (!el.src && /window\.MathJax\s*=/.test(el.textContent)));
  }

  // Everything in a page's head that affects it, apart from MathJax: pages
  // whose heads differ can't be swapped into one another.
  function headKey(doc) {
    return Array.prototype.filter.call(
      doc.head.querySelectorAll("script, style, link[rel=stylesheet]"),
      function (el) { return !isMathJax(el); }
    ).map(function (el) {
      return el.tagName + " " + (el.getAttribute("src") || el.getAttribute("href") || el.textContent);
    }).join("\n");
  }

  // Typeset the new column's math, loading MathJax first if no page so far had any.
  function typeset(doc, content) {
    var wanted = Array.prototype.filter.call(doc.head.querySelectorAll("script"), isMathJax);
    if (!wanted.length) return;
    if (window.MathJax && MathJax.typesetPromise) {
      MathJax.typesetPromise([content]);
    } else if (!document.getElementById("MathJax-script")) {
      // Scripts parsed from a fetched page don't run; fresh copies do.  Once
      // loaded, MathJax typesets the whole page by itself.
      wanted.forEach(function (old) {
        var s = document.createElement("script");
        Array.prototype.forEach.call(old.attributes, function (a) { s.setAttribute(a.name, a.value); });
        s.textContent = old.textContent;
        document.head.appendChild(s);
      });
    }   // else MathJax is still loading, and will typeset the page when it starts
  }

  function parse(html) { return new DOMParser().parseFromString(html, "text/html"); }

  // The head of the page on screen as the server sent it: the live head also
  // has whatever MathJax or browser extensions have added since.  Read once,
  // normally from the browser's cache, then taken from each page swapped in.
  var shownHead = fetch(location.href)
    .then(function (res) { return res.text(); })
    .then(function (html) { return headKey(parse(html)); });

  function isPage(url) {
    return url.origin === location.origin &&
      (/\.html$/.test(url.pathname) || /\/$/.test(url.pathname));
  }

  // how: "push" for a click on a link to another page, "replace" for a click
  // on a link to the page on screen (like the browser, which reloads it then
  // without adding to the history), "pop" for Back/Forward.
  function go(url, how, scrollY) {
    var ticket = ++latest;
    var page = fetch(url.href).then(function (res) {
      if (!res.ok || !/html/.test(res.headers.get("Content-Type") || "")) throw 0;
      return res.text();
    });
    Promise.all([shownHead, page])
      .then(function (both) {
        if (ticket !== latest) return;
        var doc = parse(both[1]);
        var content = doc.getElementById("content");
        var postamble = doc.getElementById("postamble");
        var head = headKey(doc);
        if (!content || head !== both[0] || content.querySelector("script")) throw 0;
        shownHead = Promise.resolve(head);

        // Change the address first, so the new column's relative links and
        // images resolve against it.
        if (how === "push") {
          history.replaceState({ y: window.scrollY }, "");
          history.pushState({ y: 0 }, "", url.href);
        } else if (how === "replace") {
          history.replaceState({ y: 0 }, "", url.href);
        }
        var oldContent = document.getElementById("content");
        if (window.MathJax && MathJax.typesetClear) MathJax.typesetClear([oldContent]);
        content = document.adoptNode(content);
        oldContent.replaceWith(content);
        var oldPost = document.getElementById("postamble");
        if (postamble && oldPost) oldPost.replaceWith(document.adoptNode(postamble));
        document.title = doc.title;
        shown = url.pathname + url.search;

        if (window.siteQuote) window.siteQuote();   // defined in the header (build.el)
        typeset(doc, content);

        // Focus the new heading (or the column) so screen readers announce the
        // page; tabindex -1 makes it focusable without adding it to Tab order.
        var heading = content.querySelector("h1, h2") || content;
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });

        var target = url.hash && document.getElementById(decodeURIComponent(url.hash.slice(1)));
        if (target) target.scrollIntoView();
        else window.scrollTo(0, scrollY || 0);
      })
      .catch(function () {
        if (ticket === latest) location.href = url.href;   // an ordinary page load
      });
  }

  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 ||
        e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
    var url = new URL(a.href);
    if (!isPage(url)) return;
    // A link to a spot on this same page: let the browser just scroll.
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
    e.preventDefault();
    go(url, url.href === location.href ? "replace" : "push", 0);
  });

  window.addEventListener("popstate", function (e) {
    // Back/Forward between spots on the same page: the browser handles it.
    if (location.pathname + location.search === shown) return;
    go(new URL(location.href), "pop", e.state && e.state.y);
  });
})();
