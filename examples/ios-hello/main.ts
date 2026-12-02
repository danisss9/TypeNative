// Cross-platform WebView app (runs on Desktop, Node.js, Android, and iOS).
// Demonstrates expose() RPC, onIpcMessage(), Notification, and custom HTML UI.
import { Application, Notification } from '@webviewjs/webview';
import os from 'node:os';

const app = new Application();
const win = app.createBrowserWindow({
  title: 'Hello TypeNative',
  width: 390,
  height: 844,
  logical: true
});

let counter = 0;

const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Hello TypeNative</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif; margin: 0; padding: calc(24px + env(safe-area-inset-top)) 24px 24px; background: #0f172a; color: #f8fafc; }
    h1 { font-size: 1.5rem; margin-top: 0; }
    .card { background: #1e293b; border-radius: 12px; padding: 16px; margin-bottom: 16px; }
    button { background: #6366f1; color: #fff; border: 0; border-radius: 8px; padding: 10px 16px; font-size: 1rem; margin-right: 8px; margin-bottom: 8px; }
    pre { background: #020617; padding: 12px; border-radius: 8px; overflow-x: auto; }
  </style>
</head>
<body>
  <h1>TypeNative iOS WebView</h1>
  <div class="card">
    <button id="inc">Increment</button>
    <button id="notify">Notify</button>
    <button id="ping">IPC Ping</button>
  </div>
  <pre id="out">Ready.</pre>
  <script>
    const out = document.getElementById('out');
    document.getElementById('inc').addEventListener('click', async () => {
      const info = await window.backend.increment();
      out.textContent = JSON.stringify(info, null, 2);
    });
    document.getElementById('notify').addEventListener('click', async () => {
      await window.backend.notify('TypeNative', 'Hello from native TypeScript!');
      out.textContent = 'Notification sent.';
    });
    document.getElementById('ping').addEventListener('click', () => {
      window.ipc.postMessage('ping-from-webview');
      out.textContent = 'Sent IPC ping.';
    });
  </script>
</body>
</html>`;

const view = win.createWebview({
  html,
  enableDevtools: true
});

view.expose('backend', {
  increment: () => {
    counter++;
    return {
      count: counter,
      platform: process.platform,
      arch: os.arch(),
      home: os.homedir()
    };
  },
  notify: (title: string, body: string) => {
    new Notification(title, { body });
    return true;
  }
});

view.onIpcMessage((msg) => {
  const text = Buffer.from(msg.body).toString('utf-8');
  console.log('IPC received:', text);
  view.evaluateScript(`document.getElementById('out').textContent = ${JSON.stringify('Echo: ' + text)};`);
});

app.on('application-close-requested', () => {
  process.exit(0);
});

app.run();
