import {
  isValidStellarAddress,
  isValidAmount,
  isValidMemo,
  isDustPayment,
  DUST_THRESHOLD,
} from './validation';

// Known-valid Stellar addresses (checksums verified)
const VALID_G_ADDRESS = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const VALID_G_ADDRESS_2 = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const VALID_M_ADDRESS = 'MAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7AAAAAAAAAAAAAAG7X';
const VALID_FEDERATION = 'alice*example.com';

describe('isValidStellarAddress', () => {
  describe('G addresses', () => {
    it('accepts a valid G address', () => {
      expect(isValidStellarAddress(VALID_G_ADDRESS)).toBe(true);
    });

    it('accepts another valid G address', () => {
      expect(isValidStellarAddress(VALID_G_ADDRESS_2)).toBe(true);
    });

    it('rejects a G address with a bad checksum', () => {
      const bad = VALID_G_ADDRESS.slice(0, -1) + (VALID_G_ADDRESS.endsWith('A') ? 'B' : 'A');
      expect(isValidStellarAddress(bad)).toBe(false);
    });

    it('rejects a G address with wrong length', () => {
      expect(isValidStellarAddress(VALID_G_ADDRESS.slice(0, -1))).toBe(false);
      expect(isValidStellarAddress(VALID_G_ADDRESS + 'A')).toBe(false);
    });

    it('rejects an empty string', () => {
      expect(isValidStellarAddress('')).toBe(false);
    });

    it('rejects non-string input', () => {
      expect(isValidStellarAddress(null)).toBe(false);
      expect(isValidStellarAddress(undefined)).toBe(false);
      expect(isValidStellarAddress(12345)).toBe(false);
    });

    it('rejects a G address with invalid characters', () => {
      expect(isValidStellarAddress('G' + '0'.repeat(55))).toBe(false);
    });
  });

  describe('M addresses', () => {
    it('accepts a valid M address', () => {
      expect(isValidStellarAddress(VALID_M_ADDRESS)).toBe(true);
    });

    it('rejects an M address with a bad checksum', () => {
      const bad = VALID_M_ADDRESS.slice(0, -1) + (VALID_M_ADDRESS.endsWith('A') ? 'B' : 'A');
      expect(isValidStellarAddress(bad)).toBe(false);
    });

    it('rejects an M address when allowMuxed is false', () => {
      expect(isValidStellarAddress(VALID_M_ADDRESS, { allowMuxed: false })).toBe(false);
    });

    it('accepts an M address when allowMuxed is true', () => {
      expect(isValidStellarAddress(VALID_M_ADDRESS, { allowMuxed: true })).toBe(true);
    });
  });

  describe('federation addresses', () => {
    it('accepts a valid federation address', () => {
      expect(isValidStellarAddress(VALID_FEDERATION)).toBe(true);
    });

    it('accepts a federation address with subdomain', () => {
      expect(isValidStellarAddress('bob*stellar.example.org')).toBe(true);
    });

    it('rejects a federation address without a domain', () => {
      expect(isValidStellarAddress('alice*')).toBe(false);
    });

    it('rejects a federation address without a name', () => {
      expect(isValidStellarAddress('*example.com')).toBe(false);
    });

    it('rejects a federation address with multiple asterisks', () => {
      expect(isValidStellarAddress('a*b*example.com')).toBe(false);
    });

    it('rejects a federation address with whitespace', () => {
      expect(isValidStellarAddress('alice *example.com')).toBe(false);
    });
  });
});

describe('isValidAmount', () => {
  it('accepts a positive integer amount', () => {
    expect(isValidAmount('1')).toBe(true);
    expect(isValidAmount('100')).toBe(true);
  });

  it('accepts a positive decimal amount', () => {
    expect(isValidAmount('1.5')).toBe(true);
    expect(isValidAmount('0.0000001')).toBe(true);
  });

  it('accepts an amount with exactly 7 decimal places', () => {
    expect(isValidAmount('123.1234567')).toBe(true);
  });

  it('rejects an amount with more than 7 decimal places', () => {
    expect(isValidAmount('1.12345678')).toBe(false);
    expect(isValidAmount('0.00000001')).toBe(false);
  });

  it('rejects zero', () => {
    expect(isValidAmount('0')).toBe(false);
    expect(isValidAmount('0.0000000')).toBe(false);
  });

  it('rejects negative amounts', () => {
    expect(isValidAmount('-1')).toBe(false);
    expect(isValidAmount('-0.5')).toBe(false);
  });

  it('rejects non-numeric input', () => {
    expect(isValidAmount('abc')).toBe(false);
    expect(isValidAmount('')).toBe(false);
    expect(isValidAmount(null)).toBe(false);
    expect(isValidAmount(undefined)).toBe(false);
  });

  it('rejects amounts above the maximum', () => {
    // Stellar max supply is 922337203685.4775807
    expect(isValidAmount('922337203685.4775808')).toBe(false);
    expect(isValidAmount('999999999999999')).toBe(false);
  });

  it('accepts the maximum amount', () => {
    expect(isValidAmount('922337203685.4775807')).toBe(true);
  });

  it('rejects scientific notation', () => {
    expect(isValidAmount('1e5')).toBe(false);
  });
});

describe('isValidMemo', () => {
  describe('text memos', () => {
    it('accepts text up to 28 bytes', () => {
      expect(isValidMemo('hello', 'text')).toBe(true);
      expect(isValidMemo('a'.repeat(28), 'text')).toBe(true);
    });

    it('rejects text longer than 28 bytes', () => {
      expect(isValidMemo('a'.repeat(29), 'text')).toBe(false);
    });

    it('counts multi-byte characters by byte length', () => {
      // Each emoji is 4 bytes; 7 emojis = 28 bytes (ok), 8 = 32 bytes (too long)
      expect(isValidMemo('😀'.repeat(7), 'text')).toBe(true);
      expect(isValidMemo('😀'.repeat(8), 'text')).toBe(false);
    });

    it('accepts an empty text memo', () => {
      expect(isValidMemo('', 'text')).toBe(true);
    });
  });

  describe('id memos', () => {
    it('accepts a valid uint64 id', () => {
      expect(isValidMemo('0', 'id')).toBe(true);
      expect(isValidMemo('123456789', 'id')).toBe(true);
      expect(isValidMemo('18446744073709551615', 'id')).toBe(true);
    });

    it('rejects a negative id', () => {
      expect(isValidMemo('-1', 'id')).toBe(false);
    });

    it('rejects an id above uint64 max', () => {
      expect(isValidMemo('18446744073709551616', 'id')).toBe(false);
    });

    it('rejects a non-integer id', () => {
      expect(isValidMemo('1.5', 'id')).toBe(false);
      expect(isValidMemo('abc', 'id')).toBe(false);
    });
  });

  describe('hash memos', () => {
    it('accepts a 32-byte hex hash', () => {
      expect(isValidMemo('a'.repeat(64), 'hash')).toBe(true);
      expect(isValidMemo('0123456789abcdef'.repeat(4), 'hash')).toBe(true);
    });

    it('rejects a hash that is not 32 bytes', () => {
      expect(isValidMemo('a'.repeat(62), 'hash')).toBe(false);
      expect(isValidMemo('a'.repeat(66), 'hash')).toBe(false);
    });

    it('rejects a hash with non-hex characters', () => {
      expect(isValidMemo('z'.repeat(64), 'hash')).toBe(false);
    });
  });

  describe('none memos', () => {
    it('accepts an empty memo when type is none', () => {
      expect(isValidMemo('', 'none')).toBe(true);
    });

    it('rejects a non-empty memo when type is none', () => {
      expect(isValidMemo('hello', 'none')).toBe(false);
    });
  });
});

describe('isDustPayment', () => {
  const knownContact = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  const unknownSender = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

  it('returns true for a below-threshold incoming payment from an unknown sender', () => {
    const payment = {
      amount: String(DUST_THRESHOLD / 2),
      sender: unknownSender,
      direction: 'incoming',
    };
    expect(isDustPayment(payment, [knownContact])).toBe(true);
  });

  it('returns false for a payment from a known contact', () => {
    const payment = {
      amount: String(DUST_THRESHOLD / 2),
      sender: knownContact,
      direction: 'incoming',
    };
    expect(isDustPayment(payment, [knownContact])).toBe(false);
  });

  it('returns false for an outgoing payment', () => {
    const payment = {
      amount: String(DUST_THRESHOLD / 2),
      sender: unknownSender,
      direction: 'outgoing',
    };
    expect(isDustPayment(payment, [knownContact])).toBe(false);
  });

  it('returns false for an incoming payment at or above the threshold', () => {
    const payment = {
      amount: String(DUST_THRESHOLD),
      sender: unknownSender,
      direction: 'incoming',
    };
    expect(isDustPayment(payment, [knownContact])).toBe(false);
  });

  it('returns false for an incoming payment above the threshold', () => {
    const payment = {
      amount: String(DUST_THRESHOLD * 2),
      sender: unknownSender,
      direction: 'incoming',
    };
    expect(isDustPayment(payment, [knownContact])).toBe(false);
  });

  it('returns true when there are no known contacts', () => {
    const payment = {
      amount: String(DUST_THRESHOLD / 2),
      sender: unknownSender,
      direction: 'incoming',
    };
    expect(isDustPayment(payment, [])).toBe(true);
  });
});