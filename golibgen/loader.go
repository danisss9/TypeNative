package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/importer"
	"go/token"
	"io"
	"os"
	"os/exec"
	"sort"
	"strings"

	"github.com/danisss9/typenative/golibgen/gogen"
)

type goListModule struct {
	Path      string `json:"Path"`
	Version   string `json:"Version"`
	GoVersion string `json:"GoVersion"`
	Dir       string `json:"Dir"`
	Main      bool   `json:"Main"`
}

type goListError struct {
	Err string `json:"Err"`
}

type goListPackage struct {
	ImportPath     string            `json:"ImportPath"`
	Name           string            `json:"Name"`
	Dir            string            `json:"Dir"`
	Standard       bool              `json:"Standard"`
	Export         string            `json:"Export"`
	GoFiles        []string          `json:"GoFiles"`
	CgoFiles       []string          `json:"CgoFiles"`
	IgnoredGoFiles []string          `json:"IgnoredGoFiles"`
	Imports        []string          `json:"Imports"`
	ImportMap      map[string]string `json:"ImportMap"`
	Module         *goListModule     `json:"Module"`
	Error          *goListError      `json:"Error"`
	DepsErrors     []*goListError    `json:"DepsErrors"`
}

type loadedPackages struct {
	// Directly requested third-party packages
	Direct []gogen.PkgModel
	// Automatically discovered transitive non-stdlib packages referenced in exported APIs
	Transitive []gogen.PkgModel
	// All models (direct + transitive + referenced stdlib) for cross-package type mapping
	All map[string]*gogen.PkgModel
	// ImportPath → "module@version" label for .d.ts headers
	SourceLabels map[string]string
	// ImportPath → module info
	PkgModules map[string]*goListModule
	// Highest Go version declared across loaded third-party modules
	GoVersion string
}

func loadExternalPackages(workspaceDir string, targets []string) (*loadedPackages, error) {
	if len(targets) == 0 {
		return &loadedPackages{
			All:          map[string]*gogen.PkgModel{},
			SourceLabels: map[string]string{},
			PkgModules:   map[string]*goListModule{},
		}, nil
	}

	args := append([]string{"list", "-e", "-export", "-deps", "-json"}, targets...)
	cmd := exec.Command("go", args...)
	cmd.Dir = workspaceDir
	cmd.Env = withCgoDisabled(os.Environ())
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, fmt.Errorf("go list failed: %s", msg)
	}

	byPath := map[string]*goListPackage{}
	exportMap := map[string]string{}
	dec := json.NewDecoder(&stdout)
	for {
		var p goListPackage
		if err := dec.Decode(&p); err != nil {
			if err == io.EOF {
				break
			}
			return nil, fmt.Errorf("failed to parse go list JSON: %w", err)
		}
		if p.ImportPath == "" {
			continue
		}
		cp := p
		byPath[p.ImportPath] = &cp
		if p.Export != "" {
			exportMap[p.ImportPath] = p.Export
		}
	}

	targetSet := map[string]bool{}
	for _, t := range targets {
		targetSet[t] = true
		p, ok := byPath[t]
		if !ok {
			return nil, fmt.Errorf("package %q not found in workspace", t)
		}
		if len(p.CgoFiles) > 0 && len(p.GoFiles) == 0 {
			return nil, fmt.Errorf("package %q requires cgo (import \"C\"), which is not supported by TypeNative (pure-Go libraries only)", t)
		}
		if p.Error != nil {
			if len(p.CgoFiles) > 0 || strings.Contains(strings.ToLower(p.Error.Err), "cgo") {
				return nil, fmt.Errorf("package %q requires cgo, which is not supported by TypeNative: %s", t, p.Error.Err)
			}
			return nil, fmt.Errorf("cannot load package %q: %s", t, p.Error.Err)
		}
		if len(p.DepsErrors) > 0 {
			for _, de := range p.DepsErrors {
				if de != nil && de.Err != "" {
					if strings.Contains(strings.ToLower(de.Err), "cgo") || strings.Contains(de.Err, `import "C"`) {
						return nil, fmt.Errorf("package %q depends on cgo, which is not supported by TypeNative: %s", t, de.Err)
					}
					return nil, fmt.Errorf("dependency error in package %q: %s", t, de.Err)
				}
			}
		}
		if p.Name == "main" {
			return nil, fmt.Errorf("package %q is a main package and cannot be imported as a library", t)
		}
		if p.Export == "" {
			// Check if any dependency uses cgo
			if hasCgoDep(p, byPath, map[string]bool{}) {
				return nil, fmt.Errorf("package %q depends on cgo (import \"C\"), which is not supported by TypeNative (pure-Go libraries only)", t)
			}
			return nil, fmt.Errorf("package %q produced no export data (ensure it compiles with CGO_ENABLED=0)", t)
		}
	}

	fset := token.NewFileSet()
	imp := importer.ForCompiler(fset, "gc", func(path string) (io.ReadCloser, error) {
		exp, ok := exportMap[path]
		if !ok || exp == "" {
			return nil, fmt.Errorf("no export data for %q", path)
		}
		return os.Open(exp)
	})

	result := &loadedPackages{
		All:          map[string]*gogen.PkgModel{},
		SourceLabels: map[string]string{},
		PkgModules:   map[string]*goListModule{},
	}

	extracted := map[string]*gogen.PkgModel{}
	extractOne := func(pkgPath string) (*gogen.PkgModel, error) {
		if m, ok := extracted[pkgPath]; ok {
			return m, nil
		}
		tpkg, err := imp.Import(pkgPath)
		if err != nil {
			return nil, fmt.Errorf("importing %q: %w", pkgPath, err)
		}
		m := gogen.ExtractPackage(tpkg, pkgPath)
		extracted[pkgPath] = &m
		result.All[pkgPath] = &m
		if info := byPath[pkgPath]; info != nil && info.Module != nil {
			result.PkgModules[pkgPath] = info.Module
			if info.Module.Version != "" {
				result.SourceLabels[pkgPath] = info.Module.Path + "@" + info.Module.Version
			} else {
				result.SourceLabels[pkgPath] = info.Module.Path
			}
			if info.Module.GoVersion != "" && compareGoVersion(info.Module.GoVersion, result.GoVersion) > 0 {
				result.GoVersion = info.Module.GoVersion
			}
		}
		return &m, nil
	}

	// BFS over direct targets and any non-stdlib packages referenced in their exported APIs.
	queue := append([]string{}, targets...)
	queued := map[string]bool{}
	for _, t := range targets {
		queued[t] = true
	}

	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]

		m, err := extractOne(cur)
		if err != nil {
			if targetSet[cur] {
				return nil, err
			}
			// Non-fatal for transitive refs that cannot be imported cleanly
			fmt.Fprintf(os.Stderr, "golibgen: warning: skipping transitive package %s: %v\n", cur, err)
			continue
		}

		for _, ref := range gogen.ReferencedPackages(m) {
			if gogen.IsInternalOrUnsafe(ref) {
				continue
			}
			info, ok := byPath[ref]
			if !ok || info.Export == "" {
				continue
			}
			if info.Standard {
				// Load stdlib dependency into result.All so typeMapper knows
				// stdlib named numerics (time.Duration, fs.FileMode) & aliases.
				if _, ok := result.All[ref]; !ok {
					_, _ = extractOne(ref)
				}
				continue
			}
			if !queued[ref] {
				queued[ref] = true
				queue = append(queue, ref)
			}
		}
	}

	for _, t := range targets {
		if m, ok := extracted[t]; ok {
			result.Direct = append(result.Direct, *m)
		}
	}
	for p, m := range extracted {
		if targetSet[p] {
			continue
		}
		if info := byPath[p]; info != nil && info.Standard {
			continue
		}
		result.Transitive = append(result.Transitive, *m)
	}
	sort.Slice(result.Direct, func(i, j int) bool { return result.Direct[i].Path < result.Direct[j].Path })
	sort.Slice(result.Transitive, func(i, j int) bool { return result.Transitive[i].Path < result.Transitive[j].Path })

	return result, nil
}

func hasCgoDep(p *goListPackage, byPath map[string]*goListPackage, visited map[string]bool) bool {
	if p == nil || visited[p.ImportPath] {
		return false
	}
	visited[p.ImportPath] = true
	if len(p.CgoFiles) > 0 && !p.Standard {
		return true
	}
	for _, imp := range p.Imports {
		if imp == "C" {
			return true
		}
		if resolved, ok := p.ImportMap[imp]; ok {
			imp = resolved
		}
		if dep, ok := byPath[imp]; ok {
			if hasCgoDep(dep, byPath, visited) {
				return true
			}
		}
	}
	return false
}

func withCgoDisabled(env []string) []string {
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		if strings.HasPrefix(e, "CGO_ENABLED=") {
			continue
		}
		out = append(out, e)
	}
	out = append(out, "CGO_ENABLED=0")
	return out
}

func compareGoVersion(a, b string) int {
	if a == b {
		return 0
	}
	if b == "" {
		return 1
	}
	if a == "" {
		return -1
	}
	pa := strings.Split(a, ".")
	pb := strings.Split(b, ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var va, vb int
		if i < len(pa) {
			fmt.Sscanf(pa[i], "%d", &va)
		}
		if i < len(pb) {
			fmt.Sscanf(pb[i], "%d", &vb)
		}
		if va != vb {
			if va > vb {
				return 1
			}
			return -1
		}
	}
	return 0
}
