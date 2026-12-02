// @webviewjs/webview on macOS and Linux: an embedded webview, reached without
// cgo through the vendored github.com/ebitengine/purego. macOS puts a WKWebView
// in an NSWindow through the Objective-C runtime; Linux puts WebKitGTK
// (webkit2gtk 4.1 or 4.0, GTK 3) in a GtkWindow. Either falls back to the
// browser app window when its libraries can't be loaded (or with
// TYPENATIVE_WEBVIEW=browser).
//
// Cocoa only runs on the process's first thread, so a program using it hands
// that thread over (the mainThread helper: main() runs the program on another
// goroutine). GTK runs on a goroutine of its own, locked to its thread.

// Some UIs (Cocoa) only run on the process's first thread: main() hands it
// over and runs the program on another goroutine
export const mainThreadHelper = `var tnMainQueue = make(chan func(), 16)

func init() { runtime.LockOSThread() }

func TnMainThread(program func()) {
	go func() {
		program()
		os.Exit(0)
	}()
	for fn := range tnMainQueue {
		fn()
	}
}

// Runs fn on the first thread, which it may keep (as Cocoa's run loop does)
func tnOnMainThread(fn func()) { tnMainQueue <- fn }`;

// Linux, macOS and the other Unixes: notifications, no tray icons, and the
// browser app window, whose DevTools pipe says when its page closes (on macOS
// the browser process outlives its last window)
export const webviewUnixCommon = `type tnWebviewNoopTray struct{}

func (t *tnWebviewNoopTray) setIcon(data []byte, width int, height int) {}
func (t *tnWebviewNoopTray) removeIcon()                                {}
func (t *tnWebviewNoopTray) setMenu(items []*TnWebviewMenuItem)         {}
func (t *tnWebviewNoopTray) setTooltip(tooltip string)                  {}
func (t *tnWebviewNoopTray) setTitle(title string)                      {}
func (t *tnWebviewNoopTray) setVisible(visible bool)                    {}
func (t *tnWebviewNoopTray) rect() *TnWebviewTrayRect                   { return nil }
func (t *tnWebviewNoopTray) showMenu()                                  {}
func (t *tnWebviewNoopTray) dispose()                                   {}

func tnWebviewOpenTray(t *TnWebviewTrayIcon) tnWebviewTrayBackend {
	return &tnWebviewNoopTray{}
}

func tnWebviewShowNotification(n *TnWebviewNotification) func() {
	go func() {
		switch runtime.GOOS {
		case "darwin":
			script := fmt.Sprintf("display notification %q with title %q", n.body, n.title)
			_ = exec.Command("osascript", "-e", script).Run()
		default:
			if bin, err := exec.LookPath("notify-send"); err == nil {
				_ = exec.Command(bin, n.title, n.body).Run()
			}
		}
		TnLoopPost(func() {
			if !n.closed {
				n.dispatchEvent("show", "", nil)
			}
		})
	}()
	return func() {}
}

func tnWebviewStartBrowser(cmd *exec.Cmd) (func(), func(), error) {
	// The browser reads fd 3 and writes fd 4
	browserIn, toBrowser, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	fromBrowser, browserOut, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	cmd.ExtraFiles = []*os.File{browserIn, browserOut}
	cmd.Args = append(cmd.Args, "--remote-debugging-pipe")
	err = cmd.Start()
	browserIn.Close()
	browserOut.Close()
	if err != nil {
		toBrowser.Close()
		fromBrowser.Close()
		return nil, nil, err
	}
	go tnWebviewWatchPages(cmd, toBrowser, fromBrowser)
	return func() { cmd.Wait() }, func() { cmd.Process.Kill() }, nil
}

// Ends the browser once its last page is gone
func tnWebviewWatchPages(cmd *exec.Cmd, toBrowser *os.File, fromBrowser *os.File) {
	defer toBrowser.Close()
	defer fromBrowser.Close()
	io.WriteString(toBrowser, "{\\"id\\":1,\\"method\\":\\"Target.setDiscoverTargets\\",\\"params\\":{\\"discover\\":true}}\\x00")
	pages := map[string]bool{}
	reader := bufio.NewReader(fromBrowser)
	for {
		line, err := reader.ReadBytes(0)
		if err != nil {
			return
		}
		var message struct {
			Method string
			Params struct {
				TargetId   string
				TargetInfo struct {
					TargetId string
					Type     string
				}
			}
		}
		if json.Unmarshal(line[:len(line)-1], &message) != nil {
			continue
		}
		switch message.Method {
		case "Target.targetCreated":
			if message.Params.TargetInfo.Type == "page" {
				pages[message.Params.TargetInfo.TargetId] = true
			}
		case "Target.targetDestroyed":
			if pages[message.Params.TargetId] {
				delete(pages, message.Params.TargetId)
				if len(pages) == 0 {
					cmd.Process.Kill()
					return
				}
			}
		}
	}
}`;

// What the macOS and Linux embedded webviews share
const webviewNativeCommon = `// --- Embedded webviews on macOS and Linux: shared pieces ---

type tnNativeMenuCmd struct {
	w    *TnWebviewWindow
	id   string
	role string
}

// What a window opens with: read on the program's goroutine, used on the UI thread
type tnNativeWinOpts struct {
	title             string
	width             uint
	height            uint
	x                 int
	y                 int
	hasPos            bool
	logical           bool
	resizable         bool
	visible           bool
	decorated         bool
	closable          bool
	maximizable       bool
	minimizable       bool
	maximized         bool
	focused           bool
	alwaysOnTop       bool
	alwaysOnBottom    bool
	contentProtection bool
	skipTaskbar       bool
	fullscreen        int
	menu              []*TnWebviewMenuItem
	url               string
	html              string
	dir               string
	devtools          bool
	scripts           []string
	protocols         []string
}

// post: the page's function that hands a string to the native side
func tnNativeOptions(w *TnWebviewWindow, post string) tnNativeWinOpts {
	v := w.webview
	o := tnNativeWinOpts{
		title:             w.title,
		width:             w.width,
		height:            w.height,
		x:                 w.x,
		y:                 w.y,
		hasPos:            w.hasPos,
		logical:           w.logical,
		resizable:         w.resizable,
		visible:           w.visible,
		decorated:         w.decorated,
		closable:          w.closable,
		maximizable:       w.maximizable,
		minimizable:       w.minimizable,
		maximized:         w.maximized,
		focused:           w.focused,
		alwaysOnTop:       w.alwaysOnTop,
		alwaysOnBottom:    w.alwaysOnBottom,
		contentProtection: w.contentProtection,
		skipTaskbar:       w.skipTaskbar,
		fullscreen:        w.fullscreen,
		menu:              w.menu,
		html:              v.html,
		dir:               v.dir,
		devtools:          v.devtools,
	}
	if v.url != "" {
		o.url = tnNativeRevert(w, w.normalizeUrl(v.url))
	}
	ipcJson, _ := json.Marshal(v.ipcName)
	o.scripts = append(o.scripts, "window["+string(ipcJson)+"]={postMessage:function(s){"+post+"(typeof s==='string'?s:String(s));}};")
	for _, name := range v.exposedOrder {
		if ns, ok := v.exposed[name]; ok {
			o.scripts = append(o.scripts, v.exposeScript(name, ns))
		}
	}
	for proto := range w.protocols {
		o.protocols = append(o.protocols, proto)
	}
	return o
}

// Only a custom scheme itself is intercepted here, not its http(s)://<scheme>.<host> stand-in
func tnNativeRevert(w *TnWebviewWindow, uri string) string {
	for proto := range w.protocols {
		for _, scheme := range []string{"http", "https"} {
			if TnWebviewIsWorkAroundUri(uri, scheme, proto) {
				return TnWebviewRevertUriWorkAround(uri, scheme, proto)
			}
		}
	}
	return uri
}

// A protocol response's "Key: Value" lines
func tnNativeHeaders(raw string) [][2]string {
	var out [][2]string
	for _, line := range strings.Split(raw, "\\r\\n") {
		if i := strings.Index(line, ":"); i > 0 {
			out = append(out, [2]string{strings.TrimSpace(line[:i]), strings.TrimSpace(line[i+1:])})
		}
	}
	return out
}

var tnNativeRoleLabels = map[string]string{
	"quit": "Quit", "close": "Close", "minimize": "Minimize", "maximize": "Zoom", "zoom": "Zoom",
	"togglefullscreen": "Toggle Full Screen", "fullscreen": "Toggle Full Screen",
	"copy": "Copy", "cut": "Cut", "paste": "Paste", "selectall": "Select All", "undo": "Undo", "redo": "Redo",
	"hide": "Hide", "hideothers": "Hide Others", "unhide": "Show All", "about": "About",
}

func tnNativeIsSeparator(it *TnWebviewMenuItem) bool {
	return strings.EqualFold(it.role, "separator") || (it.label == "" && len(it.submenu) == 0 && it.role == "")
}

// A menu item's text, with its & mnemonic as the toolkit writes it ("" drops it)
func tnNativeMenuLabel(it *TnWebviewMenuItem, mnemonic string) string {
	text := it.label
	if text == "" {
		text = tnNativeRoleLabels[strings.ToLower(it.role)]
		if text == "" {
			text = it.role
		}
	}
	var sb strings.Builder
	runes := []rune(text)
	for i := 0; i < len(runes); i++ {
		c := runes[i]
		switch {
		case c == '&' && i+1 < len(runes) && runes[i+1] == '&':
			sb.WriteRune('&')
			i++
		case c == '&':
			sb.WriteString(mnemonic)
		case c == '_' && mnemonic == "_":
			sb.WriteString("__")
		default:
			sb.WriteRune(c)
		}
	}
	return sb.String()
}

// An accelerator ("CmdOrCtrl+Shift+S"): its modifiers (cmd, ctrl, shift, alt)
// and its key, in lower case; cmdOrCtrl is what CmdOrCtrl means here. No
// accelerator gives nil modifiers.
func tnNativeAccel(acc string, cmdOrCtrl string) ([]string, string) {
	acc = strings.TrimSpace(acc)
	if acc == "" {
		return nil, ""
	}
	key := ""
	// "Ctrl++": the key is the plus sign
	if strings.HasSuffix(acc, "++") {
		key = "plus"
		acc = strings.TrimSuffix(acc, "++")
	} else if i := strings.LastIndex(acc, "+"); i >= 0 {
		key = acc[i+1:]
		acc = acc[:i]
	} else {
		key = acc
		acc = ""
	}
	mods := []string{}
	for _, part := range strings.Split(acc, "+") {
		switch strings.ToLower(strings.TrimSpace(part)) {
		case "cmdorctrl", "commandorcontrol", "cmdorcontrol", "commandorctrl":
			mods = append(mods, cmdOrCtrl)
		case "cmd", "command", "super", "meta", "win":
			mods = append(mods, "cmd")
		case "ctrl", "control":
			mods = append(mods, "ctrl")
		case "shift":
			mods = append(mods, "shift")
		case "alt", "option", "altgr":
			mods = append(mods, "alt")
		}
	}
	return mods, strings.ToLower(strings.TrimSpace(key))
}

type tnNativeFilter struct {
	name       string
	extensions []string
}

type tnNativeDialog struct {
	multiple bool
	title    string
	dir      string
	filters  []tnNativeFilter
}

func tnNativeStrings(val interface{}) []string {
	rv := reflect.ValueOf(val)
	if rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return nil
		}
		rv = rv.Elem()
	}
	if rv.Kind() != reflect.Slice {
		return nil
	}
	var out []string
	for i := 0; i < rv.Len(); i++ {
		switch s := rv.Index(i).Interface().(type) {
		case string:
			out = append(out, s)
		case *string:
			if s != nil {
				out = append(out, *s)
			}
		}
	}
	return out
}

// FileDialogOptions, read on the program's goroutine
func tnNativeDialogOptions(opts interface{}) tnNativeDialog {
	d := tnNativeDialog{}
	if opts == nil {
		return d
	}
	d.multiple = tnWebviewBool(opts, "multiple", false)
	d.title = tnWebviewString(opts, "title")
	d.dir = tnWebviewString(opts, "defaultPath")
	if raw := TnGetValue(opts, "filters"); raw != nil {
		rv := reflect.ValueOf(raw)
		if rv.Kind() == reflect.Pointer && !rv.IsNil() {
			rv = rv.Elem()
		}
		if rv.Kind() == reflect.Slice {
			for i := 0; i < rv.Len(); i++ {
				el := rv.Index(i).Interface()
				if el == nil {
					continue
				}
				f := tnNativeFilter{name: tnWebviewString(el, "name")}
				for _, ext := range tnNativeStrings(TnGetValue(el, "extensions")) {
					f.extensions = append(f.extensions, strings.TrimPrefix(ext, "."))
				}
				d.filters = append(d.filters, f)
			}
		}
	}
	return d
}

// The webview's profile when the program names none: beside the executable
// there may be no write access
func tnNativeDataDir() string {
	base, err := os.UserCacheDir()
	if err != nil {
		base = os.TempDir()
	}
	exe, _ := os.Executable()
	name := strings.TrimSuffix(filepath.Base(exe), filepath.Ext(exe))
	return filepath.Join(base, name, "WebKit")
}`;

// macOS: WKWebView in an NSWindow
const webviewCocoa = `// --- macOS: WKWebView in an NSWindow, through the Objective-C runtime ---

type tnNSRect struct{ X, Y, W, H float64 }
type tnNSSize struct{ W, H float64 }
type tnNSPoint struct{ X, Y float64 }

type tnObjcMethod struct {
	sel   string
	imp   interface{}
	types string
}

type tnObjcSuper struct {
	receiver   uintptr
	superclass uintptr
}

var (
	tnCocoaOnce sync.Once
	tnCocoaErr  error

	tnObjcSend      uintptr
	tnObjcSendSuper uintptr
	tnObjcSels      sync.Map

	tnObjcGetClass          func(name string) uintptr
	tnObjcGetProtocol       func(name string) uintptr
	tnSelRegisterName       func(name string) uintptr
	tnObjcAllocateClassPair func(superclass uintptr, name string, extra uintptr) uintptr
	tnObjcRegisterClassPair func(cls uintptr)
	tnClassAddMethod        func(cls uintptr, sel uintptr, imp uintptr, types string) bool
	tnClassAddProtocol      func(cls uintptr, protocol uintptr) bool
	tnObjcPoolPush          func() uintptr
	tnObjcPoolPop           func(pool uintptr)
	tnDispatchAsyncF        func(queue uintptr, ctx uintptr, work uintptr)
	tnDispatchMainQueue     uintptr

	// objc_msgSend, typed for the calls that pass or return floats and structs
	tnSendStr      func(id uintptr, sel uintptr, s string) uintptr
	tnSendGetStr   func(id uintptr, sel uintptr) string
	tnSendRectId   func(id uintptr, sel uintptr, r tnNSRect, other uintptr) uintptr
	tnSendWinInit  func(id uintptr, sel uintptr, r tnNSRect, style uint64, backing uint64, deferred bool) uintptr
	tnSendGetRect  func(id uintptr, sel uintptr) tnNSRect
	tnSendSize     func(id uintptr, sel uintptr, s tnNSSize)
	tnSendPoint    func(id uintptr, sel uintptr, p tnNSPoint)
	tnSendFloat    func(id uintptr, sel uintptr, f float64)
	tnSendGetFloat func(id uintptr, sel uintptr) float64

	tnCocoaMu    sync.Mutex
	tnCocoaQueue []func()
	tnCocoaDrain uintptr

	// (main thread only)
	tnCocoaWins        = map[uintptr]*tnWebviewCocoa{} // by delegate
	tnCocoaViews       = map[uintptr]*tnWebviewCocoa{} // by WKWebView
	tnCocoaCmds        []tnNativeMenuCmd
	tnCocoaSupers      []*tnObjcSuper
	tnCocoaTarget      uintptr
	tnCocoaClsDelegate uintptr
	tnCocoaClsWindow   uintptr
	tnCocoaClsWebView  uintptr
)

func tnSel(name string) uintptr {
	if sel, ok := tnObjcSels.Load(name); ok {
		return sel.(uintptr)
	}
	sel := tnSelRegisterName(name)
	tnObjcSels.Store(name, sel)
	return sel
}

func tnCls(name string) uintptr { return tnObjcGetClass(name) }

func tnSend(id uintptr, sel string, args ...uintptr) uintptr {
	all := append([]uintptr{id, tnSel(sel)}, args...)
	r, _, _ := purego.SyscallN(tnObjcSend, all...)
	return r
}

// (a BOOL is one byte: the rest of the register is undefined)
func tnSendBool(id uintptr, sel string, args ...uintptr) bool {
	return tnSend(id, sel, args...)&0xff != 0
}

func tnSendSuperclass(self uintptr, cls uintptr, sel string, args ...uintptr) uintptr {
	super := &tnObjcSuper{receiver: self, superclass: tnSend(cls, "superclass")}
	// (held where the collector sees it while C reads it)
	tnCocoaSupers = append(tnCocoaSupers, super)
	all := append([]uintptr{uintptr(unsafe.Pointer(super)), tnSel(sel)}, args...)
	r, _, _ := purego.SyscallN(tnObjcSendSuper, all...)
	tnCocoaSupers = tnCocoaSupers[:len(tnCocoaSupers)-1]
	return r
}

func tnNSBool(v bool) uintptr {
	if v {
		return 1
	}
	return 0
}

func tnNSString(s string) uintptr {
	return tnSendStr(tnCls("NSString"), tnSel("stringWithUTF8String:"), s)
}

func tnGoString(ns uintptr) string {
	if ns == 0 {
		return ""
	}
	return tnSendGetStr(ns, tnSel("UTF8String"))
}

func tnCocoaNew(cls uintptr) uintptr { return tnSend(tnSend(cls, "alloc"), "init") }

func tnCocoaApp() uintptr { return tnSend(tnCls("NSApplication"), "sharedApplication") }

func tnObjcDefine(name string, superclass string, protocols []string, methods []tnObjcMethod) uintptr {
	cls := tnObjcAllocateClassPair(tnCls(superclass), name, 0)
	if cls == 0 {
		return tnCls(name)
	}
	for _, p := range protocols {
		if proto := tnObjcGetProtocol(p); proto != 0 {
			tnClassAddProtocol(cls, proto)
		}
	}
	for _, m := range methods {
		tnClassAddMethod(cls, tnSel(m.sel), purego.NewCallback(m.imp), m.types)
	}
	tnObjcRegisterClassPair(cls)
	return cls
}

func tnCocoaLoad() (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	objc, err := purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return err
	}
	for _, fw := range []string{"Foundation", "AppKit", "WebKit"} {
		if _, err := purego.Dlopen("/System/Library/Frameworks/"+fw+".framework/"+fw, purego.RTLD_NOW|purego.RTLD_GLOBAL); err != nil {
			return err
		}
	}
	system, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return err
	}
	purego.RegisterLibFunc(&tnObjcGetClass, objc, "objc_getClass")
	purego.RegisterLibFunc(&tnObjcGetProtocol, objc, "objc_getProtocol")
	purego.RegisterLibFunc(&tnSelRegisterName, objc, "sel_registerName")
	purego.RegisterLibFunc(&tnObjcAllocateClassPair, objc, "objc_allocateClassPair")
	purego.RegisterLibFunc(&tnObjcRegisterClassPair, objc, "objc_registerClassPair")
	purego.RegisterLibFunc(&tnClassAddMethod, objc, "class_addMethod")
	purego.RegisterLibFunc(&tnClassAddProtocol, objc, "class_addProtocol")
	purego.RegisterLibFunc(&tnObjcPoolPush, objc, "objc_autoreleasePoolPush")
	purego.RegisterLibFunc(&tnObjcPoolPop, objc, "objc_autoreleasePoolPop")
	purego.RegisterLibFunc(&tnDispatchAsyncF, system, "dispatch_async_f")
	if tnDispatchMainQueue, err = purego.Dlsym(system, "_dispatch_main_q"); err != nil {
		return err
	}
	if tnObjcSend, err = purego.Dlsym(objc, "objc_msgSend"); err != nil {
		return err
	}
	if tnObjcSendSuper, err = purego.Dlsym(objc, "objc_msgSendSuper"); err != nil {
		return err
	}
	for _, fptr := range []interface{}{&tnSendStr, &tnSendGetStr, &tnSendRectId, &tnSendWinInit, &tnSendSize, &tnSendPoint, &tnSendFloat, &tnSendGetFloat} {
		purego.RegisterFunc(fptr, tnObjcSend)
	}
	// On x86-64 a struct this large comes back through objc_msgSend_stret
	stret := tnObjcSend
	if runtime.GOARCH == "amd64" {
		if stret, err = purego.Dlsym(objc, "objc_msgSend_stret"); err != nil {
			return err
		}
	}
	purego.RegisterFunc(&tnSendGetRect, stret)
	if tnCls("WKWebView") == 0 {
		return errors.New("WebKit is not available")
	}
	tnCocoaDrain = purego.NewCallback(func(ctx uintptr) { tnCocoaRunQueue() })
	tnCocoaDefineClasses()
	return nil
}

func tnCocoaDefineClasses() {
	tnCocoaClsDelegate = tnObjcDefine("TnWebviewDelegate", "NSObject",
		[]string{"NSWindowDelegate", "WKScriptMessageHandler", "WKURLSchemeHandler"},
		[]tnObjcMethod{
			{"windowShouldClose:", func(self, cmd, sender uintptr) uintptr {
				if b := tnCocoaWins[self]; b != nil && !b.closable && !b.scripted {
					return 0
				}
				return 1
			}, "c@:@"},
			{"windowWillClose:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.gone()
				}
			}, "v@:@"},
			{"windowDidResize:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.resized()
				}
			}, "v@:@"},
			{"windowDidMove:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.moved()
				}
			}, "v@:@"},
			{"windowDidBecomeKey:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					tnCocoaSetMenu(b.menu, b.w)
					b.post(func(w *TnWebviewWindow) {
						w.focused = true
						w.emit("focus", &TnWebviewEvent{event: "focus"})
					})
				}
			}, "v@:@"},
			{"windowDidResignKey:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.post(func(w *TnWebviewWindow) {
						w.focused = false
						w.emit("blur", &TnWebviewEvent{event: "blur"})
					})
				}
			}, "v@:@"},
			{"windowDidMiniaturize:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.post(func(w *TnWebviewWindow) { w.minimized = true })
				}
			}, "v@:@"},
			{"windowDidDeminiaturize:", func(self, cmd, note uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.post(func(w *TnWebviewWindow) { w.minimized = false })
				}
			}, "v@:@"},
			{"userContentController:didReceiveScriptMessage:", func(self, cmd, ucc, message uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					body := tnSend(message, "body")
					if !tnSendBool(body, "isKindOfClass:", tnCls("NSString")) {
						body = tnSend(body, "description")
					}
					text := tnGoString(body)
					b.post(func(w *TnWebviewWindow) {
						if w.webview != nil {
							w.webview.handleIpcMessage(text)
						}
					})
				}
			}, "v@:@@"},
			{"webView:startURLSchemeTask:", func(self, cmd, view, task uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					b.startTask(task)
				}
			}, "v@:@@"},
			{"webView:stopURLSchemeTask:", func(self, cmd, view, task uintptr) {
				if b := tnCocoaWins[self]; b != nil {
					delete(b.tasks, task)
				}
			}, "v@:@@"},
			{"tnMenuClick:", func(self, cmd, sender uintptr) {
				tnCocoaMenuClick(int(tnSend(sender, "tag")))
			}, "v@:@"},
		})
	// A borderless window still takes the keyboard
	tnCocoaClsWindow = tnObjcDefine("TnWebviewNSWindow", "NSWindow", nil, []tnObjcMethod{
		{"canBecomeKeyWindow", func(self, cmd uintptr) uintptr { return 1 }, "c@:"},
		{"canBecomeMainWindow", func(self, cmd uintptr) uintptr { return 1 }, "c@:"},
	})
	// Without devtools the page has no context menu, as with WebView2
	tnCocoaClsWebView = tnObjcDefine("TnWebviewWKWebView", "WKWebView", nil, []tnObjcMethod{
		{"willOpenMenu:withEvent:", func(self, cmd, menu, event uintptr) {
			if b := tnCocoaViews[self]; b != nil && !b.devtools {
				tnSend(menu, "removeAllItems")
				return
			}
			tnSendSuperclass(self, tnCocoaClsWebView, "willOpenMenu:withEvent:", menu, event)
		}, "v@:@@"},
		{"acceptsFirstMouse:", func(self, cmd, event uintptr) uintptr { return 1 }, "c@:@"},
	})
}

// (main thread) Runs what other threads queued
func tnCocoaRunQueue() {
	tnCocoaMu.Lock()
	queue := tnCocoaQueue
	tnCocoaQueue = nil
	tnCocoaMu.Unlock()
	pool := tnObjcPoolPush()
	defer tnObjcPoolPop(pool)
	for _, fn := range queue {
		tnCocoaRun(fn)
	}
}

func tnCocoaRun(fn func()) {
	defer func() {
		if r := recover(); r != nil {
			TnLoopPost(func() { panic(r) })
		}
	}()
	fn()
}

func tnCocoaDo(fn func()) {
	tnCocoaMu.Lock()
	tnCocoaQueue = append(tnCocoaQueue, fn)
	tnCocoaMu.Unlock()
	tnDispatchAsyncF(tnDispatchMainQueue, 0, tnCocoaDrain)
}

func tnCocoaSync(fn func()) {
	done := make(chan struct{})
	tnCocoaDo(func() {
		defer close(done)
		fn()
	})
	<-done
}

// Loads the frameworks and gives the first thread to Cocoa's run loop
func tnCocoaStart() error {
	tnCocoaOnce.Do(func() {
		if tnCocoaErr = tnCocoaLoad(); tnCocoaErr != nil {
			return
		}
		started := make(chan struct{})
		tnOnMainThread(func() {
			pool := tnObjcPoolPush()
			app := tnCocoaApp()
			tnSend(app, "setActivationPolicy:", 0) // NSApplicationActivationPolicyRegular
			tnCocoaTarget = tnCocoaNew(tnCocoaClsDelegate)
			tnCocoaSetMenu(nil, nil)
			tnObjcPoolPop(pool)
			close(started)
			tnSend(app, "run")
		})
		<-started
	})
	return tnCocoaErr
}

// --- macOS menus ---

// Standard actions, sent to the first responder (the webview edits text)
var tnCocoaRoleSelectors = map[string]string{
	"copy": "copy:", "cut": "cut:", "paste": "paste:", "selectall": "selectAll:", "undo": "undo:", "redo": "redo:",
	"minimize": "performMiniaturize:", "close": "performClose:", "maximize": "performZoom:", "zoom": "performZoom:",
	"togglefullscreen": "toggleFullScreen:", "fullscreen": "toggleFullScreen:",
	"hide": "hide:", "hideothers": "hideOtherApplications:", "unhide": "unhideAllApplications:", "about": "orderFrontStandardAboutPanel:",
}

func tnCocoaModMask(mods []string) uintptr {
	mask := uintptr(0)
	for _, m := range mods {
		switch m {
		case "shift":
			mask |= 1 << 17
		case "ctrl":
			mask |= 1 << 18
		case "alt":
			mask |= 1 << 19
		case "cmd":
			mask |= 1 << 20
		}
	}
	return mask
}

// An accelerator's key as an NSMenuItem key equivalent
func tnCocoaKey(key string) string {
	named := map[string]rune{
		"enter": '\\r', "return": '\\r', "tab": '\\t', "space": ' ', "backspace": 0x08, "delete": 0xF728,
		"esc": 0x1b, "escape": 0x1b, "up": 0xF700, "down": 0xF701, "left": 0xF702, "right": 0xF703,
		"home": 0xF729, "end": 0xF72B, "pageup": 0xF72C, "pagedown": 0xF72D, "plus": '+', "minus": '-',
	}
	if r, ok := named[key]; ok {
		return string(r)
	}
	if len(key) >= 2 && key[0] == 'f' {
		if n, err := strconv.Atoi(key[1:]); err == nil && n >= 1 && n <= 35 {
			return string(rune(0xF704 + n - 1))
		}
	}
	return key
}

// cmd >= 0: the item calls back with that tag
func tnCocoaAddItem(menu uintptr, title string, action string, key string, mods []string, cmd int) uintptr {
	sel := uintptr(0)
	if action != "" {
		sel = tnSel(action)
	}
	item := tnSend(tnSend(tnCls("NSMenuItem"), "alloc"), "initWithTitle:action:keyEquivalent:", tnNSString(title), sel, tnNSString(key))
	if mods != nil {
		tnSend(item, "setKeyEquivalentModifierMask:", tnCocoaModMask(mods))
	}
	if cmd >= 0 {
		tnSend(item, "setTarget:", tnCocoaTarget)
		tnSend(item, "setTag:", uintptr(cmd))
	}
	tnSend(menu, "addItem:", item)
	tnSend(item, "release")
	return item
}

func tnCocoaAddSubmenu(menu uintptr, title string, sub uintptr) {
	item := tnCocoaAddItem(menu, title, "", "", nil, -1)
	tnSend(sub, "setTitle:", tnNSString(title))
	tnSend(item, "setSubmenu:", sub)
	tnSend(sub, "release")
}

func tnCocoaBuildMenu(items []*TnWebviewMenuItem, w *TnWebviewWindow) uintptr {
	menu := tnCocoaNew(tnCls("NSMenu"))
	tnSend(menu, "setAutoenablesItems:", 0)
	for _, it := range items {
		if it == nil {
			continue
		}
		if tnNativeIsSeparator(it) {
			tnSend(menu, "addItem:", tnSend(tnCls("NSMenuItem"), "separatorItem"))
			continue
		}
		label := tnNativeMenuLabel(it, "")
		var item uintptr
		if len(it.submenu) > 0 {
			item = tnCocoaAddItem(menu, label, "", "", nil, -1)
			sub := tnCocoaBuildMenu(it.submenu, w)
			tnSend(sub, "setTitle:", tnNSString(label))
			tnSend(item, "setSubmenu:", sub)
			tnSend(sub, "release")
		} else {
			mods, key := tnNativeAccel(it.accelerator, "cmd")
			role := strings.ToLower(it.role)
			if sel := tnCocoaRoleSelectors[role]; sel != "" && it.id == "" {
				item = tnCocoaAddItem(menu, label, sel, tnCocoaKey(key), mods, -1)
			} else {
				tnCocoaCmds = append(tnCocoaCmds, tnNativeMenuCmd{w: w, id: it.id, role: role})
				item = tnCocoaAddItem(menu, label, "tnMenuClick:", tnCocoaKey(key), mods, len(tnCocoaCmds)-1)
			}
		}
		tnSend(item, "setEnabled:", tnNSBool(it.enabled))
	}
	return menu
}

// The menu bar: the app menu (Hide, Quit), the program's menus, and an Edit
// menu unless it has one (the webview's copy and paste shortcuts come from it)
func tnCocoaSetMenu(items []*TnWebviewMenuItem, w *TnWebviewWindow) {
	tnCocoaCmds = tnCocoaCmds[:0]
	name := tnGoString(tnSend(tnSend(tnCls("NSProcessInfo"), "processInfo"), "processName"))
	bar := tnCocoaNew(tnCls("NSMenu"))
	appMenu := tnCocoaNew(tnCls("NSMenu"))
	tnCocoaAddItem(appMenu, "Hide "+name, "hide:", "h", []string{"cmd"}, -1)
	tnCocoaAddItem(appMenu, "Hide Others", "hideOtherApplications:", "h", []string{"cmd", "alt"}, -1)
	tnCocoaAddItem(appMenu, "Show All", "unhideAllApplications:", "", nil, -1)
	tnSend(appMenu, "addItem:", tnSend(tnCls("NSMenuItem"), "separatorItem"))
	tnCocoaCmds = append(tnCocoaCmds, tnNativeMenuCmd{w: w, role: "quit"})
	tnCocoaAddItem(appMenu, "Quit "+name, "tnMenuClick:", "q", []string{"cmd"}, len(tnCocoaCmds)-1)
	tnCocoaAddSubmenu(bar, name, appMenu)
	hasEdit := false
	for _, it := range items {
		if it != nil && strings.EqualFold(tnNativeMenuLabel(it, ""), "edit") {
			hasEdit = true
		}
	}
	addEdit := func() {
		edit := tnCocoaNew(tnCls("NSMenu"))
		tnCocoaAddItem(edit, "Undo", "undo:", "z", []string{"cmd"}, -1)
		tnCocoaAddItem(edit, "Redo", "redo:", "z", []string{"cmd", "shift"}, -1)
		tnSend(edit, "addItem:", tnSend(tnCls("NSMenuItem"), "separatorItem"))
		tnCocoaAddItem(edit, "Cut", "cut:", "x", []string{"cmd"}, -1)
		tnCocoaAddItem(edit, "Copy", "copy:", "c", []string{"cmd"}, -1)
		tnCocoaAddItem(edit, "Paste", "paste:", "v", []string{"cmd"}, -1)
		tnCocoaAddItem(edit, "Select All", "selectAll:", "a", []string{"cmd"}, -1)
		tnCocoaAddSubmenu(bar, "Edit", edit)
	}
	for i, it := range items {
		if it == nil || tnNativeIsSeparator(it) {
			continue
		}
		label := tnNativeMenuLabel(it, "")
		if len(it.submenu) > 0 {
			tnCocoaAddSubmenu(bar, label, tnCocoaBuildMenu(it.submenu, w))
		} else {
			// A bare item on the bar: a menu of its own
			tnCocoaAddSubmenu(bar, label, tnCocoaBuildMenu([]*TnWebviewMenuItem{it}, w))
		}
		// The Edit menu follows File, as on every Mac
		if i == 0 && !hasEdit && strings.EqualFold(label, "file") {
			addEdit()
			hasEdit = true
		}
	}
	if !hasEdit {
		addEdit()
	}
	tnSend(tnCocoaApp(), "setMainMenu:", bar)
	tnSend(bar, "release")
}

func tnCocoaMenuClick(tag int) {
	if tag < 0 || tag >= len(tnCocoaCmds) {
		return
	}
	cmd := tnCocoaCmds[tag]
	if cmd.id != "" && cmd.w != nil {
		w, id := cmd.w, cmd.id
		TnLoopPost(func() {
			w.app.emit("custom-menu-click", &TnWebviewEvent{
				event:           "custom-menu-click",
				customMenuEvent: &TnWebviewCustomMenuEvent{id: id, windowId: w.windowId},
			})
		})
	}
	if cmd.role == "quit" {
		if cmd.w != nil {
			app := cmd.w.app
			TnLoopPost(func() { app.exit() })
		}
		return
	}
	if sel := tnCocoaRoleSelectors[cmd.role]; sel != "" {
		tnSend(tnCocoaApp(), "sendAction:to:from:", tnSel(sel), 0, 0)
	}
}

// --- macOS window ---

type tnWebviewCocoa struct {
	w           *TnWebviewWindow
	closedFn    func()
	win         uintptr
	view        uintptr
	delegate    uintptr
	ucc         uintptr
	devtools    bool
	decorated   bool
	resizable   bool
	closable    bool
	minimizable bool
	scripted    bool
	done        bool
	menu        []*TnWebviewMenuItem
	tasks       map[uintptr]bool
}

func tnWebviewOpenCocoa(w *TnWebviewWindow, closed func()) tnWebviewBackend {
	o := tnNativeOptions(w, "window.webkit.messageHandlers.tnipc.postMessage")
	b := &tnWebviewCocoa{
		w:           w,
		closedFn:    closed,
		devtools:    o.devtools,
		decorated:   o.decorated,
		resizable:   o.resizable,
		closable:    o.closable,
		minimizable: o.minimizable,
		menu:        o.menu,
		tasks:       map[uintptr]bool{},
	}
	tnCocoaDo(func() { b.create(o) })
	return b
}

func tnCocoaStyle(decorated, closable, minimizable, resizable bool) uint64 {
	style := uint64(0) // NSWindowStyleMaskBorderless
	if decorated {
		style |= 1 // Titled
		if closable {
			style |= 2
		}
		if minimizable {
			style |= 4
		}
	}
	if resizable {
		style |= 8
	}
	return style
}

// The top of the screen with the menu bar: Cocoa's y grows upward from its bottom
func tnCocoaScreenTop() float64 {
	screens := tnSend(tnCls("NSScreen"), "screens")
	if screens == 0 || tnSend(screens, "count") == 0 {
		return 0
	}
	f := tnSendGetRect(tnSend(screens, "objectAtIndex:", 0), tnSel("frame"))
	return f.Y + f.H
}

func (b *tnWebviewCocoa) create(o tnNativeWinOpts) {
	scale := 1.0
	if screen := tnSend(tnCls("NSScreen"), "mainScreen"); screen != 0 {
		scale = tnSendGetFloat(screen, tnSel("backingScaleFactor"))
	}
	width, height := float64(o.width), float64(o.height)
	if !o.logical && scale > 0 {
		width, height = width/scale, height/scale
	}
	style := tnCocoaStyle(o.decorated, o.closable, o.minimizable, o.resizable)
	win := tnSendWinInit(tnSend(tnCocoaClsWindow, "alloc"), tnSel("initWithContentRect:styleMask:backing:defer:"), tnNSRect{0, 0, width, height}, style, 2, false)
	if win == 0 {
		TnLoopPost(func() {
			panic(TnNodeError("Error", "ERR_WEBVIEW_CREATE", "Could not create the window"))
		})
		b.done = true
		b.closedFn()
		return
	}
	b.win = win
	tnSend(win, "setReleasedWhenClosed:", 0)
	tnSend(win, "setTitle:", tnNSString(o.title))
	b.delegate = tnCocoaNew(tnCocoaClsDelegate)
	tnCocoaWins[b.delegate] = b

	config := tnCocoaNew(tnCls("WKWebViewConfiguration"))
	b.ucc = tnSend(config, "userContentController")
	tnSend(b.ucc, "addScriptMessageHandler:name:", b.delegate, tnNSString("tnipc"))
	for _, js := range o.scripts {
		b.addScript(js)
	}
	if o.devtools {
		yes := tnSend(tnCls("NSNumber"), "numberWithBool:", 1)
		tnSend(tnSend(config, "preferences"), "setValue:forKey:", yes, tnNSString("developerExtrasEnabled"))
	}
	for _, scheme := range o.protocols {
		// (WebKit throws for the schemes it handles itself)
		if !tnSendBool(tnCls("WKWebView"), "handlesURLScheme:", tnNSString(scheme)) {
			tnSend(config, "setURLSchemeHandler:forURLScheme:", b.delegate, tnNSString(scheme))
		}
	}
	bounds := tnSendGetRect(tnSend(win, "contentView"), tnSel("bounds"))
	view := tnSendRectId(tnSend(tnCocoaClsWebView, "alloc"), tnSel("initWithFrame:configuration:"), bounds, config)
	tnSend(config, "release")
	b.view = view
	tnCocoaViews[view] = b
	tnSend(view, "setAutoresizingMask:", 2|16) // NSViewWidthSizable | NSViewHeightSizable
	if o.devtools && tnSendBool(view, "respondsToSelector:", tnSel("setInspectable:")) {
		tnSend(view, "setInspectable:", 1)
	}
	tnSend(win, "setContentView:", view)
	tnSend(win, "setDelegate:", b.delegate)

	if !o.maximizable {
		tnSend(tnSend(win, "standardWindowButton:", 2), "setEnabled:", 0) // NSWindowZoomButton
	}
	if o.alwaysOnTop {
		tnSend(win, "setLevel:", 3) // NSFloatingWindowLevel
	} else if o.alwaysOnBottom {
		tnSend(win, "setLevel:", ^uintptr(0)) // below NSNormalWindowLevel
	}
	if o.contentProtection {
		tnSend(win, "setSharingType:", 0) // NSWindowSharingNone
	}
	if o.hasPos {
		b.moveTo(float64(o.x), float64(o.y), o.logical)
	} else {
		tnSend(win, "center")
	}
	if o.html != "" {
		b.loadHtml(o.html)
	} else if o.url != "" {
		b.loadUrl(o.url)
	}
	if o.visible {
		if o.focused {
			tnSend(win, "makeKeyAndOrderFront:", 0)
			tnSend(tnCocoaApp(), "activateIgnoringOtherApps:", 1)
		} else {
			tnSend(win, "orderFront:", 0)
		}
		if o.maximized {
			tnSend(win, "zoom:", 0)
		}
		if o.fullscreen >= 0 {
			tnSend(win, "toggleFullScreen:", 0)
		}
	}
	if !o.focused || !o.visible {
		tnCocoaSetMenu(o.menu, b.w)
	}
}

func (b *tnWebviewCocoa) addScript(js string) {
	// WKUserScriptInjectionTimeAtDocumentStart, main frame only
	script := tnSend(tnSend(tnCls("WKUserScript"), "alloc"), "initWithSource:injectionTime:forMainFrameOnly:", tnNSString(js), 0, 1)
	tnSend(b.ucc, "addUserScript:", script)
	tnSend(script, "release")
}

func (b *tnWebviewCocoa) loadUrl(target string) {
	url := tnSend(tnCls("NSURL"), "URLWithString:", tnNSString(target))
	if url != 0 {
		tnSend(b.view, "loadRequest:", tnSend(tnCls("NSURLRequest"), "requestWithURL:", url))
	}
}

func (b *tnWebviewCocoa) loadHtml(html string) {
	tnSend(b.view, "loadHTMLString:baseURL:", tnNSString(html), 0)
}

func (b *tnWebviewCocoa) scale() float64 {
	if s := tnSendGetFloat(b.win, tnSel("backingScaleFactor")); s > 0 {
		return s
	}
	return 1
}

func (b *tnWebviewCocoa) moveTo(x, y float64, logical bool) {
	if !logical {
		s := b.scale()
		x, y = x/s, y/s
	}
	tnSendPoint(b.win, tnSel("setFrameTopLeftPoint:"), tnNSPoint{x, tnCocoaScreenTop() - y})
}

func (b *tnWebviewCocoa) topLeft() (float64, float64) {
	f := tnSendGetRect(b.win, tnSel("frame"))
	return f.X, tnCocoaScreenTop() - (f.Y + f.H)
}

func (b *tnWebviewCocoa) restyle() {
	style := tnCocoaStyle(b.decorated, b.closable, b.minimizable, b.resizable)
	if tnSend(b.win, "styleMask")&(1<<14) != 0 {
		style |= 1 << 14 // NSWindowStyleMaskFullScreen
	}
	tnSend(b.win, "setStyleMask:", uintptr(style))
}

// (main thread) Hands a window change to the program
func (b *tnWebviewCocoa) post(fn func(w *TnWebviewWindow)) {
	w := b.w
	TnLoopPost(func() { fn(w) })
}

func (b *tnWebviewCocoa) resized() {
	s := b.scale()
	r := tnSendGetRect(tnSend(b.win, "contentView"), tnSel("frame"))
	pw, ph := r.W*s, r.H*s
	zoomed := tnSendBool(b.win, "isZoomed")
	b.post(func(w *TnWebviewWindow) {
		w.width, w.height = uint(pw), uint(ph)
		w.maximized = zoomed
		w.emit("resize", &TnWebviewEvent{event: "resize", width: pw, height: ph})
	})
}

func (b *tnWebviewCocoa) moved() {
	s := b.scale()
	x, y := b.topLeft()
	px, py := x*s, y*s
	b.post(func(w *TnWebviewWindow) {
		w.x, w.y = int(px), int(py)
		w.emit("move", &TnWebviewEvent{event: "move", x: px, y: py})
	})
}

// (main thread) The window is closing
func (b *tnWebviewCocoa) gone() {
	if b.done {
		return
	}
	b.done = true
	tnSend(b.ucc, "removeScriptMessageHandlerForName:", tnNSString("tnipc"))
	tnSend(b.win, "setDelegate:", 0)
	delete(tnCocoaWins, b.delegate)
	delete(tnCocoaViews, b.view)
	tnSend(b.view, "autorelease")
	tnSend(b.win, "autorelease")
	tnSend(b.delegate, "autorelease")
	b.closedFn()
}

// (main thread) A request for a custom scheme: answered by the program's handler
func (b *tnWebviewCocoa) startTask(task uintptr) {
	request := tnSend(task, "request")
	url := tnSend(request, "URL")
	uri := tnGoString(tnSend(url, "absoluteString"))
	scheme := strings.ToLower(tnGoString(tnSend(url, "scheme")))
	method := tnGoString(tnSend(request, "HTTPMethod"))
	if method == "" {
		method = "GET"
	}
	tnSend(task, "retain")
	tnSend(url, "retain")
	b.tasks[task] = true
	w := b.w
	go func() {
		res := w.handleProtocolRequest(scheme, uri, method)
		tnCocoaDo(func() { b.finishTask(task, url, res) })
	}()
}

func (b *tnWebviewCocoa) finishTask(task uintptr, url uintptr, res tnWebviewProtocolResp) {
	defer tnSend(task, "release")
	defer tnSend(url, "release")
	// (WebKit throws for a task it stopped)
	if !b.tasks[task] {
		return
	}
	delete(b.tasks, task)
	headers := tnSend(tnCls("NSMutableDictionary"), "dictionary")
	for _, kv := range tnNativeHeaders(res.headers) {
		tnSend(headers, "setObject:forKey:", tnNSString(kv[1]), tnNSString(kv[0]))
	}
	response := tnSend(tnSend(tnCls("NSHTTPURLResponse"), "alloc"), "initWithURL:statusCode:HTTPVersion:headerFields:", url, uintptr(res.statusCode), tnNSString("HTTP/1.1"), headers)
	tnSend(task, "didReceiveResponse:", response)
	tnSend(response, "release")
	data := tnSend(tnCls("NSData"), "data")
	if len(res.body) > 0 {
		data = tnSend(tnCls("NSData"), "dataWithBytes:length:", uintptr(unsafe.Pointer(&res.body[0])), uintptr(len(res.body)))
		runtime.KeepAlive(res.body)
	}
	tnSend(task, "didReceiveData:", data)
	tnSend(task, "didFinish")
}

// Runs fn on the main thread while the window is open
func (b *tnWebviewCocoa) do(fn func()) {
	tnCocoaDo(func() {
		if b.win != 0 && !b.done {
			fn()
		}
	})
}

func (b *tnWebviewCocoa) sync(fn func()) bool {
	ran := false
	tnCocoaSync(func() {
		if b.win != 0 && !b.done {
			fn()
			ran = true
		}
	})
	return ran
}

func (b *tnWebviewCocoa) navigate(url string) {
	target := tnNativeRevert(b.w, url)
	b.do(func() { b.loadUrl(target) })
}
func (b *tnWebviewCocoa) setHtml(html string) { b.do(func() { b.loadHtml(html) }) }
func (b *tnWebviewCocoa) eval(js string) {
	b.do(func() { tnSend(b.view, "evaluateJavaScript:completionHandler:", tnNSString(js), 0) })
}
func (b *tnWebviewCocoa) initScript(js string) { b.do(func() { b.addScript(js) }) }
func (b *tnWebviewCocoa) reload()              { b.do(func() { tnSend(b.view, "reload") }) }
func (b *tnWebviewCocoa) setTitle(title string) {
	b.do(func() { tnSend(b.win, "setTitle:", tnNSString(title)) })
}
func (b *tnWebviewCocoa) setMenu(items []*TnWebviewMenuItem) {
	b.do(func() {
		b.menu = items
		if tnSendBool(b.win, "isKeyWindow") {
			tnCocoaSetMenu(items, b.w)
		}
	})
}

// A scheme's handler is part of the webview's configuration, fixed once it opens
func (b *tnWebviewCocoa) registerProtocol(scheme string) {}
func (b *tnWebviewCocoa) setVisible(visible bool) {
	b.do(func() {
		if visible {
			tnSend(b.win, "orderFront:", 0)
		} else {
			tnSend(b.win, "orderOut:", 0)
		}
	})
}
func (b *tnWebviewCocoa) focus() {
	b.do(func() {
		tnSend(b.win, "makeKeyAndOrderFront:", 0)
		tnSend(tnCocoaApp(), "activateIgnoringOtherApps:", 1)
	})
}
func (b *tnWebviewCocoa) setMaximized(v bool) {
	b.do(func() {
		if tnSendBool(b.win, "isZoomed") != v {
			tnSend(b.win, "zoom:", 0)
		}
	})
}
func (b *tnWebviewCocoa) setMinimized(v bool) {
	b.do(func() {
		if v {
			tnSend(b.win, "miniaturize:", 0)
		} else {
			tnSend(b.win, "deminiaturize:", 0)
		}
	})
}
func (b *tnWebviewCocoa) setResizable(v bool) {
	b.do(func() {
		b.resizable = v
		b.restyle()
	})
}
func (b *tnWebviewCocoa) setDecorations(v bool) {
	b.do(func() {
		b.decorated = v
		b.restyle()
	})
}
func (b *tnWebviewCocoa) setClosable(v bool) {
	b.do(func() {
		b.closable = v
		b.restyle()
	})
}
func (b *tnWebviewCocoa) setMaximizable(v bool) {
	b.do(func() { tnSend(tnSend(b.win, "standardWindowButton:", 2), "setEnabled:", tnNSBool(v)) })
}
func (b *tnWebviewCocoa) setMinimizable(v bool) {
	b.do(func() {
		b.minimizable = v
		b.restyle()
	})
}
func (b *tnWebviewCocoa) setAlwaysOnTop(v bool) {
	b.do(func() {
		level := uintptr(0)
		if v {
			level = 3
		}
		tnSend(b.win, "setLevel:", level)
	})
}
func (b *tnWebviewCocoa) setAlwaysOnBottom(v bool) {
	b.do(func() {
		level := uintptr(0)
		if v {
			level = ^uintptr(0)
		}
		tnSend(b.win, "setLevel:", level)
	})
}
func (b *tnWebviewCocoa) setContentProtection(v bool) {
	b.do(func() {
		sharing := uintptr(1) // NSWindowSharingReadOnly
		if v {
			sharing = 0
		}
		tnSend(b.win, "setSharingType:", sharing)
	})
}

// Every window of a Mac app is in the Dock's one entry
func (b *tnWebviewCocoa) setSkipTaskbar(skip bool) {}
func (b *tnWebviewCocoa) setEnable(v bool) {
	b.do(func() { tnSend(b.win, "setIgnoresMouseEvents:", tnNSBool(!v)) })
}
func (b *tnWebviewCocoa) setFullscreen(ft int) {
	b.do(func() {
		full := tnSend(b.win, "styleMask")&(1<<14) != 0
		if full != (ft >= 0) {
			tnSend(b.win, "toggleFullScreen:", 0)
		}
	})
}
func (b *tnWebviewCocoa) points(width uint, height uint, logical bool) tnNSSize {
	size := tnNSSize{float64(width), float64(height)}
	if !logical {
		s := b.scale()
		size = tnNSSize{size.W / s, size.H / s}
	}
	return size
}
func (b *tnWebviewCocoa) setSize(width uint, height uint, logical bool) {
	b.do(func() { tnSendSize(b.win, tnSel("setContentSize:"), b.points(width, height, logical)) })
}
func (b *tnWebviewCocoa) setMinSize(width uint, height uint, logical bool) {
	b.do(func() { tnSendSize(b.win, tnSel("setContentMinSize:"), b.points(width, height, logical)) })
}
func (b *tnWebviewCocoa) setMaxSize(width uint, height uint, logical bool) {
	b.do(func() {
		size := b.points(width, height, logical)
		if width == 0 || height == 0 {
			size = tnNSSize{math.MaxFloat32, math.MaxFloat32}
		}
		tnSendSize(b.win, tnSel("setContentMaxSize:"), size)
	})
}
func (b *tnWebviewCocoa) getInnerSize(logical bool) (float64, float64) {
	width, height := float64(b.w.width), float64(b.w.height)
	b.sync(func() {
		r := tnSendGetRect(tnSend(b.win, "contentView"), tnSel("frame"))
		width, height = r.W, r.H
		if !logical {
			s := b.scale()
			width, height = width*s, height*s
		}
	})
	return width, height
}
func (b *tnWebviewCocoa) getOuterSize(logical bool) (float64, float64) {
	width, height := float64(b.w.width), float64(b.w.height)
	b.sync(func() {
		r := tnSendGetRect(b.win, tnSel("frame"))
		width, height = r.W, r.H
		if !logical {
			s := b.scale()
			width, height = width*s, height*s
		}
	})
	return width, height
}
func (b *tnWebviewCocoa) setPosition(x int, y int, logical bool) {
	b.do(func() { b.moveTo(float64(x), float64(y), logical) })
}
func (b *tnWebviewCocoa) getPosition(logical bool) (float64, float64) {
	x, y := float64(b.w.x), float64(b.w.y)
	b.sync(func() {
		x, y = b.topLeft()
		if !logical {
			s := b.scale()
			x, y = x*s, y*s
		}
	})
	return x, y
}
func (b *tnWebviewCocoa) center() { b.do(func() { tnSend(b.win, "center") }) }
func (b *tnWebviewCocoa) scaleFactor() float64 {
	s := 1.0
	b.sync(func() { s = b.scale() })
	return s
}
func (b *tnWebviewCocoa) startDragging() {
	b.do(func() {
		if event := tnSend(tnCocoaApp(), "currentEvent"); event != 0 {
			tnSend(b.win, "performWindowDragWithEvent:", event)
		}
	})
}
func (b *tnWebviewCocoa) requestRedraw() {
	b.do(func() { tnSend(tnSend(b.win, "contentView"), "setNeedsDisplay:", 1) })
}
func (b *tnWebviewCocoa) setZoom(scale float64) {
	b.do(func() {
		if tnSendBool(b.view, "respondsToSelector:", tnSel("setPageZoom:")) {
			tnSendFloat(b.view, tnSel("setPageZoom:"), scale)
			return
		}
		tnSend(b.view, "evaluateJavaScript:completionHandler:", tnNSString(fmt.Sprintf("document.documentElement.style.zoom=%g", scale)), 0)
	})
}
func (b *tnWebviewCocoa) setWebviewVisibility(visible bool) {
	b.do(func() { tnSend(b.view, "setHidden:", tnNSBool(!visible)) })
}
func (b *tnWebviewCocoa) focusWebview() {
	b.do(func() { tnSend(b.win, "makeFirstResponder:", b.view) })
}
func (b *tnWebviewCocoa) openFileDialog(opts interface{}) []string {
	return tnCocoaOpenPanel(tnNativeDialogOptions(opts))
}
func (b *tnWebviewCocoa) close() {
	b.do(func() {
		b.scripted = true
		tnSend(b.win, "close")
	})
}

func tnCocoaOpenPanel(d tnNativeDialog) []string {
	out := []string{}
	tnCocoaSync(func() {
		panel := tnSend(tnCls("NSOpenPanel"), "openPanel")
		tnSend(panel, "setCanChooseFiles:", 1)
		tnSend(panel, "setCanChooseDirectories:", 0)
		tnSend(panel, "setAllowsMultipleSelection:", tnNSBool(d.multiple))
		if d.title != "" {
			tnSend(panel, "setMessage:", tnNSString(d.title))
		}
		if d.dir != "" {
			tnSend(panel, "setDirectoryURL:", tnSend(tnCls("NSURL"), "fileURLWithPath:", tnNSString(d.dir)))
		}
		types := tnSend(tnCls("NSMutableArray"), "array")
		anyType := false
		for _, f := range d.filters {
			for _, ext := range f.extensions {
				if ext == "*" || ext == "" {
					anyType = true
				} else {
					tnSend(types, "addObject:", tnNSString(ext))
				}
			}
		}
		if !anyType && tnSend(types, "count") > 0 {
			tnSend(panel, "setAllowedFileTypes:", types)
		}
		tnSend(tnCocoaApp(), "activateIgnoringOtherApps:", 1)
		if tnSend(panel, "runModal") != 1 { // NSModalResponseOK
			return
		}
		urls := tnSend(panel, "URLs")
		count := tnSend(urls, "count")
		for i := uintptr(0); i < count; i++ {
			out = append(out, tnGoString(tnSend(tnSend(urls, "objectAtIndex:", i), "path")))
		}
	})
	return out
}

func tnWebviewOpenFileDialog(_ uintptr, opts interface{}) []string {
	d := tnNativeDialogOptions(opts)
	if tnCocoaStart() != nil {
		return []string{}
	}
	return tnCocoaOpenPanel(d)
}

func tnWebviewOpen(w *TnWebviewWindow, closed func()) tnWebviewBackend {
	if os.Getenv("TYPENATIVE_WEBVIEW") != "browser" && tnCocoaStart() == nil {
		return tnWebviewOpenCocoa(w, closed)
	}
	return tnWebviewOpenBrowser(w, closed)
}`;

// Linux: WebKitGTK in a GtkWindow
const webviewGtk = `// --- Linux: WebKitGTK (GTK 3: webkit2gtk 4.1 or 4.0) in a GtkWindow ---

type tnGdkGeometry struct {
	minWidth   int32
	minHeight  int32
	maxWidth   int32
	maxHeight  int32
	baseWidth  int32
	baseHeight int32
	widthInc   int32
	heightInc  int32
	minAspect  float64
	maxAspect  float64
	winGravity int32
	_          int32
}

type tnGdkRect struct{ x, y, width, height int32 }

type tnGValue struct {
	gtype uint64
	data  [2]uint64
}

var (
	tnGtkOnce  sync.Once
	tnGtkErr   error
	tnGtkMu    sync.Mutex
	tnGtkQueue []func()

	// (GTK thread only)
	tnGtkWins    = map[uintptr]*tnWebviewGtk{}
	tnGtkNextId  uintptr
	tnGtkCmds    = map[uintptr]tnNativeMenuCmd{}
	tnGtkNextCmd uintptr

	tnGtkCbDrain, tnGtkCbDelete, tnGtkCbDestroy, tnGtkCbConfigure, tnGtkCbState uintptr
	tnGtkCbFocusIn, tnGtkCbFocusOut, tnGtkCbMessage, tnGtkCbScheme, tnGtkCbMenu   uintptr
	tnGtkCbContextMenu, tnGFreePtr                                               uintptr

	tnGIdleAdd             func(fn uintptr, data uintptr) uint32
	tnGSignalConnect       func(instance uintptr, signal string, handler uintptr, data uintptr, destroy uintptr, flags uint32) uint64
	tnGObjectRef           func(obj uintptr) uintptr
	tnGObjectUnref         func(obj uintptr)
	tnGFree                func(p uintptr)
	tnGMalloc              func(n uint64) uintptr
	tnGSlistFree           func(list uintptr)
	tnGObjectNewWithProps  func(gtype uint64, n uint32, names uintptr, values uintptr) uintptr
	tnGValueInit           func(v uintptr, gtype uint64) uintptr
	tnGValueSetString      func(v uintptr, s string)
	tnGValueUnset          func(v uintptr)
	tnGMemoryStreamNewData func(data uintptr, length int64, destroy uintptr) uintptr

	tnGtkInitCheck          func(argc uintptr, argv uintptr) bool
	tnGtkMain               func()
	tnGtkWindowNew          func(kind int32) uintptr
	tnGtkWindowSetTitle     func(w uintptr, title string)
	tnGtkWindowDefaultSize  func(w uintptr, width int32, height int32)
	tnGtkWindowResize       func(w uintptr, width int32, height int32)
	tnGtkWindowMove         func(w uintptr, x int32, y int32)
	tnGtkWindowGetSize      func(w uintptr, width *int32, height *int32)
	tnGtkWindowGetPosition  func(w uintptr, x *int32, y *int32)
	tnGtkWindowSetResizable func(w uintptr, v bool)
	tnGtkWindowSetDecorated func(w uintptr, v bool)
	tnGtkWindowSetDeletable func(w uintptr, v bool)
	tnGtkWindowKeepAbove    func(w uintptr, v bool)
	tnGtkWindowKeepBelow    func(w uintptr, v bool)
	tnGtkWindowSkipTaskbar  func(w uintptr, v bool)
	tnGtkWindowMaximize     func(w uintptr)
	tnGtkWindowUnmaximize   func(w uintptr)
	tnGtkWindowIconify      func(w uintptr)
	tnGtkWindowDeiconify    func(w uintptr)
	tnGtkWindowFullscreen   func(w uintptr)
	tnGtkWindowUnfullscreen func(w uintptr)
	tnGtkWindowPresent      func(w uintptr)
	tnGtkWindowClose        func(w uintptr)
	tnGtkWindowSetPosition  func(w uintptr, pos int32)
	tnGtkWindowGeometry     func(w uintptr, widget uintptr, geometry *tnGdkGeometry, mask uint32)
	tnGtkWindowMoveDrag     func(w uintptr, button int32, x int32, y int32, time uint32)
	tnGtkWindowAddAccel     func(w uintptr, group uintptr)
	tnGtkWidgetShowAll      func(w uintptr)
	tnGtkWidgetHide         func(w uintptr)
	tnGtkWidgetDestroy      func(w uintptr)
	tnGtkWidgetGrabFocus    func(w uintptr)
	tnGtkWidgetQueueDraw    func(w uintptr)
	tnGtkWidgetSetSensitive func(w uintptr, v bool)
	tnGtkWidgetSetVisible   func(w uintptr, v bool)
	tnGtkWidgetScale        func(w uintptr) int32
	tnGtkWidgetGetWindow    func(w uintptr) uintptr
	tnGtkWidgetAddAccel     func(w uintptr, signal string, group uintptr, key uint32, mods uint32, flags uint32)
	tnGtkBoxNew             func(orientation int32, spacing int32) uintptr
	tnGtkBoxPackStart       func(box uintptr, child uintptr, expand bool, fill bool, padding uint32)
	tnGtkBoxReorderChild    func(box uintptr, child uintptr, position int32)
	tnGtkContainerAdd       func(container uintptr, widget uintptr)
	tnGtkMenuBarNew         func() uintptr
	tnGtkMenuNew            func() uintptr
	tnGtkSeparatorItemNew   func() uintptr
	tnGtkMenuItemNew        func(label string) uintptr
	tnGtkMenuItemSubmenu    func(item uintptr, menu uintptr)
	tnGtkMenuShellAppend    func(shell uintptr, item uintptr)
	tnGtkAccelGroupNew      func() uintptr
	tnGtkAcceleratorParse   func(accel string, key *uint32, mods *uint32)
	tnGtkCurrentEventTime   func() uint32
	tnGtkFileChooserNew     func(title string, parent uintptr, action int32, accept string, cancel string) uintptr
	tnGtkNativeDialogRun    func(dialog uintptr) int32
	tnGtkChooserMultiple    func(chooser uintptr, v bool)
	tnGtkChooserFolder      func(chooser uintptr, dir string) bool
	tnGtkChooserFilenames   func(chooser uintptr) uintptr
	tnGtkChooserAddFilter   func(chooser uintptr, filter uintptr)
	tnGtkFileFilterNew      func() uintptr
	tnGtkFileFilterName     func(filter uintptr, name string)
	tnGtkFileFilterPattern  func(filter uintptr, pattern string)

	tnGdkDisplayDefault  func() uintptr
	tnGdkDisplaySeat     func(display uintptr) uintptr
	tnGdkSeatPointer     func(seat uintptr) uintptr
	tnGdkDevicePosition  func(device uintptr, screen uintptr, x *int32, y *int32)
	tnGdkMonitorAtWindow func(display uintptr, window uintptr) uintptr
	tnGdkMonitorWorkarea func(monitor uintptr, rect *tnGdkRect)
	tnGdkFrameExtents    func(window uintptr, rect *tnGdkRect)

	tnWebkitDataManagerType  func() uint64
	tnWebkitContextNew       func() uintptr
	tnWebkitContextWithData  func(manager uintptr) uintptr
	tnWebkitRegisterScheme   func(ctx uintptr, scheme string, cb uintptr, data uintptr, destroy uintptr)
	tnWebkitSecurityManager  func(ctx uintptr) uintptr
	tnWebkitSchemeSecure     func(sm uintptr, scheme string)
	tnWebkitSchemeCors       func(sm uintptr, scheme string)
	tnWebkitViewNew          func(ctx uintptr) uintptr
	tnWebkitViewContent      func(view uintptr) uintptr
	tnWebkitRegisterHandler  func(ucm uintptr, name string) bool
	tnWebkitUserScriptNew    func(source string, frames int32, at int32, allow uintptr, block uintptr) uintptr
	tnWebkitAddScript        func(ucm uintptr, script uintptr)
	tnWebkitUserScriptUnref  func(script uintptr)
	tnWebkitLoadUri          func(view uintptr, uri string)
	tnWebkitLoadHtml         func(view uintptr, html string, base uintptr)
	tnWebkitEvaluate         func(view uintptr, js string, length int64, world uintptr, source uintptr, cancel uintptr, cb uintptr, data uintptr)
	tnWebkitRunJs            func(view uintptr, js string, cancel uintptr, cb uintptr, data uintptr)
	tnWebkitReload           func(view uintptr)
	tnWebkitSetZoom          func(view uintptr, zoom float64)
	tnWebkitSettings         func(view uintptr) uintptr
	tnWebkitDeveloperExtras  func(settings uintptr, v bool)
	tnWebkitEditingCommand   func(view uintptr, command string)
	tnWebkitJsResultValue    func(result uintptr) uintptr
	tnJscValueToString       func(value uintptr) uintptr
	tnWebkitRequestUri       func(req uintptr) string
	tnWebkitRequestScheme    func(req uintptr) string
	tnWebkitRequestMethod    func(req uintptr) string
	tnWebkitRequestFinish    func(req uintptr, stream uintptr, length int64, mime string)
	tnWebkitResponseNew      func(stream uintptr, length int64) uintptr
	tnWebkitResponseStatus   func(resp uintptr, code uint32, reason uintptr)
	tnWebkitResponseType     func(resp uintptr, mime string)
	tnWebkitResponseHeaders  func(resp uintptr, headers uintptr)
	tnWebkitRequestFinishRes func(req uintptr, resp uintptr)
	tnSoupHeadersNew         func(kind int32) uintptr
	tnSoupHeadersAppend      func(headers uintptr, name string, value string)
)

// A C string, copied
func tnGtkGoString(p uintptr) string {
	if p == 0 {
		return ""
	}
	n := 0
	for *(*byte)(unsafe.Add(unsafe.Pointer(p), n)) != 0 {
		n++
	}
	return string(unsafe.Slice((*byte)(unsafe.Pointer(p)), n))
}

func tnGtkLoad() (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	var lib uintptr
	for _, name := range []string{"libwebkit2gtk-4.1.so.0", "libwebkit2gtk-4.0.so.37"} {
		if lib, err = purego.Dlopen(name, purego.RTLD_NOW|purego.RTLD_GLOBAL); err == nil {
			break
		}
	}
	if err != nil {
		return errors.New("WebKitGTK is not installed (libwebkit2gtk-4.1 or 4.0)")
	}
	// (GTK, GDK, GLib, JavaScriptCore and libsoup: found through WebKitGTK's dependencies)
	need := func(fptr interface{}, name string) { purego.RegisterLibFunc(fptr, lib, name) }
	maybe := func(fptr interface{}, name string) {
		if sym, err := purego.Dlsym(lib, name); err == nil && sym != 0 {
			purego.RegisterFunc(fptr, sym)
		}
	}
	need(&tnGIdleAdd, "g_idle_add")
	need(&tnGSignalConnect, "g_signal_connect_data")
	need(&tnGObjectRef, "g_object_ref")
	need(&tnGObjectUnref, "g_object_unref")
	need(&tnGFree, "g_free")
	need(&tnGMalloc, "g_malloc")
	need(&tnGSlistFree, "g_slist_free")
	maybe(&tnGObjectNewWithProps, "g_object_new_with_properties")
	need(&tnGValueInit, "g_value_init")
	need(&tnGValueSetString, "g_value_set_string")
	need(&tnGValueUnset, "g_value_unset")
	need(&tnGMemoryStreamNewData, "g_memory_input_stream_new_from_data")
	if tnGFreePtr, err = purego.Dlsym(lib, "g_free"); err != nil {
		return err
	}

	need(&tnGtkInitCheck, "gtk_init_check")
	need(&tnGtkMain, "gtk_main")
	need(&tnGtkWindowNew, "gtk_window_new")
	need(&tnGtkWindowSetTitle, "gtk_window_set_title")
	need(&tnGtkWindowDefaultSize, "gtk_window_set_default_size")
	need(&tnGtkWindowResize, "gtk_window_resize")
	need(&tnGtkWindowMove, "gtk_window_move")
	need(&tnGtkWindowGetSize, "gtk_window_get_size")
	need(&tnGtkWindowGetPosition, "gtk_window_get_position")
	need(&tnGtkWindowSetResizable, "gtk_window_set_resizable")
	need(&tnGtkWindowSetDecorated, "gtk_window_set_decorated")
	need(&tnGtkWindowSetDeletable, "gtk_window_set_deletable")
	need(&tnGtkWindowKeepAbove, "gtk_window_set_keep_above")
	need(&tnGtkWindowKeepBelow, "gtk_window_set_keep_below")
	need(&tnGtkWindowSkipTaskbar, "gtk_window_set_skip_taskbar_hint")
	need(&tnGtkWindowMaximize, "gtk_window_maximize")
	need(&tnGtkWindowUnmaximize, "gtk_window_unmaximize")
	need(&tnGtkWindowIconify, "gtk_window_iconify")
	need(&tnGtkWindowDeiconify, "gtk_window_deiconify")
	need(&tnGtkWindowFullscreen, "gtk_window_fullscreen")
	need(&tnGtkWindowUnfullscreen, "gtk_window_unfullscreen")
	need(&tnGtkWindowPresent, "gtk_window_present")
	need(&tnGtkWindowClose, "gtk_window_close")
	need(&tnGtkWindowSetPosition, "gtk_window_set_position")
	need(&tnGtkWindowGeometry, "gtk_window_set_geometry_hints")
	need(&tnGtkWindowMoveDrag, "gtk_window_begin_move_drag")
	need(&tnGtkWindowAddAccel, "gtk_window_add_accel_group")
	need(&tnGtkWidgetShowAll, "gtk_widget_show_all")
	need(&tnGtkWidgetHide, "gtk_widget_hide")
	need(&tnGtkWidgetDestroy, "gtk_widget_destroy")
	need(&tnGtkWidgetGrabFocus, "gtk_widget_grab_focus")
	need(&tnGtkWidgetQueueDraw, "gtk_widget_queue_draw")
	need(&tnGtkWidgetSetSensitive, "gtk_widget_set_sensitive")
	need(&tnGtkWidgetSetVisible, "gtk_widget_set_visible")
	need(&tnGtkWidgetScale, "gtk_widget_get_scale_factor")
	need(&tnGtkWidgetGetWindow, "gtk_widget_get_window")
	need(&tnGtkWidgetAddAccel, "gtk_widget_add_accelerator")
	need(&tnGtkBoxNew, "gtk_box_new")
	need(&tnGtkBoxPackStart, "gtk_box_pack_start")
	need(&tnGtkBoxReorderChild, "gtk_box_reorder_child")
	need(&tnGtkContainerAdd, "gtk_container_add")
	need(&tnGtkMenuBarNew, "gtk_menu_bar_new")
	need(&tnGtkMenuNew, "gtk_menu_new")
	need(&tnGtkSeparatorItemNew, "gtk_separator_menu_item_new")
	need(&tnGtkMenuItemNew, "gtk_menu_item_new_with_mnemonic")
	need(&tnGtkMenuItemSubmenu, "gtk_menu_item_set_submenu")
	need(&tnGtkMenuShellAppend, "gtk_menu_shell_append")
	need(&tnGtkAccelGroupNew, "gtk_accel_group_new")
	need(&tnGtkAcceleratorParse, "gtk_accelerator_parse")
	need(&tnGtkCurrentEventTime, "gtk_get_current_event_time")
	maybe(&tnGtkFileChooserNew, "gtk_file_chooser_native_new")
	maybe(&tnGtkNativeDialogRun, "gtk_native_dialog_run")
	need(&tnGtkChooserMultiple, "gtk_file_chooser_set_select_multiple")
	need(&tnGtkChooserFolder, "gtk_file_chooser_set_current_folder")
	need(&tnGtkChooserFilenames, "gtk_file_chooser_get_filenames")
	need(&tnGtkChooserAddFilter, "gtk_file_chooser_add_filter")
	need(&tnGtkFileFilterNew, "gtk_file_filter_new")
	need(&tnGtkFileFilterName, "gtk_file_filter_set_name")
	need(&tnGtkFileFilterPattern, "gtk_file_filter_add_pattern")

	need(&tnGdkDisplayDefault, "gdk_display_get_default")
	maybe(&tnGdkDisplaySeat, "gdk_display_get_default_seat")
	maybe(&tnGdkSeatPointer, "gdk_seat_get_pointer")
	need(&tnGdkDevicePosition, "gdk_device_get_position")
	maybe(&tnGdkMonitorAtWindow, "gdk_display_get_monitor_at_window")
	maybe(&tnGdkMonitorWorkarea, "gdk_monitor_get_workarea")
	need(&tnGdkFrameExtents, "gdk_window_get_frame_extents")

	need(&tnWebkitDataManagerType, "webkit_website_data_manager_get_type")
	need(&tnWebkitContextNew, "webkit_web_context_new")
	need(&tnWebkitContextWithData, "webkit_web_context_new_with_website_data_manager")
	need(&tnWebkitRegisterScheme, "webkit_web_context_register_uri_scheme")
	need(&tnWebkitSecurityManager, "webkit_web_context_get_security_manager")
	need(&tnWebkitSchemeSecure, "webkit_security_manager_register_uri_scheme_as_secure")
	need(&tnWebkitSchemeCors, "webkit_security_manager_register_uri_scheme_as_cors_enabled")
	need(&tnWebkitViewNew, "webkit_web_view_new_with_context")
	need(&tnWebkitViewContent, "webkit_web_view_get_user_content_manager")
	need(&tnWebkitRegisterHandler, "webkit_user_content_manager_register_script_message_handler")
	need(&tnWebkitUserScriptNew, "webkit_user_script_new")
	need(&tnWebkitAddScript, "webkit_user_content_manager_add_script")
	need(&tnWebkitUserScriptUnref, "webkit_user_script_unref")
	need(&tnWebkitLoadUri, "webkit_web_view_load_uri")
	need(&tnWebkitLoadHtml, "webkit_web_view_load_html")
	maybe(&tnWebkitEvaluate, "webkit_web_view_evaluate_javascript")
	maybe(&tnWebkitRunJs, "webkit_web_view_run_javascript")
	need(&tnWebkitReload, "webkit_web_view_reload")
	need(&tnWebkitSetZoom, "webkit_web_view_set_zoom_level")
	need(&tnWebkitSettings, "webkit_web_view_get_settings")
	need(&tnWebkitDeveloperExtras, "webkit_settings_set_enable_developer_extras")
	need(&tnWebkitEditingCommand, "webkit_web_view_execute_editing_command")
	need(&tnWebkitJsResultValue, "webkit_javascript_result_get_js_value")
	need(&tnJscValueToString, "jsc_value_to_string")
	need(&tnWebkitRequestUri, "webkit_uri_scheme_request_get_uri")
	need(&tnWebkitRequestScheme, "webkit_uri_scheme_request_get_scheme")
	maybe(&tnWebkitRequestMethod, "webkit_uri_scheme_request_get_http_method")
	need(&tnWebkitRequestFinish, "webkit_uri_scheme_request_finish")
	// (WebKitGTK 2.36+: a status and headers of the program's own)
	maybe(&tnWebkitResponseNew, "webkit_uri_scheme_response_new")
	maybe(&tnWebkitResponseStatus, "webkit_uri_scheme_response_set_status")
	maybe(&tnWebkitResponseType, "webkit_uri_scheme_response_set_content_type")
	maybe(&tnWebkitResponseHeaders, "webkit_uri_scheme_response_set_http_headers")
	maybe(&tnWebkitRequestFinishRes, "webkit_uri_scheme_request_finish_with_response")
	maybe(&tnSoupHeadersNew, "soup_message_headers_new")
	maybe(&tnSoupHeadersAppend, "soup_message_headers_append")
	if tnWebkitEvaluate == nil && tnWebkitRunJs == nil {
		return errors.New("WebKitGTK can't run scripts")
	}

	tnGtkCbDrain = purego.NewCallback(func(data uintptr) uintptr {
		tnGtkRunQueue()
		return 0 // G_SOURCE_REMOVE
	})
	tnGtkCbDelete = purego.NewCallback(func(widget, event, data uintptr) uintptr {
		if b := tnGtkWins[data]; b != nil && !b.closable && !b.scripted {
			return 1
		}
		return 0
	})
	tnGtkCbDestroy = purego.NewCallback(func(widget, data uintptr) {
		if b := tnGtkWins[data]; b != nil {
			b.gone()
		}
	})
	tnGtkCbConfigure = purego.NewCallback(func(widget, event, data uintptr) uintptr {
		if b := tnGtkWins[data]; b != nil {
			b.configured()
		}
		return 0
	})
	tnGtkCbState = purego.NewCallback(func(widget, event, data uintptr) uintptr {
		if b := tnGtkWins[data]; b != nil {
			// GdkEventWindowState: new_window_state follows type, window, send_event and changed_mask
			b.stateChanged(*(*uint32)(unsafe.Add(unsafe.Pointer(event), 24)))
		}
		return 0
	})
	tnGtkCbFocusIn = purego.NewCallback(func(widget, event, data uintptr) uintptr {
		if b := tnGtkWins[data]; b != nil {
			b.post(func(w *TnWebviewWindow) {
				w.focused = true
				w.emit("focus", &TnWebviewEvent{event: "focus"})
			})
		}
		return 0
	})
	tnGtkCbFocusOut = purego.NewCallback(func(widget, event, data uintptr) uintptr {
		if b := tnGtkWins[data]; b != nil {
			b.post(func(w *TnWebviewWindow) {
				w.focused = false
				w.emit("blur", &TnWebviewEvent{event: "blur"})
			})
		}
		return 0
	})
	tnGtkCbMessage = purego.NewCallback(func(ucm, result, data uintptr) {
		if b := tnGtkWins[data]; b != nil {
			cstr := tnJscValueToString(tnWebkitJsResultValue(result))
			text := tnGtkGoString(cstr)
			tnGFree(cstr)
			b.post(func(w *TnWebviewWindow) {
				if w.webview != nil {
					w.webview.handleIpcMessage(text)
				}
			})
		}
	})
	tnGtkCbScheme = purego.NewCallback(func(request, data uintptr) {
		if b := tnGtkWins[data]; b != nil {
			b.schemeRequest(request)
		}
	})
	tnGtkCbMenu = purego.NewCallback(func(item, data uintptr) { tnGtkMenuClick(data) })
	tnGtkCbContextMenu = purego.NewCallback(func(view, menu, event, hit, data uintptr) uintptr {
		// Without devtools the page has no context menu, as with WebView2
		if b := tnGtkWins[data]; b != nil && !b.devtools {
			return 1
		}
		return 0
	})
	return nil
}

// (GTK thread) Runs what other threads queued
func tnGtkRunQueue() {
	tnGtkMu.Lock()
	queue := tnGtkQueue
	tnGtkQueue = nil
	tnGtkMu.Unlock()
	for _, fn := range queue {
		tnGtkRun(fn)
	}
}

func tnGtkRun(fn func()) {
	defer func() {
		if r := recover(); r != nil {
			TnLoopPost(func() { panic(r) })
		}
	}()
	fn()
}

func tnGtkDo(fn func()) {
	tnGtkMu.Lock()
	tnGtkQueue = append(tnGtkQueue, fn)
	tnGtkMu.Unlock()
	tnGIdleAdd(tnGtkCbDrain, 0)
}

func tnGtkSync(fn func()) {
	done := make(chan struct{})
	tnGtkDo(func() {
		defer close(done)
		fn()
	})
	<-done
}

// Loads WebKitGTK and starts GTK on a thread of its own
func tnGtkStart() error {
	tnGtkOnce.Do(func() {
		if tnGtkErr = tnGtkLoad(); tnGtkErr != nil {
			return
		}
		ready := make(chan bool)
		go func() {
			runtime.LockOSThread()
			if !tnGtkInitCheck(0, 0) {
				ready <- false
				return
			}
			ready <- true
			tnGtkMain()
		}()
		if !<-ready {
			tnGtkErr = errors.New("GTK can't open a display")
		}
	})
	return tnGtkErr
}

// A context of the window's own: its profile, and the schemes it hands the program
func tnGtkNewContext(dir string) uintptr {
	if dir == "" {
		dir = tnNativeDataDir()
	}
	if tnGObjectNewWithProps != nil {
		names := []*byte{&append([]byte("base-data-directory"), 0)[0], &append([]byte("base-cache-directory"), 0)[0]}
		values := make([]tnGValue, 2)
		for i, path := range []string{dir, filepath.Join(dir, "Cache")} {
			tnGValueInit(uintptr(unsafe.Pointer(&values[i])), 64) // G_TYPE_STRING
			tnGValueSetString(uintptr(unsafe.Pointer(&values[i])), path)
		}
		manager := tnGObjectNewWithProps(tnWebkitDataManagerType(), 2, uintptr(unsafe.Pointer(&names[0])), uintptr(unsafe.Pointer(&values[0])))
		for i := range values {
			tnGValueUnset(uintptr(unsafe.Pointer(&values[i])))
		}
		runtime.KeepAlive(names)
		runtime.KeepAlive(values)
		if manager != 0 {
			ctx := tnWebkitContextWithData(manager)
			tnGObjectUnref(manager)
			return ctx
		}
	}
	return tnWebkitContextNew()
}

// --- Linux menus ---

// An accelerator as gtk_accelerator_parse reads it
func tnGtkAccel(acc string) string {
	mods, key := tnNativeAccel(acc, "ctrl")
	if key == "" {
		return ""
	}
	named := map[string]string{
		"enter": "Return", "return": "Return", "tab": "Tab", "space": "space", "backspace": "BackSpace",
		"delete": "Delete", "esc": "Escape", "escape": "Escape", "up": "Up", "down": "Down", "left": "Left",
		"right": "Right", "home": "Home", "end": "End", "pageup": "Page_Up", "pagedown": "Page_Down",
		"plus": "plus", "minus": "minus", "insert": "Insert",
	}
	if n, ok := named[key]; ok {
		key = n
	} else if len(key) >= 2 && key[0] == 'f' {
		if _, err := strconv.Atoi(key[1:]); err == nil {
			key = "F" + key[1:]
		}
	}
	var sb strings.Builder
	for _, m := range mods {
		switch m {
		case "ctrl":
			sb.WriteString("<Control>")
		case "shift":
			sb.WriteString("<Shift>")
		case "alt":
			sb.WriteString("<Alt>")
		case "cmd":
			sb.WriteString("<Super>")
		}
	}
	sb.WriteString(key)
	return sb.String()
}

var tnGtkEditingCommands = map[string]string{
	"copy": "Copy", "cut": "Cut", "paste": "Paste", "selectall": "SelectAll", "undo": "Undo", "redo": "Redo",
}

func tnGtkMenuClick(cmdId uintptr) {
	cmd, ok := tnGtkCmds[cmdId]
	if !ok {
		return
	}
	if cmd.id != "" {
		w, id := cmd.w, cmd.id
		TnLoopPost(func() {
			w.app.emit("custom-menu-click", &TnWebviewEvent{
				event:           "custom-menu-click",
				customMenuEvent: &TnWebviewCustomMenuEvent{id: id, windowId: w.windowId},
			})
		})
	}
	var b *tnWebviewGtk
	for _, open := range tnGtkWins {
		if open.w == cmd.w {
			b = open
		}
	}
	if b == nil {
		return
	}
	switch cmd.role {
	case "quit":
		app := cmd.w.app
		TnLoopPost(func() { app.exit() })
	case "close":
		tnGtkWindowClose(b.win)
	case "minimize":
		tnGtkWindowIconify(b.win)
	case "maximize", "zoom":
		if b.state&4 != 0 {
			tnGtkWindowUnmaximize(b.win)
		} else {
			tnGtkWindowMaximize(b.win)
		}
	case "togglefullscreen", "fullscreen":
		if b.state&16 != 0 {
			tnGtkWindowUnfullscreen(b.win)
		} else {
			tnGtkWindowFullscreen(b.win)
		}
	default:
		if command := tnGtkEditingCommands[cmd.role]; command != "" {
			tnWebkitEditingCommand(b.view, command)
		}
	}
}

// --- Linux window ---

type tnWebviewGtk struct {
	w         *TnWebviewWindow
	closedFn  func()
	id        uintptr
	win       uintptr
	box       uintptr
	view      uintptr
	ucc       uintptr
	ctx       uintptr
	menubar   uintptr
	accel     uintptr
	devtools  bool
	closable  bool
	scripted  bool
	done      bool
	x         int32
	y         int32
	width     int32
	height    int32
	state     uint32
	geometry  tnGdkGeometry
	hints     uint32
	protocols map[string]bool
}

func tnWebviewOpenGtk(w *TnWebviewWindow, closed func()) tnWebviewBackend {
	o := tnNativeOptions(w, "window.webkit.messageHandlers.tnipc.postMessage")
	b := &tnWebviewGtk{w: w, closedFn: closed, devtools: o.devtools, closable: o.closable, protocols: map[string]bool{}}
	tnGtkDo(func() { b.create(o) })
	return b
}

func (b *tnWebviewGtk) create(o tnNativeWinOpts) {
	tnGtkNextId++
	b.id = tnGtkNextId
	tnGtkWins[b.id] = b
	win := tnGtkWindowNew(0) // GTK_WINDOW_TOPLEVEL
	b.win = win
	scale := tnGtkWidgetScale(win)
	if scale < 1 {
		scale = 1
	}
	width, height := int32(o.width), int32(o.height)
	if !o.logical {
		width, height = width/scale, height/scale
	}
	tnGtkWindowSetTitle(win, o.title)
	tnGtkWindowDefaultSize(win, width, height)
	tnGtkWindowSetResizable(win, o.resizable)
	tnGtkWindowSetDecorated(win, o.decorated)
	tnGtkWindowSetDeletable(win, o.closable)
	tnGtkWindowKeepAbove(win, o.alwaysOnTop)
	tnGtkWindowKeepBelow(win, o.alwaysOnBottom)
	tnGtkWindowSkipTaskbar(win, o.skipTaskbar)
	if o.hasPos {
		x, y := int32(o.x), int32(o.y)
		if !o.logical {
			x, y = x/scale, y/scale
		}
		tnGtkWindowMove(win, x, y)
	} else {
		tnGtkWindowSetPosition(win, 1) // GTK_WIN_POS_CENTER
	}
	b.accel = tnGtkAccelGroupNew()
	tnGtkWindowAddAccel(win, b.accel)
	b.box = tnGtkBoxNew(1, 0) // GTK_ORIENTATION_VERTICAL
	tnGtkContainerAdd(win, b.box)
	b.applyMenu(o.menu)

	b.ctx = tnGtkNewContext(o.dir)
	for _, scheme := range o.protocols {
		b.addProtocol(scheme)
	}
	view := tnWebkitViewNew(b.ctx)
	b.view = view
	b.ucc = tnWebkitViewContent(view)
	tnGSignalConnect(b.ucc, "script-message-received::tnipc", tnGtkCbMessage, b.id, 0, 0)
	tnWebkitRegisterHandler(b.ucc, "tnipc")
	for _, js := range o.scripts {
		b.addScript(js)
	}
	tnWebkitDeveloperExtras(tnWebkitSettings(view), o.devtools)
	tnGSignalConnect(view, "context-menu", tnGtkCbContextMenu, b.id, 0, 0)
	tnGtkBoxPackStart(b.box, view, true, true, 0)

	tnGSignalConnect(win, "delete-event", tnGtkCbDelete, b.id, 0, 0)
	tnGSignalConnect(win, "destroy", tnGtkCbDestroy, b.id, 0, 0)
	tnGSignalConnect(win, "configure-event", tnGtkCbConfigure, b.id, 0, 0)
	tnGSignalConnect(win, "window-state-event", tnGtkCbState, b.id, 0, 0)
	tnGSignalConnect(win, "focus-in-event", tnGtkCbFocusIn, b.id, 0, 0)
	tnGSignalConnect(win, "focus-out-event", tnGtkCbFocusOut, b.id, 0, 0)

	if o.html != "" {
		tnWebkitLoadHtml(view, o.html, 0)
	} else if o.url != "" {
		tnWebkitLoadUri(view, o.url)
	}
	if o.maximized {
		tnGtkWindowMaximize(win)
	}
	if o.fullscreen >= 0 {
		tnGtkWindowFullscreen(win)
	}
	if o.visible {
		tnGtkWidgetShowAll(win)
		if o.focused {
			tnGtkWindowPresent(win)
		}
	} else {
		tnGtkWidgetShowAll(b.box)
	}
}

func (b *tnWebviewGtk) addProtocol(scheme string) {
	if b.protocols[scheme] {
		return
	}
	b.protocols[scheme] = true
	tnWebkitRegisterScheme(b.ctx, scheme, tnGtkCbScheme, b.id, 0)
	sm := tnWebkitSecurityManager(b.ctx)
	tnWebkitSchemeSecure(sm, scheme)
	tnWebkitSchemeCors(sm, scheme)
}

func (b *tnWebviewGtk) addScript(js string) {
	// WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START
	script := tnWebkitUserScriptNew(js, 1, 0, 0, 0)
	tnWebkitAddScript(b.ucc, script)
	tnWebkitUserScriptUnref(script)
}

func (b *tnWebviewGtk) evalJs(js string) {
	if tnWebkitEvaluate != nil {
		tnWebkitEvaluate(b.view, js, -1, 0, 0, 0, 0, 0)
	} else {
		tnWebkitRunJs(b.view, js, 0, 0, 0)
	}
}

func (b *tnWebviewGtk) fillMenu(shell uintptr, items []*TnWebviewMenuItem) {
	for _, it := range items {
		if it == nil {
			continue
		}
		if tnNativeIsSeparator(it) {
			tnGtkMenuShellAppend(shell, tnGtkSeparatorItemNew())
			continue
		}
		item := tnGtkMenuItemNew(tnNativeMenuLabel(it, "_"))
		tnGtkWidgetSetSensitive(item, it.enabled)
		if len(it.submenu) > 0 {
			sub := tnGtkMenuNew()
			b.fillMenu(sub, it.submenu)
			tnGtkMenuItemSubmenu(item, sub)
		} else {
			tnGtkNextCmd++
			tnGtkCmds[tnGtkNextCmd] = tnNativeMenuCmd{w: b.w, id: it.id, role: strings.ToLower(it.role)}
			tnGSignalConnect(item, "activate", tnGtkCbMenu, tnGtkNextCmd, 0, 0)
			if acc := tnGtkAccel(it.accelerator); acc != "" {
				var key, mods uint32
				tnGtkAcceleratorParse(acc, &key, &mods)
				if key != 0 {
					tnGtkWidgetAddAccel(item, "activate", b.accel, key, mods, 1) // GTK_ACCEL_VISIBLE
				}
			}
		}
		tnGtkMenuShellAppend(shell, item)
	}
}

func (b *tnWebviewGtk) applyMenu(items []*TnWebviewMenuItem) {
	if b.menubar != 0 {
		tnGtkWidgetDestroy(b.menubar)
		b.menubar = 0
	}
	if len(items) == 0 {
		return
	}
	bar := tnGtkMenuBarNew()
	b.fillMenu(bar, items)
	tnGtkBoxPackStart(b.box, bar, false, false, 0)
	tnGtkBoxReorderChild(b.box, bar, 0)
	tnGtkWidgetShowAll(bar)
	b.menubar = bar
}

func (b *tnWebviewGtk) scale() int32 {
	if s := tnGtkWidgetScale(b.win); s > 0 {
		return s
	}
	return 1
}

// (GTK thread) Hands a window change to the program
func (b *tnWebviewGtk) post(fn func(w *TnWebviewWindow)) {
	w := b.w
	TnLoopPost(func() { fn(w) })
}

func (b *tnWebviewGtk) configured() {
	var x, y, width, height int32
	tnGtkWindowGetPosition(b.win, &x, &y)
	tnGtkWindowGetSize(b.win, &width, &height)
	s := float64(b.scale())
	if x != b.x || y != b.y {
		b.x, b.y = x, y
		px, py := float64(x)*s, float64(y)*s
		b.post(func(w *TnWebviewWindow) {
			w.x, w.y = int(px), int(py)
			w.emit("move", &TnWebviewEvent{event: "move", x: px, y: py})
		})
	}
	if width != b.width || height != b.height {
		b.width, b.height = width, height
		pw, ph := float64(width)*s, float64(height)*s
		b.post(func(w *TnWebviewWindow) {
			w.width, w.height = uint(pw), uint(ph)
			w.emit("resize", &TnWebviewEvent{event: "resize", width: pw, height: ph})
		})
	}
}

func (b *tnWebviewGtk) stateChanged(state uint32) {
	b.state = state
	b.post(func(w *TnWebviewWindow) {
		w.minimized = state&2 != 0 // GDK_WINDOW_STATE_ICONIFIED
		w.maximized = state&4 != 0 // GDK_WINDOW_STATE_MAXIMIZED
	})
}

// (GTK thread) The window is gone
func (b *tnWebviewGtk) gone() {
	if b.done {
		return
	}
	b.done = true
	delete(tnGtkWins, b.id)
	for id, cmd := range tnGtkCmds {
		if cmd.w == b.w {
			delete(tnGtkCmds, id)
		}
	}
	if b.ctx != 0 {
		tnGObjectUnref(b.ctx)
		b.ctx = 0
	}
	b.closedFn()
}

// (GTK thread) A request for a custom scheme: answered by the program's handler
func (b *tnWebviewGtk) schemeRequest(request uintptr) {
	uri := tnWebkitRequestUri(request)
	scheme := strings.ToLower(tnWebkitRequestScheme(request))
	method := "GET"
	if tnWebkitRequestMethod != nil {
		if m := tnWebkitRequestMethod(request); m != "" {
			method = m
		}
	}
	tnGObjectRef(request)
	w := b.w
	go func() {
		res := w.handleProtocolRequest(scheme, uri, method)
		tnGtkDo(func() { tnGtkFinishScheme(request, res) })
	}()
}

func tnGtkFinishScheme(request uintptr, res tnWebviewProtocolResp) {
	defer tnGObjectUnref(request)
	n := len(res.body)
	data := tnGMalloc(uint64(n) + 1)
	if n > 0 {
		copy(unsafe.Slice((*byte)(unsafe.Pointer(data)), n), res.body)
	}
	stream := tnGMemoryStreamNewData(data, int64(n), tnGFreePtr)
	defer tnGObjectUnref(stream)
	if tnWebkitResponseNew != nil && tnWebkitResponseStatus != nil && tnWebkitRequestFinishRes != nil {
		response := tnWebkitResponseNew(stream, int64(n))
		tnWebkitResponseStatus(response, uint32(res.statusCode), 0)
		tnWebkitResponseType(response, res.mimeType)
		if tnSoupHeadersNew != nil && tnSoupHeadersAppend != nil && tnWebkitResponseHeaders != nil {
			headers := tnSoupHeadersNew(1) // SOUP_MESSAGE_HEADERS_RESPONSE
			for _, kv := range tnNativeHeaders(res.headers) {
				if !strings.EqualFold(kv[0], "content-type") {
					tnSoupHeadersAppend(headers, kv[0], kv[1])
				}
			}
			tnWebkitResponseHeaders(response, headers)
		}
		tnWebkitRequestFinishRes(request, response)
		tnGObjectUnref(response)
		return
	}
	tnWebkitRequestFinish(request, stream, int64(n), res.mimeType)
}

// Runs fn on the GTK thread while the window is open
func (b *tnWebviewGtk) do(fn func()) {
	tnGtkDo(func() {
		if b.win != 0 && !b.done {
			fn()
		}
	})
}

func (b *tnWebviewGtk) sync(fn func()) bool {
	ran := false
	tnGtkSync(func() {
		if b.win != 0 && !b.done {
			fn()
			ran = true
		}
	})
	return ran
}

func (b *tnWebviewGtk) units(n uint, logical bool) int32 {
	if logical {
		return int32(n)
	}
	return int32(n) / b.scale()
}

func (b *tnWebviewGtk) navigate(url string) {
	target := tnNativeRevert(b.w, url)
	b.do(func() { tnWebkitLoadUri(b.view, target) })
}
func (b *tnWebviewGtk) setHtml(html string)   { b.do(func() { tnWebkitLoadHtml(b.view, html, 0) }) }
func (b *tnWebviewGtk) eval(js string)        { b.do(func() { b.evalJs(js) }) }
func (b *tnWebviewGtk) initScript(js string)  { b.do(func() { b.addScript(js) }) }
func (b *tnWebviewGtk) reload()               { b.do(func() { tnWebkitReload(b.view) }) }
func (b *tnWebviewGtk) setTitle(title string) { b.do(func() { tnGtkWindowSetTitle(b.win, title) }) }
func (b *tnWebviewGtk) setMenu(items []*TnWebviewMenuItem) {
	b.do(func() { b.applyMenu(items) })
}
func (b *tnWebviewGtk) registerProtocol(scheme string) { b.do(func() { b.addProtocol(scheme) }) }
func (b *tnWebviewGtk) setVisible(visible bool) {
	b.do(func() {
		if visible {
			tnGtkWidgetShowAll(b.win)
		} else {
			tnGtkWidgetHide(b.win)
		}
	})
}
func (b *tnWebviewGtk) focus() { b.do(func() { tnGtkWindowPresent(b.win) }) }
func (b *tnWebviewGtk) setMaximized(v bool) {
	b.do(func() {
		if v {
			tnGtkWindowMaximize(b.win)
		} else {
			tnGtkWindowUnmaximize(b.win)
		}
	})
}
func (b *tnWebviewGtk) setMinimized(v bool) {
	b.do(func() {
		if v {
			tnGtkWindowIconify(b.win)
		} else {
			tnGtkWindowDeiconify(b.win)
		}
	})
}
func (b *tnWebviewGtk) setResizable(v bool)   { b.do(func() { tnGtkWindowSetResizable(b.win, v) }) }
func (b *tnWebviewGtk) setDecorations(v bool) { b.do(func() { tnGtkWindowSetDecorated(b.win, v) }) }
func (b *tnWebviewGtk) setClosable(v bool) {
	b.do(func() {
		b.closable = v
		tnGtkWindowSetDeletable(b.win, v)
	})
}

// GTK 3 leaves the title bar's maximize and minimize buttons to the window manager
func (b *tnWebviewGtk) setMaximizable(v bool)        {}
func (b *tnWebviewGtk) setMinimizable(v bool)        {}
func (b *tnWebviewGtk) setAlwaysOnTop(v bool)        { b.do(func() { tnGtkWindowKeepAbove(b.win, v) }) }
func (b *tnWebviewGtk) setAlwaysOnBottom(v bool)     { b.do(func() { tnGtkWindowKeepBelow(b.win, v) }) }
func (b *tnWebviewGtk) setContentProtection(v bool)  {}
func (b *tnWebviewGtk) setSkipTaskbar(skip bool)     { b.do(func() { tnGtkWindowSkipTaskbar(b.win, skip) }) }
func (b *tnWebviewGtk) setEnable(v bool)             { b.do(func() { tnGtkWidgetSetSensitive(b.win, v) }) }
func (b *tnWebviewGtk) setFullscreen(ft int) {
	b.do(func() {
		if ft >= 0 {
			tnGtkWindowFullscreen(b.win)
		} else {
			tnGtkWindowUnfullscreen(b.win)
		}
	})
}
func (b *tnWebviewGtk) setSize(width uint, height uint, logical bool) {
	b.do(func() { tnGtkWindowResize(b.win, b.units(width, logical), b.units(height, logical)) })
}
func (b *tnWebviewGtk) applyHints() {
	tnGtkWindowGeometry(b.win, 0, &b.geometry, b.hints)
}
func (b *tnWebviewGtk) setMinSize(width uint, height uint, logical bool) {
	b.do(func() {
		b.geometry.minWidth, b.geometry.minHeight = b.units(width, logical), b.units(height, logical)
		b.hints |= 2 // GDK_HINT_MIN_SIZE
		b.applyHints()
	})
}
func (b *tnWebviewGtk) setMaxSize(width uint, height uint, logical bool) {
	b.do(func() {
		if width == 0 || height == 0 {
			b.hints &^= 4
		} else {
			b.geometry.maxWidth, b.geometry.maxHeight = b.units(width, logical), b.units(height, logical)
			b.hints |= 4 // GDK_HINT_MAX_SIZE
		}
		b.applyHints()
	})
}
func (b *tnWebviewGtk) getInnerSize(logical bool) (float64, float64) {
	width, height := float64(b.w.width), float64(b.w.height)
	b.sync(func() {
		var cw, ch int32
		tnGtkWindowGetSize(b.win, &cw, &ch)
		width, height = float64(cw), float64(ch)
		if !logical {
			s := float64(b.scale())
			width, height = width*s, height*s
		}
	})
	return width, height
}
func (b *tnWebviewGtk) getOuterSize(logical bool) (float64, float64) {
	width, height := float64(b.w.width), float64(b.w.height)
	b.sync(func() {
		var cw, ch int32
		tnGtkWindowGetSize(b.win, &cw, &ch)
		if gdkWin := tnGtkWidgetGetWindow(b.win); gdkWin != 0 {
			var r tnGdkRect
			tnGdkFrameExtents(gdkWin, &r)
			cw, ch = r.width, r.height
		}
		width, height = float64(cw), float64(ch)
		if !logical {
			s := float64(b.scale())
			width, height = width*s, height*s
		}
	})
	return width, height
}
func (b *tnWebviewGtk) setPosition(x int, y int, logical bool) {
	b.do(func() {
		px, py := int32(x), int32(y)
		if !logical {
			px, py = px/b.scale(), py/b.scale()
		}
		tnGtkWindowMove(b.win, px, py)
	})
}
func (b *tnWebviewGtk) getPosition(logical bool) (float64, float64) {
	x, y := float64(b.w.x), float64(b.w.y)
	b.sync(func() {
		var px, py int32
		tnGtkWindowGetPosition(b.win, &px, &py)
		x, y = float64(px), float64(py)
		if !logical {
			s := float64(b.scale())
			x, y = x*s, y*s
		}
	})
	return x, y
}
func (b *tnWebviewGtk) center() {
	b.do(func() {
		gdkWin := tnGtkWidgetGetWindow(b.win)
		if gdkWin == 0 || tnGdkMonitorAtWindow == nil || tnGdkMonitorWorkarea == nil {
			return
		}
		monitor := tnGdkMonitorAtWindow(tnGdkDisplayDefault(), gdkWin)
		if monitor == 0 {
			return
		}
		var area tnGdkRect
		tnGdkMonitorWorkarea(monitor, &area)
		var width, height int32
		tnGtkWindowGetSize(b.win, &width, &height)
		tnGtkWindowMove(b.win, area.x+(area.width-width)/2, area.y+(area.height-height)/2)
	})
}
func (b *tnWebviewGtk) scaleFactor() float64 {
	s := 1.0
	b.sync(func() { s = float64(b.scale()) })
	return s
}
func (b *tnWebviewGtk) startDragging() {
	b.do(func() {
		if tnGdkDisplaySeat == nil || tnGdkSeatPointer == nil {
			return
		}
		seat := tnGdkDisplaySeat(tnGdkDisplayDefault())
		if seat == 0 {
			return
		}
		var x, y int32
		tnGdkDevicePosition(tnGdkSeatPointer(seat), 0, &x, &y)
		tnGtkWindowMoveDrag(b.win, 1, x, y, tnGtkCurrentEventTime())
	})
}
func (b *tnWebviewGtk) requestRedraw()             { b.do(func() { tnGtkWidgetQueueDraw(b.win) }) }
func (b *tnWebviewGtk) setZoom(scale float64)      { b.do(func() { tnWebkitSetZoom(b.view, scale) }) }
func (b *tnWebviewGtk) setWebviewVisibility(v bool) { b.do(func() { tnGtkWidgetSetVisible(b.view, v) }) }
func (b *tnWebviewGtk) focusWebview()              { b.do(func() { tnGtkWidgetGrabFocus(b.view) }) }
func (b *tnWebviewGtk) openFileDialog(opts interface{}) []string {
	d := tnNativeDialogOptions(opts)
	out := []string{}
	b.sync(func() { out = tnGtkOpenDialog(b.win, d) })
	return out
}
func (b *tnWebviewGtk) close() {
	b.do(func() {
		b.scripted = true
		tnGtkWidgetDestroy(b.win)
	})
}

// (GTK thread)
func tnGtkOpenDialog(parent uintptr, d tnNativeDialog) []string {
	out := []string{}
	if tnGtkFileChooserNew == nil || tnGtkNativeDialogRun == nil {
		return out
	}
	title := d.title
	if title == "" {
		title = "Open"
	}
	dialog := tnGtkFileChooserNew(title, parent, 0, "_Open", "_Cancel") // GTK_FILE_CHOOSER_ACTION_OPEN
	defer tnGObjectUnref(dialog)
	tnGtkChooserMultiple(dialog, d.multiple)
	if d.dir != "" {
		tnGtkChooserFolder(dialog, d.dir)
	}
	for _, f := range d.filters {
		filter := tnGtkFileFilterNew()
		tnGtkFileFilterName(filter, f.name)
		for _, ext := range f.extensions {
			if ext == "*" || ext == "" {
				tnGtkFileFilterPattern(filter, "*")
			} else {
				tnGtkFileFilterPattern(filter, "*."+ext)
			}
		}
		tnGtkChooserAddFilter(dialog, filter)
	}
	if tnGtkNativeDialogRun(dialog) != -3 { // GTK_RESPONSE_ACCEPT
		return out
	}
	list := tnGtkChooserFilenames(dialog)
	// GSList: data, then next
	for node := list; node != 0; node = *(*uintptr)(unsafe.Add(unsafe.Pointer(node), unsafe.Sizeof(uintptr(0)))) {
		name := *(*uintptr)(unsafe.Pointer(node))
		out = append(out, tnGtkGoString(name))
		tnGFree(name)
	}
	tnGSlistFree(list)
	return out
}

func tnWebviewOpenFileDialog(_ uintptr, opts interface{}) []string {
	d := tnNativeDialogOptions(opts)
	out := []string{}
	if tnGtkStart() == nil {
		tnGtkSync(func() { out = tnGtkOpenDialog(0, d) })
	}
	return out
}

func tnWebviewOpen(w *TnWebviewWindow, closed func()) tnWebviewBackend {
	if os.Getenv("TYPENATIVE_WEBVIEW") != "browser" && tnGtkStart() == nil {
		return tnWebviewOpenGtk(w, closed)
	}
	return tnWebviewOpenBrowser(w, closed)
}`;

export const webviewDarwinHelper = `${webviewUnixCommon}\n\n${webviewNativeCommon}\n\n${webviewCocoa}`;
export const webviewLinuxHelper = `${webviewUnixCommon}\n\n${webviewNativeCommon}\n\n${webviewGtk}`;

// Packages the macOS and Linux helpers draw on
export const webviewNativeImports = [
  'bufio',
  'encoding/json',
  'errors',
  'fmt',
  'github.com/ebitengine/purego',
  'io',
  'math',
  'os',
  'os/exec',
  'path/filepath',
  'reflect',
  'runtime',
  'strconv',
  'strings',
  'sync',
  'unsafe'
];
