const fs = require('fs');
const path = require('path');
const { withXcodeProject, IOSConfig } = require('@expo/config-plugins');

const SOURCE_ROOT = path.join(__dirname, 'ios-aura-player');
const GROUP_NAME = 'AuraPlayer';

const HEADER_FILES = ['MixWaveAuraViewLookup.h'];
const SOURCE_FILES = [
  'MixWaveAuraPlayerBridge.m',
  'MixWaveAuraPlayerModule.swift',
  'MixWaveAuraPlayerAnimator.swift',
  'MixWaveClassicPullAnimator.swift',
];

function copyFileSync(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function ensureGroup(xcodeProject, name, groupPath) {
  const existing = xcodeProject.pbxGroupByName(name);
  if (existing) {
    const groups = xcodeProject.hash.project.objects.PBXGroup;
    for (const key of Object.keys(groups)) {
      if (groups[key] === existing) return key;
    }
  }
  const created = xcodeProject.addPbxGroup([], name, groupPath);
  const mainGroupKey = xcodeProject.getFirstProject().firstProject.mainGroup;
  xcodeProject.addToPbxGroup(created.uuid, mainGroupKey);
  return created.uuid;
}

function addSourceFileToTarget(xcodeProject, fileName, groupKey, targetUuid) {
  if (xcodeProject.hasFile(fileName)) return;
  xcodeProject.addSourceFile(fileName, { target: targetUuid }, groupKey);
}

function addHeaderFileToGroup(xcodeProject, fileName, groupKey, targetUuid) {
  if (xcodeProject.hasFile(fileName)) return;
  xcodeProject.addHeaderFile(fileName, { target: targetUuid }, groupKey);
}

const withMixWaveIOSAuraPlayer = (config) => {
  return withXcodeProject(config, (cfg) => {
    const xcodeProject = cfg.modResults;
    const projectRoot = cfg.modRequest.projectRoot;
    const platformRoot = cfg.modRequest.platformProjectRoot;
    const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    const mainTarget = xcodeProject.getFirstTarget();
    const mainTargetUuid = mainTarget.uuid;

    const destDir = path.join(platformRoot, projectName, GROUP_NAME);
    for (const fileName of [...HEADER_FILES, ...SOURCE_FILES]) {
      copyFileSync(path.join(SOURCE_ROOT, fileName), path.join(destDir, fileName));
    }

    // Ensure Bridging Header exposes React & MixWaveAuraViewLookup to Swift
    const bridgingHeaderPath = path.join(
      platformRoot,
      projectName,
      `${projectName}-Bridging-Header.h`,
    );
    if (fs.existsSync(bridgingHeaderPath)) {
      let header = fs.readFileSync(bridgingHeaderPath, 'utf8');
      const requiredImports = [
        '#import <React/RCTBridgeModule.h>',
        '#import <React/RCTEventEmitter.h>',
        `#import "${GROUP_NAME}/MixWaveAuraViewLookup.h"`,
      ];
      for (const line of requiredImports) {
        if (!header.includes(line)) {
          header += `\n${line}\n`;
        }
      }
      fs.writeFileSync(bridgingHeaderPath, header, 'utf8');
    }

    const groupKey = ensureGroup(xcodeProject, GROUP_NAME, `${projectName}/${GROUP_NAME}`);
    for (const headerFile of HEADER_FILES) {
      addHeaderFileToGroup(xcodeProject, headerFile, groupKey, mainTargetUuid);
    }
    for (const sourceFile of SOURCE_FILES) {
      addSourceFileToTarget(xcodeProject, sourceFile, groupKey, mainTargetUuid);
    }

    return cfg;
  });
};

module.exports = withMixWaveIOSAuraPlayer;
