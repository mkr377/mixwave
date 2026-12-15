const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const rootEscaped = __dirname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ignoredRootDirs = new RegExp(`^${rootEscaped}[/\\\\](dist|dist-web|desktop)[/\\\\].*`);

const existingBlockList = config.resolver.blockList;
if (Array.isArray(existingBlockList)) {
  config.resolver.blockList = [...existingBlockList, ignoredRootDirs];
} else if (existingBlockList) {
  config.resolver.blockList = [existingBlockList, ignoredRootDirs];
} else {
  config.resolver.blockList = [ignoredRootDirs];
}

module.exports = config;
