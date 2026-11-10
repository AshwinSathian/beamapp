import raw from '../../../spec/params.json' with { type: 'json' };

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/** spec/params.json, frozen. The only place protocol values and limits come from. */
export const P = deepFreeze(raw);
