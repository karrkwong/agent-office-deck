#!/usr/bin/env node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const PLUGIN_FOLDER_NAME = 'com.local.agentoffice.ulanziPlugin';
const SRC_PLUGIN = path.join(PROJECT_ROOT, 'ulanzi-plugin', PLUGIN_FOLDER_NAME);
const ULANZI_PLUGINS_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Ulanzi',
  'UlanziDeck',
  'Plugins'
);
const DEST_PLUGIN = path.join(ULANZI_PLUGINS_DIR, PLUGIN_FOLDER_NAME);
const GEMINI_NODE_MODULES = path.join(
  ULANZI_PLUGINS_DIR,
  'com.local.geminiusage.ulanziPlugin',
  'node_modules'
);

const BUNDLE_DIRS = ['core', 'renderer', 'web', 'config'];

function copyRecursive(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function findWsPackageDir() {
  const candidates = [
    path.join(SRC_PLUGIN, 'node_modules', 'ws'),
    path.join(PROJECT_ROOT, 'node_modules', 'ws'),
    path.join(GEMINI_NODE_MODULES, 'ws'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }
  return null;
}

function main() {
  if (!fs.existsSync(path.join(SRC_PLUGIN, 'manifest.json'))) {
    throw new Error(`Missing source plugin manifest at ${SRC_PLUGIN}`);
  }

  for (const dir of BUNDLE_DIRS) {
    const srcDir = path.join(PROJECT_ROOT, dir);
    if (!fs.existsSync(srcDir)) {
      throw new Error(`Missing required bundle directory: ${srcDir}`);
    }
  }

  const wsSrc = findWsPackageDir();
  if (!wsSrc) {
    throw new Error(
      'Could not locate "ws" package in project node_modules or geminiusage plugin node_modules.'
    );
  }

  fs.mkdirSync(ULANZI_PLUGINS_DIR, { recursive: true });
  const stagingDir = path.join(ULANZI_PLUGINS_DIR, `.staging-${PLUGIN_FOLDER_NAME}-${process.pid}`);
  fs.rmSync(stagingDir, { recursive: true, force: true });

  try {
    copyRecursive(SRC_PLUGIN, stagingDir);

    const bundleDest = path.join(stagingDir, 'bundle');
    fs.mkdirSync(bundleDest, { recursive: true });
    for (const dir of BUNDLE_DIRS) {
      copyRecursive(path.join(PROJECT_ROOT, dir), path.join(bundleDest, dir));
    }

    const artTilesSrc = path.join(PROJECT_ROOT, 'assets', 'art', 'tiles');
    if (fs.existsSync(artTilesSrc)) {
      const artTilesDest = path.join(bundleDest, 'assets', 'art', 'tiles');
      fs.mkdirSync(path.dirname(artTilesDest), { recursive: true });
      copyRecursive(artTilesSrc, artTilesDest);
    }

    const wsDest = path.join(stagingDir, 'node_modules', 'ws');
    fs.mkdirSync(path.dirname(wsDest), { recursive: true });
    copyRecursive(wsSrc, wsDest);

    fs.rmSync(DEST_PLUGIN, { recursive: true, force: true });
    fs.renameSync(stagingDir, DEST_PLUGIN);
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  console.log(`Installed plugin -> ${DEST_PLUGIN}`);
  console.log(`Bundled modules -> ${BUNDLE_DIRS.join(', ')}`);
  console.log(`ws source -> ${wsSrc}`);
}

main();
