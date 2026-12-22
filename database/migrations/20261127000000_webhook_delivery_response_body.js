// Manual redelivery: the delivery log keeps the first 1 KB of each response body, so a
// merchant can see why an attempt failed without asking support.
exports.up = (pgm) => {
  pgm.addColumns('webhook_deliveries', {
    response_body: { type: 'text' },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('webhook_deliveries', ['response_body']);
};
