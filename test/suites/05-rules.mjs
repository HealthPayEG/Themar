/* The shared input rules, on their own. */
import { normPhone, toId, int, validPin } from '../../src/rules.js';

export const server = false;

export default async function ({ ok, head }) {
  head('phone numbers');
  for (const [given, want] of [
    ['01012345678', '01012345678'], ['011 2222 3344', '01122223344'], ['+20 100 998 7766', '01009987766'],
    ['00201552223344', '01552223344'], ['0101234567', null], ['010123456789', null], ['01312345678', null],
    ['', null], [null, null], ['abc', null], ['00000000000', null]
  ]) ok(normPhone(given) === want, `${JSON.stringify(given)} → ${JSON.stringify(want)}`, String(normPhone(given)));

  head('ids — "not given" must never become 0');
  for (const [given, want] of [[null, null], ['', null], [undefined, null], ['0', null], [0, null], ['-1', null],
    ['1.5', null], ['abc', null], ['7', 7], [7, 7]])
    ok(toId(given) === want, `toId(${JSON.stringify(given)}) → ${want}`, String(toId(given)));
  ok(int('0') === 0, 'int keeps a real zero (the ground floor)');
  ok(int(null) === null && int('') === null, 'int keeps "not given" as null');

  head('PINs');
  ok(validPin('1234') && validPin(1234), 'four digits');
  ok(!validPin('123') && !validPin('12345') && !validPin('12a4') && !validPin(null), 'anything else');
}
