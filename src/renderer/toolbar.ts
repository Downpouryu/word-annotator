import { icon } from './icons';
import type { ToolbarPosition } from '../shared/contracts';

export interface PresetColor {
  value: string;
  name: string;
  check: string;
}

export const DEFAULT_INK = '#111827';
export const RECENT_SLOT_COUNT = 4;

export const PRESET_COLORS: readonly PresetColor[] = [
  { value: '#111827', name: '墨黑', check: '#ffffff' },
  { value: '#dc2626', name: '正红', check: '#ffffff' },
  { value: '#2563eb', name: '深蓝', check: '#ffffff' },
  { value: '#16a34a', name: '翠绿', check: '#ffffff' },
  { value: '#f59e0b', name: '琥珀黄', check: '#3b2604' },
  { value: '#ea580c', name: '橙色', check: '#ffffff' },
  { value: '#7c3aed', name: '紫色', check: '#ffffff' },
  { value: '#0d9488', name: '青色', check: '#ffffff' },
];

export function tbButton(action: string, iconName: string, label: string, extraClass = '', title = '', pressed = false): string {
  return '<button type="button" class="tb-btn ' + extraClass + '" data-action="' + action + '" title="' + (title || label) + '"' +
    (pressed ? ' aria-pressed="false"' : '') + '>' + icon(iconName, 22) + '<span>' + label + '</span></button>';
}

export const TOOLBAR_COLLAPSE_ACTION = 'toolbar-collapse';
export const TOOLBAR_EXPAND_ACTION = 'toolbar-expand';

/** Explicit collapse/expand controls (touch-first; there is no hover auto-hide). */
export function toolbarCollapseButtonMarkup(): string {
  return tbButton(TOOLBAR_COLLAPSE_ACTION, 'toolbarCollapse', '收起', 'tb-btn-collapse', '收起工具栏为窄把手条，扩大文档视口');
}

export function toolbarExpandButtonMarkup(): string {
  return tbButton(TOOLBAR_EXPAND_ACTION, 'toolbarExpand', '展开', 'tb-btn-expand toolbar-expand-btn', '展开完整工具栏');
}

/** Label/icon describe the action (target position), not the current state. */
export function toolbarPositionAction(position: ToolbarPosition): { label: string; iconName: 'toolbarBottom' | 'toolbarTop'; title: string } {
  return position === 'top'
    ? { label: '工具栏置底', iconName: 'toolbarBottom', title: '把工具栏移动到窗口底部，状态栏保持在工具栏上方' }
    : { label: '工具栏置顶', iconName: 'toolbarTop', title: '把工具栏移回窗口顶部，位于文档视口上方' };
}

export function nextToolbarPosition(position: ToolbarPosition): ToolbarPosition {
  return position === 'top' ? 'bottom' : 'top';
}

export function toolbarPositionButtonMarkup(position: ToolbarPosition): string {
  const action = toolbarPositionAction(position);
  return tbButton('toolbar-position', action.iconName, action.label, 'tb-btn-position', action.title);
}

/** Refresh icon, visible Chinese action label, title and accessible name in place. */
export function updateToolbarPositionButton(button: HTMLButtonElement, position: ToolbarPosition): void {
  const action = toolbarPositionAction(position);
  button.innerHTML = icon(action.iconName, 22) + '<span>' + action.label + '</span>';
  button.title = action.title;
  button.setAttribute('aria-label', action.label);
  button.dataset.toolbarTarget = nextToolbarPosition(position);
}

function swatchMarkup(color: PresetColor): string {
  return '<button type="button" class="swatch-btn" data-color="' + color.value + '" data-color-name="' + color.name +
    '" aria-label="' + color.name + '" aria-pressed="false" title="' + color.name +
    '" style="--swatch:' + color.value + ';--swatch-check:' + color.check + '"><span class="swatch-chip"><span class="swatch-check">' +
    icon('check', 25) + '</span></span></button>';
}

export function recentSlotMarkup(color: string | null, index: number): string {
  if (!color) return '<span class="recent-swatch is-empty" aria-hidden="true"></span>';
  const preset = PRESET_COLORS.find((entry) => entry.value === color);
  const name = preset ? preset.name : color.toUpperCase();
  return '<button type="button" class="recent-swatch" data-recent-color="' + color + '" aria-label="最近使用颜色：' + name +
    '" title="最近使用颜色：' + name + '（第 ' + (index + 1) + ' 个）"><span class="swatch-chip" style="--swatch:' + color + '"></span></button>';
}

export function recentInnerMarkup(colors: readonly string[]): string {
  let result = '<span class="recent-caption" aria-hidden="true">最近</span>';
  for (let i = 0; i < RECENT_SLOT_COUNT; i++) result += recentSlotMarkup(colors[i] ?? null, i);
  return result;
}

export function buildToolbarHtml(): string {
  return [
    '<div class="tb-group" role="group" aria-label="文档">',
      tbButton('open', 'folder', '打开', '', '打开 Word 文档（也可以把 .docx 拖进窗口）'),
      tbButton('save', 'save', '保存', 'tb-btn-primary', '保存批注到原文档旁的 .annotations.json 文件'),
    '</div>',
    '<div class="tb-group" role="group" aria-label="绘制或浏览模式">',
      tbButton('mode-draw', 'draw', '绘制', '', '绘制模式：单指/单笔绘制，双指仍可平移和缩放', true),
      tbButton('mode-browse', 'browse', '浏览', '', '浏览模式：单指拖动平移，双指缩放，不产生笔迹', true),
    '</div>',
    '<div class="tb-group" role="group" aria-label="批注工具">',
      tbButton('tool-pen', 'pen', '画笔', '', '画笔：自由手写批注', true),
      tbButton('tool-highlighter', 'highlighter', '荧光笔', '', '荧光笔：半透明、较粗的标记', true),
      tbButton('tool-laser', 'laser', '激光笔', '', '激光笔：按住显示临时光点，松手即消失，不留批注', true),
      tbButton('tool-eraser', 'eraser', '橡皮擦', '', '橡皮擦：按整笔擦除，可擦除历史批注', true),
    '</div>',
    '<div class="tb-group" role="group" aria-label="撤销、重做与清屏">',
      tbButton('undo', 'undo', '撤销', '', '撤销上一步：笔画、擦除或清屏'),
      tbButton('redo', 'redo', '重做', '', '重做刚才撤销的操作'),
      tbButton('clear', 'trash', '清屏', 'tb-btn-danger', '清空当前文档的全部批注（会先确认）'),
    '</div>',
    '<div class="tb-group width-group" role="group" aria-label="笔粗细">',
      '<div class="width-readout"><span class="width-dot" id="widthDot" aria-hidden="true"></span><span class="width-label">粗细</span><output id="widthValue" class="width-value" for="widthSlider">4 px</output></div>',
      '<input id="widthSlider" class="width-slider" type="range" min="1" max="20" step="1" value="4" aria-label="笔粗细，范围 1 到 20 像素" />',
    '</div>',
    '<div class="tb-group" role="group" aria-label="缩放">',
      tbButton('zoom-out', 'minus', '缩小', '', '缩小文档和批注（也可用双指手势）'),
      '<output id="zoomValue" class="zoom-readout" aria-label="当前缩放比例">100%</output>',
      tbButton('zoom-in', 'plus', '放大', '', '放大文档和批注（也可用双指手势）'),
    '</div>',
    '<div class="tb-group" role="group" aria-label="触摸输入选项">',
      tbButton('only-pen', 'penLock', '仅笔模式', '', '仅笔模式：只有触控笔和鼠标能留下笔迹；手指只用于双指平移缩放', true),
      tbButton('finger-draw', 'finger', '手指可画', '', '手指可画：开启后单指可以绘制；关闭时单指只用于浏览模式和双指手势', true),
    '</div>',
    '<div class="tb-group" role="group" aria-label="视图与设置">',
      tbButton('fullscreen', 'fullscreen', '全屏', '', '进入全屏模式，隐藏标题栏和任务栏，扩大书写面积', true),
      toolbarPositionButtonMarkup('top'),
      tbButton('theme', 'moon', '深色主题', '', '切换浅色 / 深色主题', false,),
      tbButton('settings', 'sliders', '防误触', '', '触控与防误触设置：手掌接触面积阈值'),
      toolbarCollapseButtonMarkup(),
    '</div>',
    '<div class="tb-group tb-group-colors" role="group" aria-label="颜色">',
      '<div class="swatches" role="group" aria-label="预设颜色">' + PRESET_COLORS.map(swatchMarkup).join('') + '</div>',
      '<label class="custom-color" id="customColorLabel" title="自定义颜色（打开系统取色器）">',
        '<input type="color" id="customColorInput" value="' + DEFAULT_INK + '" aria-label="自定义取色器" />',
        icon('palette', 22) + '<span>自定义</span>',
      '</label>',
      '<div class="recent-colors" id="recentColors" role="group" aria-label="最近使用颜色">' + recentInnerMarkup([]) + '</div>',
    '</div>',
    toolbarExpandButtonMarkup(),
  ].join('');
}
