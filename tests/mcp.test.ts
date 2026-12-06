import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LocalMcp } from '../electron/mcp';
import { DocumentStore } from '../electron/store';

test('real MCP client reads/edits the shared store, rejects stale edits and unauthorized access', async () => {
  const store = new DocumentStore();
  const port = 48000 + process.pid % 1000;
  const token = 'test-token-only';
  const server = new LocalMcp(store, token, async () => Buffer.from('test-preview'), () => {}, port);
  const status = await server.start(); assert.equal(status.running, true, status.error ?? '');
  const url = new URL(status.url);
  const client = new Client({ name: 'laymori-integration-test', version: '1.0.0' });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: 'https://example.com' }, body: '{}' })).status, 403);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    assert.equal(client.getServerVersion()?.name, 'laymori-local');
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map(t => t.name).sort(), ['apply_changes', 'get_document', 'get_node_defaults', 'get_selection', 'get_status', 'render_preview', 'set_selection', 'undo']);
    const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const docResult = await call('get_document');
    const document = JSON.parse((docResult.content as { text: string }[])[0].text);
    assert.equal(document.name, store.snapshot().document.name);
    assert.ok(document.nodes.every((n: Record<string, unknown>) => !('imageData' in n)));
    const changed = await call('apply_changes', { expectedRevision: 0, label: 'MCP edit', operations: [{ op: 'update', id: 'start-button', patch: { fill: '#0055FF' } }] });
    assert.ok(!changed.isError);
    assert.equal(store.snapshot().document.nodes.find(n => n.id === 'start-button')?.fill, '#0055FF');
    const stale = await call('apply_changes', { expectedRevision: 0, label: 'stale edit', operations: [{ op: 'delete', id: 'start-button' }] });
    assert.equal(stale.isError, true);
    const defaults = await call('get_node_defaults', { type: 'rectangle' });
    assert.equal(JSON.parse((defaults.content as { text: string }[])[0].text).type, 'rectangle');
    await call('set_selection', { ids: ['start-button'] });
    assert.deepEqual(store.snapshot().selection, ['start-button']);
    const image = await call('render_preview'); assert.equal((image.content as { type: string }[])[0].type, 'image');
    await call('undo', { expectedRevision: 1 });
    assert.equal(store.snapshot().document.nodes.find(n => n.id === 'start-button')?.fill, '#7160D8');
    const annotationNodes = [];
    for (const type of ['arrow', 'curved-arrow', 'callout']) {
      const result = await call('get_node_defaults', { type });
      const node = JSON.parse((result.content as { text: string }[])[0].text);
      assert.equal(node.type, type); annotationNodes.push(node);
    }
    const annotations = await call('apply_changes', { expectedRevision: store.snapshot().document.revision, label: 'MCP annotations', operations: annotationNodes.map(node => ({ op: 'add', node })) });
    assert.ok(!annotations.isError);
    assert.ok(annotationNodes.every(n => store.snapshot().document.nodes.some(other => other.id === n.id)));
  } finally { await client.close(); await server.stop(); }
  await assert.rejects(() => fetch(url, { method: 'POST' }));
});
