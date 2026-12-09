const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

test('v25 service worker precaches every shell asset from the entry page',async () => {
  const read = file => readFileSync(join(__dirname,'..',file),'utf8');
  const events = {};
  let cachedFiles;
  runInNewContext(read('sw.js'),{
    URL,
    self:{registration:{scope:'https://example.test/'},addEventListener:(name,handler) => {
      events[name] = handler;
    },skipWaiting:() => {}},
    caches:{open:async key => {
      assert.equal(key,'inventory-shell-v25');
      return {addAll:files => { cachedFiles = Array.from(files); }};
    }}
  });
  let installed;
  events.install({waitUntil:promise => { installed = promise; }});
  await installed;
  const entryAssets = Array.from(read('index.html').matchAll(/<(?:script|link)\b[^>]*(?:src|href)="(\.\/[^"]+)"/g),
    match => match[1]);
  assert.deepEqual(cachedFiles.sort(),['./','./index.html',...entryAssets].sort());
});
