// Tests general compiler-pattern optimizations: compact typed-slot TnMap,
// int32/float64 switch lowering, specialized strict-equality/truthy/undefined ICs,
// pre-shaped constructor prologues, dense integer lookup tables, and phantom-brand unions.

enum Kind {
  Unknown = 0,
  Ident = 80,
  NumLit = 9,
  Call = 213,
  Binary = 226,
  Neg = -5,
}

enum Flags {
  None = 0,
  Ambient = 1 << 0,
  Export = 1 << 1,
  Async = 1 << 2,
  Const = 1 << 3,
}

enum InternalSym {
  Call = '__call',
  New = '__new',
}

type BrandedStr =
  | (string & { __escaped: void })
  | (void & { __escaped: void })
  | InternalSym;

// 1. Pre-shaped constructor prologue (7 numeric + 3 undefined slots, plus non-empty fallback)
function MakeNode(this: any, kind: Kind, pos: number, end: number): void {
  this.pos = pos;
  this.end = end;
  this.kind = kind;
  this.id = 0;
  this.flags = Flags.None;
  this.modifierFlags = 0;
  this.transformFlags = 0;
  this.parent = undefined;
  this.original = undefined;
  this.emitNode = undefined;
}

function MakeSym(this: any, flags: number, name: BrandedStr): void {
  this.flags = flags;
  this.escapedName = name;
  this.declarations = undefined;
  this.valueDeclaration = undefined;
  this.id = 0;
  this.parent = undefined;
}

function MakeOverride(this: any, v: number): any {
  this.a = v;
  this.b = v + 1;
  return { custom: v * 10 };
}

const NodeCtor: new (kind: Kind, pos: number, end: number) => any = MakeNode as any;
const SymCtor: new (flags: number, name: BrandedStr) => any = MakeSym as any;
const OverrideCtor: new (v: number) => any = MakeOverride as any;

const n1 = new NodeCtor(Kind.Ident, 10, 20);
const n2 = new NodeCtor(Kind.Call, 30, 50);
n2.flags |= Flags.Export | Flags.Async;
n2.flags &= ~Flags.Export;
n2.id++;
++n2.id;
n2.parent = n1;
n2.extra ??= 'added';

// Fallback path: call constructor on non-empty existing object
const preExisting: any = { tag: 'pre' };
MakeNode.call(preExisting, Kind.NumLit, 1, 2);

const s1 = new SymCtor(Flags.Const, 'myVar' as BrandedStr);
const s2 = new SymCtor(Flags.Ambient, InternalSym.Call);
const ov = new OverrideCtor(7);

console.log('ctor-node:', n1.kind, n1.pos, n1.end, n1.parent === undefined, n2.flags, n2.id, n2.parent === n1, n2.extra);
console.log('ctor-fallback:', preExisting.tag, preExisting.kind, preExisting.pos, preExisting.end);
console.log('ctor-sym:', s1.flags, s1.escapedName, s1.declarations === undefined, s2.escapedName === InternalSym.Call);
console.log('ctor-override:', ov.custom);

// 2. Numeric-only, >7 numeric spill, generalization, and accessors on TnMap
const bigNum: any = { n0: 0, n1: 1, n2: 2, n3: 3, n4: 4, n5: 5, n6: 6, n7: 7, n8: 8 };
console.log('spill:', bigNum.n0 + bigNum.n7 + bigNum.n8, JSON.stringify(bigNum));

const gen: any = { x: 10, y: 20 };
gen.x = 'now-str';
const genAfterStr = gen.x;
const genEqNum = gen.x === 10;
const genEqStr = gen.x === 'now-str';
gen.x = 42;
const genAfterNum = gen.x;
const genEq42 = gen.x === 42;
console.log('generalize:', genAfterStr, genEqNum, genEqStr, genAfterNum, genEq42);

const accObj: any = { a: 1 };
let accVal = 100;
Object.defineProperty(accObj, 'b', {
  get() { return accVal; },
  set(v: number) { accVal = v * 2; },
  enumerable: true,
});
accObj.b = 25;
console.log('accessor:', accObj.a, accObj.b);

// 3. Int32 & float64 switch lowering edge cases
function classifyKind(x: any): string {
  switch (x.kind) {
    case Kind.Unknown:
      return 'zero';
    case Kind.Neg:
      return 'neg';
    case Kind.Ident:
    case Kind.NumLit:
      return 'leaf';
    case Kind.Call:
      return 'call';
    default:
      return 'other';
  }
}

function classifyNum(v: number): string {
  switch (v) {
    case 0:
      return 'zero';
    case 1:
      return 'one';
    case -5:
      return 'neg5';
    default:
      return 'default';
  }
}

function classifyFrac(o: any): string {
  switch (o.v) {
    case 1.5:
      return 'one-half';
    case 2.5:
      return 'two-half';
    default:
      return 'other';
  }
}

console.log(
  'switch-dyn:',
  classifyKind({ kind: 0 }),
  classifyKind({ kind: -0 }),
  classifyKind({ kind: -5 }),
  classifyKind({ kind: Kind.Ident }),
  classifyKind({ kind: Kind.NumLit }),
  classifyKind({ kind: 1.5 }),
  classifyKind({ kind: NaN }),
  classifyKind({ kind: '80' }),
  classifyKind({ kind: -2147483648 }),
  classifyKind({})
);
console.log(
  'switch-num:',
  classifyNum(0),
  classifyNum(-0),
  classifyNum(1),
  classifyNum(-5),
  classifyNum(1.5),
  classifyNum(NaN),
  classifyNum(-2147483648),
  classifyNum(1e20)
);
console.log('switch-frac:', classifyFrac({ v: 1.5 }), classifyFrac({ v: 2.5 }), classifyFrac({ v: '1.5' }), classifyFrac({ v: NaN }));

// 4. Strict equality, undefined/null, typeof, truthiness ICs
const probe: any = { k: Kind.Ident, s: 'hello', z: 0, empty: '', n: null, b: true, f: false, nan: NaN };
const nanVal: number = NaN;
console.log(
  'eq-ic:',
  probe.k === Kind.Ident,
  Kind.Ident === probe.k,
  probe.k !== Kind.Call,
  probe.nan === nanVal,
  probe.nan !== nanVal,
  probe.s === 'hello',
  'hello' === probe.s,
  probe.b === true,
  probe.f === false,
  probe.missing === undefined,
  probe.n === undefined,
  probe.n === null,
  probe.n == null,
  probe.missing == null
);
console.log(
  'typeof-truthy:',
  typeof probe.k === 'number',
  typeof probe.s === 'string',
  typeof probe === 'number',
  typeof probe === 'string',
  Boolean(probe.k),
  Boolean(probe.z),
  Boolean(probe.nan),
  Boolean(probe.s),
  Boolean(probe.empty),
  Boolean(probe.missing),
  !probe.z,
  !probe.k
);

// 5. Dense integer-keyed read-only const lookup table
function handleIdent(node: any, tag: string): string { return `ident:${node.pos}:${tag}`; }
const dispatchTable: Record<number, (node: any, tag: string) => string> = {
  [Kind.Ident]: handleIdent,
  [Kind.NumLit]: function (node: any, tag: string): string { return `num:${node.pos}:${tag}`; },
  [Kind.Call]: function (node: any, tag: string): string { return `call:${node.pos}:${tag}`; },
  [Kind.Binary]: function (node: any, tag: string): string { return `bin:${node.pos}:${tag}`; },
};

function runDispatch(node: any, tag: string): string {
  const fn = (dispatchTable as Record<number, ((node: any, tag: string) => string) | undefined>)[node.kind as number];
  return fn === undefined ? 'none' : fn(node, tag);
}

console.log(
  'dense-table:',
  runDispatch(n1, 'a'),
  runDispatch(n2, 'b'),
  runDispatch({ kind: Kind.Binary, pos: 99 }, 'c'),
  runDispatch({ kind: Kind.Unknown, pos: 0 }, 'd'),
  runDispatch({ kind: -1, pos: 0 }, 'e'),
  runDispatch({ kind: 1.5, pos: 0 }, 'f'),
  runDispatch({ kind: NaN, pos: 0 }, 'g'),
  runDispatch({ kind: 9999, pos: 0 }, 'h'),
  runDispatch({}, 'i')
);

// 6. Phantom-brand union map (Map<BrandedStr, number>)
const symMap = new Map<BrandedStr, number>();
symMap.set('alpha' as BrandedStr, 1);
symMap.set(InternalSym.Call, 2);
symMap.set(InternalSym.New, 3);
symMap.set('' as BrandedStr, 4);
console.log(
  'brand-map:',
  symMap.size,
  symMap.get('alpha' as BrandedStr),
  symMap.get(InternalSym.Call),
  symMap.has(InternalSym.New),
  symMap.get('' as BrandedStr),
  symMap.delete(InternalSym.New),
  symMap.has(InternalSym.New)
);

// 7. Constructor-root prefix IC: missing prop on root vs present on child, and generalization invalidation
function readOptExtra(o: any): any {
  return o.optExtra;
}
function readNodeKind(o: any): any {
  return o.kind;
}
const rootNode = new NodeCtor(Kind.Ident, 1, 2);
const childA = new NodeCtor(Kind.Call, 3, 4);
childA.optExtra = 'present-A';
const childB = new NodeCtor(Kind.Binary, 5, 6);
childB.otherField = 99;
childB.optExtra = 'present-B';
const genChild = new NodeCtor(Kind.NumLit, 7, 8);
genChild.otherField = 1;
genChild.kind = 'generalized';

// Prime missing-prop IC on rootNode first, then read on childA/childB that DO have optExtra
console.log(
  'ctor-root-missing:',
  readOptExtra(rootNode) === undefined,
  readOptExtra(childA),
  readOptExtra(childB),
  readOptExtra(genChild) === undefined
);
// Prime ctorRoot kind IC on rootNode/childA/childB, then verify generalized child does NOT read stale num slot
console.log(
  'ctor-root-gen:',
  readNodeKind(rootNode),
  readNodeKind(childA),
  readNodeKind(childB),
  readNodeKind(genChild),
  Boolean(n2.flags & Flags.Async),
  Boolean(n2.flags & (Flags.Export | Flags.Ambient)),
  Boolean(n2.flags & ~Flags.Async)
);

// 8. UTF-16 surrogate pair decoding in String.fromCharCode (multi-arg, spread, apply)
const hi = 0xD83D;
const lo = 0xDE00;
const pairCodes = [hi, lo];
const emojiArgs = String.fromCharCode(hi, lo);
const emojiSpread = String.fromCharCode(...pairCodes);
const emojiApply = String.fromCharCode.apply(null, pairCodes);
console.log(
  'utf16-surrogates:',
  emojiArgs === '\u{1F600}',
  emojiSpread === '\u{1F600}',
  emojiApply === '\u{1F600}',
  String.fromCharCode(65, hi, lo, 66) === 'A\u{1F600}B'
);

// 9. Non-discriminated interface union identity & mutation across `as Sub`
interface FlowBase {
  flags: number;
  antecedent: FlowUnion | FlowUnion[] | undefined;
}
interface FlowEmpty extends FlowBase {
  antecedent: undefined;
}
interface FlowMerge extends FlowBase {
  antecedent: FlowUnion[] | undefined;
}
type FlowUnion = FlowEmpty | FlowMerge;

function makeFlow(flags: number): FlowUnion {
  return { flags, antecedent: undefined } as FlowUnion;
}
function makeMerge(): FlowMerge {
  return makeFlow(2) as FlowMerge;
}
let activeTarget: FlowMerge | undefined;
function withTarget(target: FlowMerge, fn: () => void): void {
  const saved = activeTarget;
  activeTarget = target;
  fn();
  activeTarget = saved;
}
const mergeLabel = makeMerge();
const startFlow = makeFlow(1);
withTarget(mergeLabel, () => {
  if (activeTarget) {
    (activeTarget.antecedent || (activeTarget.antecedent = [])).push(startFlow);
  }
});
console.log(
  'union-iface-identity:',
  Array.isArray(mergeLabel.antecedent),
  mergeLabel.antecedent?.length ?? 0,
  mergeLabel.antecedent?.[0] === startFlow
);

// 10. Shared `never[]` sentinel identity across typed slice conversions
const sentinelEmpty: never[] = [] as never[];
function getTypedNumbers(useSentinel: boolean): number[] {
  const holder: { vals?: number[] } = {};
  holder.vals = useSentinel ? sentinelEmpty : [];
  return holder.vals;
}
const sentNums = getTypedNumbers(true);
const freshNums = getTypedNumbers(false);
const sentStrs: string[] = sentinelEmpty;
// Pushing to a converted sentinel copy must not corrupt sentinelEmpty
const copyNums = getTypedNumbers(true);
copyNums.push(99);
console.log(
  'empty-sentinel:',
  sentNums === sentinelEmpty,
  freshNums === sentinelEmpty,
  sentStrs === sentinelEmpty,
  (sentNums as unknown) === (sentStrs as unknown),
  sentNums.length,
  sentinelEmpty.length,
  copyNums.length,
  copyNums === sentinelEmpty
);

// 11. Typed-nil (undefined) optional slice fields stored on dynamic objects omit in JSON.stringify
let undefNums: number[] | undefined;
let undefPairs: [number, number][] | undefined;
const emptyNums: number[] = [];
const dynJsonObj: Record<string, any> = {
  a: 1,
  u1: undefNums,
  u2: undefPairs,
  e: emptyNums,
  n: null,
};
console.log('dyn-json-undef-slice:', JSON.stringify(dynJsonObj), dynJsonObj.u1 === undefined, dynJsonObj.u2 === undefined);
