// pa.whoami: connection check for installers (any live agent token; no scope, no feature).
import { Projection, envelope, instant } from '../project.js';
import { OUT, READ_ANNOTATIONS } from './common.js';

export const whoami = {
  name: 'pa.whoami',
  description: 'Returns which PA account this token belongs to (user id, label), its scopes and when it expires. Use it to verify the connection.',
  scope: null,
  feature: null,
  rateClasses: ['read'],
  write: false,
  annotations: READ_ANNOTATIONS,
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  outputSchema: OUT.wrap({
    user_id: { type: 'string' }, label: { type: ['string', 'null'] }, scopes: { type: 'array', items: { type: 'string' } }, expires_at: { type: ['string', 'null'] },
  }, ['user_id', 'label', 'scopes', 'expires_at']),
  async handler(_args, ctx) {
    const label = await ctx.deps.services.getApiTokenLabel(ctx.db, { userId: ctx.principal.userId, tokenId: ctx.principal.tokenId });
    return { label };
  },
  project(raw, ctx) {
    const state = new Projection();
    return envelope({
      user_id: ctx.principal.userId,
      label: state.text(raw.label, 80),
      scopes: [...ctx.principal.scopes],
      expires_at: instant(ctx.principal.expiresAt),
    }, state, { reportsTruncation: false });
  },
};
