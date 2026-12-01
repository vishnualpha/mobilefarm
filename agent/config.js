const os = require('os');
const path = require('path');

const env = process.env;
const root = path.join(__dirname, '..');

module.exports = {
  // Hub to dial out to. In single-machine mode (npm start) this is the local hub.
  hubUrl: (env.HUB_URL || `http://127.0.0.1:${env.PORT || 7100}`).replace(/\/$/, ''),
  agentToken: env.AGENT_TOKEN || 'dev-agent-token',
  name: env.AGENT_NAME || os.hostname(),
  pollMs: Number(env.POLL_MS || 3000),

  ios: {
    enabled: env.IOS !== '0',
    bin: env.IOS_BIN || 'ios',
    portBase: Number(env.PORT_BASE || 20000),
    wda: {
      bundleId: env.WDA_BUNDLE_ID || 'com.facebook.WebDriverAgentRunner.xctrunner',
      testRunnerBundleId: env.WDA_TESTRUNNER_BUNDLE_ID || env.WDA_BUNDLE_ID || 'com.facebook.WebDriverAgentRunner.xctrunner',
      xctestConfig: env.WDA_XCTEST_CONFIG || 'WebDriverAgentRunner.xctest',
      devicePort: 8100,
      mjpegDevicePort: 9100,
      startTimeoutMs: Number(env.WDA_START_TIMEOUT_MS || 90000),
      mjpegFps: Number(env.MJPEG_FPS || 30),
      mjpegQuality: Number(env.MJPEG_QUALITY || 60),
      mjpegScale: Number(env.MJPEG_SCALE || 50),
    },
    skipTunnelCheck: !!env.SKIP_TUNNEL_CHECK,
    screenHelper: env.SCREEN_HELPER || path.join(root, 'bin', 'ios-screen'),
  },

  android: {
    enabled: env.ANDROID !== '0',
    adb: env.ADB_BIN || 'adb',
    scrcpyServer: env.SCRCPY_SERVER || path.join(root, 'vendor', 'scrcpy-server'),
    scrcpyVersion: env.SCRCPY_VERSION || '3.3.4',
    portBase: Number(env.ANDROID_PORT_BASE || 27100),
  },

  // Appium for automated tests (optional): npm i -g appium && appium driver install uiautomator2 xcuitest
  appium: {
    enabled: env.APPIUM !== '0',
    bin: env.APPIUM_BIN || 'appium',
    url: env.APPIUM_URL || '', // use an Appium server you run yourself
    port: Number(env.APPIUM_PORT || 47230),
  },

  // Live video for both platforms
  video: {
    enabled: env.SCREEN_VIDEO !== '0',
    maxSide: Number(env.SCREEN_MAX || 1280),
    bitrate: Number(env.SCREEN_BITRATE || 6000000),
    fps: Number(env.SCREEN_FPS || 60),
  },
};
