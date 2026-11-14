import { CONFIG } from '../config.js';
import { mergeSource } from './tags.js';
import type { EditorContext } from '../types.js';

/**
 * Credits the source in the changeset the way iD does for the imagery it records: the
 * value is merged into the source preference iD reads when the changeset is opened,
 * and into the changeset itself when it is already open.
 */
export function addChangesetSource(ctx: EditorContext) {
  const value = CONFIG.sourceTag;
  if (!value) return;
  try {
    const iD = (ctx && ctx.lib) || window.iD;
    const prefs = iD && iD.prefs;
    if (typeof prefs === 'function') {
      const date = Number(prefs('commentDate')) || 0;
      // iD forgets the comment, hashtags and source after two days, and so does this.
      if (date > Date.now() || Date.now() - date > 2 * 86400 * 1000) {
        prefs('comment', null);
        prefs('hashtags', null);
        prefs('source', null);
      }
      prefs('source', mergeSource(prefs('source'), value));
      prefs('commentDate', Date.now());
    }
    if (ctx.changeset && ctx.changeset.tags && typeof ctx.changeset.update === 'function') {
      ctx.changeset = ctx.changeset.update({ tags: { ...ctx.changeset.tags, source: mergeSource(ctx.changeset.tags.source, value) } });
    }
  } catch (err) {
    console.warn('[building-picker] could not set the changeset source', err);
  }
}
