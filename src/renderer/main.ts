import './styles.css';
import {
  DEFAULT_SETTINGS,
  PALM_THRESHOLD_MAX,
  PALM_THRESHOLD_MIN,
  sanitizeSettings,
  type AppSettings,
  type LoadedDocument,
  type ToolbarPosition,
} from '../shared/contracts';
import {
  AnnotationStore,
  clamp,
  parseAnnotationText,
  type AnnotationFile,
} from './annotations';
import { DocumentView, MAX_ZOOM, MIN_ZOOM } from './document-view';
import { DrawingController, type DrawingConfig, type DrawingMutation, type DrawingTool, type InteractionMode } from './drawing-controller';
import { ModalHost, modalFragment, modalNote, modalParagraph } from './dialogs';
import { brandMarkup, icon } from './icons';
import { buildToolbarHtml, DEFAULT_INK, nextToolbarPosition, PRESET_COLORS, RECENT_SLOT_COUNT, recentInnerMarkup, updateToolbarPositionButton } from './toolbar';
import { repositionPerformanceHud, setPerformanceDiagnosticsEnabled } from './performance-diagnostics';

type UnsavedDecision = 'save' | 'discard' | 'cancel';

interface CurrentDocument {
  info: LoadedDocument;
  store: AnnotationStore;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error('缺少界面元素：' + id);
  return element as T;
}

const app = byId<HTMLDivElement>('app');
const appHeader = byId<HTMLElement>('appHeader');
const statusbar = byId<HTMLElement>('statusbar');
const toolbar = byId<HTMLElement>('toolbar');
const titlebar = byId<HTMLDivElement>('titlebar');
const brandMark = byId<HTMLSpanElement>('brandMark');
const winMin = byId<HTMLButtonElement>('winMin');
const winMax = byId<HTMLButtonElement>('winMax');
const winClose = byId<HTMLButtonElement>('winClose');
const viewport = byId<HTMLElement>('viewport');
const stage = byId<HTMLDivElement>('stage');
const pages = byId<HTMLDivElement>('pages');
const emptyState = byId<HTMLElement>('emptyState');
const emptyIcon = byId<HTMLDivElement>('emptyIcon');
const btnEmptyOpen = byId<HTMLButtonElement>('btnEmptyOpen');
const loadingOverlay = byId<HTMLDivElement>('loadingOverlay');
const loadingText = byId<HTMLSpanElement>('loadingText');
const toast = byId<HTMLDivElement>('toast');
const statusFileIcon = byId<HTMLSpanElement>('statusFileIcon');
const statusFilename = byId<HTMLSpanElement>('statusFilename');
const statusPageIcon = byId<HTMLSpanElement>('statusPageIcon');
const statusPage = byId<HTMLSpanElement>('statusPage');
const statusZoomIcon = byId<HTMLSpanElement>('statusZoomIcon');
const statusZoom = byId<HTMLSpanElement>('statusZoom');
const statusSave = byId<HTMLDivElement>('statusSave');
const statusSaveText = byId<HTMLSpanElement>('statusSaveText');
const edgeGuards = byId<HTMLDivElement>('edgeGuards');
const docxStyles = byId<HTMLDivElement>('docxStyles');
const docxStaging = byId<HTMLDivElement>('docxStaging');
const modalRoot = byId<HTMLDivElement>('modalRoot');

function buildChrome(): void {
  toolbar.innerHTML = buildToolbarHtml();
  brandMark.innerHTML = brandMarkup();
  winMin.innerHTML = icon('minimize', 21) + '<span>最小化</span>';
  winMax.innerHTML = icon('maximize', 21) + '<span>最大化</span>';
  winClose.innerHTML = icon('close', 21) + '<span>关闭</span>';
  winMin.title = '最小化窗口';
  winMax.title = '最大化或还原窗口';
  winClose.title = '关闭窗口';
  btnEmptyOpen.innerHTML = icon('folder', 24) + '<span>选择 Word 文档</span>';
  emptyIcon.innerHTML = icon('board', 58);
  statusFileIcon.innerHTML = icon('board', 22);
  statusPageIcon.innerHTML = icon('page', 22);
  statusZoomIcon.innerHTML = icon('zoom', 22);
}

buildChrome();

function toolbarButton(action: string): HTMLButtonElement {
  const button = toolbar.querySelector<HTMLButtonElement>('button[data-action="' + action + '"]');
  if (!button) throw new Error('缺少工具栏按钮：' + action);
  return button;
}

const btnOpen = toolbarButton('open');
const btnSave = toolbarButton('save');
const btnModeDraw = toolbarButton('mode-draw');
const btnModeBrowse = toolbarButton('mode-browse');
const btnUndo = toolbarButton('undo');
const btnRedo = toolbarButton('redo');
const btnClear = toolbarButton('clear');
const btnZoomOut = toolbarButton('zoom-out');
const btnZoomIn = toolbarButton('zoom-in');
const btnOnlyPen = toolbarButton('only-pen');
const btnFingerDraw = toolbarButton('finger-draw');
const btnFullscreen = toolbarButton('fullscreen');
const btnToolbarPosition = toolbarButton('toolbar-position');
const btnToolbarCollapse = toolbarButton('toolbar-collapse');
const btnToolbarExpand = toolbarButton('toolbar-expand');
const btnTheme = toolbarButton('theme');
const btnSettings = toolbarButton('settings');
const toolButtons: Record<DrawingTool, HTMLButtonElement> = {
  pen: toolbarButton('tool-pen'),
  highlighter: toolbarButton('tool-highlighter'),
  laser: toolbarButton('tool-laser'),
  eraser: toolbarButton('tool-eraser'),
};
const widthSlider = byId<HTMLInputElement>('widthSlider');
const widthValue = byId<HTMLOutputElement>('widthValue');
const widthDot = byId<HTMLSpanElement>('widthDot');
const zoomValue = byId<HTMLOutputElement>('zoomValue');
const customColorLabel = byId<HTMLLabelElement>('customColorLabel');
const customColorInput = byId<HTMLInputElement>('customColorInput');
const recentColorsEl = byId<HTMLDivElement>('recentColors');
const swatchButtons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('.swatch-btn'));

const modalHost = new ModalHost(modalRoot);

let settings: AppSettings = { ...DEFAULT_SETTINGS, recentColors: [] };
let currentDoc: CurrentDocument | null = null;
let mode: InteractionMode = 'draw';
let tool: DrawingTool = 'pen';
let inkColor = DEFAULT_INK;
let baseWidth = 4;
let isFullscreen = false;
let isMaximized = false;
let loading = false;
let saving = false;
let opening = false;
let closingFlowActive = false;
let pendingCloseAfterBusy = false;
let toastTimer = 0;
let recentKey = '';
/** Ephemeral touch UI state: intentionally not part of AppSettings or persistence. */
let toolbarCollapsed = false;

let view: DocumentView;
let controller: DrawingController;

function setToggleState(button: HTMLButtonElement, pressed: boolean): void {
  button.classList.toggle('is-active', pressed);
  button.setAttribute('aria-pressed', String(pressed));
}

function humanError(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  message = message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  message = message.replace(/^Error:\s*/, '');
  return message.trim() || '发生未知错误';
}

function normalizeHex(value: string): string | null {
  const raw = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
  return null;
}

function getDrawingConfig(): DrawingConfig {
  return {
    mode,
    tool,
    color: inkColor,
    baseWidth,
    onlyPen: settings.onlyPen,
    fingerDraw: settings.fingerDraw,
    palmThreshold: settings.palmThreshold,
  };
}

function applyTheme(theme: AppSettings['theme']): void {
  settings.theme = theme;
  document.documentElement.dataset.theme = theme;
  app.dataset.theme = theme;
  const dark = theme === 'dark';
  btnTheme.innerHTML = icon(dark ? 'sun' : 'moon', 22) + '<span>' + (dark ? '浅色主题' : '深色主题') + '</span>';
  btnTheme.title = dark ? '切换到浅色主题' : '切换到深色主题';
  btnTheme.setAttribute('aria-label', btnTheme.title);
}

/**
 * Top keeps the original header > toolbar > viewport > statusbar structure.
 * Bottom actually moves the same toolbar node after the statusbar: viewport >
 * statusbar > toolbar, with the toolbar outside the scrolling document area.
 * Fullscreen only hides the titlebar, so this choice is preserved there too.
 */
function applyToolbarPosition(position: ToolbarPosition): void {
  settings.toolbarPosition = position;
  app.dataset.toolbarPosition = position;
  if (position === 'bottom') {
    if (toolbar.parentElement !== app) statusbar.insertAdjacentElement('afterend', toolbar);
  } else if (toolbar.parentElement !== appHeader) {
    appHeader.appendChild(toolbar);
  }
  updateToolbarPositionButton(btnToolbarPosition, position);
  repositionPerformanceHud();
}

function toggleToolbarPosition(): void {
  const next = nextToolbarPosition(settings.toolbarPosition);
  applyToolbarPosition(next);
  persistSettings();
  showToast(next === 'bottom' ? '工具栏已置底' : '工具栏已置顶', 'info', 1400);
}

/**
 * Collapse only changes what the same toolbar node shows. CSS gives the bar a
 * 40px footprint and hides every direct child except its explicit 展开 button;
 * the button itself keeps its full ≥56×56 touch target. Flex layout immediately
 * gives the freed height to the viewport. This state is deliberately not saved.
 */
function applyToolbarCollapsed(collapsed: boolean): void {
  toolbarCollapsed = collapsed;
  toolbar.classList.toggle('toolbar-collapsed', collapsed);
  toolbar.dataset.collapsed = String(collapsed);
  btnToolbarExpand.setAttribute('aria-expanded', String(!collapsed));
  btnToolbarCollapse.setAttribute('aria-expanded', String(!collapsed));
  repositionPerformanceHud();
}

function handleToolbarCollapseToggle(collapsed: boolean): void {
  applyToolbarCollapsed(collapsed);
  window.requestAnimationFrame(() => (collapsed ? btnToolbarExpand : btnToolbarCollapse).focus({ preventScroll: true }));
}

function updateWindowControlsUi(): void {
  winMax.innerHTML = icon(isMaximized ? 'restore' : 'maximize', 21) + '<span>' + (isMaximized ? '还原' : '最大化') + '</span>';
  winMax.title = isMaximized ? '还原窗口大小' : '最大化窗口';
  winMax.setAttribute('aria-label', isMaximized ? '还原窗口' : '最大化窗口');
}

function applyFullscreenUi(): void {
  document.documentElement.dataset.fullscreen = isFullscreen ? 'true' : 'false';
  btnFullscreen.innerHTML = icon(isFullscreen ? 'exitFullscreen' : 'fullscreen', 22) + '<span>' + (isFullscreen ? '退出全屏' : '全屏') + '</span>';
  btnFullscreen.classList.toggle('is-active', isFullscreen);
  btnFullscreen.setAttribute('aria-pressed', String(isFullscreen));
  btnFullscreen.title = isFullscreen ? '退出全屏，返回窗口模式' : '进入全屏模式，隐藏标题栏和任务栏';
  repositionPerformanceHud();
}

function updateUi(): void {
  const hasDoc = currentDoc !== null;
  const store = currentDoc?.store ?? null;
  const dirty = store?.dirty ?? false;

  document.body.dataset.cursor = mode === 'browse' ? 'browse' : tool === 'laser' ? 'laser' : tool === 'eraser' ? 'eraser' : 'pen';
  emptyState.classList.toggle('hidden', hasDoc || loading);

  btnOpen.disabled = opening || loading || saving;
  btnEmptyOpen.disabled = opening || loading || saving;
  btnSave.disabled = !hasDoc || saving || loading;

  setToggleState(btnModeDraw, mode === 'draw');
  setToggleState(btnModeBrowse, mode === 'browse');
  for (const id of Object.keys(toolButtons) as DrawingTool[]) {
    setToggleState(toolButtons[id], mode === 'draw' && tool === id);
  }

  btnUndo.disabled = !store || loading || !store.canUndo;
  btnRedo.disabled = !store || loading || !store.canRedo;
  btnClear.disabled = !store || loading || store.strokeCount === 0;
  btnZoomOut.disabled = !hasDoc || loading || view.zoom <= MIN_ZOOM + 0.004;
  btnZoomIn.disabled = !hasDoc || loading || view.zoom >= MAX_ZOOM - 0.004;

  setToggleState(btnOnlyPen, settings.onlyPen);
  setToggleState(btnFingerDraw, settings.fingerDraw && !settings.onlyPen);

  app.style.setProperty('--current-color', inkColor);
  let customSelected = true;
  for (const button of swatchButtons) {
    const selected = (button.dataset.color ?? '').toLowerCase() === inkColor;
    button.setAttribute('aria-pressed', String(selected));
    if (selected) customSelected = false;
  }
  customColorLabel.classList.toggle('is-selected', customSelected);
  if (normalizeHex(customColorInput.value) !== inkColor) customColorInput.value = inkColor;

  const nextRecentKey = settings.recentColors.join(',');
  if (nextRecentKey !== recentKey) {
    recentKey = nextRecentKey;
    recentColorsEl.innerHTML = recentInnerMarkup(settings.recentColors);
  }
  for (const button of recentColorsEl.querySelectorAll<HTMLButtonElement>('button[data-recent-color]')) {
    const selected = button.dataset.recentColor === inkColor;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }

  const fill = ((baseWidth - 1) / (20 - 1)) * 100;
  widthSlider.value = String(baseWidth);
  widthSlider.style.setProperty('--fill', fill.toFixed(2) + '%');
  widthSlider.setAttribute('aria-valuetext', baseWidth + ' 像素');
  widthValue.textContent = baseWidth + ' px';
  const dotSize = Math.round(8 + baseWidth * 1.15);
  widthDot.style.width = dotSize + 'px';
  widthDot.style.height = dotSize + 'px';
  widthDot.style.opacity = tool === 'highlighter' ? '0.55' : '1';

  const pageCount = hasDoc ? view.pageCount : 0;
  const pageIndex = hasDoc ? view.getCurrentPageIndex() : -1;
  const zoomPercent = hasDoc ? Math.round(view.zoom * 100) : 100;
  zoomValue.textContent = zoomPercent + '%';
  statusFilename.textContent = hasDoc && currentDoc ? currentDoc.info.name : '未打开文档';
  statusFilename.title = currentDoc ? currentDoc.info.path : '尚未打开文档';
  statusPage.textContent = hasDoc ? '第 ' + (Math.max(0, pageIndex) + 1) + ' / ' + pageCount + ' 页' : '第 0 / 0 页';
  statusZoom.textContent = '缩放 ' + zoomPercent + '%';

  statusSave.classList.toggle('is-dirty', Boolean(hasDoc && dirty));
  statusSaveText.textContent = !hasDoc ? '未打开' : saving ? '正在保存…' : dirty ? '未保存改动' : '无未保存改动';
  statusSave.title = !hasDoc
    ? '尚未打开文档'
    : dirty
      ? '有尚未保存到批注文件的改动'
      : '当前批注与上次载入或保存时一致';

  document.title = hasDoc && currentDoc
    ? (dirty ? '● ' : '') + currentDoc.info.name + ' - WordAnnotator'
    : 'WordAnnotator';
}

function showToast(message: string, kind: 'info' | 'error' = 'info', duration = 2800): void {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle('is-error', kind === 'error');
  toast.classList.add('is-visible');
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), duration);
}

function showLoading(text: string): void {
  loadingText.textContent = text;
  loadingOverlay.classList.remove('hidden');
  if (!loading) {
    loading = true;
    updateUi();
  }
}

function hideLoading(): void {
  loadingOverlay.classList.add('hidden');
  if (loading) {
    loading = false;
    updateUi();
  }
}

function persistSettings(): void {
  void window.wordApp.saveSettings(settings).then((result) => {
    if (!result.ok) showToast('设置保存失败：' + (result.error ?? '无法写入 data 目录'), 'error', 5000);
  }).catch((error: unknown) => {
    showToast('设置保存失败：' + humanError(error), 'error', 5000);
  });
}

function rememberColor(hex: string): void {
  const normalized = normalizeHex(hex);
  if (!normalized) return;
  if (settings.recentColors[0] === normalized) return;
  settings.recentColors = [normalized, ...settings.recentColors.filter((entry) => entry !== normalized)].slice(0, RECENT_SLOT_COUNT);
  persistSettings();
}

function handleMutation(mutation: DrawingMutation): void {
  if (mutation.kind === 'add') rememberColor(inkColor);
  updateUi();
}

function selectInkColor(raw: string): void {
  const hex = normalizeHex(raw);
  if (!hex) return;
  inkColor = hex;
  if (mode === 'browse') mode = 'draw';
  if (tool === 'eraser' || tool === 'laser') tool = 'pen';
  rememberColor(hex);
  updateUi();
}

function selectTool(next: DrawingTool): void {
  tool = next;
  mode = 'draw';
  updateUi();
}

function setMode(next: InteractionMode): void {
  mode = next;
  updateUi();
}

function toggleTheme(): void {
  applyTheme(settings.theme === 'dark' ? 'light' : 'dark');
  persistSettings();
  updateUi();
}

function toggleOnlyPen(): void {
  settings.onlyPen = !settings.onlyPen;
  if (settings.onlyPen) settings.fingerDraw = false;
  persistSettings();
  updateUi();
  showToast(settings.onlyPen ? '已开启仅笔模式：手指不再留下笔迹，双指仍可平移缩放' : '已关闭仅笔模式：手指只用于浏览与双指手势，可点“手指可画”启用单指绘制');
}

function toggleFingerDraw(): void {
  const next = !(settings.fingerDraw && !settings.onlyPen);
  settings.fingerDraw = next;
  if (next) settings.onlyPen = false;
  persistSettings();
  updateUi();
  showToast(next ? '已开启手指可画：单指可在绘制模式下书写，双指仍可平移缩放' : '已关闭手指可画：单指只用于手势，触控笔与鼠标不受影响');
}

function maybeRunPendingClose(): void {
  if (!pendingCloseAfterBusy) return;
  if (modalHost.isOpen || loading || opening || saving || closingFlowActive) return;
  pendingCloseAfterBusy = false;
  void window.wordApp.requestWindowClose();
}

async function showErrorDialog(title: string, message: string, detail = ''): Promise<void> {
  const nodes: Node[] = [modalParagraph(message, 'modal-message')];
  if (detail) nodes.push(modalParagraph(detail, 'modal-text'));
  await modalHost.open<string>({
    title,
    tone: 'danger',
    iconName: 'warning',
    body: modalFragment(...nodes),
    buttons: [{ value: 'ok', label: '知道了', buttonClass: 'btn-primary' }],
  });
}

async function askUnsavedDialog(reason: 'close' | 'open'): Promise<UnsavedDecision> {
  const name = currentDoc?.info.name ?? '当前文档';
  const message = reason === 'close'
    ? '“' + name + '”的批注有未保存的改动。关闭前要保存吗？'
    : '“' + name + '”的批注有未保存的改动。打开其他文档前要保存吗？';
  const choice = await modalHost.open<UnsavedDecision>({
    title: '有未保存的批注',
    tone: 'warning',
    iconName: 'save',
    body: modalFragment(
      modalParagraph(message, 'modal-message'),
      modalNote('选择“不保存”会丢弃本次改动，已有批注文件保持上次保存的内容。选择“取消”则回到编辑状态。'),
    ),
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'discard', label: '不保存' },
      { value: 'save', label: '保存', iconName: 'save', buttonClass: 'btn-primary' },
    ],
  });
  return choice ?? 'cancel';
}

async function askChangedHash(): Promise<'load' | 'ignore'> {
  const choice = await modalHost.open<'load' | 'ignore'>({
    title: '文档已变更',
    tone: 'warning',
    iconName: 'warning',
    body: modalFragment(
      modalParagraph('文档已变更，批注可能错位', 'modal-message'),
      modalParagraph('同名批注文件记录的文档指纹与当前 .docx 的 SHA-256 不一致。', 'modal-text'),
      modalNote('选择“仍然加载”会把旧批注叠加在现在的文档上；选择“忽略批注”会以空白批注层开始。在你点击“保存”之前，原有批注文件不会被覆盖。'),
    ),
    buttons: [
      { value: 'ignore', label: '忽略批注' },
      { value: 'load', label: '仍然加载', iconName: 'folder', buttonClass: 'btn-primary' },
    ],
  });
  return choice ?? 'ignore';
}

async function askCorruptAnnotation(problem: string): Promise<'continue' | 'cancel'> {
  const choice = await modalHost.open<'continue' | 'cancel'>({
    title: '批注文件无法读取',
    tone: 'warning',
    iconName: 'warning',
    body: modalFragment(
      modalParagraph('无法解析该文档的同名批注文件。', 'modal-message'),
      modalParagraph(problem, 'modal-text'),
      modalNote('继续打开会以空白批注层开始；在你点击“保存”之前，旧批注文件不会被改写。'),
    ),
    buttons: [
      { value: 'cancel', label: '取消打开' },
      { value: 'continue', label: '继续打开（空白批注）', buttonClass: 'btn-primary' },
    ],
  });
  return choice ?? 'cancel';
}

async function openSettingsDialog(): Promise<void> {
  if (modalHost.isOpen) return;
  let threshold = settings.palmThreshold;
  let performanceDiagnostics = settings.performanceDiagnostics;
  const body = document.createElement('div');
  body.className = 'settings-grid';

  const block = document.createElement('div');
  block.className = 'setting-block';
  const head = document.createElement('div');
  head.className = 'setting-head';
  const label = document.createElement('span');
  label.className = 'setting-label';
  label.textContent = '手掌接触面积阈值';
  const out = document.createElement('output');
  out.className = 'setting-value';
  out.setAttribute('aria-live', 'polite');
  head.append(label, out);
  const desc = document.createElement('p');
  desc.className = 'setting-desc';
  desc.textContent = '触摸接触面的宽或高超过此值时，会被判定为手掌并忽略，不留下笔迹。数值越大，越不容易把手指误判为手掌；默认 30 px。';
  const controls = document.createElement('div');
  controls.className = 'threshold-controls';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'btn step-btn';
  minus.textContent = '− 5 px';
  minus.setAttribute('aria-label', '将手掌阈值减小 5 像素');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.id = 'palmThresholdSlider';
  slider.className = 'threshold-slider';
  slider.min = String(PALM_THRESHOLD_MIN);
  slider.max = String(PALM_THRESHOLD_MAX);
  slider.step = '1';
  slider.setAttribute('aria-label', '手掌接触面积阈值，单位像素');
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'btn step-btn';
  plus.textContent = '+ 5 px';
  plus.setAttribute('aria-label', '将手掌阈值增大 5 像素');
  const applyThreshold = (raw: number): void => {
    threshold = clamp(Math.round(raw), PALM_THRESHOLD_MIN, PALM_THRESHOLD_MAX);
    slider.value = String(threshold);
    out.textContent = threshold + ' px';
    slider.setAttribute('aria-valuetext', threshold + ' 像素');
    slider.style.setProperty('--fill', (((threshold - PALM_THRESHOLD_MIN) / (PALM_THRESHOLD_MAX - PALM_THRESHOLD_MIN)) * 100).toFixed(2) + '%');
  };
  slider.addEventListener('input', () => applyThreshold(Number(slider.value)));
  minus.addEventListener('click', () => applyThreshold(threshold - 5));
  plus.addEventListener('click', () => applyThreshold(threshold + 5));
  controls.append(minus, slider, plus);
  block.append(head, desc, controls);
  applyThreshold(threshold);

  // Opt-in diagnostics. The switch is deliberately off by default and the
  // collector stays dormant (no rAF loop, no IPC, no log writes) until enabled.
  const diagnosticsBlock = document.createElement('div');
  diagnosticsBlock.className = 'setting-block';
  const diagnosticsHead = document.createElement('div');
  diagnosticsHead.className = 'setting-head';
  const diagnosticsLabel = document.createElement('label');
  diagnosticsLabel.className = 'setting-label setting-check-label';
  diagnosticsLabel.htmlFor = 'performanceDiagnosticsToggle';
  const diagnosticsCheckbox = document.createElement('input');
  diagnosticsCheckbox.type = 'checkbox';
  diagnosticsCheckbox.id = 'performanceDiagnosticsToggle';
  diagnosticsCheckbox.className = 'setting-checkbox';
  diagnosticsCheckbox.checked = performanceDiagnostics;
  diagnosticsCheckbox.setAttribute('aria-describedby', 'performanceDiagnosticsDesc');
  const diagnosticsTitle = document.createElement('span');
  diagnosticsTitle.textContent = '性能诊断';
  diagnosticsLabel.append(diagnosticsCheckbox, diagnosticsTitle);
  diagnosticsHead.append(diagnosticsLabel);
  const diagnosticsDesc = document.createElement('p');
  diagnosticsDesc.className = 'setting-desc';
  diagnosticsDesc.id = 'performanceDiagnosticsDesc';
  diagnosticsDesc.textContent = '开启后，下一段约 5 秒的实际书写会采集 GPU 状态、合成层树、flushLive() 耗时和 rAF 间隔，并写入 data/logs/WordAnnotator.log。只采集一次；再次采集请关闭后重新开启。默认关闭，不影响正常书写。';
  diagnosticsBlock.append(diagnosticsHead, diagnosticsDesc);
  diagnosticsCheckbox.addEventListener('change', () => { performanceDiagnostics = diagnosticsCheckbox.checked; });

  const info = document.createElement('div');
  info.className = 'setting-info';
  info.innerHTML = icon('info', 22) + '<div><b>仅笔模式：</b>只有触控笔和鼠标能留下笔迹，双指平移 / 缩放仍可用；手掌和手指不会绘制。<br><b>手指可画：</b>开启后单指可在“绘制”模式下书写；开启时会自动退出仅笔模式。关闭后手指只用于手势。</div>';
  body.append(block, diagnosticsBlock, info);

  const result = await modalHost.open<'apply' | 'cancel'>({
    title: '触控与防误触设置',
    tone: 'info',
    iconName: 'sliders',
    body,
    wide: true,
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'apply', label: '应用设置', iconName: 'check', buttonClass: 'btn-primary' },
    ],
  });
  if (result === 'apply') {
    let changed = false;
    if (threshold !== settings.palmThreshold) {
      settings.palmThreshold = threshold;
      changed = true;
      showToast('已应用防误触设置：手掌阈值 ' + threshold + ' px');
    }
    if (performanceDiagnostics !== settings.performanceDiagnostics) {
      settings.performanceDiagnostics = performanceDiagnostics;
      setPerformanceDiagnosticsEnabled(performanceDiagnostics);
      changed = true;
      showToast(performanceDiagnostics ? '性能诊断已开启：下一段约 5 秒书写将写入主进程日志' : '性能诊断已关闭');
    }
    if (changed) persistSettings();
  }
}

async function handleClearClick(): Promise<void> {
  if (!currentDoc || currentDoc.store.strokeCount === 0 || modalHost.isOpen) return;
  const choice = await modalHost.open<'confirm' | 'cancel'>({
    title: '清空全部批注',
    tone: 'danger',
    iconName: 'trash',
    body: modalFragment(
      modalParagraph('确定清空全部批注？此操作不可撤销', 'modal-message'),
      modalNote('清空后仍可立即点击工具栏的“撤销”恢复这次清屏；若清空后又继续绘制，撤销会按操作顺序逐步回退。'),
    ),
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'confirm', label: '确认清空', iconName: 'trash', buttonClass: 'btn-danger' },
    ],
  });
  if (choice !== 'confirm' || !currentDoc) return;
  if (controller.clearAll()) {
    updateUi();
    showToast('已清空当前文档的全部批注，可点击“撤销”恢复');
  }
}

async function saveCurrentDoc(showSuccessToast: boolean): Promise<boolean> {
  // A pointerup commit is deferred to rAF. Flush it before capturing the save
  // point/serialising so a quick save never drops the just-finished stroke.
  controller.flushPendingCommits();
  if (!currentDoc || saving) return false;
  const doc = currentDoc;
  saving = true;
  updateUi();
  try {
    // Capture the save point and serialise synchronously before the async write.
    // Strokes drawn while the write is in flight stay dirty (captureSavePoint).
    const savePoint = doc.store.captureSavePoint();
    const json = doc.store.serialize();
    const result = await window.wordApp.saveAnnotations(doc.info.path, json);
    if (!result.ok) {
      await showErrorDialog('保存批注失败', result.error ?? '无法写入批注文件。');
      return false;
    }
    doc.store.markSaved(savePoint);
    if (showSuccessToast) {
      showToast(doc.store.dirty ? '已保存当前内容；保存期间的新改动仍待保存' : '批注已保存');
    }
    return true;
  } catch (error) {
    await showErrorDialog('保存批注失败', humanError(error));
    return false;
  } finally {
    saving = false;
    updateUi();
  }
}

async function handleSaveClick(): Promise<void> {
  if (!currentDoc) {
    showToast('请先打开一个 .docx 文档');
    return;
  }
  if (saving) return;
  await saveCurrentDoc(true);
}

function handleZoom(delta: number): void {
  if (!currentDoc) return;
  controller.flushPendingCommits();
  view.zoomBy(delta);
  updateUi();
}

async function handleFullscreenClick(): Promise<void> {
  try {
    const result = await window.wordApp.toggleFullscreen();
    isFullscreen = result.fullscreen;
    applyFullscreenUi();
  } catch (error) {
    showToast('切换全屏失败：' + humanError(error), 'error', 4000);
  }
}

function isDocxPath(filePath: string): boolean {
  return /\.docx$/i.test(filePath);
}

function samePath(a: string, b: string): boolean {
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
}

async function handleOpenDialog(): Promise<void> {
  if (opening || loading || saving || modalHost.isOpen) return;
  try {
    const filePath = await window.wordApp.openDocxDialog();
    if (filePath) await openDocumentPath(filePath);
  } catch (error) {
    await showErrorDialog('无法打开文档', humanError(error));
  } finally {
    maybeRunPendingClose();
  }
}

async function openDocumentPath(filePath: string): Promise<void> {
  controller.flushPendingCommits();
  if (!isDocxPath(filePath)) {
    await showErrorDialog('无法打开文档', '只支持 .docx 格式的 Word 文档。', '不支持旧版 .doc 或其他文件类型。');
    return;
  }
  if (opening || loading || saving || modalHost.isOpen) return;
  if (currentDoc && samePath(currentDoc.info.path, filePath)) {
    showToast('该文档已经在编辑中');
    return;
  }
  opening = true;
  updateUi();
  try {
    showLoading('正在读取文档…');
    let loaded: LoadedDocument;
    try {
      loaded = await window.wordApp.readDocument(filePath);
    } catch (error) {
      hideLoading();
      await showErrorDialog('无法打开文档', humanError(error));
      return;
    }

    if (currentDoc && currentDoc.store.dirty) {
      hideLoading();
      const decision = await askUnsavedDialog('open');
      if (decision === 'cancel') return;
      if (decision === 'save') {
        const saved = await saveCurrentDoc(false);
        if (!saved) return;
      }
    }

    showLoading('正在检查批注文件…');
    let annotationFile: AnnotationFile | null = null;
    let annotationProblem: string | null = null;
    if (loaded.annotationError) {
      annotationProblem = loaded.annotationError;
    } else if (loaded.annotationText !== null) {
      const parsed = parseAnnotationText(loaded.annotationText);
      if (parsed.ok) annotationFile = parsed.file;
      else annotationProblem = parsed.error;
    }

    if (annotationProblem) {
      hideLoading();
      const choice = await askCorruptAnnotation(annotationProblem);
      if (choice !== 'continue') return;
      annotationFile = null;
    }

    if (annotationFile && annotationFile.docHash !== loaded.hash) {
      hideLoading();
      const choice = await askChangedHash();
      if (choice !== 'load') annotationFile = null;
    }

    showLoading('正在渲染页面，请稍候…');
    const store = new AnnotationStore(loaded.hash);
    store.loadFile(annotationFile);
    controller.cancelAllInput(false);
    try {
      const pageCount = await view.loadDocument(loaded, store, controller.getLiveStrokes);
      if (pageCount === 0) throw new Error('文档没有可显示的页面');
    } catch (error) {
      controller.cancelAllInput(false);
      view.reset();
      currentDoc = null;
      hideLoading();
      await showErrorDialog('无法显示该文档', humanError(error), '请确认它是有效的 .docx 文件，或尝试在 Word 中重新另存为 .docx 后再打开。');
      return;
    }

    currentDoc = { info: loaded, store };
    hideLoading();
    updateUi();
    if (annotationFile) {
      showToast('已打开 ' + loaded.name + ' · ' + view.pageCount + ' 页 · 已恢复 ' + store.strokeCount + ' 笔历史批注，可继续绘制');
    } else {
      showToast('已打开 ' + loaded.name + ' · ' + view.pageCount + ' 页');
    }
  } catch (error) {
    hideLoading();
    await showErrorDialog('无法打开文档', humanError(error));
  } finally {
    opening = false;
    if (loading) hideLoading();
    updateUi();
    maybeRunPendingClose();
  }
}

async function handleCloseRequested(): Promise<void> {
  controller.flushPendingCommits();
  if (closingFlowActive) return;
  if (modalHost.isOpen || loading || opening || saving) {
    pendingCloseAfterBusy = true;
    window.wordApp.cancelWindowClose();
    return;
  }
  if (!currentDoc || !currentDoc.store.dirty) {
    window.wordApp.confirmWindowClose();
    return;
  }
  closingFlowActive = true;
  try {
    const decision = await askUnsavedDialog('close');
    if (decision === 'save') {
      const saved = await saveCurrentDoc(false);
      if (saved) window.wordApp.confirmWindowClose();
      else window.wordApp.cancelWindowClose();
    } else if (decision === 'discard') {
      window.wordApp.confirmWindowClose();
    } else {
      window.wordApp.cancelWindowClose();
    }
  } catch (error) {
    console.error(error);
    window.wordApp.cancelWindowClose();
  } finally {
    closingFlowActive = false;
    maybeRunPendingClose();
  }
}

function handleDroppedPaths(paths: string[]): void {
  if (opening || loading || saving || modalHost.isOpen) {
    showToast('请先完成当前操作，再拖入文档');
    return;
  }
  const docxPath = paths.find(isDocxPath);
  if (!docxPath) {
    if (paths.length > 0) void showErrorDialog('无法打开文档', '只支持拖入 .docx 格式的 Word 文档。', '不支持旧版 .doc 或其他文件类型。');
    return;
  }
  void openDocumentPath(docxPath);
}

function setDragActive(active: boolean): void {
  app.classList.toggle('is-drag-over', active);
}

async function toggleMaximizeWindow(): Promise<void> {
  try {
    const result = await window.wordApp.toggleMaximizeWindow();
    isMaximized = result.maximized;
    updateWindowControlsUi();
  } catch (error) {
    showToast('调整窗口失败：' + humanError(error), 'error', 3500);
  }
}

function attachUiListeners(): void {
  toolbar.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const recent = target.closest<HTMLButtonElement>('button[data-recent-color]');
    if (recent) {
      selectInkColor(recent.dataset.recentColor ?? '');
      return;
    }
    const swatch = target.closest<HTMLButtonElement>('button.swatch-btn[data-color]');
    if (swatch) {
      selectInkColor(swatch.dataset.color ?? '');
      return;
    }
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button || button.disabled) return;
    switch (button.dataset.action) {
      case 'open': void handleOpenDialog(); break;
      case 'save': void handleSaveClick(); break;
      case 'mode-draw': setMode('draw'); break;
      case 'mode-browse': setMode('browse'); break;
      case 'tool-pen': selectTool('pen'); break;
      case 'tool-highlighter': selectTool('highlighter'); break;
      case 'tool-laser': selectTool('laser'); break;
      case 'tool-eraser': selectTool('eraser'); break;
      case 'undo': controller.undo(); break;
      case 'redo': controller.redo(); break;
      case 'clear': void handleClearClick(); break;
      case 'zoom-out': handleZoom(-0.1); break;
      case 'zoom-in': handleZoom(0.1); break;
      case 'only-pen': toggleOnlyPen(); break;
      case 'finger-draw': toggleFingerDraw(); break;
      case 'fullscreen': void handleFullscreenClick(); break;
      case 'toolbar-position': toggleToolbarPosition(); break;
      case 'toolbar-collapse': handleToolbarCollapseToggle(true); break;
      case 'toolbar-expand': handleToolbarCollapseToggle(false); break;
      case 'theme': toggleTheme(); break;
      case 'settings': void openSettingsDialog(); break;
      default: break;
    }
  });

  btnEmptyOpen.addEventListener('click', () => { void handleOpenDialog(); });
  widthSlider.addEventListener('input', () => {
    const value = Number(widthSlider.value);
    if (!Number.isFinite(value)) return;
    baseWidth = clamp(Math.round(value), 1, 20);
    updateUi();
  });
  customColorInput.addEventListener('input', () => selectInkColor(customColorInput.value));
  customColorInput.addEventListener('change', () => selectInkColor(customColorInput.value));

  winMin.addEventListener('click', () => { void window.wordApp.minimizeWindow(); });
  winMax.addEventListener('click', () => { void toggleMaximizeWindow(); });
  winClose.addEventListener('click', () => { void window.wordApp.requestWindowClose(); });
  titlebar.addEventListener('dblclick', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('button')) return;
    void toggleMaximizeWindow();
  });

  window.wordApp.onCloseRequested(() => { void handleCloseRequested(); });
  window.wordApp.onFullscreenChanged((state) => {
    isFullscreen = state.fullscreen;
    applyFullscreenUi();
  });
  window.wordApp.onMaximizedChanged((state) => {
    isMaximized = state.maximized;
    updateWindowControlsUi();
  });
  window.wordApp.onFilesDropped((paths) => {
    setDragActive(false);
    handleDroppedPaths(paths);
  });

  // Wheel is exclusively vertical document scrolling. Ctrl/pinch-wheel zoom and
  // horizontal wheel panning are deliberately swallowed.
  window.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      return;
    }
    const target = event.target instanceof Node ? event.target : null;
    if (target && viewport.contains(target)) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 42 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      viewport.scrollTop += event.deltaY * unit;
    }
  }, { passive: false });

  window.addEventListener('dragenter', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
      setDragActive(true);
    }
  });
  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
      setDragActive(true);
    }
  });
  window.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) setDragActive(false);
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    setDragActive(false);
  });

  // In full-screen mode these in-window strips absorb touches at the screen edges
  // so they do not turn into page strokes/scroll gestures. See README for the
  // platform limitation: Windows may still claim true bezel-level edge swipes.
  for (const guard of Array.from(edgeGuards.querySelectorAll<HTMLElement>('.edge-guard'))) {
    const block = (event: Event): void => {
      if (!isFullscreen) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'wheel', 'contextmenu']) {
      guard.addEventListener(type, block, { passive: false });
    }
  }
}

async function loadInitialState(): Promise<void> {
  try {
    settings = sanitizeSettings(await window.wordApp.loadSettings());
  } catch (error) {
    console.warn('无法读取设置，使用默认值：', error);
    settings = { ...DEFAULT_SETTINGS, recentColors: [] };
  }
  applyTheme(settings.theme);
  applyToolbarPosition(settings.toolbarPosition);
  setPerformanceDiagnosticsEnabled(settings.performanceDiagnostics);
  updateUi();
  try {
    const state = await window.wordApp.getWindowState();
    isFullscreen = state.fullscreen;
    isMaximized = state.maximized;
    applyFullscreenUi();
    updateWindowControlsUi();
  } catch (error) {
    console.warn('无法读取窗口状态：', error);
  }
  try {
    const info = await window.wordApp.getRuntimeInfo();
    console.info('[WordAnnotator] runtime', info);
  } catch {
    // Runtime info is diagnostic only.
  }
  maybeRunPendingClose();
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

view = new DocumentView({ viewport, stage, pages, styleHost: docxStyles, staging: docxStaging });
view.onStateChange = () => updateUi();
modalHost.onClosed = () => { maybeRunPendingClose(); };
controller = new DrawingController({
  view,
  getStore: () => currentDoc?.store ?? null,
  getConfig: getDrawingConfig,
  onMutated: handleMutation,
});

attachUiListeners();
applyTheme(settings.theme);
applyToolbarPosition(settings.toolbarPosition);
applyToolbarCollapsed(false); // transient UI state always starts expanded
setPerformanceDiagnosticsEnabled(settings.performanceDiagnostics);
applyFullscreenUi();
updateWindowControlsUi();
updateUi();
void loadInitialState();
