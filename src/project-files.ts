// Customization hooks for emitted Android/iOS projects.
//
// `--emit-android` / `--emit-ios` regenerate every file of the project shell, so
// an app that needs a native tweak (window insets, a theme, per-vendor manifest
// entries, extra permissions, an extra Swift/Java class) previously had to patch
// node_modules or fork. android.json / ios.json can now list:
//
//   "templateOverrides": [{ "from": "./native/MainActivity.java",
//                           "to": "app/src/main/java/{packagePath}/MainActivity.java" }],
//   "extraSources":      ["./native/Analytics.java"]
//
// Overrides replace a generated file, extra sources add files that do not exist
// yet, and placeholders ({appId}, {packagePath}, {productName}, {appName}) are
// expanded in destination paths.
import fs from 'node:fs';
import path from 'node:path';

export interface ProjectFileEntry {
  // Absolute path of the app-provided file or directory.
  from: string;
  // Destination, relative to the emitted project root (placeholders allowed).
  to: string;
}

export interface ProjectPathVars {
  [name: string]: string;
}

// Expands "{packagePath}"-style placeholders in a project-relative path and
// normalises separators so the result can be joined onto the project directory.
export function expandProjectPath(value: string, vars: ProjectPathVars): string {
  let out = value.split('\\').join('/');
  for (const name of Object.keys(vars)) {
    out = out.split('{' + name + '}').join(vars[name]);
  }
  return out;
}

// Resolves a user-supplied destination to an absolute path inside projectDir and
// refuses to escape it.
function resolveDestination(projectDir: string, to: string, vars: ProjectPathVars): string | null {
  let expanded = expandProjectPath(to, vars).trim();
  while (expanded.startsWith('/')) expanded = expanded.slice(1);
  if (!expanded) return null;
  const root = path.resolve(projectDir);
  const dest = path.resolve(root, expanded);
  const rel = path.relative(root, dest);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return dest;
}

// Recursively copies a directory's contents into destDir, preserving structure.
function copyDirectoryInto(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, entry);
    const dest = path.join(destDir, entry);
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      copyDirectoryInto(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

// Copies one entry into the emitted project, replacing whatever is there.
function copyEntry(projectDir: string, entry: ProjectFileEntry, vars: ProjectPathVars): void {
  const dest = resolveDestination(projectDir, entry.to, vars);
  if (!dest) {
    throw new Error(`refusing to write outside the emitted project: ${entry.to}`);
  }
  const stat = fs.statSync(entry.from);
  if (stat.isDirectory()) {
    copyDirectoryInto(entry.from, dest);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(entry.from, dest);
}

// Applies "templateOverrides" (replace generated files) followed by
// "extraSources" (add files), so extra sources can extend a project whose shell
// a template override already replaced.
export function applyProjectCustomizations(
  projectDir: string,
  cfg: { templateOverrides?: ProjectFileEntry[]; extraSources?: ProjectFileEntry[] },
  vars: ProjectPathVars
): void {
  const overrides = cfg.templateOverrides ?? [];
  for (const entry of overrides) {
    copyEntry(projectDir, entry, vars);
  }
  const extras = cfg.extraSources ?? [];
  for (const entry of extras) {
    copyEntry(projectDir, entry, vars);
  }
}

// Project-relative destinations a config will write, for logging.
export function projectCustomizationDestinations(
  cfg: { templateOverrides?: ProjectFileEntry[]; extraSources?: ProjectFileEntry[] },
  vars: ProjectPathVars
): string[] {
  const out: string[] = [];
  for (const entry of cfg.templateOverrides ?? []) {
    out.push(expandProjectPath(entry.to, vars));
  }
  for (const entry of cfg.extraSources ?? []) {
    out.push(expandProjectPath(entry.to, vars));
  }
  return out;
}

// Parses the "templateOverrides" / "extraSources" values of a config file.
// Each entry is either a path string (copied to its own basename in the project
// root) or an object { from, to }. Paths resolve relative to the config file.
export function parseProjectFileList(
  raw: any,
  configDir: string,
  label: string
): { list: ProjectFileEntry[]; error: string } {
  const list: ProjectFileEntry[] = [];
  if (raw === undefined || raw === null) return { list, error: '' };
  if (!Array.isArray(raw)) {
    return { list, error: `${label} must be an array of paths or { from, to } objects` };
  }
  for (const item of raw) {
    let fromRaw = '';
    let toRaw = '';
    if (typeof item === 'string') {
      fromRaw = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (typeof item.from === 'string') fromRaw = item.from;
      if (typeof item.to === 'string') toRaw = item.to;
    }
    if (!fromRaw.trim()) {
      return { list: [], error: `${label} entries need a "from" path` };
    }
    const from = path.resolve(configDir, fromRaw.trim());
    if (!fs.existsSync(from)) {
      return { list: [], error: `${label} source not found: ${fromRaw.trim()}` };
    }
    const to = toRaw.trim() ? toRaw.trim() : path.basename(from);
    list.push({ from, to });
  }
  return { list, error: '' };
}

// Names of extra Swift sources that land in Sources/ and therefore must be added
// to the Xcode target to be compiled.
export function extraSwiftSourceNames(extras: ProjectFileEntry[], vars: ProjectPathVars): string[] {
  const names: string[] = [];
  for (const entry of extras) {
    const to = expandProjectPath(entry.to, vars);
    if (!to.startsWith('Sources/') || !to.toLowerCase().endsWith('.swift')) continue;
    const name = path.basename(to);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function insertAfterAnchor(text: string, anchor: string, addition: string): string {
  const idx = text.indexOf(anchor);
  if (idx < 0) return text;
  const at = idx + anchor.length;
  return text.slice(0, at) + addition + text.slice(at);
}

// Adds app-provided Swift files to a generated project.pbxproj: a PBXBuildFile, a
// PBXFileReference, an entry in the Sources group, and an entry in the Sources
// build phase, using deterministic identifiers that cannot collide with the
// generator's own.
export function registerExtraSwiftSources(pbxproj: string, names: string[]): string {
  if (names.length === 0) return pbxproj;
  const eol = pbxproj.includes('\r\n') ? '\r\n' : '\n';
  let buildFiles = '';
  let fileRefs = '';
  let groupChildren = '';
  let phaseFiles = '';
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const suffix = i + 1 < 10 ? '0' + String(i + 1) : String(i + 1);
    const buildId = 'A1' + '00000000000000000000' + suffix;
    const refId = 'B1' + '00000000000000000000' + suffix;
    if (pbxproj.includes('/* ' + name + ' in Sources */ = {isa = PBXBuildFile')) continue;
    buildFiles += '\t\t' + buildId + ' /* ' + name + ' in Sources */ = {isa = PBXBuildFile; fileRef = ' + refId + ' /* ' + name + ' */; };' + eol;
    fileRefs += '\t\t' + refId + ' /* ' + name + ' */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ' + name + '; sourceTree = "<group>"; };' + eol;
    groupChildren += '\t\t\t\t' + refId + ' /* ' + name + ' */,' + eol;
    phaseFiles += '\t\t\t\t' + buildId + ' /* ' + name + ' in Sources */,' + eol;
  }
  let out = pbxproj;
  out = insertAfterAnchor(out, '/* Begin PBXBuildFile section */' + eol, buildFiles);
  out = insertAfterAnchor(out, '/* Begin PBXFileReference section */' + eol, fileRefs);
  out = insertAfterAnchor(out, '\t\t\t\tB00000000000000000000003 /* TypeNativeBridge.h */,' + eol, groupChildren);
  out = insertAfterAnchor(out, '\t\t\t\tA00000000000000000000002 /* ViewController.swift in Sources */,' + eol, phaseFiles);
  return out;
}
