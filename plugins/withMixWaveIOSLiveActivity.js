const fs = require('fs');
const path = require('path');
const {
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
  IOSConfig,
} = require('@expo/config-plugins');

const APP_GROUP_ID = 'group.com.mixwave.app';
const WIDGET_TARGET_NAME = 'MixWaveLiveActivity';
const WIDGET_BUNDLE_SUFFIX = '.MixWaveLiveActivity';
const SOURCE_ROOT = path.join(__dirname, 'ios-live-activity');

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

function addSourceFileToTarget(xcodeProject, filePath, groupKey, targetUuid) {
  const alreadyPresent = xcodeProject.hasFile(filePath);
  if (alreadyPresent) return;
  xcodeProject.addSourceFile(filePath, { target: targetUuid }, groupKey);
}

const withMixWaveIOSLiveActivity = (config) => {
  const bundleId = config.ios?.bundleIdentifier || 'com.mixwave.app';
  const widgetBundleId = `${bundleId}${WIDGET_BUNDLE_SUFFIX}`;
  const marketingVersion = config.version || '1.0.0';
  const buildNumber = config.ios?.buildNumber || '1';

  // 1. Info.plist: Live Activities + Background Audio + ATS HTTP media support
  config = withInfoPlist(config, (cfg) => {
    const plist = cfg.modResults;
    const bgModes = Array.isArray(plist.UIBackgroundModes)
      ? [...plist.UIBackgroundModes]
      : [];
    if (!bgModes.includes('audio')) {
      bgModes.push('audio');
    }
    plist.UIBackgroundModes = bgModes;
    plist.NSSupportsLiveActivities = true;
    plist.NSSupportsLiveActivitiesFrequentUpdates = true;
    plist.NSAppTransportSecurity = {
      ...(plist.NSAppTransportSecurity || {}),
      NSAllowsArbitraryLoads: true,
    };
    return cfg;
  });

  // 2. Main App Entitlements: App Group for sharing cover thumbnails with Dynamic Island widget
  config = withEntitlementsPlist(config, (cfg) => {
    const groups = Array.isArray(cfg.modResults['com.apple.security.application-groups'])
      ? [...cfg.modResults['com.apple.security.application-groups']]
      : [];
    if (!groups.includes(APP_GROUP_ID)) {
      groups.push(APP_GROUP_ID);
    }
    cfg.modResults['com.apple.security.application-groups'] = groups;
    return cfg;
  });

  // 3. Xcode project: add native NowPlaying/LiveActivity module to main app & create Widget Extension target
  config = withXcodeProject(config, (cfg) => {
    const xcodeProject = cfg.modResults;
    const projectRoot = cfg.modRequest.projectRoot;
    const platformRoot = cfg.modRequest.platformProjectRoot;
    const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    const mainTarget = xcodeProject.getFirstTarget();
    const mainTargetUuid = mainTarget.uuid;

    // 3a. Copy main-app native module files into ios/<AppName>/LiveActivity/
    const appLiveDir = path.join(platformRoot, projectName, 'LiveActivity');
    const sharedAttrSrc = path.join(SOURCE_ROOT, 'shared', 'MixWaveActivityAttributes.swift');
    const nativeModuleSrc = path.join(SOURCE_ROOT, 'native', 'MixWaveLiveActivityModule.swift');
    const nativeBridgeSrc = path.join(SOURCE_ROOT, 'native', 'MixWaveLiveActivityBridge.m');

    copyFileSync(sharedAttrSrc, path.join(appLiveDir, 'MixWaveActivityAttributes.swift'));
    copyFileSync(nativeModuleSrc, path.join(appLiveDir, 'MixWaveLiveActivityModule.swift'));
    copyFileSync(nativeBridgeSrc, path.join(appLiveDir, 'MixWaveLiveActivityBridge.m'));

    // Ensure Bridging Header imports React RCTBridgeModule/RCTEventEmitter for static Pod builds
    const bridgingHeaderPath = path.join(
      platformRoot,
      projectName,
      `${projectName}-Bridging-Header.h`,
    );
    if (fs.existsSync(bridgingHeaderPath)) {
      let header = fs.readFileSync(bridgingHeaderPath, 'utf8');
      if (!header.includes('RCTBridgeModule.h')) {
        header += '\n#import <React/RCTBridgeModule.h>\n';
      }
      if (!header.includes('RCTEventEmitter.h')) {
        header += '#import <React/RCTEventEmitter.h>\n';
      }
      fs.writeFileSync(bridgingHeaderPath, header, 'utf8');
    }

    const appGroupKey = ensureGroup(xcodeProject, 'LiveActivity', `${projectName}/LiveActivity`);
    addSourceFileToTarget(
      xcodeProject,
      `${projectName}/LiveActivity/MixWaveActivityAttributes.swift`,
      appGroupKey,
      mainTargetUuid,
    );
    addSourceFileToTarget(
      xcodeProject,
      `${projectName}/LiveActivity/MixWaveLiveActivityModule.swift`,
      appGroupKey,
      mainTargetUuid,
    );
    addSourceFileToTarget(
      xcodeProject,
      `${projectName}/LiveActivity/MixWaveLiveActivityBridge.m`,
      appGroupKey,
      mainTargetUuid,
    );

    // 3b. Copy Widget Extension files into ios/MixWaveLiveActivity/
    const widgetDir = path.join(platformRoot, WIDGET_TARGET_NAME);
    copyFileSync(sharedAttrSrc, path.join(widgetDir, 'MixWaveActivityAttributes.swift'));
    copyFileSync(
      path.join(SOURCE_ROOT, 'widget', 'MixWaveLiveActivityWidget.swift'),
      path.join(widgetDir, 'MixWaveLiveActivityWidget.swift'),
    );
    copyFileSync(
      path.join(SOURCE_ROOT, 'widget', 'MixWaveLiveActivityBundle.swift'),
      path.join(widgetDir, 'MixWaveLiveActivityBundle.swift'),
    );
    copyFileSync(
      path.join(SOURCE_ROOT, 'widget', 'Info.plist'),
      path.join(widgetDir, 'Info.plist'),
    );
    copyFileSync(
      path.join(SOURCE_ROOT, 'widget', 'MixWaveLiveActivity.entitlements'),
      path.join(widgetDir, 'MixWaveLiveActivity.entitlements'),
    );

    // 3c. Create Widget Extension target if not already present
    const objects = xcodeProject.hash.project.objects;
    objects.PBXCopyFilesBuildPhase = objects.PBXCopyFilesBuildPhase || {};
    objects.PBXTargetDependency = objects.PBXTargetDependency || {};
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};

    let widgetTarget = xcodeProject.pbxTargetByName(WIDGET_TARGET_NAME);
    let widgetTargetUuid;
    if (!widgetTarget) {
      const added = xcodeProject.addTarget(
        WIDGET_TARGET_NAME,
        'app_extension',
        WIDGET_TARGET_NAME,
        widgetBundleId,
      );
      widgetTarget = added.pbxNativeTarget;
      widgetTargetUuid = added.uuid;

      xcodeProject.addBuildPhase(
        [
          `${WIDGET_TARGET_NAME}/MixWaveActivityAttributes.swift`,
          `${WIDGET_TARGET_NAME}/MixWaveLiveActivityWidget.swift`,
          `${WIDGET_TARGET_NAME}/MixWaveLiveActivityBundle.swift`,
        ],
        'PBXSourcesBuildPhase',
        'Sources',
        widgetTargetUuid,
      );
      xcodeProject.addBuildPhase(
        [],
        'PBXResourcesBuildPhase',
        'Resources',
        widgetTargetUuid,
      );
      xcodeProject.addBuildPhase(
        ['WidgetKit.framework', 'SwiftUI.framework', 'ActivityKit.framework'],
        'PBXFrameworksBuildPhase',
        'Frameworks',
        widgetTargetUuid,
      );

      const widgetGroup = xcodeProject.addPbxGroup(
        [
          'MixWaveActivityAttributes.swift',
          'MixWaveLiveActivityWidget.swift',
          'MixWaveLiveActivityBundle.swift',
          'Info.plist',
          'MixWaveLiveActivity.entitlements',
        ],
        WIDGET_TARGET_NAME,
        WIDGET_TARGET_NAME,
      );
      const mainGroupKey = xcodeProject.getFirstProject().firstProject.mainGroup;
      xcodeProject.addToPbxGroup(widgetGroup.uuid, mainGroupKey);
    }

    // 3d. Configure build settings for the Widget Extension target
    const configurations = xcodeProject.pbxXCBuildConfigurationSection();
    const targetConfigListId = widgetTarget.buildConfigurationList;
    const configLists = xcodeProject.pbxXCConfigurationList();
    const targetConfigList = configLists[targetConfigListId];
    if (targetConfigList && Array.isArray(targetConfigList.buildConfigurations)) {
      for (const ref of targetConfigList.buildConfigurations) {
        const cfgObj = configurations[ref.value];
        if (!cfgObj || !cfgObj.buildSettings) continue;
        Object.assign(cfgObj.buildSettings, {
          APPLICATION_EXTENSION_API_ONLY: 'YES',
          CLANG_ENABLE_MODULES: 'YES',
          CODE_SIGN_ENTITLEMENTS: `"${WIDGET_TARGET_NAME}/MixWaveLiveActivity.entitlements"`,
          CODE_SIGN_STYLE: 'Automatic',
          CURRENT_PROJECT_VERSION: `"${buildNumber}"`,
          GENERATE_INFOPLIST_FILE: 'NO',
          INFOPLIST_FILE: `"${WIDGET_TARGET_NAME}/Info.plist"`,
          IPHONEOS_DEPLOYMENT_TARGET: '16.2',
          LD_RUNPATH_SEARCH_PATHS:
            '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
          MARKETING_VERSION: `"${marketingVersion}"`,
          PRODUCT_BUNDLE_IDENTIFIER: `"${widgetBundleId}"`,
          PRODUCT_NAME: '"$(TARGET_NAME)"',
          SKIP_INSTALL: 'YES',
          SWIFT_EMIT_LOC_STRINGS: 'YES',
          SWIFT_VERSION: '5.0',
          TARGETED_DEVICE_FAMILY: '"1,2"',
        });
      }
    }

    // 3e. Ensure main target has Swift enabled and MediaPlayer/ActivityKit support
    const mainNativeTarget = mainTarget.firstTarget || mainTarget.target;
    const mainConfigList = mainNativeTarget
      ? configLists[mainNativeTarget.buildConfigurationList]
      : null;
    if (mainConfigList && Array.isArray(mainConfigList.buildConfigurations)) {
      for (const ref of mainConfigList.buildConfigurations) {
        const cfgObj = configurations[ref.value];
        if (!cfgObj || !cfgObj.buildSettings) continue;
        if (!cfgObj.buildSettings.SWIFT_VERSION) {
          cfgObj.buildSettings.SWIFT_VERSION = '5.0';
        }
        if (!cfgObj.buildSettings.IPHONEOS_DEPLOYMENT_TARGET) {
          cfgObj.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = '15.1';
        }
      }
    }

    return cfg;
  });

  return config;
};

module.exports = withMixWaveIOSLiveActivity;
