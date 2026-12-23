#!/usr/bin/env node
/**
 * Fast local iOS unsigned IPA patcher (Windows / macOS / Linux).
 *
 * Re-bundles JS + static assets via Expo Metro, compiles JS to Hermes bytecode
 * (matching the native Hermes runtime in the base IPA), and performs a lossless
 * byte-level ZIP repacking that preserves all native binaries, App Extensions
 * (e.g. MixWaveLiveActivity.appex), frameworks, symlinks, and POSIX permissions.
 *
 * Usage:
 *   pnpm run ios:patch-ipa
 *   node scripts/patch-ios-ipa.mjs [--base dist/ios/MixWave-iOS-base.ipa] [--out dist/ios/MixWave-iOS-unsigned.ipa] [--refresh-base]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_BASE_IPA = path.join(ROOT, 'dist', 'ios', 'MixWave-iOS-base.ipa');
const DEFAULT_OUT_IPA = path.join(ROOT, 'dist', 'ios', 'MixWave-iOS-unsigned.ipa');
const HERMES_MAGIC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function parseZip(buf) {
  // Locate End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid IPA/ZIP: End of Central Directory not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported by this script');
  }

  const entries = [];
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory header at offset ${ptr}`);
    }
    const versionMadeBy = buf.readUInt16LE(ptr + 4);
    const versionNeeded = buf.readUInt16LE(ptr + 6);
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const modTime = buf.readUInt16LE(ptr + 12);
    const modDate = buf.readUInt16LE(ptr + 14);
    const crc = buf.readUInt32LE(ptr + 16);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const diskStart = buf.readUInt16LE(ptr + 34);
    const internalAttr = buf.readUInt16LE(ptr + 36);
    const externalAttr = buf.readUInt32LE(ptr + 38);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const nameBuf = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    const extraBuf = buf.subarray(ptr + 46 + nameLen, ptr + 46 + nameLen + extraLen);
    const commentBuf = buf.subarray(
      ptr + 46 + nameLen + extraLen,
      ptr + 46 + nameLen + extraLen + commentLen,
    );
    const name = nameBuf.toString('utf8');

    // Read local header lengths to slice raw local data without recompressing
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header for ${name} at offset ${localHeaderOffset}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    entries.push({
      name,
      nameBuf,
      extraBuf,
      commentBuf,
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      modTime,
      modDate,
      crc,
      compressedSize,
      uncompressedSize,
      diskStart,
      internalAttr,
      externalAttr,
      localExtraBuf: buf.subarray(
        localHeaderOffset + 30 + localNameLen,
        localHeaderOffset + 30 + localNameLen + localExtraLen,
      ),
      compressedData: buf.subarray(dataStart, dataEnd),
    });

    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function readEntryRawBytes(entry) {
  if (entry.method === 0) return entry.compressedData;
  if (entry.method === 8) return zlib.inflateRawSync(entry.compressedData);
  throw new Error(`Unsupported compression method ${entry.method} for ${entry.name}`);
}

function createNewEntry(zipPath, dataBuf, isDir = false) {
  const normalized = zipPath.replace(/\\/g, '/');
  const nameBuf = Buffer.from(normalized, 'utf8');
  const { dosTime, dosDate } = dosDateTime();
  const compressedData = isDir ? Buffer.alloc(0) : zlib.deflateRawSync(dataBuf, { level: 6 });
  const useStore = isDir || compressedData.length >= dataBuf.length;
  const finalData = useStore ? dataBuf : compressedData;

  return {
    name: normalized,
    nameBuf,
    extraBuf: Buffer.alloc(0),
    localExtraBuf: Buffer.alloc(0),
    commentBuf: Buffer.alloc(0),
    versionMadeBy: 0x0314, // Unix, ZIP 2.0
    versionNeeded: 20,
    flags: 0x0800, // UTF-8 filename
    method: useStore ? 0 : 8,
    modTime: dosTime,
    modDate: dosDate,
    crc: isDir ? 0 : crc32(dataBuf),
    compressedSize: finalData.length,
    uncompressedSize: isDir ? 0 : dataBuf.length,
    diskStart: 0,
    internalAttr: 0,
    // Preserve standard POSIX permissions: 0755 for dirs, 0644 for files
    externalAttr: ((isDir ? 0o040755 : 0o100644) << 16) >>> 0,
    compressedData: finalData,
  };
}

function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const e of entries) {
    // Strip data-descriptor bit (bit 3) since we always write exact sizes/CRC in local header
    const cleanFlags = e.flags & ~0x0008;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(e.versionNeeded, 4);
    lfh.writeUInt16LE(cleanFlags, 6);
    lfh.writeUInt16LE(e.method, 8);
    lfh.writeUInt16LE(e.modTime, 10);
    lfh.writeUInt16LE(e.modDate, 12);
    lfh.writeUInt32LE(e.crc >>> 0, 14);
    lfh.writeUInt32LE(e.compressedSize >>> 0, 18);
    lfh.writeUInt32LE(e.uncompressedSize >>> 0, 22);
    lfh.writeUInt16LE(e.nameBuf.length, 26);
    lfh.writeUInt16LE(e.localExtraBuf.length, 28);

    const localOffset = offset;
    localParts.push(lfh, e.nameBuf, e.localExtraBuf, e.compressedData);
    offset += lfh.length + e.nameBuf.length + e.localExtraBuf.length + e.compressedData.length;

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(e.versionMadeBy, 4);
    cdh.writeUInt16LE(e.versionNeeded, 6);
    cdh.writeUInt16LE(cleanFlags, 8);
    cdh.writeUInt16LE(e.method, 10);
    cdh.writeUInt16LE(e.modTime, 12);
    cdh.writeUInt16LE(e.modDate, 14);
    cdh.writeUInt32LE(e.crc >>> 0, 16);
    cdh.writeUInt32LE(e.compressedSize >>> 0, 20);
    cdh.writeUInt32LE(e.uncompressedSize >>> 0, 24);
    cdh.writeUInt16LE(e.nameBuf.length, 28);
    cdh.writeUInt16LE(e.extraBuf.length, 30);
    cdh.writeUInt16LE(e.commentBuf.length, 32);
    cdh.writeUInt16LE(e.diskStart, 34);
    cdh.writeUInt16LE(e.internalAttr, 36);
    cdh.writeUInt32LE(e.externalAttr >>> 0, 38);
    cdh.writeUInt32LE(localOffset >>> 0, 42);

    cdParts.push(cdh, e.nameBuf, e.extraBuf, e.commentBuf);
  }

  const cdOffset = offset;
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12);
  eocd.writeUInt32LE(cdOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function collectFilesRecursive(dir, baseDir = dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    if (item.isDirectory()) {
      collectFilesRecursive(full, baseDir, acc);
    } else if (item.isFile()) {
      acc.push({ full, rel });
    }
  }
  return acc;
}

function resolveHermescBinary() {
  const binDir = path.join(ROOT, 'node_modules', 'react-native', 'sdks', 'hermesc');
  if (process.platform === 'win32') {
    return path.join(binDir, 'win64-bin', 'hermesc.exe');
  }
  if (process.platform === 'darwin') {
    return path.join(binDir, 'osx-bin', 'hermesc');
  }
  return path.join(binDir, 'linux64-bin', 'hermesc');
}

function readAppVersionConfig() {
  const appJsonPath = path.join(ROOT, 'app.json');
  const parsed = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  const shortVersion = String(parsed?.expo?.version || '1.0.0').trim();
  const buildNumber = String(parsed?.expo?.ios?.buildNumber || '1').trim();
  return { shortVersion, buildNumber };
}

function resolvePythonBinary() {
  for (const bin of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function patchInfoPlistVersion(rawBuf, shortVersion, buildNumber, pythonBin) {
  const isBinary = rawBuf.subarray(0, 8).toString('latin1') === 'bplist00';
  if (!isBinary) {
    let xml = rawBuf.toString('utf8');
    xml = xml.replace(
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${shortVersion}$2`,
    );
    xml = xml.replace(
      /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${buildNumber}$2`,
    );
    return Buffer.from(xml, 'utf8');
  }
  if (!pythonBin) {
    throw new Error('Python 3 is required to patch binary Info.plist version fields');
  }
  const pyCode = [
    'import plistlib, sys',
    'data = plistlib.loads(sys.stdin.buffer.read())',
    'data["CFBundleShortVersionString"] = sys.argv[1]',
    'data["CFBundleVersion"] = sys.argv[2]',
    'sys.stdout.buffer.write(plistlib.dumps(data, fmt=plistlib.FMT_BINARY))',
  ].join('; ');
  return execFileSync(pythonBin, ['-c', pyCode, shortVersion, buildNumber], {
    input: rawBuf,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function patchExConstantsAppConfig(rawBuf, shortVersion, buildNumber) {
  const parsed = JSON.parse(rawBuf.toString('utf8'));
  parsed.version = shortVersion;
  if (parsed.ios && typeof parsed.ios === 'object') {
    parsed.ios.buildNumber = buildNumber;
  }
  return Buffer.from(JSON.stringify(parsed), 'utf8');
}

function readInfoPlistVersion(rawBuf, pythonBin) {
  if (!pythonBin) return null;
  const pyCode = [
    'import json, plistlib, sys',
    'data = plistlib.loads(sys.stdin.buffer.read())',
    'print(json.dumps({"v": data.get("CFBundleShortVersionString"), "b": data.get("CFBundleVersion")}))',
  ].join('; ');
  const out = execFileSync(pythonBin, ['-c', pyCode], {
    input: rawBuf,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
  return JSON.parse(out);
}

function parseArgs(argv) {
  let basePath = DEFAULT_BASE_IPA;
  let outPath = DEFAULT_OUT_IPA;
  let refreshBase = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base' && argv[i + 1]) {
      basePath = path.resolve(ROOT, argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(ROOT, argv[++i]);
    } else if (arg === '--refresh-base') {
      refreshBase = true;
    }
  }
  return { basePath, outPath, refreshBase };
}

function main() {
  const startedAt = Date.now();
  const { basePath, outPath, refreshBase } = parseArgs(process.argv.slice(2));

  // Ensure base IPA template exists
  if (refreshBase && fs.existsSync(outPath) && outPath !== basePath) {
    fs.mkdirSync(path.dirname(basePath), { recursive: true });
    fs.copyFileSync(outPath, basePath);
    console.log(`[ios:patch] Refreshed base template from ${path.relative(ROOT, outPath)}`);
  } else if (!fs.existsSync(basePath)) {
    if (fs.existsSync(outPath) && outPath !== basePath) {
      fs.mkdirSync(path.dirname(basePath), { recursive: true });
      fs.copyFileSync(outPath, basePath);
      console.log(`[ios:patch] Initialized base template: ${path.relative(ROOT, basePath)}`);
    } else {
      throw new Error(
        `Base IPA not found at ${basePath}. Download one from GitHub Actions first.`,
      );
    }
  }

  console.log(`[ios:patch] Reading base IPA: ${path.relative(ROOT, basePath)}`);
  const baseBuf = fs.readFileSync(basePath);
  const baseEntries = parseZip(baseBuf);

  // Detect app bundle prefix (e.g. Payload/MixWave.app/)
  const mainBundleEntry = baseEntries.find((e) =>
    /^Payload\/[^/]+\.app\/main\.jsbundle$/.test(e.name),
  );
  if (!mainBundleEntry) {
    throw new Error('Base IPA does not contain Payload/*.app/main.jsbundle');
  }
  const appPrefix = mainBundleEntry.name.slice(0, -'main.jsbundle'.length);
  const oldBundleHead = readEntryRawBytes(mainBundleEntry).subarray(0, 8);
  const useHermes = oldBundleHead.equals(HERMES_MAGIC);
  console.log(
    `[ios:patch] Detected app=${appPrefix}, base bundle=${useHermes ? 'Hermes HBC' : 'plain JS'}`,
  );

  // Build fresh iOS JS bundle + assets in a temp directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixwave-ios-patch-'));
  try {
    const rawJsPath = path.join(tmpDir, 'main.jsbundle.js');
    const assetsRoot = path.join(tmpDir, 'assets-root');
    fs.mkdirSync(assetsRoot, { recursive: true });

    const expoCli = path.join(ROOT, 'node_modules', 'expo', 'bin', 'cli');
    console.log('[ios:patch] Bundling iOS JS & assets via Metro...');
    execFileSync(
      process.execPath,
      [
        expoCli,
        'export:embed',
        '--platform',
        'ios',
        '--dev',
        'false',
        '--entry-file',
        path.join('node_modules', 'expo-router', 'entry.js'),
        '--bundle-output',
        rawJsPath,
        '--assets-dest',
        assetsRoot,
      ],
      { cwd: ROOT, stdio: 'inherit' },
    );

    let finalBundleBuf;
    if (useHermes) {
      const hermesc = resolveHermescBinary();
      if (!fs.existsSync(hermesc)) {
        throw new Error(`hermesc compiler not found at ${hermesc}`);
      }
      const hbcPath = path.join(tmpDir, 'main.jsbundle.hbc');
      console.log('[ios:patch] Compiling JS bundle to Hermes bytecode...');
      execFileSync(hermesc, ['-w', '-emit-binary', '-O', '-out', hbcPath, rawJsPath], {
        cwd: ROOT,
        stdio: 'inherit',
      });
      finalBundleBuf = fs.readFileSync(hbcPath);
      if (!finalBundleBuf.subarray(0, 8).equals(HERMES_MAGIC)) {
        throw new Error('Compiled Hermes bytecode header verification failed');
      }
    } else {
      finalBundleBuf = fs.readFileSync(rawJsPath);
    }

    // Collect newly exported assets under <assetsRoot>/assets/
    const exportedAssetsDir = path.join(assetsRoot, 'assets');
    const exportedAssets = collectFilesRecursive(exportedAssetsDir, assetsRoot);
    console.log(
      `[ios:patch] Repacking IPA (bundle ${(finalBundleBuf.length / 1024 / 1024).toFixed(2)} MB, ${exportedAssets.length} assets)...`,
    );

    const assetsPrefix = `${appPrefix}assets/`;
    const mainInfoPlistPath = `${appPrefix}Info.plist`;
    const exConstantsConfigPath = `${appPrefix}EXConstants.bundle/app.config`;
    const appexInfoPlistRe = new RegExp(
      `^${appPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}PlugIns/[^/]+\\.appex/Info\\.plist$`,
    );
    const { shortVersion, buildNumber } = readAppVersionConfig();
    const pythonBin = resolvePythonBinary();

    const nextEntries = [];
    let patchedPlists = 0;
    let patchedExConfig = false;
    for (const entry of baseEntries) {
      if (entry.name === mainBundleEntry.name) continue;
      if (entry.name.startsWith(assetsPrefix)) continue;
      if (entry.name === mainInfoPlistPath || appexInfoPlistRe.test(entry.name)) {
        const rawPlist = readEntryRawBytes(entry);
        const patchedPlist = patchInfoPlistVersion(rawPlist, shortVersion, buildNumber, pythonBin);
        nextEntries.push(createNewEntry(entry.name, patchedPlist, false));
        patchedPlists += 1;
        continue;
      }
      if (entry.name === exConstantsConfigPath) {
        const rawCfg = readEntryRawBytes(entry);
        const patchedCfg = patchExConstantsAppConfig(rawCfg, shortVersion, buildNumber);
        nextEntries.push(createNewEntry(entry.name, patchedCfg, false));
        patchedExConfig = true;
        continue;
      }
      nextEntries.push(entry);
    }

    // Add fresh main.jsbundle
    nextEntries.push(createNewEntry(mainBundleEntry.name, finalBundleBuf, false));

    // Add fresh assets/ files
    for (const asset of exportedAssets) {
      const zipPath = `${appPrefix}${asset.rel}`;
      nextEntries.push(createNewEntry(zipPath, fs.readFileSync(asset.full), false));
    }

    const outBuf = buildZip(nextEntries);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmpOut = `${outPath}.tmp`;
    fs.writeFileSync(tmpOut, outBuf);
    fs.renameSync(tmpOut, outPath);

    // Quick self-verification
    const verified = parseZip(fs.readFileSync(outPath));
    const hasMainBin = verified.some((e) => e.name === `${appPrefix}MixWave`);
    const hasAppex = verified.some((e) => e.name.includes('MixWaveLiveActivity.appex/'));
    const hasBundle = verified.some((e) => e.name === mainBundleEntry.name);
    const verifiedPlistEntry = verified.find((e) => e.name === mainInfoPlistPath);
    const verifiedVer = verifiedPlistEntry
      ? readInfoPlistVersion(readEntryRawBytes(verifiedPlistEntry), pythonBin)
      : null;
    if (!hasMainBin || !hasBundle) {
      throw new Error('Output IPA verification failed: missing main binary or main.jsbundle');
    }
    if (verifiedVer && (verifiedVer.v !== shortVersion || verifiedVer.b !== buildNumber)) {
      throw new Error(
        `Output IPA version mismatch: got ${verifiedVer.v} (${verifiedVer.b}), expected ${shortVersion} (${buildNumber})`,
      );
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[ios:patch] Done in ${elapsedSec}s -> ${path.relative(ROOT, outPath)} (${(outBuf.length / 1024 / 1024).toFixed(2)} MB, version=${shortVersion} (${buildNumber}), plists=${patchedPlists}, exConfig=${patchedExConfig ? 'OK' : 'none'}, entries=${verified.length}, appex=${hasAppex ? 'OK' : 'none'})`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
