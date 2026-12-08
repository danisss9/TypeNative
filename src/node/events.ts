// node:events — EventEmitter (also as a base class: `class X extends EventEmitter`),
// events.once / events.on, plus the globals EventTarget / Event / AbortController /
// AbortSignal and process.on('exit' | 'SIGINT' | …)

import { NodeRegistry, NodeCall, defineClass, defineHelper, defineModule, setResults } from './registry.js';

const eventsHelper = `// node:events
type tnListener struct {
	fn   interface{}
	once bool
}

type tnEmitterState struct {
	events            map[string][]*tnListener
	order             []string
	maxListeners      float64
	warned            map[string]bool
	// (listener lists are copy-on-write, so emit reads under a read lock;
	// only a once-listener's removal takes the write lock)
	mu                sync.RWMutex
	captureRejections bool
}

// events.errorMonitor: listeners see 'error' events before the error listeners
const TnErrorMonitor = "Symbol(events.errorMonitor)"

// events.captureRejections: the default for new emitters
var TnCaptureRejections = false

// EventEmitter: embeddable (class X extends EventEmitter), state allocated lazily
type TnEventEmitter struct {
	state    *tnEmitterState
	inlineEv [4]string
	inlineFn [4]interface{}
	inlineN  int
	// A subclass instance (class X extends EventEmitter): its own
	// [Symbol.for('nodejs.rejection')] method handles captured rejections
	tnSelf interface{}
}

// A subclass's [Symbol.for('nodejs.rejection')](err, event, ...args) (lowered by the transpiler)
type tnRejectionHandler interface {
	TnNodejsRejection(err interface{}, event string, args []interface{})
}

// Anything that embeds an EventEmitter (events.once(emitter, …) accepts subclasses)
type tnEmitterLike interface {
	tnEmitter() *TnEventEmitter
}

var TnDefaultMaxListeners = 10.0

func TnNewEventEmitter(options ...interface{}) *TnEventEmitter {
	e := &TnEventEmitter{}
	if len(options) > 0 && options[0] != nil {
		if b, ok := TnGetValue(options[0], "captureRejections").(bool); ok {
			e.st().captureRejections = b
		}
	}
	return e
}

func (e *TnEventEmitter) tnEmitter() *TnEventEmitter { return e }

func (e *TnEventEmitter) st() *tnEmitterState {
	if e.state == nil {
		s := &tnEmitterState{events: map[string][]*tnListener{}, maxListeners: -1, captureRejections: TnCaptureRejections}
		for i := 0; i < e.inlineN; i++ {
			ev, fn := e.inlineEv[i], e.inlineFn[i]
			if _, ok := s.events[ev]; !ok {
				s.order = append(s.order, ev)
			}
			s.events[ev] = append(s.events[ev], &tnListener{fn: fn})
			e.inlineEv[i], e.inlineFn[i] = "", nil
		}
		e.inlineN = 0
		e.state = s
	}
	return e.state
}

// Identity of a function value (removeListener compares listeners by identity)
func tnFuncID(fn interface{}) uintptr {
	type iface struct {
		typ  unsafe.Pointer
		data unsafe.Pointer
	}
	return uintptr((*iface)(unsafe.Pointer(&fn)).data)
}

func (e *TnEventEmitter) addListener(event string, fn interface{}) *TnEventEmitter {
	return e.add(event, fn, false, false)
}

func (e *TnEventEmitter) on(event string, fn interface{}) *TnEventEmitter {
	return e.add(event, fn, false, false)
}

func (e *TnEventEmitter) once(event string, fn interface{}) *TnEventEmitter {
	return e.add(event, fn, false, true)
}

func (e *TnEventEmitter) prependListener(event string, fn interface{}) *TnEventEmitter {
	return e.add(event, fn, true, false)
}

func (e *TnEventEmitter) prependOnceListener(event string, fn interface{}) *TnEventEmitter {
	return e.add(event, fn, true, true)
}

func (e *TnEventEmitter) add(event string, fn interface{}, prepend bool, once bool) *TnEventEmitter {
	if e.state == nil && !prepend && !once && !TnCaptureRejections && event != "newListener" && e.inlineN < len(e.inlineFn) {
		e.inlineEv[e.inlineN] = event
		e.inlineFn[e.inlineN] = fn
		e.inlineN++
		return e
	}
	s := e.st()
	if len(s.events["newListener"]) > 0 {
		e.emit("newListener", event, fn)
	}
	s.mu.Lock()
	l := &tnListener{fn: fn, once: once}
	if _, ok := s.events[event]; !ok {
		s.order = append(s.order, event)
	}
	if prepend {
		s.events[event] = append([]*tnListener{l}, s.events[event]...)
	} else {
		s.events[event] = append(s.events[event], l)
	}
	count := len(s.events[event])
	max := s.maxListeners
	if max < 0 {
		max = TnDefaultMaxListeners
	}
	warn := max > 0 && float64(count) > max && !s.warned[event]
	if warn {
		if s.warned == nil {
			s.warned = map[string]bool{}
		}
		s.warned[event] = true
	}
	s.mu.Unlock()
	if warn {
		fmt.Fprintf(os.Stderr, "(node:%d) MaxListenersExceededWarning: Possible EventEmitter memory leak detected. %d %s listeners added to [EventEmitter]. MaxListeners is %d. Use emitter.setMaxListeners() to increase limit\\n", os.Getpid(), count, event, int(max))
	}
	return e
}

func (e *TnEventEmitter) removeListener(event string, fn interface{}) *TnEventEmitter {
	if e.state == nil {
		if e.inlineN == 0 {
			return e
		}
		id := tnFuncID(fn)
		for i := e.inlineN - 1; i >= 0; i-- {
			if tnSameEvent(e.inlineEv[i], event) && tnFuncID(e.inlineFn[i]) == id {
				for j := i; j < e.inlineN-1; j++ {
					e.inlineEv[j], e.inlineFn[j] = e.inlineEv[j+1], e.inlineFn[j+1]
				}
				e.inlineN--
				e.inlineEv[e.inlineN], e.inlineFn[e.inlineN] = "", nil
				break
			}
		}
		return e
	}
	s := e.st()
	s.mu.Lock()
	list := s.events[event]
	id := tnFuncID(fn)
	removed := false
	for i := len(list) - 1; i >= 0; i-- {
		if tnFuncID(list[i].fn) == id {
			list = append(append([]*tnListener{}, list[:i]...), list[i+1:]...)
			removed = true
			break
		}
	}
	e.setListeners(event, list)
	s.mu.Unlock()
	if removed && len(s.events["removeListener"]) > 0 {
		e.emit("removeListener", event, fn)
	}
	return e
}

func (e *TnEventEmitter) off(event string, fn interface{}) *TnEventEmitter {
	return e.removeListener(event, fn)
}

// (caller holds the lock)
func (e *TnEventEmitter) setListeners(event string, list []*tnListener) {
	s := e.st()
	if len(list) > 0 {
		s.events[event] = list
		return
	}
	delete(s.events, event)
	order := []string{}
	for _, name := range s.order {
		if name != event {
			order = append(order, name)
		}
	}
	s.order = order
}

func (e *TnEventEmitter) removeAllListeners(event ...string) *TnEventEmitter {
	if e.state == nil {
		if len(event) == 0 {
			for i := 0; i < e.inlineN; i++ {
				e.inlineEv[i], e.inlineFn[i] = "", nil
			}
			e.inlineN = 0
			return e
		}
		w := 0
		for i := 0; i < e.inlineN; i++ {
			if e.inlineEv[i] != event[0] {
				e.inlineEv[w], e.inlineFn[w] = e.inlineEv[i], e.inlineFn[i]
				w++
			}
		}
		for i := w; i < e.inlineN; i++ {
			e.inlineEv[i], e.inlineFn[i] = "", nil
		}
		e.inlineN = w
		return e
	}
	s := e.st()
	s.mu.Lock()
	if len(event) > 0 {
		e.setListeners(event[0], nil)
	} else {
		s.events = map[string][]*tnListener{}
		s.order = nil
	}
	s.mu.Unlock()
	return e
}

func TnEmit0(e *TnEventEmitter, event string) bool {
	if e.state == nil && !(len(event) == 5 && event[0] == 'e' && event == "error") {
		n := e.inlineN
		first := -1
		for i := 0; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				first = i
				break
			}
		}
		if first < 0 {
			return false
		}
		for i := first + 1; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				return tnEmit0Multi(e, event, first, i)
			}
		}
		fn := e.inlineFn[first]
		if f, ok := fn.(func()); ok {
			f()
		} else {
			TnInvoke(fn)
		}
		return true
	}
	return e.emit(event)
}

//go:noinline
func tnEmit0Multi(e *TnEventEmitter, event string, first, second int) bool {
	var matched [4]interface{}
	matched[0] = e.inlineFn[first]
	matched[1] = e.inlineFn[second]
	mn := 2
	for i := second + 1; i < e.inlineN; i++ {
		if tnSameEvent(e.inlineEv[i], event) {
			matched[mn] = e.inlineFn[i]
			mn++
		}
	}
	for i := 0; i < mn; i++ {
		if f, ok := matched[i].(func()); ok {
			f()
		} else {
			TnInvoke(matched[i])
		}
	}
	return true
}

// Whether a listener's event name is event: the same literal is the same
// bytes, so most lookups end at the pointer comparison; a first-byte check
// avoids calling runtime.memequal on distinct same-length names.
func tnSameEvent(a, b string) bool {
	return len(a) == len(b) && (unsafe.StringData(a) == unsafe.StringData(b) || (len(a) > 0 && a[0] == b[0] && a == b))
}

func TnEmit1[A any](e *TnEventEmitter, event string, a0 A) bool {
	if e.state == nil && !(len(event) == 5 && event[0] == 'e' && event == "error") {
		n := e.inlineN
		first := -1
		for i := 0; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				first = i
				break
			}
		}
		if first < 0 {
			return false
		}
		for i := first + 1; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				return tnEmit1Multi(e, event, first, i, a0)
			}
		}
		fn := e.inlineFn[first]
		switch f := fn.(type) {
		case func(A):
			f(a0)
		case func():
			f()
		default:
			TnInvoke(fn, a0)
		}
		return true
	}
	return e.emit(event, a0)
}

//go:noinline
func tnEmit1Multi[A any](e *TnEventEmitter, event string, first, second int, a0 A) bool {
	var matched [4]interface{}
	matched[0] = e.inlineFn[first]
	matched[1] = e.inlineFn[second]
	mn := 2
	for i := second + 1; i < e.inlineN; i++ {
		if tnSameEvent(e.inlineEv[i], event) {
			matched[mn] = e.inlineFn[i]
			mn++
		}
	}
	for i := 0; i < mn; i++ {
		switch f := matched[i].(type) {
		case func(A):
			f(a0)
		case func():
			f()
		default:
			TnInvoke(matched[i], a0)
		}
	}
	return true
}

func TnEmit2[A, B any](e *TnEventEmitter, event string, a0 A, a1 B) bool {
	if e.state == nil && !(len(event) == 5 && event[0] == 'e' && event == "error") {
		n := e.inlineN
		first := -1
		for i := 0; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				first = i
				break
			}
		}
		if first < 0 {
			return false
		}
		for i := first + 1; i < n; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				return tnEmit2Multi(e, event, first, i, a0, a1)
			}
		}
		fn := e.inlineFn[first]
		switch f := fn.(type) {
		case func(A, B):
			f(a0, a1)
		case func(A):
			f(a0)
		case func():
			f()
		default:
			TnInvoke(fn, a0, a1)
		}
		return true
	}
	return e.emit(event, a0, a1)
}

//go:noinline
func tnEmit2Multi[A, B any](e *TnEventEmitter, event string, first, second int, a0 A, a1 B) bool {
	var matched [4]interface{}
	matched[0] = e.inlineFn[first]
	matched[1] = e.inlineFn[second]
	mn := 2
	for i := second + 1; i < e.inlineN; i++ {
		if tnSameEvent(e.inlineEv[i], event) {
			matched[mn] = e.inlineFn[i]
			mn++
		}
	}
	for i := 0; i < mn; i++ {
		switch f := matched[i].(type) {
		case func(A, B):
			f(a0, a1)
		case func(A):
			f(a0)
		case func():
			f()
		default:
			TnInvoke(matched[i], a0, a1)
		}
	}
	return true
}

func (e *TnEventEmitter) emit(event string, args ...interface{}) bool {
	if e.state == nil {
		var matched [4]interface{}
		mn := 0
		for i := 0; i < e.inlineN; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				matched[mn] = e.inlineFn[i]
				mn++
			}
		}
		// events.errorMonitor sees an 'error' before the error listeners,
		// whatever their registration order
		if event == "error" {
			for i := 0; i < e.inlineN; i++ {
				if e.inlineEv[i] == TnErrorMonitor {
					TnInvoke(e.inlineFn[i], args...)
				}
			}
		}
		if mn == 0 {
			if event == "error" {
				if len(args) > 0 {
					if _, ok := args[0].(error); ok {
						panic(args[0])
					}
					panic(TnNodeError("Error", "ERR_UNHANDLED_ERROR", "Unhandled error. ("+fmt.Sprint(args[0])+")"))
				}
				panic(TnNodeError("Error", "ERR_UNHANDLED_ERROR", "Unhandled error."))
			}
			return false
		}
		for i := 0; i < mn; i++ {
			TnInvoke(matched[i], args...)
		}
		return true
	}
	s := e.st()
	// (listener lists are copy-on-write — adds append past this length, removals
	// build a new slice — so the list as it is now is the emit's snapshot; a
	// read lock is enough unless a once listener must be removed)
	s.mu.RLock()
	list := s.events[event]
	hasOnce := false
	for _, l := range list {
		if l.once {
			hasOnce = true
			break
		}
	}
	var monitors []*tnListener
	if event == "error" {
		monitors = s.events[TnErrorMonitor]
	}
	capture := s.captureRejections
	s.mu.RUnlock()
	if hasOnce {
		s.mu.Lock()
		list = s.events[event]
		// once listeners are removed before they run
		for i, l := range list {
			if l.once {
				kept := append([]*tnListener{}, list[:i]...)
				for _, rest := range list[i+1:] {
					if !rest.once {
						kept = append(kept, rest)
					}
				}
				e.setListeners(event, kept)
				break
			}
		}
		s.mu.Unlock()
	}
	for _, l := range monitors {
		TnInvoke(l.fn, args...)
	}
	if len(list) == 0 {
		if event == "error" {
			if len(args) > 0 {
				if _, ok := args[0].(error); ok {
					panic(args[0])
				}
				panic(TnNodeError("Error", "ERR_UNHANDLED_ERROR", "Unhandled error. ("+fmt.Sprint(args[0])+")"))
			}
			panic(TnNodeError("Error", "ERR_UNHANDLED_ERROR", "Unhandled error."))
		}
		return false
	}
	for _, l := range list {
		result := TnInvoke(l.fn, args...)
		// captureRejections: an async listener's rejection becomes an 'error' event
		if capture && event != "error" {
			tnCaptureRejection(e, result, event, args)
		}
	}
	return true
}

func tnCaptureRejection(e *TnEventEmitter, result interface{}, event string, args []interface{}) {
	rv := reflect.ValueOf(result)
	if !rv.IsValid() || rv.Kind() != reflect.Chan || rv.IsNil() {
		return
	}
	TnLoopRef()
	go func() {
		_, ok := rv.Recv()
		var reason interface{}
		rejected := false
		if !ok {
			reason, rejected = tnRejections.Load(result)
		}
		TnLoopPost(func() {
			defer TnLoopUnref()
			if !rejected {
				return
			}
			if h, ok := e.tnSelf.(tnRejectionHandler); ok {
				h.TnNodejsRejection(reason, event, args)
				return
			}
			e.emit("error", reason)
		})
	}()
}

// events.getMaxListeners(emitter) / events.setMaxListeners(n, ...emitters)
func TnEventsGetMaxListeners(target interface{}) float64 {
	if em, ok := target.(tnEmitterLike); ok {
		return em.tnEmitter().getMaxListeners()
	}
	return TnDefaultMaxListeners
}

func TnEventsSetMaxListeners(n float64, targets ...interface{}) {
	if len(targets) == 0 {
		TnDefaultMaxListeners = n
		return
	}
	for _, t := range targets {
		if em, ok := t.(tnEmitterLike); ok {
			em.tnEmitter().setMaxListeners(n)
		}
	}
}

// events.addAbortListener(signal, listener): a Disposable that removes it
type TnDisposable struct {
	dispose func()
}

func (d *TnDisposable) __dispose() {
	if d.dispose != nil {
		d.dispose()
		d.dispose = nil
	}
}

func TnAddAbortListener(signal *TnAbortSignal, listener interface{}) *TnDisposable {
	removed := false
	if signal.aborted {
		TnLoopPost(func() { TnInvoke(listener, TnNewEvent("abort")) })
		return &TnDisposable{}
	}
	signal.addEventListener("abort", func(ev *TnEvent) {
		if !removed {
			TnInvoke(listener, ev)
		}
	}, map[string]interface{}{"once": true})
	return &TnDisposable{dispose: func() { removed = true }}
}

func (e *TnEventEmitter) listeners(event string) []interface{} {
	if e.state == nil {
		out := []interface{}{}
		for i := 0; i < e.inlineN; i++ {
			if tnSameEvent(e.inlineEv[i], event) {
				out = append(out, e.inlineFn[i])
			}
		}
		return out
	}
	s := e.st()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []interface{}{}
	for _, l := range s.events[event] {
		out = append(out, l.fn)
	}
	return out
}

func (e *TnEventEmitter) rawListeners(event string) []interface{} { return e.listeners(event) }

func (e *TnEventEmitter) listenerCount(event string, fn ...interface{}) float64 {
	if e.state == nil {
		n := 0
		wantFilter := len(fn) > 0 && fn[0] != nil
		var wantID uintptr
		if wantFilter {
			wantID = tnFuncID(fn[0])
		}
		for i := 0; i < e.inlineN; i++ {
			if tnSameEvent(e.inlineEv[i], event) && (!wantFilter || tnFuncID(e.inlineFn[i]) == wantID) {
				n++
			}
		}
		return float64(n)
	}
	s := e.st()
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(fn) > 0 && fn[0] != nil {
		n := 0
		for _, l := range s.events[event] {
			if tnFuncID(l.fn) == tnFuncID(fn[0]) {
				n++
			}
		}
		return float64(n)
	}
	return float64(len(s.events[event]))
}

func (e *TnEventEmitter) eventNames() []string {
	if e.state == nil {
		out := []string{}
		for i := 0; i < e.inlineN; i++ {
			ev := e.inlineEv[i]
			seen := false
			for _, prev := range out {
				if prev == ev {
					seen = true
					break
				}
			}
			if !seen {
				out = append(out, ev)
			}
		}
		return out
	}
	s := e.st()
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string{}, s.order...)
}

func (e *TnEventEmitter) setMaxListeners(n float64) *TnEventEmitter {
	e.st().maxListeners = n
	return e
}

func (e *TnEventEmitter) getMaxListeners() float64 {
	if e.state == nil || e.state.maxListeners < 0 {
		return TnDefaultMaxListeners
	}
	return e.state.maxListeners
}

// events.once(emitter, name): a promise of the event's arguments; 'error' rejects it
func TnEventsOnce(target tnEmitterLike, event string, options ...interface{}) chan []interface{} {
	e := target.tnEmitter()
	ch := make(chan []interface{}, 1)
	var listener, errorListener func(args ...interface{})
	listener = func(args ...interface{}) {
		if event != "error" {
			e.removeListener("error", errorListener)
		}
		TnAsyncSend(ch, args)
	}
	errorListener = func(args ...interface{}) {
		e.removeListener(event, listener)
		var reason interface{}
		if len(args) > 0 {
			reason = args[0]
		}
		TnReject(ch, reason)
	}
	e.once(event, listener)
	if event != "error" {
		e.once("error", errorListener)
	}
	return ch
}

// events.on(emitter, name): an async iterator (channel) of each event's arguments
func TnEventsOn(target tnEmitterLike, event string, options ...interface{}) chan []interface{} {
	e := target.tnEmitter()
	ch := make(chan []interface{}, 4096)
	e.on(event, func(args ...interface{}) { ch <- args })
	return ch
}

func TnGetEventListeners(target tnEmitterLike, event string) []interface{} {
	return target.tnEmitter().listeners(event)
}

// EventTarget / Event (and AbortSignal, an EventTarget)
type TnEvent struct {
	eventType        string
	timeStamp        float64
	defaultPrevented bool
	cancelable       bool
	target           interface{}
	// CustomEvent's detail; ErrorEvent's message / filename / lineno / colno / error
	detail   interface{}
	message  string
	filename string
	lineno   float64
	colno    float64
	error_   interface{}
	// MessageEvent's data / origin / lastEventId; CloseEvent's code / reason / wasClean
	data        interface{}
	origin      string
	lastEventId string
	code        float64
	reason      string
	wasClean    bool
}

// new CustomEvent(type, { detail, cancelable })
func TnNewCustomEvent(eventType string, options ...interface{}) *TnEvent {
	ev := TnNewEvent(eventType, options...)
	if len(options) > 0 && options[0] != nil {
		ev.detail = TnGetValue(options[0], "detail")
	}
	return ev
}

// new ErrorEvent(type, { message, filename, lineno, colno, error })
func TnNewErrorEvent(eventType string, options ...interface{}) *TnEvent {
	ev := TnNewEvent(eventType, options...)
	if len(options) > 0 && options[0] != nil {
		o := options[0]
		if m, ok := TnGetValue(o, "message").(string); ok {
			ev.message = m
		}
		if f, ok := TnGetValue(o, "filename").(string); ok {
			ev.filename = f
		}
		if n, ok := TnGetValue(o, "lineno").(float64); ok {
			ev.lineno = n
		}
		if n, ok := TnGetValue(o, "colno").(float64); ok {
			ev.colno = n
		}
		ev.error_ = TnGetValue(o, "error")
	}
	return ev
}

func (ev *TnEvent) Get_detail() interface{}  { return ev.detail }
func (ev *TnEvent) Get_data() interface{}    { return ev.data }
func (ev *TnEvent) Get_origin() string       { return ev.origin }
func (ev *TnEvent) Get_lastEventId() string  { return ev.lastEventId }
func (ev *TnEvent) Get_code() float64        { return ev.code }
func (ev *TnEvent) Get_reason() string       { return ev.reason }
func (ev *TnEvent) Get_wasClean() bool       { return ev.wasClean }
func (ev *TnEvent) Get_message() string      { return ev.message }
func (ev *TnEvent) Get_filename() string     { return ev.filename }
func (ev *TnEvent) Get_lineno() float64      { return ev.lineno }
func (ev *TnEvent) Get_colno() float64       { return ev.colno }
func (ev *TnEvent) Get_error() interface{}   { return ev.error_ }

func TnNewEvent(eventType string, options ...interface{}) *TnEvent {
	ev := &TnEvent{eventType: eventType, timeStamp: float64(time.Now().UnixNano()) / 1e6}
	if len(options) > 0 && options[0] != nil {
		if c, ok := TnGetValue(options[0], "cancelable").(bool); ok {
			ev.cancelable = c
		}
	}
	return ev
}

func (ev *TnEvent) Get_type_() string           { return ev.eventType }
func (ev *TnEvent) Get_defaultPrevented() bool  { return ev.defaultPrevented }
func (ev *TnEvent) Get_target() interface{}     { return ev.target }
func (ev *TnEvent) Get_timeStamp() float64      { return ev.timeStamp }

// new MessageEvent(type, { data, origin, lastEventId })
func TnNewMessageEvent(eventType string, options ...interface{}) *TnEvent {
	ev := TnNewEvent(eventType, options...)
	if len(options) > 0 && options[0] != nil {
		ev.data = TnGetValue(options[0], "data")
		if o, ok := TnGetValue(options[0], "origin").(string); ok {
			ev.origin = o
		}
		if o, ok := TnGetValue(options[0], "lastEventId").(string); ok {
			ev.lastEventId = o
		}
	}
	return ev
}

// new CloseEvent(type, { code, reason, wasClean })
func TnNewCloseEvent(eventType string, options ...interface{}) *TnEvent {
	ev := TnNewEvent(eventType, options...)
	if len(options) > 0 && options[0] != nil {
		if n, ok := TnGetValue(options[0], "code").(float64); ok {
			ev.code = n
		}
		if s, ok := TnGetValue(options[0], "reason").(string); ok {
			ev.reason = s
		}
		if b, ok := TnGetValue(options[0], "wasClean").(bool); ok {
			ev.wasClean = b
		}
	}
	return ev
}

func (ev *TnEvent) preventDefault() {
	if ev.cancelable {
		ev.defaultPrevented = true
	}
}

type TnEventTarget struct {
	targetListeners map[string][]*tnListener
	tnSelf          interface{}
}

func TnNewEventTarget() *TnEventTarget { return &TnEventTarget{} }

func (t *TnEventTarget) addEventListener(eventType string, fn interface{}, options ...interface{}) {
	if fn == nil {
		return
	}
	if t.targetListeners == nil {
		t.targetListeners = map[string][]*tnListener{}
	}
	for _, l := range t.targetListeners[eventType] {
		if tnFuncID(l.fn) == tnFuncID(fn) {
			return
		}
	}
	once := false
	if len(options) > 0 && options[0] != nil {
		if o, ok := TnGetValue(options[0], "once").(bool); ok {
			once = o
		}
	}
	t.targetListeners[eventType] = append(t.targetListeners[eventType], &tnListener{fn: fn, once: once})
}

func (t *TnEventTarget) removeEventListener(eventType string, fn interface{}, options ...interface{}) {
	list := t.targetListeners[eventType]
	for i, l := range list {
		if tnFuncID(l.fn) == tnFuncID(fn) {
			t.targetListeners[eventType] = append(append([]*tnListener{}, list[:i]...), list[i+1:]...)
			return
		}
	}
}

func (t *TnEventTarget) dispatchEvent(ev *TnEvent) bool {
	if t.tnSelf != nil {
		ev.target = t.tnSelf
	} else {
		ev.target = t
	}
	for _, l := range append([]*tnListener{}, t.targetListeners[ev.eventType]...) {
		if l.once {
			t.removeEventListener(ev.eventType, l.fn)
		}
		TnInvoke(l.fn, ev)
	}
	return !ev.defaultPrevented
}

type TnAbortSignal struct {
	TnEventTarget
	aborted bool
	reason  interface{}
	onabort interface{}
}

func tnAbortError(message string, name string) *TnError {
	e := TnNodeError(name, "ABORT_ERR", message)
	e.props["code"] = tnDOMExceptionCodes[name]
	e.dom = true
	return e
}

func (s *TnAbortSignal) Get_aborted() bool      { return s.aborted }
func (s *TnAbortSignal) Get_reason() interface{} { return s.reason }
func (s *TnAbortSignal) Get_onabort() interface{} { return s.onabort }
func (s *TnAbortSignal) Set_onabort(fn interface{}) { s.onabort = fn }

func (s *TnAbortSignal) throwIfAborted() {
	if s.aborted {
		panic(s.reason)
	}
}

func (s *TnAbortSignal) abort(reason interface{}) {
	if s.aborted {
		return
	}
	s.aborted = true
	if reason == nil {
		reason = tnAbortError("This operation was aborted", "AbortError")
	}
	s.reason = reason
	ev := TnNewEvent("abort")
	if s.onabort != nil {
		TnInvoke(s.onabort, ev)
	}
	s.dispatchEvent(ev)
}

func TnNewAbortSignal() *TnAbortSignal {
	s := &TnAbortSignal{}
	s.tnSelf = s
	return s
}

func TnAbortSignalAbort(reason ...interface{}) *TnAbortSignal {
	s := TnNewAbortSignal()
	var r interface{}
	if len(reason) > 0 {
		r = reason[0]
	}
	s.abort(r)
	return s
}

// AbortSignal.timeout(ms): aborts with a TimeoutError (does not keep the process alive)
func TnAbortSignalTimeout(ms float64) *TnAbortSignal {
	s := TnNewAbortSignal()
	time.AfterFunc(time.Duration(ms*float64(time.Millisecond)), func() {
		TnLoopPost(func() { s.abort(tnAbortError("The operation was aborted due to timeout", "TimeoutError")) })
	})
	return s
}

func TnAbortSignalAny(signals []*TnAbortSignal) *TnAbortSignal {
	s := TnNewAbortSignal()
	for _, sig := range signals {
		if sig.aborted {
			s.abort(sig.reason)
			return s
		}
	}
	for _, sig := range signals {
		source := sig
		source.addEventListener("abort", func(ev *TnEvent) { s.abort(source.reason) })
	}
	return s
}

type TnAbortController struct {
	signal *TnAbortSignal
}

func TnNewAbortController() *TnAbortController {
	return &TnAbortController{signal: TnNewAbortSignal()}
}

func (c *TnAbortController) Get_signal() *TnAbortSignal { return c.signal }

func (c *TnAbortController) abort(reason ...interface{}) {
	var r interface{}
	if len(reason) > 0 {
		r = reason[0]
	}
	c.signal.abort(r)
}

// process.on(…): 'exit' runs before the process exits; signals arrive on the loop
var tnProcessEmitter = TnNewEventEmitter()
var tnSignalsWatched = map[string]bool{}
var tnSignalsMu sync.Mutex

// Set by the IPC helper in forked children: a 'message' listener keeps the channel open
var tnProcessMessageHook func()

func TnProcessOn(event string, fn interface{}, once bool) {
	if once {
		tnProcessEmitter.once(event, fn)
	} else {
		tnProcessEmitter.on(event, fn)
	}
	if event == "message" && tnProcessMessageHook != nil {
		tnProcessMessageHook()
	}
	sig, isSignal := map[string]os.Signal{"SIGINT": os.Interrupt, "SIGTERM": syscall.SIGTERM, "SIGHUP": syscall.SIGHUP}[event]
	if !isSignal {
		return
	}
	tnSignalsMu.Lock()
	defer tnSignalsMu.Unlock()
	if tnSignalsWatched[event] {
		return
	}
	tnSignalsWatched[event] = true
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, sig)
	go func() {
		for range ch {
			TnLoopPost(func() { tnProcessEmitter.emit(event, event) })
		}
	}()
}

func TnProcessEmitExit(code float64) {
	tnProcessEmitter.emit("exit", code)
}

func init() {
	tnBeforeExit = TnProcessEmitExit
	tnTypeConverters[reflect.TypeOf((*TnEventEmitter)(nil))] = func(v interface{}) (interface{}, bool) {
		if e, ok := v.(interface{ tnEmitter() *TnEventEmitter }); ok {
			return e.tnEmitter(), true
		}
		return nil, false
	}
}`;

const eventsSymbolHelper = `// Symbol event names: each symbol is its own listener key
func TnEventKey(v interface{}) string {
	switch k := v.(type) {
	case string:
		return k
	case *TnSymbol:
		return fmt.Sprintf("Symbol(%s)@%p", k.description, k)
	}
	return TnJSString(v)
}`;

const emitterAsyncResourceHelper = `// events.EventEmitterAsyncResource: an EventEmitter whose listeners run in
// the async context it was created in
type TnEventEmitterAsyncResource struct {
	TnEventEmitter
	res *TnAsyncResource
}

func TnNewEventEmitterAsyncResource(options ...interface{}) *TnEventEmitterAsyncResource {
	name := "EventEmitterAsyncResource"
	var opts interface{}
	if len(options) > 0 && options[0] != nil {
		opts = options[0]
		if n, ok := TnGetValue(opts, "name").(string); ok {
			name = n
		}
	}
	e := &TnEventEmitterAsyncResource{res: TnNewAsyncResource(name, opts)}
	if opts != nil {
		if b, ok := TnGetValue(opts, "captureRejections").(bool); ok {
			e.st().captureRejections = b
		}
	}
	return e
}

func (e *TnEventEmitterAsyncResource) tnEmitter() *TnEventEmitter { return &e.TnEventEmitter }

func (e *TnEventEmitterAsyncResource) emit(event string, args ...interface{}) bool {
	var out bool
	TnAsyncRun(e.res.ctx, func() { out = e.TnEventEmitter.emit(event, args...) })
	return out
}

func (e *TnEventEmitterAsyncResource) Get_asyncResource() *TnAsyncResource { return e.res }
func (e *TnEventEmitterAsyncResource) Get_asyncId() float64                { return e.res.id }
func (e *TnEventEmitterAsyncResource) Get_triggerAsyncId() float64         { return e.res.triggerID }
func (e *TnEventEmitterAsyncResource) emitDestroy()                        {}`;

const navigatorHelper = `// navigator.language: the OS locale (LANG / LC_ALL), en-US by default
func TnNavigatorLanguage() string {
	for _, name := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(name); v != "" {
			// C and its codeset forms (C.UTF-8) are not a language
			v = strings.SplitN(v, ".", 2)[0]
			if v != "C" && v != "POSIX" {
				return strings.ReplaceAll(v, "_", "-")
			}
		}
	}
	return "en-US"
}

type TnNavigator struct{}

var tnNavigator = &TnNavigator{}

func (n *TnNavigator) Get_hardwareConcurrency() float64 { return float64(runtime.NumCPU()) }
func (n *TnNavigator) Get_language() string            { return TnNavigatorLanguage() }
func (n *TnNavigator) Get_languages() []string         { return []string{TnNavigatorLanguage()} }
func (n *TnNavigator) Get_platform() string            { return TnNavigatorPlatform() }
func (n *TnNavigator) Get_userAgent() string           { return "Node.js/26" }

// navigator.platform as browsers name it
func TnNavigatorPlatform() string {
	switch runtime.GOOS {
	case "windows":
		return "Win32"
	case "darwin":
		return "MacIntel"
	case "linux":
		if runtime.GOARCH == "arm64" {
			return "Linux aarch64"
		}
		return "Linux x86_64"
	}
	return runtime.GOOS
}`;

const storageHelper = `// Web Storage (sessionStorage / localStorage): string keys and values
type TnStorage struct {
	items *TnMap[string, string]
	file  string
	mu    sync.Mutex
}

var tnSessionStorage, tnLocalStorage *TnStorage
var tnLocalStorageLoaded bool

func TnSessionStorage() *TnStorage {
	if tnSessionStorage == nil {
		tnSessionStorage = &TnStorage{items: TnNewMap[string, string]()}
	}
	return tnSessionStorage
}

// localStorage: undefined unless TN_LOCALSTORAGE_FILE names its file
func TnLocalStorage() *TnStorage {
	if !tnLocalStorageLoaded {
		tnLocalStorageLoaded = true
		if path := os.Getenv("TN_LOCALSTORAGE_FILE"); path != "" {
			st := &TnStorage{items: TnNewMap[string, string](), file: path}
			if data, err := os.ReadFile(path); err == nil {
				var pairs [][2]string
				if json.Unmarshal(data, &pairs) == nil {
					for _, p := range pairs {
						st.items.Set(p[0], p[1])
					}
				}
			}
			tnLocalStorage = st
		}
	}
	return tnLocalStorage
}

func (s *TnStorage) save() {
	if s.file == "" {
		return
	}
	pairs := [][2]string{}
	for _, k := range s.items.Keys() {
		pairs = append(pairs, [2]string{k, s.items.Get(k)})
	}
	data, _ := json.Marshal(pairs)
	os.WriteFile(s.file, data, 0o644)
}

func (s *TnStorage) Get_length() float64 { return float64(s.items.Len()) }

func (s *TnStorage) getItem(key interface{}) *string {
	if v, ok := s.items.Lookup(TnJSString(key)); ok {
		return &v
	}
	return nil
}

func (s *TnStorage) setItem(key interface{}, value interface{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items.Set(TnJSString(key), TnJSString(value))
	s.save()
}

func (s *TnStorage) removeItem(key interface{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items.Delete(TnJSString(key))
	s.save()
}

func (s *TnStorage) clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items.Clear()
	s.save()
}

func (s *TnStorage) key(index float64) *string {
	keys := s.items.Keys()
	if index < 0 || int(index) >= len(keys) {
		return nil
	}
	k := keys[int(index)]
	return &k
}`;

export function registerEvents(r: NodeRegistry): void {
  defineModule(r, 'events');
  r.namespaces['events.default'] = 'events.EventEmitter';
  defineHelper(r, 'nodeEvents', ['fmt', 'os', 'os/signal', 'reflect', 'sync', 'syscall', 'time', 'unsafe'], ['error', 'dynamic', 'nodeInvoke', 'promise', 'eventLoop', 'nodeProcess'], eventsHelper);
  const emitterMethods =
    'on=*TnEventEmitter; addListener=*TnEventEmitter; once=*TnEventEmitter; prependListener=*TnEventEmitter; prependOnceListener=*TnEventEmitter; off=*TnEventEmitter; removeListener=*TnEventEmitter; removeAllListeners=*TnEventEmitter; emit=bool; listeners=[]interface{}; rawListeners=[]interface{}; listenerCount=float64; eventNames=[]string; setMaxListeners=*TnEventEmitter; getMaxListeners=float64';
  defineClass(r, 'events.EventEmitter', '*TnEventEmitter', 'class', emitterMethods, 'tnSelf=interface{}', '', '');
  r.classes['events.default'] = r.classes['events.EventEmitter'];
  const use = () => r.helper('nodeEvents');
  // (a symbol event name: the listener key TnEventKey gives it)
  defineHelper(r, 'nodeEventsSymbol', ['fmt'], ['nodeEvents', 'symbol', 'dynamic'], eventsSymbolHelper);
  for (const name of ['on', 'addListener', 'once', 'prependListener', 'prependOnceListener', 'off', 'removeListener', 'removeAllListeners', 'emit', 'listeners', 'rawListeners', 'listenerCount']) {
    for (const cls of ['events.EventEmitter', 'events.EventEmitterAsyncResource']) {
      r.methods[`${cls}#${name}`] = (c: NodeCall) => {
        use();
        const args = c.args.slice();
        if (args.length > 0 && c.types[0] !== 'string') {
          r.helper('nodeEventsSymbol');
          args[0] = `TnEventKey(${args[0]})`;
        }
        if (name === 'emit' && cls === 'events.EventEmitter' && !c.nodes.some((n: any) => n?.kind === 'SpreadElement')) {
          if (args.length === 1) return `TnEmit0(${c.recv}.tnEmitter(), ${args[0]})`;
          if (args.length === 2 && args[1] !== 'nil' && c.types[1] && c.types[1] !== 'nil') return `TnEmit1(${c.recv}.tnEmitter(), ${args[0]}, ${args[1]})`;
          if (args.length === 3 && args[1] !== 'nil' && args[2] !== 'nil' && c.types[1] && c.types[1] !== 'nil' && c.types[2] && c.types[2] !== 'nil') {
            return `TnEmit2(${c.recv}.tnEmitter(), ${args[0]}, ${args[1]}, ${args[2]})`;
          }
        }
        return `${c.recv}.${name}(${args.join(', ')})`;
      };
    }
  }
  // EventEmitterAsyncResource
  defineHelper(r, 'nodeEventsAsyncResource', [], ['nodeEvents', 'nodeAsyncHooks'], emitterAsyncResourceHelper);
  defineClass(r, 'events.EventEmitterAsyncResource', '*TnEventEmitterAsyncResource', 'class', emitterMethods + '; emitDestroy=', '', 'asyncResource=*TnAsyncResource; asyncId=float64; triggerAsyncId=float64', '');
  r.constructors['events.EventEmitterAsyncResource'] = (call: NodeCall) => {
    r.helper('nodeEventsAsyncResource');
    return `TnNewEventEmitterAsyncResource(${call.args.join(', ')})`;
  };
  r.classes['events.EventEmitter.EventEmitterAsyncResource'] = r.classes['events.EventEmitterAsyncResource'];
  r.constructors['events.EventEmitter.EventEmitterAsyncResource'] = r.constructors['events.EventEmitterAsyncResource'];
  r.constructors['events.EventEmitter'] = (call: NodeCall) => {
    use();
    return `TnNewEventEmitter(${call.args.join(', ')})`;
  };
  const statics = (prefix: string) => {
    r.functions[`${prefix}.once`] = (call: NodeCall) => {
      use();
      return `TnEventsOnce(${call.args.join(', ')})`;
    };
    r.results[`${prefix}.once`] = 'chan []interface{}';
    r.functions[`${prefix}.on`] = (call: NodeCall) => {
      use();
      return `TnEventsOn(${call.args.join(', ')})`;
    };
    r.results[`${prefix}.on`] = 'chan []interface{}';
    r.functions[`${prefix}.getEventListeners`] = (call: NodeCall) => {
      use();
      return `TnGetEventListeners(${call.args.join(', ')})`;
    };
    r.results[`${prefix}.getEventListeners`] = '[]interface{}';
    r.functions[`${prefix}.listenerCount`] = (call: NodeCall) => {
      use();
      return `${call.args[0]}.tnEmitter().listenerCount(${call.args.slice(1).join(', ')})`;
    };
    r.results[`${prefix}.listenerCount`] = 'float64';
    r.values[`${prefix}.defaultMaxListeners`] = (_c: NodeCall) => {
      use();
      return 'TnDefaultMaxListeners';
    };
    r.valueTypes[`${prefix}.defaultMaxListeners`] = 'float64';
    r.functions[`${prefix}.defaultMaxListeners=`] = (call: NodeCall) => {
      use();
      return `TnDefaultMaxListeners = ${call.args[0]}`;
    };
  };
  statics('events');
  statics('events.EventEmitter');
  for (const prefix of ['events', 'events.EventEmitter']) {
    r.values[`${prefix}.errorMonitor`] = (_c: NodeCall) => {
      use();
      return 'TnErrorMonitor';
    };
    r.valueTypes[`${prefix}.errorMonitor`] = 'string';
    r.values[`${prefix}.captureRejections`] = (_c: NodeCall) => {
      use();
      return 'TnCaptureRejections';
    };
    r.valueTypes[`${prefix}.captureRejections`] = 'bool';
    // (the same symbol as Symbol.for('nodejs.rejection'))
    r.values[`${prefix}.captureRejectionSymbol`] = (_c: NodeCall) => {
      r.helper('symbol');
      return 'TnSymbolFor("nodejs.rejection")';
    };
    r.valueTypes[`${prefix}.captureRejectionSymbol`] = '*TnSymbol';
    r.functions[`${prefix}.captureRejections=`] = (call: NodeCall) => {
      use();
      return `TnCaptureRejections = ${call.args[0]}`;
    };
    r.functions[`${prefix}.getMaxListeners`] = (call: NodeCall) => {
      use();
      return `TnEventsGetMaxListeners(${call.args[0]})`;
    };
    r.results[`${prefix}.getMaxListeners`] = 'float64';
    r.functions[`${prefix}.setMaxListeners`] = (call: NodeCall) => {
      use();
      return `TnEventsSetMaxListeners(${call.args.join(', ')})`;
    };
    r.functions[`${prefix}.addAbortListener`] = (call: NodeCall) => {
      use();
      return `TnAddAbortListener(${call.args.join(', ')})`;
    };
    r.results[`${prefix}.addAbortListener`] = '*TnDisposable';
  }
  defineClass(r, 'events.Disposable', '*TnDisposable', 'class', '__dispose=', '', '', '');

  // EventTarget / Event / AbortController / AbortSignal (globals, also exported by node:events)
  defineClass(r, 'globals.Event', '*TnEvent', 'class', 'preventDefault=', '', 'type=string; defaultPrevented=bool; target=interface{}; timeStamp=float64; detail=interface{}; message=string; filename=string; lineno=float64; colno=float64; error=interface{}; data=interface{}; origin=string; lastEventId=string; code=float64; reason=string; wasClean=bool', '');
  defineClass(r, 'globals.EventTarget', '*TnEventTarget', 'class', 'addEventListener=; removeEventListener=; dispatchEvent=bool', '', '', '');
  defineClass(
    r,
    'globals.AbortSignal',
    '*TnAbortSignal',
    'class',
    'addEventListener=; removeEventListener=; dispatchEvent=bool; throwIfAborted=',
    '',
    'aborted=bool; reason=interface{}; onabort=interface{}',
    'onabort'
  );
  defineClass(r, 'globals.AbortController', '*TnAbortController', 'class', 'abort=', '', 'signal=*TnAbortSignal', '');
  for (const name of ['Event', 'EventTarget', 'AbortSignal', 'AbortController']) {
    r.globals[name] = `globals.${name}`;
    r.classes[`events.${name}`] = r.classes[`globals.${name}`];
    r.namespaces[`events.${name}`] = `globals.${name}`;
  }
  r.constructors['globals.Event'] = (call: NodeCall) => {
    use();
    return `TnNewEvent(${call.args.join(', ')})`;
  };
  // CustomEvent / ErrorEvent / MessageEvent / CloseEvent: Events with their extra fields
  for (const [name, ctor] of [
    ['CustomEvent', 'TnNewCustomEvent'],
    ['ErrorEvent', 'TnNewErrorEvent'],
    ['MessageEvent', 'TnNewMessageEvent'],
    ['CloseEvent', 'TnNewCloseEvent']
  ]) {
    r.classes[`globals.${name}`] = r.classes['globals.Event'];
    r.globals[name] = `globals.${name}`;
    r.constructors[`globals.${name}`] = (call: NodeCall) => {
      use();
      return `${ctor}(${call.args.join(', ')})`;
    };
  }

  // navigator: the process as a browser would describe it (Node 21+)
  defineHelper(r, 'nodeNavigator', ['os', 'runtime', 'strings'], [], navigatorHelper);
  // (a value: navigator?.userAgent and passing it around work)
  defineClass(r, 'globals.Navigator', '*TnNavigator', 'class', '', '', 'hardwareConcurrency=float64; language=string; languages=[]string; platform=string; userAgent=string', '');
  r.globals['navigator'] = 'navigator';
  r.values['navigator'] = (_c: NodeCall) => {
    r.helper('nodeNavigator');
    return 'tnNavigator';
  };
  r.valueTypes['navigator'] = '*TnNavigator';

  // Web Storage: sessionStorage in memory; localStorage persisted to the file
  // TN_LOCALSTORAGE_FILE names (Node's --localstorage-file), else undefined
  defineHelper(r, 'nodeWebStorage', ['encoding/json', 'os', 'sync'], ['orderedMap', 'dynamic', 'error'], storageHelper);
  defineClass(r, 'globals.Storage', '*TnStorage', 'class', 'getItem=*string; setItem=; removeItem=; clear=; key=*string', '', 'length=float64', '');
  r.globals['Storage'] = 'globals.Storage';
  r.globals['sessionStorage'] = 'sessionStorage';
  r.globals['localStorage'] = 'localStorage';
  r.values['sessionStorage'] = (_c: NodeCall) => {
    r.helper('nodeWebStorage');
    return 'TnSessionStorage()';
  };
  r.valueTypes['sessionStorage'] = '*TnStorage';
  r.values['localStorage'] = (_c: NodeCall) => {
    r.helper('nodeWebStorage');
    return 'TnLocalStorage()';
  };
  r.valueTypes['localStorage'] = '*TnStorage';
  r.constructors['globals.EventTarget'] = (_c: NodeCall) => {
    use();
    return 'TnNewEventTarget()';
  };
  r.constructors['globals.AbortController'] = (_c: NodeCall) => {
    use();
    return 'TnNewAbortController()';
  };
  r.functions['globals.AbortSignal.abort'] = (call: NodeCall) => {
    use();
    return `TnAbortSignalAbort(${call.args.join(', ')})`;
  };
  r.functions['globals.AbortSignal.timeout'] = (call: NodeCall) => {
    use();
    return `TnAbortSignalTimeout(${call.args[0]})`;
  };
  r.functions['globals.AbortSignal.any'] = (call: NodeCall) => {
    use();
    return `TnAbortSignalAny(${call.args[0]})`;
  };
  setResults(r, 'globals.AbortSignal', 'abort=*TnAbortSignal; timeout=*TnAbortSignal; any=*TnAbortSignal');
  r.paramTypers['globals.EventTarget#addEventListener'] = (_n: any[]) => ['*TnEvent'];
  r.paramTypers['globals.AbortSignal#addEventListener'] = (_n: any[]) => ['*TnEvent'];

  // process.on / once / off / emit
  const processOn = (once: boolean) => (call: NodeCall) => {
    use();
    // IPC events of forked children
    const event = call.nodes[0];
    if (event && event.kind === 'StringLiteral' && (event.text === 'message' || event.text === 'disconnect')) r.helper('nodeIpc');
    return `TnProcessOn(${call.args[0]}, ${call.args[1]}, ${once})`;
  };
  r.functions['process.on'] = processOn(false);
  r.functions['process.addListener'] = processOn(false);
  r.functions['process.once'] = processOn(true);
  r.functions['process.off'] = (call: NodeCall) => {
    use();
    return `tnProcessEmitter.off(${call.args.join(', ')})`;
  };
  r.functions['process.removeListener'] = r.functions['process.off'];
  r.functions['process.emit'] = (call: NodeCall) => {
    use();
    return `tnProcessEmitter.emit(${call.args.join(', ')})`;
  };
  r.functions['process.listenerCount'] = (call: NodeCall) => {
    use();
    return `tnProcessEmitter.listenerCount(${call.args.join(', ')})`;
  };
  setResults(r, 'process', 'emit=bool; listenerCount=float64');
  r.paramTypers['process.on'] = (nodes: any[]) => {
    const event = nodes[0];
    const name = event && event.kind === 'StringLiteral' ? String(event.text) : '';
    if (name === 'exit') return ['float64'];
    // 'message' also passes the handle sent with it (send(msg, socket))
    if (name === 'message') return ['interface{}', 'interface{}'];
    if (name === 'disconnect') return [];
    return ['string'];
  };
  r.paramTypers['process.once'] = r.paramTypers['process.on'];
}
