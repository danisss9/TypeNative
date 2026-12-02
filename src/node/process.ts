// node:process + the global `process`: argv / env / exit / exitCode / cwd /
// hrtime / memoryUsage / stdout.write / nextTick … (process.env reads and
// writes are lowered in the transpiler: process.env.X → TnGetenv("X"))

import { NodeRegistry, NodeCall, defineClass, defineHelper, defineModule, setResults } from './registry.js';

// process.permission under --permission: the grants come from NODE_OPTIONS
// (--permission, --allow-fs-read[=path], --allow-fs-write[=path],
// --allow-child-process, --allow-worker, --allow-addons) and are enforced by
// the fs / child_process / worker_threads helpers
const permHelper = `// process.permission: Node's permission model, switched on by --permission
// in NODE_OPTIONS (a compiled program has no node flags of its own). Paths
// are resolved (absolute, cleaned; case-folded on Windows) before matching:
// a grant covers itself and what is under it at a separator boundary, and a
// trailing '*' grants every path with that prefix, as in Node
type tnPermScope struct {
	all    bool
	grants []string
}

var tnPermEnabled bool
var tnPermRead, tnPermWrite tnPermScope
var tnPermFlags = map[string]bool{}
var tnPermMu sync.Mutex

// NODE_OPTIONS words: double quotes group, and a backslash escapes inside them
func tnPermOptionWords(s string) []string {
	words := []string{}
	var cur strings.Builder
	inWord, quoted := false, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case quoted && c == '\\\\' && i+1 < len(s):
			i++
			cur.WriteByte(s[i])
		case c == '"':
			quoted = !quoted
			inWord = true
		case !quoted && (c == ' ' || c == '\\t' || c == '\\n'):
			if inWord {
				words = append(words, cur.String())
				cur.Reset()
				inWord = false
			}
		default:
			cur.WriteByte(c)
			inWord = true
		}
	}
	if inWord {
		words = append(words, cur.String())
	}
	return words
}

func tnPermPath(p string) string {
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	p = filepath.Clean(p)
	// Resolve symlinks on the longest existing prefix (macOS /var -> /private/var)
	// so grants and chdir/cwd paths match even when the leaf does not exist yet.
	cur := p
	var tail []string
	for {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := make([]string, 0, 1+len(tail))
			parts = append(parts, resolved)
			for i := len(tail) - 1; i >= 0; i-- {
				parts = append(parts, tail[i])
			}
			p = filepath.Join(parts...)
			break
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
	if runtime.GOOS == "windows" {
		p = strings.ToLower(strings.TrimPrefix(p, "\\\\\\\\?\\\\"))
	}
	return p
}

// A grant as matched: the resolved path, or the resolved prefix + "*"
func tnPermGrant(g string) string {
	if strings.HasSuffix(g, "*") {
		base := strings.TrimSuffix(g, "*")
		if base == "" {
			return "*"
		}
		trailing := strings.HasSuffix(base, "/") || strings.HasSuffix(base, string(filepath.Separator))
		norm := tnPermPath(base)
		if trailing && !strings.HasSuffix(norm, string(filepath.Separator)) {
			norm += string(filepath.Separator)
		}
		return norm + "*"
	}
	return tnPermPath(g)
}

func tnPermMatch(path string, grant string) bool {
	if strings.HasSuffix(grant, "*") {
		return strings.HasPrefix(path, strings.TrimSuffix(grant, "*"))
	}
	sep := string(filepath.Separator)
	return path == grant || strings.HasPrefix(path, strings.TrimSuffix(grant, sep)+sep)
}

func (s *tnPermScope) grant(v string) {
	if v == "" || v == "*" {
		s.all = true
		return
	}
	s.grants = append(s.grants, tnPermGrant(v))
}

// drop(scope, path): the grants at or under path go (a path inside a wider
// grant stays covered by it, as in Node)
func (s *tnPermScope) drop(path string) {
	p := tnPermGrant(path)
	kept := []string{}
	for _, g := range s.grants {
		if !tnPermMatch(strings.TrimSuffix(g, "*"), strings.TrimSuffix(p, "*")) {
			kept = append(kept, g)
		}
	}
	s.grants = kept
}

func (s *tnPermScope) has(path string) bool {
	if path == "" {
		return s.all
	}
	p := tnPermPath(path)
	if s.all {
		return true
	}
	for _, g := range s.grants {
		if tnPermMatch(p, g) {
			return true
		}
	}
	return false
}

func init() {
	for _, f := range tnPermOptionWords(os.Getenv("NODE_OPTIONS")) {
		name, value, hasValue := strings.Cut(f, "=")
		switch name {
		case "--permission", "--experimental-permission":
			tnPermEnabled = true
		case "--no-permission":
			tnPermEnabled = false
		case "--allow-fs-read":
			if !hasValue || value != "" {
				tnPermRead.grant(value)
			}
		case "--allow-fs-write":
			if !hasValue || value != "" {
				tnPermWrite.grant(value)
			}
		case "--allow-child-process":
			tnPermFlags["child"] = true
		case "--allow-worker":
			tnPermFlags["worker"] = true
		case "--allow-addons":
			tnPermFlags["addon"] = true
		case "--allow-net":
			tnPermFlags["net"] = true
		case "--allow-wasi":
			tnPermFlags["wasi"] = true
		}
	}
}

// process.permission.has(scope, reference?)
func tnPermHas(kind string, path string) bool {
	if !tnPermEnabled {
		return true
	}
	tnPermMu.Lock()
	defer tnPermMu.Unlock()
	switch kind {
	case "fs":
		return tnPermRead.has(path) && tnPermWrite.has(path)
	case "fs.read":
		return tnPermRead.has(path)
	case "fs.write":
		return tnPermWrite.has(path)
	}
	return tnPermFlags[kind]
}

// process.permission.drop(scope, reference?): permanent for this process
func tnPermDrop(kind string, path string) {
	if !tnPermEnabled {
		return
	}
	tnPermMu.Lock()
	defer tnPermMu.Unlock()
	scopes := map[string][]*tnPermScope{"fs": {&tnPermRead, &tnPermWrite}, "fs.read": {&tnPermRead}, "fs.write": {&tnPermWrite}}
	if list, ok := scopes[kind]; ok {
		for _, s := range list {
			if path == "" {
				*s = tnPermScope{}
			} else {
				s.drop(path)
			}
		}
		return
	}
	delete(tnPermFlags, kind)
}

// Node's ERR_ACCESS_DENIED for a scope (and the resource it was asked for)
func tnPermError(kind string, path string, prefix string) *TnError {
	flag, permission := "fs-read", "FileSystemRead"
	switch kind {
	case "fs.write":
		flag, permission = "fs-write", "FileSystemWrite"
	case "child":
		flag, permission = "child-process", "ChildProcess"
	case "worker":
		flag, permission = "worker", "WorkerThreads"
	case "addon":
		flag, permission = "addons", "Addon"
	case "net":
		flag, permission = "net", "Net"
	case "wasi":
		flag, permission = "wasi", "WASI"
	}
	e := TnNodeError("Error", "ERR_ACCESS_DENIED", prefix+"Access to this API has been restricted. Use --allow-"+flag+" to manage permissions.")
	e.props["permission"] = permission
	if path != "" {
		if abs, err := filepath.Abs(path); err == nil {
			path = abs
		}
		e.props["resource"] = path
	}
	return e
}

func tnPermDenied(kind string, path ...string) bool {
	if !tnPermEnabled {
		return false
	}
	p := ""
	if len(path) > 0 {
		p = path[0]
	}
	// (an fs scope with no path asks for access to everything)
	return !tnPermHas(kind, p)
}

// Throws ERR_ACCESS_DENIED unless the scope (and path) is granted
func tnPermRequire(kind string, path ...string) {
	if tnPermDenied(kind, path...) {
		p := ""
		if len(path) > 0 {
			p = path[0]
		}
		panic(tnPermError(kind, p, ""))
	}
}`;

const processHelper = `// node:process
var tnProcessStart = time.Now()
var tnExitCode float64

// process.permission: undefined unless --permission is in effect; an object
// of closures (dynamic calls find it like the process value's members)
var tnPermissionValue *TnMap[string, interface{}]

func TnProcessPermissionValue() interface{} {
	if !tnPermEnabled {
		return nil
	}
	if tnPermissionValue == nil {
		p := TnNewMap[string, interface{}]()
		p.Set("has", func(permission interface{}, arg interface{}) bool {
			path := ""
			if arg != nil {
				path = TnJSString(arg)
			}
			return tnPermHas(TnJSString(permission), path)
		})
		p.Set("drop", func(permission interface{}, arg interface{}) {
			path := ""
			if arg != nil {
				path = TnJSString(arg)
			}
			tnPermDrop(TnJSString(permission), path)
		})
		tnPermissionValue = p
	}
	return tnPermissionValue
}

// Node's argv shape: [execPath, script, ...args] (the binary is the script)
func TnProcessArgv() []string {
	return append([]string{TnProcessExecPath(), os.Args[0]}, os.Args[1:]...)
}

func TnProcessExecPath() string {
	exe, err := os.Executable()
	if err != nil {
		return os.Args[0]
	}
	return exe
}

func TnSetExitCode(code float64) { tnExitCode = code }

// process.on('exit') listeners (installed by node:events)
var tnBeforeExit func(code float64)
var tnExiting bool

func tnRunBeforeExit(code float64) {
	if tnBeforeExit != nil && !tnExiting {
		tnExiting = true
		tnBeforeExit(code)
	}
}

// Set by process.stdin.setRawMode: puts the terminal back as it was, as Node does at exit
var tnResetStdio func()

// The end of main: exit with process.exitCode
func TnProcessExit() {
	tnRunBeforeExit(tnExitCode)
	if tnResetStdio != nil {
		tnResetStdio()
	}
	if tnExitCode != 0 {
		os.Exit(int(tnExitCode))
	}
}

// process.exit(code?)
func TnProcessExitWith(code ...float64) {
	if len(code) > 0 {
		tnExitCode = code[0]
	}
	tnRunBeforeExit(tnExitCode)
	if tnResetStdio != nil {
		tnResetStdio()
	}
	os.Exit(int(tnExitCode))
}

func TnProcessChdir(dir string) {
	// --permission: the new directory must be readable, as in Node
	tnPermRequire("fs.read", dir)
	if err := os.Chdir(dir); err != nil {
		panic(TnNodeError("Error", "ENOENT", "ENOENT: no such file or directory, chdir "+tnQuote(dir)))
	}
}

func tnQuote(s string) string { return "'" + s + "'" }

// process.hrtime([prev]): [seconds, nanoseconds] of a monotonic clock
func TnProcessHrtime(prev ...[]float64) []float64 {
	ns := time.Since(tnProcessStart).Nanoseconds()
	if len(prev) > 0 && len(prev[0]) == 2 {
		ns -= int64(prev[0][0])*1e9 + int64(prev[0][1])
	}
	return []float64{float64(ns / 1e9), float64(ns % 1e9)}
}

func TnProcessHrtimeBigint() *tnbig.Int {
	return tnbig.NewInt(time.Since(tnProcessStart).Nanoseconds())
}

func TnProcessUptime() float64 { return time.Since(tnProcessStart).Seconds() }

type TnMemoryUsage struct {
	rss          float64
	heapTotal    float64
	heapUsed     float64
	external     float64
	arrayBuffers float64
}

func TnProcessMemoryUsage() *TnMemoryUsage {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return &TnMemoryUsage{rss: float64(m.Sys), heapTotal: float64(m.HeapSys), heapUsed: float64(m.HeapAlloc)}
}

// process.stdout.write / process.stderr.write (strings or Buffers)
func TnProcessWrite(w *os.File, v interface{}) bool {
	switch x := v.(type) {
	case string:
		w.WriteString(x)
	case []byte:
		w.Write(x)
	default:
		fmt.Fprint(w, x)
	}
	return true
}

func TnIsTTY(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func TnProcessKill(pid float64, signal ...interface{}) bool {
	p, err := os.FindProcess(int(pid))
	if err != nil {
		panic(TnNodeError("Error", "ESRCH", "kill ESRCH"))
	}
	sig := 15
	if len(signal) > 0 {
		switch s := signal[0].(type) {
		case float64:
			sig = int(s)
		case string:
			switch s {
			case "SIGINT":
				sig = 2
			case "SIGKILL":
				sig = 9
			case "SIGHUP":
				sig = 1
			case "SIGQUIT":
				sig = 3
			}
		}
	}
	if sig == 0 {
		return true
	}
	if sig == 2 && runtime.GOOS == "windows" {
		if tnWindowsCtrlBreak(int(pid)) {
			return true
		}
		err = p.Kill()
	} else if sig == 9 || sig == 15 || runtime.GOOS == "windows" {
		err = p.Kill()
	} else {
		err = p.Signal(syscall.Signal(sig))
	}
	if err != nil {
		panic(TnNodeError("Error", "ESRCH", "kill ESRCH"))
	}
	return true
}

// process.emitWarning(warning, type = 'Warning'); an Error warning's own
// name is its type
func TnProcessEmitWarning(warning interface{}, typ string) {
	msg := fmt.Sprint(warning)
	if e, ok := warning.(*TnError); ok {
		msg = e.message
		if typ == "" {
			if name, isString := e.prop("name").(string); isString && name != "" {
				typ = name
			}
		}
	}
	if typ == "" {
		typ = "Warning"
	}
	fmt.Fprintf(os.Stderr, "(node:%d) %s: %s\\n", os.Getpid(), typ, msg)
	// (Node's hint, after the first warning)
	if !tnWarningHinted {
		tnWarningHinted = true
		fmt.Fprintln(os.Stderr, "(Use \`node --trace-warnings ...\` to show where the warning was created)")
	}
}

var tnWarningHinted bool

func TnProcessVersions() *TnMap[string, string] {
	m := TnNewMap[string, string]()
	m.Set("node", "26.0.0")
	m.Set("go", strings.TrimPrefix(runtime.Version(), "go"))
	return m
}

// process.env as a whole (Object.keys(process.env), spreading it)
func TnEnvMap() *TnMap[string, string] {
	m := TnNewMap[string, string]()
	for _, kv := range os.Environ() {
		if i := strings.Index(kv, "="); i > 0 {
			m.Set(kv[:i], kv[i+1:])
		}
	}
	return m
}

func TnHasEnv(name string) bool {
	_, ok := os.LookupEnv(name)
	return ok
}`;

// Terminal size, raw mode and umask: one variant per target OS (nodeTtyOS@os)
const ttyHelper = `var tnStdinRaw bool

// process.stdout.columns / rows: 0 when the stream is not a terminal
func TnTtyColumns(f *os.File) float64 {
	cols, _, _ := tnTerminalSize(f)
	return float64(cols)
}

func TnTtyRows(f *os.File) float64 {
	_, rows, _ := tnTerminalSize(f)
	return float64(rows)
}

func TnTtyWindowSize(f *os.File) []float64 {
	cols, rows, _ := tnTerminalSize(f)
	return []float64{float64(cols), float64(rows)}
}

// process.stdin.setRawMode(mode): libuv's raw mode; throws when stdin is not a terminal
func TnTtySetRawMode(mode bool) {
	if !tnSetRawMode(os.Stdin, mode) {
		panic(TnNodeError("Error", "EINVAL", "setRawMode EINVAL"))
	}
	tnStdinRaw = mode
	tnResetStdio = func() { tnSetRawMode(os.Stdin, false) }
}

// process.umask(mask?): the previous mask (a number or an octal string)
func TnProcessUmask(mask ...interface{}) float64 {
	if len(mask) == 0 || mask[0] == nil {
		old := tnUmask(0)
		tnUmask(old)
		return float64(old)
	}
	var m int
	switch x := mask[0].(type) {
	case string:
		n, err := strconv.ParseInt(x, 8, 32)
		if err != nil {
			panic(TnNodeError("TypeError", "ERR_INVALID_ARG_VALUE", "The argument 'mask' must be a 32-bit unsigned integer or an octal string. Received '" + x + "'"))
		}
		m = int(n)
	default:
		m = int(TnNumber(x))
	}
	return float64(tnUmask(m & 0o777))
}`;

// Linux: the asm-generic termios ioctls and flags (std syscall only has them
// for some architectures); PowerPC and MIPS number them differently
const linuxTtyHelper = `type tnWinsize struct {
	Row, Col, X, Y uint16
}

func tnTerminalSize(f *os.File) (int, int, bool) {
	var ws tnWinsize
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(syscall.TIOCGWINSZ), uintptr(unsafe.Pointer(&ws)))
	if errno != 0 || ws.Col == 0 {
		return 0, 0, false
	}
	return int(ws.Col), int(ws.Row), true
}

var tnSavedTermios *syscall.Termios

func tnSetRawMode(f *os.File, raw bool) bool {
	if strings.HasPrefix(runtime.GOARCH, "ppc") || strings.HasPrefix(runtime.GOARCH, "mips") {
		return false
	}
	var t syscall.Termios
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), 0x5401, uintptr(unsafe.Pointer(&t))); errno != 0 {
		return false
	}
	if raw {
		if tnSavedTermios == nil {
			saved := t
			tnSavedTermios = &saved
		}
		t.Iflag &^= 0x2 | 0x100 | 0x10 | 0x20 | 0x400
		t.Oflag |= 0x4
		t.Cflag |= 0x30
		t.Lflag &^= 0x8 | 0x2 | 0x8000 | 0x1
		t.Cc[6], t.Cc[5] = 1, 0
	} else if tnSavedTermios != nil {
		t = *tnSavedTermios
	}
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), 0x5402, uintptr(unsafe.Pointer(&t)))
	return errno == 0
}

func tnUmask(mask int) int {
	return syscall.Umask(mask)
}`;

// macOS and FreeBSD: TIOCGETA / TIOCSETA
const bsdTtyHelper = `type tnWinsize struct {
	Row, Col, X, Y uint16
}

func tnTerminalSize(f *os.File) (int, int, bool) {
	var ws tnWinsize
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(syscall.TIOCGWINSZ), uintptr(unsafe.Pointer(&ws)))
	if errno != 0 || ws.Col == 0 {
		return 0, 0, false
	}
	return int(ws.Col), int(ws.Row), true
}

var tnSavedTermios *syscall.Termios

func tnSetRawMode(f *os.File, raw bool) bool {
	var t syscall.Termios
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(syscall.TIOCGETA), uintptr(unsafe.Pointer(&t))); errno != 0 {
		return false
	}
	if raw {
		if tnSavedTermios == nil {
			saved := t
			tnSavedTermios = &saved
		}
		t.Iflag &^= syscall.BRKINT | syscall.ICRNL | syscall.INPCK | syscall.ISTRIP | syscall.IXON
		t.Oflag |= syscall.ONLCR
		t.Cflag |= syscall.CS8
		t.Lflag &^= syscall.ECHO | syscall.ICANON | syscall.IEXTEN | syscall.ISIG
		t.Cc[syscall.VMIN], t.Cc[syscall.VTIME] = 1, 0
	} else if tnSavedTermios != nil {
		t = *tnSavedTermios
	}
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(syscall.TIOCSETA), uintptr(unsafe.Pointer(&t)))
	return errno == 0
}

func tnUmask(mask int) int {
	return syscall.Umask(mask)
}`;

// Windows: the console API (there is no umask; Node returns 0)
const windowsTtyHelper = `var (
	tnTtyKernel32                   = syscall.NewLazyDLL("kernel32.dll")
	tnGetConsoleScreenBufferInfo    = tnTtyKernel32.NewProc("GetConsoleScreenBufferInfo")
	tnSetConsoleMode                = tnTtyKernel32.NewProc("SetConsoleMode")
	tnSavedConsoleMode           uint32
	tnConsoleModeSaved           bool
)

type tnConsoleScreenBufferInfo struct {
	Size, CursorPosition       [2]int16
	Attributes                 uint16
	Left, Top, Right, Bottom   int16
	MaximumWindowSize          [2]int16
}

func tnTerminalSize(f *os.File) (int, int, bool) {
	var info tnConsoleScreenBufferInfo
	ok, _, _ := tnGetConsoleScreenBufferInfo.Call(f.Fd(), uintptr(unsafe.Pointer(&info)))
	if ok == 0 {
		return 0, 0, false
	}
	return int(info.Right-info.Left) + 1, int(info.Bottom-info.Top) + 1, true
}

func tnSetRawMode(f *os.File, raw bool) bool {
	var mode uint32
	if syscall.GetConsoleMode(syscall.Handle(f.Fd()), &mode) != nil {
		return false
	}
	if raw {
		if !tnConsoleModeSaved {
			tnSavedConsoleMode, tnConsoleModeSaved = mode, true
		}
		// no ENABLE_ECHO_INPUT / LINE_INPUT / PROCESSED_INPUT; ENABLE_VIRTUAL_TERMINAL_INPUT
		mode = mode&^(0x4|0x2|0x1) | 0x200
	} else if tnConsoleModeSaved {
		mode = tnSavedConsoleMode
	}
	ok, _, _ := tnSetConsoleMode.Call(f.Fd(), uintptr(mode))
	return ok != 0
}

func tnUmask(mask int) int {
	return 0
}`;

const otherTtyHelper = `func tnTerminalSize(f *os.File) (int, int, bool) {
	return 0, 0, false
}

func tnSetRawMode(f *os.File, raw bool) bool {
	return false
}

func tnUmask(mask int) int {
	return 0
}`;

const execveUnixHelper = `// process.execve(file, args, env): the process image replaced
func TnExecve(file string, args interface{}, env interface{}) {
	argv := []string{file}
	if args != nil {
		argv = TnSliceAs[string](args)
	}
	environ := os.Environ()
	if env != nil {
		environ = []string{}
		for _, k := range TnKeys(env) {
			environ = append(environ, k+"="+TnJSString(TnGetValue(env, k)))
		}
	}
	if err := syscall.Exec(file, argv, environ); err != nil {
		panic(TnNodeError("Error", "ERR_PROCESS_EXECVE_FAILED", "process.execve failed with error code "+err.Error()))
	}
}`;

const execveWindowsHelper = `// process.execve: Windows has no exec
func TnExecve(file string, args interface{}, env interface{}) {
	panic(TnNodeError("TypeError", "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "The feature process.execve is unavailable on the current platform, which is being used to run Node.js"))
}`;

export function registerProcess(r: NodeRegistry): void {
  defineModule(r, 'process');
  r.globals['process'] = 'process';
  r.objects['process.stdout'] = true;
  r.objects['process.stderr'] = true;
  r.objects['process.stdin'] = true;
  r.objects['process.hrtime'] = true;
  r.objects['process.memoryUsage'] = true;
  defineHelper(
    r,
    'nodePerm',
    ['os', 'path/filepath', 'runtime', 'strings', 'sync'],
    ['error', 'dynamic'],
    permHelper
  );
  defineHelper(
    r,
    'nodeProcessSignal@windows',
    ['syscall'],
    [],
    `var tnProcGenCtrlEvent = syscall.NewLazyDLL("kernel32.dll").NewProc("GenerateConsoleCtrlEvent")

func tnWindowsCtrlBreak(pid int) bool {
	r, _, _ := tnProcGenCtrlEvent.Call(syscall.CTRL_BREAK_EVENT, uintptr(pid))
	return r != 0
}`
  );
  defineHelper(r, 'nodeProcessSignal@other', [], [], 'func tnWindowsCtrlBreak(pid int) bool { return false }');
  defineHelper(
    r,
    'nodeProcess',
    ['fmt', 'math/big', 'os', 'runtime', 'strings', 'syscall', 'time'],
    ['error', 'orderedMap', 'dynamic', 'nodePerm', 'nodeProcessSignal@os'],
    processHelper
  );
  defineClass(r, 'process.MemoryUsage', '*TnMemoryUsage', 'class', '', 'rss=float64; heapTotal=float64; heapUsed=float64; external=float64; arrayBuffers=float64', '', '');
  const use = () => r.helper('nodeProcess');
  for (const goos of ['linux', 'android']) defineHelper(r, `nodeTtyOS@${goos}`, ['os', 'runtime', 'strings', 'syscall', 'unsafe'], [], linuxTtyHelper);
  for (const goos of ['darwin', 'ios', 'freebsd']) defineHelper(r, `nodeTtyOS@${goos}`, ['os', 'syscall', 'unsafe'], [], bsdTtyHelper);
  defineHelper(r, 'nodeTtyOS@windows', ['os', 'syscall', 'unsafe'], [], windowsTtyHelper);
  defineHelper(r, 'nodeTtyOS@other', ['os'], [], otherTtyHelper);
  defineHelper(r, 'nodeExecveOS@windows', [], ['error'], execveWindowsHelper);
  defineHelper(r, 'nodeExecveOS@other', ['os', 'syscall'], ['error', 'dynamic', 'arraySubclass'], execveUnixHelper);
  defineHelper(r, 'nodeExecve', [], ['nodeExecveOS@os'], '// process.execve (per OS)');
  defineHelper(r, 'nodeTty', ['os', 'strconv'], ['nodeTtyOS@os', 'nodeProcess', 'error', 'dynamic'], ttyHelper);
  const tty = () => r.helper('nodeTty');
  const value = (name: string, type: string, emit: () => string) => {
    r.values[`process.${name}`] = (_c: NodeCall) => emit();
    r.valueTypes[`process.${name}`] = type;
  };
  value('argv', '[]string', () => {
    use();
    return 'TnProcessArgv()';
  });
  value('execArgv', '[]string', () => '[]string{}');
  // process itself as a value (let p = process || {}, picocolors'): an
  // object of its common members, read dynamically
  r.values['process'] = (_c: NodeCall) => {
    use();
    r.helper('osPlatform');
    r.helper('dynamic');
    r.helper('timerWait');
    r.pkg('os');
    return 'func() *TnMap[string, interface{}] { __p := TnNewMap[string, interface{}](); __argv := []interface{}{}; for _, __a := range TnProcessArgv() { __argv = append(__argv, __a) }; __p.Set("argv", __argv); ' +
      '__env := TnNewMap[string, interface{}](); __src := TnEnvMap(); for _, __k := range __src.Keys() { __env.Set(__k, __src.Get(__k)) }; __p.Set("env", __env); __p.Set("platform", TnOsPlatform()); ' +
      '__p.Set("version", "v26.0.0"); __p.Set("versions", TnProcessVersions()); __p.Set("execPath", TnProcessExecPath()); ' +
      '__out := TnNewMap[string, interface{}](); if TnIsTTY(os.Stdout) { __out.Set("isTTY", true) }; __p.Set("stdout", __out); ' +
      '__p.Set("nextTick", func(__fn interface{}, __rest ...interface{}) { TnQueueMicrotask(func() { TnCallValue(__fn, __rest...) }) }); ' +
      '__p.Set("emitWarning", func(__w interface{}, __rest ...interface{}) { __t, _ := TnArg(__rest, 0).(string); TnProcessEmitWarning(__w, __t) }); return __p }()';
  };
  r.valueTypes['process'] = '*TnMap[string, interface{}]';
  value('nextTick', 'func(interface{}, ...interface{})', () => {
    r.helper('timerWait');
    r.helper('dynamic');
    return 'func(__fn interface{}, __rest ...interface{}) { TnQueueMicrotask(func() { TnCallValue(__fn, __rest...) }) }';
  });
  value('argv0', 'string', () => {
    r.pkg('os');
    return 'os.Args[0]';
  });
  value('execPath', 'string', () => {
    use();
    return 'TnProcessExecPath()';
  });
  value('platform', 'string', () => {
    r.helper('osPlatform');
    return 'TnOsPlatform()';
  });
  value('arch', 'string', () => {
    r.helper('nodeOs');
    return 'TnOsArch()';
  });
  value('pid', 'float64', () => {
    r.pkg('os');
    return 'float64(os.Getpid())';
  });
  value('ppid', 'float64', () => {
    r.pkg('os');
    return 'float64(os.Getppid())';
  });
  value('version', 'string', () => '"v26.0.0"');
  value('versions', '*TnMap[string, string]', () => {
    use();
    return 'TnProcessVersions()';
  });
  value('title', 'string', () => '"node"');
  value('permission', 'interface{}', () => {
    use();
    return 'TnProcessPermissionValue()';
  });
  value('exitCode', 'float64', () => {
    use();
    return 'tnExitCode';
  });
  value('env', '*TnMap[string, string]', () => {
    use();
    return 'TnEnvMap()';
  });
  value('stdout.isTTY', 'bool', () => {
    use();
    return 'TnIsTTY(os.Stdout)';
  });
  value('stderr.isTTY', 'bool', () => {
    use();
    return 'TnIsTTY(os.Stderr)';
  });
  value('stdin.isTTY', 'bool', () => {
    use();
    return 'TnIsTTY(os.Stdin)';
  });
  value('stdout.columns', 'float64', () => {
    tty();
    return 'TnTtyColumns(os.Stdout)';
  });
  value('stdout.rows', 'float64', () => {
    tty();
    return 'TnTtyRows(os.Stdout)';
  });
  value('stderr.columns', 'float64', () => {
    tty();
    return 'TnTtyColumns(os.Stderr)';
  });
  value('stderr.rows', 'float64', () => {
    tty();
    return 'TnTtyRows(os.Stderr)';
  });
  value('stdin.isRaw', 'bool', () => {
    tty();
    return 'tnStdinRaw';
  });
  value('stdout.fd', 'float64', () => 'float64(1)');
  value('stderr.fd', 'float64', () => 'float64(2)');
  value('stdin.fd', 'float64', () => 'float64(0)');
  r.functions['process.exitCode='] = (call: NodeCall) => {
    use();
    return `TnSetExitCode(${call.args[0]})`;
  };

  const fn = (name: string, result: string, emit: (call: NodeCall) => string) => {
    r.functions[`process.${name}`] = emit;
    r.results[`process.${name}`] = result;
  };
  // process.ref(x) / unref(x): x's own ref() / unref() (timers, sockets, …)
  for (const name of ['ref', 'unref']) {
    fn(name, '', (call: NodeCall) => {
      const type = call.types[0] ?? '';
      if (type.startsWith('*Tn') && !type.startsWith('*TnMap[')) return `func() { if __v := ${call.args[0]}; __v != nil { __v.${name}() } }()`;
      r.helper('dynamic');
      return `func() { if __v := interface{}(${call.args[0]}); __v != nil { TnCallMember(__v, "${name}") } }()`;
    });
  }
  // process.execve(file, args, env): replaces the process (Unix only)
  fn('execve', '', (call: NodeCall) => {
    r.helper('nodeExecve');
    r.helper('dynamic');
    return `TnExecve(${call.args[0]}, ${call.args[1] ?? 'nil'}, ${call.args[2] ?? 'nil'})`;
  });
  fn('exit', '', (call: NodeCall) => {
    use();
    if (call.args.length > 0) {
      const arg0 = call.types[0] === '*float64'
        ? `func() float64 { if __ec := ${call.args[0]}; __ec != nil { return *__ec }; return 0 }()`
        : call.types[0] === 'interface{}'
          ? (r.helper('dynamic'), `TnNumber(${call.args[0]})`)
          : call.args[0];
      return `TnProcessExitWith(${arg0})`;
    }
    return `TnProcessExitWith()`;
  });
  fn('cwd', 'string', (_c: NodeCall) => {
    r.pkg('os');
    return 'func() string { __d, _ := os.Getwd(); return __d }()';
  });
  fn('chdir', '', (call: NodeCall) => {
    use();
    return `TnProcessChdir(${call.args[0]})`;
  });
  fn('hrtime', '[]float64', (call: NodeCall) => {
    use();
    return `TnProcessHrtime(${call.args.join(', ')})`;
  });
  fn('hrtime.bigint', '*tnbig.Int', (_c: NodeCall) => {
    use();
    return 'TnProcessHrtimeBigint()';
  });
  fn('uptime', 'float64', (_c: NodeCall) => {
    use();
    return 'TnProcessUptime()';
  });
  fn('memoryUsage', '*TnMemoryUsage', (_c: NodeCall) => {
    use();
    return 'TnProcessMemoryUsage()';
  });
  fn('memoryUsage.rss', 'float64', (_c: NodeCall) => {
    use();
    return 'TnProcessMemoryUsage().rss';
  });
  // write(data[, encoding][, callback]): the data is written at once; the
  // callback runs as a later task, as Node calls it once the data is flushed
  for (const [stream, file] of [['stdout', 'os.Stdout'], ['stderr', 'os.Stderr']]) {
    fn(`${stream}.write`, 'bool', (call: NodeCall) => {
      use();
      const callback = call.nodes.length > 1 ? call.args[call.args.length - 1] : '';
      const isCallback = call.nodes.length > 1 && (call.types[call.types.length - 1] ?? '').startsWith('func(');
      if (!isCallback) return `TnProcessWrite(${file}, ${call.args[0]})`;
      r.helper('timerWait');
      const takesError = (call.types[call.types.length - 1] ?? '').startsWith('func()') ? '' : 'nil';
      return `func() bool { __ok := TnProcessWrite(${file}, ${call.args[0]}); __cb := ${callback}; TnSetImmediate(func() { __cb(${takesError}) }); return __ok }()`;
    });
  }
  for (const stream of ['stdout', 'stderr']) {
    const f = stream === 'stdout' ? 'os.Stdout' : 'os.Stderr';
    fn(`${stream}.getWindowSize`, '[]float64', (_c: NodeCall) => {
      tty();
      return `TnTtyWindowSize(${f})`;
    });
  }
  fn('stdin.setRawMode', '', (call: NodeCall) => {
    tty();
    return `TnTtySetRawMode(${call.args[0]})`;
  });
  fn('umask', 'float64', (call: NodeCall) => {
    tty();
    return `TnProcessUmask(${call.args.slice(0, 1).join(', ')})`;
  });
  fn('nextTick', '', (call: NodeCall) => {
    r.helper('timerWait');
    const rest = call.args.slice(1).join(', ');
    return `TnQueueMicrotask(func() { (${call.args[0]})(${rest}) })`;
  });
  fn('kill', 'bool', (call: NodeCall) => {
    use();
    return `TnProcessKill(${call.args.join(', ')})`;
  });
  fn('emitWarning', '', (call: NodeCall) => {
    use();
    return `TnProcessEmitWarning(${call.args[0]}, ${call.args[1] ?? '""'})`;
  });
  for (const id of ['getuid', 'getgid', 'geteuid', 'getegid']) {
    const goName = id === 'getuid' ? 'Getuid' : id === 'getgid' ? 'Getgid' : id === 'geteuid' ? 'Geteuid' : 'Getegid';
    fn(id, 'float64', (_c: NodeCall) => {
      r.pkg('os');
      return `float64(os.${goName}())`;
    });
  }
  setResults(r, 'process', '');
}
