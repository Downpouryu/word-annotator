import type { WebContents } from 'electron';

interface CdpLayer {
  layerId: string;
  parentLayerId?: string;
  backendNodeId?: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  transform?: number[];
  drawsContent?: boolean;
  invisible?: boolean;
}

interface CssBounds { x: number; y: number; width: number; height: number; }

export interface CompositorLayerDiagnostic {
  layerId: string;
  parentLayerId: string | null;
  nodeId: number | null;
  backendNodeId: number | null;
  selector: string | null;
  tagName: string | null;
  className: string | null;
  inLayerTree: true;
  composited: true;
  independentLayer: boolean;
  drawsContent: boolean;
  invisible: boolean;
  compositingReasons: string[];
  /** Viewport-relative CSS px from DOM.getBoxModel; device px = CSS * window DPR. */
  boundsCss: CssBounds;
  boundsDevice: CssBounds;
  boundsSource: 'dom-box-model' | 'layer-transform' | 'layer-local-fallback';
  layer: { offsetX: number; offsetY: number; width: number; height: number; transform: number[]; drawsContent: boolean };
  style?: { willChange: string; transform: string; position: string; display: string };
}

export interface CompositorDiagnostics {
  kind: 'word-annotator-layer-tree';
  sessionId: string;
  capturedAt: string;
  devicePixelRatio: number;
  layers: CompositorLayerDiagnostic[];
  error?: string;
}

function cleanNumber(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function attr(attributes: string[], name: string): string {
  for (let i = 0; i + 1 < attributes.length; i += 2) if (attributes[i] === name) return attributes[i + 1];
  return '';
}

/**
 * Captures one LayerTree snapshot through the Chromium DevTools Protocol.
 * All DOM inspection stays on the protocol side (DOM.describeNode/getBoxModel/
 * CSS.getComputedStyleForNode), never on renderer window getters. That matters
 * because the perf probe counts renderer getBoundingClientRect/getComputedStyle
 * calls: observing a diagnostic run must not create fake forced reflows.
 * The debugger is attached only for this capture and always detached after it.
 */
export async function captureCompositorDiagnostics(webContents: WebContents, sessionId: string): Promise<CompositorDiagnostics> {
  const result: CompositorDiagnostics = {
    kind: 'word-annotator-layer-tree',
    sessionId,
    capturedAt: new Date().toISOString(),
    devicePixelRatio: 0,
    layers: [],
  };
  const dbg = webContents.debugger;
  const protocolNotes: string[] = [];
  let attachedHere = false;
  let listener: ((event: Electron.Event, method: string, params: Record<string, unknown>) => void) | null = null;
  try {
    try {
      dbg.attach('1.3');
      attachedHere = true;
    } catch (error) {
      if (!dbg.isAttached()) throw error;
    }

    // Enabling the DOM/CSS domains assigns stable nodeIds for describeNode and
    // lets computed-style reads work. These protocol calls never invoke renderer
    // window getters, so they cannot show up as forced reflows in the probe.
    // Keep them independent: an unsupported optional domain must not block
    // getDocument or the frontend-id mapping.
    for (const [method, params] of [['DOM.enable', {}], ['CSS.enable', {}], ['DOM.getDocument', { depth: 0 }]] as [string, Record<string, unknown>][]) {
      try { await dbg.sendCommand(method, params); } catch (error) { protocolNotes.push(method + ': ' + (error instanceof Error ? error.message : String(error))); }
    }

    let resolveLayers: ((layers: CdpLayer[]) => void) | null = null;
    const layersPromise = new Promise<CdpLayer[] | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 1800);
      resolveLayers = (layers) => { clearTimeout(timer); resolve(layers); };
    });
    listener = (_event, method, params) => {
      if (method !== 'LayerTree.layerTreeDidChange') return;
      const layers = params.layers;
      if (Array.isArray(layers) && resolveLayers) resolveLayers(layers as CdpLayer[]);
    };
    dbg.on('message', listener);
    await dbg.sendCommand('LayerTree.enable');
    const layers = await layersPromise;
    if (!layers) {
      result.error = 'LayerTree.layerTreeDidChange did not arrive within 1800ms';
      return result;
    }

    let dpr = 1;
    try {
      const evaluated = await dbg.sendCommand('Runtime.evaluate', { expression: 'window.devicePixelRatio', returnByValue: true });
      if (typeof evaluated?.result?.value === 'number' && evaluated.result.value > 0) dpr = evaluated.result.value;
    } catch { /* default to 1 */ }
    result.devicePixelRatio = dpr;

    // Backend ids are the stable LayerTree/DOM link. Ask the DOM domain to
    // materialize frontend nodeIds as well; describeNode may report 0 for a
    // canvas until its node has been pushed to the frontend.
    const frontendIds = new Map<number, number>();
    const backendIds = layers.map((layer) => layer.backendNodeId ?? 0).filter((id) => id > 0);
    if (backendIds.length) {
      try {
        const pushed = await dbg.sendCommand('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: backendIds });
        const ids = Array.isArray(pushed?.nodeIds) ? pushed.nodeIds as number[] : [];
        backendIds.forEach((backendId, index) => { if (ids[index] > 0) frontendIds.set(backendId, ids[index]); });
      } catch (error) {
        protocolNotes.push('DOM.pushNodesByBackendIdsToFrontend: ' + (error instanceof Error ? error.message : String(error)));
      }
    }

    for (const layer of layers) {
      let nodeId: number | null = null;
      let tagName: string | null = null;
      let className: string | null = null;
      let selector: string | null = null;
      let boundsCss: CssBounds | null = null;
      let style: CompositorLayerDiagnostic['style'];
      if (layer.backendNodeId) {
        try {
          const described = await dbg.sendCommand('DOM.describeNode', { backendNodeId: layer.backendNodeId, depth: 0 });
          const domNode = described?.node as { nodeId?: number; localName?: string; nodeName?: string; attributes?: string[] } | undefined;
          if (typeof domNode?.nodeId === 'number' && domNode.nodeId > 0) nodeId = domNode.nodeId;
          if (layer.backendNodeId) nodeId = nodeId ?? frontendIds.get(layer.backendNodeId) ?? null;
          if (domNode) {
            const attributes = Array.isArray(domNode.attributes) ? domNode.attributes : [];
            tagName = (domNode.localName || domNode.nodeName || '').toLowerCase() || null;
            const classes = attr(attributes, 'class').trim();
            className = classes;
            selector = tagName || 'node';
            const id = attr(attributes, 'id');
            if (id) selector += '#' + id;
            for (const cls of classes.split(/\s+/).filter(Boolean)) selector += '.' + cls;
            const pageIndex = attr(attributes, 'data-page-index');
            if (pageIndex) selector += '[data-page-index="' + pageIndex + '"]';
          }
        } catch { /* internal layers may not resolve to a DOM node */ }

        try {
          // Chrome DevTools box-model quads are CSS px in the viewport. The
          // border quad includes transforms/zoom and matches getBoundingClientRect.
          const boxed = await dbg.sendCommand('DOM.getBoxModel', { backendNodeId: layer.backendNodeId });
          const quad = boxed?.model?.border as number[] | undefined;
          if (Array.isArray(quad) && quad.length >= 8) {
            const xs = [quad[0], quad[2], quad[4], quad[6]];
            const ys = [quad[1], quad[3], quad[5], quad[7]];
            const x = Math.min(...xs), y = Math.min(...ys);
            boundsCss = { x: cleanNumber(x), y: cleanNumber(y), width: cleanNumber(Math.max(...xs) - x), height: cleanNumber(Math.max(...ys) - y) };
          }
        } catch { /* fall back to layer-local geometry below */ }

        if (nodeId) {
          try {
            const computed = await dbg.sendCommand('CSS.getComputedStyleForNode', { nodeId });
            const values = Array.isArray(computed?.computedStyle) ? computed.computedStyle as { name: string; value: string }[] : [];
            const value = (name: string) => values.find((entry) => entry.name === name)?.value ?? '';
            const willChange = value('will-change');
            if (willChange) style = { willChange, transform: value('transform'), position: value('position'), display: value('display') };
          } catch { /* optional information */ }
        }
      }

      let reasons: string[] = [];
      try {
        const info = await dbg.sendCommand('LayerTree.compositingReasons', { layerId: layer.layerId });
        if (Array.isArray(info?.compositingReasonIds)) reasons = (info.compositingReasonIds as string[]).map(String);
        else if (Array.isArray(info?.compositingReasons)) reasons = (info.compositingReasons as string[]).map(String);
      } catch { /* optional information */ }

      const local: CssBounds = { x: layer.offsetX, y: layer.offsetY, width: layer.width, height: layer.height };
      // Canvas backing layers can be returned without a backendNodeId (the DOM
      // canvas node is a separate zero-draws placeholder). Their 4x4 column-
      // major transform still gives viewport CSS bounds: rotation/zoom scale
      // times local size plus the translation in elements 12/13.
      let transformed: CssBounds | null = null;
      if (!boundsCss && Array.isArray(layer.transform) && layer.transform.length >= 16) {
        const m = layer.transform;
        const scaleX = Math.hypot(m[0], m[1]);
        const scaleY = Math.hypot(m[4], m[5]);
        if (scaleX > 0 && scaleY > 0) {
          transformed = { x: m[12], y: m[13], width: layer.width * scaleX, height: layer.height * scaleY };
        }
      }
      const css = boundsCss ?? transformed ?? local;
      const drawsContent = Boolean(layer.drawsContent);
      result.layers.push({
        layerId: layer.layerId,
        parentLayerId: layer.parentLayerId ?? null,
        nodeId,
        backendNodeId: layer.backendNodeId ?? null,
        selector,
        tagName,
        className: className === null ? null : className.slice(0, 220),
        inLayerTree: true,
        composited: true,
        independentLayer: Boolean(layer.parentLayerId && layer.backendNodeId && drawsContent),
        drawsContent,
        invisible: Boolean(layer.invisible),
        compositingReasons: reasons,
        boundsCss: { x: cleanNumber(css.x), y: cleanNumber(css.y), width: cleanNumber(css.width), height: cleanNumber(css.height) },
        boundsDevice: { x: cleanNumber(css.x * dpr), y: cleanNumber(css.y * dpr), width: cleanNumber(css.width * dpr), height: cleanNumber(css.height * dpr) },
        boundsSource: boundsCss ? 'dom-box-model' : transformed ? 'layer-transform' : 'layer-local-fallback',
        layer: {
          offsetX: layer.offsetX, offsetY: layer.offsetY, width: layer.width, height: layer.height,
          transform: Array.isArray(layer.transform) ? layer.transform : [], drawsContent,
        },
        style,
      });
    }
    if (protocolNotes.length) (result as CompositorDiagnostics & { protocolNotes?: string[] }).protocolNotes = protocolNotes;
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    return result;
  } finally {
    if (listener) dbg.removeListener('message', listener);
    if (dbg.isAttached()) {
      try { await dbg.sendCommand('LayerTree.disable'); } catch { /* ignore */ }
      if (attachedHere) { try { dbg.detach(); } catch { /* ignore */ } }
    }
  }
}
