import type { WordAnnotatorApi } from '../shared/contracts';

declare global {
  interface Window {
    wordApp: WordAnnotatorApi;
  }
}

export {};
