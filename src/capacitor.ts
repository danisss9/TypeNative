// Capacitor & Cordova plugin discovery and sync helpers for Android & iOS.
// Kept free of Node-only dependencies so this module transpiles cleanly with
// TypeNative itself.

import fs from 'node:fs';
import path from 'node:path';

export interface CapacitorAndroidPluginInfo {
  srcDir: string;
  classpaths: string[];
}

export interface CapacitorIosPluginInfo {
  srcDir: string;
  spmPackagePath: string | null;
  spmProductName: string | null;
  podspecPath: string | null;
  podspecName: string | null;
  classList: string[];
}

export interface CapacitorPluginInfo {
  name: string;
  id: string;
  rootDir: string;
  android: CapacitorAndroidPluginInfo | null;
  ios: CapacitorIosPluginInfo | null;
}

export interface CordovaJsModule {
  src: string;
  name: string;
  clobbers: string[];
  merges: string[];
  runs: boolean;
}

export interface CordovaFileCopy {
  src: string;
  targetDir: string;
}

export interface CordovaConfigFile {
  target: string;
  parent: string;
  innerXml: string;
}

export interface CordovaPlatformInfo {
  sourceFiles: CordovaFileCopy[];
  resourceFiles: CordovaFileCopy[];
  headerFiles: CordovaFileCopy[];
  frameworks: string[];
  configFiles: CordovaConfigFile[];
  jsModules: CordovaJsModule[];
}

export interface CordovaPluginInfo {
  name: string;
  id: string;
  version: string;
  rootDir: string;
  hasHooks: boolean;
  android: CordovaPlatformInfo | null;
  ios: CordovaPlatformInfo | null;
}

export interface CapacitorDiscoveryResult {
  projectRoot: string | null;
  capacitorCoreDir: string | null;
  capacitorAndroidDir: string | null;
  capacitorIosDir: string | null;
  capacitorPlugins: CapacitorPluginInfo[];
  cordovaPlugins: CordovaPluginInfo[];
  warnings: string[];
}

export function toPosixPath(p: string): string {
  return p.split('\\').join('/');
}

export function sanitizeGradleModuleName(pkgName: string): string {
  let out = pkgName.replace(/^@/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (!out) out = 'plugin';
  return out;
}

function findNearestPackageJson(startDir: string): string | null {
  let dir = path.resolve(startDir);
  while (true) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function resolveNodeModuleDir(startDir: string, pkgName: string): string | null {
  let dir = path.resolve(startDir);
  while (true) {
    const candidate = path.join(dir, 'node_modules', pkgName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function collectFilesWithExts(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for (const child of collectFilesWithExts(full, exts)) out.push(child);
    } else {
      for (const ext of exts) {
        if (entry.endsWith(ext)) {
          out.push(full);
          break;
        }
      }
    }
  }
  return out;
}

function scanAndroidPluginClasspaths(androidSrcDir: string): string[] {
  const mainDir = path.join(androidSrcDir, 'src', 'main');
  const searchDir = fs.existsSync(mainDir) ? mainDir : androidSrcDir;
  const files = collectFilesWithExts(searchDir, ['.java', '.kt']);
  const classpaths: string[] = [];
  for (const file of files) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    if (!content.includes('@CapacitorPlugin') && !content.includes('@NativePlugin')) {
      continue;
    }
    const pkgMatch = content.match(/^\s*package\s+([a-zA-Z0-9_.]+)/m);
    const clsMatch = content.match(/\bclass\s+([A-Za-z0-9_]+)/);
    if (pkgMatch && clsMatch) {
      const fqcn = `${pkgMatch[1]}.${clsMatch[1]}`;
      if (!classpaths.includes(fqcn)) classpaths.push(fqcn);
    }
  }
  return classpaths;
}

function parseSpmProductName(packageSwiftPath: string): string | null {
  try {
    const content = fs.readFileSync(packageSwiftPath, 'utf-8');
    const libMatch = content.match(/\.library\s*\(\s*name\s*:\s*"([^"]+)"/);
    if (libMatch && libMatch[1]) return libMatch[1];
    const pkgMatch = content.match(/Package\s*\(\s*name\s*:\s*"([^"]+)"/);
    if (pkgMatch && pkgMatch[1]) return pkgMatch[1];
  } catch {
    /* ignore */
  }
  return null;
}

function findPodspec(rootDir: string): { podspecPath: string; podspecName: string } | null {
  if (!fs.existsSync(rootDir)) return null;
  for (const entry of fs.readdirSync(rootDir)) {
    if (entry.endsWith('.podspec')) {
      const full = path.join(rootDir, entry);
      let name = entry.slice(0, -'.podspec'.length);
      try {
        const content = fs.readFileSync(full, 'utf-8');
        const m = content.match(/\.name\s*=\s*['"]([^'"]+)['"]/);
        if (m && m[1]) name = m[1];
      } catch {
        /* ignore */
      }
      return { podspecPath: full, podspecName: name };
    }
  }
  return null;
}

function scanIosPluginClasses(iosSrcDir: string): string[] {
  const files = collectFilesWithExts(iosSrcDir, ['.swift', '.m', '.mm']);
  const classes: string[] = [];
  for (const file of files) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    if (file.endsWith('.swift')) {
      // Match Swift classes conforming to CAPBridgedPlugin or subclassing CAPPlugin
      const re = /class\s+([A-Za-z0-9_]+)\s*:\s*[^{]*\b(?:CAPPlugin|CAPBridgedPlugin)\b/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        if (!classes.includes(m[1])) classes.push(m[1]);
      }
    } else {
      // Match ObjC CAP_PLUGIN(ClassName, ...)
      const re = /CAP_PLUGIN\s*\(\s*([A-Za-z0-9_]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        if (!classes.includes(m[1])) classes.push(m[1]);
      }
    }
  }
  return classes;
}

function parseXmlAttr(tagText: string, attr: string): string {
  const re = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = tagText.match(re);
  if (!m) return '';
  return m[1] !== undefined ? m[1] : (m[2] ?? '');
}

function extractXmlBlocks(xml: string, tagName: string): { attrs: string; inner: string }[] {
  const out: { attrs: string; inner: string }[] = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: m[1] ?? '', inner: m[2] ?? '' });
  }
  return out;
}

function extractXmlSelfClosingOrOpen(xml: string, tagName: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

function parseCordovaJsModules(xmlSection: string): CordovaJsModule[] {
  const out: CordovaJsModule[] = [];
  for (const blk of extractXmlBlocks(xmlSection, 'js-module')) {
    const src = parseXmlAttr(blk.attrs, 'src');
    const name = parseXmlAttr(blk.attrs, 'name');
    if (!src) continue;
    const clobbers: string[] = [];
    for (const a of extractXmlSelfClosingOrOpen(blk.inner, 'clobbers')) {
      const t = parseXmlAttr(a, 'target');
      if (t) clobbers.push(t);
    }
    const merges: string[] = [];
    for (const a of extractXmlSelfClosingOrOpen(blk.inner, 'merges')) {
      const t = parseXmlAttr(a, 'target');
      if (t) merges.push(t);
    }
    const runs = /<runs\b/.test(blk.inner);
    out.push({ src, name: name || path.basename(src, '.js'), clobbers, merges, runs });
  }
  return out;
}

function parseCordovaPlatform(xml: string, platformName: 'android' | 'ios', rootJsModules: CordovaJsModule[]): CordovaPlatformInfo | null {
  const blocks = extractXmlBlocks(xml, 'platform');
  let matchedInner = '';
  for (const blk of blocks) {
    if (parseXmlAttr(blk.attrs, 'name') === platformName) {
      matchedInner += '\n' + blk.inner;
    }
  }
  if (!matchedInner) return null;

  const sourceFiles: CordovaFileCopy[] = [];
  for (const a of extractXmlSelfClosingOrOpen(matchedInner, 'source-file')) {
    const src = parseXmlAttr(a, 'src');
    const targetDir = parseXmlAttr(a, 'target-dir');
    if (src) sourceFiles.push({ src, targetDir });
  }
  const resourceFiles: CordovaFileCopy[] = [];
  for (const a of extractXmlSelfClosingOrOpen(matchedInner, 'resource-file')) {
    const src = parseXmlAttr(a, 'src');
    const targetDir = parseXmlAttr(a, 'target') || parseXmlAttr(a, 'target-dir');
    if (src) resourceFiles.push({ src, targetDir });
  }
  const headerFiles: CordovaFileCopy[] = [];
  for (const a of extractXmlSelfClosingOrOpen(matchedInner, 'header-file')) {
    const src = parseXmlAttr(a, 'src');
    const targetDir = parseXmlAttr(a, 'target-dir');
    if (src) headerFiles.push({ src, targetDir });
  }
  const frameworks: string[] = [];
  for (const a of extractXmlSelfClosingOrOpen(matchedInner, 'framework')) {
    const src = parseXmlAttr(a, 'src');
    const custom = parseXmlAttr(a, 'custom');
    if (src && custom !== 'true') frameworks.push(src);
  }
  const configFiles: CordovaConfigFile[] = [];
  for (const blk of extractXmlBlocks(matchedInner, 'config-file')) {
    const target = parseXmlAttr(blk.attrs, 'target');
    const parent = parseXmlAttr(blk.attrs, 'parent');
    if (target) {
      configFiles.push({ target, parent, innerXml: blk.inner.trim() });
    }
  }
  const platformJs = parseCordovaJsModules(matchedInner);
  const jsModules = [...rootJsModules, ...platformJs];

  return { sourceFiles, resourceFiles, headerFiles, frameworks, configFiles, jsModules };
}

function parseCordovaPluginXml(pkgName: string, rootDir: string, xmlPath: string): CordovaPluginInfo | null {
  let xml = '';
  try {
    xml = fs.readFileSync(xmlPath, 'utf-8');
  } catch {
    return null;
  }
  const pluginOpen = xml.match(/<plugin\b([^>]*)>/);
  if (!pluginOpen) return null;
  const id = parseXmlAttr(pluginOpen[1], 'id') || pkgName;
  const version = parseXmlAttr(pluginOpen[1], 'version') || '1.0.0';
  const hasHooks = /<hook\b/.test(xml);

  // Strip <platform>...</platform> to get top-level <js-module> definitions
  const withoutPlatforms = xml.replace(/<platform\b[^>]*>[\s\S]*?<\/platform>/g, '');
  const rootJsModules = parseCordovaJsModules(withoutPlatforms);

  const android = parseCordovaPlatform(xml, 'android', rootJsModules);
  const ios = parseCordovaPlatform(xml, 'ios', rootJsModules);

  return { name: pkgName, id, version, rootDir, hasHooks, android, ios };
}

export function discoverCapacitorPlugins(startDir: string): CapacitorDiscoveryResult {
  const result: CapacitorDiscoveryResult = {
    projectRoot: null,
    capacitorCoreDir: null,
    capacitorAndroidDir: null,
    capacitorIosDir: null,
    capacitorPlugins: [],
    cordovaPlugins: [],
    warnings: []
  };

  const projectRoot = findNearestPackageJson(startDir);
  if (!projectRoot) return result;
  result.projectRoot = projectRoot;

  // Locate core Capacitor runtime packages
  result.capacitorCoreDir = resolveNodeModuleDir(projectRoot, '@capacitor/core');
  const capAndroidPkg = resolveNodeModuleDir(projectRoot, '@capacitor/android');
  if (capAndroidPkg) {
    const capSub = path.join(capAndroidPkg, 'capacitor');
    result.capacitorAndroidDir = fs.existsSync(capSub) ? capSub : capAndroidPkg;
  }
  result.capacitorIosDir = resolveNodeModuleDir(projectRoot, '@capacitor/ios');

  let rootPkg: Record<string, any>;
  try {
    rootPkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8')) as Record<string, any>;
  } catch {
    return result;
  }

  const depNames: string[] = [];
  for (const field of ['dependencies', 'optionalDependencies']) {
    const section = rootPkg[field];
    if (section && typeof section === 'object') {
      for (const k of Object.keys(section)) {
        if (!depNames.includes(k)) depNames.push(k);
      }
    }
  }

  for (const pkgName of depNames) {
    if (
      pkgName === '@capacitor/core' ||
      pkgName === '@capacitor/android' ||
      pkgName === '@capacitor/ios' ||
      pkgName === '@capacitor/cli'
    ) {
      continue;
    }
    const pkgDir = resolveNodeModuleDir(projectRoot, pkgName);
    if (!pkgDir) continue;

    let pkgJson: Record<string, any>;
    try {
      pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as Record<string, any>;
    } catch {
      continue;
    }

    if (pkgJson.capacitor && typeof pkgJson.capacitor === 'object') {
      const capMeta = pkgJson.capacitor as Record<string, any>;
      let androidInfo: CapacitorAndroidPluginInfo | null = null;
      if (capMeta.android && typeof capMeta.android === 'object') {
        const relSrc = typeof capMeta.android.src === 'string' ? capMeta.android.src : 'android';
        const androidSrcDir = path.resolve(pkgDir, relSrc);
        if (fs.existsSync(androidSrcDir)) {
          const classpaths = scanAndroidPluginClasspaths(androidSrcDir);
          androidInfo = { srcDir: androidSrcDir, classpaths };
        }
      }

      let iosInfo: CapacitorIosPluginInfo | null = null;
      if (capMeta.ios && typeof capMeta.ios === 'object') {
        const relSrc = typeof capMeta.ios.src === 'string' ? capMeta.ios.src : 'ios';
        const iosSrcDir = path.resolve(pkgDir, relSrc);
        if (fs.existsSync(iosSrcDir)) {
          const pkgSwift = path.join(pkgDir, 'Package.swift');
          const spmPackagePath = fs.existsSync(pkgSwift) ? pkgDir : null;
          const spmProductName = spmPackagePath ? parseSpmProductName(pkgSwift) : null;
          const pod = findPodspec(pkgDir);
          const classList = scanIosPluginClasses(iosSrcDir);
          iosInfo = {
            srcDir: iosSrcDir,
            spmPackagePath,
            spmProductName,
            podspecPath: pod ? pod.podspecPath : null,
            podspecName: pod ? pod.podspecName : null,
            classList
          };
        }
      }

      if (androidInfo || iosInfo) {
        result.capacitorPlugins.push({
          name: pkgName,
          id: sanitizeGradleModuleName(pkgName),
          rootDir: pkgDir,
          android: androidInfo,
          ios: iosInfo
        });
      }
      continue;
    }

    const pluginXml = path.join(pkgDir, 'plugin.xml');
    if (fs.existsSync(pluginXml)) {
      const cordova = parseCordovaPluginXml(pkgName, pkgDir, pluginXml);
      if (cordova) {
        if (cordova.hasHooks) {
          result.warnings.push(
            `Cordova plugin '${pkgName}' defines <hook> scripts; Cordova hooks are not executed by TypeNative.`
          );
        }
        result.cordovaPlugins.push(cordova);
      }
    }
  }

  return result;
}

// Extracts literal custom URL schemes from source code calls like
// win.registerProtocol('app', ...) so iOS CAPBridgeViewController can
// pre-register WKURLSchemeHandler before WKWebView creation.
export function extractStaticProtocolSchemes(sourceCode: string): string[] {
  const out: string[] = [];
  const re = /\.registerProtocol\s*\(\s*['"]([a-zA-Z][a-zA-Z0-9+.-]*)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sourceCode)) !== null) {
    const scheme = m[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'file' && scheme !== 'about' && !out.includes(scheme)) {
      out.push(scheme);
    }
  }
  return out;
}

export function generateCapacitorConfigJson(
  appId: string,
  appName: string,
  iosPackageClassList: string[] | null,
  extraConfig: Record<string, any> | null
): string {
  const cfg: Record<string, any> = {
    appId,
    appName,
    webDir: 'public'
  };
  if (extraConfig) {
    for (const key of Object.keys(extraConfig)) {
      cfg[key] = extraConfig[key];
    }
  }
  if (iosPackageClassList && iosPackageClassList.length > 0) {
    cfg.packageClassList = iosPackageClassList;
  }
  return JSON.stringify(cfg, null, 2) + '\n';
}

export function generateCapacitorPluginsJson(plugins: CapacitorPluginInfo[]): string {
  const entries: { pkg: string; classpath: string }[] = [];
  for (const p of plugins) {
    if (!p.android) continue;
    for (const cp of p.android.classpaths) {
      entries.push({ pkg: p.name, classpath: cp });
    }
  }
  return JSON.stringify(entries, null, 2) + '\n';
}

export function generateCapacitorBootHtml(appName: string, hasCordova: boolean): string {
  const cordovaTags = hasCordova
    ? '\n  <script src="cordova.js"></script>\n  <script src="cordova_plugins.js"></script>'
    : '';
  const escaped = appName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escaped}</title>${cordovaTags}
</head>
<body></body>
</html>
`;
}

export function emitCordovaPublicAssets(
  publicDir: string,
  cordovaPlugins: CordovaPluginInfo[],
  platform: 'android' | 'ios',
  capRuntimeDir: string | null
): void {
  if (cordovaPlugins.length === 0) return;
  fs.mkdirSync(publicDir, { recursive: true });

  // Copy cordova.js from Capacitor runtime if available
  const cordovaJsCandidates: string[] = [];
  if (capRuntimeDir) {
    cordovaJsCandidates.push(
      path.join(capRuntimeDir, 'src', 'main', 'assets', 'native-bridge.js'),
      path.join(capRuntimeDir, '..', 'assets', 'cordova.js'),
      path.join(capRuntimeDir, 'assets', 'cordova.js')
    );
  }
  const destCordovaJs = path.join(publicDir, 'cordova.js');
  let copiedCordova = false;
  for (const c of cordovaJsCandidates) {
    if (c.endsWith('cordova.js') && fs.existsSync(c)) {
      fs.copyFileSync(c, destCordovaJs);
      copiedCordova = true;
      break;
    }
  }
  if (!copiedCordova) {
    fs.writeFileSync(
      destCordovaJs,
      '// Capacitor Cordova compatibility shim placeholder (provided by @capacitor runtime)\n'
    );
  }

  const moduleEntries: Record<string, any>[] = [];
  const metadata: Record<string, string> = {};

  for (const plugin of cordovaPlugins) {
    const plat = platform === 'android' ? plugin.android : plugin.ios;
    if (!plat) continue;
    metadata[plugin.id] = plugin.version;
    for (const mod of plat.jsModules) {
      const srcFile = path.resolve(plugin.rootDir, mod.src);
      const relOut = `plugins/${plugin.id}/${mod.src}`;
      const dstFile = path.join(publicDir, 'plugins', plugin.id, mod.src);
      if (fs.existsSync(srcFile)) {
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        const rawJs = fs.readFileSync(srcFile, 'utf-8');
        const wrapped = `cordova.define("${plugin.id}.${mod.name}", function(require, exports, module) {\n${rawJs}\n});\n`;
        fs.writeFileSync(dstFile, wrapped);
      }
      const entry: Record<string, any> = {
        id: `${plugin.id}.${mod.name}`,
        file: relOut,
        pluginId: plugin.id
      };
      if (mod.clobbers.length > 0) entry.clobbers = mod.clobbers;
      if (mod.merges.length > 0) entry.merges = mod.merges;
      if (mod.runs) entry.runs = true;
      moduleEntries.push(entry);
    }
  }

  const cordovaPluginsJs = `cordova.define('cordova/plugin_list', function(require, exports, module) {
module.exports = ${JSON.stringify(moduleEntries, null, 2)};
module.exports.metadata = ${JSON.stringify(metadata, null, 2)};
});
`;
  fs.writeFileSync(path.join(publicDir, 'cordova_plugins.js'), cordovaPluginsJs);
}

export function emitCordovaAndroidSubproject(
  projectDir: string,
  cordovaPlugins: CordovaPluginInfo[]
): { extraManifestPermissions: string[]; extraManifestAppXml: string[] } {
  const extraManifestPermissions: string[] = [];
  const extraManifestAppXml: string[] = [];
  if (cordovaPlugins.length === 0) {
    return { extraManifestPermissions, extraManifestAppXml };
  }

  const subDir = path.join(projectDir, 'capacitor-cordova-android-plugins');
  const srcMain = path.join(subDir, 'src', 'main');
  const javaDir = path.join(srcMain, 'java');
  const resDir = path.join(srcMain, 'res');
  const xmlDir = path.join(resDir, 'xml');
  fs.mkdirSync(javaDir, { recursive: true });
  fs.mkdirSync(xmlDir, { recursive: true });

  const configFeatures: string[] = [];
  const gradleDeps: string[] = [];

  for (const plugin of cordovaPlugins) {
    if (!plugin.android) continue;
    for (const sf of plugin.android.sourceFiles) {
      const src = path.resolve(plugin.rootDir, sf.src);
      if (!fs.existsSync(src)) continue;
      // Cordova target-dir is typically "src/org/apache/cordova/..."
      const relTarget = sf.targetDir.replace(/^src[\\/]/, '');
      const destDir = path.join(javaDir, relTarget);
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(src, path.join(destDir, path.basename(src)));
    }
    for (const rf of plugin.android.resourceFiles) {
      const src = path.resolve(plugin.rootDir, rf.src);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(srcMain, rf.targetDir);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
    for (const fw of plugin.android.frameworks) {
      if (fw.includes(':')) {
        gradleDeps.push(`    implementation "${fw}"`);
      }
    }
    for (const cf of plugin.android.configFiles) {
      if (cf.target.endsWith('config.xml')) {
        configFeatures.push(cf.innerXml);
      } else if (cf.target.endsWith('AndroidManifest.xml')) {
        if (cf.parent.includes('application')) {
          extraManifestAppXml.push(cf.innerXml);
        } else {
          // Extract <uses-permission android:name="..." />
          for (const permAttr of extractXmlSelfClosingOrOpen(cf.innerXml, 'uses-permission')) {
            const pName = parseXmlAttr(permAttr, 'android:name');
            if (pName && !extraManifestPermissions.includes(pName)) {
              extraManifestPermissions.push(pName);
            }
          }
        }
      }
    }
  }

  fs.writeFileSync(
    path.join(srcMain, 'AndroidManifest.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
</manifest>
`
  );

  fs.writeFileSync(
    path.join(xmlDir, 'config.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<widget version="1.0.0" xmlns="http://www.w3.org/ns/widgets">
${configFeatures.map((f) => '  ' + f).join('\n')}
</widget>
`
  );

  fs.writeFileSync(
    path.join(subDir, 'build.gradle'),
    `apply plugin: 'com.android.library'

android {
    namespace "capacitor.cordova.android.plugins"
    compileSdk rootProject.ext.compileSdkVersion
    defaultConfig {
        minSdk rootProject.ext.minSdkVersion
        targetSdk rootProject.ext.targetSdkVersion
    }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation project(':capacitor-android')
${gradleDeps.join('\n')}
}
`
  );

  return { extraManifestPermissions, extraManifestAppXml };
}

export function emitCordovaIosSubproject(
  projectDir: string,
  cordovaPlugins: CordovaPluginInfo[]
): { extraPlistXml: string[]; configXmlFeatures: string[] } {
  const extraPlistXml: string[] = [];
  const configXmlFeatures: string[] = [];
  if (cordovaPlugins.length === 0) {
    return { extraPlistXml, configXmlFeatures };
  }

  const subDir = path.join(projectDir, 'capacitor-cordova-ios-plugins');
  const sourcesDir = path.join(subDir, 'sources');
  fs.mkdirSync(sourcesDir, { recursive: true });

  const frameworks: string[] = [];
  for (const plugin of cordovaPlugins) {
    if (!plugin.ios) continue;
    const pluginDest = path.join(sourcesDir, plugin.id.replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(pluginDest, { recursive: true });
    for (const f of [...plugin.ios.sourceFiles, ...plugin.ios.headerFiles]) {
      const src = path.resolve(plugin.rootDir, f.src);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(pluginDest, path.basename(src)));
      }
    }
    for (const fw of plugin.ios.frameworks) {
      const clean = fw.replace(/\.framework$/i, '');
      if (clean && !frameworks.includes(clean)) frameworks.push(clean);
    }
    for (const cf of plugin.ios.configFiles) {
      if (cf.target.endsWith('config.xml')) {
        configXmlFeatures.push(cf.innerXml);
      } else if (cf.target.endsWith('Info.plist')) {
        extraPlistXml.push(cf.innerXml);
      }
    }
  }

  const fwLine = frameworks.length > 0 ? `\n  s.frameworks = ${frameworks.map((f) => `'${f}'`).join(', ')}` : '';
  fs.writeFileSync(
    path.join(subDir, 'CordovaPlugins.podspec'),
    `Pod::Spec.new do |s|
  s.name = 'CordovaPlugins'
  s.version = '1.0.0'
  s.summary = 'Autogenerated Cordova plugins for TypeNative Capacitor iOS'
  s.license = 'MIT'
  s.homepage = 'https://typenative.dev'
  s.author = 'TypeNative'
  s.source = { :path => '.' }
  s.source_files = 'sources/**/*.{swift,h,m,c,cc,mm,cpp}'
  s.ios.deployment_target = '14.0'
  s.dependency 'CapacitorCordova'${fwLine}
end
`
  );

  return { extraPlistXml, configXmlFeatures };
}
