(() => {
  const EXCLUDED_TAGS = new Set([
    "NAV",
    "HEADER",
    "FOOTER",
    "ASIDE",
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "CANVAS",
    "IFRAME",
    "FORM",
    "BUTTON",
    "INPUT",
    "SELECT",
    "TEXTAREA",
    "DIALOG",
    "MENU",
    "AUDIO",
    "VIDEO",
    "OBJECT",
    "EMBED",
    "MAP"
  ]);

  const BLOCK_TAGS = new Set([
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "BLOCKQUOTE",
    "PRE",
    "DT",
    "DD",
    "FIGCAPTION",
    "TR"
  ]);

  const BOILERPLATE_RE =
    /(?:^|[\s_-])(nav|navbar|header|footer|sidebar|side-bar|aside|menu|comment|comments|cookie|consent|banner|modal|popup|dialog|breadcrumb|pagination|share|social|related|promo|advert|ad-slot|newsletter|subscribe|toc|table-of-contents)(?:$|[\s_-])/i;

  function isElementHidden(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (EXCLUDED_TAGS.has(el.tagName)) return true;
    if (el.hidden) return true;
    if (el.getAttribute("aria-hidden") === "true") return true;

    const role = (el.getAttribute("role") || "").toLowerCase();
    if (
      role === "navigation" ||
      role === "banner" ||
      role === "contentinfo" ||
      role === "complementary" ||
      role === "search" ||
      role === "dialog" ||
      role === "alertdialog"
    ) {
      return true;
    }

    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === "none" || style.visibility === "hidden") return true;
    return false;
  }

  function normalizeWhitespace(text) {
    return text.replace(/[\u00A0\s]+/g, " ").trim();
  }

  function getVisibleText(root) {
    const parts = [];
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue) {
          parts.push(node.nodeValue);
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (isElementHidden(node)) return;
      if (node.tagName === "BR") {
        parts.push(" ");
        return;
      }
      for (const child of node.childNodes) {
        walk(child);
      }
    };
    walk(root);
    return normalizeWhitespace(parts.join(""));
  }

  function scoreContainer(el) {
    if (!el || isElementHidden(el)) return -Infinity;
    const classAndId = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
    if (BOILERPLATE_RE.test(classAndId)) return -1000;

    const text = getVisibleText(el);
    if (text.length < 120) return -1;

    const paragraphs = el.querySelectorAll("p");
    let pTextLen = 0;
    for (const p of paragraphs) {
      if (!isElementHidden(p)) {
        pTextLen += getVisibleText(p).length;
      }
    }

    const links = el.querySelectorAll("a");
    let linkTextLen = 0;
    for (const a of links) {
      if (!isElementHidden(a)) {
        linkTextLen += (a.textContent || "").trim().length;
      }
    }

    const linkDensity = text.length > 0 ? linkTextLen / text.length : 1;
    if (linkDensity > 0.55) return -100;

    const sentencePunctuation = (text.match(/[.!?\u3002\uFF01\uFF1F]/g) || []).length;
    const baseScore = text.length + pTextLen * 1.4 + sentencePunctuation * 25;
    return baseScore * (1 - linkDensity * 0.75);
  }

  function findMainContainer() {
    const articles = Array.from(document.querySelectorAll("article")).filter(
      (el) => !isElementHidden(el)
    );
    const mains = Array.from(document.querySelectorAll('main, [role="main"]')).filter(
      (el) => !isElementHidden(el)
    );

    let bestArticle = null;
    let bestArticleLen = 0;
    for (const art of articles) {
      const len = getVisibleText(art).length;
      if (len > bestArticleLen) {
        bestArticleLen = len;
        bestArticle = art;
      }
    }

    let bestMain = null;
    let bestMainLen = 0;
    for (const m of mains) {
      const len = getVisibleText(m).length;
      if (len > bestMainLen) {
        bestMainLen = len;
        bestMain = m;
      }
    }

    if (bestArticle && bestArticleLen >= 250) {
      if (bestMain && bestMain.contains(bestArticle) && bestMainLen > bestArticleLen * 1.6 && articles.length > 1) {
        return bestMain;
      }
      return bestArticle;
    }

    if (bestMain && bestMainLen >= 200) {
      return bestMain;
    }

    const candidates = document.querySelectorAll("section, div, td");
    let bestCandidate = null;
    let bestScore = 0;

    for (const el of candidates) {
      if (el.children.length === 0 && (el.textContent || "").trim().length < 120) {
        continue;
      }
      const score = scoreContainer(el);
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = el;
      }
    }

    if (bestCandidate && bestScore > 180) {
      return bestCandidate;
    }

    return document.body || document.documentElement;
  }

  function extractBlocksFromContainer(root) {
    const blocks = [];
    let inlineBuffer = [];

    const flushInline = () => {
      const text = normalizeWhitespace(inlineBuffer.join(" "));
      inlineBuffer = [];
      if (text) {
        blocks.push(text);
      }
    };

    const hasBlockChildren = (el) => {
      for (const child of el.children) {
        if (
          BLOCK_TAGS.has(child.tagName) ||
          child.tagName === "DIV" ||
          child.tagName === "SECTION" ||
          child.tagName === "ARTICLE" ||
          child.tagName === "UL" ||
          child.tagName === "OL"
        ) {
          return true;
        }
      }
      return false;
    };

    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const val = normalizeWhitespace(node.nodeValue || "");
        if (val) inlineBuffer.push(val);
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (isElementHidden(node)) return;

      const tag = node.tagName;

      if (tag === "BR") {
        flushInline();
        return;
      }

      if (
        node !== root &&
        (tag === "DIV" || tag === "SECTION") &&
        BOILERPLATE_RE.test(`${node.id || ""} ${typeof node.className === "string" ? node.className : ""}`)
      ) {
        return;
      }

      if (BLOCK_TAGS.has(tag) && !hasBlockChildren(node)) {
        flushInline();
        const text = getVisibleText(node);
        if (text) {
          blocks.push(text);
        }
        return;
      }

      const isContainerBreak =
        BLOCK_TAGS.has(tag) ||
        tag === "DIV" ||
        tag === "SECTION" ||
        tag === "ARTICLE" ||
        tag === "UL" ||
        tag === "OL" ||
        tag === "HR";

      if (isContainerBreak) flushInline();

      for (const child of node.childNodes) {
        walk(child);
      }

      if (isContainerBreak) flushInline();
    };

    walk(root);
    flushInline();

    const cleaned = [];
    for (const block of blocks) {
      if (!/[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(block)) {
        continue;
      }
      if (cleaned.length > 0 && cleaned[cleaned.length - 1] === block) {
        continue;
      }
      cleaned.push(block);
    }

    return cleaned;
  }

  window.__cloudReadExtract = function extractContent(mode = "auto") {
    const title = (document.title || "").trim() || window.location.hostname || "Untitled Page";
    const url = window.location.href;

    if (mode !== "page") {
      const selection = window.getSelection();
      const selectedRaw = selection ? selection.toString().trim() : "";
      if (selectedRaw) {
        const blocks = selectedRaw
          .split(/\n{1,}/)
          .map((line) => normalizeWhitespace(line))
          .filter(Boolean);
        return {
          title,
          url,
          isSelection: true,
          blocks
        };
      }
      if (mode === "selection") {
        return {
          title,
          url,
          isSelection: true,
          blocks: []
        };
      }
    }

    const container = findMainContainer();
    const blocks = extractBlocksFromContainer(container);

    return {
      title,
      url,
      isSelection: false,
      blocks
    };
  };

  return window.__cloudReadExtract("auto");
})();