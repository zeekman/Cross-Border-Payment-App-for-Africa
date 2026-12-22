'use strict';

/**
 * Issue #1654: SMS encoding + segment accounting.
 * GSM-7 (160 chars single / 153 per concatenated segment) vs UCS-2
 * (70 chars single / 67 per concatenated segment). Amharic always uses UCS-2.
 */

const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENDED = '^{}\\[~]|€\f';

const GSM7_BASIC_SET = new Set(GSM7_BASIC.split(''));
const GSM7_EXTENDED_SET = new Set(GSM7_EXTENDED.split(''));

const UCS2_LOCALES = ['am'];

/** True when every character is representable in GSM-7. */
function isGsm7(text) {
  for (const ch of String(text)) {
    if (!GSM7_BASIC_SET.has(ch) && !GSM7_EXTENDED_SET.has(ch)) return false;
  }
  return true;
}

/** Encoding used for a message: 'gsm7' or 'ucs2'. Amharic forces UCS-2. */
function detectEncoding(text, locale) {
  if (locale && UCS2_LOCALES.includes(String(locale).toLowerCase().split(/[-_]/)[0])) return 'ucs2';
  return isGsm7(text) ? 'gsm7' : 'ucs2';
}

/** Number of characters a message occupies in its encoding (extended GSM-7 chars count twice). */
function encodedLength(text, encoding) {
  if (encoding === 'ucs2') return Array.from(String(text)).length;
  let length = 0;
  for (const ch of String(text)) {
    length += GSM7_EXTENDED_SET.has(ch) ? 2 : 1;
  }
  return length;
}

/** Segment count and limits for a message. */
function segmentInfo(text, locale) {
  const encoding = detectEncoding(text, locale);
  const length = encodedLength(text, encoding);
  const single = encoding === 'gsm7' ? 160 : 70;
  const multi = encoding === 'gsm7' ? 153 : 67;
  const segments = length <= single ? 1 : Math.ceil(length / multi);
  return { encoding, length, segments, singleLimit: single, multiLimit: multi };
}

module.exports = { isGsm7, detectEncoding, encodedLength, segmentInfo, UCS2_LOCALES };
