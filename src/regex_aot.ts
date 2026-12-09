// Ahead-of-time JavaScript RegExp -> native Go matcher compiler.
//
// Compiles static regex literals into standalone Go functions:
//   func <fnName>(s string, start int, sticky bool, caps []int) (int, int)
// returning (lo, hi) byte offsets of the leftmost match at or after start
// (or (-1, -1) on no match), writing capture group byte offsets into caps
// when caps != nil.
//
// Patterns that use unsupported or potentially exponential constructs (e.g.
// /u or /v unicode sets, /i, repeated compound groups, variable-length
// lookbehind, captures inside lookarounds) return null so TnRegex seamlessly
// falls back to the runtime VM + RE2 engine.

export interface AotRegexResult {
  fnName: string;
  ncaps: number;
  code: string;
  needsStrings: boolean;
  needsUtf8: boolean;
}

type CharSet = {
  ascii: boolean[]; // length 128
  high: boolean; // whether any rune >= 0x80 can match
  highPred: string; // Go bool expr over rune `r` when high === true (e.g. 'true', 'tnJSSpace(r)', '!tnBtLineEnd(r)')
  kind?: 'digit' | 'notDigit' | 'word' | 'notWord' | 'space' | 'notSpace' | 'dot' | 'dotAll' | 'single' | 'negSingle';
  singleByte?: number;
};

type AotNode =
  | { op: 'lit'; text: string }
  | { op: 'charset'; set: CharSet }
  | { op: 'anchor'; kind: '^' | '$' | 'b' | 'B' }
  | { op: 'group'; group: number; child: AotNode }
  | { op: 'cat'; seq: AotNode[] }
  | { op: 'alt'; branches: AotNode[][] }
  | { op: 'rep'; child: AotNode; min: number; max: number; greedy: boolean }
  | { op: 'backref'; group: number }
  | { op: 'look'; behind: boolean; neg: boolean; child: AotNode };

const ASCII_WORD = new Array<boolean>(128).fill(false);
for (let c = 0; c < 128; c++) {
  ASCII_WORD[c] =
    c === 95 || // '_'
    (c >= 48 && c <= 57) || // '0'-'9'
    (c >= 65 && c <= 90) || // 'A'-'Z'
    (c >= 97 && c <= 122); // 'a'-'z'
}

const ASCII_DIGIT = new Array<boolean>(128).fill(false);
for (let c = 48; c <= 57; c++) ASCII_DIGIT[c] = true;

const ASCII_SPACE = new Array<boolean>(128).fill(false);
for (const c of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20]) ASCII_SPACE[c] = true;

function makeDigitSet(neg: boolean): CharSet {
  const ascii = ASCII_DIGIT.map((v) => (neg ? !v : v));
  return { ascii, high: neg, highPred: neg ? 'true' : 'false', kind: neg ? 'notDigit' : 'digit' };
}

function makeWordSet(neg: boolean): CharSet {
  const ascii = ASCII_WORD.map((v) => (neg ? !v : v));
  return { ascii, high: neg, highPred: neg ? 'true' : 'false', kind: neg ? 'notWord' : 'word' };
}

function makeSpaceSet(neg: boolean): CharSet {
  const ascii = ASCII_SPACE.map((v) => (neg ? !v : v));
  return { ascii, high: true, highPred: neg ? '!tnJSSpace(r)' : 'tnJSSpace(r)', kind: neg ? 'notSpace' : 'space' };
}

function makeDotSet(dotAll: boolean): CharSet {
  const ascii = new Array<boolean>(128).fill(true);
  if (!dotAll) {
    ascii[0x0a] = false;
    ascii[0x0d] = false;
  }
  return {
    ascii,
    high: true,
    highPred: dotAll ? 'true' : '!tnBtLineEnd(r)',
    kind: dotAll ? 'dotAll' : 'dot'
  };
}

function makeSingleByteSet(b: number): CharSet {
  const ascii = new Array<boolean>(128).fill(false);
  ascii[b] = true;
  return { ascii, high: false, highPred: 'false', kind: 'single', singleByte: b };
}

function goStringLit(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x5c) out += '\\\\';
    else if (c === 0x22) out += '\\"';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c >= 0x20 && c < 0x7f) out += s[i];
    else out += '\\x' + c.toString(16).padStart(2, '0');
  }
  return out + '"';
}

function goByteLit(b: number): string {
  if (b === 0x5c) return "'\\\\'";
  if (b === 0x27) return "'\\''";
  if (b === 0x0a) return "'\\n'";
  if (b === 0x0d) return "'\\r'";
  if (b === 0x09) return "'\\t'";
  if (b >= 0x20 && b < 0x7f) return `'${String.fromCharCode(b)}'`;
  return `0x${b.toString(16).padStart(2, '0')}`;
}

class RxParser {
  pos = 0;
  ngroups = 0;
  namedGroups = new Map<string, number>();
  ok = true;
  nodes = 0;

  constructor(
    readonly src: string,
    readonly dotAll: boolean
  ) {}

  parse(): AotNode | null {
    const root = this.parseAlt();
    if (!this.ok || this.pos !== this.src.length || !root) return null;
    if (this.nodes > 80) return null;
    return root;
  }

  private parseAlt(): AotNode | null {
    const branches: AotNode[][] = [this.parseSeq()];
    while (this.ok && this.pos < this.src.length && this.src[this.pos] === '|') {
      this.pos++;
      branches.push(this.parseSeq());
    }
    if (!this.ok) return null;
    if (branches.length === 1) return { op: 'cat', seq: branches[0] };
    this.nodes++;
    return { op: 'alt', branches };
  }

  private parseSeq(): AotNode[] {
    const raw: AotNode[] = [];
    while (this.ok && this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === '|' || ch === ')') break;
      const atom = this.parseAtom();
      if (!this.ok || !atom) break;
      const quantified = this.parseQuantifier(atom);
      if (!this.ok || !quantified) break;
      raw.push(quantified);
    }
    // Coalesce adjacent ASCII literals
    const seq: AotNode[] = [];
    for (const n of raw) {
      const prev = seq[seq.length - 1];
      if (n.op === 'lit' && prev && prev.op === 'lit') {
        prev.text += n.text;
      } else {
        seq.push(n);
      }
    }
    return seq;
  }

  private parseAtom(): AotNode | null {
    const ch = this.src[this.pos];
    if (ch === '^') {
      this.pos++;
      this.nodes++;
      return { op: 'anchor', kind: '^' };
    }
    if (ch === '$') {
      this.pos++;
      this.nodes++;
      return { op: 'anchor', kind: '$' };
    }
    if (ch === '.') {
      this.pos++;
      this.nodes++;
      return { op: 'charset', set: makeDotSet(this.dotAll) };
    }
    if (ch === '(') {
      return this.parseGroup();
    }
    if (ch === '[') {
      return this.parseClass();
    }
    if (ch === '\\') {
      return this.parseEscape();
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{' || ch === '}') {
      // Unescaped quantifier or literal brace: bail to VM for exact JS Annex B handling
      this.ok = false;
      return null;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x80) {
      // Non-ASCII literal in pattern: bail to VM
      this.ok = false;
      return null;
    }
    this.pos++;
    this.nodes++;
    return { op: 'lit', text: ch };
  }

  private parseGroup(): AotNode | null {
    this.pos++; // skip '('
    if (this.pos >= this.src.length) {
      this.ok = false;
      return null;
    }
    if (this.src[this.pos] === '?') {
      this.pos++;
      if (this.pos >= this.src.length) {
        this.ok = false;
        return null;
      }
      const next = this.src[this.pos];
      if (next === ':') {
        this.pos++;
        const child = this.parseAlt();
        if (!this.ok || this.src[this.pos] !== ')') {
          this.ok = false;
          return null;
        }
        this.pos++;
        return child;
      }
      if (next === '=' || next === '!') {
        this.pos++;
        const child = this.parseAlt();
        if (!this.ok || this.src[this.pos] !== ')' || !child) {
          this.ok = false;
          return null;
        }
        this.pos++;
        this.nodes++;
        return { op: 'look', behind: false, neg: next === '!', child };
      }
      if (next === '<') {
        this.pos++;
        if (this.pos >= this.src.length) {
          this.ok = false;
          return null;
        }
        const lb = this.src[this.pos];
        if (lb === '=' || lb === '!') {
          this.pos++;
          const child = this.parseAlt();
          if (!this.ok || this.src[this.pos] !== ')' || !child) {
            this.ok = false;
            return null;
          }
          this.pos++;
          this.nodes++;
          return { op: 'look', behind: true, neg: lb === '!', child };
        }
        // Named capture group (?<name>...)
        const end = this.src.indexOf('>', this.pos);
        if (end < 0) {
          this.ok = false;
          return null;
        }
        const gname = this.src.slice(this.pos, end);
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(gname)) {
          this.ok = false;
          return null;
        }
        this.pos = end + 1;
        const group = ++this.ngroups;
        this.namedGroups.set(gname, group);
        const child = this.parseAlt();
        if (!this.ok || this.src[this.pos] !== ')' || !child) {
          this.ok = false;
          return null;
        }
        this.pos++;
        this.nodes++;
        return { op: 'group', group, child };
      }
      // Inline modifiers (?i:...) etc.: bail to VM
      this.ok = false;
      return null;
    }
    const group = ++this.ngroups;
    const child = this.parseAlt();
    if (!this.ok || this.src[this.pos] !== ')' || !child) {
      this.ok = false;
      return null;
    }
    this.pos++;
    this.nodes++;
    return { op: 'group', group, child };
  }

  private parseEscape(): AotNode | null {
    this.pos++; // skip '\'
    if (this.pos >= this.src.length) {
      this.ok = false;
      return null;
    }
    const ch = this.src[this.pos++];
    this.nodes++;
    switch (ch) {
      case 'd':
        return { op: 'charset', set: makeDigitSet(false) };
      case 'D':
        return { op: 'charset', set: makeDigitSet(true) };
      case 'w':
        return { op: 'charset', set: makeWordSet(false) };
      case 'W':
        return { op: 'charset', set: makeWordSet(true) };
      case 's':
        return { op: 'charset', set: makeSpaceSet(false) };
      case 'S':
        return { op: 'charset', set: makeSpaceSet(true) };
      case 'b':
        return { op: 'anchor', kind: 'b' };
      case 'B':
        return { op: 'anchor', kind: 'B' };
      case 'n':
        return { op: 'lit', text: '\n' };
      case 'r':
        return { op: 'lit', text: '\r' };
      case 't':
        return { op: 'lit', text: '\t' };
      case 'f':
        return { op: 'lit', text: '\f' };
      case 'v':
        return { op: 'lit', text: '\v' };
      case '0': {
        if (this.pos < this.src.length && this.src[this.pos] >= '0' && this.src[this.pos] <= '9') {
          this.ok = false;
          return null;
        }
        return { op: 'lit', text: '\0' };
      }
      case 'x': {
        const hex = this.src.slice(this.pos, this.pos + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          this.ok = false;
          return null;
        }
        const v = parseInt(hex, 16);
        if (v >= 0x80) {
          this.ok = false;
          return null;
        }
        this.pos += 2;
        return { op: 'lit', text: String.fromCharCode(v) };
      }
      case 'u': {
        const hex = this.src.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          this.ok = false;
          return null;
        }
        const v = parseInt(hex, 16);
        if (v >= 0x80) {
          this.ok = false;
          return null;
        }
        this.pos += 4;
        return { op: 'lit', text: String.fromCharCode(v) };
      }
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
      case '7':
      case '8':
      case '9': {
        // Multi-digit backref/octal: bail if followed by another digit
        if (this.pos < this.src.length && this.src[this.pos] >= '0' && this.src[this.pos] <= '9') {
          this.ok = false;
          return null;
        }
        const g = ch.charCodeAt(0) - 48;
        return { op: 'backref', group: g };
      }
      case 'k': {
        if (this.src[this.pos] !== '<') {
          this.ok = false;
          return null;
        }
        const end = this.src.indexOf('>', this.pos + 1);
        if (end < 0) {
          this.ok = false;
          return null;
        }
        const gname = this.src.slice(this.pos + 1, end);
        const g = this.namedGroups.get(gname);
        if (g === undefined) {
          this.ok = false;
          return null;
        }
        this.pos = end + 1;
        return { op: 'backref', group: g };
      }
      default: {
        const code = ch.charCodeAt(0);
        // Identity escape of ASCII non-word punctuation (safe & standard)
        if (code < 0x80 && !ASCII_WORD[code]) {
          return { op: 'lit', text: ch };
        }
        this.ok = false;
        return null;
      }
    }
  }

  private parseClassChar(): { byte?: number; cls?: 'd' | 'D' | 'w' | 'W' | 's' | 'S' } | null {
    if (this.pos >= this.src.length) {
      this.ok = false;
      return null;
    }
    const ch = this.src[this.pos++];
    if (ch !== '\\') {
      const code = ch.charCodeAt(0);
      if (code >= 0x80) {
        this.ok = false;
        return null;
      }
      return { byte: code };
    }
    if (this.pos >= this.src.length) {
      this.ok = false;
      return null;
    }
    const esc = this.src[this.pos++];
    switch (esc) {
      case 'd':
      case 'D':
      case 'w':
      case 'W':
      case 's':
      case 'S':
        return { cls: esc };
      case 'n':
        return { byte: 0x0a };
      case 'r':
        return { byte: 0x0d };
      case 't':
        return { byte: 0x09 };
      case 'f':
        return { byte: 0x0c };
      case 'v':
        return { byte: 0x0b };
      case 'b':
        return { byte: 0x08 };
      case '0':
        if (this.pos < this.src.length && this.src[this.pos] >= '0' && this.src[this.pos] <= '9') {
          this.ok = false;
          return null;
        }
        return { byte: 0 };
      case 'x': {
        const hex = this.src.slice(this.pos, this.pos + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          this.ok = false;
          return null;
        }
        const v = parseInt(hex, 16);
        if (v >= 0x80) {
          this.ok = false;
          return null;
        }
        this.pos += 2;
        return { byte: v };
      }
      case 'u': {
        const hex = this.src.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          this.ok = false;
          return null;
        }
        const v = parseInt(hex, 16);
        if (v >= 0x80) {
          this.ok = false;
          return null;
        }
        this.pos += 4;
        return { byte: v };
      }
      default: {
        const code = esc.charCodeAt(0);
        if (code < 0x80 && !ASCII_WORD[code]) {
          return { byte: code };
        }
        this.ok = false;
        return null;
      }
    }
  }

  private parseClass(): AotNode | null {
    this.pos++; // skip '['
    let neg = false;
    if (this.pos < this.src.length && this.src[this.pos] === '^') {
      neg = true;
      this.pos++;
    }
    const ascii = new Array<boolean>(128).fill(false);
    let hasSpace = false;
    let hasNonAsciiHigh = false;
    let empty = true;
    while (this.ok && this.pos < this.src.length && this.src[this.pos] !== ']') {
      empty = false;
      const first = this.parseClassChar();
      if (!first) return null;
      if (first.cls) {
        if (first.cls === 'd') for (let c = 0; c < 128; c++) ascii[c] = ascii[c] || ASCII_DIGIT[c];
        else if (first.cls === 'w') for (let c = 0; c < 128; c++) ascii[c] = ascii[c] || ASCII_WORD[c];
        else if (first.cls === 's') {
          for (let c = 0; c < 128; c++) ascii[c] = ascii[c] || ASCII_SPACE[c];
          hasSpace = true;
        } else {
          // \D, \W, \S inside [...]
          this.ok = false;
          return null;
        }
        continue;
      }
      const b1 = first.byte!;
      if (this.pos + 1 < this.src.length && this.src[this.pos] === '-' && this.src[this.pos + 1] !== ']') {
        this.pos++; // skip '-'
        const second = this.parseClassChar();
        if (!second || second.cls || second.byte! < b1) {
          this.ok = false;
          return null;
        }
        for (let c = b1; c <= second.byte!; c++) ascii[c] = true;
      } else {
        ascii[b1] = true;
      }
    }
    if (!this.ok || this.pos >= this.src.length || this.src[this.pos] !== ']' || empty) {
      this.ok = false;
      return null;
    }
    this.pos++; // skip ']'
    if (hasSpace && neg) {
      // [^\s...] has mixed Unicode high predicate; bail unless purely [^\s]
      let onlySpace = true;
      for (let c = 0; c < 128; c++) {
        if (ascii[c] !== ASCII_SPACE[c]) {
          onlySpace = false;
          break;
        }
      }
      if (!onlySpace) {
        this.ok = false;
        return null;
      }
      this.nodes++;
      return { op: 'charset', set: makeSpaceSet(true) };
    }
    if (hasSpace) {
      // [\s...] with non-negated class: matches tnJSSpace(r) for high runes
      this.nodes++;
      return { op: 'charset', set: { ascii, high: true, highPred: 'tnJSSpace(r)' } };
    }
    if (neg) {
      for (let c = 0; c < 128; c++) ascii[c] = !ascii[c];
      hasNonAsciiHigh = true;
    }
    // Check for special optimized single / negated-single / digit / word kinds
    let trueCount = 0;
    let onlyTrue = -1;
    let falseCount = 0;
    let onlyFalse = -1;
    for (let c = 0; c < 128; c++) {
      if (ascii[c]) {
        trueCount++;
        onlyTrue = c;
      } else {
        falseCount++;
        onlyFalse = c;
      }
    }
    this.nodes++;
    if (!hasNonAsciiHigh && trueCount === 1) {
      return { op: 'lit', text: String.fromCharCode(onlyTrue) };
    }
    if (hasNonAsciiHigh && falseCount === 1) {
      return {
        op: 'charset',
        set: { ascii, high: true, highPred: 'true', kind: 'negSingle', singleByte: onlyFalse }
      };
    }
    return {
      op: 'charset',
      set: { ascii, high: hasNonAsciiHigh, highPred: hasNonAsciiHigh ? 'true' : 'false' }
    };
  }

  private parseQuantifier(atom: AotNode): AotNode | null {
    if (this.pos >= this.src.length) return atom;
    const ch = this.src[this.pos];
    let min = 1;
    let max = 1;
    let hasQ = false;
    if (ch === '*') {
      min = 0;
      max = -1;
      this.pos++;
      hasQ = true;
    } else if (ch === '+') {
      min = 1;
      max = -1;
      this.pos++;
      hasQ = true;
    } else if (ch === '?') {
      min = 0;
      max = 1;
      this.pos++;
      hasQ = true;
    } else if (ch === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(this.src.slice(this.pos));
      if (!m) {
        this.ok = false;
        return null;
      }
      min = parseInt(m[1], 10);
      if (m[2] === undefined) max = min;
      else if (m[2] === '') max = -1;
      else max = parseInt(m[2], 10);
      if (max >= 0 && max < min) {
        this.ok = false;
        return null;
      }
      if (min > 64 || (max > 64 && max !== -1)) {
        this.ok = false;
        return null;
      }
      this.pos += m[0].length;
      hasQ = true;
    }
    if (!hasQ) return atom;
    let greedy = true;
    if (this.pos < this.src.length && this.src[this.pos] === '?') {
      greedy = false;
      this.pos++;
    }
    // Check for chained quantifiers like a++ (invalid in JS)
    if (this.pos < this.src.length && (this.src[this.pos] === '*' || this.src[this.pos] === '+' || this.src[this.pos] === '?')) {
      this.ok = false;
      return null;
    }
    // Anchors or lookarounds with quantifiers: bail to VM
    if (atom.op === 'anchor' || atom.op === 'look') {
      this.ok = false;
      return null;
    }
    if (min === 1 && max === 1) return atom;
    this.nodes++;
    // Optional compound atom (?:...)? or (...)? -> alt.
    // Per ECMAScript RepeatMatcher, an optional iteration that matches empty fails
    // (leaving its captures unset). Only lower to alt when the atom must consume >= 1 byte.
    if (min === 0 && max === 1 && !isSingleAtom(atom)) {
      if (minLenOf(atom) === 0) {
        this.ok = false;
        return null;
      }
      return { op: 'alt', branches: greedy ? [[atom], []] : [[], [atom]] };
    }
    if (!isSingleAtom(atom)) {
      // Compound repeat like (ab)+ or (a+)+: bail to VM (which handles capture reset & RE2 fallback)
      this.ok = false;
      return null;
    }
    const child: AotNode =
      atom.op === 'lit' && atom.text.length === 1
        ? { op: 'charset', set: makeSingleByteSet(atom.text.charCodeAt(0)) }
        : atom;
    return { op: 'rep', child, min, max, greedy };
  }
}

function isSingleAtom(n: AotNode): boolean {
  return n.op === 'charset' || (n.op === 'lit' && n.text.length === 1);
}

function containsCapture(n: AotNode): boolean {
  switch (n.op) {
    case 'group':
      return n.group > 0 || containsCapture(n.child);
    case 'cat':
      return n.seq.some(containsCapture);
    case 'alt':
      return n.branches.some((b) => b.some(containsCapture));
    case 'rep':
    case 'look':
      return containsCapture(n.child);
    default:
      return false;
  }
}

function extractAsciiLit(n: AotNode): string | null {
  if (n.op === 'lit') return n.text;
  if (n.op === 'cat') {
    let out = '';
    for (const item of n.seq) {
      const part = extractAsciiLit(item);
      if (part === null) return null;
      out += part;
    }
    return out;
  }
  if (n.op === 'group' && n.group === 0) return extractAsciiLit(n.child);
  return null;
}

function minLenOf(n: AotNode): number {
  switch (n.op) {
    case 'lit':
      return n.text.length;
    case 'charset':
      return 1;
    case 'anchor':
    case 'look':
    case 'backref':
      return 0;
    case 'group':
      return minLenOf(n.child);
    case 'cat':
      return n.seq.reduce((acc, s) => acc + minLenOf(s), 0);
    case 'alt':
      return Math.min(...n.branches.map((b) => b.reduce((acc, s) => acc + minLenOf(s), 0)));
    case 'rep':
      return n.min * minLenOf(n.child);
  }
}

// Compute first-byte set (length 256) and whether node can match empty.
// groupInfo tracks closed, unconditional, non-nullable groups so backrefs can report exact first bytes.
type GroupInfo = { minLen: number; first: boolean[] | null };

function firstOf(n: AotNode, out: boolean[], groups: Map<number, GroupInfo>): boolean {
  switch (n.op) {
    case 'lit': {
      if (n.text.length === 0) return true;
      out[n.text.charCodeAt(0)] = true;
      return false;
    }
    case 'charset': {
      for (let b = 0; b < 128; b++) if (n.set.ascii[b]) out[b] = true;
      if (n.set.high) for (let b = 128; b < 256; b++) out[b] = true;
      return false;
    }
    case 'anchor':
      return true;
    case 'look':
      return true;
    case 'group':
      return firstOf(n.child, out, groups);
    case 'cat':
      return firstOfSeq(n.seq, out, groups);
    case 'alt': {
      let nullable = false;
      for (const br of n.branches) {
        if (firstOfSeq(br, out, groups)) nullable = true;
      }
      return nullable;
    }
    case 'rep': {
      const childNull = firstOf(n.child, out, groups);
      return childNull || n.min === 0;
    }
    case 'backref': {
      const gi = groups.get(n.group);
      if (gi && gi.minLen > 0 && gi.first) {
        for (let b = 0; b < 256; b++) if (gi.first[b]) out[b] = true;
        return false;
      }
      return true;
    }
  }
}

function firstOfSeq(seq: AotNode[], out: boolean[], groups: Map<number, GroupInfo>): boolean {
  for (const item of seq) {
    if (!firstOf(item, out, groups)) return false;
  }
  return true;
}

// Extract a guaranteed ASCII literal prefix at the start of a sequence (even crossing group/anchor? No, stopping at anchors/backrefs)
function leadingLiteralOf(seq: AotNode[]): { lit: string; skipNodes: number } {
  let lit = '';
  let skipNodes = 0;
  for (const n of seq) {
    if (n.op === 'lit') {
      lit += n.text;
      skipNodes++;
    } else {
      break;
    }
  }
  return { lit, skipNodes };
}

// Check if the pattern is start-anchored (non-multiline ^ at start of every branch)
function isStartAnchored(n: AotNode, multiline: boolean): boolean {
  if (multiline) return false;
  if (n.op === 'anchor') return n.kind === '^';
  if (n.op === 'group') return isStartAnchored(n.child, multiline);
  if (n.op === 'cat') return n.seq.length > 0 && isStartAnchored(n.seq[0], multiline);
  if (n.op === 'alt') return n.branches.every((b) => b.length > 0 && isStartAnchored(b[0], multiline));
  return false;
}

// Check if a sequence is possessive for a greedy single-atom repeat given the remaining tail
function isPossessiveGreedy(set: CharSet, tail: AotNode[], groups: Map<number, GroupInfo>): boolean {
  if (tail.length === 0) return true;
  const first = new Array<boolean>(256).fill(false);
  let nullable = firstOfSeq(tail, first, groups);
  if (nullable) {
    // Check if tail starts with a positive lookahead whose body is non-nullable and disjoint
    if (tail[0].op === 'look' && !tail[0].behind && !tail[0].neg) {
      first.fill(false);
      nullable = firstOf(tail[0].child, first, groups);
      if (nullable) return false;
    } else {
      return false;
    }
  }
  for (let b = 0; b < 128; b++) {
    if (set.ascii[b] && first[b]) return false;
  }
  if (set.high) {
    for (let b = 128; b < 256; b++) {
      if (first[b]) return false;
    }
  }
  return true;
}

// Extract the single required next ASCII byte of `tail` (or -1 if unknown/multiple)
function nextRequiredByte(tail: AotNode[], groups: Map<number, GroupInfo>): number {
  if (tail.length === 0) return -1;
  const first = new Array<boolean>(256).fill(false);
  if (firstOfSeq(tail, first, groups)) return -1;
  let only = -1;
  for (let b = 0; b < 256; b++) {
    if (first[b]) {
      if (b >= 128 || only >= 0) return -1;
      only = b;
    }
  }
  return only;
}

// Extract a guaranteed leading ASCII literal of `tail` (e.g. "</" after ".*?")
function nextRequiredLit(tail: AotNode[]): string {
  let lit = '';
  for (const n of tail) {
    if (n.op === 'lit') {
      lit += n.text;
    } else if (n.op === 'group') {
      // Don't cross into capture groups for consuming, only peek the literal
      const inner = n.child.op === 'cat' ? nextRequiredLit(n.child.seq) : n.child.op === 'lit' ? n.child.text : '';
      lit += inner;
      break;
    } else {
      break;
    }
  }
  return lit;
}

// Validate AST for AOT soundness and gather metadata
function validateAndAnalyze(
  root: AotNode,
  ngroups: number
): { ok: boolean; conditionalGroups: Set<number>; closedGroupInfo: Map<number, GroupInfo>; backtrackCount: number } {
  const conditionalGroups = new Set<number>();
  const closedGroupInfo = new Map<number, GroupInfo>();
  const closedGroups = new Set<number>();
  let ok = true;
  let backtrackCount = 0;

  const walk = (n: AotNode, cond: boolean): void => {
    if (!ok) return;
    switch (n.op) {
      case 'look':
        if (containsCapture(n.child)) {
          ok = false;
          return;
        }
        if (n.behind) {
          const lit = extractAsciiLit(n.child);
          if (lit === null || lit.length === 0) {
            ok = false;
            return;
          }
          return;
        }
        walk(n.child, true);
        return;
      case 'group':
        if (n.group > 0 && cond) conditionalGroups.add(n.group);
        walk(n.child, cond);
        if (n.group > 0) {
          closedGroups.add(n.group);
          if (!cond) {
            const f = new Array<boolean>(256).fill(false);
            const nullable = firstOf(n.child, f, closedGroupInfo);
            closedGroupInfo.set(n.group, { minLen: minLenOf(n.child), first: nullable ? null : f });
          }
        }
        return;
      case 'cat':
        for (const item of n.seq) walk(item, cond);
        return;
      case 'alt':
        backtrackCount += n.branches.length - 1;
        if (backtrackCount > 12) {
          ok = false;
          return;
        }
        for (const br of n.branches) {
          for (const item of br) walk(item, true);
        }
        return;
      case 'rep':
        if (n.min !== n.max) backtrackCount++;
        if (backtrackCount > 16) {
          ok = false;
          return;
        }
        walk(n.child, cond || n.min === 0);
        return;
      case 'backref':
        if (n.group < 1 || n.group > ngroups || !closedGroups.has(n.group)) {
          ok = false;
          return;
        }
        return;
    }
  };
  walk(root, false);
  return { ok, conditionalGroups, closedGroupInfo, backtrackCount };
}

class AotEmitter {
  tables: string[] = [];
  tmpId = 0;
  needsStrings = false;
  needsUtf8 = false;
  inLookahead = false;
  wordEndVar: string | null = null;
  firstWordCaptured = false;

  constructor(
    readonly fnName: string,
    readonly ngroups: number,
    readonly multiline: boolean,
    readonly conditionalGroups: Set<number>,
    readonly closedGroupInfo: Map<number, GroupInfo>
  ) {}

  tmp(prefix: string): string {
    return `${prefix}${++this.tmpId}`;
  }

  // Emit an ASCII byte check expression for byte var `c`
  asciiPred(set: CharSet, cVar: string): string {
    if (set.kind === 'digit') return `(${cVar}-'0' <= 9)`;
    if (set.kind === 'notDigit') return `(${cVar} < '0' || ${cVar} > '9')`;
    if (set.kind === 'word') return `tnRxWord[${cVar}]`;
    if (set.kind === 'notWord') return `!tnRxWord[${cVar}]`;
    if (set.kind === 'space') return `tnRxSpaceASCII[${cVar}]`;
    if (set.kind === 'notSpace') return `!tnRxSpaceASCII[${cVar}]`;
    if (set.kind === 'dot') return `(${cVar} != '\\n' && ${cVar} != '\\r')`;
    if (set.kind === 'dotAll') return `true`;
    if (set.kind === 'single') return `(${cVar} == ${goByteLit(set.singleByte!)})`;
    if (set.kind === 'negSingle') return `(${cVar} != ${goByteLit(set.singleByte!)})`;
    // Check if it's 1 or 2 contiguous ranges
    const ranges: [number, number][] = [];
    for (let b = 0; b < 128; ) {
      if (!set.ascii[b]) {
        b++;
        continue;
      }
      const lo = b;
      while (b < 128 && set.ascii[b]) b++;
      ranges.push([lo, b - 1]);
    }
    if (ranges.length === 0) return 'false';
    if (ranges.length <= 2) {
      return (
        '(' +
        ranges
          .map(([lo, hi]) =>
            lo === hi ? `${cVar} == ${goByteLit(lo)}` : `(${cVar} >= ${goByteLit(lo)} && ${cVar} <= ${goByteLit(hi)})`
          )
          .join(' || ') +
        ')'
      );
    }
    // Emit a [256]bool table (indices 128..255 are false -> zero bounds check, zero < 0x80 check when !set.high)
    const tblName = `${this.fnName}_t${this.tables.length}`;
    const entries: string[] = [];
    for (let b = 0; b < 128; b++) {
      if (set.ascii[b]) entries.push(`${b}: true`);
    }
    this.tables.push(`var ${tblName} = [256]bool{${entries.join(', ')}}`);
    return `${tblName}[${cVar}]`;
  }

  // Emit a [256]bool table for a full 256-entry bitmap (e.g. firstOf)
  byteTable(bits: boolean[]): string {
    const tblName = `${this.fnName}_t${this.tables.length}`;
    const entries: string[] = [];
    for (let b = 0; b < 256; b++) {
      if (bits[b]) entries.push(`${b}: true`);
    }
    this.tables.push(`var ${tblName} = [256]bool{${entries.join(', ')}}`);
    return tblName;
  }

  // Emit inline literal check at `posVar`
  litCheck(text: string, posVar: string): string {
    const n = text.length;
    if (n === 1) return `${posVar} < len(s) && s[${posVar}] == ${goByteLit(text.charCodeAt(0))}`;
    if (n === 2) {
      return `${posVar}+2 <= len(s) && s[${posVar}] == ${goByteLit(text.charCodeAt(0))} && s[${posVar}+1] == ${goByteLit(text.charCodeAt(1))}`;
    }
    if (n === 3) {
      return `${posVar}+3 <= len(s) && s[${posVar}] == ${goByteLit(text.charCodeAt(0))} && s[${posVar}+1] == ${goByteLit(text.charCodeAt(1))} && s[${posVar}+2] == ${goByteLit(text.charCodeAt(2))}`;
    }
    return `${posVar}+${n} <= len(s) && s[${posVar}:${posVar}+${n}] == ${goStringLit(text)}`;
  }

  // Emit code for consuming `seq[idx..]` starting from `posVar`, executing `onMatch(finalPosVar)` on success.
  // Flatten nested cats first so `tail` visibility is complete across groups!
  emitSeq(seq: AotNode[], idx: number, posVar: string, onMatch: (endPos: string) => string): string {
    if (idx >= seq.length) {
      return onMatch(posVar);
    }
    const n = seq[idx];
    const tail = seq.slice(idx + 1);

    switch (n.op) {
      case 'lit': {
        if (idx + 1 >= seq.length && this.inLookahead) {
          return `if ${this.litCheck(n.text, posVar)} {\n${onMatch(posVar)}\n}`;
        }
        const nextPos = this.tmp('p');
        return `if ${this.litCheck(n.text, posVar)} {\n${nextPos} := ${posVar} + ${n.text.length}\n${this.emitSeq(seq, idx + 1, nextPos, onMatch)}\n}`;
      }

      case 'anchor': {
        let cond = '';
        if (n.kind === '^') {
          cond = this.multiline ? `(${posVar} == 0 || tnRxLineEndBefore(s, ${posVar}))` : `${posVar} == 0`;
        } else if (n.kind === '$') {
          cond = this.multiline ? `(${posVar} == len(s) || tnRxLineEndAt(s, ${posVar}))` : `${posVar} == len(s)`;
        } else if (n.kind === 'b') {
          cond = `((${posVar} > 0 && tnRxWord[s[${posVar}-1]]) != (${posVar} < len(s) && tnRxWord[s[${posVar}]]))`;
        } else {
          cond = `((${posVar} > 0 && tnRxWord[s[${posVar}-1]]) == (${posVar} < len(s) && tnRxWord[s[${posVar}]]))`;
        }
        return `if ${cond} {\n${this.emitSeq(seq, idx + 1, posVar, onMatch)}\n}`;
      }

      case 'charset': {
        const tailEmptyLook = idx + 1 >= seq.length && this.inLookahead;
        const nextPos = this.tmp('p');
        if (!n.set.high) {
          const c = this.tmp('c');
          const pred = this.asciiPred(n.set, c);
          if (tailEmptyLook) {
            return `if ${posVar} < len(s) {\n${c} := s[${posVar}]\nif ${pred} {\n${onMatch(posVar)}\n}\n}`;
          }
          return `if ${posVar} < len(s) {\n${c} := s[${posVar}]\nif ${pred} {\n${nextPos} := ${posVar} + 1\n${this.emitSeq(seq, idx + 1, nextPos, onMatch)}\n}\n}`;
        }
        this.needsUtf8 = true;
        const c = this.tmp('c');
        const ok = this.tmp('ok');
        const r = this.tmp('r');
        const w = this.tmp('w');
        const asciiCheck = this.asciiPred(n.set, c);
        const highCheck = n.set.highPred.replace(/\br\b/g, r);
        const highMatch = n.set.highPred === 'true';
        if (tailEmptyLook) {
          if (highMatch) {
            return `if ${posVar} < len(s) {\n${ok} := false\nif ${c} := s[${posVar}]; ${c} < 0x80 {\nif ${asciiCheck} { ${ok} = true }\n} else {\n${ok} = true\n}\nif ${ok} {\n${onMatch(posVar)}\n}\n}`;
          }
          return `if ${posVar} < len(s) {\n${ok} := false\nif ${c} := s[${posVar}]; ${c} < 0x80 {\nif ${asciiCheck} { ${ok} = true }\n} else {\n${r}, _ := utf8.DecodeRuneInString(s[${posVar}:])\nif ${highCheck} { ${ok} = true }\n}\nif ${ok} {\n${onMatch(posVar)}\n}\n}`;
        }
        const decodeBranch = highMatch
          ? `_, ${w} := utf8.DecodeRuneInString(s[${posVar}:])\n${nextPos} = ${posVar} + ${w}; ${ok} = true`
          : `${r}, ${w} := utf8.DecodeRuneInString(s[${posVar}:])\nif ${highCheck} { ${nextPos} = ${posVar} + ${w}; ${ok} = true }`;
        return `if ${posVar} < len(s) {\n${nextPos} := ${posVar}\n${ok} := false\nif ${c} := s[${posVar}]; ${c} < 0x80 {\nif ${asciiCheck} { ${nextPos} = ${posVar} + 1; ${ok} = true }\n} else {\n${decodeBranch}\n}\nif ${ok} {\n${this.emitSeq(seq, idx + 1, nextPos, onMatch)}\n}\n}`;
      }

      case 'group': {
        // Flatten group child into a sequence so repeats inside the group see the tail after the group!
        const innerSeq = n.child.op === 'cat' ? n.child.seq : [n.child];
        if (n.group === 0) {
          return this.emitSeq([...innerSeq, ...tail], 0, posVar, onMatch);
        }
        const g = n.group;
        const openCode = this.conditionalGroups.has(g)
          ? `c${g}s = ${posVar}`
          : `c${g}s = ${posVar}`;
        // Emit innerSeq followed by setting c{g}e and continuing with tail
        const afterGroup = (endPos: string): string => {
          return `c${g}e = ${endPos}\n${this.emitSeq(seq, idx + 1, endPos, onMatch)}`;
        };
        // Special-case: single node inside group that is a greedy repeat -> let it see `tail` for possessiveness!
        if (innerSeq.length === 1 && innerSeq[0].op === 'rep') {
          return `${openCode}\n${this.emitRep(innerSeq[0], tail, posVar, afterGroup)}`;
        }
        return `${openCode}\n${this.emitSeq(innerSeq, 0, posVar, afterGroup)}`;
      }

      case 'cat':
        return this.emitSeq([...n.seq, ...tail], 0, posVar, onMatch);

      case 'alt': {
        // Collect captures potentially written inside each branch (except last) so we restore on backtrack
        const parts: string[] = [];
        for (let bi = 0; bi < n.branches.length; bi++) {
          const br = n.branches[bi];
          const capsInBranch = new Set<number>();
          const findCaps = (x: AotNode) => {
            if (x.op === 'group') {
              if (x.group > 0) capsInBranch.add(x.group);
              findCaps(x.child);
            } else if (x.op === 'cat') x.seq.forEach(findCaps);
            else if (x.op === 'alt') x.branches.forEach((b) => b.forEach(findCaps));
            else if (x.op === 'rep') findCaps(x.child);
          };
          br.forEach(findCaps);
          const saves: string[] = [];
          const restores: string[] = [];
          if (bi < n.branches.length - 1) {
            for (const g of capsInBranch) {
              const sv = this.tmp(`sv${g}_`);
              saves.push(`${sv}s, ${sv}e := c${g}s, c${g}e`);
              restores.push(`c${g}s, c${g}e = ${sv}s, ${sv}e`);
            }
          }
          const body = this.emitSeq([...br, ...tail], 0, posVar, onMatch);
          if (saves.length > 0) {
            parts.push(`{\n${saves.join('\n')}\n${body}\n${restores.join('\n')}\n}`);
          } else {
            parts.push(`{\n${body}\n}`);
          }
        }
        return parts.join('\n');
      }

      case 'backref': {
        const g = n.group;
        const wl = this.tmp('wl');
        if (idx + 1 >= seq.length && this.inLookahead) {
          const cont = onMatch(posVar);
          if (this.conditionalGroups.has(g)) {
            return `if c${g}s < 0 || c${g}e < c${g}s {\n${cont}\n} else if ${wl} := c${g}e - c${g}s; ${wl} == 0 || (${posVar}+${wl} <= len(s) && s[${posVar}] == s[c${g}s] && s[${posVar}:${posVar}+${wl}] == s[c${g}s:c${g}e]) {\n${cont}\n}`;
          }
          return `if ${wl} := c${g}e - c${g}s; ${wl} == 0 || (${posVar}+${wl} <= len(s) && s[${posVar}] == s[c${g}s] && s[${posVar}:${posVar}+${wl}] == s[c${g}s:c${g}e]) {\n${cont}\n}`;
        }
        const nextPos = this.tmp('p');
        const cont = this.emitSeq(seq, idx + 1, nextPos, onMatch);
        if (this.conditionalGroups.has(g)) {
          return `if c${g}s < 0 || c${g}e < c${g}s {\n${nextPos} := ${posVar}\n${cont}\n} else if ${wl} := c${g}e - c${g}s; ${wl} == 0 || (${posVar}+${wl} <= len(s) && s[${posVar}] == s[c${g}s] && s[${posVar}:${posVar}+${wl}] == s[c${g}s:c${g}e]) {\n${nextPos} := ${posVar} + ${wl}\n${cont}\n}`;
        }
        return `if ${wl} := c${g}e - c${g}s; ${wl} == 0 || (${posVar}+${wl} <= len(s) && s[${posVar}] == s[c${g}s] && s[${posVar}:${posVar}+${wl}] == s[c${g}s:c${g}e]) {\n${nextPos} := ${posVar} + ${wl}\n${cont}\n}`;
      }

      case 'look': {
        if (n.behind) {
          const lit = extractAsciiLit(n.child)!;
          const len = lit.length;
          const matchExpr =
            len === 1
              ? `${posVar} >= 1 && s[${posVar}-1] == ${goByteLit(lit.charCodeAt(0))}`
              : `${posVar} >= ${len} && s[${posVar}-${len}:${posVar}] == ${goStringLit(lit)}`;
          const cond = n.neg ? `!(${matchExpr})` : matchExpr;
          return `if ${cond} {\n${this.emitSeq(seq, idx + 1, posVar, onMatch)}\n}`;
        }
        // Lookahead: run body in a labeled block without advancing posVar
        const lOk = this.tmp('lok');
        const lLbl = this.tmp('llbl');
        const prevLook = this.inLookahead;
        this.inLookahead = true;
        const body = this.emitSeq([n.child], 0, posVar, () => `${lOk} = true\nbreak ${lLbl}`);
        this.inLookahead = prevLook;
        const cond = n.neg ? `!${lOk}` : lOk;
        return `${lOk} := false\n${lLbl}:\nfor {\n${body}\nbreak\n}\nif ${cond} {\n${this.emitSeq(seq, idx + 1, posVar, onMatch)}\n}`;
      }

      case 'rep':
        return this.emitRep(n, tail, posVar, (endPos) => this.emitSeq(seq, idx + 1, endPos, onMatch));
    }
  }

  private emitRep(
    n: Extract<AotNode, { op: 'rep' }>,
    tail: AotNode[],
    posVar: string,
    afterRep: (endPos: string) => string
  ): string {
    const set = (n.child as Extract<AotNode, { op: 'charset' }>).set;

    // 1. Fixed exact count (min == max) on ASCII-only charset
    if (n.min === n.max && !set.high) {
      const k = n.min;
      const nextPos = this.tmp('p');
      if (k === 0) return afterRep(posVar);
      if (k <= 4) {
        const checks: string[] = [`${posVar}+${k} <= len(s)`];
        for (let i = 0; i < k; i++) {
          const bExpr = i === 0 ? `s[${posVar}]` : `s[${posVar}+${i}]`;
          checks.push(this.asciiPred(set, bExpr));
        }
        return `if ${checks.join(' && ')} {\n${nextPos} := ${posVar} + ${k}\n_ = ${nextPos}\n${afterRep(nextPos)}\n}`;
      }
      const end = this.tmp('end');
      const cur = this.tmp('q');
      const pred = this.asciiPred(set, `s[${cur}]`);
      return `if ${posVar}+${k} <= len(s) {\n${cur} := ${posVar}\n${end} := ${posVar} + ${k}\nfor ${cur} < ${end} && ${pred} { ${cur}++ }\nif ${cur} == ${end} {\n${nextPos} := ${end}\n_ = ${nextPos}\n${afterRep(nextPos)}\n}\n}`;
    }

    // 2. Greedy repeat
    if (n.greedy) {
      const possessive = isPossessiveGreedy(set, tail, this.closedGroupInfo);

      // 2a. ASCII-only greedy repeat (1 byte per char)
      if (!set.high) {
        const cur = this.tmp('q');
        const lim = this.tmp('lim');
        const pred = this.asciiPred(set, `s[${cur}]`);
        const scanMax =
          n.max < 0
            ? `${cur} := ${posVar}\nfor ${cur} < len(s) && ${pred} { ${cur}++ }`
            : `${cur} := ${posVar}\n${lim} := len(s)\nif ${posVar}+${n.max} < ${lim} { ${lim} = ${posVar} + ${n.max} }\nfor ${cur} < ${lim} && ${pred} { ${cur}++ }`;
        const recordWordEnd =
          !this.firstWordCaptured && this.wordEndVar && set.kind === 'word' && !this.inLookahead
            ? `\n${this.wordEndVar} = ${cur}`
            : '';
        if (recordWordEnd) this.firstWordCaptured = true;

        if (possessive) {
          const minCond = n.min === 0 ? '' : n.min === 1 ? `${cur} > ${posVar}` : `${cur} >= ${posVar}+${n.min}`;
          if (!minCond) {
            return `${scanMax}${recordWordEnd}\n${afterRep(cur)}`;
          }
          return `${scanMax}${recordWordEnd}\nif ${minCond} {\n${afterRep(cur)}\n}`;
        }
        // Backtracking ASCII greedy repeat
        const bt = this.tmp('bt');
        const nextB = nextRequiredByte(tail, this.closedGroupInfo);
        const minBound = n.min === 0 ? posVar : `${posVar}+${n.min}`;
        const body = afterRep(bt);
        const guardedBody =
          nextB >= 0 ? `if ${bt} < len(s) && s[${bt}] == ${goByteLit(nextB)} {\n${body}\n}` : body;
        return `${scanMax}${recordWordEnd}\nfor ${bt} := ${cur}; ${bt} >= ${minBound}; ${bt}-- {\n${guardedBody}\n}`;
      }

      // 2b. Single excluded ASCII byte greedy (e.g. [^\n]+, [^/]+) with IndexByte!
      if (set.kind === 'negSingle' && n.max < 0) {
        this.needsStrings = true;
        const cur = this.tmp('q');
        const idx = this.tmp('idx');
        const bLit = goByteLit(set.singleByte!);
        const scan = `${cur} := ${posVar}\nif ${idx} := strings.IndexByte(s[${posVar}:], ${bLit}); ${idx} >= 0 { ${cur} = ${posVar} + ${idx} } else { ${cur} = len(s) }`;
        if (possessive) {
          if (n.min === 0) return `${scan}\n${afterRep(cur)}`;
          if (n.min === 1) return `${scan}\nif ${cur} > ${posVar} {\n${afterRep(cur)}\n}`;
          this.needsUtf8 = true;
          return `${scan}\nif ${cur}-${posVar} >= ${n.min} && (tnStrIsASCII(s[${posVar}:${cur}]) || utf8.RuneCountInString(s[${posVar}:${cur}]) >= ${n.min}) {\n${afterRep(cur)}\n}`;
        }
        // Backtracking negSingle
        this.needsUtf8 = true;
        const bt = this.tmp('bt');
        const cnt = this.tmp('cnt');
        const rem = this.tmp('rem');
        const nextB = nextRequiredByte(tail, this.closedGroupInfo);
        const body = afterRep(bt);
        const guardedBody =
          nextB >= 0 ? `if ${bt} < len(s) && s[${bt}] == ${goByteLit(nextB)} {\n${body}\n}` : body;
        return `${scan}\n${cnt} := ${cur} - ${posVar}\nif ${cnt} > 0 && !tnStrIsASCII(s[${posVar}:${cur}]) { ${cnt} = utf8.RuneCountInString(s[${posVar}:${cur}]) }\nif ${cnt} >= ${n.min} {\nfor ${bt}, ${rem} := ${cur}, ${cnt}-${n.min}; ; {\n${guardedBody}\nif ${rem} == 0 { break }\n${rem}--\nif s[${bt}-1] < 0x80 { ${bt}-- } else { _, _w := utf8.DecodeLastRuneInString(s[:${bt}]); ${bt} -= _w }\n}\n}`;
      }

      // 2c. High-rune greedy repeat (e.g. \s+, .+, \D+)
      this.needsUtf8 = true;
      const cur = this.tmp('q');
      const cnt = this.tmp('cnt');
      const c = this.tmp('c');
      const r = this.tmp('r');
      const w = this.tmp('w');
      const asciiCheck = this.asciiPred(set, c);
      const highCheck = set.highPred.replace(/\br\b/g, r);
      const highBranch =
        set.highPred === 'true'
          ? `_, ${w} := utf8.DecodeRuneInString(s[${cur}:])\n${cur} += ${w}`
          : `${r}, ${w} := utf8.DecodeRuneInString(s[${cur}:])\nif !(${highCheck}) { break }\n${cur} += ${w}`;
      const maxCond = n.max < 0 ? '' : ` && ${cnt} < ${n.max}`;
      const scan =
        set.kind === 'space'
          ? `${cur}, ${cnt} := ${posVar}, 0\nfor ${cur} < len(s)${maxCond} {\n${c} := s[${cur}]\nif tnRxSpaceASCII[${c}] {\n${cur}++\n} else if ${c} < 0x80 {\nbreak\n} else {\n${highBranch}\n}\n${cnt}++\n}`
          : `${cur}, ${cnt} := ${posVar}, 0\nfor ${cur} < len(s)${maxCond} {\nif ${c} := s[${cur}]; ${c} < 0x80 {\nif !${asciiCheck} { break }\n${cur}++\n} else {\n${highBranch}\n}\n${cnt}++\n}`;
      if (possessive) {
        if (n.min === 0) return `${scan}\n${afterRep(cur)}`;
        return `${scan}\nif ${cnt} >= ${n.min} {\n${afterRep(cur)}\n}`;
      }
      const bt = this.tmp('bt');
      const rem = this.tmp('rem');
      const nextB = nextRequiredByte(tail, this.closedGroupInfo);
      const body = afterRep(bt);
      const guardedBody =
        nextB >= 0 ? `if ${bt} < len(s) && s[${bt}] == ${goByteLit(nextB)} {\n${body}\n}` : body;
      return `${scan}\nif ${cnt} >= ${n.min} {\nfor ${bt}, ${rem} := ${cur}, ${cnt}-${n.min}; ; {\n${guardedBody}\nif ${rem} == 0 { break }\n${rem}--\nif s[${bt}-1] < 0x80 { ${bt}-- } else { _, _w := utf8.DecodeLastRuneInString(s[:${bt}]); ${bt} -= _w }\n}\n}`;
    }

    // 3. Lazy repeat (*?, +?, {m,n}?)
    // Fast SIMD path for .*? / .+? before a known ASCII literal (e.g. `.*?<\/`)
    const nextLit = nextRequiredLit(tail);
    if (n.max < 0 && nextLit.length > 0 && (set.kind === 'dot' || set.kind === 'dotAll')) {
      this.needsStrings = true;
      const lp = this.tmp('lp');
      const j = this.tmp('j');
      const idxCall =
        nextLit.length === 1
          ? `strings.IndexByte(s[${lp}:], ${goByteLit(nextLit.charCodeAt(0))})`
          : `strings.Index(s[${lp}:], ${goStringLit(nextLit)})`;
      const minAdvance = this.emitMinConsume(set, n.min, posVar, lp);
      const lineCheck =
        set.kind === 'dot' ? `if tnRxHasLineEnd(s[${lp}:${lp}+${j}]) { break }\n` : '';
      const stopAfterTry =
        set.kind === 'dot' && (nextLit.charCodeAt(0) === 0x0a || nextLit.charCodeAt(0) === 0x0d)
          ? 'break'
          : `${lp} = ${lp} + ${j} + 1`;
      const candPos = this.tmp('cp');
      const loopCode = `for {\n${j} := ${idxCall}\nif ${j} < 0 { break }\n${lineCheck}${candPos} := ${lp} + ${j}\n${afterRep(candPos)}\n${stopAfterTry}\n}`;
      if (n.min === 0) {
        return `${lp} := ${posVar}\n${loopCode}`;
      }
      return `${minAdvance.prefix}{\n${loopCode}\n}`;
    }

    // General lazy repeat
    const lp = this.tmp('lp');
    const rem = this.tmp('rem');
    const c = this.tmp('c');
    const r = this.tmp('r');
    const w = this.tmp('w');
    const stepOne = !set.high
      ? `if ${lp} >= len(s) || !${this.asciiPred(set, `s[${lp}]`)} { break }\n${lp}++`
      : (() => {
          this.needsUtf8 = true;
          const asciiCheck = this.asciiPred(set, c);
          const highCheck = set.highPred.replace(/\br\b/g, r);
          const highBranch =
            set.highPred === 'true'
              ? `_, ${w} := utf8.DecodeRuneInString(s[${lp}:])\n${lp} += ${w}`
              : `${r}, ${w} := utf8.DecodeRuneInString(s[${lp}:])\nif !(${highCheck}) { break }\n${lp} += ${w}`;
          return `if ${lp} >= len(s) { break }\nif ${c} := s[${lp}]; ${c} < 0x80 {\nif !${asciiCheck} { break }\n${lp}++\n} else {\n${highBranch}\n}`;
        })();
    const maxLoop =
      n.max < 0
        ? `for {\n${afterRep(lp)}\n${stepOne}\n}`
        : `for ${rem} := ${n.max - n.min}; ; ${rem}-- {\n${afterRep(lp)}\nif ${rem} == 0 { break }\n${stepOne}\n}`;
    if (n.min === 0) {
      return `${lp} := ${posVar}\n${maxLoop}`;
    }
    const minAdv = this.emitMinConsume(set, n.min, posVar, lp);
    return `${minAdv.prefix}{\n${maxLoop}\n}`;
  }

  private emitMinConsume(set: CharSet, minCount: number, posVar: string, outVar: string): { prefix: string } {
    if (!set.high) {
      const lim = this.tmp('ml');
      const pred = this.asciiPred(set, `s[${outVar}]`);
      return {
        prefix: `${outVar} := ${posVar}\nif ${posVar}+${minCount} <= len(s) {\n${lim} := ${posVar} + ${minCount}\nfor ${outVar} < ${lim} && ${pred} { ${outVar}++ }\n}\nif ${outVar} == ${posVar}+${minCount} `
      };
    }
    this.needsUtf8 = true;
    const cnt = this.tmp('mc');
    const c = this.tmp('c');
    const r = this.tmp('r');
    const w = this.tmp('w');
    const asciiCheck = this.asciiPred(set, c);
    const highCheck = set.highPred.replace(/\br\b/g, r);
    const highBranch =
      set.highPred === 'true'
        ? `_, ${w} := utf8.DecodeRuneInString(s[${outVar}:])\n${outVar} += ${w}`
        : `${r}, ${w} := utf8.DecodeRuneInString(s[${outVar}:])\nif !(${highCheck}) { break }\n${outVar} += ${w}`;
    return {
      prefix: `${outVar}, ${cnt} := ${posVar}, 0\nfor ${cnt} < ${minCount} && ${outVar} < len(s) {\nif ${c} := s[${outVar}]; ${c} < 0x80 {\nif !${asciiCheck} { break }\n${outVar}++\n} else {\n${highBranch}\n}\n${cnt}++\n}\nif ${cnt} == ${minCount} `
    };
  }
}

export function compileRegexAOT(pattern: string, flags: string, fnName: string): AotRegexResult | null {
  // Bail on flags we don't AOT-compile (u, v, i, d)
  if (flags.includes('u') || flags.includes('v') || flags.includes('i') || flags.includes('d')) {
    return null;
  }
  const dotAll = flags.includes('s');
  const multiline = flags.includes('m');
  const parser = new RxParser(pattern, dotAll);
  const root = parser.parse();
  if (!root) return null;

  const analysis = validateAndAnalyze(root, parser.ngroups);
  if (!analysis.ok) return null;

  const ncaps = (parser.ngroups + 1) * 2;
  const topSeq: AotNode[] = root.op === 'cat' ? root.seq : [root];

  // Fast path 1: pure ASCII literal with 0 capture groups
  if (parser.ngroups === 0 && topSeq.length === 1 && topSeq[0].op === 'lit') {
    const lit = topSeq[0].text;
    if (lit.length === 0) {
      return {
        fnName,
        ncaps: 2,
        needsStrings: false,
        needsUtf8: false,
        code: `func ${fnName}(s string, start int, sticky bool, caps []int) (int, int) {\n\tif start > len(s) { return -1, -1 }\n\treturn start, start\n}`
      };
    }
    const idxCall =
      lit.length === 1
        ? `strings.IndexByte(s[start:], ${goByteLit(lit.charCodeAt(0))})`
        : `strings.Index(s[start:], ${goStringLit(lit)})`;
    const stickyCheck =
      lit.length === 1
        ? `start < len(s) && s[start] == ${goByteLit(lit.charCodeAt(0))}`
        : `start+${lit.length} <= len(s) && s[start:start+${lit.length}] == ${goStringLit(lit)}`;
    return {
      fnName,
      ncaps: 2,
      needsStrings: true,
      needsUtf8: false,
      code: `func ${fnName}(s string, start int, sticky bool, caps []int) (int, int) {\n\tif sticky {\n\t\tif ${stickyCheck} { return start, start + ${lit.length} }\n\t\treturn -1, -1\n\t}\n\tif start > len(s) { return -1, -1 }\n\tif i := ${idxCall}; i >= 0 { return start + i, start + i + ${lit.length} }\n\treturn -1, -1\n}`
    };
  }

  const emitter = new AotEmitter(fnName, parser.ngroups, multiline, analysis.conditionalGroups, analysis.closedGroupInfo);

  // Fast path 2: simple ASCII token `[firstSet][tailSet]*` or `[firstSet]+` with 0 capture groups
  if (parser.ngroups === 0) {
    let firstSet: CharSet | null = null;
    let tailSet: CharSet | null = null;
    if (
      topSeq.length === 2 &&
      topSeq[0].op === 'charset' &&
      !topSeq[0].set.high &&
      topSeq[1].op === 'rep' &&
      topSeq[1].greedy &&
      topSeq[1].min === 0 &&
      topSeq[1].max < 0 &&
      topSeq[1].child.op === 'charset' &&
      !topSeq[1].child.set.high
    ) {
      firstSet = topSeq[0].set;
      tailSet = topSeq[1].child.set;
    } else if (
      topSeq.length === 1 &&
      topSeq[0].op === 'rep' &&
      topSeq[0].greedy &&
      topSeq[0].min === 1 &&
      topSeq[0].max < 0 &&
      topSeq[0].child.op === 'charset' &&
      !topSeq[0].child.set.high
    ) {
      firstSet = topSeq[0].child.set;
      tailSet = topSeq[0].child.set;
    }
    if (firstSet && tailSet) {
      const fPred = emitter.asciiPred(firstSet, 's[pos]');
      const tPred = emitter.asciiPred(tailSet, 's[hi]');
      const code = [
        ...emitter.tables,
        `func ${fnName}(s string, start int, sticky bool, caps []int) (int, int) {`,
        `\tpos := start`,
        `\tif sticky {`,
        `\t\tif pos >= len(s) || !${fPred} { return -1, -1 }`,
        `\t} else {`,
        `\t\tfor pos < len(s) && !${fPred} { pos++ }`,
        `\t\tif pos >= len(s) { return -1, -1 }`,
        `\t}`,
        `\thi := pos + 1`,
        `\tfor hi < len(s) && ${tPred} { hi++ }`,
        `\treturn pos, hi`,
        `}`
      ].join('\n');
      return { fnName, ncaps: 2, code, needsStrings: false, needsUtf8: false };
    }
  }

  const minLen = minLenOf(root);
  const anchored = isStartAnchored(root, multiline);

  // Build capture variable declarations & match return snippet
  const capDecls: string[] = [];
  const capResets: string[] = [];
  const capWrites: string[] = [];
  for (let g = 1; g <= parser.ngroups; g++) {
    capDecls.push(`var c${g}s, c${g}e int`);
    if (analysis.conditionalGroups.has(g)) {
      capResets.push(`c${g}s, c${g}e = -1, -1`);
    }
    capWrites.push(`caps[${2 * g}], caps[${2 * g + 1}] = c${g}s, c${g}e`);
  }
  const unusedCapSilencer =
    parser.ngroups > 0
      ? `_, _ = c1s, c1e\n` +
        Array.from({ length: parser.ngroups - 1 }, (_, i) => `_, _ = c${i + 2}s, c${i + 2}e`).join('\n')
      : '';

  const onMatchFor = (loExpr: string) => (endPos: string): string => {
    if (parser.ngroups === 0) {
      return `return ${loExpr}, ${endPos}`;
    }
    return `if caps != nil {\n${capWrites.join('\n')}\n}\nreturn ${loExpr}, ${endPos}`;
  };

  // Case A: Start-anchored (^..., non-multiline) — no outer search loop at all!
  if (anchored) {
    // Strip leading `^` anchor if top-level cat starts with it
    const bodySeq = topSeq.length > 0 && topSeq[0].op === 'anchor' && topSeq[0].kind === '^' ? topSeq.slice(1) : topSeq;
    const body = emitter.emitSeq(bodySeq, 0, 'pos', onMatchFor('0'));
    const headerDecls = [
      ...capDecls,
      ...(capResets.length > 0 ? capResets : []),
      ...(unusedCapSilencer ? [unusedCapSilencer] : [])
    ].join('\n\t');
    const code = [
      ...emitter.tables,
      `func ${fnName}(s string, start int, sticky bool, caps []int) (int, int) {`,
      `\tif start != 0 || len(s) < ${minLen} { return -1, -1 }`,
      `\tpos := 0`,
      headerDecls ? `\t${headerDecls}` : '',
      `\t${body}`,
      `\treturn -1, -1`,
      `}`
    ]
      .filter(Boolean)
      .join('\n');
    return { fnName, ncaps, code, needsStrings: emitter.needsStrings, needsUtf8: emitter.needsUtf8 };
  }

  // Detect outer-loop search strategy:
  // 1. Leading ASCII literal prefix
  const leadLit = leadingLiteralOf(topSeq);
  // 2. Leading positive ASCII literal lookbehind (?<=lit)
  let behindLit = '';
  if (leadLit.lit === '' && topSeq.length > 0 && topSeq[0].op === 'look' && topSeq[0].behind && !topSeq[0].neg) {
    const bl = extractAsciiLit(topSeq[0].child);
    if (bl && bl.length > 0) behindLit = bl;
  }
  // 3. Leading \b before a word-only first set
  let wordStart = false;
  let wordSkipFast = false;
  const firstBits = new Array<boolean>(256).fill(false);
  const rootNullable = firstOf(root, firstBits, new Map());
  if (leadLit.lit === '' && behindLit === '' && topSeq.length > 1 && topSeq[0].op === 'anchor' && topSeq[0].kind === 'b' && !rootNullable) {
    let allWord = true;
    for (let b = 0; b < 256; b++) {
      if (firstBits[b] && (b >= 128 || !ASCII_WORD[b])) {
        allWord = false;
        break;
      }
    }
    if (allWord) {
      wordStart = true;
      // Check if next node is (\w+) or \w+ so we can advance pos = wEnd on failure!
      const n1 = topSeq[1];
      const inner1 = n1.op === 'group' ? n1.child : n1;
      const rep1 = inner1.op === 'cat' && inner1.seq.length === 1 ? inner1.seq[0] : inner1;
      if (
        rep1.op === 'rep' &&
        rep1.greedy &&
        rep1.min >= 1 &&
        rep1.max < 0 &&
        rep1.child.op === 'charset' &&
        rep1.child.set.kind === 'word'
      ) {
        wordSkipFast = true;
        emitter.wordEndVar = 'wEnd';
      }
    }
  }

  let bodySeq = topSeq;
  let startPosVar = 'pos';
  let scanInit = '';
  let scanSeek = '';
  let scanAdvance = '';

  if (leadLit.lit.length > 0) {
    emitter.needsStrings = true;
    const lit = leadLit.lit;
    const idxCall =
      lit.length === 1
        ? `strings.IndexByte(s[pos:], ${goByteLit(lit.charCodeAt(0))})`
        : `strings.Index(s[pos:], ${goStringLit(lit)})`;
    const stickyCheck = emitter.litCheck(lit, 'pos');
    scanSeek = `if sticky {\n\tif !(${stickyCheck}) { return -1, -1 }\n} else {\n\tif pos+${minLen} > len(s) { return -1, -1 }\n\tidx := ${idxCall}\n\tif idx < 0 { return -1, -1 }\n\tpos += idx\n\tif pos+${minLen} > len(s) { return -1, -1 }\n}\nlo := pos\np0 := pos + ${lit.length}`;
    bodySeq = topSeq.slice(leadLit.skipNodes);
    startPosVar = 'p0';
    scanAdvance = `if sticky { return -1, -1 }\npos++`;
  } else if (behindLit.length > 0) {
    emitter.needsStrings = true;
    const blen = behindLit.length;
    const idxCall =
      blen === 1
        ? `strings.IndexByte(s[from:], ${goByteLit(behindLit.charCodeAt(0))})`
        : `strings.Index(s[from:], ${goStringLit(behindLit)})`;
    const stickyCheck =
      blen === 1
        ? `pos >= 1 && s[pos-1] == ${goByteLit(behindLit.charCodeAt(0))}`
        : `pos >= ${blen} && s[pos-${blen}:pos] == ${goStringLit(behindLit)}`;
    scanSeek = `if sticky {\n\tif !(${stickyCheck}) { return -1, -1 }\n} else {\n\tfrom := pos - ${blen}\n\tif from < 0 { from = 0 }\n\tif from+${blen}+${minLen} > len(s) { return -1, -1 }\n\tidx := ${idxCall}\n\tif idx < 0 { return -1, -1 }\n\tpos = from + idx + ${blen}\n\tif pos+${minLen} > len(s) { return -1, -1 }\n}\nlo := pos`;
    bodySeq = topSeq.slice(1); // skip leading (?<=lit)
    startPosVar = 'pos';
    emitter.needsUtf8 = true;
    scanAdvance = `if sticky || pos >= len(s) { return -1, -1 }\nif s[pos] < 0x80 { pos++ } else { _, _w := utf8.DecodeRuneInString(s[pos:]); pos += _w }`;
  } else if (wordStart) {
    // Check if firstBits is identical to all ASCII word bytes
    let exactAllWord = true;
    for (let b = 0; b < 128; b++) {
      if (firstBits[b] !== ASCII_WORD[b]) {
        exactAllWord = false;
        break;
      }
    }
    const firstCheck = exactAllWord ? 'tnRxWord[s[pos]]' : `${emitter.byteTable(firstBits)}[s[pos]]`;
    scanInit = `if !sticky && pos > 0 && tnRxWord[s[pos-1]] {\n\tfor pos < len(s) && tnRxWord[s[pos]] { pos++ }\n}`;
    scanSeek = exactAllWord
      ? `if sticky {\n\tif pos >= len(s) || !tnRxWord[s[pos]] || (pos > 0 && tnRxWord[s[pos-1]]) { return -1, -1 }\n} else {\n\tfor pos < len(s) && !tnRxWord[s[pos]] { pos++ }\n\tif pos+${minLen} > len(s) { return -1, -1 }\n}\nlo := pos`
      : `if sticky {\n\tif pos >= len(s) || !${firstCheck} || (pos > 0 && tnRxWord[s[pos-1]]) { return -1, -1 }\n} else {\n\tfor {\n\t\tfor pos < len(s) && !tnRxWord[s[pos]] { pos++ }\n\t\tif pos+${minLen} > len(s) { return -1, -1 }\n\t\tif ${firstCheck} { break }\n\t\tfor pos < len(s) && tnRxWord[s[pos]] { pos++ }\n\t}\n}\nlo := pos`;
    bodySeq = topSeq.slice(1); // skip leading \b
    startPosVar = 'pos';
    if (wordSkipFast) {
      scanSeek += `\nwEnd := pos + 1`;
      scanAdvance = `if sticky { return -1, -1 }\npos = wEnd`;
    } else {
      scanAdvance = `if sticky { return -1, -1 }\nfor pos < len(s) && tnRxWord[s[pos]] { pos++ }`;
    }
  } else if (!rootNullable) {
    // General first-byte bitmap scan
    const tbl = emitter.byteTable(firstBits);
    scanSeek = `if sticky {\n\tif pos+${minLen} > len(s) || pos >= len(s) || !${tbl}[s[pos]] { return -1, -1 }\n} else {\n\tfor pos < len(s) && !${tbl}[s[pos]] { pos++ }\n\tif pos+${minLen} > len(s) { return -1, -1 }\n}\nlo := pos`;
    emitter.needsUtf8 = true;
    scanAdvance = `if sticky || pos >= len(s) { return -1, -1 }\nif s[pos] < 0x80 { pos++ } else { _, _w := utf8.DecodeRuneInString(s[pos:]); pos += _w }`;
  } else {
    scanSeek = `if pos+${minLen} > len(s) { return -1, -1 }\nlo := pos`;
    emitter.needsUtf8 = true;
    scanAdvance = `if sticky || pos >= len(s) { return -1, -1 }\nif s[pos] < 0x80 { pos++ } else { _, _w := utf8.DecodeRuneInString(s[pos:]); pos += _w }`;
  }

  const body = emitter.emitSeq(bodySeq, 0, startPosVar, onMatchFor('lo'));
  const loopDecls = [
    ...capDecls,
    ...(unusedCapSilencer ? [unusedCapSilencer] : [])
  ].join('\n\t');
  const loopReset = capResets.length > 0 ? capResets.join('\n\t\t') : '';

  const code = [
    ...emitter.tables,
    `func ${fnName}(s string, start int, sticky bool, caps []int) (int, int) {`,
    `\tif start > len(s) { return -1, -1 }`,
    `\tpos := start`,
    loopDecls ? `\t${loopDecls}` : '',
    scanInit ? `\t${scanInit}` : '',
    `\tfor {`,
    `\t\t${scanSeek}`,
    loopReset ? `\t\t${loopReset}` : '',
    `\t\t${body}`,
    `\t\t${scanAdvance}`,
    `\t}`,
    `}`
  ]
    .filter(Boolean)
    .join('\n');

  return { fnName, ncaps, code, needsStrings: emitter.needsStrings, needsUtf8: emitter.needsUtf8 };
}
