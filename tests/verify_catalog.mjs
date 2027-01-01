import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const results = [];
function record(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail: detail || "PASS" });
  } catch (err) {
    results.push({ name, ok: false, detail: err?.stack || String(err) });
  }
}

// ---------------------------------------------------------------------------
// Minimal DOM Harness for executing index.html <script> in node:vm
// ---------------------------------------------------------------------------
class MiniClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  _syncFromAttr(str) {
    this.set = new Set(String(str || "").split(/\s+/).filter(Boolean));
  }
  add(...tokens) {
    tokens.forEach(t => t && this.set.add(t));
  }
  remove(...tokens) {
    tokens.forEach(t => this.set.delete(t));
  }
  contains(token) {
    return this.set.has(token);
  }
  toggle(token, force) {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    return next;
  }
}

class MiniElement {
  constructor(tagName = "div", id = "", doc = null) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this.classList = new MiniClassList(this);
    this._className = "";
    this._innerHTML = "";
    this._textContent = "";
    this.value = "";
    this.href = "";
    this.download = "";
    this.width = 0;
    this.height = 0;
  }
  get className() {
    return Array.from(this.classList.set).join(" ");
  }
  set className(val) {
    this._className = String(val || "");
    this.classList._syncFromAttr(this._className);
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(val) {
    this._innerHTML = String(val ?? "");
    this.children = [];
    if (this.ownerDocument) {
      const idRe = /\bid="([^"]+)"/g;
      let m;
      while ((m = idRe.exec(this._innerHTML)) !== null) {
        if (!this.ownerDocument.elements.has(m[1])) {
          const child = new MiniElement("div", m[1], this.ownerDocument);
          this.ownerDocument.elements.set(m[1], child);
        }
      }
      if (this.tagName === "SELECT") {
        const valMatch =
          /<option[^>]*value="([^"]*)"[^>]*selected/i.exec(this._innerHTML) ||
          /<option[^>]*value="([^"]*)"/i.exec(this._innerHTML);
        if (valMatch) this.value = valMatch[1];
      }
    }
  }
  get textContent() {
    if (this._textContent) return this._textContent;
    return this.children.map(c => c.textContent).join("");
  }
  set textContent(val) {
    this._textContent = String(val ?? "");
    this._innerHTML = this._textContent
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  appendChild(child) {
    this.children.push(child);
    if (child.id && this.ownerDocument) {
      this.ownerDocument.elements.set(child.id, child);
    }
    return child;
  }
  setAttribute(name, value) {
    this.attributes.set(String(name), String(value));
  }
  getAttribute(name) {
    return this.attributes.get(String(name)) ?? null;
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  dispatchEvent(type, eventObj = {}) {
    const handlers = this.listeners.get(type) || [];
    for (const fn of handlers) {
      fn({ target: this, preventDefault() {}, stopPropagation() {}, ...eventObj });
    }
  }
  click() {
    this.dispatchEvent("click");
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    const matches = [];
    if (sel.startsWith(".")) {
      const reqClasses = sel.slice(1).split(".").filter(Boolean);
      const tagRe = /<([a-z0-9]+)\b([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(this._innerHTML)) !== null) {
        const attrs = m[2];
        const clsMatch = /\bclass="([^"]*)"/i.exec(attrs);
        if (!clsMatch) continue;
        const tokens = clsMatch[1].split(/\s+/);
        if (reqClasses.every(rc => tokens.includes(rc))) {
          const el = new MiniElement(m[1], "", this.ownerDocument);
          el.className = clsMatch[1];
          const dataRe = /\bdata-([a-z0-9-]+)="([^"]*)"/gi;
          let dm;
          while ((dm = dataRe.exec(attrs)) !== null) {
            const camel = dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            el.dataset[camel] = dm[2];
          }
          matches.push(el);
        }
      }
      return matches;
    }
    const attrMatch = /^\[data-([a-z0-9-]+)(?:="([^"]+)")?\]$/i.exec(sel);
    if (attrMatch) {
      const key = attrMatch[1];
      const expected = attrMatch[2];
      const re = new RegExp(`data-${key}="([^"]*)"`, "g");
      let m;
      while ((m = re.exec(this._innerHTML)) !== null) {
        if (expected === undefined || m[1] === expected) {
          const el = new MiniElement("button", "", this.ownerDocument);
          const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[camel] = m[1];
          matches.push(el);
        }
      }
    }
    return matches;
  }
  getContext() {
    const pixels = [];
    return {
      imageSmoothingEnabled: true,
      fillStyle: "#FFFFFF",
      fillRect: (x, y, w, h) => {
        pixels.push({ x, y, w, h, color: this.fillStyle });
      },
      _pixels: pixels
    };
  }
  toDataURL() {
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  }
}

function loadCatalogVm(userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)") {
  const htmlPath = path.join(ROOT, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(scriptMatch, "Could not locate <script> block in index.html");

  const doc = {
    elements: new Map(),
    listeners: new Map(),
    body: null,
    getElementById(id) {
      if (!this.elements.has(id)) {
        this.elements.set(id, new MiniElement("div", id, this));
      }
      return this.elements.get(id);
    },
    createElement(tag) {
      return new MiniElement(tag, "", this);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
  };
  doc.body = new MiniElement("body", "body", doc);

  // Pre-seed all HTML IDs with initial attributes
  const idRegex = /<([a-z0-9]+)\b[^>]*\bid="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = idRegex.exec(html)) !== null) {
    const el = new MiniElement(m[1], m[2], doc);
    const cls = /\bclass="([^"]+)"/i.exec(m[0]);
    if (cls) el.className = cls[1];
    doc.elements.set(m[2], el);
  }
  doc.getElementById("fitBuildSelect").value = "L";
  doc.getElementById("fitDrapeSelect").value = "0";

  const storage = new Map();
  let clipboardText = "";
  const registeredSw = [];

  const win = {
    document: doc,
    location: {
      href: "https://omerta3039.com/",
      origin: "https://omerta3039.com",
      pathname: "/",
      search: "",
      hash: "",
      protocol: "https:"
    },
    history: {
      replaceState(_s, _t, url) {
        if (String(url).startsWith("#")) win.location.hash = url;
      }
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    navigator: {
      userAgent,
      clipboard: {
        writeText: txt => {
          clipboardText = String(txt);
          return Promise.resolve();
        }
      },
      serviceWorker: {
        register: swUrl => {
          registeredSw.push(swUrl);
          return Promise.resolve({});
        }
      }
    },
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type || "";
      }
    },
    Image: class FakeImage {
      set src(_v) {
        if (typeof this.onerror === "function") this.onerror();
      }
    },
    fetch: async () => ({ ok: false, text: async () => "" }),
    matchMedia: () => ({ matches: false }),
    setTimeout: () => 1,
    clearTimeout: () => {}
  };
  win.URL.createObjectURL = () => "blob:omerta-test";
  win.window = win;

  const context = vm.createContext(win);
  const script = new vm.Script(scriptMatch[1], { filename: "index.html" });
  script.runInContext(context);

  return {
    html,
    win,
    doc,
    api: win.__OMERTA_TEST_API__,
    getClipboard: () => clipboardText,
    registeredSw
  };
}

// ---------------------------------------------------------------------------
// Independent ISO/IEC 18004 QR Decoder & Mathematical Verifier
// ---------------------------------------------------------------------------
const ISO_L_SPECS = {
  1:  { total: 26,  ecPerBlock: 7,  blocks: [19],             align: [] },
  2:  { total: 44,  ecPerBlock: 10, blocks: [34],             align: [6, 18] },
  3:  { total: 70,  ecPerBlock: 15, blocks: [55],             align: [6, 22] },
  4:  { total: 100, ecPerBlock: 20, blocks: [80],             align: [6, 26] },
  5:  { total: 134, ecPerBlock: 26, blocks: [108],            align: [6, 30] },
  6:  { total: 172, ecPerBlock: 18, blocks: [68, 68],         align: [6, 34] },
  7:  { total: 196, ecPerBlock: 20, blocks: [78, 78],         align: [6, 22, 38] },
  8:  { total: 242, ecPerBlock: 24, blocks: [97, 97],         align: [6, 24, 42] },
  9:  { total: 292, ecPerBlock: 30, blocks: [116, 116],       align: [6, 26, 46] },
  10: { total: 346, ecPerBlock: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50] }
};

// Independent GF(256) evaluator for Reed-Solomon syndrome verification
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let v = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v;
    GF_LOG[v] = i;
    v = (v << 1) ^ ((v & 0x80) ? 0x11D : 0);
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function verifyRsSyndromesZero(codewordBlock, ecCount) {
  // Generator roots are alpha^0, alpha^1, ..., alpha^(ecCount-1)
  for (let r = 0; r < ecCount; r++) {
    const root = GF_EXP[r];
    let acc = 0;
    for (const byte of codewordBlock) {
      acc = gfMul(acc, root) ^ byte;
    }
    assert.equal(acc, 0, `Non-zero Reed-Solomon syndrome at root alpha^${r}: ${acc}`);
  }
}

function maskFn(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: throw new Error(`Invalid mask ${mask}`);
  }
}

function independentDecodeQr(qr) {
  const n = qr.modules.length;
  const version = (n - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 10, `Invalid QR size ${n}`);
  const spec = ISO_L_SPECS[version];

  // 1. Verify 3 finder patterns + white separators + dark module
  const checkFinder = (tr, lc) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
        assert.equal(qr.modules[tr + r][lc + c], expected, `Finder mismatch at (${tr + r},${lc + c})`);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, n - 7);
  checkFinder(n - 7, 0);
  assert.equal(qr.modules[n - 8][8], 1, "Dark module (4V+9, 8) must be 1");

  // 2. Read & verify both 15-bit Format Information copies and BCH(15,5) syndrome
  const tlCoords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  let fmt1 = 0;
  let fmt2 = 0;
  for (let i = 0; i < 15; i++) {
    const [r1, c1] = tlCoords[i];
    fmt1 = (fmt1 << 1) | qr.modules[r1][c1];
    const r2 = i < 7 ? (n - 1 - i) : 8;
    const c2 = i < 7 ? 8 : (n - 15 + i);
    fmt2 = (fmt2 << 1) | qr.modules[r2][c2];
  }
  assert.equal(fmt1, fmt2, `Format info copies mismatch: ${fmt1} vs ${fmt2}`);

  const unmaskedFmt = fmt1 ^ 0x5412;
  let bchRem = unmaskedFmt;
  for (let bit = 14; bit >= 10; bit--) {
    if ((bchRem >>> bit) & 1) bchRem ^= (0x537 << (bit - 10));
  }
  assert.equal(bchRem, 0, `Format BCH(15,5) remainder non-zero: ${bchRem}`);

  const eclBits = (unmaskedFmt >>> 13) & 0x3;
  const mask = (unmaskedFmt >>> 10) & 0x7;
  assert.equal(eclBits, 0b01, `Expected Level L (01), got ${eclBits}`);

  // 3. Verify 18-bit Version Information on V >= 7
  if (version >= 7) {
    let ver1 = 0;
    let ver2 = 0;
    for (let i = 17; i >= 0; i--) {
      const a = Math.floor(i / 3);
      const b = i % 3;
      ver1 = (ver1 << 1) | qr.modules[a][n - 11 + b];
      ver2 = (ver2 << 1) | qr.modules[n - 11 + b][a];
    }
    assert.equal(ver1, ver2, "Version info copies mismatch");
    assert.equal(ver1 >>> 12, version, "Decoded version number mismatch");
    let vRem = ver1;
    for (let bit = 17; bit >= 12; bit--) {
      if ((vRem >>> bit) & 1) vRem ^= (0x1F25 << (bit - 12));
    }
    assert.equal(vRem, 0, `Version BCH(18,6) remainder non-zero: ${vRem}`);
  }

  // 4. Build function-module map to extract raw data+ECC stream
  const isFunc = Array.from({ length: n }, () => new Array(n).fill(false));
  const markBox = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(n - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(n - 1, c1); c++) isFunc[r][c] = true;
    }
  };
  markBox(0, 0, 8, 8);
  markBox(0, n - 8, 8, n - 1);
  markBox(n - 8, 0, n - 1, 8);
  for (let i = 0; i < n; i++) {
    isFunc[6][i] = true;
    isFunc[i][6] = true;
  }
  const centers = spec.align;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) continue;
      markBox(centers[i] - 2, centers[j] - 2, centers[i] + 2, centers[j] + 2);
    }
  }
  if (version >= 7) {
    markBox(0, n - 11, 5, n - 9);
    markBox(n - 11, 0, n - 9, 5);
  }

  // 5. Read zigzag bits & unmask
  const rawBits = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? (n - 1 - step) : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunc[r][c]) {
          const bit = qr.modules[r][c] ^ (maskFn(mask, r, c) ? 1 : 0);
          rawBits.push(bit);
        }
      }
    }
    upward = !upward;
  }

  const codewords = [];
  for (let i = 0; i + 8 <= spec.total * 8; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | rawBits[i + j];
    codewords.push(b);
  }
  assert.equal(codewords.length, spec.total);

  // 6. De-interleave blocks & verify Reed-Solomon syndromes == 0 on EVERY block
  const numBlocks = spec.blocks.length;
  const dataBlocks = spec.blocks.map(len => new Uint8Array(len));
  const ecBlocks = spec.blocks.map(() => new Uint8Array(spec.ecPerBlock));
  const maxDataLen = Math.max(...spec.blocks);
  let ptr = 0;
  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < numBlocks; b++) {
      if (col < spec.blocks[b]) dataBlocks[b][col] = codewords[ptr++];
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < numBlocks; b++) {
      ecBlocks[b][col] = codewords[ptr++];
    }
  }
  assert.equal(ptr, spec.total);

  const allDataBytes = [];
  for (let b = 0; b < numBlocks; b++) {
    const fullBlock = [...dataBlocks[b], ...ecBlocks[b]];
    verifyRsSyndromesZero(fullBlock, spec.ecPerBlock);
    allDataBytes.push(...dataBlocks[b]);
  }

  // 7. Parse Byte-mode segment & decode UTF-8 text
  const dataBits = [];
  for (const byte of allDataBytes) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
  }
  const readBits = (pos, len) => {
    let val = 0;
    for (let i = 0; i < len; i++) val = (val << 1) | dataBits[pos + i];
    return val;
  };
  const mode = readBits(0, 4);
  assert.equal(mode, 0b0100, `Expected Byte mode 0100, got ${mode}`);
  const countBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(4, countBits);
  const out = new Uint8Array(byteLen);
  let bitPos = 4 + countBits;
  for (let i = 0; i < byteLen; i++) {
    out[i] = readBits(bitPos, 8);
    bitPos += 8;
  }
  return new TextDecoder().decode(out);
}

// ---------------------------------------------------------------------------
// PNG Dimension Reader (IHDR header)
// ---------------------------------------------------------------------------
function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(sig), `Not a valid PNG: ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function readJpegSize(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf[0] === 0xFF && buf[1] === 0xD8, `Not a valid JPEG: ${filePath}`);
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xFF) {
      offset++;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
      return {
        height: buf.readUInt16BE(offset + 5),
        width: buf.readUInt16BE(offset + 7)
      };
    }
    const segLen = buf.readUInt16BE(offset + 2);
    offset += 2 + segLen;
  }
  throw new Error(`Could not locate SOF marker in JPEG: ${filePath}`);
}

// ---------------------------------------------------------------------------
// Execute All Catalog Verification Checks
// ---------------------------------------------------------------------------
const env = loadCatalogVm();

record("01. Boot & Embedded Drop 01 Inventory", () => {
  assert.ok(env.api, "__OMERTA_TEST_API__ must be exposed");
  const inv = env.api.getInventory();
  assert.equal(inv.length, 6, "Expected 6 Drop 01 SKUs");
  for (const item of inv) {
    assert.match(item.placement, /OMERTA 3039 front (?:chest )?hit/i);
    assert.match(item.placement, /MMMXXXIX back/i);
    assert.match(item.placement, /Zero sleeve hits/i);
  }
  return `6 SKUs loaded (${inv.map(i => i.sku).join(", ")})`;
});

record("02. ISO/IEC 18004 QR Round-Trip Decode (V1, V2, V6 Multi-Block, V10 16-bit)", () => {
  const testPayloads = [
    "OMR-3039",                                                                 // V1 (21x21)
    "https://omerta3039.com/#OMR-01-SET",                                       // V3 (29x29)
    "https://omerta3039.com/drop01?utm_source=hangtag&sku=OMR-03-HDY&owner=0" + "x".repeat(55), // V6 2-block (41x41)
    "https://omerta3039.com/archive/2026/drop01?" + "q=".padEnd(205, "3039")    // V10 4-block 16-bit length (57x57)
  ];
  const summary = [];
  for (const url of testPayloads) {
    const qr = env.api.encodeQrMatrix(url);
    const decoded = independentDecodeQr(qr);
    assert.equal(decoded, url, `QR decode mismatch for ${url}`);
    summary.push(`V${qr.version}-L(${qr.size}x${qr.size},mask=${qr.mask})`);
  }
  return `Decoded 4/4 QR matrices with 0 RS/BCH syndrome errors: ${summary.join(", ")}`;
});

record("03. Tee Bundle Pricing Engine (1=$40, 2=$70, 3=$99, Mixed Cart)", () => {
  const cases = [
    { tees: 0, others: [], total: 0, savings: 0 },
    { tees: 1, others: [], total: 40, savings: 0 },
    { tees: 2, others: [], total: 70, savings: 10 },
    { tees: 3, others: [], total: 99, savings: 21 },
    { tees: 4, others: [], total: 139, savings: 21 },
    { tees: 5, others: [], total: 169, savings: 31 },
    { tees: 6, others: [], total: 198, savings: 42 },
    { tees: 3, others: [160, 95], total: 354, savings: 21 }
  ];
  for (const c of cases) {
    env.api.state.claimList = [
      ...Array.from({ length: c.tees }, (_, i) => ({
        sku: `OMR-05-TEE-${i}`,
        name: "Tee",
        category: "shirts",
        colorway: "Obsidian Black",
        price: 40,
        sizeLabel: "L"
      })),
      ...c.others.map((p, i) => ({
        sku: `OMR-SET-${i}`,
        name: "Set",
        category: "sets",
        colorway: "Obsidian Black",
        price: p,
        sizeLabel: "L"
      }))
    ];
    const res = env.api.computeClaimTotals();
    assert.equal(res.total, c.total, `Total mismatch for ${c.tees} tees`);
    assert.equal(res.savings, c.savings, `Savings mismatch for ${c.tees} tees`);
  }
  env.api.state.claimList = [];
  return "8/8 bundle combinations verified";
});

record("04. Quoted CSV Parser, Unknown Preset Fallback & XSS Escaping", () => {
  const cols = env.api.parseCsvLine('OMR-99,"Omerta ""Vault"" Tee, Vol. 1",shirts,UNKNOWN_PRESET,"Ash, Grey",45,1,2,3,4,0');
  assert.equal(cols[0], "OMR-99");
  assert.equal(cols[1], 'Omerta "Vault" Tee, Vol. 1');
  assert.equal(cols[4], "Ash, Grey");

  const fallbackPreset = env.api.getPreset({ preset: "NON_EXISTENT_SHEET_VALUE" });
  assert.equal(fallbackPreset, env.api.BLANK_PRESETS.TEE_240, "Unknown preset must fall back to TEE_240 without crashing");
  assert.match(fallbackPreset.label, /240 GSM/);

  const xssPayload = `<img src=x onerror="alert('xss')">`;
  const escaped = env.api.escapeHtml(xssPayload);
  assert.ok(!escaped.includes("<img"), "escapeHtml must neutralize raw HTML tags");

  // Verify measurement table labels WAIST for Denim/Cargo and CHEST for Tees/Hoodies
  env.api.renderMeasurements({
    sku: "OMR-DENIM-TEST",
    name: "Denim Test",
    category: "sets",
    preset: "DENIM_14OZ",
    colorway: "Obsidian Black",
    price: 140,
    stock: { S: 1, M: 1, L: 1, XL: 1, "2XL": 1 },
    placement: "OMERTA 3039 front hit / MMMXXXIX back hit / Zero sleeve hits"
  });
  const denimTable = env.doc.getElementById("measureTable").innerHTML;
  assert.ok(denimTable.includes("WAIST (IN)"), "Denim preset must display WAIST header");
  assert.ok(denimTable.includes("INSEAM (IN)"), "Denim preset must display INSEAM header");

  env.api.openModal("OMR-02-HD");
  const hdyTable = env.doc.getElementById("measureTable").innerHTML;
  assert.ok(hdyTable.includes("CHEST (IN)"), "Hoodie must display CHEST header");
  return "Quoted CSV, preset fallback, XSS escaping, and WAIST/CHEST headers verified";
});

record("05. Platform-Aware SMS Deep Links & IG DM Auto-Copy", () => {
  const iosVm = loadCatalogVm("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)");
  const androidVm = loadCatalogVm("Mozilla/5.0 (Linux; Android 15; Pixel 9)");

  const iosHref = iosVm.api.buildSmsHref("+15553039000", "HELLO 3039");
  const andHref = androidVm.api.buildSmsHref("+15553039000", "HELLO 3039");
  assert.equal(iosHref, "sms:+15553039000?&body=HELLO%203039");
  assert.equal(andHref, "sms:+15553039000?body=HELLO%203039");

  iosVm.api.state.claimList = [
    { sku: "OMR-05-TEE", name: "Heavyweight Box Tee", category: "shirts", colorway: "Obsidian Black", price: 40, sizeLabel: "L" }
  ];
  iosVm.doc.getElementById("dmInstagramLink").click();
  assert.match(iosVm.getClipboard(), /OMERTA 3039 \/\/ CLAIM INQUIRY/);
  assert.match(iosVm.getClipboard(), /OMR-05-TEE/);
  return "iOS (?&body=) + Android (?body=) SMS links and IG DM clipboard copy verified";
});

record("06. PWA Manifest, Icons, Service Worker & Zero Dead Local Assets", () => {
  const manifestPath = path.join(ROOT, "manifest.webmanifest");
  assert.ok(fs.existsSync(manifestPath), "manifest.webmanifest missing");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

  const expectedPngs = [
    ["images/icon-192.png", 192, 192],
    ["images/icon-512.png", 512, 512],
    ["images/apple-touch-icon.png", 180, 180]
  ];
  for (const [rel, w, h] of expectedPngs) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing image asset: ${rel}`);
    const dim = readPngSize(full);
    assert.equal(dim.width, w, `${rel} width != ${w}`);
    assert.equal(dim.height, h, `${rel} height != ${h}`);
  }

  const ogPath = path.join(ROOT, "images/og-preview.jpg");
  assert.ok(fs.existsSync(ogPath), "Missing image asset: images/og-preview.jpg");
  const ogDim = readJpegSize(ogPath);
  assert.equal(ogDim.width, 1200, `og-preview.jpg width != 1200 (${ogDim.width})`);
  assert.equal(ogDim.height, 630, `og-preview.jpg height != 630 (${ogDim.height})`);

  const swPath = path.join(ROOT, "sw.js");
  assert.ok(fs.existsSync(swPath), "sw.js missing");
  const swCode = fs.readFileSync(swPath, "utf8");
  new vm.Script(swCode, { filename: "sw.js" });

  // Verify every CORE_ASSETS entry in sw.js exists on disk
  const swAssetRe = /"(\.\/[^"]+)"/g;
  let swMatch;
  let swChecked = 0;
  while ((swMatch = swAssetRe.exec(swCode)) !== null) {
    const rel = swMatch[1] === "./" ? "index.html" : swMatch[1];
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `sw.js precache asset missing on disk: ${swMatch[1]}`);
    swChecked++;
  }

  // Verify index.html has zero broken ./fonts/ 404 references and every static ./ local asset exists
  assert.ok(!env.html.includes("./fonts/"), "index.html still contains broken ./fonts/ network URLs");
  const refRe = /(?:href|src|content)="(\.\/[^"${?#]+)"/g;
  let m;
  let checked = 0;
  while ((m = refRe.exec(env.html)) !== null) {
    const target = path.join(ROOT, m[1]);
    assert.ok(fs.existsSync(target), `Broken relative asset reference in index.html: ${m[1]}`);
    checked++;
  }
  return `Manifest, sw.js (${swChecked} precache files), 4 icon/OG dimensions, and ${checked} HTML asset links verified`;
});

record("07. Convert-CatalogImages.ps1 End-to-End 4:5 Crop (Wide 16:9 + Tall 9:16)", () => {
  const pyCandidates = [
    "P:\\03_System_And_Tools\\_SYSTEM_DO_NOT_TOUCH\\venv\\Scripts\\python.exe",
    "C:\\Python315\\python.exe",
    "python"
  ];
  const pyExe = pyCandidates.find(p => p === "python" || fs.existsSync(p));
  assert.ok(pyExe, "No Python runtime found for image test");

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "omerta-cat-img-"));
  const inDir = path.join(tmpBase, "raw");
  const outDir = path.join(tmpBase, "out");
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  try {
    // Generate synthetic wide (1600x900) and tall (900x1600) test photos
    const genPy = [
      "import sys",
      "from PIL import Image",
      "in_dir = sys.argv[1]",
      "Image.new('RGB', (1600, 900), (18, 18, 22)).save(in_dir + '/omr-01-set-front.png')",
      "Image.new('RGB', (900, 1600), (24, 24, 28)).save(in_dir + '/omr-05-tee-back.jpg', quality=92)"
    ].join("\n");
    execFileSync(pyExe, ["-c", genPy, inDir], { stdio: "pipe" });

    const psScript = path.join(ROOT, "scripts", "Convert-CatalogImages.ps1");
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-InputDir", inDir, "-OutputDir", outDir, "-MaxWidth", "1000", "-Crop4x5"],
      { stdio: "pipe" }
    );

    const checkPy = [
      "import json, sys",
      "from PIL import Image",
      "out_dir = sys.argv[1]",
      "im1 = Image.open(out_dir + '/omr-01-set-front.webp')",
      "im2 = Image.open(out_dir + '/omr-05-tee-back.webp')",
      "print(json.dumps({'wide': [im1.format, im1.width, im1.height], 'tall': [im2.format, im2.width, im2.height]}))"
    ].join("\n");
    const rawJson = execFileSync(pyExe, ["-c", checkPy, outDir], { encoding: "utf8" }).trim();
    const parsed = JSON.parse(rawJson);

    assert.deepEqual(parsed.wide, ["WEBP", 1000, 1250], `Wide crop must be 1000x1250 (4:5), got ${JSON.stringify(parsed.wide)}`);
    assert.deepEqual(parsed.tall, ["WEBP", 900, 1125], `Tall crop must be 900x1125 (4:5), got ${JSON.stringify(parsed.tall)}`);
    return `Wide -> 1000x1250 WEBP (4:5), Tall -> 900x1125 WEBP (4:5)`;
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

function verifyAdSenseAndSwBypass() {
  const expectedAdsLine = "google.com, pub-5263556147642644, DIRECT, f08c47fec0942fa0";
  const adsCandidates = [
    path.join(ROOT, "ads.txt"),
    path.join(ROOT, "public", "ads.txt")
  ];
  const adsPath = adsCandidates.find((p) => fs.existsSync(p));
  assert.ok(adsPath, "ads.txt missing in published root (./ads.txt or public/ads.txt)");
  const adsContent = fs.readFileSync(adsPath, "utf8").replace(/^\uFEFF/, "").trim();
  assert.equal(adsContent, expectedAdsLine, `ads.txt content mismatch: got "${adsContent}"`);

  const swPath = path.join(ROOT, "sw.js");
  assert.ok(fs.existsSync(swPath), "sw.js missing");
  const swCode = fs.readFileSync(swPath, "utf8");

  assert.match(
    swCode,
    /pathname\s*===\s*['"]\/ads\.txt['"]/,
    "sw.js must explicitly bypass pathname === '/ads.txt'"
  );

  const requiredBypassHosts = [
    "googlesyndication.com",
    "doubleclick.net",
    "googleadservices.com",
    "adtrafficquality.google"
  ];
  for (const host of requiredBypassHosts) {
    assert.ok(swCode.includes(host), `sw.js missing AdSense bypass host: ${host}`);
  }

  const precacheArrayRe = /const\s+[A-Z0-9_]*ASSETS[A-Z0-9_]*\s*=\s*\[([\s\S]*?)\];/g;
  let arrayMatch;
  let checkedArrays = 0;
  while ((arrayMatch = precacheArrayRe.exec(swCode)) !== null) {
    checkedArrays++;
    assert.ok(
      !/ads\.txt/i.test(arrayMatch[1]),
      "sw.js must not list ads.txt inside any precache asset array"
    );
  }
  assert.ok(checkedArrays > 0, "Expected at least one precache asset array in sw.js");

  const passMsg = "PASS: Check 8 - ads.txt and sw.js AdSense bypass verified";
  console.log(passMsg);
  return passMsg;
}

record("08. AdSense ads.txt & Service Worker Bypass", verifyAdSenseAndSwBypass);

function verifyMerchantStructuredDataAndPolicy() {
  const policy = env.api.FULFILLMENT_POLICY;
  assert.ok(policy, "FULFILLMENT_POLICY single source of truth must be exposed");
  assert.equal(policy.flatShippingRateUsd, 9, "Flat US shipping rate must be $9.00");
  assert.equal(policy.flatShippingMaxOrderUsd, 98.99, "Flat shipping upper cap must be $98.99");
  assert.equal(policy.freeShippingThresholdUsd, 99, "Free shipping threshold must be $99.00");
  assert.deepEqual(
    { min: policy.handlingTime.minDays, max: policy.handlingTime.maxDays, unit: policy.handlingTime.unitCode },
    { min: 2, max: 3, unit: "DAY" },
    "handlingTime must be 2–3 DAY"
  );
  assert.deepEqual(
    { min: policy.transitTime.minDays, max: policy.transitTime.maxDays, unit: policy.transitTime.unitCode },
    { min: 2, max: 5, unit: "DAY" },
    "transitTime must be 2–5 DAY"
  );
  assert.equal(policy.returnPolicyCategory, "https://schema.org/MerchantReturnNotPermitted");

  function assertValidMerchantGraph(expectedSkus) {
    const ldEl = env.doc.getElementById("omertaJsonLd");
    assert.ok(ldEl, "#omertaJsonLd script element missing");
    const rawText = ldEl.textContent;
    assert.ok(!rawText.includes("[https://"), "JSON-LD must never contain Markdown link brackets");

    const parsed = JSON.parse(rawText);
    assert.equal(parsed["@context"], "https://schema.org");
    assert.ok(Array.isArray(parsed["@graph"]) && parsed["@graph"].length >= 2, "Expected @graph with Organization and ItemList");

    const org = parsed["@graph"].find((n) => n["@type"] === "Organization");
    assert.ok(org, "Organization node missing in @graph");

    // Organization.hasMerchantReturnPolicy
    assert.ok(org.hasMerchantReturnPolicy, "Organization.hasMerchantReturnPolicy missing");
    assert.equal(org.hasMerchantReturnPolicy["@type"], "MerchantReturnPolicy");
    assert.equal(org.hasMerchantReturnPolicy.applicableCountry, "US");
    assert.equal(
      org.hasMerchantReturnPolicy.returnPolicyCategory,
      "https://schema.org/MerchantReturnNotPermitted"
    );

    // Organization.hasShippingService (USPS Ground Advantage, 2-3 DAY handling, 2 US tiers)
    const svc = org.hasShippingService;
    assert.ok(svc, "Organization.hasShippingService missing");
    assert.equal(svc["@type"], "ShippingService");
    assert.equal(svc.name, "USPS Ground Advantage (Standard US Shipping)");
    assert.equal(svc.fulfillmentType, "https://schema.org/FulfillmentTypeDelivery");
    assert.equal(svc.handlingTime["@type"], "ServicePeriod");
    assert.equal(svc.handlingTime.duration["@type"], "QuantitativeValue");
    assert.equal(svc.handlingTime.duration.minValue, 2);
    assert.equal(svc.handlingTime.duration.maxValue, 3);
    assert.equal(svc.handlingTime.duration.unitCode, "DAY");

    assert.ok(Array.isArray(svc.shippingConditions) && svc.shippingConditions.length === 2, "Organization.hasShippingService.shippingConditions must define 2 US tiers");
    const [tier1, tier2] = svc.shippingConditions;

    // Tier 1: $0–$98.99 USD -> $9.00 USD, 2–5 DAY
    assert.equal(tier1["@type"], "ShippingConditions");
    assert.equal(tier1.shippingDestination.addressCountry, "US");
    assert.equal(tier1.orderValue.minValue, 0);
    assert.equal(tier1.orderValue.maxValue, 98.99);
    assert.equal(tier1.orderValue.currency, "USD");
    assert.equal(tier1.shippingRate.value, 9);
    assert.equal(tier1.shippingRate.currency, "USD");
    assert.equal(tier1.transitTime["@type"], "ServicePeriod");
    assert.equal(tier1.transitTime.duration.minValue, 2);
    assert.equal(tier1.transitTime.duration.maxValue, 5);
    assert.equal(tier1.transitTime.duration.unitCode, "DAY");

    // Tier 2: $99.00+ USD -> $0 USD, 2–5 DAY
    assert.equal(tier2["@type"], "ShippingConditions");
    assert.equal(tier2.shippingDestination.addressCountry, "US");
    assert.equal(tier2.orderValue.minValue, 99);
    assert.equal(tier2.orderValue.currency, "USD");
    assert.equal(tier2.shippingRate.value, 0);
    assert.equal(tier2.shippingRate.currency, "USD");
    assert.equal(tier2.transitTime["@type"], "ServicePeriod");
    assert.equal(tier2.transitTime.duration.minValue, 2);
    assert.equal(tier2.transitTime.duration.maxValue, 5);
    assert.equal(tier2.transitTime.duration.unitCode, "DAY");

    // ItemList & Product offers
    const itemList = parsed["@graph"].find((n) => n["@type"] === "ItemList");
    assert.ok(itemList && Array.isArray(itemList.itemListElement), "ItemList missing in @graph");
    assert.equal(itemList.itemListElement.length, expectedSkus.length, "Product JSON-LD count mismatch");

    for (const entry of itemList.itemListElement) {
      const prod = entry.item;
      assert.equal(prod["@type"], "Product");
      const offer = prod.offers;
      assert.ok(offer && offer["@type"] === "Offer", `Offer missing for ${prod.sku}`);
      assert.equal(offer.url, `https://omerta3039.shop/#${encodeURIComponent(prod.sku)}`, `Offer url must deep-link #SKU for ${prod.sku}`);
      assert.equal(offer.priceCurrency, "USD");
      assert.match(offer.price, /^\d+\.\d{2}$/, `Offer price must be 2 decimals for ${prod.sku}`);
      assert.equal(offer.itemCondition, "https://schema.org/NewCondition");

      const ship = offer.shippingDetails;
      assert.ok(ship && ship["@type"] === "OfferShippingDetails", `shippingDetails missing for ${prod.sku}`);
      const expectedRate = Number(offer.price) >= 99 ? 0 : 9;
      assert.equal(ship.shippingRate["@type"], "MonetaryAmount");
      assert.equal(ship.shippingRate.value, expectedRate, `Unexpected shippingRate for ${prod.sku} ($${offer.price})`);
      assert.equal(ship.shippingRate.currency, "USD");
      assert.equal(ship.shippingDestination["@type"], "DefinedRegion");
      assert.equal(ship.shippingDestination.addressCountry, "US");

      assert.ok(ship.deliveryTime && !Array.isArray(ship.deliveryTime), `OfferShippingDetails must have ONE deliveryTime object for ${prod.sku}`);
      assert.equal(ship.deliveryTime["@type"], "ShippingDeliveryTime");
      assert.deepEqual(ship.deliveryTime.handlingTime, {
        "@type": "QuantitativeValue",
        minValue: 2,
        maxValue: 3,
        unitCode: "DAY"
      });
      assert.deepEqual(ship.deliveryTime.transitTime, {
        "@type": "QuantitativeValue",
        minValue: 2,
        maxValue: 5,
        unitCode: "DAY"
      });

      const ret = offer.hasMerchantReturnPolicy;
      assert.ok(ret && ret["@type"] === "MerchantReturnPolicy", `hasMerchantReturnPolicy missing for ${prod.sku}`);
      assert.equal(ret.applicableCountry, "US");
      assert.equal(ret.returnPolicyCategory, "https://schema.org/MerchantReturnNotPermitted");
    }
  }

  // 1. Validate embedded fallback inventory (includes $160 OMR-01-SET >= $99 and $40/$95 SKUs < $99)
  const originalInv = env.api.getInventory();
  env.api.updateStructuredData();
  assertValidMerchantGraph(originalInv);

  // 2. Validate live root catalog.json + synthetic $98.99 / $99.00 boundary SKUs
  const liveCatalogPath = path.join(ROOT, "catalog.json");
  assert.ok(fs.existsSync(liveCatalogPath), "Root catalog.json missing");
  const liveCatalog = JSON.parse(fs.readFileSync(liveCatalogPath, "utf8"));
  assert.ok(Array.isArray(liveCatalog) && liveCatalog.length > 0, "catalog.json must be a non-empty array");

  const boundaryItems = [
    ...liveCatalog,
    {
      sku: "OMR-TEST-9899",
      name: "Boundary $98.99 Test",
      category: "sets",
      colorway: "Obsidian Black",
      price: 98.99,
      stock: { L: 1 },
      placement: "Test"
    },
    {
      sku: "OMR-TEST-9900",
      name: "Boundary $99.00 Pack Test",
      category: "sets",
      colorway: "Obsidian Black",
      price: 99,
      stock: { L: 1 },
      placement: "Test"
    }
  ];

  try {
    env.api.setInventory(boundaryItems);
    env.api.updateStructuredData();
    assertValidMerchantGraph(boundaryItems);
  } finally {
    env.api.setInventory(originalInv);
    env.api.updateStructuredData();
  }

  // 3. Validate Claim List Drawer $99 shipping threshold feedback
  env.api.state.claimList = [
    { sku: "OMR-02-TEE", name: "Tee", category: "shirts", colorway: "Washed Charcoal", price: 40, sizeLabel: "L" }
  ];
  env.api.renderClaimDrawer();
  const under99Totals = env.api.computeClaimTotals();
  assert.equal(under99Totals.shippingRate, 9);
  assert.equal(under99Totals.freeShippingQualified, false);
  assert.equal(under99Totals.freeShippingRemaining, 59);
  assert.ok(
    env.doc.getElementById("claimShippingBox").innerHTML.includes("Add $59 more for FREE US shipping (or choose FREE Jax 904 local pickup)"),
    "Claim drawer must display exact remaining amount below $99"
  );

  env.api.state.claimList = [1, 2, 3].map((i) => ({
    sku: `OMR-0${i}-TEE`,
    name: "Tee",
    category: "shirts",
    colorway: "Washed Charcoal",
    price: 40,
    sizeLabel: "L"
  }));
  env.api.renderClaimDrawer();
  const at99Totals = env.api.computeClaimTotals();
  assert.equal(at99Totals.total, 99);
  assert.equal(at99Totals.shippingRate, 0);
  assert.equal(at99Totals.freeShippingQualified, true);
  assert.equal(at99Totals.freeShippingRemaining, 0);
  assert.ok(
    env.doc.getElementById("claimShippingBox").innerHTML.includes("FREE US SHIPPING UNLOCKED (or FREE Jax 904 local pickup)"),
    "Claim drawer must display unlocked FREE US shipping message at $99+"
  );
  env.api.state.claimList = [];
  env.api.renderClaimDrawer();

  // 4. Validate on-page policy strip & about.html parity
  const strip = env.doc.getElementById("howtoPolicyStrip").textContent;
  assert.equal(strip, policy.stripText);
  const aboutHtml = fs.readFileSync(path.join(ROOT, "about.html"), "utf8");
  assert.match(aboutHtml, /48–72 hour/i);
  assert.match(aboutHtml, /USPS Ground Advantage/i);
  assert.match(aboutHtml, /\$9\.00 flat rate/i);
  assert.match(aboutHtml, /\$99\.00\+/i);
  assert.match(aboutHtml, /all sales are final/i);
  assert.match(aboutHtml, /7 days/i);

  return `Organization (hasMerchantReturnPolicy + 2-tier hasShippingService), ${liveCatalog.length} live SKUs + $98.99/$99.00 boundaries, Claim List progress, and on-page policy parity verified`;
}

record("09. Merchant JSON-LD (Product + Organization) & Fulfillment Policy Parity", verifyMerchantStructuredDataAndPolicy);

function verifyReviewsArchitecture() {
  const originalInv = env.api.getInventory();
  const liveCatalog = JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"));

  try {
    // 1. Live catalog.json: OMR-04-HDY emits aggregateRating + review, other 9 SKUs omit both
    env.api.setInventory(liveCatalog);
    env.api.renderGrid();
    env.api.updateStructuredData();

    const liveLd = JSON.parse(env.doc.getElementById("omertaJsonLd").textContent);
    const liveItems = liveLd["@graph"].find((n) => n["@type"] === "ItemList").itemListElement;
    let reviewedLiveCount = 0;
    let zeroReviewLiveCount = 0;
    for (const entry of liveItems) {
      const prod = entry.item;
      const src = liveCatalog.find((c) => c.sku === prod.sku);
      const validSrc = env.api.getValidReviews(src);
      if (validSrc.length === 0) {
        zeroReviewLiveCount++;
        assert.equal("aggregateRating" in prod, false, `0-review SKU ${prod.sku} must omit aggregateRating`);
        assert.equal("review" in prod, false, `0-review SKU ${prod.sku} must omit review`);
      } else {
        reviewedLiveCount++;
        assert.equal(prod.aggregateRating.reviewCount, validSrc.length);
        assert.equal(prod.review.length, validSrc.length);
      }
    }

    const hdyProd = liveItems.find((e) => e.item.sku === "OMR-04-HDY")?.item;
    assert.ok(hdyProd, "OMR-04-HDY must exist in live catalog JSON-LD");
    assert.deepEqual(hdyProd.aggregateRating, {
      "@type": "AggregateRating",
      ratingValue: "5.0",
      reviewCount: 1,
      bestRating: "5",
      worstRating: "1"
    });
    assert.equal(hdyProd.review.length, 1);
    assert.equal(hdyProd.review[0].author.name, "Jordan W.");
    assert.equal(hdyProd.review[0].datePublished, "2026-12-26");
    assert.equal(hdyProd.review[0].reviewRating.ratingValue, 5);
    assert.equal(reviewedLiveCount, 1, "Expected exactly 1 live reviewed SKU (OMR-04-HDY)");
    assert.equal(zeroReviewLiveCount, liveCatalog.length - 1, "Expected other 9 SKUs to emit 0 review tags");

    // Verify OMR-04-HDY renders visibly on catalog section and modal
    assert.equal(
      env.doc.getElementById("catalogReviewsSection").classList.contains("hidden-view"),
      false,
      "#catalogReviewsSection must be visible when OMR-04-HDY has a verified review"
    );
    const liveRevHtml = env.doc.getElementById("catalogReviewsGrid").innerHTML;
    assert.ok(liveRevHtml.includes("Jordan W."), "Visible catalog reviews must include Jordan W.");
    assert.ok(liveRevHtml.includes("Dec 26, 2026"), "Visible catalog reviews must include Dec 26, 2026");

    env.api.openModal("OMR-04-HDY");
    assert.equal(env.doc.getElementById("modalRatingSummary").textContent, "★ 5.0 (1 review)");
    assert.ok(env.doc.getElementById("modalReviewsSection").innerHTML.includes("Jordan W."));

    // 2. Synthetic in-memory reviews: 1-review, multi-review averaging, empty [], invalid filtering & XSS escaping
    const fixtureInv = [
      {
        sku: "OMR-REV-MULTI",
        name: "SEIZE THE DAY BOXY TEE",
        category: "shirts",
        preset: "TEE_270",
        colorway: "Washed Charcoal",
        price: 40,
        stock: { L: 2 },
        placement: "OMERTA 3039 front hit / MMMXXXIX back hit / Zero sleeve hits",
        reviews: [
          {
            author: "Marcus J.",
            ratingValue: 5,
            datePublished: "2026-12-20",
            reviewBody: "Heavyweight blank is no joke, boxy cut sits right at the waist.",
            verifiedPurchase: true
          },
          {
            author: "Devon <script>alert(1)</script> K.",
            ratingValue: 4,
            datePublished: "2026-12-22",
            reviewBody: "Solid 1-bit DTF print & thick collar.",
            verifiedPurchase: false
          },
          // Invalid entries that must be filtered out safely
          { author: "Bad Rating", ratingValue: 6, reviewBody: "Out of bounds" },
          { author: "", ratingValue: 5, reviewBody: "Missing author" }
        ]
      },
      {
        sku: "OMR-REV-EMPTY",
        name: "ZERO REVIEW TEE",
        category: "shirts",
        preset: "TEE_270",
        colorway: "Obsidian Black",
        price: 40,
        stock: { L: 2 },
        placement: "OMERTA 3039 front hit / MMMXXXIX back hit / Zero sleeve hits",
        reviews: []
      }
    ];

    env.api.setInventory(fixtureInv);
    env.api.renderGrid();
    env.api.updateStructuredData();

    const synthLd = JSON.parse(env.doc.getElementById("omertaJsonLd").textContent);
    const synthList = synthLd["@graph"].find((n) => n["@type"] === "ItemList").itemListElement;
    const multiProd = synthList.find((e) => e.item.sku === "OMR-REV-MULTI").item;
    const emptyProd = synthList.find((e) => e.item.sku === "OMR-REV-EMPTY").item;

    // Multi-review math: (5 + 4) / 2 = 4.5, reviewCount = 2
    assert.deepEqual(multiProd.aggregateRating, {
      "@type": "AggregateRating",
      ratingValue: "4.5",
      reviewCount: 2,
      bestRating: "5",
      worstRating: "1"
    });
    assert.equal(multiProd.review.length, 2);
    assert.equal(multiProd.review[0]["@type"], "Review");
    assert.equal(multiProd.review[0].author["@type"], "Person");
    assert.equal(multiProd.review[0].author.name, "Marcus J.");
    assert.equal(multiProd.review[0].datePublished, "2026-12-20");
    assert.deepEqual(multiProd.review[0].reviewRating, {
      "@type": "Rating",
      ratingValue: 5,
      bestRating: "5",
      worstRating: "1"
    });

    // Empty reviews[] must omit aggregateRating & review
    assert.equal("aggregateRating" in emptyProd, false);
    assert.equal("review" in emptyProd, false);

    // Crawl-visible #catalogReviewsSection must unhide when >=1 valid review exists and escape XSS
    const catRevSec = env.doc.getElementById("catalogReviewsSection");
    assert.equal(catRevSec.classList.contains("hidden-view"), false);
    const catRevHtml = env.doc.getElementById("catalogReviewsGrid").innerHTML;
    assert.ok(catRevHtml.includes("Marcus J."));
    assert.ok(catRevHtml.includes("Dec 20, 2026"));
    assert.ok(!catRevHtml.includes("<script>"), "XSS payload in review author must be escaped");

    // Modal UI integration: rating summary + scrollable CUSTOMER FEEDBACK
    env.api.openModal("OMR-REV-MULTI");
    const ratingSummaryEl = env.doc.getElementById("modalRatingSummary");
    assert.equal(ratingSummaryEl.classList.contains("hidden-view"), false);
    assert.equal(ratingSummaryEl.textContent, "★ 4.5 (2 reviews)");
    const modalRevHtml = env.doc.getElementById("modalReviewsSection").innerHTML;
    assert.ok(modalRevHtml.includes("CUSTOMER FEEDBACK (2)"));
    assert.ok(modalRevHtml.includes("/review?sku=OMR-REV-MULTI"));
    assert.ok(!modalRevHtml.includes("<script>"), "Modal review HTML must escape XSS");

    env.api.openModal("OMR-REV-EMPTY");
    assert.equal(
      env.doc.getElementById("modalRatingSummary").classList.contains("hidden-view"),
      true,
      "Modal rating summary must stay hidden for 0-review SKUs"
    );

    // 3. Verify review.html (/review landing page), noindex directive, canonicals, sitemap.xml, & per-product SEO
    const reviewHtmlPath = path.join(ROOT, "review.html");
    assert.ok(fs.existsSync(reviewHtmlPath), "review.html missing for /review insert-card QR");
    const reviewHtml = fs.readFileSync(reviewHtmlPath, "utf8");
    assert.match(reviewHtml, /id="reviewSkuSelect"/);
    assert.match(reviewHtml, /<option value="" selected disabled>Select your piece\.\.\.<\/option>/);
    assert.match(reviewHtml, /Select the piece you bought first\./);
    assert.match(reviewHtml, /ca-pub-5263556147642644/);
    assert.match(reviewHtml, /<meta name="robots" content="noindex,\s*follow">/i);
    assert.match(reviewHtml, /<link rel="canonical" href="https:\/\/omerta3039\.shop\/review">/);
    assert.match(reviewHtml, /\$5 coupon/i);

    const sitemapXml = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
    assert.ok(!sitemapXml.includes("/review"), "sitemap.xml must exclude noindex /review route");
    assert.ok(!sitemapXml.includes(".html"), "sitemap.xml must use live 200-OK extensionless Cloudflare Pages URLs");
    assert.ok(!sitemapXml.includes("www.omerta3039.shop"), "sitemap.xml must not use www.");

    const expectedRoutes = [
      { file: "index.html", canonical: "https://omerta3039.shop/" },
      { file: "about.html", canonical: "https://omerta3039.shop/about" },
      { file: "privacy.html", canonical: "https://omerta3039.shop/privacy" },
      { file: "guides/heavyweight-gsm-fit-guide.html", canonical: "https://omerta3039.shop/guides/heavyweight-gsm-fit-guide" },
      { file: "guides/dtf-garment-care-guide.html", canonical: "https://omerta3039.shop/guides/dtf-garment-care-guide" }
    ];
    for (const r of expectedRoutes) {
      const content = fs.readFileSync(path.join(ROOT, r.file), "utf8");
      assert.ok(
        content.includes(`<link rel="canonical" href="${r.canonical}">`),
        `${r.file} must have self-referencing canonical ${r.canonical}`
      );
      assert.ok(
        sitemapXml.includes(`<loc>${r.canonical}</loc>`),
        `sitemap.xml must list live indexable route ${r.canonical}`
      );
    }

    // 4. Verify all 10 live catalog.json products produce unique <title> and <meta name="description">
    env.api.setInventory(liveCatalog);
    const seenTitles = new Set();
    const seenDescs = new Set();
    for (const item of liveCatalog) {
      env.api.openModal(item.sku);
      const title = env.doc.title;
      const desc = env.doc.getElementById("metaDescription").getAttribute("content");
      assert.ok(title && !seenTitles.has(title), `Duplicate or empty product <title> for ${item.sku}: ${title}`);
      assert.ok(desc && !seenDescs.has(desc), `Duplicate or empty product description for ${item.sku}: ${desc}`);
      assert.match(desc, /Jacksonville, FL/i, `Product description must mention Jacksonville, FL for ${item.sku}`);
      assert.match(desc, /heavyweight|GSM|streetwear/i, `Product description must include heavyweight/fit detail for ${item.sku}`);
      seenTitles.add(title);
      seenDescs.add(desc);
    }
    env.api.syncPageSeoMeta(null);
    assert.equal(env.doc.title, env.api.DEFAULT_PAGE_SEO.title, "Closing modal must restore homepage <title>");
    assert.equal(
      env.doc.getElementById("metaDescription").getAttribute("content"),
      env.api.DEFAULT_PAGE_SEO.description,
      "Closing modal must restore homepage description"
    );

    // 5. Verify WCAG 2.2 AA accessibility regressions (labeled set selects, focus trap, skip links, radiogroup)
    env.api.openModal("OMR-12-SET");
    const sizeAreaHtml = env.doc.getElementById("modalSizeArea").innerHTML;
    assert.match(sizeAreaHtml, /<label for="splitTopSelect"/, "Matched-set top select must have <label for>");
    assert.match(sizeAreaHtml, /<label for="splitBottomSelect"/, "Matched-set bottom select must have <label for>");
    assert.ok(env.html.includes("function trapDialogFocus("), "index.html must implement modal/drawer focus trapping");
    assert.ok(env.html.includes("id=\"catalogGridHeading\""), "index.html catalog grid must provide sr-only h2 before h3 cards");

    const allSubpages = [
      "review.html",
      "about.html",
      "privacy.html",
      "guides/heavyweight-gsm-fit-guide.html",
      "guides/dtf-garment-care-guide.html"
    ];
    for (const rel of allSubpages) {
      const subHtml = fs.readFileSync(path.join(ROOT, rel), "utf8");
      assert.match(subHtml, /class="skip-link" href="#main-content"/, `${rel} must include a skip-to-content link`);
      assert.match(subHtml, /<main id="main-content" tabindex="-1">/, `${rel} must provide #main-content landmark target`);
      assert.ok(!subHtml.includes("--primary-hover: #DC3D26"), `${rel} must use WCAG AA compliant --primary-hover`);
    }
    assert.match(reviewHtml, /key === "ArrowRight" \|\| key === "ArrowDown"/, "review.html radiogroup must support arrow-key navigation");
    assert.match(reviewHtml, /aria-invalid/, "review.html must toggle aria-invalid on SKU validation");
  } finally {
    env.api.setInventory(originalInv);
    env.api.renderGrid();
    env.api.updateStructuredData();
  }

  return "0-review omission, AggregateRating/Review math, XSS escaping, modal UI, and /review page verified";
}

record("10. Reviews Architecture: Schema, Zero-Review Omission, Modal UI & /review Page", verifyReviewsArchitecture);

function verifyRoutingAffiliateCompliance() {
  // (a) 404.html and offline.html exist, have href="/" + noindex, and no relative "./" refs
  for (const rel of ["404.html", "offline.html"]) {
    const filePath = path.join(ROOT, rel);
    assert.ok(fs.existsSync(filePath), `${rel} missing at repo root`);
    const html = fs.readFileSync(filePath, "utf8");
    assert.ok(html.includes('href="/"'), `${rel} must link back to /`);
    assert.match(html, /<meta name="robots" content="noindex[^"]*">/i, `${rel} must set robots noindex`);
    assert.ok(!html.includes('href="./') && !html.includes('src="./'), `${rel} must use root-absolute URLs (no ./)`);
  }

  // (b) sw.js v17, OFFLINE_URL, PAGE_ASSETS (/privacy + OFFLINE_URL), offline fallback, and cache cleanup
  const swCode = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(swCode.includes('"omerta-3039-catalog-v17"'), "sw.js CACHE_NAME must be omerta-3039-catalog-v17");
  assert.match(swCode, /OFFLINE_URL\s*=\s*"\/offline"/, 'sw.js must define OFFLINE_URL = "/offline"');
  const pageAssetsMatch = /const\s+PAGE_ASSETS\s*=\s*\[([\s\S]*?)\];/.exec(swCode);
  assert.ok(pageAssetsMatch, "sw.js must define PAGE_ASSETS array");
  assert.ok(pageAssetsMatch[1].includes('"/privacy"'), 'PAGE_ASSETS must include "/privacy"');
  assert.ok(pageAssetsMatch[1].includes("OFFLINE_URL"), "PAGE_ASSETS must include OFFLINE_URL");
  assert.ok(swCode.includes("caches.match(OFFLINE_URL)"), "sw.js must fall back to caches.match(OFFLINE_URL)");
  assert.ok(swCode.includes("k !== CACHE_NAME"), "sw.js activate handler must delete older caches");
  assert.ok(fs.existsSync(path.join(ROOT, "privacy.html")), "privacy.html backing /privacy must exist");
  assert.ok(fs.existsSync(path.join(ROOT, "offline.html")), "offline.html backing /offline must exist");

  // (c) Link normalization across all 8 HTML files
  const allHtmlFiles = [
    "index.html",
    "about.html",
    "privacy.html",
    "review.html",
    "guides/heavyweight-gsm-fit-guide.html",
    "guides/dtf-garment-care-guide.html",
    "404.html",
    "offline.html"
  ];
  const existingSix = allHtmlFiles.slice(0, 6);
  const badPrivacyLinkRe = /href="(\.\.?\/)?privacy\.html"/i;
  for (const rel of allHtmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(!badPrivacyLinkRe.test(html), `${rel} still contains a .html privacy link`);
    if (existingSix.includes(rel)) {
      assert.ok(html.includes('href="/privacy"'), `${rel} must reference href="/privacy"`);
    }
  }

  // (d) FTC affiliate disclosure copy in privacy.html and every page's footer
  const privacyHtml = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
  const discMatch = /id="affiliate-disclosure"[\s\S]*?<\/section>/i.exec(privacyHtml);
  assert.ok(discMatch, 'privacy.html must contain section with id="affiliate-disclosure"');
  const discText = discMatch[0];
  for (const required of ["CJ Affiliate", "commission", "no extra cost", "cookies", "mailto:mr.3039@omerta3039.shop"]) {
    assert.ok(discText.includes(required), `privacy.html affiliate disclosure missing: ${required}`);
  }

  const requiredFooterSentence = "Some outbound links are affiliate links; we may earn a commission at no extra cost to you.";
  for (const rel of allHtmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const footerMatch = /<footer[\s\S]*?<\/footer>/i.exec(html);
    assert.ok(footerMatch, `${rel} missing <footer>`);
    assert.ok(footerMatch[0].includes(requiredFooterSentence), `${rel} footer missing exact FTC disclosure sentence`);
    assert.ok(footerMatch[0].includes('href="/privacy'), `${rel} footer missing /privacy link`);
  }

  // (e) Complete the Fit Zero-Dead-Links Guard via VM
  const vmEnv = loadCatalogVm();
  const { api, doc, html: indexHtml } = vmEnv;
  assert.ok(api.COMPLETE_THE_FIT_LINKS !== undefined, "TEST API missing COMPLETE_THE_FIT_LINKS");
  assert.equal(typeof api.isValidAffiliateEntry, "function", "TEST API missing isValidAffiliateEntry");
  assert.equal(typeof api.getValidFitLinks, "function", "TEST API missing getValidFitLinks");
  assert.equal(typeof api.renderCompleteTheFit, "function", "TEST API missing renderCompleteTheFit");

  const section = doc.getElementById("completeTheFitSection");
  const listEl = doc.getElementById("completeTheFitList");

  assert.equal(api.renderCompleteTheFit([]), 0, "Empty list must render 0 links");
  assert.equal(section.hidden, true, "Empty list must keep #completeTheFitSection hidden");
  assert.ok(section.classList.contains("hidden-view"), "Empty list must keep hidden-view class");
  assert.equal(listEl.innerHTML, "", "Empty list must render empty innerHTML");

  // Shipped list consistency
  const shippedValid = api.getValidFitLinks();
  if (shippedValid.length === 0) {
    assert.equal(api.renderCompleteTheFit(), 0);
    assert.equal(section.hidden, true, "Shipped empty/invalid list must keep strip hidden");
  }

  const invalidEntries = [
    null,
    {},
    { title: "Socks", retailer: "Shop" },
    { title: "Socks", retailer: "Shop", url: "http://www.anrdoezrs.net/click-1-2" },
    { title: "Socks", retailer: "Shop", url: "https://example.com/x" },
    { title: "Socks", retailer: "Shop", url: "https://www.anrdoezrs.net/click-YOUR_LINK_ID" },
    { title: "Socks", retailer: "Shop", url: "not a url" },
    { title: "Socks", retailer: "Shop", url: "javascript:alert(1)" },
    { title: "Socks", retailer: "Shop", url: "https://" },
    { title: "Socks", retailer: "Shop", url: "https://localhost/x" },
    { title: "Socks", retailer: "Shop", url: "https://omerta3039.shop/x" },
    { title: "", retailer: "Shop", url: "https://www.anrdoezrs.net/click-1234567-7654321" },
    { title: "Socks", retailer: "  ", url: "https://www.anrdoezrs.net/click-1234567-7654321" },
    { title: "TBD", retailer: "Shop", url: "https://www.anrdoezrs.net/click-1234567-7654321" },
    { title: "Socks", retailer: "Shop", url: "https://www.anrdoezrs.net/click 123" }
  ];
  for (const bad of invalidEntries) {
    assert.equal(api.isValidAffiliateEntry(bad), false, `Invalid entry should be rejected: ${JSON.stringify(bad)}`);
  }
  assert.equal(api.renderCompleteTheFit(invalidEntries), 0, "All-invalid list must render 0 links");
  assert.equal(section.hidden, true, "All-invalid list must keep strip hidden");

  const validEntry = {
    title: "Heavyweight Crew Socks",
    retailer: "Test Retailer",
    url: "https://www.anrdoezrs.net/click-1234567-7654321",
    note: "Pairs with oversized tees"
  };
  assert.equal(api.renderCompleteTheFit([validEntry, invalidEntries[0]]), 1, "Mixed list must render only valid entry");
  assert.equal(section.hidden, false, "Valid entry must reveal #completeTheFitSection");
  const anchorMatches = listEl.innerHTML.match(/<a\s/g) || [];
  assert.equal(anchorMatches.length, 1, "Must render exactly 1 affiliate anchor");
  assert.ok(listEl.innerHTML.includes('target="_blank"'), "Affiliate anchor must use target=_blank");
  assert.ok(listEl.innerHTML.includes('rel="sponsored noopener noreferrer"'), "Affiliate anchor must use sponsored noopener noreferrer");
  assert.ok(listEl.innerHTML.includes(`href="${validEntry.url}"`), "Affiliate anchor must contain validated URL");

  // XSS escaping + promotional note suppression
  api.renderCompleteTheFit([
    {
      title: "<img src=x onerror=1>",
      retailer: "Safe Retailer",
      url: "https://www.anrdoezrs.net/click-1234567-7654321",
      note: "20% off today"
    }
  ]);
  assert.ok(!listEl.innerHTML.includes("<img"), "Title must be HTML-escaped (no raw <img)");
  assert.ok(!listEl.innerHTML.includes("20% off today"), "Promotional note copy must be suppressed");

  // Restore shipped state
  api.renderCompleteTheFit();

  // (f) Static markup & token hygiene checks on index.html
  assert.match(indexHtml, /id="completeTheFitSection"[^>]*\shidden/, "#completeTheFitSection must have hidden attribute in markup");
  assert.ok(indexHtml.includes(".complete-fit[hidden]"), "CSS must include .complete-fit[hidden] override");
  const cssRuleRe = /\.complete-fit[^{]*\{[^}]*\}/g;
  let cssRule;
  let cssCount = 0;
  while ((cssRule = cssRuleRe.exec(indexHtml)) !== null) {
    cssCount++;
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssRule[0]), `Hardcoded hex color found in .complete-fit CSS: ${cssRule[0]}`);
  }
  assert.ok(cssCount > 0, "Expected .complete-fit CSS rules in index.html");

  return `404/offline pages, SW v17, /privacy links (8 files), FTC disclosures, and Complete-the-Fit guard (${invalidEntries.length} rejected) verified`;
}

record("11. Pages 404/Offline Routing, SW v17, FTC Affiliate Disclosure & Complete-the-Fit Guard", verifyRoutingAffiliateCompliance);

function verifyExtensionlessInternalLinks() {
  const allHtmlFiles = [
    "index.html",
    "about.html",
    "privacy.html",
    "review.html",
    "guides/heavyweight-gsm-fit-guide.html",
    "guides/dtf-garment-care-guide.html",
    "404.html",
    "offline.html"
  ];
  const internalHtmlHrefRe = /href="(?!https?:)[^"]*\.html(?:[#?][^"]*)?"/i;
  for (const rel of allHtmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const m = internalHtmlHrefRe.exec(html);
    assert.ok(!m, `${rel} still contains internal .html href: ${m ? m[0] : ""}`);
  }
  const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(!indexHtml.includes("review.html"), "index.html script/markup must not reference review.html");
  assert.ok(indexHtml.includes("/review?sku="), "index.html must link modal review CTA to /review?sku=");
  return `Zero internal .html hrefs across ${allHtmlFiles.length} HTML files and extensionless /review?sku= verified`;
}

record("12. Extensionless Internal Links (GSC Page-with-redirect Hygiene)", verifyExtensionlessInternalLinks);

// ---------------------------------------------------------------------------
// Print Summary & Exit Code
// ---------------------------------------------------------------------------
let failed = 0;
console.log("=== OMERTA 3039 MOBILE CATALOG VERIFICATION SUITE ===");
for (const r of results) {
  if (r.ok) {
    console.log(`[PASS] ${r.name} :: ${r.detail}`);
  } else {
    failed++;
    console.error(`[FAIL] ${r.name}\n${r.detail}`);
  }
}
console.log(`=== RESULT: ${results.length - failed}/${results.length} PASSED ===`);
process.exit(failed === 0 ? 0 : 1);
