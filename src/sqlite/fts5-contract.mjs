import { createHanSegmentation } from './han-segmentation.mjs';

// FTS5 splits the JS token stream on spaces and keeps dotted runs intact.
export const FTS5_TOKENIZE = "ascii tokenchars '.'";

const { tokenizer } = createHanSegmentation(false);
export const { tokenize, tokenizeSpans } = tokenizer;

export function indexTokens(text) {
  return tokenize(text.normalize('NFKC')).join(' ');
}
