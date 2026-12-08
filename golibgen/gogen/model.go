package gogen

import (
	"go/token"
	"go/types"
	"sort"
	"strconv"
	"strings"
)

// Package model extracted from go/types.
//
// Fully qualified Go type strings use import paths: "net/http.Request",
// "crypto/rand.Rand", "time.Duration", "github.com/google/uuid.UUID".
// Universe builtins stay bare.

type ParamInfo struct {
	Name string
	Typ  string
}

type FuncInfo struct {
	Name    string
	TParams []string
	// Core type of each type param's constraint ("~map[K]V" → "map[K]V"),
	// "" when it has none; the bridge infers type args through it.
	TCores   []string
	Params   []ParamInfo
	Results  []string
	Variadic bool
}

type ConstInfo struct {
	Name string
	Kind string // int, float, string, bool, rune, typed, other
	GoTy string // Go type (named type for typed consts)
}

type VarInfo struct {
	Name string
	GoTy string
}

type FieldInfo struct {
	Name string
	GoTy string
}

type MethodInfo struct {
	Name    string
	Ptr     bool
	Params  []ParamInfo
	Results []string
}

type TypeInfo struct {
	Name         string
	Kind         string // struct, interface, basic, func, slice, map, array, chan, other, alias
	Under        string
	TParams      []string
	Numeric      bool
	Fields       []FieldInfo
	Methods      []MethodInfo
	IfaceMethods []MethodInfo
}

type PkgModel struct {
	Path   string
	Name   string
	Funcs  []FuncInfo
	Consts []ConstInfo
	Vars   []VarInfo
	Typs   []TypeInfo
}

func qualifierFor(pkg *types.Package) types.Qualifier {
	return func(other *types.Package) string {
		if other == nil {
			return ""
		}
		return other.Path()
	}
}

func goTypeString(pkg *types.Package, t types.Type) string {
	return types.TypeString(t, qualifierFor(pkg))
}

// IsInternalOrUnsafe reports whether a Go package path cannot be imported from
// user TypeScript code (internal packages, vendor directories, unsafe).
func IsInternalOrUnsafe(p string) bool {
	return p == "unsafe" || p == "internal" || strings.HasPrefix(p, "internal/") ||
		strings.Contains(p, "/internal/") || strings.HasSuffix(p, "/internal") ||
		strings.HasPrefix(p, "vendor/") || strings.Contains(p, "/vendor/")
}

// Whether the type references anything unusable from TypeScript: unexported
// names, internal/vendor packages, unsafe. Named types check only their own
// identity (not their underlying); composites recurse.
func mentionsUnexported(pkg *types.Package, t types.Type) bool {
	found := false
	seen := map[types.Type]bool{}
	var visit func(tt types.Type)
	visit = func(tt types.Type) {
		if found || tt == nil || seen[tt] {
			return
		}
		seen[tt] = true
		switch x := tt.(type) {
		case *types.Alias:
			obj := x.Obj()
			if obj != nil && obj.Pkg() != nil {
				if !token.IsExported(obj.Name()) {
					found = true
					return
				}
				if IsInternalOrUnsafe(obj.Pkg().Path()) {
					found = true
					return
				}
			}
			visit(types.Unalias(x))
		case *types.Named:
			obj := x.Obj()
			if obj != nil && obj.Pkg() != nil {
				if !token.IsExported(obj.Name()) {
					found = true
					return
				}
				if IsInternalOrUnsafe(obj.Pkg().Path()) {
					found = true
					return
				}
			}
			if args := x.TypeArgs(); args != nil {
				for i := 0; i < args.Len(); i++ {
					visit(args.At(i))
				}
			}
		case *types.Pointer:
			visit(x.Elem())
		case *types.Slice:
			visit(x.Elem())
		case *types.Array:
			visit(x.Elem())
		case *types.Map:
			visit(x.Key())
			visit(x.Elem())
		case *types.Chan:
			visit(x.Elem())
		case *types.Signature:
			if x.Params() != nil {
				for i := 0; i < x.Params().Len(); i++ {
					visit(x.Params().At(i).Type())
				}
			}
			if x.Results() != nil {
				for i := 0; i < x.Results().Len(); i++ {
					visit(x.Results().At(i).Type())
				}
			}
		case *types.Struct:
			for i := 0; i < x.NumFields(); i++ {
				visit(x.Field(i).Type())
			}
		case *types.Interface:
			for i := 0; i < x.NumMethods(); i++ {
				visit(x.Method(i).Type())
			}
		case *types.Union:
			for i := 0; i < x.Len(); i++ {
				visit(x.Term(i).Type())
			}
		}
	}
	visit(t)
	return found
}

func sigTypeCores(pkg *types.Package, sig *types.Signature) []string {
	var out []string
	if tp := sig.TypeParams(); tp != nil {
		for i := 0; i < tp.Len(); i++ {
			out = append(out, coreTypeOf(pkg, tp.At(i).Constraint()))
		}
	}
	return out
}

// The single type a constraint admits (~[]E, ~map[K]V, func(T) bool), or ""
// for open constraints (any, comparable, cmp.Ordered).
func coreTypeOf(pkg *types.Package, constraint types.Type) string {
	iface, ok := constraint.Underlying().(*types.Interface)
	if !ok || iface.NumEmbeddeds() != 1 || iface.NumExplicitMethods() != 0 {
		return ""
	}
	emb := iface.EmbeddedType(0)
	if u, ok := emb.(*types.Union); ok {
		if u.Len() != 1 {
			return ""
		}
		emb = u.Term(0).Type()
	}
	if _, isIface := emb.Underlying().(*types.Interface); isIface {
		return ""
	}
	return goTypeString(pkg, emb)
}

func sigTypeParams(sig *types.Signature) []string {
	var out []string
	if tp := sig.TypeParams(); tp != nil {
		for i := 0; i < tp.Len(); i++ {
			out = append(out, tp.At(i).Obj().Name())
		}
	}
	return out
}

func sigParams(pkg *types.Package, sig *types.Signature) ([]ParamInfo, bool) {
	var out []ParamInfo
	variadic := false
	if sig.Params() == nil {
		return out, variadic
	}
	n := sig.Params().Len()
	for i := 0; i < n; i++ {
		v := sig.Params().At(i)
		typ := v.Type()
		if sig.Variadic() && i == n-1 {
			if sl, ok := typ.(*types.Slice); ok {
				name := v.Name()
				if name == "" || name == "_" {
					name = "args"
				}
				out = append(out, ParamInfo{Name: name, Typ: "..." + goTypeString(pkg, sl.Elem())})
				variadic = true
				continue
			}
		}
		name := v.Name()
		if name == "" || name == "_" {
			name = "arg" + strconv.Itoa(i)
		}
		out = append(out, ParamInfo{Name: name, Typ: goTypeString(pkg, typ)})
	}
	return out, variadic
}

func sigResults(pkg *types.Package, sig *types.Signature) []string {
	var out []string
	if sig.Results() == nil {
		return out
	}
	for i := 0; i < sig.Results().Len(); i++ {
		out = append(out, goTypeString(pkg, sig.Results().At(i).Type()))
	}
	return out
}

func sigClean(pkg *types.Package, sig *types.Signature) bool {
	if sig.Params() != nil {
		for i := 0; i < sig.Params().Len(); i++ {
			if mentionsUnexported(pkg, sig.Params().At(i).Type()) {
				return false
			}
		}
	}
	if sig.Results() != nil {
		for i := 0; i < sig.Results().Len(); i++ {
			if mentionsUnexported(pkg, sig.Results().At(i).Type()) {
				return false
			}
		}
	}
	return true
}

// ExtractPackage extracts the exported API model of a go/types.Package.
func ExtractPackage(pkg *types.Package, path string) PkgModel {
	m := PkgModel{Path: path, Name: pkg.Name()}
	scope := pkg.Scope()
	var names []string
	for _, n := range scope.Names() {
		if token.IsExported(n) {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	var unexportedCandidates []types.Type
	for _, n := range names {
		obj := scope.Lookup(n)
		switch o := obj.(type) {
		case *types.Func:
			sig, ok := o.Type().(*types.Signature)
			if !ok || sig.Recv() != nil {
				continue
			}
			if !sigClean(pkg, sig) {
				continue
			}
			params, variadic := sigParams(pkg, sig)
			m.Funcs = append(m.Funcs, FuncInfo{
				Name: o.Name(), TParams: sigTypeParams(sig), TCores: sigTypeCores(pkg, sig),
				Params: params, Results: sigResults(pkg, sig), Variadic: variadic,
			})
		case *types.Const:
			if path == "syscall" {
				continue
			}
			kind := "other"
			goTy := goTypeString(pkg, o.Type())
			if b, ok := o.Type().(*types.Basic); ok {
				switch b.Kind() {
				case types.UntypedBool, types.Bool:
					kind = "bool"
				case types.UntypedString, types.String:
					kind = "string"
				case types.UntypedRune, types.Rune:
					kind = "rune"
				case types.UntypedFloat, types.Float32, types.Float64,
					types.UntypedComplex, types.Complex64, types.Complex128:
					kind = "float"
				default:
					kind = "int"
				}
			} else if _, ok := o.Type().(*types.Named); ok {
				kind = "typed"
			}
			m.Consts = append(m.Consts, ConstInfo{Name: o.Name(), Kind: kind, GoTy: goTy})
		case *types.Var:
			if mentionsUnexported(pkg, o.Type()) && !isUnexportedLocal(pkg, o.Type()) {
				continue
			}
			m.Vars = append(m.Vars, VarInfo{Name: o.Name(), GoTy: goTypeString(pkg, o.Type())})
			if isUnexportedLocal(pkg, o.Type()) {
				unexportedCandidates = append(unexportedCandidates, o.Type())
			}
		case *types.TypeName:
			if ti, fieldTypes, ok := extractType(pkg, o); ok {
				m.Typs = append(m.Typs, ti)
				unexportedCandidates = append(unexportedCandidates, fieldTypes...)
			}
		}
	}
	// Second pass: unexported named types reachable from kept vars/fields,
	// so their exported methods resolve (binary.BigEndian's bigEndian).
	// Extracts directly from the types.Type object (works with both "source"
	// and "gc" export-data importers where pkg.Scope() omits unexported names).
	for _, ct := range unexportedCandidates {
		collectUnexportedType(pkg, ct, &m)
	}
	return m
}

// Whether the type is an unexported named type (or pointer to one) from this
// same package (usable through exported vars/methods, unlike internal/unsafe).
func isUnexportedLocal(pkg *types.Package, t types.Type) bool {
	for t != nil {
		if ptr, ok := t.(*types.Pointer); ok {
			t = ptr.Elem()
			continue
		}
		break
	}
	named, ok := t.(*types.Named)
	if !ok {
		return false
	}
	obj := named.Obj()
	if obj == nil || obj.Pkg() == nil {
		return false
	}
	if token.IsExported(obj.Name()) {
		return false
	}
	return obj.Pkg() == pkg
}

func collectUnexportedType(pkg *types.Package, t types.Type, m *PkgModel) {
	for t != nil {
		if ptr, ok := t.(*types.Pointer); ok {
			t = ptr.Elem()
			continue
		}
		break
	}
	named, ok := t.(*types.Named)
	if !ok {
		return
	}
	tn := named.Obj()
	if tn == nil || tn.Pkg() != pkg || token.IsExported(tn.Name()) {
		return
	}
	for _, ti := range m.Typs {
		if ti.Name == tn.Name() {
			return
		}
	}
	if ti, ok := extractUnexported(pkg, tn); ok {
		m.Typs = append(m.Typs, ti)
	}
}

func isNumericUnderlying(under types.Type) bool {
	b, ok := under.(*types.Basic)
	if !ok {
		return false
	}
	switch b.Kind() {
	case types.Int, types.Int8, types.Int16, types.Int32, types.Int64,
		types.Uint, types.Uint8, types.Uint16, types.Uint32, types.Uint64, types.Uintptr,
		types.Float32, types.Float64:
		return true
	}
	return false
}

func extractType(pkg *types.Package, tn *types.TypeName) (TypeInfo, []types.Type, bool) {
	// Type aliases resolve to their target. Self-referential aliases
	// (BuildInfo = BuildInfo via dot-imports) degrade to any.
	if tn.IsAlias() {
		target := types.Unalias(tn.Type())
		if mentionsUnexported(pkg, target) {
			return TypeInfo{}, nil, false
		}
		under := goTypeString(pkg, target)
		// Same name in another package is fine (os.FileMode = fs.FileMode).
		if qp, _ := splitQual(under); (qp == "" || qp == pkg.Path()) && baseTypeName(under) == tn.Name() {
			return TypeInfo{Name: tn.Name(), Kind: "alias", Under: "any"}, nil, true
		}
		return TypeInfo{Name: tn.Name(), Kind: "alias", Under: under}, nil, true
	}
	named, ok := tn.Type().(*types.Named)
	if !ok {
		return TypeInfo{}, nil, false
	}
	if obj := named.Obj(); obj != nil && obj.Pkg() != nil {
		if IsInternalOrUnsafe(obj.Pkg().Path()) {
			return TypeInfo{}, nil, false
		}
	}
	under := named.Underlying()
	ti := TypeInfo{Name: tn.Name(), Under: goTypeString(pkg, under)}
	var fieldTypes []types.Type
	switch u := under.(type) {
	case *types.Struct:
		ti.Kind = "struct"
		seen := map[string]bool{}
		for i := 0; i < u.NumFields(); i++ {
			f := u.Field(i)
			if !token.IsExported(f.Name()) {
				continue
			}
			if mentionsUnexported(pkg, f.Type()) {
				continue
			}
			ti.Fields = append(ti.Fields, FieldInfo{Name: f.Name(), GoTy: goTypeString(pkg, f.Type())})
			fieldTypes = append(fieldTypes, f.Type())
			seen[f.Name()] = true
		}
		// Promoted fields from embedded structs (rsa.PrivateKey.N via PublicKey).
		for i := 0; i < u.NumFields(); i++ {
			f := u.Field(i)
			if !f.Embedded() {
				continue
			}
			for _, pf := range promotedFields(pkg, f.Type()) {
				if !seen[pf.Name] {
					ti.Fields = append(ti.Fields, pf)
					seen[pf.Name] = true
				}
			}
		}
	case *types.Interface:
		ti.Kind = "interface"
		seen := map[string]bool{}
		addIfaceMethods := func(iface *types.Interface) {
			for i := 0; i < iface.NumMethods(); i++ {
				meth := iface.Method(i)
				if seen[meth.Name()] || !token.IsExported(meth.Name()) {
					continue
				}
				seen[meth.Name()] = true
				sig, ok := meth.Type().(*types.Signature)
				if !ok || !sigClean(pkg, sig) {
					continue
				}
				params, _ := sigParams(pkg, sig)
				ti.IfaceMethods = append(ti.IfaceMethods, MethodInfo{
					Name: meth.Name(), Params: params, Results: sigResults(pkg, sig),
				})
			}
		}
		addIfaceMethods(u)
		for i := 0; i < u.NumEmbeddeds(); i++ {
			emb := u.EmbeddedType(i)
			if n, ok := emb.(*types.Named); ok {
				if iface, ok := n.Underlying().(*types.Interface); ok {
					addIfaceMethods(iface)
				}
			}
		}
	case *types.Basic:
		ti.Kind = "basic"
		ti.Numeric = isNumericUnderlying(under)
	case *types.Signature:
		ti.Kind = "func"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	case *types.Slice:
		ti.Kind = "slice"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	case *types.Map:
		ti.Kind = "map"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	case *types.Array:
		ti.Kind = "array"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	case *types.Chan:
		ti.Kind = "chan"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	default:
		ti.Kind = "other"
		if mentionsUnexported(pkg, under) {
			return TypeInfo{Name: ti.Name, Kind: "alias", Under: "any"}, nil, true
		}
	}
	if tp := named.TypeParams(); tp != nil {
		for i := 0; i < tp.Len(); i++ {
			ti.TParams = append(ti.TParams, tp.At(i).Obj().Name())
		}
	}
	// Full method set on T and *T (promoted methods included).
	seen := map[string]bool{}
	for _, ts := range []types.Type{named, types.NewPointer(named)} {
		ms := types.NewMethodSet(ts)
		for i := 0; i < ms.Len(); i++ {
			sel := ms.At(i)
			mobj, ok := sel.Obj().(*types.Func)
			if !ok || !token.IsExported(mobj.Name()) {
				continue
			}
			if seen[mobj.Name()] {
				continue
			}
			sig, ok := sel.Type().(*types.Signature)
			if !ok || !sigClean(pkg, sig) {
				continue
			}
			_, isPtr := ts.(*types.Pointer)
			params, _ := sigParams(pkg, sig)
			ti.Methods = append(ti.Methods, MethodInfo{
				Name: mobj.Name(), Ptr: isPtr,
				Params: params, Results: sigResults(pkg, sig),
			})
			seen[mobj.Name()] = true
		}
	}
	sort.Slice(ti.Methods, func(i, j int) bool { return ti.Methods[i].Name < ti.Methods[j].Name })
	// A promoted field colliding with a method name loses (TS classes
	// cannot have both a property and a method of the same name).
	if ti.Kind == "struct" && len(ti.Methods) > 0 {
		methodNames := map[string]bool{}
		for _, mt := range ti.Methods {
			methodNames[mt.Name] = true
		}
		kept := ti.Fields[:0]
		for _, f := range ti.Fields {
			if !methodNames[f.Name] {
				kept = append(kept, f)
			}
		}
		ti.Fields = kept
	}
	return ti, fieldTypes, true
}

// Exported fields promoted through an embedded struct (one level).
func promotedFields(pkg *types.Package, t types.Type) []FieldInfo {
	for t != nil {
		if ptr, ok := t.(*types.Pointer); ok {
			t = ptr.Elem()
			continue
		}
		break
	}
	named, ok := t.(*types.Named)
	if !ok {
		return nil
	}
	st, ok := named.Underlying().(*types.Struct)
	if !ok {
		return nil
	}
	var out []FieldInfo
	for i := 0; i < st.NumFields(); i++ {
		f := st.Field(i)
		if !token.IsExported(f.Name()) || mentionsUnexported(pkg, f.Type()) {
			continue
		}
		out = append(out, FieldInfo{Name: f.Name(), GoTy: goTypeString(pkg, f.Type())})
	}
	return out
}

// Extract an unexported named type for method resolution only (never
// rendered to the d.ts). Only struct/interface/func kinds with exported
// methods are useful.
func extractUnexported(pkg *types.Package, tn *types.TypeName) (TypeInfo, bool) {
	named, ok := tn.Type().(*types.Named)
	if !ok {
		return TypeInfo{}, false
	}
	under := named.Underlying()
	ti := TypeInfo{Name: tn.Name(), Under: goTypeString(pkg, under)}
	switch under.(type) {
	case *types.Struct:
		ti.Kind = "struct"
	case *types.Interface:
		ti.Kind = "interface"
	case *types.Signature:
		ti.Kind = "func"
	default:
		_, isBasic := under.(*types.Basic)
		if isBasic {
			ti.Kind = "basic"
		} else {
			ti.Kind = "other"
		}
	}
	seen := map[string]bool{}
	for _, ts := range []types.Type{named, types.NewPointer(named)} {
		ms := types.NewMethodSet(ts)
		for i := 0; i < ms.Len(); i++ {
			sel := ms.At(i)
			mobj, ok := sel.Obj().(*types.Func)
			if !ok || !token.IsExported(mobj.Name()) {
				continue
			}
			if seen[mobj.Name()] {
				continue
			}
			sig, ok := sel.Type().(*types.Signature)
			if !ok || !sigClean(pkg, sig) {
				continue
			}
			_, isPtr := ts.(*types.Pointer)
			params, _ := sigParams(pkg, sig)
			ti.Methods = append(ti.Methods, MethodInfo{
				Name: mobj.Name(), Ptr: isPtr,
				Params: params, Results: sigResults(pkg, sig),
			})
			seen[mobj.Name()] = true
		}
	}
	if len(ti.Methods) == 0 {
		return TypeInfo{}, false
	}
	sort.Slice(ti.Methods, func(i, j int) bool { return ti.Methods[i].Name < ti.Methods[j].Name })
	return ti, true
}

// ReferencedPackages returns every package import path referenced inside the
// exported Go type strings of a PkgModel (excluding itself and internal/unsafe).
func ReferencedPackages(m *PkgModel) []string {
	found := map[string]bool{}
	var scanType func(goTy string)
	scanType = func(goTy string) {
		goTy = strings.TrimSpace(goTy)
		if goTy == "" {
			return
		}
		if strings.HasPrefix(goTy, "...") {
			scanType(goTy[3:])
			return
		}
		for strings.HasPrefix(goTy, "*") {
			goTy = goTy[1:]
		}
		if strings.HasPrefix(goTy, "[]") {
			scanType(goTy[2:])
			return
		}
		if strings.HasPrefix(goTy, "[") {
			if i := strings.Index(goTy, "]"); i >= 0 {
				scanType(goTy[i+1:])
				return
			}
		}
		if strings.HasPrefix(goTy, "map[") {
			depth := 0
			for i := 4; i < len(goTy); i++ {
				switch goTy[i] {
				case '[':
					depth++
				case ']':
					if depth == 0 {
						scanType(goTy[4:i])
						scanType(goTy[i+1:])
						return
					}
					depth--
				}
			}
			return
		}
		for _, pref := range []string{"chan ", "<-chan ", "chan<- "} {
			if strings.HasPrefix(goTy, pref) {
				scanType(strings.TrimPrefix(goTy, pref))
				return
			}
		}
		if strings.HasPrefix(goTy, "struct{") {
			inner := goTy[len("struct{"):]
			if i := strings.LastIndex(inner, "}"); i >= 0 {
				inner = inner[:i]
			}
			for _, f := range splitStructFields(inner) {
				_, typ := splitParam(strings.TrimSpace(f))
				scanType(typ)
			}
			return
		}
		if strings.HasPrefix(goTy, "func(") {
			params, results := splitFunc(goTy)
			for _, p := range parseParams(params) {
				scanType(p.Typ)
			}
			for _, r := range splitTopLevel(results) {
				scanType(stripResultName(r))
			}
			return
		}
		if strings.HasPrefix(goTy, "interface{") {
			return
		}
		qpath, name := splitQual(goTy)
		if qpath != "" && qpath != m.Path && !IsInternalOrUnsafe(qpath) {
			found[qpath] = true
		}
		if i := strings.Index(name, "["); i >= 0 && strings.HasSuffix(name, "]") {
			for _, a := range splitTopLevel(name[i+1 : len(name)-1]) {
				scanType(a)
			}
		}
	}

	for _, fn := range m.Funcs {
		for _, tc := range fn.TCores {
			scanType(tc)
		}
		for _, p := range fn.Params {
			scanType(p.Typ)
		}
		for _, r := range fn.Results {
			scanType(r)
		}
	}
	for _, ti := range m.Typs {
		if ti.Kind == "alias" || ti.Kind == "func" || ti.Kind == "slice" || ti.Kind == "map" || ti.Kind == "array" || ti.Kind == "chan" || ti.Kind == "other" {
			scanType(ti.Under)
		}
		for _, f := range ti.Fields {
			scanType(f.GoTy)
		}
		for _, mt := range ti.Methods {
			for _, p := range mt.Params {
				scanType(p.Typ)
			}
			for _, r := range mt.Results {
				scanType(r)
			}
		}
		for _, mt := range ti.IfaceMethods {
			for _, p := range mt.Params {
				scanType(p.Typ)
			}
			for _, r := range mt.Results {
				scanType(r)
			}
		}
	}
	for _, c := range m.Consts {
		if c.Kind == "typed" {
			scanType(c.GoTy)
		}
	}
	for _, v := range m.Vars {
		scanType(v.GoTy)
	}

	var out []string
	for p := range found {
		out = append(out, p)
	}
	sort.Strings(out)
	return out
}
