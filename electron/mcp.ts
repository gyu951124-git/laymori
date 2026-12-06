import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { nodeSchema, operationSchema, type McpStatus } from '../src/shared/model';
import type { DocumentStore } from './store';

export class LocalMcp {
  private server: Server | null = null;
  private sockets = new Set<import('node:net').Socket>();
  private status: McpStatus;
  constructor(private store: DocumentStore, token: string, private preview: (nodeId?: string) => Promise<Buffer>, private changed: (status: McpStatus) => void, private port = 47831) {
    this.status = { running: false, url: `http://127.0.0.1:${port}/mcp`, token, error: null, calls: 0, lastCall: null };
  }
  getStatus(): McpStatus { return { ...this.status }; }
  private update(patch: Partial<McpStatus>) { Object.assign(this.status, patch); this.changed(this.getStatus()); }
  private called(name: string) { this.update({ calls: this.status.calls + 1, lastCall: name }); }

  private makeProtocolServer() {
    const server = new McpServer({ name: 'laymori-local', version: '0.1.0' });
    const respond = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
    const tool = (name: string, description: string, inputSchema: z.ZodRawShape, action: (input: any) => unknown | Promise<unknown>, readOnly = true) => {
      server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false } }, async input => {
        this.called(name);
        try { return respond(await action(input)); }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
      });
    };
    tool('get_status', 'Read Laymori status and current document revision. All coordinates are pixels. Child x/y are relative to their parent frame. Read the document before editing.', {}, () => {
      const { document, dirty, canUndo, canRedo } = this.store.snapshot();
      return { documentId: document.id, documentName: document.name, revision: document.revision, dirty, canUndo, canRedo, nodeCount: document.nodes.length };
    });
    tool('get_document', 'Read the current design document, with optional subtree filtering. Image payloads are omitted; imageData is not returned. Render a preview to inspect images. Node types: frame, rectangle, ellipse, text, button, image, arrow, curved-arrow, callout. Arrows use normalized 0..1 arrowStartX/Y, arrowEndX/Y and arrowControlX/Y within their width/height. Place annotations at parentId:null to span frames without clipping. Callouts wrap text and grow height when text, width or fontSize changes.', { nodeId: z.string().optional() }, ({ nodeId }) => {
      const { document } = this.store.snapshot();
      let nodes = document.nodes;
      if (nodeId) {
        if (!nodes.some(n => n.id === nodeId)) throw new Error('Unknown nodeId');
        const ids = new Set([nodeId]); let changed = true;
        while (changed) { changed = false; for (const n of nodes) if (n.parentId && ids.has(n.parentId) && !ids.has(n.id)) { ids.add(n.id); changed = true; } }
        nodes = nodes.filter(n => ids.has(n.id));
      }
      return { ...document, nodes: nodes.map(({ imageData, ...node }) => ({ ...node, hasImage: !!imageData })) };
    });
    tool('get_selection', 'Read the elements currently selected by the human editor.', {}, () => {
      const { document, selection } = this.store.snapshot();
      return { revision: document.revision, ids: selection, nodes: document.nodes.filter(n => selection.includes(n.id)).map(({ imageData, ...node }) => ({ ...node, hasImage: !!imageData })) };
    });
    tool('apply_changes', 'Atomically apply 1–500 operations as ONE undo step. Always pass expectedRevision from a fresh read. On revision conflict read again. add requires a complete node (see get_node_defaults); update uses a partial patch; delete removes the subtree; rename_document changes the title. IDs must be unique; only frames can be parents. Use explicit coordinates, hex colors, and embedded raster images. Locked nodes must be unlocked in a separate operation before editing.', {
      expectedRevision: z.number().int().nonnegative(), label: z.string().min(1).max(160), operations: z.array(operationSchema).min(1).max(500),
    }, input => this.store.edit(input, 'ai'), false);
    tool('get_node_defaults', 'Get complete valid node properties to use for an add operation. Replace id with your own unique string, set parentId and coordinates. No document changes are made.', { type: nodeSchema.shape.type }, async ({ type }) => {
      const { createNode } = await import('../src/shared/model');
      return createNode(type);
    });
    tool('set_selection', 'Select elements in the visible editor to focus a human review.', { ids: z.array(z.string()).max(3000) }, ({ ids }) => { this.store.select(ids); return { selected: this.store.snapshot().selection }; }, false);
    server.registerTool('render_preview', { description: 'Render the current design or a frame subtree as a PNG image (max 1600px). Use this to visually review your changes. Does not include selection handles or editor chrome.', inputSchema: { nodeId: z.string().optional() }, annotations: { readOnlyHint: true, openWorldHint: false } }, async ({ nodeId }) => {
      this.called('render_preview');
      try { const data = await this.preview(nodeId); return { content: [{ type: 'image' as const, mimeType: 'image/png', data: data.toString('base64') }] }; }
      catch (error) { return { isError: true, content: [{ type: 'text' as const, text: String(error) }] }; }
    });
    tool('undo', 'Undo the most recent change (human or AI). Only do this when the user explicitly requests undo. Pass the current revision.', { expectedRevision: z.number().int() }, ({ expectedRevision }) => {
      if (this.store.snapshot().document.revision !== expectedRevision) throw new Error('Revision conflict. Read the current document first.');
      return this.store.undo('ai');
    }, false);
    return server;
  }

  async start() {
    if (this.server) return this.getStatus();
    const server = createServer(async (req, res) => {
      const deny = (code: number, message: string) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })); };
      const host = req.headers.host;
      if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return deny(403, 'Invalid host');
      // MCP is for local native clients. Reject browser-origin requests and DNS rebinding.
      if (req.headers.origin) return deny(403, 'Browser origins are not allowed');
      const provided = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${this.status.token}`);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return deny(401, 'A valid Laymori bearer token is required');
      if (req.url !== '/mcp') return deny(404, 'Not found');
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      const chunks: Buffer[] = []; let size = 0;
      try {
        for await (const chunk of req) { const buffer = Buffer.from(chunk); size += buffer.length; if (size > 16_000_000) { deny(413, 'Request too large'); req.resume(); return; } chunks.push(buffer); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const protocol = this.makeProtocolServer();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { void transport.close(); void protocol.close(); });
        await protocol.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch (error) {
        if (!res.headersSent) deny(400, error instanceof SyntaxError ? 'Invalid JSON' : 'Invalid MCP request');
        else res.end();
      }
    });
    server.requestTimeout = 30_000; server.headersTimeout = 10_000;
    server.on('connection', socket => { this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket)); });
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(this.port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
      server.on('error', error => this.update({ error: error.message }));
      this.update({ running: true, error: null });
    } catch (error) {
      this.server = null;
      this.update({ running: false, error: error instanceof Error ? error.message : String(error) });
    }
    return this.getStatus();
  }

  async stop() {
    const server = this.server; this.server = null;
    if (server) { for (const socket of this.sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); }
    this.update({ running: false }); return this.getStatus();
  }
}
