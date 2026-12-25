import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const nodeRequire = createRequire(__filename);
const ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(ROOT, 'plugins', 'withMixWaveIOSAuraPlayer.js');
const NATIVE_DIR = path.join(ROOT, 'plugins', 'ios-aura-player');

const EXPECTED_FILES = [
  'MixWaveAuraPlayerAnimator.swift',
  'MixWaveAuraPlayerBridge.m',
  'MixWaveAuraPlayerModule.swift',
  'MixWaveAuraViewLookup.h',
  'MixWaveClassicPullAnimator.swift',
];

describe('iOS AuraPlayer Expo config plugin & native bridge', () => {
  it('registers the iOS AuraPlayer config plugin in app.json', () => {
    const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    expect(appJson.expo.plugins).toContain('./plugins/withMixWaveIOSAuraPlayer');
  });

  it('copies all Swift/ObjC files, updates Bridging Header, and wires pbxproj idempotently', async () => {
    const xcode = nodeRequire('xcode');
    const plugin = nodeRequire(PLUGIN_PATH);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mixwave-ios-aura-test-'));

    try {
      const iosDir = path.join(tmpRoot, 'ios');
      const appDir = path.join(iosDir, 'MixWave');
      const projDir = path.join(iosDir, 'MixWave.xcodeproj');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(projDir, { recursive: true });

      const bridgingPath = path.join(appDir, 'MixWave-Bridging-Header.h');
      fs.writeFileSync(bridgingPath, '// MixWave Bridging Header\n', 'utf8');
      fs.writeFileSync(path.join(appDir, 'AppDelegate.mm'), '// AppDelegate\n', 'utf8');

const MINIMAL_PBXPROJ = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {
/* Begin PBXBuildFile section */
/* End PBXBuildFile section */
/* Begin PBXFileReference section */
		13B07F961A680F5B00A75B9A /* MixWave.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = MixWave.app; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */
/* Begin PBXGroup section */
		83CBB9F61A601CBA00E9B192 = {
			isa = PBXGroup;
			children = (
				13B07F961A680F5B00A75B9A /* MixWave.app */,
			);
			indentWidth = 2;
			sourceTree = "<group>";
			tabWidth = 2;
		};
/* End PBXGroup section */
/* Begin PBXHeadersBuildPhase section */
		13B07F8D1A680F5B00A75B9A /* Headers */ = {
			isa = PBXHeadersBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXHeadersBuildPhase section */
/* Begin PBXNativeTarget section */
		13B07F861A680F5B00A75B9A /* MixWave */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "MixWave" */;
			buildPhases = (
				13B07F871A680F5B00A75B9A /* Sources */,
				13B07F8D1A680F5B00A75B9A /* Headers */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = MixWave;
			productName = MixWave;
			productReference = 13B07F961A680F5B00A75B9A /* MixWave.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */
/* Begin PBXProject section */
		83CBB9F71A601CBA00E9B192 /* Project object */ = {
			isa = PBXProject;
			buildConfigurationList = 83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "MixWave" */;
			compatibilityVersion = "Xcode 12.0";
			mainGroup = 83CBB9F61A601CBA00E9B192;
			targets = (
				13B07F861A680F5B00A75B9A /* MixWave */,
			);
		};
/* End PBXProject section */
/* Begin PBXSourcesBuildPhase section */
		13B07F871A680F5B00A75B9A /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */
/* Begin XCBuildConfiguration section */
		13B07F941A680F5B00A75B9A /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_NAME = MixWave;
			};
			name = Debug;
		};
		83CBBA201A601CBA00E9B192 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
			};
			name = Debug;
		};
/* End XCBuildConfiguration section */
/* Begin XCConfigurationList section */
		13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "MixWave" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				13B07F941A680F5B00A75B9A /* Debug */,
			);
		};
		83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "MixWave" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				83CBBA201A601CBA00E9B192 /* Debug */,
			);
		};
/* End XCConfigurationList section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;

      const pbxPath = path.join(projDir, 'project.pbxproj');
      fs.writeFileSync(pbxPath, MINIMAL_PBXPROJ, 'utf8');

      const proj = xcode.project(pbxPath);
      proj.parseSync();

      const outConfig = plugin({ name: 'MixWave', slug: 'mixwave', mods: {} });
      const modFn = outConfig.mods.ios.xcodeproj;
      expect(typeof modFn).toBe('function');

      const ctx = {
        modResults: proj,
        modRequest: {
          projectRoot: tmpRoot,
          platformProjectRoot: iosDir,
          projectName: 'MixWave',
        },
      };

      // Run twice to confirm idempotency
      await modFn(ctx);
      await modFn(ctx);

      const copied = fs.readdirSync(path.join(appDir, 'AuraPlayer')).sort();
      expect(copied).toEqual(EXPECTED_FILES);

      const bridging = fs.readFileSync(bridgingPath, 'utf8');
      expect(bridging).toContain('#import <React/RCTBridgeModule.h>');
      expect(bridging).toContain('#import <React/RCTEventEmitter.h>');
      expect(bridging).toContain('#import "AuraPlayer/MixWaveAuraViewLookup.h"');

      const writtenPbx = proj.writeSync();
      for (const fileName of EXPECTED_FILES) {
        expect(writtenPbx).toContain(fileName);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps Objective-C bridge selectors aligned with Swift @objc exports and valid delimiters', () => {
    const bridgeSrc = fs.readFileSync(path.join(NATIVE_DIR, 'MixWaveAuraPlayerBridge.m'), 'utf8');
    const moduleSrc = fs.readFileSync(path.join(NATIVE_DIR, 'MixWaveAuraPlayerModule.swift'), 'utf8');

    const selectors = [
      'configureAuraPlayerHost:',
      'setAuraPlayerExpanded:animated:',
      'configureClassicPlayerPull:modalBlocked:',
    ];
    for (const sel of selectors) {
      expect(moduleSrc).toContain(`@objc(${sel})`);
      expect(bridgeSrc).toContain(sel.split(':')[0]);
    }

    for (const fileName of EXPECTED_FILES) {
      const src = fs.readFileSync(path.join(NATIVE_DIR, fileName), 'utf8');
      let braces = 0;
      let parens = 0;
      for (const ch of src) {
        if (ch === '{') braces += 1;
        else if (ch === '}') braces -= 1;
        else if (ch === '(') parens += 1;
        else if (ch === ')') parens -= 1;
      }
      expect(braces, `${fileName} brace balance`).toBe(0);
      expect(parens, `${fileName} paren balance`).toBe(0);
    }

    const headerSrc = fs.readFileSync(path.join(NATIVE_DIR, 'MixWaveAuraViewLookup.h'), 'utf8');
    const auraSrc = fs.readFileSync(path.join(NATIVE_DIR, 'MixWaveAuraPlayerAnimator.swift'), 'utf8');
    const classicSrc = fs.readFileSync(path.join(NATIVE_DIR, 'MixWaveClassicPullAnimator.swift'), 'utf8');
    const miniPlayerSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'MiniPlayer.tsx'), 'utf8');
    const auraHostSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'AuraPlayerHost.tsx'), 'utf8');
    const playerContentSrc = fs.readFileSync(
      path.join(ROOT, 'src', 'components', 'PlayerScreenContent.tsx'),
      'utf8',
    );

    expect(headerSrc).toContain('MWReactIsTouchHandlerGesture');
    expect(headerSrc).toContain('MWCancelAndResetTouchHandlerGesture');
    expect(headerSrc).toContain('MWMarkViewMutated');
    expect(bridgeSrc).toContain('MWReactIsTouchHandlerGesture');
    expect(bridgeSrc).toContain('prepareForRecycle');
    expect(bridgeSrc).toContain('MWRestoreMutatedView');
    expect(auraSrc).toContain('hypot(translation.x, translation.y)');
    expect(classicSrc).toContain('hypot(translation.x, translation.y)');
    expect(auraSrc).toContain('MWReactIsTouchHandlerGesture');
    expect(classicSrc).toContain('MWReactIsTouchHandlerGesture');
    expect(auraSrc).toContain('MWCancelAndResetTouchHandlerGesture');
    expect(classicSrc).toContain('MWCancelAndResetTouchHandlerGesture');
    expect(classicSrc).toContain('scheduleDismissFailsafe');
    expect(auraSrc).toContain('surfaceMaskObservation');
    expect(auraSrc).toContain('surface.window != nil');
    expect(auraSrc).toContain('scheduleCoalescedLayoutSync');
    expect(auraSrc).toContain('nativeBlurContainer.layer.cornerCurve = .circular');
    expect(auraSrc).toContain('circularRoundedRectPath');
    expect(auraSrc).toContain('CGPath(roundedRect:');
    expect(auraSrc).not.toContain('UIBezierPath(roundedRect:');
    expect(auraSrc).toContain('classicBlurFraction');
    expect(auraSrc).toContain('UIViewPropertyAnimator');
    expect(auraSrc).toContain('didBecomeActiveNotification');
    expect(miniPlayerSrc).toContain('vinylRotator');
    expect(miniPlayerSrc).toContain('CapsuleVinylDisc');
    expect(miniPlayerSrc).toContain('parkVinylAtZero');
    expect(auraHostSrc).toContain('parkVinylAtZero');
    expect(miniPlayerSrc).toContain('auraHostedSurfaceIOS');
    expect(miniPlayerSrc).toContain("left: '-100%'");
    expect(miniPlayerSrc).toContain("left: '100%'");
    expect(auraHostSrc).toContain('iosAnchoredOnTabRef');
    expect(playerContentSrc).toContain("Platform.OS === 'android'");
  });
});
