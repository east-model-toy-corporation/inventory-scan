const {defineConfig,devices} = require('@playwright/test');

module.exports = defineConfig({
  testDir:'./tests',
  testMatch:'*.spec.js',
  timeout:40000,
  use:{acceptDownloads:true,trace:'retain-on-failure'},
  projects:[
    {name:'chromium',testIgnore:['camera.spec.js','camera-portrait.spec.js','camera-idle.spec.js','code128-camera.spec.js','code128-dark-label.spec.js','code128-faint-camera.spec.js','resolution-setting.spec.js','compact.spec.js','screens.spec.js'],use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'
    ]}}},
    {name:'webkit',testIgnore:['camera.spec.js','camera-portrait.spec.js','camera-idle.spec.js','code128-camera.spec.js','code128-dark-label.spec.js','code128-faint-camera.spec.js','resolution-setting.spec.js','compact.spec.js'],use:{...devices['iPhone 14']}},
    {name:'chromium-camera',testMatch:['camera.spec.js','compact.spec.js','resolution-setting.spec.js','layout-stability.spec.js'],use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/ean13.y4m`
    ]}}},
    {name:'chromium-camera-code128',testMatch:'code128-camera.spec.js',use:{...devices['iPhone 14'],
      defaultBrowserType:'chromium',launchOptions:{args:[
        '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
        `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/code128.y4m`
      ]}}},
    {name:'chromium-camera-portrait',testMatch:'camera-portrait.spec.js',use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/ean13-portrait.y4m`
    ]}}},
    {name:'chromium-camera-code128-dark',testMatch:'code128-dark-label.spec.js',use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/code128-dark-label-portrait.y4m`
    ]}}},
    {name:'chromium-camera-code128-faint',testMatch:'code128-faint-camera.spec.js',use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/code128-faint-camera.y4m`
    ]}}},
    {name:'chromium-camera-idle',testMatch:'camera-idle.spec.js',use:{...devices['Pixel 7'],launchOptions:{args:[
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${__dirname}/tests/fixtures/blank.y4m`
    ]}}}
  ]
});
