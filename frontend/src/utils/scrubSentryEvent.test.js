import scrubSentryEvent from './scrubSentryEvent';

test('removes Stellar seeds, email addresses, phone numbers, and tokens from Sentry events', () => {
  const seed = `S${'A'.repeat(55)}`;
  const event = {
    message: `Failed for ${seed}, user@example.com, +234 801 234 5678, Bearer abc.def.ghi`,
    exception: { values: [{ value: 'refresh_token=secret-token' }] },
  };

  expect(scrubSentryEvent(event)).toEqual({
    message: 'Failed for [Filtered], [Filtered], [Filtered], [Filtered]',
    exception: { values: [{ value: '[Filtered]' }] },
  });
});
