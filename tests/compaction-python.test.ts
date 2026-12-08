import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { PythonRuntime } from "../src/python-runtime.ts";

test("read_json : Unicode séparé entre pages, budget strict et pagination incohérente refusée", { timeout: 10000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    // Simulated source pages only in tests; no provider and no simulated production mode.
    const result = await runtime.execute(`
import sys, json
sys.path.insert(0, ${JSON.stringify(resolve("python"))})
from harness_compaction import Compaction
source = dict(id='test:1', digest='a'*64)
prefix = '{"text":"'
payload = dict(text='x'*(8191-len(prefix))+'🧭café'+'y'*9000)
raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
encoded = raw.encode('utf-16-le')
assert encoded[8191*2:8192*2] == '🧭'.encode('utf-16-le')[:2]
class Pages(Compaction):
    def __init__(self, mode='ok'):
        self.mode, self.calls = mode, 0
    async def read(self, ref, offset=0, limit=4096):
        self.calls += 1
        total = len(encoded)//2
        end = min(total, offset+limit)
        page = dict(ref=ref, offset=offset, text=encoded[offset*2:end*2].decode('utf-16-le','surrogatepass'), totalChars=total, next=end if end<total else None, truncated=end<total)
        if self.mode == 'ref': page['ref'] = dict(id=ref['id'],digest='b'*64)
        if self.mode == 'offset': page['offset'] += 1
        if self.mode == 'size' and self.calls>1: page['totalChars'] += 1
        if self.mode == 'next': page['next'] = None
        if self.mode == 'truncated': page['truncated'] = False
        if self.mode == 'empty': page.update(text='',next=offset)
        return page
m = Pages()
assert await m.read_json(source) == payload
assert m.calls == 3
for mode in ['ref','offset','size','next','truncated','empty']:
    try: await Pages(mode).read_json(source)
    except ValueError: pass
    else: raise AssertionError('Accepted malformed page: '+mode)
m = Pages()
try: await m.read_json(source,max_chars=100)
except ValueError: pass
else: raise AssertionError('Oversized source accepted')
assert m.calls == 1
for ref,limit in [(source,True),(source,1048577),(source,0),(source['id'],100),(dict(id='x',digest='short'),100)]:
    m = Pages()
    try: await m.read_json(ref,max_chars=limit)
    except ValueError: pass
    else: raise AssertionError('Invalid recovery input accepted')
    assert m.calls == 0
print('UNICODE_AND_BOUNDS_OK')
`);
    assert.equal(result.status, "ok", JSON.stringify(result));
    assert.match(result.stdout, /UNICODE_AND_BOUNDS_OK/);
  } finally { await runtime.close(); }
});
