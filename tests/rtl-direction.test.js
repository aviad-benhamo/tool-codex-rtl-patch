const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const patchPath = path.join(__dirname, "..", "src", "codex-rtl-patch.js");
const source = fs.readFileSync(patchPath, "utf8");
const endMarker = "  function forceCodeLTR";
const endIndex = source.indexOf(endMarker);

assert.notEqual(endIndex, -1, "Could not locate direction helpers in patch");

const helperSource =
  source
    .slice(0, endIndex)
    .replace('  if (typeof document === "undefined") return;', "") +
  "\n  globalThis.__rtlTestApi = {" +
  " firstStrong, detectTextDir, detectElementDir, clearDir, applyDir" +
  " };\n})();";

const context = { window: {} };
vm.runInNewContext(helperSource, context, { filename: patchPath });

const { firstStrong, detectTextDir, detectElementDir, clearDir, applyDir } =
  context.__rtlTestApi;

const cases = [
  ["Hebrew first", "שלום hello", "rtl"],
  ["Arabic first", "مرحبا hello", "rtl"],
  ["Latin first with Hebrew", "Hello שלום", "rtl"],
  ["Latin path first with Hebrew", "C:\\Workspace\\file.js שלום", "rtl"],
  ["Latin URL first with Hebrew", "https://example.com שלום", "rtl"],
  ["Hebrew after numbers", "123 שלום", "rtl"],
  ["Latin after numbers", "123 hello", "ltr"],
  ["English only", "English only", "ltr"],
  ["Hebrew only", "עברית בלבד", "rtl"],
  ["Punctuation only", "123 !?", null],
  ["Empty text", "", null],
  ["Whitespace", "   ", null]
];

for (const [name, text, expected] of cases) {
  assert.equal(detectTextDir(text), expected, `${name}: detectTextDir`);
}

assert.equal(firstStrong("Hello שלום"), "ltr", "firstStrong remains literal");
assert.equal(firstStrong("שלום hello"), "rtl", "firstStrong detects RTL first");

assert.match(source, /var INPUT_SEL = "\.ProseMirror";/);
assert.match(source, /var LEAF_SEL = "div, span";/);
assert.doesNotMatch(source, /qsa\(root, "ul, ol"\)/);
assert.match(source, /processLeafContainers\(target\)/);
assert.match(
  source,
  /el\.parentElement\.closest\("\[" \+ MANAGED_FLAG \+ "\]"\)/
);
assert.doesNotMatch(
  source,
  /p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, summary, label/
);

function createElement() {
  const attributes = new Map();
  return {
    style: {
      direction: "",
      textAlign: "",
      unicodeBidi: "",
      listStylePosition: ""
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    getAttribute(name) {
      return attributes.get(name);
    }
  };
}

const managed = createElement();
applyDir(managed, "rtl", "right");
assert.equal(managed.getAttribute("dir"), "rtl");
assert.equal(managed.getAttribute("data-codex-rtl-managed"), "1");
assert.equal(managed.getAttribute("data-codex-rtl-plaintext"), "1");
assert.equal(managed.style.unicodeBidi, "isolate");

applyDir(managed, "ltr", "left");
assert.equal(managed.getAttribute("dir"), "ltr");
assert.equal(managed.getAttribute("data-codex-rtl-managed"), "1");
assert.equal(managed.hasAttribute("data-codex-rtl-plaintext"), false);
assert.equal(managed.style.unicodeBidi, "");

clearDir(managed);
assert.equal(managed.hasAttribute("dir"), false);
assert.equal(managed.hasAttribute("data-codex-rtl-managed"), false);
assert.equal(managed.style.direction, "");
assert.equal(managed.style.textAlign, "");
assert.equal(managed.style.unicodeBidi, "");

const appOwned = createElement();
appOwned.setAttribute("dir", "rtl");
appOwned.style.direction = "rtl";
clearDir(appOwned);
assert.equal(appOwned.getAttribute("dir"), "rtl");
assert.equal(appOwned.style.direction, "rtl");

function textNode(text) {
  return { nodeType: 3, textContent: text };
}

function codeNode(text) {
  return {
    nodeType: 1,
    textContent: text,
    matches() {
      return true;
    },
    closest() {
      return this;
    }
  };
}

function elementNode(children) {
  return {
    nodeType: 1,
    childNodes: children,
    matches() {
      return false;
    },
    closest() {
      return null;
    }
  };
}

assert.equal(
  detectElementDir(elementNode([textNode("Hello שלום")])),
  "rtl"
);
assert.equal(
  detectElementDir(elementNode([textNode("שלום hello")])),
  "rtl"
);
assert.equal(
  detectElementDir(
    elementNode([codeNode("const value = 1;"), textNode(" שלום")])
  ),
  "rtl"
);
assert.equal(
  detectElementDir(
    elementNode([
      textNode("function "),
      codeNode("regular"),
      textNode(" לעומת "),
      codeNode("arrow function")
    ])
  ),
  "rtl"
);

assert.match(
  source,
  /#root \[data-codex-rtl-plaintext=\\"1\\"\]\{unicode-bidi:isolate!important/
);
assert.doesNotMatch(source, /unicode-bidi:plaintext/);

// --- Full DOM harness for table directionality, alignment, and CSS ---

function matchesSimpleSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.startsWith("[") && part.endsWith("]")) {
      const inner = part.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        if (el.hasAttribute(inner)) return true;
      } else {
        const attr = inner.slice(0, eq).trim();
        const val = inner.slice(eq + 1).trim().replace(/^"|"$/g, "");
        if (el.getAttribute(attr) === val) return true;
      }
      continue;
    }
    if (part.startsWith(".")) {
      const cls = part.slice(1);
      const classes = (el.getAttribute("class") || "").split(/\s+/);
      if (classes.includes(cls)) return true;
      continue;
    }
    if (el.tagName === part.toUpperCase()) return true;
  }
  return false;
}

class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentElement = null;
  }
}

class MockText extends MockNode {
  constructor(text) {
    super(3);
    this.textContent = text;
  }
}

class MockElement extends MockNode {
  constructor(tagName, attrs = {}, children = []) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.style = {
      direction: "",
      textAlign: "",
      unicodeBidi: "",
      listStylePosition: ""
    };
    this.childNodes = [];
    this.computedTextAlign = "";
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "__computedTextAlign") {
        this.computedTextAlign = v;
      } else if (k === "style" && typeof v === "object") {
        Object.assign(this.style, v);
      } else {
        this.setAttribute(k, String(v));
      }
    }
    for (const child of children) {
      this.appendChild(child);
    }
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get textContent() {
    return this.childNodes.map((n) => n.textContent || "").join("");
  }

  set textContent(value) {
    this.childNodes = value ? [new MockText(String(value))] : [];
  }

  appendChild(child) {
    const node = typeof child === "string" ? new MockText(child) : child;
    if (node.nodeType === 1) node.parentElement = this;
    this.childNodes.push(node);
    return node;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  getAttribute(name) {
    return this.attributes.get(name);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  matches(selector) {
    return matchesSimpleSelector(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function el(tag, attrs, children) {
  if (Array.isArray(attrs)) return new MockElement(tag, {}, attrs);
  return new MockElement(tag, attrs || {}, children || []);
}

function runPatchOnDom(rootEl) {
  const headStyles = [];
  const doc = {
    readyState: "complete",
    body: rootEl,
    head: {
      appendChild(node) {
        headStyles.push(node);
      }
    },
    getElementById(id) {
      return headStyles.find((s) => s.id === id) || null;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    addEventListener() {},
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel)
  };
  let scheduled = null;
  const win = {
    getComputedStyle(node) {
      return { textAlign: node.computedTextAlign || node.style.textAlign || "" };
    },
    setTimeout(fn) {
      scheduled = fn;
      return 1;
    }
  };
  let observerCallback = null;
  class FakeMutationObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
  }

  const sandbox = {
    window: win,
    document: doc,
    MutationObserver: FakeMutationObserver,
    Array,
    RegExp,
    String
  };
  vm.runInNewContext(source, sandbox, { filename: patchPath });

  return {
    styleText: headStyles[0] ? headStyles[0].textContent : "",
    triggerMutation(mutations) {
      observerCallback(mutations);
      if (scheduled) {
        const fn = scheduled;
        scheduled = null;
        fn();
      }
    }
  };
}

function assertAllCellsRtl(
  table,
  label,
  centeredCells = new Set(),
  numericCells = new Set()
) {
  assert.equal(table.getAttribute("dir"), "rtl", `${label}: table dir`);
  assert.equal(
    table.getAttribute("data-codex-rtl-table"),
    "rtl",
    `${label}: table marker`
  );
  assert.equal(table.style.direction, "rtl", `${label}: table direction`);

  for (const section of table.children) {
    if (["THEAD", "TBODY", "TFOOT"].includes(section.tagName)) {
      assert.equal(
        section.getAttribute("dir"),
        "rtl",
        `${label}: ${section.tagName} dir`
      );
      for (const row of section.children) {
        assert.equal(row.getAttribute("dir"), "rtl", `${label}: tr dir`);
        for (const cell of row.children) {
          const isNumeric = numericCells.has(cell);
          const expectedDir = isNumeric ? "ltr" : "rtl";
          assert.equal(
            cell.getAttribute("dir"),
            expectedDir,
            `${label}: cell "${cell.textContent}" dir`
          );
          assert.equal(
            cell.style.direction,
            expectedDir,
            `${label}: cell "${cell.textContent}" style.direction`
          );
          assert.equal(
            cell.getAttribute("data-codex-rtl-numeric") === "1",
            isNumeric,
            `${label}: cell "${cell.textContent}" numeric flag`
          );
          assert.equal(
            cell.style.unicodeBidi,
            "isolate",
            `${label}: cell "${cell.textContent}" unicode-bidi`
          );
          assert.equal(
            cell.hasAttribute("data-codex-rtl-plaintext"),
            false,
            `${label}: cell "${cell.textContent}" must not use plaintext flag`
          );
          if (centeredCells.has(cell)) {
            assert.equal(
              cell.style.textAlign,
              "center",
              `${label}: centered cell "${cell.textContent}"`
            );
            assert.equal(
              cell.getAttribute("data-codex-rtl-align"),
              "center",
              `${label}: centered cell marker`
            );
          } else {
            assert.equal(
              cell.style.textAlign,
              isNumeric ? "right" : "start",
              `${label}: cell "${cell.textContent}" text-align`
            );
          }
        }
      }
    }
  }
}

function assertCodeIsolatedLtr(root, expectedTexts, label) {
  const codes = root.querySelectorAll("code");
  assert.deepEqual(
    codes.map((c) => c.textContent),
    expectedTexts,
    `${label}: inline code elements`
  );
  for (const c of codes) {
    assert.equal(c.getAttribute("dir"), "ltr", `${label}: <code> ${c.textContent} dir`);
    assert.equal(c.style.direction, "ltr", `${label}: <code> ${c.textContent} direction`);
    assert.equal(c.style.unicodeBidi, "isolate", `${label}: <code> ${c.textContent} isolate`);
  }
}

// Reproducer Table 1
const table1EmojiZero = el("td", ["✅ 0/10"]);
const table1NineOverTen = el("td", ["9/10"]);
const table1 = el("table", [
  el("thead", [
    el("tr", [el("th", ["תוצאה"]), el("th", ["בדיקה"])])
  ]),
  el("tbody", [
    el("tr", [
      el("td", ["✅ Human"]),
      el("td", [el("code", ["idx=42"]), " — עסקאות מרובות"])
    ]),
    el("tr", [
      el("td", ["✅ Reply"]),
      el("td", [el("code", ["idx=23"]), " — בירור משלוח עם מעקב"])
    ]),
    el("tr", [
      table1EmojiZero,
      el("td", ['אזכורי "your order" בטרם רכישה'])
    ]),
    el("tr", [
      table1NineOverTen,
      el("td", ["שימוש ב־", el("code", ["[*_CONFIRM]"]), " בטרם רכישה"])
    ]),
    el("tr", [
      el("td", ["✅ הוסרה"]),
      el("td", ["דליפת ", el("code", ["[MISSING_TRACKING]"]), " במקרה 8"])
    ])
  ])
]);

// Reproducer Table 2 (with code-only cells and dir="auto" / align="left" overrides)
const table2 = el("table", [
  el("thead", [
    el("tr", [
      el("th", { dir: "auto" }, ["אחרי"]),
      el("th", { align: "left" }, ["לפני"]),
      el("th", ["מקרה"])
    ])
  ]),
  el("tbody", [
    el("tr", [
      el("td", { dir: "auto" }, [el("code", ["[CONFIRM_ITEM_DETAIL]"])]),
      el("td", ["קביעה שהמוצר כולל נרתיק מקורי"]),
      el("td", ["אביזר בטרם רכישה"])
    ]),
    el("tr", [
      el("td", ["ההזמנה ממתינה לעיבוד והמעקב יסופק לאחר המשלוח"]),
      el("td", ["המוצר בשלבי עיבוד אחרונים"]),
      el("td", ["הזמנה ממתינה ללא מעקב"])
    ]),
    el("tr", [
      el("td", ["בקשת אישור למפרט ומספר המעקב האמיתי"]),
      el("td", ["מתאם ומידות מומצאים ומספר מעקב חסר"]),
      el("td", { dir: "auto" }, [el("code", ["cIdx=8"])])
    ])
  ])
]);

// Reproducer Table 3 (mixed Hebrew/English metrics where Latin > Hebrew chars,
// plus spaced numeric pairs "210 / 254" and "267 / 480")
const t3Numeric = [];
function t3Num(children) {
  const cell = el("td", children);
  t3Numeric.push(cell);
  return cell;
}
const table3 = el("table", [
  el("thead", [
    el("tr", [
      el("th", ["מדד"]),
      el("th", ["JEV 1.16"]),
      el("th", ["Gemini Decision 2"])
    ])
  ]),
  el("tbody", [
    el("tr", [
      el("td", ["False Auto-Reply"]),
      t3Num([el("strong", ["0/270"])]),
      t3Num([el("strong", ["0/270"])])
    ]),
    el("tr", [
      el("td", ["False Auto-Archive"]),
      t3Num(["2/270"]),
      t3Num(["3/270"])
    ]),
    el("tr", [
      el("td", ["Archive FPR"]),
      t3Num(["0.74%"]),
      t3Num(["1.11%"])
    ]),
    el("tr", [
      el("td", ["הסלמות שזוהו"]),
      t3Num(["42/43"]),
      t3Num(["42/43"])
    ]),
    el("tr", [
      el("td", ["Escalation Recall"]),
      t3Num(["97.67%"]),
      t3Num(["97.67%"])
    ]),
    el("tr", [
      el("td", ["מצורפים שנשארו לטיפול אנושי"]),
      t3Num(["3/3"]),
      t3Num(["3/3"])
    ]),
    el("tr", [
      el("td", ["p50 / p95 במילישניות"]),
      t3Num(["210 / 254"]),
      t3Num(["267 / 480"])
    ]),
    el("tr", [
      el("td", ["דולר ל־1,000"]),
      t3Num(["0.03520"]),
      t3Num(["0.14763"])
    ])
  ])
]);

// RTL table with explicitly centered column (attribute, inline style, and CSS computed style)
const centeredTh = el("th", { align: "center" }, ["סטטוס"]);
const centeredTdInline = el("td", { style: { textAlign: "center" } }, ["✅ 0/10"]);
const centeredTdCss = el("td", { __computedTextAlign: "center" }, ["9/10"]);
const centeredTdSpacedNum = el("td", { align: "center" }, ["210 / 254"]);
const tableCentered = el("table", [
  el("thead", [el("tr", [centeredTh, el("th", ["פירוט"])])]),
  el("tbody", [
    el("tr", [centeredTdInline, el("td", ["בדיקה א"])]),
    el("tr", [centeredTdCss, el("td", ["בדיקה ב"])]),
    el("tr", [centeredTdSpacedNum, el("td", ["בדיקה ג"])])
  ])
]);

// Pure-LTR English table with a single stray Hebrew token must remain LTR
const ltrStrayTokenTable = el("table", [
  el("thead", [
    el("tr", [el("th", ["Name"]), el("th", ["Role"]), el("th", ["Note"])])
  ]),
  el("tbody", [
    el("tr", [el("td", ["Alice"]), el("td", ["Dev"]), el("td", ["OK"])]),
    el("tr", [el("td", ["Bob"]), el("td", ["QA"]), el("td", ["Pass"])]),
    el("tr", [el("td", ["Carol"]), el("td", ["PM"]), el("td", ["שלום"])])
  ])
]);

// Pure-LTR English control table (with a Hebrew snippet inside <code> only)
const ltrTable = el("table", [
  el("thead", [
    el("tr", [
      el("th", ["Status"]),
      el("th", { align: "center" }, ["Score"]),
      el("th", ["Details"])
    ])
  ]),
  el("tbody", [
    el("tr", [
      el("td", ["✅ Human"]),
      el("td", { align: "center" }, ["0/10"]),
      el("td", ["Token ", el("code", ["שלום"]), " in English table"])
    ])
  ])
]);

// Streaming table: starts English-only, then receives Hebrew cell via mutation
const streamHeader = el("th", ["Status"]);
const streamNoteHeader = el("th", ["Notes"]);
const streamTbody = el("tbody", [
  el("tr", [el("td", ["✅ Human"]), el("td", ["Pending"])])
]);
const streamTable = el("table", [
  el("thead", [el("tr", [streamHeader, streamNoteHeader])]),
  streamTbody
]);

// Nested pure-LTR table inside an RTL outer table
const nestedInnerTable = el("table", [
  el("thead", [el("tr", [el("th", ["Key"]), el("th", ["Value"])])]),
  el("tbody", [el("tr", [el("td", ["mode"]), el("td", ["strict"])])])
]);
const outerRtlCell = el("td", [nestedInnerTable]);
const outerRtlTable = el("table", [
  el("thead", [el("tr", [el("th", ["הגדרה"]), el("th", ["פירוט"])])]),
  el("tbody", [el("tr", [el("td", ["תצורה"]), outerRtlCell])])
]);

// Editable table inside .ProseMirror must be untouched
const editableTable = el("table", [
  el("tbody", [el("tr", [el("td", ["עברית"])])])
]);
const proseMirror = el("div", { class: "ProseMirror" }, [editableTable]);

// Table 1 cell with nested span/p wrapper to ensure processLeafContainers/processText do not flip
const wrappedEnglishCell = el("td", [el("span", ["✅ Reply"])]);
const wrappedTable = el("table", [
  el("thead", [el("tr", [el("th", ["תוצאה"]), el("th", ["בדיקה"])])]),
  el("tbody", [el("tr", [wrappedEnglishCell, el("td", [el("p", ["בדיקה"])])])])
]);

const root = el("div", { id: "root" }, [
  table1,
  table2,
  table3,
  tableCentered,
  ltrTable,
  ltrStrayTokenTable,
  streamTable,
  outerRtlTable,
  proseMirror,
  wrappedTable
]);

const runtime = runPatchOnDom(root);

// Assert Reproducer Table 1 (emoji status cells remain RTL; pure "9/10" is numeric LTR right-aligned)
assertAllCellsRtl(table1, "Table 1", new Set(), new Set([table1NineOverTen]));
assert.equal(
  table1EmojiZero.getAttribute("dir"),
  "rtl",
  "Table 1: emoji-prefixed numeric cell must remain RTL"
);
assertCodeIsolatedLtr(
  table1,
  ["idx=42", "idx=23", "[*_CONFIRM]", "[MISSING_TRACKING]"],
  "Table 1"
);

// Assert Reproducer Table 2
assertAllCellsRtl(table2, "Table 2");
assertCodeIsolatedLtr(
  table2,
  ["[CONFIRM_ITEM_DETAIL]", "cIdx=8"],
  "Table 2"
);

// Assert Reproducer Table 3 (Latin chars > Hebrew chars, still RTL; numeric/metric cells LTR right-aligned)
assertAllCellsRtl(table3, "Table 3", new Set(), new Set(t3Numeric));

// Assert centered column preservation in RTL table (and idempotence across mutation)
assertAllCellsRtl(
  tableCentered,
  "Centered RTL table (initial)",
  new Set([centeredTh, centeredTdInline, centeredTdCss, centeredTdSpacedNum]),
  new Set([centeredTdCss, centeredTdSpacedNum])
);
runtime.triggerMutation([{ addedNodes: [el("span", ["tick"])], type: "childList" }]);
assertAllCellsRtl(
  tableCentered,
  "Centered RTL table (after mutation)",
  new Set([centeredTh, centeredTdInline, centeredTdCss, centeredTdSpacedNum]),
  new Set([centeredTdCss, centeredTdSpacedNum])
);

// Assert pure-LTR English control table remains LTR and cells untouched
assert.equal(ltrTable.getAttribute("dir"), "ltr", "LTR control table dir");
assert.equal(
  ltrTable.getAttribute("data-codex-rtl-table"),
  "ltr",
  "LTR control table marker"
);
assert.equal(ltrTable.style.direction, "ltr", "LTR control table direction");
for (const cell of ltrTable.querySelectorAll("th, td")) {
  assert.equal(
    cell.hasAttribute("data-codex-rtl-managed"),
    false,
    `LTR cell "${cell.textContent}" should not be RTL-managed`
  );
  assert.equal(
    cell.getAttribute("dir"),
    undefined,
    `LTR cell "${cell.textContent}" should not have dir overridden`
  );
}
assertCodeIsolatedLtr(ltrTable, ["שלום"], "LTR control table");

// Assert large pure-LTR English table with a single stray RTL token stays LTR
assert.equal(
  ltrStrayTokenTable.getAttribute("dir"),
  "ltr",
  "LTR table with stray RTL token stays LTR"
);
assert.equal(
  ltrStrayTokenTable.getAttribute("data-codex-rtl-table"),
  "ltr",
  "LTR table with stray RTL token marker"
);

// Assert streaming transition from LTR -> RTL
assert.equal(streamTable.getAttribute("dir"), "ltr", "Stream table starts LTR");
streamTbody.appendChild(
  el("tr", [el("td", ["✅ 0/10"]), el("td", ["בדיקה חדשה"])])
);
runtime.triggerMutation([{ addedNodes: [streamTbody], type: "childList" }]);
assertAllCellsRtl(streamTable, "Stream table after Hebrew row arrives");

// Assert nested pure-LTR table inside RTL outer table stays LTR
assert.equal(outerRtlTable.getAttribute("dir"), "rtl", "Outer table stays RTL");
assert.equal(
  outerRtlCell.getAttribute("dir"),
  "rtl",
  "Outer RTL cell stays RTL"
);
assert.equal(
  nestedInnerTable.getAttribute("dir"),
  "ltr",
  "Nested inner English table stays LTR"
);
for (const innerCell of nestedInnerTable.querySelectorAll("th, td")) {
  assert.notEqual(
    innerCell.getAttribute("dir"),
    "rtl",
    `Nested inner cell "${innerCell.textContent}" must not inherit forced RTL`
  );
}

// Assert wrapped English cell inside RTL table is not flipped by leaf/text passes
assertAllCellsRtl(wrappedTable, "Wrapped RTL table");
assert.equal(
  wrappedEnglishCell.children[0].hasAttribute("data-codex-rtl-managed"),
  false,
  "Inner span inside RTL table cell should rely on parent cell direction"
);

// Assert editable .ProseMirror table is untouched
assert.equal(
  editableTable.hasAttribute("data-codex-rtl-managed"),
  false,
  "Editable ProseMirror table must remain untouched"
);

// Assert injected CSS rules for RTL tables, numeric LTR cells, and physical RTL padding
assert.match(
  runtime.styleText,
  /#root table\[data-codex-rtl-table="rtl"\]\{direction:rtl!important;text-align:start!important\}/
);
assert.match(
  runtime.styleText,
  /:not\(\[data-codex-rtl-numeric="1"\]\)\{direction:rtl!important;unicode-bidi:isolate!important\}/
);
assert.match(
  runtime.styleText,
  /\[data-codex-rtl-numeric="1"\]\{direction:ltr!important;unicode-bidi:isolate!important\}/
);
assert.match(
  runtime.styleText,
  /:not\(\[data-codex-rtl-numeric="1"\]\):not\(\[data-codex-rtl-align="center"\]\)\{text-align:start!important\}/
);
assert.match(
  runtime.styleText,
  /\[data-codex-rtl-numeric="1"\]:not\(\[data-codex-rtl-align="center"\]\)\{text-align:right!important\}/
);
assert.match(
  runtime.styleText,
  /\[data-codex-rtl-align="center"\]\{text-align:center!important\}/
);
assert.match(
  runtime.styleText,
  /\{padding-right:0!important;padding-left:var\(--markdown-cell-gutter,1\.5rem\)!important\}/
);
assert.match(
  runtime.styleText,
  /:last-child\{padding-left:0!important\}/
);
assert.doesNotMatch(
  runtime.styleText,
  /padding-inline-start|padding-inline-end/
);
assert.match(
  runtime.styleText,
  /#root table\[data-codex-rtl-table="rtl"\]>:is\(thead,tbody,tfoot\)>tr>:is\(th,td\)/
);

console.log(
  `RTL direction tests passed (${cases.length} text cases + table regression suite).`
);
