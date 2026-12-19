import { icon } from './icons';

export type ModalTone = 'info' | 'question' | 'warning' | 'danger';

export interface ModalButtonSpec<T extends string> {
  value: T;
  label: string;
  iconName?: string;
  buttonClass?: string;
}

export interface ModalSpec<T extends string> {
  title: string;
  tone?: ModalTone;
  iconName?: string;
  body: Node;
  buttons: Array<ModalButtonSpec<T>>;
  wide?: boolean;
}

/** Custom touch-first modal dialogs. No dialog can be dismissed by a swipe or stray backdrop tap. */
export class ModalHost {
  private readonly root: HTMLElement;
  private resolver: ((value: string | null) => void) | null = null;
  onClosed: (() => void) | null = null;
  private titleSeq = 0;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  get isOpen(): boolean {
    return this.resolver !== null;
  }

  open<T extends string>(spec: ModalSpec<T>): Promise<T | null> {
    if (this.resolver) return Promise.resolve(null);
    this.root.replaceChildren();
    this.root.classList.remove('hidden');

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card' + (spec.wide ? ' modal-wide' : '');
    card.tabIndex = -1;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const titleId = 'modal-title-' + (++this.titleSeq);
    card.setAttribute('aria-labelledby', titleId);

    const head = document.createElement('div');
    head.className = 'modal-head';
    const iconWrap = document.createElement('div');
    iconWrap.className = 'modal-icon' + (spec.tone === 'danger' ? ' tone-danger' : spec.tone === 'warning' ? ' tone-warning' : '');
    iconWrap.innerHTML = icon(spec.iconName ?? (spec.tone === 'danger' || spec.tone === 'warning' ? 'warning' : 'info'), 31);
    const title = document.createElement('h2');
    title.className = 'modal-title';
    title.id = titleId;
    title.textContent = spec.title;
    head.append(iconWrap, title);

    const body = document.createElement('div');
    body.className = 'modal-body';
    body.append(spec.body);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    for (const button of spec.buttons) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'btn ' + (button.buttonClass ?? '');
      el.dataset.modalValue = button.value;
      if (button.iconName) el.insertAdjacentHTML('afterbegin', icon(button.iconName, 22));
      const label = document.createElement('span');
      label.textContent = button.label;
      el.append(label);
      el.addEventListener('click', () => this.finish(button.value));
      actions.append(el);
    }

    card.append(head, body, actions);
    this.root.append(backdrop, card);

    return new Promise<T | null>((resolve) => {
      this.resolver = (value) => resolve(value as T | null);
      requestAnimationFrame(() => {
        if (card.isConnected) card.focus({ preventScroll: true });
      });
    });
  }

  private finish(value: string): void {
    const resolve = this.resolver;
    if (!resolve) return;
    this.resolver = null;
    this.root.classList.add('hidden');
    this.root.replaceChildren();
    resolve(value);
    // Give the awaiting workflow a microtask to open its next dialog before
    // checking whether a close request is waiting for the modal to finish.
    setTimeout(() => this.onClosed?.(), 0);
  }
}

export function modalParagraph(text: string, className = 'modal-text'): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = className;
  p.textContent = text;
  return p;
}

export function modalNote(text: string, warning = false): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = 'modal-note' + (warning ? ' warn' : '');
  p.textContent = text;
  return p;
}

export function modalFragment(...children: Node[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const child of children) fragment.append(child);
  return fragment;
}
