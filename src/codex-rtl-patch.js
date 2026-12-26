// Codex Desktop RTL patch.
// Adds smart direction handling for Hebrew/Arabic text while keeping code LTR.
;(function () {
  "use strict";

  if (typeof document === "undefined") return;
  if (window.__codexRtlPatchVersion) return;
  window.__codexRtlPatchVersion = "0.1.0";

  var RTL_SPLIT_FLAG = "data-codex-rtl-plaintext";
  var MANAGED_FLAG = "data-codex-rtl-managed";
  var TABLE_DIR_FLAG = "data-codex-rtl-table";
  var CELL_ALIGN_FLAG = "data-codex-rtl-align";
  var NUMERIC_CELL_FLAG = "data-codex-rtl-numeric";
  var STYLE_ID = "codex-rtl-patch-styles";
  var INPUT_SEL = ".ProseMirror";
  var CODE_SEL =
    "pre, code, kbd, samp, .cm-editor, .monaco-editor, .xterm, [class*=\"language-\"]";
  var TABLE_SEL = "table";
  var TEXT_SEL =
    "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, summary, dt, dd";
  var LEAF_SEL = "div, span";

  function isRTLChar(ch) {
    var code = ch.charCodeAt(0);
    return (
      (code >= 0x0590 && code <= 0x05ff) ||
      (code >= 0x0600 && code <= 0x06ff) ||
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb1d && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    );
  }

  function firstStrong(text) {
    if (!text) return null;
    for (var i = 0; i < text.length; i += 1) {
      if (isRTLChar(text[i])) return "rtl";
      if (/[A-Za-z]/.test(text[i])) return "ltr";
    }
    return null;
  }

  function detectTextDir(text) {
    if (!text || !text.trim()) return null;
    for (var i = 0; i < text.length; i += 1) {
      if (isRTLChar(text[i])) return "rtl";
    }
    return firstStrong(text);
  }

  function textWithoutCode(el) {
    var out = "";
    var nodes = el.childNodes || [];
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      if (node.nodeType === 3) {
        out += node.textContent || "";
      } else if (
        node.nodeType === 1 &&
        !node.matches(CODE_SEL) &&
        !node.closest(CODE_SEL)
      ) {
        out += textWithoutCode(node);
      }
    }
    return out;
  }

  function detectElementDir(el) {
    return detectTextDir(textWithoutCode(el));
  }

  function qsa(root, selector) {
    var base = root && root.querySelectorAll ? root : document;
    var result = Array.prototype.slice.call(base.querySelectorAll(selector));
    if (root && root.matches && root.matches(selector)) result.unshift(root);
    return result;
  }

  function isEditable(el) {
    return !!(el && el.closest && el.closest(INPUT_SEL));
  }

  function hasBlockChild(el) {
    return !!el.querySelector(
      "p, div, ul, ol, li, h1, h2, h3, h4, h5, h6, pre, table, blockquote"
    );
  }

  function clearDir(el) {
    if (
      !el.hasAttribute(MANAGED_FLAG) &&
      !el.hasAttribute(RTL_SPLIT_FLAG) &&
      !el.hasAttribute(TABLE_DIR_FLAG) &&
      !el.hasAttribute(CELL_ALIGN_FLAG) &&
      !el.hasAttribute(NUMERIC_CELL_FLAG)
    ) {
      return;
    }

    el.removeAttribute(MANAGED_FLAG);
    el.removeAttribute(RTL_SPLIT_FLAG);
    el.removeAttribute(TABLE_DIR_FLAG);
    el.removeAttribute(CELL_ALIGN_FLAG);
    el.removeAttribute(NUMERIC_CELL_FLAG);
    el.removeAttribute("dir");
    el.style.direction = "";
    el.style.textAlign = "";
    el.style.unicodeBidi = "";
    el.style.listStylePosition = "";
  }

  function applyDir(el, dir, align) {
    clearDir(el);
    if (!dir) return;

    el.setAttribute(MANAGED_FLAG, "1");
    el.setAttribute("dir", dir);
    el.style.direction = dir;
    el.style.textAlign = align || "start";
    if (dir === "rtl") {
      el.setAttribute(RTL_SPLIT_FLAG, "1");
      el.style.unicodeBidi = "isolate";
    }
  }

  function forceCodeLTR(root) {
    qsa(root, CODE_SEL).forEach(function (el) {
      el.setAttribute("dir", "ltr");
      el.style.direction = "ltr";
      el.style.textAlign = "left";
      el.style.unicodeBidi = el.tagName === "CODE" ? "isolate" : "embed";
    });
  }

  function isTableCell(el) {
    var tag = (el && el.tagName ? el.tagName : "").toUpperCase();
    return tag === "TD" || tag === "TH";
  }

  function getTableDirectSections(table) {
    var sections = [];
    var children = table.children || [];
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (!child || child.nodeType !== 1) continue;
      var tag = (child.tagName || "").toUpperCase();
      if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
        sections.push(child);
      }
    }
    return sections;
  }

  function getTableDirectRows(table) {
    var rows = [];
    var children = table.children || [];
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (!child || child.nodeType !== 1) continue;
      var tag = (child.tagName || "").toUpperCase();
      if (tag === "TR") {
        rows.push(child);
      } else if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
        var sectionChildren = child.children || [];
        for (var j = 0; j < sectionChildren.length; j += 1) {
          var row = sectionChildren[j];
          if (
            row &&
            row.nodeType === 1 &&
            (row.tagName || "").toUpperCase() === "TR"
          ) {
            rows.push(row);
          }
        }
      }
    }
    return rows;
  }

  function getRowDirectCells(row) {
    var cells = [];
    var children = row.children || [];
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (!child || child.nodeType !== 1) continue;
      if (isTableCell(child)) {
        cells.push(child);
      }
    }
    return cells;
  }

  function detectTableDir(table) {
    var rows = getTableDirectRows(table);
    var hasRtlHeader = false;
    var rtlCells = 0;
    var totalTextCells = 0;
    var parts = [];
    for (var i = 0; i < rows.length; i += 1) {
      var cells = getRowDirectCells(rows[i]);
      for (var j = 0; j < cells.length; j += 1) {
        var text = textWithoutCode(cells[j]);
        if (!text || !text.trim()) continue;
        totalTextCells += 1;
        parts.push(text);
        if (detectTextDir(text) === "rtl") {
          rtlCells += 1;
          if ((cells[j].tagName || "").toUpperCase() === "TH") {
            hasRtlHeader = true;
          }
        }
      }
    }
    if (!parts.length) return null;
    if (hasRtlHeader || rtlCells >= 2 || (rtlCells >= 1 && totalTextCells <= 6)) {
      return "rtl";
    }
    var strong = firstStrong(parts.join(" "));
    if (strong) return strong;
    return rtlCells > 0 ? "rtl" : null;
  }

  function isNumericMetricCell(cell) {
    if (cell.querySelector && cell.querySelector(CODE_SEL)) return false;
    var text = textWithoutCode(cell);
    if (!text) return false;
    var trimmed = text.trim();
    if (!trimmed) return false;
    if (!/[0-9]/.test(trimmed)) return false;
    if (/[A-Za-z]/.test(trimmed)) return false;
    for (var i = 0; i < trimmed.length; i += 1) {
      if (isRTLChar(trimmed[i])) return false;
    }
    if (!/^[0-9+\-\u2212~$\u20AC\u00A3\u20AA<>\u2264\u2265\u00B1(\[.#]/.test(trimmed)) {
      return false;
    }
    if (!/^[0-9\s.,:/+\-\u2212\u2013\u2014%$\u20AC\u00A3\u20AA~<>\u2264\u2265\u00B1\u00D7=\(\)\[\]#]+$/.test(trimmed)) {
      return false;
    }
    return true;
  }

  function getExplicitCellAlign(cell) {
    if (cell.getAttribute && cell.getAttribute(CELL_ALIGN_FLAG) === "center") {
      return "center";
    }
    var attr = (
      (cell.getAttribute && cell.getAttribute("align")) || ""
    ).trim().toLowerCase();
    if (attr === "center") return "center";
    var inlineAlign = (
      (cell.style && cell.style.textAlign) || ""
    ).trim().toLowerCase();
    if (inlineAlign === "center") return "center";
    if (
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function" &&
      cell.nodeType === 1 &&
      !cell.hasAttribute(MANAGED_FLAG)
    ) {
      var computed = window.getComputedStyle(cell);
      if (computed && (computed.textAlign || "").toLowerCase() === "center") {
        return "center";
      }
    }
    return null;
  }

  function applyTableStructDir(el, dir) {
    clearDir(el);
    el.setAttribute(MANAGED_FLAG, "1");
    el.setAttribute("dir", dir);
    el.style.direction = dir;
  }

  function applyTableCellDir(cell) {
    var explicitAlign = getExplicitCellAlign(cell);
    var isNumeric = isNumericMetricCell(cell);
    clearDir(cell);
    cell.setAttribute(MANAGED_FLAG, "1");
    if (isNumeric) {
      cell.setAttribute(NUMERIC_CELL_FLAG, "1");
      cell.setAttribute("dir", "ltr");
      cell.style.direction = "ltr";
      cell.style.unicodeBidi = "isolate";
      if (explicitAlign === "center") {
        cell.setAttribute(CELL_ALIGN_FLAG, "center");
        cell.style.textAlign = "center";
      } else {
        cell.style.textAlign = "right";
      }
    } else {
      cell.setAttribute("dir", "rtl");
      cell.style.direction = "rtl";
      cell.style.unicodeBidi = "isolate";
      if (explicitAlign === "center") {
        cell.setAttribute(CELL_ALIGN_FLAG, "center");
        cell.style.textAlign = "center";
      } else {
        cell.style.textAlign = "start";
      }
    }
  }

  function clearTableDir(table) {
    clearDir(table);
    var sections = getTableDirectSections(table);
    for (var i = 0; i < sections.length; i += 1) {
      clearDir(sections[i]);
    }
    var rows = getTableDirectRows(table);
    for (var j = 0; j < rows.length; j += 1) {
      clearDir(rows[j]);
      var cells = getRowDirectCells(rows[j]);
      for (var k = 0; k < cells.length; k += 1) {
        clearDir(cells[k]);
      }
    }
  }

  function processTables(root) {
    qsa(root, TABLE_SEL).forEach(function (table) {
      if (isEditable(table) || (table.closest && table.closest(CODE_SEL))) return;
      var dir = detectTableDir(table);
      if (dir === "rtl") {
        clearDir(table);
        table.setAttribute(MANAGED_FLAG, "1");
        table.setAttribute(TABLE_DIR_FLAG, "rtl");
        table.setAttribute("dir", "rtl");
        table.style.direction = "rtl";
        table.style.textAlign = "start";

        var sections = getTableDirectSections(table);
        for (var i = 0; i < sections.length; i += 1) {
          applyTableStructDir(sections[i], "rtl");
        }
        var rows = getTableDirectRows(table);
        for (var j = 0; j < rows.length; j += 1) {
          applyTableStructDir(rows[j], "rtl");
          var cells = getRowDirectCells(rows[j]);
          for (var k = 0; k < cells.length; k += 1) {
            applyTableCellDir(cells[k]);
          }
        }
      } else if (dir === "ltr") {
        clearTableDir(table);
        table.setAttribute(MANAGED_FLAG, "1");
        table.setAttribute(TABLE_DIR_FLAG, "ltr");
        table.setAttribute("dir", "ltr");
        table.style.direction = "ltr";
        table.style.textAlign = "start";
      } else {
        clearTableDir(table);
      }
    });
  }

  function processText(root) {
    qsa(root, TEXT_SEL).forEach(function (el) {
      if (isEditable(el) || el.closest(CODE_SEL)) return;
      if (isTableCell(el) && el.closest("table")) return;
      var managedTable = el.closest && el.closest("[" + TABLE_DIR_FLAG + "]");
      if (managedTable && managedTable.getAttribute(TABLE_DIR_FLAG) === "rtl") {
        return;
      }
      var dir = detectElementDir(el);
      if (dir === "rtl") applyDir(el, "rtl");
      else clearDir(el);
    });
  }

  function processLeafContainers(root) {
    qsa(root, LEAF_SEL).forEach(function (el) {
      if (isEditable(el) || el.closest(CODE_SEL)) return;
      var managedAncestor = el.parentElement &&
        el.parentElement.closest("[" + MANAGED_FLAG + "]");
      if (managedAncestor) return;
      if (hasBlockChild(el)) return;
      var dir = detectElementDir(el);
      if (dir === "rtl") applyDir(el, "rtl");
      else clearDir(el);
    });
  }

  function processInputs(root) {
    qsa(root, INPUT_SEL).forEach(function (el) {
      if (el.closest(CODE_SEL)) return;
      var text = el.value || el.textContent || el.innerText || "";
      var dir = detectTextDir(text);
      if (dir === "rtl") {
        applyDir(el, "rtl", "right");
      } else if (dir === "ltr") {
        applyDir(el, "ltr", "left");
      } else {
        clearDir(el);
      }
    });
  }

  function rtlCellSelector(suffix) {
    var s = suffix || "";
    return (
      "#root table[data-codex-rtl-table=\"rtl\"]>:is(thead,tbody,tfoot)>tr>:is(th,td)" +
      s +
      ",#root table[data-codex-rtl-table=\"rtl\"]>tr>:is(th,td)" +
      s
    );
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      "#root{direction:ltr}",
      "#root :where(pre,code,kbd,samp,.cm-editor,.monaco-editor,.xterm,[class*=\"language-\"]){direction:ltr!important;text-align:left!important}",
      "#root code{unicode-bidi:isolate!important}",
      "#root pre{unicode-bidi:embed!important}",
      "#root .ProseMirror[data-codex-rtl-managed=\"1\"]{unicode-bidi:isolate!important}",
      "#root [data-codex-rtl-plaintext=\"1\"]{unicode-bidi:isolate!important;text-align:start!important}",
      "#root table[data-codex-rtl-table=\"rtl\"]{direction:rtl!important;text-align:start!important}",
      "#root table[data-codex-rtl-table=\"rtl\"]>:is(thead,tbody,tfoot),#root table[data-codex-rtl-table=\"rtl\"]>tr,#root table[data-codex-rtl-table=\"rtl\"]>:is(thead,tbody,tfoot)>tr{direction:rtl!important}",
      rtlCellSelector(":not([data-codex-rtl-numeric=\"1\"])") + "{direction:rtl!important;unicode-bidi:isolate!important}",
      rtlCellSelector("[data-codex-rtl-numeric=\"1\"]") + "{direction:ltr!important;unicode-bidi:isolate!important}",
      rtlCellSelector(":not([data-codex-rtl-numeric=\"1\"]):not([data-codex-rtl-align=\"center\"])") + "{text-align:start!important}",
      rtlCellSelector("[data-codex-rtl-numeric=\"1\"]:not([data-codex-rtl-align=\"center\"])") + "{text-align:right!important}",
      rtlCellSelector("[data-codex-rtl-align=\"center\"]") + "{text-align:center!important}",
      rtlCellSelector("") + "{padding-right:0!important;padding-left:var(--markdown-cell-gutter,1.5rem)!important}",
      rtlCellSelector(":last-child") + "{padding-left:0!important}"
    ].join("");
    document.head.appendChild(style);
  }

  function processAll(root) {
    var target = root || document.body || document;
    processTables(target);
    processText(target);
    processLeafContainers(target);
    processInputs(target);
    forceCodeLTR(target);
  }

  function init() {
    injectStyles();
    processAll(document.body || document);

    document.addEventListener(
      "input",
      function (event) {
        var target = event.target;
        if (target && target.closest && target.closest(INPUT_SEL)) {
          processInputs(target.closest(INPUT_SEL));
        }
      },
      true
    );

    var pending = false;
    var observer = new MutationObserver(function (mutations) {
      var shouldProcess = false;
      for (var i = 0; i < mutations.length; i += 1) {
        if (mutations[i].addedNodes.length || mutations[i].type === "characterData") {
          shouldProcess = true;
          break;
        }
      }
      if (!shouldProcess || pending) return;
      pending = true;
      window.setTimeout(function () {
        pending = false;
        processAll(document.body || document);
      }, 60);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
