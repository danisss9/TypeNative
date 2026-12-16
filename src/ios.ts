// iOS WebView application Xcode project emitter (--emit-ios) and direct
// .ipa / .app builder (--output app.ipa / app.app on macOS with Xcode).
// Kept free of Node-only dependencies so this module transpiles cleanly with
// TypeNative itself.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CapacitorDiscoveryResult,
  emitCordovaIosSubproject,
  emitCordovaPublicAssets,
  generateCapacitorBootHtml,
  generateCapacitorConfigJson,
  toPosixPath
} from './capacitor.js';
import {
  applyProjectCustomizations,
  extraSwiftSourceNames,
  parseProjectFileList,
  ProjectFileEntry,
  registerExtraSwiftSources
} from './project-files.js';

export interface IosSigningConfig {
  teamId: string;
  codeSignIdentity: string;
  provisioningProfile: string;
  exportMethod: string;
}

export interface IosConfig {
  bundleId: string;
  appName: string;
  version: string;
  buildNumber: string;
  deploymentTarget: string;
  sdk: string;
  archs: string[];
  deviceFamily: string[];
  icon: string | null;
  orientations: string[];
  allowsArbitraryLoads: boolean;
  // Pin the WKWebView inside the safe area instead of the default edge-to-edge
  // layout (see generateViewControllerSwift).
  fitSafeArea: boolean;
  // Emitted-project customization hooks (paths resolved against the config file).
  templateOverrides: ProjectFileEntry[];
  extraSources: ProjectFileEntry[];
  usageDescriptions: Record<string, string>;
  signing: IosSigningConfig | null;
  capacitor: boolean | 'auto';
  capacitorConfig: Record<string, any> | null;
  iosDependencyManager: 'auto' | 'spm' | 'cocoapods';
  protocols: string[];
}

export interface IosCliOverrides {
  bundleId: string | null;
  appName: string | null;
  icon: string | null;
  configPath: string | null;
  target: string | null;
  sourcePath: string | null;
  outputPath: string | null;
}

export interface IosConfigFileOptions {
  bundleId: string | null;
  appName: string | null;
  icon: string | null;
  outputPath: string | null;
}

export interface IosCommandResult {
  stdout: string;
  stderr: string;
  status: number;
}

export type IosRunCommand = (name: string, args: string[]) => IosCommandResult;

// The single-size AppIcon.appiconset declares a 1024x1024 universal icon, and
// actool fails an archive whose icon has any other size
const APP_ICON_SIZE = 1024;

// Solid indigo 1024x1024 PNG used when --ios-icon is omitted: opaque RGB, as
// App Store icons may not have an alpha channel
const DEFAULT_ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAABAAAAAQACAIAAADwf7zUAAARk0lEQVR42u3XMQ0AAAgEsVfHin8B+MAHNKmC2y5dAwAAPBEJAADA' +
  'AAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIAB' +
  'AAAADAAAAGAAAAAAAwAAABgAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAAAYAAAAwAAA' +
  'AAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAA' +
  'AAwAAABgAAAAAAMAAAAYAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAGAAAAMAAAAAA' +
  'BgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAM' +
  'AAAAYAAAAAADAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAAA6ACAAAYAAAAwAAAAAAG' +
  'AAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwA' +
  'AABgAAAAAAMAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAADAAAAGAAAAMAAAAAABgAA' +
  'ADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAA' +
  'YAAAAAADAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAAAwAAABgAAADAAAAAAAYAAAAw' +
  'AAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAAAGAA' +
  'AADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAABgAFQAAAADAAAAGAAAAMAAAAAABgAAADAA' +
  'AACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAA' +
  'AMAAAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAA' +
  'gAEAAAAMAAAAYAAAAAADAAAAGAAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAAABgACQAA' +
  'wAAAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACA' +
  'AQAAAAwAAABgAAAAAAMAAAAYAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAGAAAAMAA' +
  'AAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEA' +
  'AAAMAAAAYAAAAAADAAAAGAAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAAABgAAADAAAAA' +
  'AAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAA' +
  'DAAAAGAAAAAAAwAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAOgAgAAGAAAAMAAAAAA' +
  'BgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAM' +
  'AAAAYAAAAAADAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAAAwAAABgAAADAAAAAAAYA' +
  'AAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAA' +
  'AGAAAAAAAwAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAMAAAAYAAAAwAAAAAAGAAAA' +
  'MAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAABg' +
  'AAAAwAAAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAYABUAAAAAwAAABgAAADAAAAAAAYAAAAw' +
  'AAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAAAGAA' +
  'AADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAA' +
  'AIABAAAADAAAAGAAAAAAAwAAABgAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAAAYAAkA' +
  'AMAAAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAA' +
  'gAEAAAAMAAAAYAAAAAADAAAAGAAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAAABgAAADA' +
  'AAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIAB' +
  'AAAADAAAAGAAAAAAAwAAABgAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAAAYAAAAwAAA' +
  'AAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAA' +
  'AAwAAABgAAAAAAMAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAADoAIAABgAAADAAAAA' +
  'AAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAA' +
  'DAAAAGAAAAAAAwAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAMAAAAYAAAAwAAAAAAG' +
  'AAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwA' +
  'AABgAAAAAAMAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAADAAAAGAAAAMAAAAAABgAA' +
  'ADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAA' +
  'YAAAAMAAAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAGAAVAAAAAMAAAAYAAAAwAAAAAAGAAAA' +
  'MAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAABg' +
  'AAAAwAAAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAA' +
  'AACAAQAAAAwAAABgAAAAAAMAAAAYAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAGAAJ' +
  'AADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAA' +
  'AIABAAAADAAAAGAAAAAAAwAAABgAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAAAAwAAAAYAAAA' +
  'wAAAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACA' +
  'AQAAAAwAAABgAAAAAAMAAAAYAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAGAAAAMAA' +
  'AAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEA' +
  'AAAMAAAAYAAAAAADAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAAA6ACAAAYAAAAwAAA' +
  'AAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAACAAQAA' +
  'AAwAAABgAAAAAAMAAAAGAAAAMAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAADAAAAGAAAAMAAAAAA' +
  'BgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAM' +
  'AAAAYAAAAAADAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAAAwAAABgAAADAAAAAAAYA' +
  'AAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAIABAAAADAAA' +
  'AGAAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAAMAAAAAABgAAADAAAABgAFQAAAADAAAAGAAAAMAAAAAABgAA' +
  'ADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAIABAAAADAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAwAAAAgAEAAAAMAAAA' +
  'YAAAAMAAAAAABgAAADAAAACAAQAAAAwAAABgAAAAAAMAAAAYAAAAwAAAAAAGAAAAMAAAAGAAAAAAAwAAABgAAADAAAAAAAYAAAAw' +
  'AAAAgAEAAAAMAAAAYAAAAAADAAAAGAAAADAAAACAAQAAAG5Z19picFAJpEQAAAAASUVORK5CYII=';

// Width and height of a PNG from its IHDR chunk, or null when it isn't a PNG
function pngSize(file: string): { width: number; height: number } | null {
  const head = fs.readFileSync(file).subarray(0, 24);
  if (head.length < 24 || head.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

function sanitizeBundleSegment(raw: string): string {
  let out = raw.toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!out || !/^[a-z]/.test(out)) out = 'app' + out;
  return out;
}

export function sanitizeProductName(raw: string): string {
  let out = raw.replace(/[^a-zA-Z0-9_]/g, '');
  if (!out || !/^[a-zA-Z]/.test(out)) out = 'TypeNativeApp';
  return out;
}

function defaultAppBaseName(sourcePath: string | null, outputPath: string | null): string {
  if (outputPath) {
    const base = path.basename(outputPath).replace(/\.(ipa|app)$/i, '');
    if (base) return base;
  }
  if (sourcePath) {
    const base = path.basename(sourcePath).replace(/\.(tsx|ts|js)$/i, '');
    if (base && base !== 'main' && base !== 'index') return base;
    const parent = path.basename(path.dirname(path.resolve(sourcePath)));
    if (parent) return parent;
  }
  return 'TypeNativeApp';
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isValidBundleId(id: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_-]*(\.[a-zA-Z][a-zA-Z0-9_-]*)+$/.test(id);
}

function isValidDeploymentTarget(ver: string): boolean {
  return /^\d+(\.\d+)?$/.test(ver);
}

function orientationToPlist(orient: string): string | null {
  if (orient === 'portrait' || orient === 'UIInterfaceOrientationPortrait') {
    return 'UIInterfaceOrientationPortrait';
  }
  if (orient === 'portraitUpsideDown' || orient === 'UIInterfaceOrientationPortraitUpsideDown') {
    return 'UIInterfaceOrientationPortraitUpsideDown';
  }
  if (orient === 'landscapeLeft' || orient === 'UIInterfaceOrientationLandscapeLeft') {
    return 'UIInterfaceOrientationLandscapeLeft';
  }
  if (orient === 'landscapeRight' || orient === 'UIInterfaceOrientationLandscapeRight') {
    return 'UIInterfaceOrientationLandscapeRight';
  }
  return null;
}

export function resolveIosConfig(overrides: IosCliOverrides): { config: IosConfig; error: string } {
  const baseName = defaultAppBaseName(overrides.sourcePath, overrides.outputPath);
  const config: IosConfig = {
    bundleId: `dev.typenative.${sanitizeBundleSegment(baseName)}`,
    appName: baseName,
    version: '1.0.0',
    buildNumber: '1',
    deploymentTarget: '15.0',
    sdk: 'iphoneos',
    archs: ['arm64'],
    deviceFamily: ['iphone', 'ipad'],
    icon: null,
    orientations: ['portrait', 'landscapeLeft', 'landscapeRight'],
    allowsArbitraryLoads: true,
    fitSafeArea: false,
    templateOverrides: [],
    extraSources: [],
    usageDescriptions: {},
    signing: null,
    capacitor: 'auto',
    capacitorConfig: null,
    iosDependencyManager: 'auto',
    protocols: []
  };

  let archsFromConfig = false;
  let sdkFromConfig = false;
  if (overrides.configPath) {
    let configFile = overrides.configPath;
    if (!path.isAbsolute(configFile) && !fs.existsSync(configFile) && overrides.sourcePath) {
      const besideEntry = path.resolve(path.dirname(path.resolve(overrides.sourcePath)), configFile);
      if (fs.existsSync(besideEntry)) configFile = besideEntry;
    }
    let raw: Record<string, any>;
    try {
      raw = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    } catch (err) {
      return { config, error: `--ios-config ${configFile} is not readable JSON: ${(err as Error).message}` };
    }
    const configDir = path.dirname(path.resolve(configFile));
    if (typeof raw.bundleId === 'string' && raw.bundleId.trim()) config.bundleId = raw.bundleId.trim();
    else if (typeof raw.appId === 'string' && raw.appId.trim()) config.bundleId = raw.appId.trim();
    if (typeof raw.appName === 'string' && raw.appName.trim()) config.appName = raw.appName.trim();
    if (typeof raw.version === 'string' && raw.version.trim()) config.version = raw.version.trim();
    if (typeof raw.buildNumber === 'string' && raw.buildNumber.trim()) config.buildNumber = raw.buildNumber.trim();
    else if (typeof raw.buildNumber === 'number' && raw.buildNumber > 0) config.buildNumber = String(Math.floor(raw.buildNumber));
    if (typeof raw.deploymentTarget === 'string' && raw.deploymentTarget.trim()) {
      config.deploymentTarget = raw.deploymentTarget.trim();
    }
    if (typeof raw.sdk === 'string' && raw.sdk.trim()) {
      config.sdk = raw.sdk.trim();
      sdkFromConfig = true;
    }
    if (typeof raw.allowsArbitraryLoads === 'boolean') {
      config.allowsArbitraryLoads = raw.allowsArbitraryLoads;
    }
    if (typeof raw.fitSafeArea === 'boolean') {
      config.fitSafeArea = raw.fitSafeArea;
    }
    const overrideFiles = parseProjectFileList(raw.templateOverrides, configDir, 'templateOverrides');
    if (overrideFiles.error) return { config, error: overrideFiles.error };
    config.templateOverrides = overrideFiles.list;
    const extraFiles = parseProjectFileList(raw.extraSources, configDir, 'extraSources');
    if (extraFiles.error) return { config, error: extraFiles.error };
    config.extraSources = extraFiles.list;
    if (typeof raw.capacitor === 'boolean') {
      config.capacitor = raw.capacitor;
    } else if (raw.capacitor === 'auto') {
      config.capacitor = 'auto';
    }
    if (raw.capacitorConfig && typeof raw.capacitorConfig === 'object' && !Array.isArray(raw.capacitorConfig)) {
      config.capacitorConfig = raw.capacitorConfig as Record<string, any>;
    }
    if (raw.iosDependencyManager === 'spm' || raw.iosDependencyManager === 'cocoapods' || raw.iosDependencyManager === 'auto') {
      config.iosDependencyManager = raw.iosDependencyManager;
    }
    if (Array.isArray(raw.protocols)) {
      const protos: string[] = [];
      for (const p of raw.protocols) {
        if (typeof p === 'string' && p.trim()) {
          const lower = p.trim().toLowerCase();
          if (!protos.includes(lower)) protos.push(lower);
        }
      }
      config.protocols = protos;
    }
    if (typeof raw.icon === 'string' && raw.icon.trim()) {
      config.icon = path.resolve(configDir, raw.icon.trim());
    }
    if (Array.isArray(raw.archs) && raw.archs.length > 0) {
      const parsedArchs: string[] = [];
      for (const a of raw.archs) {
        if (typeof a === 'string' && a.trim()) parsedArchs.push(a.trim());
      }
      if (parsedArchs.length > 0) {
        config.archs = parsedArchs;
        archsFromConfig = true;
      }
    }
    if (Array.isArray(raw.deviceFamily) && raw.deviceFamily.length > 0) {
      const fams: string[] = [];
      for (const f of raw.deviceFamily) {
        if (typeof f === 'string' && f.trim()) fams.push(f.trim().toLowerCase());
      }
      if (fams.length > 0) config.deviceFamily = fams;
    }
    if (Array.isArray(raw.orientations) && raw.orientations.length > 0) {
      const orients: string[] = [];
      for (const o of raw.orientations) {
        if (typeof o === 'string' && o.trim()) orients.push(o.trim());
      }
      if (orients.length > 0) config.orientations = orients;
    }
    if (raw.usageDescriptions && typeof raw.usageDescriptions === 'object') {
      const ud = raw.usageDescriptions as Record<string, any>;
      for (const key of Object.keys(ud)) {
        if (typeof ud[key] === 'string' && ud[key].trim()) {
          config.usageDescriptions[key] = ud[key].trim();
        }
      }
    }
    if (raw.signing && typeof raw.signing === 'object') {
      const s = raw.signing as Record<string, any>;
      if (typeof s.teamId === 'string' && s.teamId.trim()) {
        config.signing = {
          teamId: s.teamId.trim(),
          codeSignIdentity: typeof s.codeSignIdentity === 'string' && s.codeSignIdentity.trim() ? s.codeSignIdentity.trim() : 'Apple Development',
          provisioningProfile: typeof s.provisioningProfile === 'string' ? s.provisioningProfile.trim() : '',
          exportMethod: typeof s.exportMethod === 'string' && s.exportMethod.trim() ? s.exportMethod.trim() : 'development'
        };
      } else {
        return { config, error: '--ios-config signing requires teamId' };
      }
    }
  }

  // CLI flags override config file
  if (overrides.bundleId) config.bundleId = overrides.bundleId.trim();
  if (overrides.appName) config.appName = overrides.appName.trim();
  if (overrides.icon) config.icon = path.resolve(overrides.icon.trim());

  // --target ios/<arch>
  if (overrides.target && overrides.target.startsWith('ios/')) {
    const goArch = overrides.target.split('/')[1];
    if (goArch === 'arm64') {
      if (!archsFromConfig) config.archs = ['arm64'];
    } else if (goArch === 'amd64') {
      if (!archsFromConfig) config.archs = ['x86_64'];
      if (!sdkFromConfig) config.sdk = 'iphonesimulator';
    } else {
      return { config, error: `Unsupported iOS architecture '${goArch}' (expected arm64 or amd64)` };
    }
  }

  // Default .app output to simulator unless sdk was explicitly set in config
  if (overrides.outputPath && overrides.outputPath.toLowerCase().endsWith('.app') && !sdkFromConfig) {
    config.sdk = 'iphonesimulator';
  }

  if (!isValidBundleId(config.bundleId)) {
    return { config, error: `Invalid iOS bundle ID '${config.bundleId}' (expected reverse-DNS like com.example.myapp)` };
  }
  if (!isValidDeploymentTarget(config.deploymentTarget)) {
    return { config, error: `Invalid iOS deploymentTarget '${config.deploymentTarget}' (expected e.g. 15.0)` };
  }
  if (config.sdk !== 'iphoneos' && config.sdk !== 'iphonesimulator') {
    return { config, error: `Unsupported iOS SDK '${config.sdk}' (expected iphoneos or iphonesimulator)` };
  }
  for (const arch of config.archs) {
    if (arch !== 'arm64' && arch !== 'x86_64') {
      return { config, error: `Unsupported iOS architecture '${arch}' (expected arm64 or x86_64)` };
    }
  }
  for (const fam of config.deviceFamily) {
    if (fam !== 'iphone' && fam !== 'ipad') {
      return { config, error: `Unsupported iOS deviceFamily '${fam}' (expected iphone and/or ipad)` };
    }
  }
  for (const orient of config.orientations) {
    if (!orientationToPlist(orient)) {
      return {
        config,
        error: `Unsupported iOS orientation '${orient}' (expected portrait, portraitUpsideDown, landscapeLeft, or landscapeRight)`
      };
    }
  }
  if (config.icon && !fs.existsSync(config.icon)) {
    return { config, error: `iOS icon file not found: ${config.icon}` };
  }

  return { config, error: '' };
}

function inferProjectName(targetDir: string): string {
  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, any>;
      if (typeof raw.name === 'string' && raw.name.trim()) {
        const trimmed = raw.name.trim();
        const slash = trimmed.lastIndexOf('/');
        const name = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
        if (name) return name;
      }
    } catch {
      /* ignore unreadable package.json */
    }
  }
  const dirName = path.basename(targetDir);
  return dirName || 'TypeNativeApp';
}

export function createIosConfigFile(opts: IosConfigFileOptions): { filePath: string; error: string } {
  const filePath = opts.outputPath && opts.outputPath.trim() ? opts.outputPath.trim() : 'ios.json';
  if (fs.existsSync(filePath)) {
    return { filePath, error: `${filePath} already exists` };
  }
  const targetDir = path.dirname(path.resolve(filePath));
  const baseName = inferProjectName(targetDir);
  const appName = opts.appName && opts.appName.trim() ? opts.appName.trim() : baseName;
  const bundleId =
    opts.bundleId && opts.bundleId.trim()
      ? opts.bundleId.trim()
      : `dev.typenative.${sanitizeBundleSegment(baseName)}`;

  if (!isValidBundleId(bundleId)) {
    return {
      filePath,
      error: `Invalid iOS bundle ID '${bundleId}' (expected reverse-DNS like com.example.myapp)`
    };
  }

  const icon = opts.icon && opts.icon.trim() ? opts.icon.trim() : null;
  const base = {
    bundleId,
    appName,
    version: '1.0.0',
    buildNumber: '1',
    deploymentTarget: '15.0',
    sdk: 'iphoneos',
    archs: ['arm64'],
    deviceFamily: ['iphone', 'ipad'],
    orientations: ['portrait', 'landscapeLeft', 'landscapeRight'],
    allowsArbitraryLoads: true
  };
  const content = icon
    ? JSON.stringify({ ...base, icon }, null, 2) + '\n'
    : JSON.stringify(base, null, 2) + '\n';

  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(filePath, content);
  return { filePath, error: '' };
}

function generateIosEntryGo(): string {
  return `//go:build ios

package main

/*
#include <stdlib.h>
*/
import "C"
import (
	"os"
	"sync"
)

var tnIosStartOnce sync.Once

//export TnIosStart
func TnIosStart(bridgeAddr *C.char, token *C.char, dataDir *C.char, cacheDir *C.char) {
	addr := C.GoString(bridgeAddr)
	tok := C.GoString(token)
	data := C.GoString(dataDir)
	cache := C.GoString(cacheDir)
	tnIosStartOnce.Do(func() {
		if data != "" {
			_ = os.Setenv("HOME", data)
			_ = os.Setenv("TYPENATIVE_IOS_DATA_DIR", data)
			_ = os.Chdir(data)
		}
		if cache != "" {
			_ = os.Setenv("TMPDIR", cache)
		}
		_ = os.Setenv("TYPENATIVE_IOS_BRIDGE", addr)
		_ = os.Setenv("TYPENATIVE_IOS_TOKEN", tok)
		go main()
	})
}
`;
}

function generateBuildGoSh(cfg: IosConfig, release: boolean): string {
  const releaseFlags = release ? ' -trimpath -ldflags="-s -w"' : '';
  return `#!/bin/bash
set -euo pipefail

# Ensure the active Go toolchain (e.g. actions/setup-go) and Homebrew/standard paths
# are visible inside Xcode's sanitized Run Script PATH
export PATH="\${TN_GO_BIN_DIR:+$TN_GO_BIN_DIR:}/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin:$PATH"

if ! command -v go >/dev/null 2>&1; then
  echo "error: 'go' binary not found on PATH. Install Go and ensure it is in /usr/local/go/bin or /opt/homebrew/bin." >&2
  exit 1
fi

SDK_NAME="\${PLATFORM_NAME:-${cfg.sdk}}"
ARCH_LIST="\${ARCHS:-${cfg.archs.join(' ')}}"
MIN_VER="\${IPHONEOS_DEPLOYMENT_TARGET:-${cfg.deploymentTarget}}"
OUT_DIR="\${BUILT_PRODUCTS_DIR:-$PWD/build}"
mkdir -p "$OUT_DIR"

SDK_PATH="$(xcrun --sdk "$SDK_NAME" --show-sdk-path)"
CLANG="$(xcrun --sdk "$SDK_NAME" --find clang)"

if [ "$SDK_NAME" = "iphonesimulator" ]; then
  MIN_FLAG="-mios-simulator-version-min=$MIN_VER"
else
  MIN_FLAG="-miphoneos-version-min=$MIN_VER"
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

SLICE_FILES=()
for ARCH in $ARCH_LIST; do
  case "$ARCH" in
    arm64)  GOARCH="arm64" ;;
    x86_64) GOARCH="amd64" ;;
    *)
      echo "error: unsupported iOS arch: $ARCH" >&2
      exit 1
      ;;
  esac
  SLICE_OUT="$OUT_DIR/libtnapp-$ARCH.a"
  echo "Building Go runtime for ios/$GOARCH ($SDK_NAME, min iOS $MIN_VER)..."
  CGO_ENABLED=1 \\
  GOOS=ios \\
  GOARCH="$GOARCH" \\
  CC="$CLANG" \\
  CGO_CFLAGS="-isysroot $SDK_PATH -arch $ARCH $MIN_FLAG" \\
  CGO_LDFLAGS="-isysroot $SDK_PATH -arch $ARCH $MIN_FLAG" \\
  go build -buildmode=c-archive${releaseFlags} -o "$SLICE_OUT" .
  SLICE_FILES+=("$SLICE_OUT")
done

# Combine slices (or copy single slice) to libtnapp.a
if [ "\${#SLICE_FILES[@]}" -eq 1 ]; then
  cp "\${SLICE_FILES[0]}" "$OUT_DIR/libtnapp.a"
else
  lipo -create "\${SLICE_FILES[@]}" -output "$OUT_DIR/libtnapp.a"
fi
`;
}

function generateTypeNativeBridgeH(): string {
  return `#ifndef TYPENATIVE_BRIDGE_H
#define TYPENATIVE_BRIDGE_H

#ifdef __cplusplus
extern "C" {
#endif

extern void TnIosStart(const char* bridgeAddr, const char* token, const char* dataDir, const char* cacheDir);

#ifdef __cplusplus
}
#endif

#endif
`;
}

function generateAppDelegateSwift(): string {
  return `import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        win.rootViewController = ViewController()
        win.makeKeyAndVisible()
        self.window = win
        return true
    }
}
`;
}

function generateViewControllerSwift(cfg: IosConfig): string {
  return `import UIKit
import WebKit
import UserNotifications
import UniformTypeIdentifiers
import Security
import Darwin

private final class ProtocolWaiter {
    let sem = DispatchSemaphore(value: 0)
    var status: Int = 504
    var mime: String = "text/plain"
    var headers: [String: String] = [:]
    var body: Data = Data()
}

private final class CustomSchemeHandler: NSObject, WKURLSchemeHandler {
    weak var owner: ViewController?
    let scheme: String

    init(owner: ViewController, scheme: String) {
        self.owner = owner
        self.scheme = scheme
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let owner = self.owner, let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "TypeNative", code: 500, userInfo: nil))
            return
        }
        let rawUrl = url.absoluteString
        let method = urlSchemeTask.request.httpMethod ?? "GET"
        DispatchQueue.global(qos: .userInitiated).async {
            let waiter = owner.fetchCustomProtocol(scheme: self.scheme, rawUrl: rawUrl, method: method)
            var hdrs = waiter.headers
            if hdrs["Content-Type"] == nil && hdrs["content-type"] == nil {
                hdrs["Content-Type"] = waiter.mime
            }
            hdrs["Content-Length"] = String(waiter.body.count)
            let response = HTTPURLResponse(
                url: url,
                statusCode: waiter.status,
                httpVersion: "HTTP/1.1",
                headerFields: hdrs
            ) ?? URLResponse(url: url, mimeType: waiter.mime, expectedContentLength: waiter.body.count, textEncodingName: "utf-8")
            DispatchQueue.main.async {
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didReceive(waiter.body)
                urlSchemeTask.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Request cancelled by WebKit
    }
}

final class ViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, UIDocumentPickerDelegate {
    private var webView: WKWebView!
    private var secureField: UITextField?
    private var serverFd: Int32 = -1
    private var clientFd: Int32 = -1
    private let writeQueue = DispatchQueue(label: "dev.typenative.bridge.write")
    private let stateLock = NSLock()
    private var authToken: String = ""

    private var activeWindowId: Double = 1
    private var ipcName: String = "ipc"
    private var currentUrl: String = ""
    private var registeredProtocols: [String] = []
    private var initScripts: [String] = []
    private var nextReqId: Int64 = 1
    private var protocolWaiters: [Int64: ProtocolWaiter] = [:]
    private var pendingFileDialogReqId: Int64 = -1
    private var isFullscreen: Bool = false
    private var destroyed: Bool = false
    private var lastLayoutSize: CGSize = .zero
    // ios.json "fitSafeArea". Default is edge-to-edge: WKWebView shrinks its
    // layout viewport to the safe area on its own and reports env(safe-area-
    // inset-*) for pages that opt into viewport-fit=cover. Set it to true to pin
    // the WebView inside the safe area instead (env() then reports 0), which
    // mirrors Android's fitSystemWindows behaviour.
    private let fitSafeArea: Bool = ${cfg.fitSafeArea ? 'true' : 'false'}

    override var prefersStatusBarHidden: Bool {
        return isFullscreen
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        rebuildWebView(protocols: [], devtools: false)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillTerminate),
            name: UIApplication.willTerminateNotification,
            object: nil
        )

        startBridgeAndGoRuntime()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutWebView()
        let size = webView?.bounds.size ?? view.bounds.size
        if size.width > 0 && size.height > 0 && size != lastLayoutSize {
            lastLayoutSize = size
            sendMetrics(size: size)
        }
    }

    // Keeps the WebView clear of the status bar, notch, and home indicator when
    // fitSafeArea is enabled; a no-op in the default edge-to-edge mode, where
    // autoresizing keeps the WebView at view.bounds.
    private func layoutWebView() {
        guard fitSafeArea, let wv = webView else { return }
        let target = view.safeAreaLayoutGuide.layoutFrame
        if target.width > 0 && target.height > 0 && wv.frame != target {
            wv.frame = target
        }
    }

    private func rebuildWebView(protocols: [String], devtools: Bool) {
        if let existing = webView {
            existing.configuration.userContentController.removeScriptMessageHandler(forName: "__tnIosIpc")
            existing.removeFromSuperview()
        }
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        if #available(iOS 10.0, *) {
            config.mediaTypesRequiringUserActionForPlayback = []
        }

        let ucc = WKUserContentController()
        ucc.add(self, name: "__tnIosIpc")
        config.userContentController = ucc

        for scheme in protocols {
            let lower = scheme.lowercased()
            if lower != "http" && lower != "https" && lower != "file" && lower != "about" {
                config.setURLSchemeHandler(CustomSchemeHandler(owner: self, scheme: lower), forURLScheme: lower)
            }
        }

        let initialFrame = fitSafeArea ? view.safeAreaLayoutGuide.layoutFrame : view.bounds
        let wv = WKWebView(frame: initialFrame, configuration: config)
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        if fitSafeArea {
            // The host pins the frame in viewDidLayoutSubviews, so the scroll
            // view must not add its own safe-area inset on top.
            wv.scrollView.contentInsetAdjustmentBehavior = .never
        }
        wv.navigationDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        if #available(iOS 16.4, *) {
            wv.isInspectable = devtools
        }
        view.addSubview(wv)
        self.webView = wv
        applyBootstrapUserScripts()
    }

    private func applyBootstrapUserScripts() {
        guard let wv = webView else { return }
        let ucc = wv.configuration.userContentController
        ucc.removeAllUserScripts()

        stateLock.lock()
        let name = ipcName
        let scripts = initScripts
        stateLock.unlock()

        let encodedName = String(data: (try? JSONSerialization.data(withJSONObject: [name])) ?? Data(), encoding: .utf8) ?? "[\\"ipc\\"]"
        let ipcStub = "(function(){var n=" + encodedName + "[0];if(!window[n]){window[n]={postMessage:function(m){window.webkit.messageHandlers.__tnIosIpc.postMessage(typeof m==='string'?m:JSON.stringify(m));}};}})();"
        ucc.addUserScript(WKUserScript(source: ipcStub, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        for js in scripts {
            ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        }
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "__tnIosIpc" else { return }
        let body: String
        if let s = message.body as? String {
            body = s
        } else if JSONSerialization.isValidJSONObject(message.body),
                  let data = try? JSONSerialization.data(withJSONObject: message.body),
                  let s = String(data: data, encoding: .utf8) {
            body = s
        } else {
            body = String(describing: message.body)
        }
        sendBridgeMessage([
            "type": "ipc",
            "windowId": activeWindowId,
            "body": body,
            "uri": currentUrl
        ])
    }

    // MARK: - WKNavigationDelegate
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        currentUrl = webView.url?.absoluteString ?? ""
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        currentUrl = webView.url?.absoluteString ?? ""
    }

    // MARK: - Custom Protocol Bridge
    fileprivate func fetchCustomProtocol(scheme: String, rawUrl: String, method: String) -> ProtocolWaiter {
        stateLock.lock()
        let reqId = nextReqId
        nextReqId += 1
        let waiter = ProtocolWaiter()
        protocolWaiters[reqId] = waiter
        let winId = activeWindowId
        stateLock.unlock()

        sendBridgeMessage([
            "type": "protocolReq",
            "reqId": reqId,
            "windowId": winId,
            "scheme": scheme,
            "url": rawUrl,
            "method": method
        ])
        _ = waiter.sem.wait(timeout: .now() + 15)

        stateLock.lock()
        protocolWaiters.removeValue(forKey: reqId)
        stateLock.unlock()
        return waiter
    }

    // MARK: - Loopback TCP Bridge & Go Runtime Startup
    private static func generateToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private func startBridgeAndGoRuntime() {
        authToken = ViewController.generateToken()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return }
            var reuse: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

            let bindRes = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRes == 0, Darwin.listen(fd, 4) == 0 else {
                Darwin.close(fd)
                return
            }

            var boundAddr = sockaddr_in()
            var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &boundAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.getsockname(fd, $0, &boundLen)
                }
            }
            let port = UInt16(bigEndian: boundAddr.sin_port)
            self.serverFd = fd

            let bridgeAddr = "127.0.0.1:\\(port)"
            let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?.path ?? NSHomeDirectory()
            let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.path ?? NSTemporaryDirectory()

            bridgeAddr.withCString { cAddr in
                self.authToken.withCString { cTok in
                    docsDir.withCString { cDocs in
                        cacheDir.withCString { cCache in
                            TnIosStart(cAddr, cTok, cDocs, cCache)
                        }
                    }
                }
            }

            var peerAddr = sockaddr()
            var peerLen = socklen_t(MemoryLayout<sockaddr>.size)
            let client = Darwin.accept(fd, &peerAddr, &peerLen)
            guard client >= 0 else { return }

            var buffer = Data()
            var readBuf = [UInt8](repeating: 0, count: 65536)
            var authenticated = false

            while !self.destroyed {
                let n = Darwin.read(client, &readBuf, readBuf.count)
                if n <= 0 { break }
                buffer.append(contentsOf: readBuf[0..<n])
                while let nl = buffer.firstIndex(of: 0x0a) {
                    let lineData = buffer.subdata(in: 0..<nl)
                    buffer.removeSubrange(0...nl)
                    if lineData.isEmpty { continue }
                    guard let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else { continue }
                    if !authenticated {
                        let msgType = obj["type"] as? String
                        let tok = obj["token"] as? String
                        if msgType == "auth" && tok == self.authToken {
                            authenticated = true
                            self.writeQueue.sync {
                                self.clientFd = client
                            }
                            DispatchQueue.main.async {
                                self.sendMetrics(size: self.webView?.bounds.size ?? self.view.bounds.size)
                            }
                        } else {
                            Darwin.close(client)
                            return
                        }
                    } else {
                        self.handleBridgeMessage(obj)
                    }
                }
            }
            Darwin.close(client)
        }
    }

    private func sendBridgeMessage(_ msg: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: msg) else { return }
        data.append(0x0a)
        writeQueue.async { [weak self] in
            guard let self = self, self.clientFd >= 0 else { return }
            data.withUnsafeBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                var offset = 0
                while offset < data.count {
                    let written = Darwin.write(self.clientFd, base.advanced(by: offset), data.count - offset)
                    if written <= 0 { break }
                    offset += written
                }
            }
        }
    }

    private func sendMetrics(size: CGSize) {
        guard size.width > 0 && size.height > 0 else { return }
        let scale = UIScreen.main.scale
        sendBridgeMessage([
            "type": "metrics",
            "windowId": activeWindowId,
            "width": Double(size.width * scale),
            "height": Double(size.height * scale),
            "density": Double(scale)
        ])
    }

    private func handleBridgeMessage(_ msg: [String: Any]) {
        guard let type = msg["type"] as? String else { return }

        switch type {
        case "open":
            let winId = msg["windowId"] as? Double ?? 1
            let ipc = (msg["ipcName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "ipc"
            let protos = (msg["protocols"] as? [String])?.map { $0.lowercased() } ?? []
            let scripts = (msg["initScripts"] as? [String]) ?? []
            let title = msg["title"] as? String ?? ""
            let urlStr = msg["url"] as? String ?? ""
            let html = msg["html"] as? String ?? ""
            let devtools = msg["devtools"] as? Bool ?? false
            let fullscreen = msg["fullscreen"] as? Bool ?? false
            let contentProt = msg["contentProtection"] as? Bool ?? false

            stateLock.lock()
            activeWindowId = winId
            ipcName = ipc
            registeredProtocols = protos
            initScripts = scripts
            stateLock.unlock()

            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.rebuildWebView(protocols: protos, devtools: devtools)
                if !title.isEmpty { self.title = title }
                self.applyFullscreen(fullscreen)
                self.applyContentProtection(contentProt)
                if !urlStr.isEmpty, let url = URL(string: urlStr) {
                    self.webView.load(URLRequest(url: url))
                } else if !html.isEmpty {
                    self.webView.loadHTMLString(html, baseURL: URL(string: "https://typenative.local/"))
                } else if let blank = URL(string: "about:blank") {
                    self.webView.load(URLRequest(url: blank))
                }
                self.sendMetrics(size: self.webView?.bounds.size ?? self.view.bounds.size)
            }

        case "navigate":
            let urlStr = msg["url"] as? String ?? "about:blank"
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed, let url = URL(string: urlStr) else { return }
                self.webView.load(URLRequest(url: url))
            }

        case "setHtml":
            let html = msg["html"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.loadHTMLString(html, baseURL: URL(string: "https://typenative.local/"))
            }

        case "eval":
            let js = msg["js"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }

        case "initScript":
            let js = msg["js"] as? String ?? ""
            stateLock.lock()
            initScripts.append(js)
            stateLock.unlock()
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.configuration.userContentController.addUserScript(
                    WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false)
                )
            }

        case "reload":
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.reload()
            }

        case "setTitle":
            let title = msg["title"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.title = title
            }

        case "registerProtocol":
            if let scheme = (msg["scheme"] as? String)?.lowercased(), !scheme.isEmpty {
                stateLock.lock()
                if !registeredProtocols.contains(scheme) {
                    registeredProtocols.append(scheme)
                }
                stateLock.unlock()
            }

        case "protocolRes":
            let reqId = (msg["reqId"] as? NSNumber)?.int64Value ?? -1
            stateLock.lock()
            let waiter = protocolWaiters[reqId]
            stateLock.unlock()
            if let waiter = waiter {
                waiter.status = (msg["status"] as? NSNumber)?.intValue ?? 200
                waiter.mime = msg["mime"] as? String ?? "application/octet-stream"
                if let hdrs = msg["headers"] as? [String: String] {
                    waiter.headers = hdrs
                }
                if let b64 = msg["bodyBase64"] as? String, let data = Data(base64Encoded: b64) {
                    waiter.body = data
                }
                waiter.sem.signal()
            }

        case "setFullscreen":
            let fs = msg["fullscreen"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                self?.applyFullscreen(fs)
            }

        case "setContentProtection":
            let enabled = msg["enabled"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                self?.applyContentProtection(enabled)
            }

        case "setZoom":
            let scale = max(0.1, msg["scale"] as? Double ?? 1.0)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                if #available(iOS 14.0, *) {
                    self.webView.pageZoom = CGFloat(scale)
                }
            }

        case "setWebviewVisibility", "setVisible":
            let vis = msg["visible"] as? Bool ?? true
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.isHidden = !vis
            }

        case "focusWebview", "focus":
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView.becomeFirstResponder()
            }

        case "openFileDialog":
            let reqId = (msg["reqId"] as? NSNumber)?.int64Value ?? -1
            let multiple = msg["multiple"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.pendingFileDialogReqId = reqId
                let picker: UIDocumentPickerViewController
                if #available(iOS 14.0, *) {
                    picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: false)
                } else {
                    picker = UIDocumentPickerViewController(documentTypes: ["public.item"], in: .open)
                }
                picker.delegate = self
                picker.allowsMultipleSelection = multiple
                self.present(picker, animated: true, completion: nil)
            }

        case "notification":
            let id = (msg["id"] as? NSNumber)?.int64Value ?? 1
            let title = msg["title"] as? String ?? ""
            let body = msg["body"] as? String ?? ""
            showNotification(id: id, title: title, body: body)

        case "notificationClose":
            let id = (msg["id"] as? NSNumber)?.int64Value ?? 1
            let notifId = "tn_notif_\\(id)"
            let center = UNUserNotificationCenter.current()
            center.removeDeliveredNotifications(withIdentifiers: [notifId])
            center.removePendingNotificationRequests(withIdentifiers: [notifId])

        case "close":
            sendBridgeMessage(["type": "closed", "windowId": activeWindowId])

        default:
            break
        }
    }

    private func applyFullscreen(_ fs: Bool) {
        isFullscreen = fs
        setNeedsStatusBarAppearanceUpdate()
    }

    private func applyContentProtection(_ enabled: Bool) {
        if enabled {
            if secureField == nil {
                let field = UITextField()
                field.isSecureTextEntry = true
                field.isUserInteractionEnabled = false
                view.addSubview(field)
                field.centerYAnchor.constraint(equalTo: view.centerYAnchor).isActive = true
                field.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
                view.layer.superlayer?.addSublayer(field.layer)
                field.layer.sublayers?.last?.addSublayer(view.layer)
                secureField = field
            }
        } else {
            secureField?.isSecureTextEntry = false
        }
    }

    private func showNotification(id: Int64, title: String, body: String) {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            let req = UNNotificationRequest(identifier: "tn_notif_\\(id)", content: content, trigger: nil)
            center.add(req) { error in
                if error == nil {
                    self?.sendBridgeMessage([
                        "type": "notifEvent",
                        "id": id,
                        "event": "show"
                    ])
                }
            }
        }
    }

    // MARK: - UIDocumentPickerDelegate
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let reqId = pendingFileDialogReqId
        pendingFileDialogReqId = -1
        var paths: [String] = []
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("picker", isDirectory: true)
        if let dir = cacheDir {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for url in urls {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                let dest = dir.appendingPathComponent(url.lastPathComponent)
                try? FileManager.default.removeItem(at: dest)
                if (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
                    paths.append(dest.path)
                }
            }
        }
        sendFileDialogResult(reqId: reqId, paths: paths)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let reqId = pendingFileDialogReqId
        pendingFileDialogReqId = -1
        sendFileDialogResult(reqId: reqId, paths: [])
    }

    private func sendFileDialogResult(reqId: Int64, paths: [String]) {
        guard reqId >= 0 else { return }
        sendBridgeMessage([
            "type": "fileDialogRes",
            "reqId": reqId,
            "paths": paths
        ])
    }

    @objc private func handleWillTerminate() {
        destroyed = true
        sendBridgeMessage(["type": "closed", "windowId": activeWindowId])
        if clientFd >= 0 { Darwin.close(clientFd) }
        if serverFd >= 0 { Darwin.close(serverFd) }
    }
}
`;
}

function generateInfoPlist(cfg: IosConfig): string {
  const orientEntries = cfg.orientations
    .map((o) => orientationToPlist(o))
    .filter((x): x is string => x !== null)
    .map((o) => `\t\t<string>${xmlEscape(o)}</string>`)
    .join('\n');

  const usageLines = Object.keys(cfg.usageDescriptions)
    .map((k) => `\t<key>${xmlEscape(k)}</key>\n\t<string>${xmlEscape(cfg.usageDescriptions[k])}</string>`)
    .join('\n');
  const usageBlock = usageLines ? `\n${usageLines}` : '';

  const atsBlock = cfg.allowsArbitraryLoads
    ? `\t<key>NSAppTransportSecurity</key>
\t<dict>
\t\t<key>NSAllowsArbitraryLoads</key>
\t\t<true/>
\t\t<key>NSAllowsLocalNetworking</key>
\t\t<true/>
\t</dict>`
    : `\t<key>NSAppTransportSecurity</key>
\t<dict>
\t\t<key>NSAllowsLocalNetworking</key>
\t\t<true/>
\t</dict>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleDisplayName</key>
\t<string>${xmlEscape(cfg.appName)}</string>
\t<key>CFBundleExecutable</key>
\t<string>$(EXECUTABLE_NAME)</string>
\t<key>CFBundleIdentifier</key>
\t<string>${xmlEscape(cfg.bundleId)}</string>
\t<key>CFBundleInfoDictionaryVersion</key>
\t<string>6.0</string>
\t<key>CFBundleName</key>
\t<string>$(PRODUCT_NAME)</string>
\t<key>CFBundlePackageType</key>
\t<string>APPL</string>
\t<key>CFBundleShortVersionString</key>
\t<string>${xmlEscape(cfg.version)}</string>
\t<key>CFBundleVersion</key>
\t<string>${xmlEscape(cfg.buildNumber)}</string>
\t<key>LSRequiresIPhoneOS</key>
\t<true/>
\t<key>UILaunchScreen</key>
\t<dict/>
\t<key>UIRequiredDeviceCapabilities</key>
\t<array>
\t\t<string>arm64</string>
\t</array>
\t<key>UISupportedInterfaceOrientations</key>
\t<array>
${orientEntries}
\t</array>
${atsBlock}${usageBlock}
</dict>
</plist>
`;
}

function generateAssetsContentsJson(): string {
  return `{
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
`;
}

function generateAppIconContentsJson(): string {
  return `{
  "images" : [
    {
      "filename" : "AppIcon.png",
      "idiom" : "universal",
      "platform" : "ios",
      "size" : "1024x1024"
    }
  ],
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
`;
}

function deviceFamilySetting(fams: string[]): string {
  const hasIphone = fams.includes('iphone');
  const hasIpad = fams.includes('ipad');
  if (hasIphone && hasIpad) return '"1,2"';
  if (hasIpad) return '2';
  return '1';
}

function generateProjectPbxproj(cfg: IosConfig, productName: string): string {
  const teamLine = cfg.signing ? `\n\t\t\t\tDEVELOPMENT_TEAM = ${cfg.signing.teamId};` : '';
  const signStyle = cfg.signing && cfg.signing.provisioningProfile ? 'Manual' : 'Automatic';
  const signIdentityLine = cfg.signing
    ? `\n\t\t\t\tCODE_SIGN_IDENTITY = "${cfg.signing.codeSignIdentity}";`
    : '';
  const profileLine =
    cfg.signing && cfg.signing.provisioningProfile
      ? `\n\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "${cfg.signing.provisioningProfile}";`
      : '';
  const devFam = deviceFamilySetting(cfg.deviceFamily);

  // Deterministic 24-hex-char PBX object identifiers
  return `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {
\t};
\tobjectVersion = 56;
\tobjects = {

/* Begin PBXBuildFile section */
\t\tA00000000000000000000001 /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000001 /* AppDelegate.swift */; };
\t\tA00000000000000000000002 /* ViewController.swift in Sources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000002 /* ViewController.swift */; };
\t\tA00000000000000000000003 /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000004 /* Assets.xcassets */; };
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
\t\tB00000000000000000000001 /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
\t\tB00000000000000000000002 /* ViewController.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ViewController.swift; sourceTree = "<group>"; };
\t\tB00000000000000000000003 /* TypeNativeBridge.h */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.c.h; path = TypeNativeBridge.h; sourceTree = "<group>"; };
\t\tB00000000000000000000004 /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
\t\tB00000000000000000000005 /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
\t\tB00000000000000000000006 /* ${productName}.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${productName}.app; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
\t\tC00000000000000000000001 /* Frameworks */ = {
\t\t\tisa = PBXFrameworksBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
\t\tD00000000000000000000001 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tD00000000000000000000002 /* Sources */,
\t\t\t\tB00000000000000000000004 /* Assets.xcassets */,
\t\t\t\tB00000000000000000000005 /* Info.plist */,
\t\t\t\tD00000000000000000000003 /* Products */,
\t\t\t);
\t\t\tsourceTree = "<group>";
\t\t};
\t\tD00000000000000000000002 /* Sources */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tB00000000000000000000001 /* AppDelegate.swift */,
\t\t\t\tB00000000000000000000002 /* ViewController.swift */,
\t\t\t\tB00000000000000000000003 /* TypeNativeBridge.h */,
\t\t\t);
\t\t\tpath = Sources;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tD00000000000000000000003 /* Products */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tB00000000000000000000006 /* ${productName}.app */,
\t\t\t);
\t\t\tname = Products;
\t\t\tsourceTree = "<group>";
\t\t};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
\t\tE00000000000000000000001 /* ${productName} */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = F00000000000000000000002 /* Build configuration list for PBXNativeTarget "${productName}" */;
\t\t\tbuildPhases = (
\t\t\t\tC00000000000000000000004 /* Build Go Runtime */,
\t\t\t\tC00000000000000000000002 /* Sources */,
\t\t\t\tC00000000000000000000001 /* Frameworks */,
\t\t\t\tC00000000000000000000003 /* Resources */,
\t\t\t);
\t\t\tbuildRules = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = ${productName};
\t\t\tproductName = ${productName};
\t\t\tproductReference = B00000000000000000000006 /* ${productName}.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
\t\tE00000000000000000000002 /* Project object */ = {
\t\t\tisa = PBXProject;
\t\t\tattributes = {
\t\t\t\tBuildIndependentTargetsInParallel = 1;
\t\t\t\tLastSwiftUpdateCheck = 1500;
\t\t\t\tLastUpgradeCheck = 1500;
\t\t\t};
\t\t\tbuildConfigurationList = F00000000000000000000001 /* Build configuration list for PBXProject "${productName}" */;
\t\t\tcompatibilityVersion = "Xcode 14.0";
\t\t\tdevelopmentRegion = en;
\t\t\thasScannedForEncodings = 0;
\t\t\tknownRegions = (
\t\t\t\ten,
\t\t\t\tBase,
\t\t\t);
\t\t\tmainGroup = D00000000000000000000001;
\t\t\tproductRefGroup = D00000000000000000000003 /* Products */;
\t\t\tprojectDirPath = "";
\t\t\tprojectRoot = "";
\t\t\ttargets = (
\t\t\t\tE00000000000000000000001 /* ${productName} */,
\t\t\t);
\t\t};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
\t\tC00000000000000000000003 /* Resources */ = {
\t\t\tisa = PBXResourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\tA00000000000000000000003 /* Assets.xcassets in Resources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXResourcesBuildPhase section */

/* Begin PBXShellScriptBuildPhase section */
\t\tC00000000000000000000004 /* Build Go Runtime */ = {
\t\t\tisa = PBXShellScriptBuildPhase;
\t\t\talwaysOutOfDate = 1;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t);
\t\t\tinputPaths = (
\t\t\t);
\t\t\tname = "Build Go Runtime";
\t\t\toutputPaths = (
\t\t\t\t"$(BUILT_PRODUCTS_DIR)/libtnapp.a",
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t\tshellPath = /bin/sh;
\t\t\tshellScript = "bash \\"$SRCROOT/GoRuntime/build-go.sh\\"\\n";
\t\t};
/* End PBXShellScriptBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
\t\tC00000000000000000000002 /* Sources */ = {
\t\t\tisa = PBXSourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\tA00000000000000000000001 /* AppDelegate.swift in Sources */,
\t\t\t\tA00000000000000000000002 /* ViewController.swift in Sources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
\t\tF10000000000000000000001 /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tENABLE_TESTABILITY = YES;
\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;
\t\t\t\tGCC_OPTIMIZATION_LEVEL = 0;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-Onone";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tF10000000000000000000002 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSWIFT_COMPILATION_MODE = wholemodule;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-O";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\tF20000000000000000000001 /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tCODE_SIGN_STYLE = ${signStyle};${teamLine}${signIdentityLine}${profileLine}
\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;
\t\t\t\tINFOPLIST_FILE = Info.plist;
\t\t\t\tINSTALL_PATH = "$(LOCAL_APPS_DIR)";
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tLIBRARY_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"$(BUILT_PRODUCTS_DIR)",
\t\t\t\t);
\t\t\t\tOTHER_LDFLAGS = (
\t\t\t\t\t"-ltnapp",
\t\t\t\t\t"-lresolv",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UIKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"WebKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UserNotifications",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UniformTypeIdentifiers",
\t\t\t\t\t"-framework",
\t\t\t\t\t"Security",
\t\t\t\t);
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${cfg.bundleId}";
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSKIP_INSTALL = NO;
\t\t\t\tSWIFT_OBJC_BRIDGING_HEADER = "Sources/TypeNativeBridge.h";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tTARGETED_DEVICE_FAMILY = ${devFam};
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tF20000000000000000000002 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tCODE_SIGN_STYLE = ${signStyle};${teamLine}${signIdentityLine}${profileLine}
\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;
\t\t\t\tINFOPLIST_FILE = Info.plist;
\t\t\t\tINSTALL_PATH = "$(LOCAL_APPS_DIR)";
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tLIBRARY_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"$(BUILT_PRODUCTS_DIR)",
\t\t\t\t);
\t\t\t\tOTHER_LDFLAGS = (
\t\t\t\t\t"-ltnapp",
\t\t\t\t\t"-lresolv",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UIKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"WebKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UserNotifications",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UniformTypeIdentifiers",
\t\t\t\t\t"-framework",
\t\t\t\t\t"Security",
\t\t\t\t);
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${cfg.bundleId}";
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSKIP_INSTALL = NO;
\t\t\t\tSWIFT_OBJC_BRIDGING_HEADER = "Sources/TypeNativeBridge.h";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tTARGETED_DEVICE_FAMILY = ${devFam};
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
\t\tF00000000000000000000001 /* Build configuration list for PBXProject "${productName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tF10000000000000000000001 /* Debug */,
\t\t\t\tF10000000000000000000002 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
\t\tF00000000000000000000002 /* Build configuration list for PBXNativeTarget "${productName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tF20000000000000000000001 /* Debug */,
\t\t\t\tF20000000000000000000002 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
/* End XCConfigurationList section */
\t};
\trootObject = E00000000000000000000002 /* Project object */;
}
`;
}

function generateXcscheme(productName: string): string {
  const esc = xmlEscape(productName);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1500"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "E00000000000000000000001"
               BuildableName = "${esc}.app"
               BlueprintName = "${esc}"
               ReferencedContainer = "container:${esc}.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "E00000000000000000000001"
            BuildableName = "${esc}.app"
            BlueprintName = "${esc}"
            ReferencedContainer = "container:${esc}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "E00000000000000000000001"
            BuildableName = "${esc}.app"
            BlueprintName = "${esc}"
            ReferencedContainer = "container:${esc}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
`;
}

function copyDirRecursive(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src)) {
    const srcPath = path.join(src, entry);
    const dstPath = path.join(dst, entry);
    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// Placeholders available in ios.json "templateOverrides" / "extraSources"
// destinations.
function iosProjectPathVars(cfg: IosConfig): Record<string, string> {
  return { appName: cfg.appName, bundleId: cfg.bundleId, productName: sanitizeProductName(cfg.appName) };
}

// Writes a complete Xcode iOS project + self-contained GoRuntime/ module into
// projectDir. Works 100% offline on Windows, Linux, and macOS without Xcode.
export function emitIosProject(
  projectDir: string,
  cfg: IosConfig,
  goSourceDir: string,
  goFiles: string[],
  release: boolean
): void {
  const productName = sanitizeProductName(cfg.appName);
  const xcodeprojDir = path.join(projectDir, `${productName}.xcodeproj`);
  const sourcesDir = path.join(projectDir, 'Sources');
  const assetsDir = path.join(projectDir, 'Assets.xcassets');
  const appIconDir = path.join(assetsDir, 'AppIcon.appiconset');
  const goRuntimeDir = path.join(projectDir, 'GoRuntime');

  fs.mkdirSync(xcodeprojDir, { recursive: true });
  fs.mkdirSync(sourcesDir, { recursive: true });
  fs.mkdirSync(appIconDir, { recursive: true });
  fs.rmSync(goRuntimeDir, { recursive: true, force: true });
  fs.mkdirSync(goRuntimeDir, { recursive: true });

  // Xcode project, shared scheme, Info.plist, Assets, Swift host sources
  fs.writeFileSync(
    path.join(xcodeprojDir, 'project.pbxproj'),
    registerExtraSwiftSources(generateProjectPbxproj(cfg, productName), extraSwiftSourceNames(cfg.extraSources, iosProjectPathVars(cfg)))
  );
  const schemesDir = path.join(xcodeprojDir, 'xcshareddata', 'xcschemes');
  fs.mkdirSync(schemesDir, { recursive: true });
  fs.writeFileSync(path.join(schemesDir, `${productName}.xcscheme`), generateXcscheme(productName));
  fs.writeFileSync(path.join(projectDir, 'Info.plist'), generateInfoPlist(cfg));
  fs.writeFileSync(path.join(assetsDir, 'Contents.json'), generateAssetsContentsJson());
  fs.writeFileSync(path.join(appIconDir, 'Contents.json'), generateAppIconContentsJson());

  const iconDest = path.join(appIconDir, 'AppIcon.png');
  if (cfg.icon) {
    fs.copyFileSync(cfg.icon, iconDest);
  } else {
    fs.writeFileSync(iconDest, Buffer.from(DEFAULT_ICON_PNG_BASE64, 'base64'));
  }

  fs.writeFileSync(path.join(sourcesDir, 'TypeNativeBridge.h'), generateTypeNativeBridgeH());
  fs.writeFileSync(path.join(sourcesDir, 'AppDelegate.swift'), generateAppDelegateSwift());
  fs.writeFileSync(path.join(sourcesDir, 'ViewController.swift'), generateViewControllerSwift(cfg));

  // Copy generated Go sources, go.mod, go.sum, vendored modules, and embedded files into GoRuntime/
  for (const file of goFiles) {
    const src = path.join(goSourceDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(goRuntimeDir, file));
    }
  }
  for (const meta of ['go.mod', 'go.sum']) {
    const src = path.join(goSourceDir, meta);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(goRuntimeDir, meta));
    }
  }
  const tnvendorSrc = path.join(goSourceDir, 'tnvendor');
  const goModPath = path.join(goSourceDir, 'go.mod');
  const needsVendor = fs.existsSync(goModPath) && fs.readFileSync(goModPath, 'utf-8').includes('./tnvendor/');
  if (needsVendor && fs.existsSync(tnvendorSrc)) {
    copyDirRecursive(tnvendorSrc, path.join(goRuntimeDir, 'tnvendor'));
  }
  const embedManifest = path.join(goSourceDir, '.tnembed');
  if (fs.existsSync(embedManifest)) {
    const lines = fs.readFileSync(embedManifest, 'utf-8').split('\n');
    for (const rawLine of lines) {
      const rel = rawLine.trim();
      if (!rel) continue;
      const src = path.join(goSourceDir, rel);
      const dst = path.join(goRuntimeDir, rel);
      if (!fs.existsSync(src)) continue;
      const stat = fs.statSync(src);
      if (stat.isDirectory()) {
        copyDirRecursive(src, dst);
      } else {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
    }
  }

  // Write CGO iOS entrypoint + Xcode Run Script build script
  fs.writeFileSync(path.join(goRuntimeDir, 'ios_entry.go'), generateIosEntryGo());
  const buildScriptPath = path.join(goRuntimeDir, 'build-go.sh');
  fs.writeFileSync(buildScriptPath, generateBuildGoSh(cfg, release));
  try {
    fs.chmodSync(buildScriptPath, 0o755);
  } catch {
    // chmod may be a no-op on Windows
  }

  applyProjectCustomizations(projectDir, cfg, iosProjectPathVars(cfg));
}

function generateExportOptionsPlist(cfg: IosConfig): string {
  const method = cfg.signing ? cfg.signing.exportMethod : 'development';
  const teamBlock = cfg.signing
    ? `\n\t<key>teamID</key>\n\t<string>${xmlEscape(cfg.signing.teamId)}</string>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>method</key>
\t<string>${xmlEscape(method)}</string>
\t<key>signingStyle</key>
\t<string>automatic</string>${teamBlock}
</dict>
</plist>
`;
}

// xcodebuild prints its compile/link errors on stdout and mostly noise on stderr,
// so a failure shows stdout's error lines (and its last lines) along with stderr
function xcodebuildFailure(res: IosCommandResult): string {
  const outLines = (res.stdout || '').split('\n');
  const errors = outLines.filter((l) => /\berror\b|FAILED|fatal/i.test(l)).slice(0, 40);
  const tail = outLines.filter((l) => l.trim()).slice(-25);
  return [
    (res.stderr || '').trim(),
    errors.length ? `--- errors (stdout) ---\n${errors.join('\n')}` : '',
    tail.length ? `--- last lines (stdout) ---\n${tail.join('\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

// Compiles a staged Xcode project directly into a .app bundle or .ipa archive
// using Xcode command-line tools (xcodebuild + xcrun) on macOS.
export function buildIosOutput(
  projectDir: string,
  outputPath: string,
  cfg: IosConfig,
  release: boolean,
  runCmd: IosRunCommand
): string {
  if (os.platform() !== 'darwin') {
    return (
      'iOS .ipa/.app builds require macOS with Xcode command-line tools (xcodebuild, xcrun). ' +
      'Use --emit-ios <dir> to generate an Xcode project on Windows/Linux.'
    );
  }
  const probe = runCmd('xcodebuild', ['-version']);
  if (probe.status !== 0) {
    return (
      'Xcode command-line tools (xcodebuild) not found. Install Xcode from the Mac App Store ' +
      'and run "sudo xcode-select -s /Applications/Xcode.app/Contents/Developer", or use --emit-ios <dir>.'
    );
  }

  const productName = sanitizeProductName(cfg.appName);
  const projectPath = path.join(projectDir, `${productName}.xcodeproj`);
  const podfilePath = path.join(projectDir, 'Podfile');
  const useWorkspace = fs.existsSync(podfilePath);
  const workspacePath = path.join(projectDir, `${productName}.xcworkspace`);

  if (useWorkspace) {
    const podRes = runCmd('pod', ['install', `--project-directory=${projectDir}`]);
    if (podRes.status !== 0) {
      return (
        `CocoaPods 'pod install' failed (required for CocoaPods/Cordova Capacitor plugins):\n` +
        `${(podRes.stderr || podRes.stdout).trim()}`
      );
    }
  }

  // A user icon of another size (or format) is scaled to the 1024x1024 the
  // asset catalog declares, else actool fails the build
  const appIcon = path.join(projectDir, 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon.png');
  if (fs.existsSync(appIcon)) {
    const size = pngSize(appIcon);
    if (!size || size.width !== APP_ICON_SIZE || size.height !== APP_ICON_SIZE) {
      const px = String(APP_ICON_SIZE);
      const sipsRes = runCmd('sips', ['-s', 'format', 'png', '-z', px, px, appIcon, '--out', appIcon]);
      if (sipsRes.status !== 0) {
        return `Could not scale the app icon to ${px}x${px} with sips:\n${(sipsRes.stderr || sipsRes.stdout).trim()}`;
      }
    }
  }

  const buildDir = path.join(projectDir, '.iosbuild');
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const configName = release ? 'Release' : 'Debug';
  const isIpa = outputPath.toLowerCase().endsWith('.ipa');
  const whichGo = runCmd('which', ['go']);
  const goBinDir = whichGo.status === 0 && whichGo.stdout.trim() ? path.dirname(whichGo.stdout.trim()) : '';

  if (!isIpa) {
    const derivedDir = path.join(buildDir, 'DerivedData');
    // (xcodebuild requires -scheme with -derivedDataPath; the project ships a shared scheme)
    const args: string[] = useWorkspace
      ? ['-workspace', workspacePath, '-scheme', productName]
      : ['-project', projectPath, '-scheme', productName];
    args.push(
      '-configuration',
      configName,
      '-sdk',
      cfg.sdk,
      '-destination',
      cfg.sdk === 'iphonesimulator' ? 'generic/platform=iOS Simulator' : 'generic/platform=iOS',
      '-derivedDataPath',
      derivedDir,
      `ARCHS=${cfg.archs.join(' ')}`
    );
    if (goBinDir) {
      args.push(`TN_GO_BIN_DIR=${goBinDir}`);
    }
    if (cfg.sdk === 'iphonesimulator' || !cfg.signing) {
      args.push('CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=');
    }
    args.push('build');

    const res = runCmd('xcodebuild', args);
    if (res.status !== 0) {
      return `xcodebuild failed:\n${xcodebuildFailure(res)}`;
    }

    const builtApp = path.join(derivedDir, 'Build', 'Products', `${configName}-${cfg.sdk}`, `${productName}.app`);
    if (!fs.existsSync(builtApp)) {
      return `xcodebuild succeeded but expected app bundle was not found at ${builtApp}`;
    }
    fs.rmSync(outputPath, { recursive: true, force: true });
    copyDirRecursive(builtApp, outputPath);
    return '';
  }

  // Build .ipa via xcodebuild archive + exportArchive (or Payload zip if unsigned)
  const archivePath = path.join(buildDir, `${productName}.xcarchive`);
  const archiveArgs: string[] = useWorkspace
    ? ['-workspace', workspacePath, '-scheme', productName]
    : ['-project', projectPath, '-scheme', productName];
  archiveArgs.push(
    '-configuration',
    configName,
    '-sdk',
    'iphoneos',
    '-destination',
    'generic/platform=iOS',
    '-archivePath',
    archivePath,
    `ARCHS=${cfg.archs.join(' ')}`
  );
  if (goBinDir) {
    archiveArgs.push(`TN_GO_BIN_DIR=${goBinDir}`);
  }
  if (!cfg.signing) {
    archiveArgs.push('CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=');
  }
  archiveArgs.push('archive');

  const archRes = runCmd('xcodebuild', archiveArgs);
  if (archRes.status !== 0) {
    return `xcodebuild archive failed:\n${xcodebuildFailure(archRes)}`;
  }

  const outDir = path.dirname(path.resolve(outputPath));
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  if (cfg.signing) {
    const exportDir = path.join(buildDir, 'export');
    const exportPlist = path.join(buildDir, 'ExportOptions.plist');
    fs.writeFileSync(exportPlist, generateExportOptionsPlist(cfg));
    const expRes = runCmd('xcodebuild', [
      '-exportArchive',
      '-archivePath',
      archivePath,
      '-exportPath',
      exportDir,
      '-exportOptionsPlist',
      exportPlist
    ]);
    if (expRes.status !== 0) {
      return `xcodebuild -exportArchive failed:\n${xcodebuildFailure(expRes)}`;
    }
    const exportedIpa = path.join(exportDir, `${productName}.ipa`);
    if (!fs.existsSync(exportedIpa)) {
      return `xcodebuild -exportArchive did not produce ${exportedIpa}`;
    }
    fs.copyFileSync(exportedIpa, outputPath);
    return '';
  }

  // Unsigned archive -> package Payload/<Product>.app into .ipa zip
  const archivedApp = path.join(archivePath, 'Products', 'Applications', `${productName}.app`);
  if (!fs.existsSync(archivedApp)) {
    return `Archived app bundle not found at ${archivedApp}`;
  }
  const payloadRoot = path.join(buildDir, 'ipa-stage');
  const payloadDir = path.join(payloadRoot, 'Payload');
  copyDirRecursive(archivedApp, path.join(payloadDir, `${productName}.app`));
  const absOut = path.resolve(outputPath);
  fs.rmSync(absOut, { force: true });
  const zipRes = runCmd('ditto', ['-c', '-k', '--sequesterRsrc', payloadRoot, absOut]);
  if (zipRes.status !== 0) {
    return `ditto .ipa packaging failed:\n${(zipRes.stderr || zipRes.stdout).trim()}`;
  }
  return '';
}

// ---------------------------------------------------------------------------
// Opt-in Capacitor runtime host (CAPBridgeViewController + CapApp-SPM / Podfile)
// ---------------------------------------------------------------------------

export function shouldUseCocoaPodsForIos(cfg: IosConfig, cap: CapacitorDiscoveryResult): boolean {
  if (cfg.iosDependencyManager === 'cocoapods') return true;
  if (cfg.iosDependencyManager === 'spm') return false;
  if (cap.cordovaPlugins.length > 0) return true;
  for (const p of cap.capacitorPlugins) {
    if (p.ios && !p.ios.spmPackagePath && p.ios.podspecPath) {
      return true;
    }
  }
  return false;
}

function generateCapacitorAppDelegateSwift(): string {
  return `import UIKit
import Capacitor

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        win.rootViewController = ViewController()
        win.makeKeyAndVisible()
        self.window = win
        return true
    }

    func application(
        _ app: UIApplication,
        open url: URL,
        options: [UIApplication.OpenURLOptionsKey: Any] = [:]
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(
        _ application: UIApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(
            application,
            continue: userActivity,
            restorationHandler: restorationHandler
        )
    }
}
`;
}

function generateCapacitorViewControllerSwift(preRegisteredProtocols: string[], hasCordova: boolean): string {
  const protoArraySwift = preRegisteredProtocols.map((s) => JSON.stringify(s)).join(', ');
  return `import UIKit
import WebKit
import Capacitor
import UserNotifications
import UniformTypeIdentifiers
import Security
import Darwin

private final class ProtocolWaiter {
    let sem = DispatchSemaphore(value: 0)
    var status: Int = 504
    var mime: String = "text/plain"
    var headers: [String: String] = [:]
    var body: Data = Data()
}

private final class CustomSchemeHandler: NSObject, WKURLSchemeHandler {
    weak var owner: ViewController?
    let scheme: String

    init(owner: ViewController, scheme: String) {
        self.owner = owner
        self.scheme = scheme
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let owner = self.owner, let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "TypeNative", code: 500, userInfo: nil))
            return
        }
        let rawUrl = url.absoluteString
        let method = urlSchemeTask.request.httpMethod ?? "GET"
        DispatchQueue.global(qos: .userInitiated).async {
            let waiter = owner.fetchCustomProtocol(scheme: self.scheme, rawUrl: rawUrl, method: method)
            var hdrs = waiter.headers
            if hdrs["Content-Type"] == nil && hdrs["content-type"] == nil {
                hdrs["Content-Type"] = waiter.mime
            }
            hdrs["Content-Length"] = String(waiter.body.count)
            let response = HTTPURLResponse(
                url: url,
                statusCode: waiter.status,
                httpVersion: "HTTP/1.1",
                headerFields: hdrs
            ) ?? URLResponse(url: url, mimeType: waiter.mime, expectedContentLength: waiter.body.count, textEncodingName: "utf-8")
            DispatchQueue.main.async {
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didReceive(waiter.body)
                urlSchemeTask.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Request cancelled by WebKit
    }
}

final class ViewController: CAPBridgeViewController, WKScriptMessageHandler, UIDocumentPickerDelegate {
    private static let preRegisteredSchemes: [String] = [${protoArraySwift}]
    private static let hasCordova: Bool = ${hasCordova ? 'true' : 'false'}

    private var secureField: UITextField?
    private var serverFd: Int32 = -1
    private var clientFd: Int32 = -1
    private let writeQueue = DispatchQueue(label: "dev.typenative.bridge.write")
    private let stateLock = NSLock()
    private var authToken: String = ""

    private var activeWindowId: Double = 1
    private var ipcName: String = "ipc"
    private var currentUrl: String = ""
    private var registeredProtocols: [String] = ViewController.preRegisteredSchemes
    private var initScripts: [String] = []
    private var nextReqId: Int64 = 1
    private var htmlSeq: Int64 = 1
    private var protocolWaiters: [Int64: ProtocolWaiter] = [:]
    private var pendingFileDialogReqId: Int64 = -1
    private var isFullscreen: Bool = false
    private var destroyed: Bool = false
    private var webDirSeeded: Bool = false
    private var ipcHandlerAttached: Bool = false
    private var lastLayoutSize: CGSize = .zero

    override var prefersStatusBarHidden: Bool {
        return isFullscreen
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        for scheme in ViewController.preRegisteredSchemes {
            let lower = scheme.lowercased()
            if lower != "http" && lower != "https" && lower != "file" && lower != "about" && lower != "capacitor" {
                config.setURLSchemeHandler(CustomSchemeHandler(owner: self, scheme: lower), forURLScheme: lower)
            }
        }
        return config
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        if let wv = self.webView, !ipcHandlerAttached {
            wv.configuration.userContentController.add(self, name: "__tnIosIpc")
            ipcHandlerAttached = true
            appendBootstrapUserScripts(extraScripts: [])
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillTerminate),
            name: UIApplication.willTerminateNotification,
            object: nil
        )
        startBridgeAndGoRuntime()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = view.bounds.size
        if size.width > 0 && size.height > 0 && size != lastLayoutSize {
            lastLayoutSize = size
            sendMetrics(size: size)
        }
    }

    // Never call removeAllUserScripts() on Capacitor's WKUserContentController —
    // that would remove Capacitor's own native-bridge.js WKUserScript!
    private func appendBootstrapUserScripts(extraScripts: [String]) {
        guard let wv = self.webView else { return }
        let ucc = wv.configuration.userContentController
        stateLock.lock()
        let name = ipcName
        stateLock.unlock()

        let encodedName = String(data: (try? JSONSerialization.data(withJSONObject: [name])) ?? Data(), encoding: .utf8) ?? "[\\"ipc\\"]"
        let ipcStub = "(function(){var n=" + encodedName + "[0];if(!window[n]){window[n]={postMessage:function(m){window.webkit.messageHandlers.__tnIosIpc.postMessage(typeof m==='string'?m:JSON.stringify(m));}};}})();"
        ucc.addUserScript(WKUserScript(source: ipcStub, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        for js in extraScripts {
            ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        }
    }

    // Serve dynamic loadHtml() content through Capacitor's own capacitor://localhost
    // serverBasePath so window.Capacitor, plugins, and origin checks work seamlessly.
    private func loadDynamicHtmlOnCapacitor(_ html: String) {
        guard let wv = self.webView else { return }
        let fm = FileManager.default
        if let cachesDir = fm.urls(for: .cachesDirectory, in: .userDomainMask).first {
            let tnWebDir = cachesDir.appendingPathComponent("tn_web", isDirectory: true)
            try? fm.createDirectory(at: tnWebDir, withIntermediateDirectories: true)
            if ViewController.hasCordova && !webDirSeeded {
                if let bundlePublic = Bundle.main.url(forResource: "public", withExtension: nil) {
                    if let items = try? fm.contentsOfDirectory(at: bundlePublic, includingPropertiesForKeys: nil) {
                        for item in items where item.lastPathComponent != "index.html" {
                            let dst = tnWebDir.appendingPathComponent(item.lastPathComponent)
                            try? fm.removeItem(at: dst)
                            try? fm.copyItem(at: item, to: dst)
                        }
                    }
                }
                webDirSeeded = true
            }
            let indexUrl = tnWebDir.appendingPathComponent("index.html")
            if let data = html.data(using: .utf8) {
                try? data.write(to: indexUrl, options: .atomic)
                self.bridge?.setServerBasePath(tnWebDir.path)
                htmlSeq += 1
                if let localUrl = URL(string: "capacitor://localhost/?_tn=\\(htmlSeq)") {
                    currentUrl = localUrl.absoluteString
                    wv.load(URLRequest(url: localUrl))
                    return
                }
            }
        }
        wv.loadHTMLString(html, baseURL: URL(string: "capacitor://localhost/"))
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "__tnIosIpc" else { return }
        let body: String
        if let s = message.body as? String {
            body = s
        } else if JSONSerialization.isValidJSONObject(message.body),
                  let data = try? JSONSerialization.data(withJSONObject: message.body),
                  let s = String(data: data, encoding: .utf8) {
            body = s
        } else {
            body = String(describing: message.body)
        }
        let uri = self.webView?.url?.absoluteString ?? currentUrl
        sendBridgeMessage([
            "type": "ipc",
            "windowId": activeWindowId,
            "body": body,
            "uri": uri
        ])
    }

    // MARK: - Custom Protocol Bridge
    fileprivate func fetchCustomProtocol(scheme: String, rawUrl: String, method: String) -> ProtocolWaiter {
        stateLock.lock()
        let reqId = nextReqId
        nextReqId += 1
        let waiter = ProtocolWaiter()
        protocolWaiters[reqId] = waiter
        let winId = activeWindowId
        stateLock.unlock()

        sendBridgeMessage([
            "type": "protocolReq",
            "reqId": reqId,
            "windowId": winId,
            "scheme": scheme,
            "url": rawUrl,
            "method": method
        ])
        _ = waiter.sem.wait(timeout: .now() + 15)

        stateLock.lock()
        protocolWaiters.removeValue(forKey: reqId)
        stateLock.unlock()
        return waiter
    }

    // MARK: - Loopback TCP Bridge & Go Runtime Startup
    private static func generateToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private func startBridgeAndGoRuntime() {
        authToken = ViewController.generateToken()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return }
            var reuse: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

            let bindRes = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRes == 0, Darwin.listen(fd, 4) == 0 else {
                Darwin.close(fd)
                return
            }

            var boundAddr = sockaddr_in()
            var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &boundAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.getsockname(fd, $0, &boundLen)
                }
            }
            let port = UInt16(bigEndian: boundAddr.sin_port)
            self.serverFd = fd

            let bridgeAddr = "127.0.0.1:\\(port)"
            let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?.path ?? NSHomeDirectory()
            let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.path ?? NSTemporaryDirectory()

            bridgeAddr.withCString { cAddr in
                self.authToken.withCString { cTok in
                    docsDir.withCString { cDocs in
                        cacheDir.withCString { cCache in
                            TnIosStart(cAddr, cTok, cDocs, cCache)
                        }
                    }
                }
            }

            var peerAddr = sockaddr()
            var peerLen = socklen_t(MemoryLayout<sockaddr>.size)
            let client = Darwin.accept(fd, &peerAddr, &peerLen)
            guard client >= 0 else { return }

            var buffer = Data()
            var readBuf = [UInt8](repeating: 0, count: 65536)
            var authenticated = false

            while !self.destroyed {
                let n = Darwin.read(client, &readBuf, readBuf.count)
                if n <= 0 { break }
                buffer.append(contentsOf: readBuf[0..<n])
                while let nl = buffer.firstIndex(of: 0x0a) {
                    let lineData = buffer.subdata(in: 0..<nl)
                    buffer.removeSubrange(0...nl)
                    if lineData.isEmpty { continue }
                    guard let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else { continue }
                    if !authenticated {
                        let msgType = obj["type"] as? String
                        let tok = obj["token"] as? String
                        if msgType == "auth" && tok == self.authToken {
                            authenticated = true
                            self.writeQueue.sync {
                                self.clientFd = client
                            }
                            DispatchQueue.main.async {
                                self.sendMetrics(size: self.view.bounds.size)
                            }
                        } else {
                            Darwin.close(client)
                            return
                        }
                    } else {
                        self.handleBridgeMessage(obj)
                    }
                }
            }
            Darwin.close(client)
        }
    }

    private func sendBridgeMessage(_ msg: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: msg) else { return }
        data.append(0x0a)
        writeQueue.async { [weak self] in
            guard let self = self, self.clientFd >= 0 else { return }
            data.withUnsafeBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                var offset = 0
                while offset < data.count {
                    let written = Darwin.write(self.clientFd, base.advanced(by: offset), data.count - offset)
                    if written <= 0 { break }
                    offset += written
                }
            }
        }
    }

    private func sendMetrics(size: CGSize) {
        guard size.width > 0 && size.height > 0 else { return }
        let scale = UIScreen.main.scale
        sendBridgeMessage([
            "type": "metrics",
            "windowId": activeWindowId,
            "width": Double(size.width * scale),
            "height": Double(size.height * scale),
            "density": Double(scale)
        ])
    }

    private func handleBridgeMessage(_ msg: [String: Any]) {
        guard let type = msg["type"] as? String else { return }

        switch type {
        case "open":
            let winId = msg["windowId"] as? Double ?? 1
            let ipc = (msg["ipcName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "ipc"
            let protos = (msg["protocols"] as? [String])?.map { $0.lowercased() } ?? []
            let scripts = (msg["initScripts"] as? [String]) ?? []
            let title = msg["title"] as? String ?? ""
            let urlStr = msg["url"] as? String ?? ""
            let html = msg["html"] as? String ?? ""
            let devtools = msg["devtools"] as? Bool ?? false
            let fullscreen = msg["fullscreen"] as? Bool ?? false
            let contentProt = msg["contentProtection"] as? Bool ?? false

            stateLock.lock()
            activeWindowId = winId
            ipcName = ipc
            for p in protos where !registeredProtocols.contains(p) {
                registeredProtocols.append(p)
            }
            initScripts.append(contentsOf: scripts)
            stateLock.unlock()

            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed, let wv = self.webView else { return }
                if #available(iOS 16.4, *) {
                    wv.isInspectable = devtools
                }
                self.appendBootstrapUserScripts(extraScripts: scripts)
                if !title.isEmpty { self.title = title }
                self.applyFullscreen(fullscreen)
                self.applyContentProtection(contentProt)
                if !urlStr.isEmpty, let url = URL(string: urlStr) {
                    self.currentUrl = urlStr
                    wv.load(URLRequest(url: url))
                } else if !html.isEmpty {
                    self.loadDynamicHtmlOnCapacitor(html)
                }
                self.sendMetrics(size: self.view.bounds.size)
            }

        case "navigate":
            let urlStr = msg["url"] as? String ?? "about:blank"
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed, let url = URL(string: urlStr) else { return }
                self.currentUrl = urlStr
                self.webView?.load(URLRequest(url: url))
            }

        case "setHtml":
            let html = msg["html"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.loadDynamicHtmlOnCapacitor(html)
            }

        case "eval":
            let js = msg["js"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView?.evaluateJavaScript(js, completionHandler: nil)
            }

        case "initScript":
            let js = msg["js"] as? String ?? ""
            stateLock.lock()
            initScripts.append(js)
            stateLock.unlock()
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView?.configuration.userContentController.addUserScript(
                    WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false)
                )
            }

        case "reload":
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView?.reload()
            }

        case "setTitle":
            let title = msg["title"] as? String ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.title = title
            }

        case "registerProtocol":
            if let scheme = (msg["scheme"] as? String)?.lowercased(), !scheme.isEmpty {
                stateLock.lock()
                if !registeredProtocols.contains(scheme) {
                    registeredProtocols.append(scheme)
                }
                stateLock.unlock()
            }

        case "protocolRes":
            let reqId = (msg["reqId"] as? NSNumber)?.int64Value ?? -1
            stateLock.lock()
            let waiter = protocolWaiters[reqId]
            stateLock.unlock()
            if let waiter = waiter {
                waiter.status = (msg["status"] as? NSNumber)?.intValue ?? 200
                waiter.mime = msg["mime"] as? String ?? "application/octet-stream"
                if let hdrs = msg["headers"] as? [String: String] {
                    waiter.headers = hdrs
                }
                if let b64 = msg["bodyBase64"] as? String, let data = Data(base64Encoded: b64) {
                    waiter.body = data
                }
                waiter.sem.signal()
            }

        case "setFullscreen":
            let fs = msg["fullscreen"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                self?.applyFullscreen(fs)
            }

        case "setContentProtection":
            let enabled = msg["enabled"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                self?.applyContentProtection(enabled)
            }

        case "setZoom":
            let scale = max(0.1, msg["scale"] as? Double ?? 1.0)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                if #available(iOS 14.0, *) {
                    self.webView?.pageZoom = CGFloat(scale)
                }
            }

        case "setWebviewVisibility", "setVisible":
            let vis = msg["visible"] as? Bool ?? true
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView?.isHidden = !vis
            }

        case "focusWebview", "focus":
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.webView?.becomeFirstResponder()
            }

        case "openFileDialog":
            let reqId = (msg["reqId"] as? NSNumber)?.int64Value ?? -1
            let multiple = msg["multiple"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.destroyed else { return }
                self.pendingFileDialogReqId = reqId
                let picker: UIDocumentPickerViewController
                if #available(iOS 14.0, *) {
                    picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: false)
                } else {
                    picker = UIDocumentPickerViewController(documentTypes: ["public.item"], in: .open)
                }
                picker.delegate = self
                picker.allowsMultipleSelection = multiple
                self.present(picker, animated: true, completion: nil)
            }

        case "notification":
            let id = (msg["id"] as? NSNumber)?.int64Value ?? 1
            let title = msg["title"] as? String ?? ""
            let body = msg["body"] as? String ?? ""
            showNotification(id: id, title: title, body: body)

        case "notificationClose":
            let id = (msg["id"] as? NSNumber)?.int64Value ?? 1
            let notifId = "tn_notif_\\(id)"
            let center = UNUserNotificationCenter.current()
            center.removeDeliveredNotifications(withIdentifiers: [notifId])
            center.removePendingNotificationRequests(withIdentifiers: [notifId])

        case "close":
            sendBridgeMessage(["type": "closed", "windowId": activeWindowId])

        default:
            break
        }
    }

    private func applyFullscreen(_ fs: Bool) {
        isFullscreen = fs
        setNeedsStatusBarAppearanceUpdate()
    }

    private func applyContentProtection(_ enabled: Bool) {
        if enabled {
            if secureField == nil {
                let field = UITextField()
                field.isSecureTextEntry = true
                field.isUserInteractionEnabled = false
                view.addSubview(field)
                field.centerYAnchor.constraint(equalTo: view.centerYAnchor).isActive = true
                field.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
                view.layer.superlayer?.addSublayer(field.layer)
                field.layer.sublayers?.last?.addSublayer(view.layer)
                secureField = field
            }
        } else {
            secureField?.isSecureTextEntry = false
        }
    }

    private func showNotification(id: Int64, title: String, body: String) {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            let req = UNNotificationRequest(identifier: "tn_notif_\\(id)", content: content, trigger: nil)
            center.add(req) { error in
                if error == nil {
                    self?.sendBridgeMessage([
                        "type": "notifEvent",
                        "id": id,
                        "event": "show"
                    ])
                }
            }
        }
    }

    // MARK: - UIDocumentPickerDelegate
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let reqId = pendingFileDialogReqId
        pendingFileDialogReqId = -1
        var paths: [String] = []
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("picker", isDirectory: true)
        if let dir = cacheDir {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for url in urls {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                let dest = dir.appendingPathComponent(url.lastPathComponent)
                try? FileManager.default.removeItem(at: dest)
                if (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
                    paths.append(dest.path)
                }
            }
        }
        sendFileDialogResult(reqId: reqId, paths: paths)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let reqId = pendingFileDialogReqId
        pendingFileDialogReqId = -1
        sendFileDialogResult(reqId: reqId, paths: [])
    }

    private func sendFileDialogResult(reqId: Int64, paths: [String]) {
        guard reqId >= 0 else { return }
        sendBridgeMessage([
            "type": "fileDialogRes",
            "reqId": reqId,
            "paths": paths
        ])
    }

    @objc private func handleWillTerminate() {
        destroyed = true
        sendBridgeMessage(["type": "closed", "windowId": activeWindowId])
        if clientFd >= 0 { Darwin.close(clientFd) }
        if serverFd >= 0 { Darwin.close(serverFd) }
    }
}
`;
}

function generateCapAppSpmPackageSwift(projectDir: string, cfg: IosConfig, cap: CapacitorDiscoveryResult): string {
  const spmDir = path.join(projectDir, 'CapApp-SPM');
  const capIosRel = toPosixPath(path.relative(spmDir, cap.capacitorIosDir!));
  const depLines: string[] = [
    `        .package(name: "capacitor-swift-pm", path: "${capIosRel}")`
  ];
  const targetDepLines: string[] = [
    `                .product(name: "Capacitor", package: "capacitor-swift-pm"),`,
    `                .product(name: "Cordova", package: "capacitor-swift-pm")`
  ];

  for (const p of cap.capacitorPlugins) {
    if (!p.ios || !p.ios.spmPackagePath) continue;
    const rel = toPosixPath(path.relative(spmDir, p.ios.spmPackagePath));
    const productName = p.ios.spmProductName ?? p.id;
    const pkgAlias = p.id;
    depLines.push(`        .package(name: "${pkgAlias}", path: "${rel}")`);
    targetDepLines.push(`                .product(name: "${productName}", package: "${pkgAlias}")`);
  }

  const majorVer = Number(cfg.deploymentTarget.split('.')[0]) || 14;
  const spmMinIos = Math.max(14, majorVer);

  return `// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by TypeNative Capacitor sync.
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v${spmMinIos})],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
${depLines.join(',\n')}
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
${targetDepLines.join(',\n')}
            ]
        )
    ]
)
`;
}

function generateCapacitorPodfile(
  projectDir: string,
  productName: string,
  cfg: IosConfig,
  cap: CapacitorDiscoveryResult
): string {
  const capIosRel = toPosixPath(path.relative(projectDir, cap.capacitorIosDir!));
  const podLines: string[] = [
    `  pod 'Capacitor', :path => '${capIosRel}'`,
    `  pod 'CapacitorCordova', :path => '${capIosRel}'`
  ];
  for (const p of cap.capacitorPlugins) {
    if (!p.ios || !p.ios.podspecName) continue;
    const rel = toPosixPath(path.relative(projectDir, p.rootDir));
    podLines.push(`  pod '${p.ios.podspecName}', :path => '${rel}'`);
  }
  if (cap.cordovaPlugins.length > 0) {
    podLines.push(`  pod 'CordovaPlugins', :path => './capacitor-cordova-ios-plugins'`);
  }

  return `platform :ios, '${cfg.deploymentTarget}'
use_frameworks!

target '${productName}' do
${podLines.join('\n')}
end
`;
}

function generateCapacitorProjectPbxproj(cfg: IosConfig, productName: string, useSpm: boolean): string {
  const teamLine = cfg.signing ? `\n\t\t\t\tDEVELOPMENT_TEAM = ${cfg.signing.teamId};` : '';
  const signStyle = cfg.signing && cfg.signing.provisioningProfile ? 'Manual' : 'Automatic';
  const signIdentityLine = cfg.signing
    ? `\n\t\t\t\tCODE_SIGN_IDENTITY = "${cfg.signing.codeSignIdentity}";`
    : '';
  const profileLine =
    cfg.signing && cfg.signing.provisioningProfile
      ? `\n\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "${cfg.signing.provisioningProfile}";`
      : '';
  const devFam = deviceFamilySetting(cfg.deviceFamily);

  const spmBuildFile = useSpm
    ? `\n\t\tA00000000000000000000006 /* CapApp-SPM in Frameworks */ = {isa = PBXBuildFile; productRef = P00000000000000000000002 /* CapApp-SPM */; };`
    : '';
  const spmFrameworkEntry = useSpm ? `\n\t\t\t\tA00000000000000000000006 /* CapApp-SPM in Frameworks */,` : '';
  const spmTargetDeps = useSpm
    ? `\n\t\t\tpackageProductDependencies = (\n\t\t\t\tP00000000000000000000002 /* CapApp-SPM */,\n\t\t\t);`
    : '';
  const spmProjectRefs = useSpm
    ? `\n\t\t\tpackageReferences = (\n\t\t\t\tP00000000000000000000001 /* XCLocalSwiftPackageReference "CapApp-SPM" */,\n\t\t\t);`
    : '';
  const spmSections = useSpm
    ? `
/* Begin XCLocalSwiftPackageReference section */
\t\tP00000000000000000000001 /* XCLocalSwiftPackageReference "CapApp-SPM" */ = {
\t\t\tisa = XCLocalSwiftPackageReference;
\t\t\trelativePath = "CapApp-SPM";
\t\t};
/* End XCLocalSwiftPackageReference section */

/* Begin XCSwiftPackageProductDependency section */
\t\tP00000000000000000000002 /* CapApp-SPM */ = {
\t\t\tisa = XCSwiftPackageProductDependency;
\t\t\tpackage = P00000000000000000000001 /* XCLocalSwiftPackageReference "CapApp-SPM" */;
\t\t\tproductName = "CapApp-SPM";
\t\t};
/* End XCSwiftPackageProductDependency section */
`
    : '';

  return `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {
\t};
\tobjectVersion = 56;
\tobjects = {

/* Begin PBXBuildFile section */
\t\tA00000000000000000000001 /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000001 /* AppDelegate.swift */; };
\t\tA00000000000000000000002 /* ViewController.swift in Sources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000002 /* ViewController.swift */; };
\t\tA00000000000000000000003 /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000004 /* Assets.xcassets */; };
\t\tA00000000000000000000004 /* capacitor.config.json in Resources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000007 /* capacitor.config.json */; };
\t\tA00000000000000000000005 /* public in Resources */ = {isa = PBXBuildFile; fileRef = B00000000000000000000008 /* public */; };${spmBuildFile}
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
\t\tB00000000000000000000001 /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
\t\tB00000000000000000000002 /* ViewController.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ViewController.swift; sourceTree = "<group>"; };
\t\tB00000000000000000000003 /* TypeNativeBridge.h */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.c.h; path = TypeNativeBridge.h; sourceTree = "<group>"; };
\t\tB00000000000000000000004 /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
\t\tB00000000000000000000005 /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
\t\tB00000000000000000000006 /* ${productName}.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${productName}.app; sourceTree = BUILT_PRODUCTS_DIR; };
\t\tB00000000000000000000007 /* capacitor.config.json */ = {isa = PBXFileReference; lastKnownFileType = text.json; path = capacitor.config.json; sourceTree = "<group>"; };
\t\tB00000000000000000000008 /* public */ = {isa = PBXFileReference; lastKnownFileType = folder; path = public; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
\t\tC00000000000000000000001 /* Frameworks */ = {
\t\t\tisa = PBXFrameworksBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (${spmFrameworkEntry}
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
\t\tD00000000000000000000001 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tD00000000000000000000002 /* Sources */,
\t\t\t\tB00000000000000000000004 /* Assets.xcassets */,
\t\t\t\tB00000000000000000000005 /* Info.plist */,
\t\t\t\tB00000000000000000000007 /* capacitor.config.json */,
\t\t\t\tB00000000000000000000008 /* public */,
\t\t\t\tD00000000000000000000003 /* Products */,
\t\t\t);
\t\t\tsourceTree = "<group>";
\t\t};
\t\tD00000000000000000000002 /* Sources */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tB00000000000000000000001 /* AppDelegate.swift */,
\t\t\t\tB00000000000000000000002 /* ViewController.swift */,
\t\t\t\tB00000000000000000000003 /* TypeNativeBridge.h */,
\t\t\t);
\t\t\tpath = Sources;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tD00000000000000000000003 /* Products */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tB00000000000000000000006 /* ${productName}.app */,
\t\t\t);
\t\t\tname = Products;
\t\t\tsourceTree = "<group>";
\t\t};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
\t\tE00000000000000000000001 /* ${productName} */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = F00000000000000000000002 /* Build configuration list for PBXNativeTarget "${productName}" */;
\t\t\tbuildPhases = (
\t\t\t\tC00000000000000000000004 /* Build Go Runtime */,
\t\t\t\tC00000000000000000000002 /* Sources */,
\t\t\t\tC00000000000000000000001 /* Frameworks */,
\t\t\t\tC00000000000000000000003 /* Resources */,
\t\t\t);
\t\t\tbuildRules = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = ${productName};${spmTargetDeps}
\t\t\tproductName = ${productName};
\t\t\tproductReference = B00000000000000000000006 /* ${productName}.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
\t\tE00000000000000000000002 /* Project object */ = {
\t\t\tisa = PBXProject;
\t\t\tattributes = {
\t\t\t\tBuildIndependentTargetsInParallel = 1;
\t\t\t\tLastSwiftUpdateCheck = 1500;
\t\t\t\tLastUpgradeCheck = 1500;
\t\t\t};
\t\t\tbuildConfigurationList = F00000000000000000000001 /* Build configuration list for PBXProject "${productName}" */;
\t\t\tcompatibilityVersion = "Xcode 14.0";
\t\t\tdevelopmentRegion = en;
\t\t\thasScannedForEncodings = 0;
\t\t\tknownRegions = (
\t\t\t\ten,
\t\t\t\tBase,
\t\t\t);
\t\t\tmainGroup = D00000000000000000000001;${spmProjectRefs}
\t\t\tproductRefGroup = D00000000000000000000003 /* Products */;
\t\t\tprojectDirPath = "";
\t\t\tprojectRoot = "";
\t\t\ttargets = (
\t\t\t\tE00000000000000000000001 /* ${productName} */,
\t\t\t);
\t\t};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
\t\tC00000000000000000000003 /* Resources */ = {
\t\t\tisa = PBXResourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\tA00000000000000000000003 /* Assets.xcassets in Resources */,
\t\t\t\tA00000000000000000000004 /* capacitor.config.json in Resources */,
\t\t\t\tA00000000000000000000005 /* public in Resources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXResourcesBuildPhase section */

/* Begin PBXShellScriptBuildPhase section */
\t\tC00000000000000000000004 /* Build Go Runtime */ = {
\t\t\tisa = PBXShellScriptBuildPhase;
\t\t\talwaysOutOfDate = 1;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t);
\t\t\tinputPaths = (
\t\t\t);
\t\t\tname = "Build Go Runtime";
\t\t\toutputPaths = (
\t\t\t\t"$(BUILT_PRODUCTS_DIR)/libtnapp.a",
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t\tshellPath = /bin/sh;
\t\t\tshellScript = "sh \\"$SRCROOT/GoRuntime/build-go.sh\\"\\n";
\t\t};
/* End PBXShellScriptBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
\t\tC00000000000000000000002 /* Sources */ = {
\t\t\tisa = PBXSourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\tA00000000000000000000001 /* AppDelegate.swift in Sources */,
\t\t\t\tA00000000000000000000002 /* ViewController.swift in Sources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
\t\tF10000000000000000000001 /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tENABLE_TESTABILITY = YES;
\t\t\t\tGCC_OPTIMIZATION_LEVEL = 0;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-Onone";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tF10000000000000000000002 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSWIFT_COMPILATION_MODE = wholemodule;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-O";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\tF20000000000000000000001 /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tCODE_SIGN_STYLE = ${signStyle};${teamLine}${signIdentityLine}${profileLine}
\t\t\t\tINFOPLIST_FILE = Info.plist;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tLIBRARY_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"$(BUILT_PRODUCTS_DIR)",
\t\t\t\t);
\t\t\t\tOTHER_LDFLAGS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"-ltnapp",
\t\t\t\t\t"-lresolv",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UIKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"WebKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UserNotifications",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UniformTypeIdentifiers",
\t\t\t\t\t"-framework",
\t\t\t\t\t"Security",
\t\t\t\t);
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${cfg.bundleId}";
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_OBJC_BRIDGING_HEADER = "Sources/TypeNativeBridge.h";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tTARGETED_DEVICE_FAMILY = ${devFam};
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tF20000000000000000000002 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tCODE_SIGN_STYLE = ${signStyle};${teamLine}${signIdentityLine}${profileLine}
\t\t\t\tINFOPLIST_FILE = Info.plist;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${cfg.deploymentTarget};
\t\t\t\tLIBRARY_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"$(BUILT_PRODUCTS_DIR)",
\t\t\t\t);
\t\t\t\tOTHER_LDFLAGS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"-ltnapp",
\t\t\t\t\t"-lresolv",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UIKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"WebKit",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UserNotifications",
\t\t\t\t\t"-framework",
\t\t\t\t\t"UniformTypeIdentifiers",
\t\t\t\t\t"-framework",
\t\t\t\t\t"Security",
\t\t\t\t);
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${cfg.bundleId}";
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_OBJC_BRIDGING_HEADER = "Sources/TypeNativeBridge.h";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tTARGETED_DEVICE_FAMILY = ${devFam};
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
\t\tF00000000000000000000001 /* Build configuration list for PBXProject "${productName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tF10000000000000000000001 /* Debug */,
\t\t\t\tF10000000000000000000002 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
\t\tF00000000000000000000002 /* Build configuration list for PBXNativeTarget "${productName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tF20000000000000000000001 /* Debug */,
\t\t\t\tF20000000000000000000002 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
/* End XCConfigurationList section */
${spmSections}\t};
\trootObject = E00000000000000000000002 /* Project object */;
}
`;
}

// Writes a Capacitor-hosted Xcode iOS project + self-contained GoRuntime/ module
// into projectDir, wiring @capacitor/ios and all discovered Capacitor/Cordova plugins
// via CapApp-SPM (default) or Podfile (when CocoaPods-only or Cordova plugins exist).
export function emitCapacitorIosProject(
  projectDir: string,
  cfg: IosConfig,
  goSourceDir: string,
  goFiles: string[],
  release: boolean,
  cap: CapacitorDiscoveryResult,
  staticProtocols: string[]
): { usedCocoaPods: boolean } {
  const productName = sanitizeProductName(cfg.appName);
  const xcodeprojDir = path.join(projectDir, `${productName}.xcodeproj`);
  const sourcesDir = path.join(projectDir, 'Sources');
  const assetsDir = path.join(projectDir, 'Assets.xcassets');
  const appIconDir = path.join(assetsDir, 'AppIcon.appiconset');
  const publicDir = path.join(projectDir, 'public');
  const goRuntimeDir = path.join(projectDir, 'GoRuntime');

  fs.mkdirSync(xcodeprojDir, { recursive: true });
  fs.mkdirSync(sourcesDir, { recursive: true });
  fs.mkdirSync(appIconDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.rmSync(goRuntimeDir, { recursive: true, force: true });
  fs.mkdirSync(goRuntimeDir, { recursive: true });

  const useCocoaPods = shouldUseCocoaPodsForIos(cfg, cap);
  const hasCordova = cap.cordovaPlugins.length > 0;

  // Merge statically extracted registerProtocol schemes + ios.json protocols
  const preRegisteredProtocols: string[] = [];
  for (const s of [...staticProtocols, ...cfg.protocols]) {
    const lower = s.toLowerCase();
    if (lower && !preRegisteredProtocols.includes(lower)) {
      preRegisteredProtocols.push(lower);
    }
  }

  // Collect packageClassList for Capacitor 6/7 fast iOS plugin registration
  const packageClassList: string[] = [];
  for (const p of cap.capacitorPlugins) {
    if (!p.ios) continue;
    for (const cls of p.ios.classList) {
      if (!packageClassList.includes(cls)) packageClassList.push(cls);
    }
  }

  const cordovaIos = emitCordovaIosSubproject(projectDir, cap.cordovaPlugins);
  emitCordovaPublicAssets(publicDir, cap.cordovaPlugins, 'ios', cap.capacitorIosDir);

  if (useCocoaPods) {
    fs.writeFileSync(
      path.join(projectDir, 'Podfile'),
      generateCapacitorPodfile(projectDir, productName, cfg, cap)
    );
  } else {
    const spmSourcesDir = path.join(projectDir, 'CapApp-SPM', 'Sources', 'CapApp-SPM');
    fs.mkdirSync(spmSourcesDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'CapApp-SPM', 'Package.swift'),
      generateCapAppSpmPackageSwift(projectDir, cfg, cap)
    );
    fs.writeFileSync(
      path.join(spmSourcesDir, 'CapApp-SPM.swift'),
      '// Umbrella target for TypeNative Capacitor SPM plugins.\n'
    );
  }

  // Xcode project, shared scheme, Info.plist, Assets, capacitor.config.json, public/, Swift sources
  fs.writeFileSync(
    path.join(xcodeprojDir, 'project.pbxproj'),
    registerExtraSwiftSources(
      generateCapacitorProjectPbxproj(cfg, productName, !useCocoaPods),
      extraSwiftSourceNames(cfg.extraSources, iosProjectPathVars(cfg))
    )
  );
  const schemesDir = path.join(xcodeprojDir, 'xcshareddata', 'xcschemes');
  fs.mkdirSync(schemesDir, { recursive: true });
  fs.writeFileSync(path.join(schemesDir, `${productName}.xcscheme`), generateXcscheme(productName));

  let infoPlist = generateInfoPlist(cfg);
  if (cordovaIos.extraPlistXml.length > 0) {
    infoPlist = infoPlist.replace('</dict>\n</plist>', cordovaIos.extraPlistXml.join('\n') + '\n</dict>\n</plist>');
  }
  fs.writeFileSync(path.join(projectDir, 'Info.plist'), infoPlist);
  fs.writeFileSync(path.join(assetsDir, 'Contents.json'), generateAssetsContentsJson());
  fs.writeFileSync(path.join(appIconDir, 'Contents.json'), generateAppIconContentsJson());
  fs.writeFileSync(
    path.join(projectDir, 'capacitor.config.json'),
    generateCapacitorConfigJson(cfg.bundleId, cfg.appName, packageClassList, cfg.capacitorConfig)
  );
  fs.writeFileSync(path.join(publicDir, 'index.html'), generateCapacitorBootHtml(cfg.appName, hasCordova));

  const iconDest = path.join(appIconDir, 'AppIcon.png');
  if (cfg.icon) {
    fs.copyFileSync(cfg.icon, iconDest);
  } else {
    fs.writeFileSync(iconDest, Buffer.from(DEFAULT_ICON_PNG_BASE64, 'base64'));
  }

  fs.writeFileSync(path.join(sourcesDir, 'TypeNativeBridge.h'), generateTypeNativeBridgeH());
  fs.writeFileSync(path.join(sourcesDir, 'AppDelegate.swift'), generateCapacitorAppDelegateSwift());
  fs.writeFileSync(
    path.join(sourcesDir, 'ViewController.swift'),
    generateCapacitorViewControllerSwift(preRegisteredProtocols, hasCordova)
  );

  // Copy generated Go sources, go.mod, go.sum, vendored modules, and embedded files into GoRuntime/
  for (const file of goFiles) {
    const src = path.join(goSourceDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(goRuntimeDir, file));
    }
  }
  for (const meta of ['go.mod', 'go.sum']) {
    const src = path.join(goSourceDir, meta);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(goRuntimeDir, meta));
    }
  }
  const tnvendorSrc = path.join(goSourceDir, 'tnvendor');
  const goModPath = path.join(goSourceDir, 'go.mod');
  const needsVendor = fs.existsSync(goModPath) && fs.readFileSync(goModPath, 'utf-8').includes('./tnvendor/');
  if (needsVendor && fs.existsSync(tnvendorSrc)) {
    copyDirRecursive(tnvendorSrc, path.join(goRuntimeDir, 'tnvendor'));
  }
  const embedManifest = path.join(goSourceDir, '.tnembed');
  if (fs.existsSync(embedManifest)) {
    const lines = fs.readFileSync(embedManifest, 'utf-8').split('\n');
    for (const rawLine of lines) {
      const rel = rawLine.trim();
      if (!rel) continue;
      const src = path.join(goSourceDir, rel);
      const dst = path.join(goRuntimeDir, rel);
      if (!fs.existsSync(src)) continue;
      const stat = fs.statSync(src);
      if (stat.isDirectory()) {
        copyDirRecursive(src, dst);
      } else {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
    }
  }

  // Write CGO iOS entrypoint + Xcode Run Script build script
  fs.writeFileSync(path.join(goRuntimeDir, 'ios_entry.go'), generateIosEntryGo());
  const buildScriptPath = path.join(goRuntimeDir, 'build-go.sh');
  fs.writeFileSync(buildScriptPath, generateBuildGoSh(cfg, release));
  try {
    fs.chmodSync(buildScriptPath, 0o755);
  } catch {
    // chmod may be a no-op on Windows
  }

  applyProjectCustomizations(projectDir, cfg, iosProjectPathVars(cfg));

  return { usedCocoaPods: useCocoaPods };
}
